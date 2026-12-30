import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { constants, zstdCompress, zstdDecompress } from "node:zlib";

const compress = promisify(zstdCompress);

const decompress = promisify(zstdDecompress);

export const MODELS_DIGEST_HEADER = "x-omnyo-models-digest";

export const RESPONSES_ROUTE = "/v1/responses";

export const HISTORY_ROUTE = "/v1/responses/history";

export const HISTORY_HEADER = "x-omnyo-history";

export const HISTORY_ENCODING_HEADER = "x-omnyo-history-encoding";

export const HISTORY_OFFER = "offer-v2";

export const HISTORY_PACKED = "patch-zstd-v2";

export const HISTORY_IMAGES = "images-v1";

export const HISTORY_IMAGES_PACKED = "images-zstd-v1";

export const HISTORY_CHUNKS_HEADER = "x-omnyo-history-chunks";

export const HISTORY_CHUNKS = "chunks-v1";

export const HISTORY_CHUNKS_PACKED = "chunks-zstd-v1";

export const HISTORY_MISS = "miss-v1";

export const MAX_HISTORY_BYTES = 64 * 1024 * 1024;

export const MAX_HISTORY_PATCH_BYTES = 16 * 1024 * 1024;

const ZSTD_LIMITS = {
  maxOutputLength: MAX_HISTORY_BYTES,
  chunkSize: 256 * 1024,
};

const FAST_ZSTD = {
  ...ZSTD_LIMITS,
  params: { [constants.ZSTD_c_compressionLevel]: 1 },
};

const CACHE_BYTES = 12 * 1024 * 1024;

const CACHE_ENTRIES = 12;

const MAX_SCOPE_ENTRIES = 4;

const CACHE_TTL_MS = 5 * 60_000;

export function eligibleHistorySize(size: number): boolean {
  return (
    Number.isSafeInteger(size) && size >= 64 * 1024 && size <= MAX_HISTORY_BYTES
  );
}

export function isPooledCodexRunToken(token: string): boolean {
  const parts = token.split(".");

  if (parts.length !== 3 || parts[0] !== "run1" || !parts[1] || !parts[2]) {
    return false;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as {
      purpose?: unknown;
      sessionId?: unknown;
    };

    return parsed.purpose === "actor-codex-pool" || parsed.sessionId === null;
  } catch {
    return false;
  }
}

export function historyScope(
  token: string,
  encoding: string | undefined | null,
  threadHint?: string | null,
): string {
  const hash = createHash("sha256")
    .update(token)
    .update("\0")
    .update(encoding ?? "");

  if (threadHint) {
    hash.update("\0").update(threadHint);
  }

  return hash.digest("hex");
}

export interface HistoryEntry {
  readonly bytes: Uint8Array;
  readonly digest: string;
}

export function historyEntry(bytes: Uint8Array): HistoryEntry {
  return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
}

export async function historyFromWire(
  bytes: Uint8Array,
  encoding: string | null | undefined,
): Promise<HistoryEntry | null> {
  if (!eligibleHistorySize(bytes.byteLength)) return null;

  if (encoding?.toLowerCase() !== "zstd") return historyEntry(bytes);

  try {
    const decoded = await decompress(bytes, ZSTD_LIMITS);

    return eligibleHistorySize(decoded.length) ? historyEntry(decoded) : null;
  } catch {
    return null;
  }
}

export async function historyToWire(
  entry: HistoryEntry,
  encoding: string | null,
): Promise<Uint8Array | null> {
  if (encoding?.toLowerCase() !== "zstd") return entry.bytes;

  try {
    return await compress(entry.bytes, FAST_ZSTD);
  } catch {
    return null;
  }
}

export function historyAck(entry: HistoryEntry, chunks = false): string {
  return (chunks ? "ack-chunks-v1=" : "ack-v2=") + entry.digest;
}

export interface HistoryCacheOptions {
  maxBytes?: number;
  maxEntries?: number;
  maxScopeEntries?: number;
}

export type HistoryBaseLookup =
  | HistoryEntry
  | undefined
  | ((digest: string) => HistoryEntry | undefined);

function cacheKey(scope: string, digest: string): string {
  return `${scope}\0${digest}`;
}

function historyLifetime(side: "sender" | "receiver"): number {
  return side === "sender" ? CACHE_TTL_MS - 20_000 : CACHE_TTL_MS;
}

export class HistoryCache {
  readonly chunks: HistoryChunks;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly maxScopeEntries: number;
  private readonly entries = new Map<
    string,
    { scope: string; entry: HistoryEntry; timer: NodeJS.Timeout }
  >();
  private size = 0;

  /** Reserve time between insertion, receiving the ACK and the next upload. */
  constructor(
    private readonly side: "sender" | "receiver" = "receiver",
    options?: HistoryCacheOptions,
  ) {
    this.chunks = new HistoryChunks(side);
    this.maxBytes = options?.maxBytes ?? CACHE_BYTES;
    this.maxEntries = options?.maxEntries ?? CACHE_ENTRIES;
    this.maxScopeEntries = options?.maxScopeEntries ?? MAX_SCOPE_ENTRIES;
  }

  private deleteKey(key: string): void {
    const existing = this.entries.get(key);

    if (!existing) return;
    clearTimeout(existing.timer);
    this.size -= existing.entry.bytes.byteLength;
    this.entries.delete(key);
  }

  private scopeCount(scope: string): number {
    let count = 0;

    for (const item of this.entries.values()) {
      if (item.scope === scope) count++;
    }

    return count;
  }

  private oldestScopeKey(scope: string): string | undefined {
    for (const [key, item] of this.entries) {
      if (item.scope === scope) return key;
    }

    return undefined;
  }

  get(scope: string): HistoryEntry | undefined {
    let latest: HistoryEntry | undefined;

    for (const item of this.entries.values()) {
      if (item.scope === scope) latest = item.entry;
    }

    return latest;
  }

  getByDigest(scope: string, digest: string): HistoryEntry | undefined {
    return this.entries.get(cacheKey(scope, digest))?.entry;
  }

  list(scope: string): HistoryEntry[] {
    const matches: HistoryEntry[] = [];

    for (const item of this.entries.values()) {
      if (item.scope === scope) matches.push(item.entry);
    }

    matches.reverse();

    return matches;
  }

  set(scope: string, entry: HistoryEntry, chunks = false): void {
    if (!eligibleHistorySize(entry.bytes.byteLength)) return;

    if (chunks) this.chunks.remember(scope, entry);
    else if (this.side === "sender") this.chunks.clear(scope);

    if (
      entry.bytes.byteLength > this.maxBytes ||
      this.maxEntries <= 0 ||
      this.maxScopeEntries <= 0
    ) {
      return;
    }

    const key = cacheKey(scope, entry.digest);
    this.deleteKey(key);

    while (this.scopeCount(scope) >= this.maxScopeEntries) {
      const oldest = this.oldestScopeKey(scope);

      if (oldest === undefined) break;
      this.deleteKey(oldest);
    }

    while (
      this.entries.size >= this.maxEntries ||
      this.size + entry.bytes.byteLength > this.maxBytes
    ) {
      const oldest = this.entries.keys().next();

      if (oldest.done) break;
      this.deleteKey(oldest.value);
    }

    const timer = setTimeout(
      () => this.deleteKey(key),
      historyLifetime(this.side),
    ).unref();

    this.entries.set(key, { scope, entry, timer });
    this.size += entry.bytes.byteLength;
  }

  delete(scope: string, digest?: string): void {
    if (digest !== undefined) {
      this.deleteKey(cacheKey(scope, digest));

      return;
    }

    this.chunks.clear(scope);
    const keys: string[] = [];

    for (const [key, item] of this.entries) {
      if (item.scope === scope) keys.push(key);
    }

    for (const key of keys) this.deleteKey(key);
  }

  clear(): void {
    this.chunks.clear();

    for (const key of [...this.entries.keys()]) this.deleteKey(key);
  }
}

const HEADER_BYTES = 12 + 2 * 32;

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function matchingBytes(
  a: Buffer,
  b: Buffer,
  i: number,
  j: number,
  backwards: boolean,
): number {
  const limit = backwards
    ? Math.min(i, j)
    : Math.min(a.length - i, b.length - j);

  let matched = 0;

  for (let step = 65536; step > 0; step >>= 1) {
    while (matched + step <= limit) {
      const offset = backwards ? -matched - step : matched;
      const first = i + offset;
      const second = j + offset;

      if (a.compare(b, second, second + step, first, first + step) !== 0) break;
      matched += step;
    }
  }

  return matched;
}

export function encodeHistory(
  base: HistoryEntry,
  current: HistoryEntry,
  wireBytes = current.bytes.byteLength,
): Buffer | null {
  const previous = asBuffer(base.bytes);
  const next = asBuffer(current.bytes);

  if (
    !eligibleHistorySize(previous.length) ||
    !eligibleHistorySize(next.length)
  )
    return null;

  const window = next.subarray(0, 512 * 1024);

  for (const anchor of [4096, 64 * 1024, 128 * 1024, 256 * 1024]) {
    if (anchor + 64 > previous.length) break;
    const sample = previous.subarray(anchor, anchor + 64);

    const at = window.subarray(anchor, anchor + 64).equals(sample)
      ? anchor
      : window.indexOf(sample);

    if (at < 0) continue;
    const left = matchingBytes(previous, next, anchor, at, true);
    const length = left + matchingBytes(previous, next, anchor, at, false);

    if (length < Math.max(16 * 1024, next.length / 8)) continue;

    const patchBytes = HEADER_BYTES + next.length - length;

    if (patchBytes > MAX_HISTORY_PATCH_BYTES || patchBytes >= wireBytes)
      continue;

    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt32LE(anchor - left, 0);
    header.writeUInt32LE(at - left, 4);
    header.writeUInt32LE(length, 8);
    header.write(base.digest, 12, "hex");
    header.write(current.digest, 44, "hex");

    return Buffer.concat([
      header,
      next.subarray(0, at - left),
      next.subarray(at - left + length),
    ]);
  }

  return null;
}

export function decodeHistory(
  base: HistoryEntry | undefined,
  patch: Uint8Array,
): HistoryEntry | null {
  if (
    !base ||
    patch.byteLength < HEADER_BYTES ||
    patch.byteLength > MAX_HISTORY_PATCH_BYTES
  )
    return null;
  const data = asBuffer(patch);
  const start = data.readUInt32LE(0);
  const prefix = data.readUInt32LE(4);
  const length = data.readUInt32LE(8);
  const literal = data.subarray(HEADER_BYTES);

  if (
    length === 0 ||
    start + length > base.bytes.byteLength ||
    prefix > literal.length ||
    !eligibleHistorySize(length + literal.length) ||
    data.toString("hex", 12, 44) !== base.digest
  )
    return null;

  const restored = historyEntry(
    Buffer.concat([
      literal.subarray(0, prefix),
      base.bytes.subarray(start, start + length),
      literal.subarray(prefix),
    ]),
  );

  return restored.digest === data.toString("hex", 44, HEADER_BYTES)
    ? restored
    : null;
}

export interface HistoryPatch {
  body: Buffer;
  compressed: boolean;
  kind?: "images" | "chunks";
}

export function historyMarker(patch: HistoryPatch | null): string {
  if (patch?.kind === "chunks")
    return patch.compressed ? HISTORY_CHUNKS_PACKED : HISTORY_CHUNKS;

  if (patch?.kind === "images")
    return patch.compressed ? HISTORY_IMAGES_PACKED : HISTORY_IMAGES;

  return patch?.compressed ? HISTORY_PACKED : HISTORY_OFFER;
}

/** Decoded patch literals include base64 even on a Zstd request. */
export async function packHistory(patch: Buffer): Promise<HistoryPatch> {
  if (patch.length >= 1024) {
    try {
      const body = await compress(patch, FAST_ZSTD);

      if (body.length < patch.length) return { body, compressed: true };
    } catch {
      // INVARIANT: The uncompressed patch already fits the route limit.
    }
  }

  return { body: patch, compressed: false };
}

async function unpack(
  body: Uint8Array,
  compressed: boolean,
): Promise<Buffer | null> {
  if (body.byteLength > MAX_HISTORY_PATCH_BYTES) return null;

  if (!compressed) return asBuffer(body);

  try {
    return await decompress(body, {
      ...ZSTD_LIMITS,
      maxOutputLength: MAX_HISTORY_PATCH_BYTES,
    });
  } catch {
    return null;
  }
}

function resolveBase(
  base: HistoryBaseLookup,
  patch: Uint8Array,
): HistoryEntry | undefined {
  if (typeof base !== "function") return base;

  if (patch.byteLength < HEADER_BYTES) return undefined;

  return base(asBuffer(patch).toString("hex", 12, 44));
}

export async function unpackHistory(
  base: HistoryBaseLookup,
  body: Uint8Array,
  compressed: boolean,
): Promise<HistoryEntry | null> {
  if (!base) return null;
  const patch = await unpack(body, compressed);

  if (!patch) return null;

  const resolvedBase = resolveBase(base, patch);

  return resolvedBase ? decodeHistory(resolvedBase, patch) : null;
}

/** Kind, count and the final request SHA-256. Only canonical base64 bytes are removed. */
const IMAGE_HEADER = 34;

/** Original byte offset, encoded length and opaque ticket. */
const IMAGE_RECORD = 24;

const MAX_IMAGES = 16;

export interface ImageOffer {
  ticket: string;
  digest: string;
  encodedLength: number;
}

export function imageOffer(ticket: string, bytes: Uint8Array): ImageOffer {
  const encoded = asBuffer(bytes).toString("base64");

  return {
    ticket,
    encodedLength: encoded.length,
    digest: createHash("sha256").update(encoded).digest("hex"),
  };
}

export async function packImageHistory(
  entry: HistoryEntry,
  patch: Buffer | null,
  offers: readonly ImageOffer[],
  wireLength: number,
): Promise<HistoryPatch | null> {
  const source = patch ?? asBuffer(entry.bytes);
  const records: Buffer[] = [];
  const chunks: Buffer[] = [];
  let cursor = 0;
  let scan = patch ? HEADER_BYTES : 0;
  let removed = 0;

  while (records.length < MAX_IMAGES) {
    const start = source.indexOf('"data:image/', scan);

    if (start < 0) break;
    scan = start + 12;
    const prefix = source.subarray(scan, scan + 64).indexOf(";base64,");

    if (prefix < 0) continue;
    const offset = scan + prefix + 8;
    const end = source.indexOf(34, offset);

    if (end < 0) break;
    scan = end + 1;
    const length = end - offset;

    if (!offers.some((offer) => offer.encodedLength === length)) continue;

    const digest = createHash("sha256")
      .update(source.subarray(offset, end))
      .digest("hex");

    const offer = offers.find((item) => item.digest === digest);

    if (!offer || !/^[a-f0-9]{32}$/u.test(offer.ticket)) continue;
    const record = Buffer.alloc(IMAGE_RECORD);
    record.writeUInt32LE(offset);
    record.writeUInt32LE(length, 4);
    record.write(offer.ticket, 8, "hex");
    records.push(record);
    chunks.push(source.subarray(cursor, offset));
    cursor = end;
    removed += length;
  }

  if (
    !records.length ||
    source.length - removed + IMAGE_HEADER + records.length * IMAGE_RECORD >
      MAX_HISTORY_PATCH_BYTES
  )
    return null;
  const header = Buffer.alloc(IMAGE_HEADER);
  header[0] = patch ? 1 : 0;
  header[1] = records.length;
  header.write(entry.digest, 2, "hex");

  const encoded = await packHistory(
    Buffer.concat([header, ...records, ...chunks, source.subarray(cursor)]),
  );

  return encoded.body.length < wireLength
    ? { ...encoded, kind: "images" }
    : null;
}

export type ResolveImage = (
  ticket: string,
  encodedLength: number,
) => Promise<Uint8Array | null>;

export async function unpackImageHistory(
  base: HistoryBaseLookup,
  body: Uint8Array,
  compressed: boolean,
  resolve: ResolveImage,
): Promise<HistoryEntry | null> {
  const data = await unpack(body, compressed);

  if (!data || data.length < IMAGE_HEADER) return null;
  const kind = data[0]!;
  const count = data[1]!;

  if (kind > 1 || (kind === 1 && !base) || count === 0 || count > MAX_IMAGES)
    return null;
  const headerBytes = IMAGE_HEADER + count * IMAGE_RECORD;

  if (data.length < headerBytes) return null;
  const literal = data.subarray(headerBytes);

  const resolvedBase = kind
    ? literal.length >= HEADER_BYTES
      ? resolveBase(base, literal)
      : undefined
    : undefined;

  if (kind === 1 && !resolvedBase) return null;
  const refs = [];
  let size = literal.length;
  let previousEnd = kind ? HEADER_BYTES : 0;

  for (let i = 0; i < count; ++i) {
    const at = IMAGE_HEADER + i * IMAGE_RECORD;
    const offset = data.readUInt32LE(at);
    const length = data.readUInt32LE(at + 4);

    if (offset < previousEnd || offset > size || length === 0 || length % 4)
      return null;
    size += length;

    if (size > (kind ? MAX_HISTORY_PATCH_BYTES : MAX_HISTORY_BYTES))
      return null;
    refs.push({
      offset,
      length,
      ticket: data.toString("hex", at + 8, at + IMAGE_RECORD),
    });
    previousEnd = offset + length;
  }

  if (!kind && !eligibleHistorySize(size)) return null;
  const restored = Buffer.alloc(size);
  let read = 0;
  let written = 0;

  for (let i = 0; i < refs.length; i += 4) {
    const batch = refs.slice(i, i + 4);

    const images = await Promise.all(
      batch.map((ref) => resolve(ref.ticket, ref.length)),
    );

    for (const [j, ref] of batch.entries()) {
      const bytes = images[j];

      if (!bytes || 4 * Math.ceil(bytes.byteLength / 3) !== ref.length)
        return null;
      const n = ref.offset - written;
      literal.copy(restored, written, read, read + n);
      read += n;
      restored.write(asBuffer(bytes).toString("base64"), ref.offset, "ascii");
      written = ref.offset + ref.length;
    }
  }

  literal.copy(restored, written, read);

  const result = kind
    ? decodeHistory(resolvedBase, restored)
    : historyEntry(restored);

  return result?.digest === data.toString("hex", 2, IMAGE_HEADER)
    ? result
    : null;
}

/** Count and request digest, then one original offset and digest per cached chunk. */
const CHUNK_HEADER = 2 + 32;

const CHUNK_RECORD = 4 + 32;

const MIN_CHUNK = 32 * 1024;

const MAX_CHUNK = 128 * 1024;

interface ChunkRef {
  offset: number;
  end: number;
  digest: string;
}

const chunkIndex = new WeakMap<HistoryEntry, ChunkRef[]>();

/** Anchors at JSON quotes or a common base64 pair resynchronize after insertions. */
function indexChunks(entry: HistoryEntry): ChunkRef[] {
  const cached = chunkIndex.get(entry);

  if (cached) return cached;
  const source = asBuffer(entry.bytes);
  const refs: ChunkRef[] = [];

  let offset = 0;

  while (source.length - offset >= MIN_CHUNK) {
    const start = offset + MIN_CHUNK;
    const window = source.subarray(start, offset + MAX_CHUNK);
    const quote = window.indexOf(34);
    const pair = quote < 0 ? window.indexOf("AA") : -1;

    const end =
      start + (quote >= 0 ? quote + 1 : pair >= 0 ? pair + 2 : window.length);

    const digest = historyEntry(source.subarray(offset, end)).digest;
    refs.push({ offset, end, digest });
    offset = end;
  }

  chunkIndex.set(entry, refs);

  return refs;
}

interface CachedChunk {
  scope: string;
  size: number;
  bytes: Buffer | undefined;
  expiresAt: number;
}

const DEFAULT_HISTORY_CHUNK_POOL_BYTES = 24 * 1024 * 1024;

/** One bounded pool per hub or proxy. The sender retains digests only. */
export class HistoryChunks {
  private readonly entries = new Map<string, CachedChunk>();
  private timer: NodeJS.Timeout | undefined;
  private size = 0;

  constructor(
    private readonly side: "sender" | "receiver",
    private readonly maxBytes = DEFAULT_HISTORY_CHUNK_POOL_BYTES,
  ) {}

  has(scope: string): boolean {
    for (const chunk of this.entries.values()) {
      if (chunk.scope === scope) return true;
    }

    return false;
  }

  private remove(key: string): void {
    const chunk = this.entries.get(key);

    if (!chunk) return;
    this.entries.delete(key);
    this.size -= chunk.size;
  }

  private expire(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const now = performance.now();

    for (const [key, chunk] of this.entries) {
      const remaining = chunk.expiresAt - now;

      if (remaining > 0) {
        this.timer = setTimeout(
          () => this.expire(),
          Math.ceil(remaining),
        ).unref();
        break;
      }

      this.remove(key);
    }
  }

  clear(scope?: string): void {
    for (const [key, chunk] of this.entries) {
      if (scope === undefined || chunk.scope === scope) this.remove(key);
    }

    this.expire();
  }

  remember(scope: string, entry: HistoryEntry): void {
    const expiresAt = performance.now() + historyLifetime(this.side);

    for (const { offset, end, digest } of indexChunks(entry)) {
      const size = end - offset;

      if (size > this.maxBytes) continue;
      const key = cacheKey(scope, digest);
      const previous = this.entries.get(key);

      if (previous) this.remove(key);

      while (this.size + size > this.maxBytes) {
        const oldest = this.entries.keys().next();

        if (oldest.done) break;
        this.remove(oldest.value);
      }

      const bytes =
        this.side === "receiver"
          ? (previous?.bytes ?? Buffer.from(entry.bytes.subarray(offset, end)))
          : undefined;

      this.entries.set(key, { scope, size, bytes, expiresAt });
      this.size += size;
    }

    this.expire();
  }

  encode(scope: string, entry: HistoryEntry, wireLimit: number): Buffer | null {
    if (wireLimit <= MIN_CHUNK || !this.has(scope)) return null;

    const matches = indexChunks(entry).filter(({ digest }) =>
      this.entries.has(cacheKey(scope, digest)),
    );

    if (!matches.length) return null;
    const headerSize = CHUNK_HEADER + matches.length * CHUNK_RECORD;
    const reused = matches.reduce((n, ref) => n + ref.end - ref.offset, 0);
    const size = headerSize + entry.bytes.length - reused;

    if (size >= wireLimit || size > MAX_HISTORY_PATCH_BYTES) return null;

    const patch = Buffer.alloc(size);
    patch.writeUInt16LE(matches.length);
    patch.write(entry.digest, 2, "hex");
    const source = asBuffer(entry.bytes);
    let read = 0;
    let write = headerSize;

    for (const [i, ref] of matches.entries()) {
      const at = CHUNK_HEADER + i * CHUNK_RECORD;
      patch.writeUInt32LE(ref.offset, at);
      patch.write(ref.digest, at + 4, "hex");
      write += source.copy(patch, write, read, ref.offset);
      read = ref.end;
    }

    source.copy(patch, write, read);

    return patch;
  }

  async unpack(
    scope: string,
    body: Uint8Array,
    compressed: boolean,
  ): Promise<HistoryEntry | null> {
    const data = await unpack(body, compressed);

    if (!data || data.length < CHUNK_HEADER) return null;
    const count = data.readUInt16LE();
    const headerSize = CHUNK_HEADER + count * CHUNK_RECORD;

    if (
      !count ||
      count > MAX_HISTORY_BYTES / MIN_CHUNK ||
      headerSize > data.length
    )
      return null;

    const parts: Buffer[] = [];
    let read = headerSize;
    let written = 0;

    for (let i = 0; i < count; ++i) {
      const at = CHUNK_HEADER + i * CHUNK_RECORD;
      const offset = data.readUInt32LE(at);
      const digest = data.toString("hex", at + 4, at + CHUNK_RECORD);
      const bytes = this.entries.get(cacheKey(scope, digest))?.bytes;
      const gap = offset - written;

      if (!bytes || gap < 0 || read + gap > data.length) return null;
      written = offset + bytes.length;

      if (written > MAX_HISTORY_BYTES) return null;
      parts.push(data.subarray(read, read + gap), bytes);
      read += gap;
    }

    const size = written + data.length - read;

    if (!eligibleHistorySize(size)) return null;
    parts.push(data.subarray(read));
    const entry = historyEntry(Buffer.concat(parts, size));

    return entry.digest === data.toString("hex", 2, CHUNK_HEADER)
      ? entry
      : null;
  }
}
