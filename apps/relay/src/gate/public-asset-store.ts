import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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

const MAX_HTML_REWRITE_BYTES = 256 * 1024;

const SAFE_ASSET_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const ENTRY_SCRIPT_RE =
  /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\/assets\/([^"'?#]+\.js)["'][^>]*>/u;

const IMPORTMAP_RE =
  /<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/iu;

const PREFETCH_MANIFEST_RE =
  /<script\b[^>]*\bid=["']omnyo-prefetch-manifest["'][^>]*>([\s\S]*?)<\/script>/iu;

const TAG_ATTR_ASSET_RE =
  /\b(?:src|href)=["']\/assets\/([^"'?#]+)["']/giu;

const QUOTED_ASSET_PREFIX_RE = /(["'])\/assets\//gu;

export interface PublicAssetManifest {
  readonly entryAsset: string;
  readonly files: readonly string[];
}

export interface CreatePublicAssetStoreOptions {
  readonly bundleDir?: string;
  readonly dataDir: string;
  readonly maxManifests?: number;
}

export interface PublicAssetStore {
  serve(request: Request, url: URL): Response;
  rewriteHtmlIfMatched(
    response: Response,
    cdnOrigin: string | null,
  ): Promise<Response>;
  hasManifest(entryAsset: string): boolean;
  manifestCount(): number;
}

interface StoredAssetEntry {
  readonly filePath: string;
  readonly brPath: string | null;
  readonly gzPath: string | null;
  readonly contentType: string;
  readonly etagBase: string;
}

function isValidAssetFilename(name: string): boolean {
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

function parseManifestJson(raw: string): PublicAssetManifest | null {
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
  const entryMatch = ENTRY_SCRIPT_RE.exec(html);

  if (entryMatch === null || entryMatch[1] === undefined) return null;

  const entryAsset = entryMatch[1];

  if (!isValidAssetFilename(entryAsset)) return null;

  const requiredFiles: string[] = [entryAsset];

  const importmapMatch = IMPORTMAP_RE.exec(html);

  if (importmapMatch !== null && importmapMatch[1] !== undefined) {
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

  const prefetchMatch = PREFETCH_MANIFEST_RE.exec(html);

  if (prefetchMatch !== null && prefetchMatch[1] !== undefined) {
    try {
      const prefetchJson: unknown = JSON.parse(prefetchMatch[1]);

      if (!collectStringAssetRefs(prefetchJson, requiredFiles)) {
        return null;
      }
    } catch {
      return null;
    }
  }

  const htmlWithoutInlineScripts = html
    .replace(IMPORTMAP_RE, "")
    .replace(PREFETCH_MANIFEST_RE, "");

  for (const match of htmlWithoutInlineScripts.matchAll(TAG_ATTR_ASSET_RE)) {
    const file = match[1];

    if (file === undefined || !isValidAssetFilename(file)) return null;

    requiredFiles.push(file);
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
  const assetsDir = join(options.dataDir, "assets");
  const manifestsDir = join(options.dataDir, "manifests");

  mkdirSync(assetsDir, { recursive: true });
  mkdirSync(manifestsDir, { recursive: true });

  const manifests = new Map<string, Set<string>>();
  const storedAssets = new Map<string, StoredAssetEntry>();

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

    writeFileSync(
      join(manifestsDir, `${manifest.entryAsset}.json`),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    return manifest.entryAsset;
  }

  function loadAndPrune(pinnedEntryAsset: string | null): void {
    const manifestRecords: Array<{
      manifest: PublicAssetManifest;
      fileName: string;
      mtimeMs: number;
    }> = [];

    for (const entry of readdirSync(manifestsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;

      const fullPath = join(manifestsDir, entry.name);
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

      const baseName = entry.name.endsWith(".br")
        ? entry.name.slice(0, -3)
        : entry.name.endsWith(".gz")
          ? entry.name.slice(0, -3)
          : entry.name;

      if (!retainedFiles.has(baseName)) {
        unlinkSync(join(assetsDir, entry.name));
      }
    }

    for (const file of retainedFiles) {
      const filePath = join(assetsDir, file);
      const brPath = existsSync(`${filePath}.br`) ? `${filePath}.br` : null;
      const gzPath = existsSync(`${filePath}.gz`) ? `${filePath}.gz` : null;

      const etagBase = createHash("sha256")
        .update(readFileSync(filePath))
        .digest("hex")
        .slice(0, 16);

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

  loadAndPrune(pinned);

  return {
    hasManifest(entryAsset) {
      return manifests.has(entryAsset);
    },

    manifestCount() {
      return manifests.size;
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
