import { constants } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mimeTypes from "mime-types";
import {
  HOST_FILE_CHUNK_MAX_BYTES,
  HOST_IMAGE_THUMBNAIL_MAX_BYTES,
} from "@omnyo/host-daemon-contract";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "../command-errors.js";
import {
  fileRevision,
  resolveReadablePath,
  throwMissingTargetOrRethrow,
  type ReadFileForTransportArgs,
} from "./file-read.js";

const THUMBNAIL_SOURCE_MAX_BYTES = 16 * 1024 * 1024;

const MAXIMUM_PIXELS = 16_777_216;

const MAXIMUM_WEBP_DIMENSION = 16_383;

const PNG_SIGNATURE_BYTES = 8;

const PNG_CHUNK_HEADER_BYTES = 8;

const MEMORY_CACHE_MAX_BYTES = 16 * 1024 * 1024;

const MEMORY_CACHE_MAX_ENTRIES = 512;

export type HostImageThumbnailMode = "lossless" | "fast";

const LOSSLESS_THUMBNAIL_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/avif",
  "image/tiff",
]);

const FAST_THUMBNAIL_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/avif",
  "image/tiff",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/bmp",
]);

interface SharpImageMetadata {
  format?: string;
  width?: number;
  height?: number;
  pages?: number;
  depth?: string;
  space?: string;
  orientation?: number;
}

interface SharpPipeline {
  timeout(options: { seconds: number }): SharpPipeline;
  metadata(): Promise<SharpImageMetadata>;
  autoOrient(): SharpPipeline;
  keepIccProfile(): SharpPipeline;
  toColourspace(space: string): SharpPipeline;
  resize(options: {
    width: number;
    withoutEnlargement?: boolean;
    fastShrinkOnLoad?: boolean;
  }): SharpPipeline;
  webp(options: {
    lossless?: boolean;
    exact?: boolean;
    quality?: number;
    smartSubsample?: boolean;
    effort?: number;
  }): SharpPipeline;
  toBuffer(): Promise<Buffer>;
}

export interface SharpFactory {
  (input: Buffer, options?: { limitInputPixels?: number | false }): SharpPipeline;
  concurrency?(concurrency?: number): number;
  cache?(options?: { memory?: number; files?: number; items?: number }): unknown;
}

type CachedThumbnailEntry =
  | { kind: "thumbnail"; content: Uint8Array<ArrayBuffer> }
  | { kind: "original" };

const thumbnailCache = new Map<string, CachedThumbnailEntry>();

let thumbnailCacheBytes = 0;

const inflightDerivations = new Map<string, Promise<CachedThumbnailEntry>>();

let cachedSharpPromise: Promise<SharpFactory | null> | null = null;

function entryByteLength(entry: CachedThumbnailEntry): number {
  return entry.kind === "thumbnail" ? entry.content.byteLength : 0;
}

function rememberThumbnail(key: string, entry: CachedThumbnailEntry): void {
  const bytes = entryByteLength(entry);

  if (bytes > MEMORY_CACHE_MAX_BYTES) return;

  const existing = thumbnailCache.get(key);

  if (existing !== undefined) {
    thumbnailCache.delete(key);
    thumbnailCacheBytes -= entryByteLength(existing);
  }

  thumbnailCache.set(key, entry);
  thumbnailCacheBytes += bytes;

  while (
    thumbnailCache.size > MEMORY_CACHE_MAX_ENTRIES ||
    thumbnailCacheBytes > MEMORY_CACHE_MAX_BYTES
  ) {
    const oldest = thumbnailCache.entries().next().value;

    if (oldest === undefined) break;
    thumbnailCache.delete(oldest[0]);
    thumbnailCacheBytes -= entryByteLength(oldest[1]);
  }
}

function getCachedThumbnail(key: string): CachedThumbnailEntry | undefined {
  const entry = thumbnailCache.get(key);

  if (entry === undefined) return undefined;

  thumbnailCache.delete(key);
  thumbnailCache.set(key, entry);

  return entry;
}

export function clearHostImageThumbnailCacheForTests(): void {
  thumbnailCache.clear();
  thumbnailCacheBytes = 0;
  inflightDerivations.clear();
  cachedSharpPromise = null;
}

function configureSharp(sharpFn: SharpFactory): SharpFactory {
  try {
    sharpFn.concurrency?.(1);
    sharpFn.cache?.({ memory: 32, files: 0, items: 16 });
  } catch {
    void 0;
  }

  return sharpFn;
}

async function defaultLoadSharp(): Promise<SharpFactory | null> {
  if (cachedSharpPromise !== null) return cachedSharpPromise;

  const promise = (async (): Promise<SharpFactory | null> => {
    try {
      const specifier = "sharp";
      const mod = (await import(specifier)) as { default?: SharpFactory };
      const sharpFn = mod.default;

      if (typeof sharpFn !== "function") return null;

      return configureSharp(sharpFn);
    } catch {
      const moduleDir = path.dirname(fileURLToPath(import.meta.url));

      for (const relativePackageJson of [
        "../../server/package.json",
        "../../../server/package.json",
        "../../../packages/omnyo-app/package.json",
        "../../../../packages/omnyo-app/package.json",
      ]) {
        try {
          const packageJsonPath = path.resolve(moduleDir, relativePackageJson);

          const localRequire = createRequire(
            pathToFileURL(packageJsonPath).href,
          );

          const resolved = localRequire.resolve("sharp");

          const mod = (await import(pathToFileURL(resolved).href)) as {
            default?: SharpFactory;
          };

          const sharpFn = mod.default;

          if (typeof sharpFn === "function") {
            return configureSharp(sharpFn);
          }
        } catch {
          void 0;
        }
      }

      return null;
    }
  })();

  cachedSharpPromise = promise;

  return promise;
}

function isAnimatedPng(input: Buffer): boolean {
  let offset = PNG_SIGNATURE_BYTES;

  while (offset + PNG_CHUNK_HEADER_BYTES <= input.length) {
    const type = input.toString("latin1", offset + 4, offset + 8);

    if (type === "acTL") return true;

    if (type === "IDAT" || type === "IEND") return false;
    offset += PNG_CHUNK_HEADER_BYTES + input.readUInt32BE(offset) + 4;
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

async function readEntireHandleVerified(
  file: fs.FileHandle,
  sizeBytes: number,
  expectedRevision: string,
): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(sizeBytes);
  let offset = 0;

  while (offset < sizeBytes) {
    const { bytesRead } = await file.read(bytes, offset, sizeBytes - offset, offset);

    if (bytesRead === 0) break;
    offset += bytesRead;
  }

  if (
    offset !== sizeBytes ||
    (sizeBytes > 0 &&
      fileRevision(await file.stat({ bigint: true })) !== expectedRevision)
  ) {
    throw new ExpectedCommandDispatchError(
      "file_changed",
      "File changed during read",
    );
  }

  return bytes;
}

async function deriveWebp(
  sharp: SharpFactory,
  input: Buffer,
  width: number,
  mode: HostImageThumbnailMode,
): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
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
        image.width * image.height > MAXIMUM_PIXELS
      ) {
        return null;
      }
    } else {
      if (
        !isSupportedFastFormat(image.format) ||
        (image.pages ?? 1) > 1 ||
        (image.depth !== "uchar" && image.depth !== "ushort") ||
        !isSupportedFastColorSpace(image.space) ||
        image.width === undefined ||
        image.height === undefined ||
        image.width * image.height > MAXIMUM_PIXELS
      ) {
        return null;
      }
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
      if (!needsResize || targetHeight > MAXIMUM_WEBP_DIMENSION) return null;
    } else {
      if (
        targetWidth > MAXIMUM_WEBP_DIMENSION ||
        targetHeight > MAXIMUM_WEBP_DIMENSION
      ) {
        return null;
      }

      if (!needsResize && (image.format === "webp" || input.length <= 4 * 1024)) {
        return null;
      }
    }

    if (image.format === "png" && isAnimatedPng(input)) return null;

    let pipeline = sharp(input, { limitInputPixels: MAXIMUM_PIXELS })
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

      if (content.byteLength > HOST_IMAGE_THUMBNAIL_MAX_BYTES) {
        return null;
      }

      return new Uint8Array(content);
    }

    const content = await pipeline
      .resize({ width, withoutEnlargement: true })
      .timeout({ seconds: 15 })
      .webp({ lossless: true, exact: true, effort: 0 })
      .toBuffer();

    if (content.byteLength > HOST_IMAGE_THUMBNAIL_MAX_BYTES) {
      return null;
    }

    return new Uint8Array(content);
  } catch {
    return null;
  }
}

export interface ReadHostImageThumbnailArgs
  extends Omit<ReadFileForTransportArgs, "ifNoneMatch"> {
  width: number;
  mode: HostImageThumbnailMode;
  ifNoneMatchRevision?: string;
}

export async function readHostImageThumbnailForTransport(
  args: ReadHostImageThumbnailArgs,
  options?: { loadSharp?: () => Promise<SharpFactory | null> },
) {
  const readablePath = await resolveReadablePath(args);

  const file = await fs
    .open(
      readablePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    .catch((error: unknown) => throwMissingTargetOrRethrow(args, error));

  try {
    const stat = await file.stat({ bigint: true });

    if (!stat.isFile()) {
      throw new CommandDispatchError(
        "invalid_path",
        "Path is not a regular file",
      );
    }

    if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new CommandDispatchError(
        "file_too_large",
        "File size exceeds supported byte offsets",
      );
    }

    const revision = fileRevision(stat);
    const sizeBytes = Number(stat.size);
    const modifiedAtMs = Number(stat.mtimeNs) / 1_000_000;
    const mimeType = mimeTypes.lookup(args.resultPath) || null;

    if (
      args.ifNoneMatchRevision !== undefined &&
      args.ifNoneMatchRevision === revision
    ) {
      return {
        path: args.resultPath,
        sizeBytes,
        modifiedAtMs,
        mimeType,
        revision,
        outcome: "not_modified" as const,
        content: new Uint8Array(0),
      };
    }

    const allowedMimeTypes =
      args.mode === "fast"
        ? FAST_THUMBNAIL_MIME_TYPES
        : LOSSLESS_THUMBNAIL_MIME_TYPES;

    const inlineFallback = async (preloadedInput?: Buffer) => {
      if (sizeBytes <= HOST_FILE_CHUNK_MAX_BYTES) {
        const bytes =
          preloadedInput ??
          (await readEntireHandleVerified(file, sizeBytes, revision));

        return {
          path: args.resultPath,
          sizeBytes,
          modifiedAtMs,
          mimeType,
          revision,
          outcome: "original_inline" as const,
          content: new Uint8Array(bytes),
        };
      }

      return {
        path: args.resultPath,
        sizeBytes,
        modifiedAtMs,
        mimeType,
        revision,
        outcome: "original_stream" as const,
        content: new Uint8Array(0),
      };
    };

    if (
      sizeBytes === 0 ||
      sizeBytes > THUMBNAIL_SOURCE_MAX_BYTES ||
      !allowedMimeTypes.has(mimeType ?? "")
    ) {
      return await inlineFallback();
    }

    const cacheKey = `${readablePath}\u0000${revision}\u0000${args.width}\u0000${args.mode}`;
    const cached = getCachedThumbnail(cacheKey);

    if (cached !== undefined) {
      if (cached.kind === "thumbnail") {
        return {
          path: args.resultPath,
          sizeBytes,
          modifiedAtMs,
          mimeType,
          revision,
          outcome: "thumbnail" as const,
          thumbnailMimeType: "image/webp" as const,
          content: cached.content,
        };
      }

      return await inlineFallback();
    }

    const sharp = await (options?.loadSharp ?? defaultLoadSharp)();

    if (sharp === null) {
      return {
        path: args.resultPath,
        sizeBytes,
        modifiedAtMs,
        mimeType,
        revision,
        outcome: "unsupported" as const,
        content: new Uint8Array(0),
      };
    }

    let preloadedInput: Buffer | undefined;
    let pending = inflightDerivations.get(cacheKey);

    if (pending === undefined) {
      preloadedInput = await readEntireHandleVerified(file, sizeBytes, revision);
      const sourceInput = preloadedInput;

      pending = (async (): Promise<CachedThumbnailEntry> => {
        const webp = await deriveWebp(sharp, sourceInput, args.width, args.mode);

        const entry: CachedThumbnailEntry =
          webp !== null
            ? { kind: "thumbnail", content: webp }
            : { kind: "original" };

        rememberThumbnail(cacheKey, entry);

        return entry;
      })().finally(() => {
        if (inflightDerivations.get(cacheKey) === pending) {
          inflightDerivations.delete(cacheKey);
        }
      });

      inflightDerivations.set(cacheKey, pending);
    }

    const outcome = await pending;

    if (outcome.kind === "thumbnail") {
      return {
        path: args.resultPath,
        sizeBytes,
        modifiedAtMs,
        mimeType,
        revision,
        outcome: "thumbnail" as const,
        thumbnailMimeType: "image/webp" as const,
        content: outcome.content,
      };
    }

    return await inlineFallback(preloadedInput);
  } finally {
    await file.close();
  }
}
