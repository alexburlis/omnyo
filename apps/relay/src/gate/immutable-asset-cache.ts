import { createHash } from "node:crypto";

export type NegotiatedAssetEncoding = "br" | "gzip" | "identity";

export type CachedAssetRole = "owner" | "admin" | "member" | "anon";

export const DEFAULT_ASSET_CACHE_MAX_BYTES = 128 * 1024 * 1024;

export const DEFAULT_ASSET_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;

export const DEFAULT_ASSET_CACHE_MAX_ENTRIES = 100_000;

export const DEFAULT_ASSET_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const RELAY_ASSET_CACHE_HEADER = "x-omnyo-relay-cache";

const PRESERVED_ASSET_HEADERS = [
  "content-type",
  "content-encoding",
  "cache-control",
  "etag",
  "vary",
  "content-length",
] as const;

const ALLOWED_VARY_HEADERS = new Set(["accept-encoding", "origin"]);

export interface CachedImmutableAsset {
  headers: Array<[string, string]>;
  body: Uint8Array;
  etag: string | null;
}

interface StoredAssetBlob {
  body: Uint8Array;
  bytes: number;
  refCount: number;
}

interface StoredAssetEntry {
  headers: Array<[string, string]>;
  etag: string | null;
  blobHash: string;
  expiresAt: number;
}

export interface ImmutableAssetCache {
  readonly maxEntryBytes: number;
  key(
    routingKey: string,
    role: CachedAssetRole,
    pathname: string,
    encoding: NegotiatedAssetEncoding,
  ): string;
  get(key: string): CachedImmutableAsset | null;
  set(key: string, entry: CachedImmutableAsset): boolean;
  sizeBytes(): number;
  count(): number;
  clear(): void;
}

function parseEncodingQuality(rawParams: string[]): number {
  for (const param of rawParams) {
    const trimmed = param.trim().toLowerCase();

    if (!trimmed.startsWith("q=")) continue;
    const parsed = Number.parseFloat(trimmed.slice(2));

    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  return 1;
}

export function negotiateAssetEncoding(
  acceptEncoding: string | null,
): NegotiatedAssetEncoding {
  if (acceptEncoding === null || acceptEncoding.trim() === "") {
    return "identity";
  }

  let brQ: number | null = null;
  let gzipQ: number | null = null;
  let wildcardQ = 0;

  for (const rawItem of acceptEncoding.split(",")) {
    const parts = rawItem.split(";");
    const token = (parts[0] ?? "").trim().toLowerCase();

    if (token === "") continue;
    const q = parseEncodingQuality(parts.slice(1));

    if (token === "br") brQ = q;
    else if (token === "gzip") gzipQ = q;
    else if (token === "*") wildcardQ = q;
  }

  const effectiveBr = brQ !== null ? brQ : wildcardQ;
  const effectiveGzip = gzipQ !== null ? gzipQ : wildcardQ;

  if (effectiveBr > 0 && effectiveBr >= effectiveGzip) return "br";

  if (effectiveGzip > 0) return "gzip";

  return "identity";
}

function cacheControlDirectives(headerValue: string | null): Set<string> {
  const directives = new Set<string>();

  if (headerValue === null) return directives;

  for (const part of headerValue.split(",")) {
    const name = part.split("=", 1)[0]?.trim().toLowerCase() ?? "";

    if (name !== "") directives.add(name);
  }

  return directives;
}

export function isCacheableImmutableAssetResponse(
  response: Response,
  maxEntryBytes: number,
): boolean {
  if (response.status !== 200) return false;

  if (
    response.headers.has("set-cookie") ||
    response.headers.has("set-cookie2")
  ) {
    return false;
  }

  const directives = cacheControlDirectives(
    response.headers.get("cache-control"),
  );

  if (
    !directives.has("public") ||
    !directives.has("immutable") ||
    directives.has("private") ||
    directives.has("no-store") ||
    directives.has("no-cache")
  ) {
    return false;
  }

  const vary = response.headers.get("vary");

  if (vary !== null) {
    for (const token of vary.split(",")) {
      const normalized = token.trim().toLowerCase();

      if (normalized !== "" && !ALLOWED_VARY_HEADERS.has(normalized)) {
        return false;
      }
    }
  }

  const contentLength = response.headers.get("content-length");

  if (contentLength !== null) {
    const parsedLength = Number(contentLength.trim());

    if (
      !Number.isInteger(parsedLength) ||
      parsedLength < 0 ||
      parsedLength > maxEntryBytes
    ) {
      return false;
    }
  }

  return true;
}

export function extractCachedAssetHeaders(
  headers: Headers,
  bodyLength: number,
): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];

  for (const name of PRESERVED_ASSET_HEADERS) {
    const value = headers.get(name);

    if (value !== null) {
      pairs.push([name, value]);
    }
  }

  if (!headers.has("content-length")) {
    pairs.push(["content-length", String(bodyLength)]);
  }

  return pairs;
}

function stripWeakTag(tag: string): string {
  const trimmed = tag.trim();

  return trimmed.startsWith("W/") || trimmed.startsWith("w/")
    ? trimmed.slice(2).trim()
    : trimmed;
}

export function etagMatchesIfNoneMatch(
  ifNoneMatch: string | null,
  etag: string | null,
): boolean {
  if (ifNoneMatch === null || etag === null) return false;

  const trimmed = ifNoneMatch.trim();

  if (trimmed === "") return false;

  if (trimmed === "*") return true;

  const target = stripWeakTag(etag);

  for (const candidate of trimmed.split(",")) {
    if (stripWeakTag(candidate) === target) {
      return true;
    }
  }

  return false;
}

export function createImmutableAssetCache(options?: {
  maxBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}): ImmutableAssetCache {
  const maxBytes = options?.maxBytes ?? DEFAULT_ASSET_CACHE_MAX_BYTES;

  const maxEntryBytes =
    options?.maxEntryBytes ?? DEFAULT_ASSET_CACHE_MAX_ENTRY_BYTES;

  const maxEntries = options?.maxEntries ?? DEFAULT_ASSET_CACHE_MAX_ENTRIES;
  const ttlMs = options?.ttlMs ?? DEFAULT_ASSET_CACHE_TTL_MS;
  const now = options?.now ?? Date.now;

  const entries = new Map<string, StoredAssetEntry>();
  const blobs = new Map<string, StoredAssetBlob>();
  let totalBytes = 0;

  function remove(key: string, entry: StoredAssetEntry): void {
    if (!entries.delete(key)) return;
    const blob = blobs.get(entry.blobHash);

    if (blob === undefined) return;
    blob.refCount -= 1;

    if (blob.refCount <= 0) {
      blobs.delete(entry.blobHash);
      totalBytes = Math.max(0, totalBytes - blob.bytes);
    }
  }

  return {
    maxEntryBytes,
    key(routingKey, role, pathname, encoding) {
      return `${routingKey}\u0000${role}\u0000${encoding}\u0000${pathname}`;
    },
    get(key) {
      const entry = entries.get(key);

      if (entry === undefined) return null;

      if (now() >= entry.expiresAt) {
        remove(key, entry);

        return null;
      }

      const blob = blobs.get(entry.blobHash);

      if (blob === undefined) {
        entries.delete(key);

        return null;
      }

      entries.delete(key);
      entries.set(key, entry);

      return {
        headers: entry.headers,
        body: blob.body,
        etag: entry.etag,
      };
    },
    set(key, entry) {
      const bytes = entry.body.byteLength;

      if (bytes > maxEntryBytes || bytes > maxBytes || maxEntries <= 0) {
        return false;
      }

      const existing = entries.get(key);

      if (existing !== undefined) {
        remove(key, existing);
      }

      const blobHash = createHash("sha256").update(entry.body).digest("hex");
      const existingBlob = blobs.get(blobHash);
      const addedBytes = existingBlob === undefined ? bytes : 0;

      while (
        entries.size > 0 &&
        (totalBytes + addedBytes > maxBytes || entries.size >= maxEntries)
      ) {
        const oldestKey = entries.keys().next().value;

        if (oldestKey === undefined) break;
        const oldest = entries.get(oldestKey);

        if (oldest !== undefined) {
          remove(oldestKey, oldest);
        }
      }

      let blob = blobs.get(blobHash);

      if (blob === undefined) {
        blob = { body: entry.body, bytes, refCount: 0 };
        blobs.set(blobHash, blob);
        totalBytes += bytes;
      }

      blob.refCount += 1;

      entries.set(key, {
        headers: entry.headers,
        etag: entry.etag,
        blobHash,
        expiresAt: now() + ttlMs,
      });

      return true;
    },
    sizeBytes() {
      return totalBytes;
    },
    count() {
      return entries.size;
    },
    clear() {
      entries.clear();
      blobs.clear();
      totalBytes = 0;
    },
  };
}
