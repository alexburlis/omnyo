export type NegotiatedAssetEncoding = "br" | "gzip" | "identity";

export const DEFAULT_ASSET_CACHE_MAX_BYTES = 64 * 1024 * 1024;

export const DEFAULT_ASSET_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;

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

interface StoredAssetEntry extends CachedImmutableAsset {
  bytes: number;
  expiresAt: number;
}

export interface ImmutableAssetCache {
  readonly maxEntryBytes: number;
  key(
    routingKey: string,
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
  ttlMs?: number;
  now?: () => number;
}): ImmutableAssetCache {
  const maxBytes = options?.maxBytes ?? DEFAULT_ASSET_CACHE_MAX_BYTES;

  const maxEntryBytes =
    options?.maxEntryBytes ?? DEFAULT_ASSET_CACHE_MAX_ENTRY_BYTES;

  const ttlMs = options?.ttlMs ?? DEFAULT_ASSET_CACHE_TTL_MS;
  const now = options?.now ?? Date.now;

  const entries = new Map<string, StoredAssetEntry>();
  let totalBytes = 0;

  function remove(key: string, entry: StoredAssetEntry): void {
    if (entries.delete(key)) {
      totalBytes = Math.max(0, totalBytes - entry.bytes);
    }
  }

  return {
    maxEntryBytes,
    key(routingKey, pathname, encoding) {
      return `${routingKey}\u0000${encoding}\u0000${pathname}`;
    },
    get(key) {
      const entry = entries.get(key);

      if (entry === undefined) return null;

      if (now() >= entry.expiresAt) {
        remove(key, entry);

        return null;
      }

      entries.delete(key);
      entries.set(key, entry);

      return entry;
    },
    set(key, entry) {
      const bytes = entry.body.byteLength;

      if (bytes > maxEntryBytes || bytes > maxBytes) {
        return false;
      }

      const existing = entries.get(key);

      if (existing !== undefined) {
        remove(key, existing);
      }

      while (entries.size > 0 && totalBytes + bytes > maxBytes) {
        const oldestKey = entries.keys().next().value;

        if (oldestKey === undefined) break;
        const oldest = entries.get(oldestKey);

        if (oldest !== undefined) {
          remove(oldestKey, oldest);
        }
      }

      entries.set(key, {
        ...entry,
        bytes,
        expiresAt: now() + ttlMs,
      });
      totalBytes += bytes;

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
      totalBytes = 0;
    },
  };
}
