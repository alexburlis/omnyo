import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzipSync,
} from "node:zlib";
import {
  etagMatchesIfNoneMatch,
  negotiateAssetEncoding,
} from "./immutable-asset-cache.js";

const DEFAULT_MAX_MANIFESTS = 25;

export const MAX_UPLOAD_ASSET_BYTES = 16 * 1024 * 1024;

export const MAX_MANIFEST_FILES = 5000;

export const DEFAULT_RUNTIME_PRUNE_GRACE_MS = 15 * 60 * 1000;

const MAX_HTML_REWRITE_BYTES = 256 * 1024;

const SAFE_ASSET_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** Only rewrite shells whose client resolves dynamic plugin imports against location.origin. */
const ASSET_CDN_COMPAT_META_RE =
  /<meta\b(?=[^>]*\bname=["']omnyo-asset-cdn-compat["'])(?=[^>]*\bcontent=["']1["'])[^>]*>/iu;

const ENTRY_SCRIPT_RE =
  /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\/assets\/([^"'?#]+\.js)["'][^>]*>/u;

const IMPORTMAP_RE =
  /<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/giu;

const PREFETCH_MANIFEST_RE =
  /<script\b[^>]*\bid=["']omnyo-prefetch-manifest["'][^>]*>([\s\S]*?)<\/script>/giu;

const TAG_ATTR_ASSET_RE =
  /\b(?:src|href)=["']\/assets\/([^"'?#]+)["']/giu;

const QUOTED_ASSET_REF_RE = /(["'])\/assets\/([^"'?#]+)\1/gu;

const QUOTED_ASSET_PREFIX_RE = /(["'])\/assets\//gu;

export type PublicAssetUploadErrorCode =
  | "invalid-filename"
  | "invalid-compressed-body"
  | "file-too-large"
  | "invalid-manifest"
  | "missing-assets"
  | "too-many-files";

export class PublicAssetUploadError extends Error {
  readonly code: PublicAssetUploadErrorCode;
  readonly missing?: readonly string[];

  constructor(
    code: PublicAssetUploadErrorCode,
    message: string,
    missing?: readonly string[],
  ) {
    super(message);
    this.name = "PublicAssetUploadError";
    this.code = code;

    if (missing !== undefined) {
      this.missing = missing;
    }
  }
}

export interface PublicAssetManifest {
  readonly entryAsset: string;
  readonly files: readonly string[];
}

export interface CreatePublicAssetStoreOptions {
  readonly bundleDir?: string;
  readonly dataDir: string;
  readonly maxManifests?: number;
  readonly now?: () => number;
  readonly pruneGraceMs?: number;
}

export interface PublicAssetStore {
  serve(request: Request, url: URL): Response;
  rewriteHtmlIfMatched(
    response: Response,
    cdnOrigin: string | null,
  ): Promise<Response>;
  hasManifest(entryAsset: string): boolean;
  manifestCount(): number;
  missingFiles(files: readonly string[]): string[];
  stageFile(input: {
    filename: string;
    bytes: Uint8Array;
    precompressed?: "br" | null;
  }): { filename: string; rawBytes: number; hasBr: boolean; hasGz: boolean };
  commitManifest(manifest: PublicAssetManifest): {
    entryAsset: string;
    fileCount: number;
    manifestCount: number;
  };
}

interface StoredAssetEntry {
  readonly filePath: string;
  readonly brPath: string | null;
  readonly gzPath: string | null;
  readonly contentType: string;
  readonly etagBase: string;
}

export function isValidAssetFilename(name: string): boolean {
  if (!SAFE_ASSET_FILENAME_RE.test(name)) return false;

  return (
    !name.endsWith(".br") &&
    !name.endsWith(".gz") &&
    !name.endsWith(".map")
  );
}

function contentTypeForAsset(filename: string): string {
  switch (extname(filename).toLowerCase()) {
    case ".js":
    case ".mjs":
      return "application/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".wasm":
      return "application/wasm";
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    default:
      return "application/octet-stream";
  }
}

export function parseManifestJson(raw: string): PublicAssetManifest | null {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== "object" || parsed === null) return null;

    const record = parsed as Record<string, unknown>;
    const entryAsset = record.entryAsset;
    const files = record.files;

    if (typeof entryAsset !== "string" || !isValidAssetFilename(entryAsset)) {
      return null;
    }

    if (!Array.isArray(files)) return null;

    const validFiles: string[] = [];

    for (const file of files) {
      if (typeof file !== "string" || !isValidAssetFilename(file)) {
        return null;
      }

      validFiles.push(file);
    }

    if (!validFiles.includes(entryAsset)) return null;

    return { entryAsset, files: validFiles };
  } catch {
    return null;
  }
}

function corsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "If-None-Match",
    "access-control-max-age": "86400",
    "cross-origin-resource-policy": "cross-origin",
  };
}

function normalizeAssetReference(value: string): string | null {
  if (!value.startsWith("/assets/")) return null;

  const rest = value.slice("/assets/".length);
  const queryIndex = rest.indexOf("?");
  const hashIndex = rest.indexOf("#");

  const cutIndex =
    queryIndex >= 0 && hashIndex >= 0
      ? Math.min(queryIndex, hashIndex)
      : Math.max(queryIndex, hashIndex);

  const file = cutIndex >= 0 ? rest.slice(0, cutIndex) : rest;

  return isValidAssetFilename(file) ? file : null;
}

function collectStringAssetRefs(
  value: unknown,
  out: string[],
): boolean {
  if (typeof value === "string") {
    if (value.startsWith("/assets/")) {
      const file = normalizeAssetReference(value);

      if (file === null) return false;

      out.push(file);
    }

    return true;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      if (!collectStringAssetRefs(item, out)) return false;
    }

    return true;
  }

  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) {
      if (!collectStringAssetRefs(item, out)) return false;
    }

    return true;
  }

  return true;
}

function extractVerifiedAssetTargets(html: string): {
  entryAsset: string;
  requiredFiles: string[];
} | null {
  if (!ASSET_CDN_COMPAT_META_RE.test(html)) return null;

  const entryMatch = ENTRY_SCRIPT_RE.exec(html);

  if (entryMatch === null || entryMatch[1] === undefined) return null;

  const entryAsset = entryMatch[1];

  if (!isValidAssetFilename(entryAsset)) return null;

  const requiredFiles: string[] = [entryAsset];

  const [importmapMatch, extraMap] = html.matchAll(IMPORTMAP_RE);
  const [prefetchMatch, extraPrefetch] = html.matchAll(PREFETCH_MANIFEST_RE);

  if (extraMap || extraPrefetch) return null;

  if (importmapMatch !== undefined && importmapMatch[1] !== undefined) {
    try {
      const importmapJson: unknown = JSON.parse(importmapMatch[1]);

      if (typeof importmapJson !== "object" || importmapJson === null) {
        return null;
      }

      const imports = (importmapJson as Record<string, unknown>).imports;

      if (typeof imports === "object" && imports !== null) {
        for (const target of Object.values(imports)) {
          if (typeof target === "string" && target.startsWith("/assets/")) {
            const file = normalizeAssetReference(target);

            if (file === null) return null;

            requiredFiles.push(file);
          }
        }
      }
    } catch {
      return null;
    }
  }

  if (prefetchMatch !== undefined && prefetchMatch[1] !== undefined) {
    try {
      const prefetchJson: unknown = JSON.parse(prefetchMatch[1]);

      if (!collectStringAssetRefs(prefetchJson, requiredFiles)) {
        return null;
      }
    } catch {
      return null;
    }
  }

  function inside(index: number, script: RegExpExecArray | undefined) {
    return (
      script !== undefined &&
      index >= script.index &&
      index < script.index + script[0].length
    );
  }

  for (const match of html.matchAll(TAG_ATTR_ASSET_RE)) {
    if (
      inside(match.index, importmapMatch) ||
      inside(match.index, prefetchMatch)
    ) continue;

    const file = match[1];

    if (file === undefined || !isValidAssetFilename(file)) return null;

    requiredFiles.push(file);
  }

  for (const match of html.matchAll(QUOTED_ASSET_REF_RE)) {
    if (inside(match.index, importmapMatch)) continue;

    const ref = match[2];

    if (ref === undefined) continue;

    const normalized = normalizeAssetReference(`/assets/${ref}`);

    if (normalized === null) return null;

    requiredFiles.push(normalized);
  }

  return { entryAsset, requiredFiles };
}

function decodeHtmlBuffer(
  rawBytes: Uint8Array,
  encoding: string | null,
): string | null {
  const normalized = encoding?.trim().toLowerCase() ?? "";

  try {
    if (normalized === "" || normalized === "identity") {
      if (rawBytes.byteLength > MAX_HTML_REWRITE_BYTES) return null;

      return Buffer.from(rawBytes).toString("utf8");
    }

    if (normalized === "br") {
      const decompressed = brotliDecompressSync(rawBytes, {
        maxOutputLength: MAX_HTML_REWRITE_BYTES,
      });

      return decompressed.toString("utf8");
    }

    if (normalized === "gzip") {
      const decompressed = gunzipSync(rawBytes, {
        maxOutputLength: MAX_HTML_REWRITE_BYTES,
      });

      return decompressed.toString("utf8");
    }

    return null;
  } catch {
    return null;
  }
}

function encodeHtmlString(
  html: string,
  encoding: string | null,
): Buffer {
  const utf8 = Buffer.from(html, "utf8");
  const normalized = encoding?.trim().toLowerCase() ?? "";

  if (normalized === "br") {
    return brotliCompressSync(utf8, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
      },
    });
  }

  if (normalized === "gzip") {
    return gzipSync(utf8, { level: 6 });
  }

  return utf8;
}

function copyVariantIfPresent(source: string, destination: string): void {
  if (!existsSync(source)) return;

  copyFileSync(source, destination);
}

export function createPublicAssetStore(
  options: CreatePublicAssetStoreOptions,
): PublicAssetStore {
  const maxManifests = options.maxManifests ?? DEFAULT_MAX_MANIFESTS;
  const now = options.now ?? Date.now;

  const runtimePruneGraceMs =
    options.pruneGraceMs ?? DEFAULT_RUNTIME_PRUNE_GRACE_MS;

  const assetsDir = join(options.dataDir, "assets");
  const manifestsDir = join(options.dataDir, "manifests");

  mkdirSync(assetsDir, { recursive: true });
  mkdirSync(manifestsDir, { recursive: true });

  const manifests = new Map<string, Set<string>>();
  const storedAssets = new Map<string, StoredAssetEntry>();

  const etagCache = new Map<
    string,
    { size: number; mtimeMs: number; etagBase: string }
  >();

  let tmpSeq = 0;

  function writeAtomic(destPath: string, data: Uint8Array | string): void {
    tmpSeq += 1;
    const tmpPath = `${destPath}.${process.pid}.${tmpSeq}.tmp`;

    try {
      if (typeof data === "string") {
        writeFileSync(tmpPath, data, "utf8");
      } else {
        writeFileSync(tmpPath, data);
      }

      renameSync(tmpPath, destPath);
    } catch (error) {
      if (existsSync(tmpPath)) {
        try {
          unlinkSync(tmpPath);
        } catch {}
      }

      throw error;
    }
  }

  function validateFileList(
    files: readonly string[],
    errorCode: "invalid-filename" | "invalid-manifest",
  ): string[] {
    if (files.length > MAX_MANIFEST_FILES) {
      throw new PublicAssetUploadError(
        "too-many-files",
        `Manifest exceeds ${MAX_MANIFEST_FILES} files`,
      );
    }

    const unique = new Set<string>();

    for (const file of files) {
      if (typeof file !== "string" || !isValidAssetFilename(file)) {
        throw new PublicAssetUploadError(
          errorCode,
          `Invalid asset filename: ${String(file)}`,
        );
      }

      unique.add(file);
    }

    return [...unique].sort();
  }

  function ingestBundleDir(bundleDir: string): string | null {
    const manifestPath = join(bundleDir, "manifest.json");

    if (!existsSync(manifestPath)) return null;

    const manifest = parseManifestJson(readFileSync(manifestPath, "utf8"));

    if (manifest === null) return null;

    const bundleAssetsDir = join(bundleDir, "assets");

    for (const file of manifest.files) {
      const sourcePath = join(bundleAssetsDir, file);

      if (!existsSync(sourcePath)) return null;

      const destPath = join(assetsDir, file);

      copyFileSync(sourcePath, destPath);
      copyVariantIfPresent(`${sourcePath}.br`, `${destPath}.br`);
      copyVariantIfPresent(`${sourcePath}.gz`, `${destPath}.gz`);
    }

    writeAtomic(
      join(manifestsDir, `${manifest.entryAsset}.json`),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    return manifest.entryAsset;
  }

  function loadAndPrune(
    pinnedEntryAsset: string | null,
    pruneGraceMs: number,
  ): void {
    const cutoffMs = now() - pruneGraceMs;

    const manifestRecords: Array<{
      manifest: PublicAssetManifest;
      fileName: string;
      mtimeMs: number;
    }> = [];

    for (const entry of readdirSync(manifestsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;

      const fullPath = join(manifestsDir, entry.name);

      if (entry.name.endsWith(".tmp")) {
        if (pruneGraceMs === 0 || statSync(fullPath).mtimeMs <= cutoffMs) {
          unlinkSync(fullPath);
        }

        continue;
      }

      if (!entry.name.endsWith(".json")) continue;

      const parsed = parseManifestJson(readFileSync(fullPath, "utf8"));

      if (parsed === null) {
        unlinkSync(fullPath);
        continue;
      }

      manifestRecords.push({
        manifest: parsed,
        fileName: entry.name,
        mtimeMs: statSync(fullPath).mtimeMs,
      });
    }

    manifestRecords.sort((a, b) => {
      if (a.manifest.entryAsset === pinnedEntryAsset) return -1;

      if (b.manifest.entryAsset === pinnedEntryAsset) return 1;

      return b.mtimeMs - a.mtimeMs;
    });

    const retained = manifestRecords.slice(0, maxManifests);
    const evicted = manifestRecords.slice(maxManifests);

    for (const item of evicted) {
      unlinkSync(join(manifestsDir, item.fileName));
    }

    manifests.clear();
    storedAssets.clear();

    const retainedFiles = new Set<string>();

    for (const item of retained) {
      const filesForManifest = new Set<string>();

      for (const file of item.manifest.files) {
        const assetPath = join(assetsDir, file);

        if (!existsSync(assetPath)) continue;

        filesForManifest.add(file);
        retainedFiles.add(file);
      }

      if (filesForManifest.has(item.manifest.entryAsset)) {
        manifests.set(item.manifest.entryAsset, filesForManifest);
      }
    }

    for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;

      const fullPath = join(assetsDir, entry.name);

      if (entry.name.endsWith(".tmp")) {
        if (pruneGraceMs === 0 || statSync(fullPath).mtimeMs <= cutoffMs) {
          unlinkSync(fullPath);
        }

        continue;
      }

      const baseName = entry.name.endsWith(".br")
        ? entry.name.slice(0, -3)
        : entry.name.endsWith(".gz")
          ? entry.name.slice(0, -3)
          : entry.name;

      if (
        !retainedFiles.has(baseName) &&
        (pruneGraceMs === 0 || statSync(fullPath).mtimeMs <= cutoffMs)
      ) {
        etagCache.delete(baseName);
        unlinkSync(fullPath);
      }
    }

    for (const file of retainedFiles) {
      const filePath = join(assetsDir, file);
      const brPath = existsSync(`${filePath}.br`) ? `${filePath}.br` : null;
      const gzPath = existsSync(`${filePath}.gz`) ? `${filePath}.gz` : null;

      const stats = statSync(filePath);
      const cached = etagCache.get(file);

      let etagBase: string;

      if (
        cached !== undefined &&
        cached.size === stats.size &&
        cached.mtimeMs === stats.mtimeMs
      ) {
        etagBase = cached.etagBase;
      } else {
        etagBase = createHash("sha256")
          .update(readFileSync(filePath))
          .digest("hex")
          .slice(0, 16);

        etagCache.set(file, {
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          etagBase,
        });
      }

      storedAssets.set(file, {
        filePath,
        brPath,
        gzPath,
        contentType: contentTypeForAsset(file),
        etagBase,
      });
    }
  }

  const pinned =
    options.bundleDir !== undefined ? ingestBundleDir(options.bundleDir) : null;

  loadAndPrune(pinned, 0);

  return {
    hasManifest(entryAsset) {
      return manifests.has(entryAsset);
    },

    manifestCount() {
      return manifests.size;
    },

    missingFiles(files) {
      const uniqueFiles = validateFileList(files, "invalid-filename");

      return uniqueFiles.filter((file) => !existsSync(join(assetsDir, file)));
    },

    stageFile({ filename, bytes, precompressed = null }) {
      if (!isValidAssetFilename(filename)) {
        throw new PublicAssetUploadError(
          "invalid-filename",
          `Invalid asset filename: ${filename}`,
        );
      }

      if (bytes.byteLength > MAX_UPLOAD_ASSET_BYTES) {
        throw new PublicAssetUploadError(
          "file-too-large",
          `Asset exceeds ${MAX_UPLOAD_ASSET_BYTES} bytes`,
        );
      }

      const destPath = join(assetsDir, filename);
      etagCache.delete(filename);

      if (precompressed === "br") {
        let raw: Buffer;

        try {
          raw = brotliDecompressSync(bytes, {
            maxOutputLength: MAX_UPLOAD_ASSET_BYTES,
          });
        } catch (error) {
          const code =
            error instanceof RangeError ||
            (error instanceof Error &&
              "code" in error &&
              error.code === "ERR_BUFFER_TOO_LARGE")
              ? "file-too-large"
              : "invalid-compressed-body";

          throw new PublicAssetUploadError(
            code,
            code === "file-too-large"
              ? `Decompressed asset exceeds ${MAX_UPLOAD_ASSET_BYTES} bytes`
              : "Invalid brotli-compressed asset payload",
          );
        }

        const gz = gzipSync(raw, { level: 6 });

        writeAtomic(destPath, raw);
        writeAtomic(`${destPath}.br`, bytes);
        writeAtomic(`${destPath}.gz`, gz);

        return {
          filename,
          rawBytes: raw.byteLength,
          hasBr: true,
          hasGz: true,
        };
      }

      writeAtomic(destPath, bytes);

      for (const suffix of [".br", ".gz"]) {
        const variantPath = `${destPath}${suffix}`;

        if (existsSync(variantPath)) {
          unlinkSync(variantPath);
        }
      }

      return {
        filename,
        rawBytes: bytes.byteLength,
        hasBr: false,
        hasGz: false,
      };
    },

    commitManifest(manifest) {
      if (
        typeof manifest.entryAsset !== "string" ||
        !isValidAssetFilename(manifest.entryAsset)
      ) {
        throw new PublicAssetUploadError(
          "invalid-manifest",
          "Invalid manifest entryAsset",
        );
      }

      if (!Array.isArray(manifest.files)) {
        throw new PublicAssetUploadError(
          "invalid-manifest",
          "Manifest files must be an array",
        );
      }

      const uniqueFiles = validateFileList(manifest.files, "invalid-manifest");

      if (!uniqueFiles.includes(manifest.entryAsset)) {
        throw new PublicAssetUploadError(
          "invalid-manifest",
          "Manifest entryAsset must be listed in files",
        );
      }

      const missing = uniqueFiles.filter(
        (file) => !existsSync(join(assetsDir, file)),
      );

      if (missing.length > 0) {
        throw new PublicAssetUploadError(
          "missing-assets",
          `Manifest references ${missing.length} missing asset(s)`,
          missing,
        );
      }

      writeAtomic(
        join(manifestsDir, `${manifest.entryAsset}.json`),
        `${JSON.stringify({ entryAsset: manifest.entryAsset, files: uniqueFiles }, null, 2)}\n`,
      );

      loadAndPrune(manifest.entryAsset, runtimePruneGraceMs);

      return {
        entryAsset: manifest.entryAsset,
        fileCount: uniqueFiles.length,
        manifestCount: manifests.size,
      };
    },

    serve(request, url) {
      const baseCors = corsHeaders();

      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            ...baseCors,
            vary: "Origin",
          },
        });
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed\n", {
          status: 405,
          headers: {
            ...baseCors,
            allow: "GET, HEAD, OPTIONS",
          },
        });
      }

      if (!url.pathname.startsWith("/assets/")) {
        return new Response("Not Found\n", { status: 404, headers: baseCors });
      }

      const filename = url.pathname.slice("/assets/".length);

      if (!isValidAssetFilename(filename)) {
        return new Response("Not Found\n", { status: 404, headers: baseCors });
      }

      const entry = storedAssets.get(filename);

      if (entry === undefined) {
        return new Response("Not Found\n", { status: 404, headers: baseCors });
      }

      const negotiated = negotiateAssetEncoding(
        request.headers.get("accept-encoding"),
      );

      let selectedPath = entry.filePath;
      let contentEncoding: "br" | "gzip" | null = null;

      if (negotiated === "br" && entry.brPath !== null) {
        selectedPath = entry.brPath;
        contentEncoding = "br";
      } else if (
        (negotiated === "gzip" || negotiated === "br") &&
        entry.gzPath !== null
      ) {
        selectedPath = entry.gzPath;
        contentEncoding = "gzip";
      }

      const etag = `"pub-${entry.etagBase}-${contentEncoding ?? "id"}"`;

      if (
        etagMatchesIfNoneMatch(request.headers.get("if-none-match"), etag)
      ) {
        return new Response(null, {
          status: 304,
          headers: {
            ...baseCors,
            etag,
            "cache-control": "public, max-age=31536000, immutable",
            vary: "Accept-Encoding",
          },
        });
      }

      const bytes = readFileSync(selectedPath);
      const headers = new Headers(baseCors);

      headers.set("content-type", entry.contentType);
      headers.set("content-length", String(bytes.byteLength));
      headers.set("etag", etag);
      headers.set("cache-control", "public, max-age=31536000, immutable");
      headers.set("vary", "Accept-Encoding");
      headers.set("x-content-type-options", "nosniff");

      if (contentEncoding !== null) {
        headers.set("content-encoding", contentEncoding);
      }

      return new Response(request.method === "HEAD" ? null : bytes, {
        status: 200,
        headers,
      });
    },

    async rewriteHtmlIfMatched(response, cdnOrigin) {
      if (cdnOrigin === null || cdnOrigin === "") return response;

      if (response.status !== 200 || response.body === null) return response;

      const contentType = response.headers.get("content-type") ?? "";

      if (!contentType.toLowerCase().includes("text/html")) return response;

      const encoding = response.headers.get("content-encoding");
      const normalizedEncoding = encoding?.trim().toLowerCase() ?? "";

      if (
        normalizedEncoding !== "" &&
        normalizedEncoding !== "identity" &&
        normalizedEncoding !== "br" &&
        normalizedEncoding !== "gzip"
      ) {
        return response;
      }

      const declaredLength = response.headers.get("content-length");

      if (
        declaredLength !== null &&
        Number.isFinite(Number(declaredLength)) &&
        Number(declaredLength) > MAX_HTML_REWRITE_BYTES
      ) {
        return response;
      }

      const rawBytes = new Uint8Array(await response.arrayBuffer());

      const passthrough = () =>
        new Response(rawBytes, {
          status: response.status,
          statusText: response.statusText,
          headers: new Headers(response.headers),
        });

      const html = decodeHtmlBuffer(rawBytes, encoding);

      if (html === null) return passthrough();

      const targets = extractVerifiedAssetTargets(html);

      if (targets === null) return passthrough();

      const manifestFiles = manifests.get(targets.entryAsset);

      if (manifestFiles === undefined) return passthrough();

      for (const file of targets.requiredFiles) {
        if (!manifestFiles.has(file)) return passthrough();
      }

      const normalizedOrigin = cdnOrigin.replace(/\/+$/u, "");

      const withAssets = html.replace(
        QUOTED_ASSET_PREFIX_RE,
        `$1${normalizedOrigin}/assets/`,
      );

      const rewrittenHtml = withAssets.replace(
        /<head\b[^>]*>/iu,
        (headTag) =>
          `${headTag}<link rel="preconnect" href="${normalizedOrigin}" crossorigin>`,
      );

      const encoded = encodeHtmlString(rewrittenHtml, encoding);
      const headers = new Headers(response.headers);

      headers.delete("etag");
      headers.set("content-length", String(encoded.byteLength));
      headers.set("x-omnyo-asset-cdn", "hit");

      return new Response(new Uint8Array(encoded), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
  };
}
