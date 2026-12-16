import { generatedDirectoryName } from "@omnyo/process-utils";
import { createHash, randomBytes } from "node:crypto";
// oxlint-disable-next-line no-restricted-imports
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { ApiError } from "../../errors.js";
import type { ServerLogger } from "../../types.js";
import {
  readAttachmentBytes,
  type AttachmentMetadata,
} from "../projects/attachments.js";
import { productionErrorLogFields } from "./error-log-fields.js";

const maximumPixels = 16_777_216;

const maximumWebpDimension = 16_383;

const pngSignatureBytes = 8;

const pngChunkHeaderBytes = 8;

const maximumCacheBytes = 64 * 1024 * 1024;

const maximumEntries = 2048;

const maximumPending = 128;

const maxConcurrentEncodes = Math.min(
  8,
  Math.max(2, availableParallelism() - 1),
);

const maxConcurrentRemoteReads = 8;

const sourceBufferMaxBytes = 32 * 1024 * 1024;

const sourceBufferMaxEntries = 8;

const sourceBufferTtlMs = 10_000;

const diskCacheMaxBytes = 256 * 1024 * 1024;

const diskCacheTargetBytes = 192 * 1024 * 1024;

const diskCachePruneIntervalWrites = 64;

const diskCacheVersion = "v2";

export type ThumbnailMode = "lossless" | "fast";

export interface ThumbnailOptions {
  mode?: ThumbnailMode;
  cacheDir?: string;
}

export const losslessThumbnailMimeTypes: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const fastThumbnailMimeTypes: ReadonlySet<string> = new Set([
  "image/avif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export interface Thumbnail {
  content: Buffer;
  etag: string;
  mimeType: "image/webp";
}

type ImageCodec = typeof import("sharp").default;

type ImageRead = () => Promise<Buffer>;

interface ImageSource {
  read: ImageRead;
  remote: boolean;
  sourceKey?: string;
}

type FailureReport = (error: unknown) => void;

class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  get waitingCount(): number {
    return this.queue.length;
  }

  get activeCount(): number {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }

    this.active += 1;

    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();

      if (next !== undefined) next();
    }
  }
}

interface SourceBufferEntry {
  bytes: Buffer;
  expiresAtMs: number;
}

const cache = new Map<string, Thumbnail | null>();

const requests = new Map<string, Promise<Thumbnail | null>>();

const sourceReads = new Map<string, Promise<Buffer>>();

const sourceBufferCache = new Map<string, SourceBufferEntry>();

let sourceBufferCacheBytes = 0;

let cacheBytes = 0;

let codec: Promise<ImageCodec> | null = null;

let diskWritesSincePrune = 0;

let diskPruneInFlight: Promise<void> | null = null;

const encodeSemaphore = new Semaphore(maxConcurrentEncodes);

const remoteReadSemaphore = new Semaphore(maxConcurrentRemoteReads);

const settle = () => undefined;

export function clearThumbnailMemoryCacheForTests(): void {
  cache.clear();
  cacheBytes = 0;
  sourceBufferCache.clear();
  sourceBufferCacheBytes = 0;
}

export function attachmentThumbnailEntityTag(
  sourceEtag: string,
  width: number,
  mode: ThumbnailMode = "lossless",
): string {
  const opaque = sourceEtag.trim().replace(/^W\//u, "").replace(/^"|"$/gu, "");
  const token = mode === "fast" ? "f2" : "t1";

  return `"${opaque}-w${width}-${token}"`;
}

async function imageCodec() {
  codec ??= import("sharp").then(({ default: sharp }) => {
    sharp.concurrency(1);
    sharp.cache({ memory: 32, files: 0, items: 16 });

    return sharp;
  });

  return codec;
}

function remember(key: string, thumbnail: Thumbnail | null): void {
  if (thumbnail !== null && thumbnail.content.length > maximumCacheBytes)
    return;

  if (cache.has(key)) {
    const existing = cache.get(key) ?? null;
    cache.delete(key);
    cacheBytes -= existing?.content.length ?? 0;
  }

  cache.set(key, thumbnail);
  cacheBytes += thumbnail?.content.length ?? 0;

  while (cache.size > maximumEntries || cacheBytes > maximumCacheBytes) {
    const first = cache.entries().next().value;

    if (first === undefined) break;
    cache.delete(first[0]);
    cacheBytes -= first[1]?.content.length ?? 0;
  }
}

function getCachedSourceBuffer(sourceKey: string): Buffer | null {
  const entry = sourceBufferCache.get(sourceKey);

  if (entry === undefined) return null;

  if (entry.expiresAtMs <= Date.now()) {
    sourceBufferCache.delete(sourceKey);
    sourceBufferCacheBytes -= entry.bytes.length;

    return null;
  }

  sourceBufferCache.delete(sourceKey);
  sourceBufferCache.set(sourceKey, entry);

  return entry.bytes;
}

function rememberSourceBuffer(sourceKey: string, bytes: Buffer): void {
  if (bytes.length > sourceBufferMaxBytes) return;

  if (sourceBufferCache.has(sourceKey)) {
    const previous = sourceBufferCache.get(sourceKey);
    sourceBufferCache.delete(sourceKey);
    sourceBufferCacheBytes -= previous?.bytes.length ?? 0;
  }

  sourceBufferCache.set(sourceKey, {
    bytes,
    expiresAtMs: Date.now() + sourceBufferTtlMs,
  });
  sourceBufferCacheBytes += bytes.length;

  while (
    sourceBufferCache.size > sourceBufferMaxEntries ||
    sourceBufferCacheBytes > sourceBufferMaxBytes
  ) {
    const first = sourceBufferCache.entries().next().value;

    if (first === undefined) break;
    sourceBufferCache.delete(first[0]);
    sourceBufferCacheBytes -= first[1].bytes.length;
  }
}

function isAnimatedPng(input: Buffer): boolean {
  let offset = pngSignatureBytes;

  while (offset + pngChunkHeaderBytes <= input.length) {
    const type = input.toString("latin1", offset + 4, offset + 8);

    if (type === "acTL") return true;

    if (type === "IDAT" || type === "IEND") return false;
    offset += pngChunkHeaderBytes + input.readUInt32BE(offset) + 4;
  }

  return false;
}

function isSupportedFastFormat(format: string | undefined): boolean {
  return (
    format === "jpeg" ||
    format === "png" ||
    format === "webp" ||
    format === "heif" ||
    format === "avif"
  );
}

function isSupportedFastColorSpace(space: string | undefined): boolean {
  return (
    space === "srgb" ||
    space === "rgb16" ||
    space === "b-w" ||
    space === "grey16"
  );
}

async function derive(
  sharp: ImageCodec,
  input: Buffer,
  width: number,
  mode: ThumbnailMode,
): Promise<Thumbnail | null> {
  const image = await sharp(input, { limitInputPixels: false })
    .timeout({ seconds: 15 })
    .metadata();

  if (mode === "lossless") {
    if (
      !["jpeg", "png", "webp"].includes(image.format ?? "") ||
      (image.pages ?? 1) > 1 ||
      image.depth !== "uchar" ||
      image.space !== "srgb" ||
      image.width === undefined ||
      image.height === undefined ||
      image.width * image.height > maximumPixels
    )
      return null;
  } else {
    if (
      !isSupportedFastFormat(image.format) ||
      (image.pages ?? 1) > 1 ||
      (image.depth !== "uchar" && image.depth !== "ushort") ||
      !isSupportedFastColorSpace(image.space) ||
      image.width === undefined ||
      image.height === undefined ||
      image.width * image.height > maximumPixels
    )
      return null;
  }

  const rotated = image.orientation !== undefined && image.orientation >= 5;
  const imageWidth = rotated ? image.height : image.width;
  const imageHeight = rotated ? image.width : image.height;
  const needsResize = imageWidth > width;
  const targetWidth = needsResize ? width : imageWidth;

  const targetHeight = needsResize
    ? Math.ceil((imageHeight * width) / imageWidth)
    : imageHeight;

  if (mode === "lossless") {
    if (!needsResize || targetHeight > maximumWebpDimension) return null;
  } else {
    if (
      targetWidth > maximumWebpDimension ||
      targetHeight > maximumWebpDimension
    ) {
      return null;
    }

    if (!needsResize && (image.format === "webp" || input.length <= 4 * 1024)) {
      return null;
    }
  }

  if (image.format === "png" && isAnimatedPng(input)) return null;

  let pipeline = sharp(input, { limitInputPixels: maximumPixels })
    .autoOrient()
    .keepIccProfile();

  if (mode === "fast") {
    if (image.space !== "srgb" || image.depth !== "uchar") {
      pipeline = pipeline.toColourspace("srgb");
    }

    if (needsResize) {
      pipeline = pipeline.resize({
        width,
        withoutEnlargement: true,
        fastShrinkOnLoad: true,
      });
    }

    const content = await pipeline
      .timeout({ seconds: 15 })
      .webp({
        quality: width >= 1920 ? 86 : 82,
        smartSubsample: false,
        effort: 0,
      })
      .toBuffer();

    if (
      !needsResize &&
      content.byteLength >= Math.floor(input.byteLength * 0.92)
    ) {
      return null;
    }

    return {
      content,
      etag: `"${createHash("sha256").update(content).digest("hex")}"`,
      mimeType: "image/webp",
    };
  }

  const content = await pipeline
    .resize({ width, withoutEnlargement: true })
    .timeout({ seconds: 15 })
    .webp({ lossless: true, exact: true, effort: 0 })
    .toBuffer();

  return {
    content,
    etag: `"${createHash("sha256").update(content).digest("hex")}"`,
    mimeType: "image/webp",
  };
}

function diskCachePaths(
  cacheDir: string,
  cacheEntryKey: string,
): { webpPath: string; origMarkerPath: string } {
  const hash = createHash("sha256")
    .update(`${cacheEntryKey}:${diskCacheVersion}`)
    .digest("hex");

  const subdir = join(cacheDir, generatedDirectoryName(hash.slice(0, 2)));

  return {
    webpPath: join(subdir, `${hash}.webp`),
    origMarkerPath: join(subdir, `${hash}.orig`),
  };
}

async function readDiskCache(
  cacheDir: string,
  cacheEntryKey: string,
): Promise<{ hit: true; thumbnail: Thumbnail | null } | { hit: false }> {
  const { webpPath, origMarkerPath } = diskCachePaths(cacheDir, cacheEntryKey);

  try {
    const content = await readFile(webpPath);

    return {
      hit: true,
      thumbnail: {
        content,
        etag: `"${createHash("sha256").update(content).digest("hex")}"`,
        mimeType: "image/webp",
      },
    };
  } catch {
    void 0;
  }

  try {
    await stat(origMarkerPath);

    return { hit: true, thumbnail: null };
  } catch {
    return { hit: false };
  }
}

async function pruneDiskCache(cacheDir: string): Promise<void> {
  const entries: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let totalBytes = 0;

  const subdirs = await readdir(cacheDir, { withFileTypes: true }).catch(
    () => [],
  );

  for (const subdir of subdirs) {
    if (!subdir.isDirectory()) continue;
    const subdirPath = join(cacheDir, subdir.name);

    const files = await readdir(subdirPath, { withFileTypes: true }).catch(
      () => [],
    );

    for (const file of files) {
      if (!file.isFile()) continue;
      const fullPath = join(subdirPath, file.name);
      const fileStat = await stat(fullPath).catch(() => null);

      if (fileStat === null) continue;
      totalBytes += fileStat.size;
      entries.push({
        path: fullPath,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
      });
    }
  }

  if (totalBytes <= diskCacheMaxBytes) return;

  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);

  for (const entry of entries) {
    if (totalBytes <= diskCacheTargetBytes) break;
    await rm(entry.path, { force: true }).catch(() => undefined);
    totalBytes -= entry.size;
  }
}

async function writeDiskCache(
  cacheDir: string,
  cacheEntryKey: string,
  thumbnail: Thumbnail | null,
): Promise<void> {
  const { webpPath, origMarkerPath } = diskCachePaths(cacheDir, cacheEntryKey);
  const targetPath = thumbnail === null ? origMarkerPath : webpPath;
  const payload = thumbnail === null ? Buffer.alloc(0) : thumbnail.content;
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

  try {
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(tempPath, payload);
    await rename(tempPath, targetPath);

    diskWritesSincePrune += 1;

    if (
      diskWritesSincePrune >= diskCachePruneIntervalWrites &&
      diskPruneInFlight === null
    ) {
      diskWritesSincePrune = 0;
      diskPruneInFlight = pruneDiskCache(cacheDir)
        .catch(() => undefined)
        .finally(() => {
          diskPruneInFlight = null;
        });
    }
  } catch {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function readRemoteSourceCoalesced(
  sourceKey: string,
  read: ImageRead,
): Promise<Buffer> {
  const cached = getCachedSourceBuffer(sourceKey);

  if (cached !== null) return cached;

  const existing = sourceReads.get(sourceKey);

  if (existing !== undefined) return existing;

  const operation = remoteReadSemaphore
    .run(() => read())
    .then((bytes) => {
      rememberSourceBuffer(sourceKey, bytes);

      return bytes;
    })
    .finally(() => {
      sourceReads.delete(sourceKey);
    });

  sourceReads.set(sourceKey, operation);

  return operation;
}

async function encodeFromSource(
  source: ImageSource,
  width: number,
  mode: ThumbnailMode,
  report: FailureReport,
): Promise<Thumbnail | null> {
  const inputPromise = source.remote
    ? source.sourceKey !== undefined
      ? readRemoteSourceCoalesced(source.sourceKey, source.read)
      : remoteReadSemaphore.run(() => source.read())
    : source.read();

  const [sharp, input] = await Promise.all([imageCodec(), inputPromise]);

  return encodeSemaphore.run(async () => {
    try {
      return await derive(sharp, input, width, mode);
    } catch (error) {
      report(error);

      return null;
    }
  });
}

export async function hasCachedThumbnail(
  key: string,
  width: number,
  mode: ThumbnailMode,
  cacheDir?: string,
): Promise<{ hit: true; thumbnail: Thumbnail | null } | { hit: false }> {
  const cacheEntryKey = `${key}:${width}:${mode}`;
  const memoryCacheKey = `${cacheDir ?? ""}\0${cacheEntryKey}`;

  if (cache.has(memoryCacheKey)) {
    const thumbnail = cache.get(memoryCacheKey) ?? null;
    cache.delete(memoryCacheKey);
    cache.set(memoryCacheKey, thumbnail);

    return { hit: true, thumbnail };
  }

  if (cacheDir !== undefined) {
    const diskResult = await readDiskCache(cacheDir, cacheEntryKey);

    if (diskResult.hit) {
      remember(memoryCacheKey, diskResult.thumbnail);

      return diskResult;
    }
  }

  return { hit: false };
}

export function rememberPreparedThumbnail(
  key: string,
  width: number,
  mode: ThumbnailMode,
  cacheDir: string | undefined,
  thumbnail: Thumbnail | null,
): void {
  const cacheEntryKey = `${key}:${width}:${mode}`;
  const memoryCacheKey = `${cacheDir ?? ""}\0${cacheEntryKey}`;
  remember(memoryCacheKey, thumbnail);

  if (cacheDir !== undefined) {
    void writeDiskCache(cacheDir, cacheEntryKey, thumbnail);
  }
}

export function prepareLosslessThumbnail(
  key: string,
  width: number,
  source: ImageSource,
  logger: Pick<ServerLogger, "warn">,
  options: ThumbnailOptions = {},
): Promise<Thumbnail | null> {
  const mode: ThumbnailMode = options.mode ?? "lossless";
  const cacheDir = options.cacheDir;
  const cacheEntryKey = `${key}:${width}:${mode}`;
  const memoryCacheKey = `${cacheDir ?? ""}\0${cacheEntryKey}`;

  if (cache.has(memoryCacheKey)) {
    const thumbnail = cache.get(memoryCacheKey) ?? null;
    cache.delete(memoryCacheKey);
    cache.set(memoryCacheKey, thumbnail);

    return Promise.resolve(thumbnail);
  }

  const existing = requests.get(memoryCacheKey);

  if (existing !== undefined) return existing;

  if (requests.size >= maximumPending)
    return Promise.reject(
      new ApiError(
        503,
        "unavailable",
        "Image preparation is busy. Try again shortly.",
      ),
    );

  const report: FailureReport = (error) =>
    logger.warn(
      {
        ...productionErrorLogFields(error),
        thumbnailKey: key,
        thumbnailWidth: width,
        thumbnailMode: mode,
      },
      "Image thumbnail could not be prepared; serving the original",
    );

  const operation = (async (): Promise<Thumbnail | null> => {
    if (cacheDir !== undefined) {
      const diskResult = await readDiskCache(cacheDir, cacheEntryKey);

      if (diskResult.hit) {
        remember(memoryCacheKey, diskResult.thumbnail);

        return diskResult.thumbnail;
      }
    }

    const thumbnail = await encodeFromSource(source, width, mode, report);
    remember(memoryCacheKey, thumbnail);

    if (cacheDir !== undefined) {
      void writeDiskCache(cacheDir, cacheEntryKey, thumbnail);
    }

    return thumbnail;
  })();

  requests.set(memoryCacheKey, operation);
  void operation.finally(() => requests.delete(memoryCacheKey)).catch(settle);

  return operation;
}

export function prepareAttachmentThumbnail(
  metadata: AttachmentMetadata,
  width: number,
  logger: Pick<ServerLogger, "warn">,
  options: ThumbnailOptions = {},
): Promise<Thumbnail | null> {
  const mode: ThumbnailMode = options.mode ?? "lossless";

  const supported =
    mode === "fast" ? fastThumbnailMimeTypes : losslessThumbnailMimeTypes;

  if (!supported.has(metadata.mimeType ?? "")) return Promise.resolve(null);

  return prepareLosslessThumbnail(
    `attachment:${metadata.absolutePath}:${metadata.etag}`,
    width,
    { read: () => readAttachmentBytes(metadata), remote: false },
    logger,
    options,
  );
}

export async function prewarmAttachmentThumbnails(args: {
  bytes: Buffer;
  metadata: AttachmentMetadata;
  cacheDir: string;
  logger?: Pick<ServerLogger, "warn">;
}): Promise<void> {
  if (!fastThumbnailMimeTypes.has(args.metadata.mimeType ?? "")) return;

  if (encodeSemaphore.waitingCount >= 8) return;

  const logger: Pick<ServerLogger, "warn"> = args.logger ?? {
    warn: () => undefined,
  };

  const widths =
    args.bytes.length > 50 * 1024 ? [160, 320, 640, 1280] : [160, 320, 640];

  await Promise.allSettled(
    widths.map((width) =>
      prepareLosslessThumbnail(
        `attachment:${args.metadata.absolutePath}:${args.metadata.etag}`,
        width,
        { read: () => Promise.resolve(args.bytes), remote: false },
        logger,
        { mode: "fast", cacheDir: args.cacheDir },
      ),
    ),
  );
}
