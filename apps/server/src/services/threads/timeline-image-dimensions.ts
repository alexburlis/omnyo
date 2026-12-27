// oxlint-disable-next-line no-restricted-imports
import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { getProjectAttachment, type DbConnection } from "@omnyo/db";
import {
  canonicalProjectAttachmentPath,
  PERSONAL_PROJECT_ID,
  type Thread,
} from "@omnyo/domain";
import { resolveContainedPath } from "@omnyo/process-utils";
import type {
  TimelineImageDimension,
  TimelineRow,
} from "@omnyo/server-contract";
import { LOCAL_OWNER_USER_ID } from "../../request-context.js";
import { readAttachmentMetadata } from "../projects/attachments.js";

const MAX_URLS_PER_RESPONSE = 24;

const MAX_CACHE_ENTRIES = 1024;

const HEADER_READ_BYTES = 65_536;

const MAX_IMAGE_DIMENSION_PX = 65_536;

const RASTER_EXT_PATTERN = /\.(?:avif|gif|heic|heif|jpe?g|png|webp)$/iu;

const RELATIVE_API_URL_PATTERN =
  /\/api\/v1\/(?:projects\/[^/\s"'<>()\\]+\/attachments\/content\?[^\s"'<>()\\]+|threads\/[^/\s"'<>()\\]+\/thread-storage\/files\/[^\s"'<>()\\]+)/giu;

const DIMENSION_CACHE = new Map<string, TimelineImageDimension | null>();

let sharpModulePromise: Promise<typeof import("sharp").default> | null = null;

function loadSharp(): Promise<typeof import("sharp").default> {
  sharpModulePromise ??= import("sharp").then((mod) => {
    const sharp = mod.default;
    sharp.concurrency(1);
    sharp.cache({ memory: 16, files: 0, items: 8 });

    return sharp;
  });

  return sharpModulePromise;
}

function isValidDimension(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_IMAGE_DIMENSION_PX &&
    height <= MAX_IMAGE_DIMENSION_PX
  );
}

function swapIfRotated(
  width: number,
  height: number,
  orientation: number,
): TimelineImageDimension {
  return orientation >= 5 && orientation <= 8
    ? { width: height, height: width }
    : { width, height };
}

function readPngDimensions(buf: Buffer): TimelineImageDimension | null {
  if (buf.length < 24) return null;

  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }

  if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);

  return isValidDimension(width, height) ? { width, height } : null;
}

function readGifDimensions(buf: Buffer): TimelineImageDimension | null {
  if (buf.length < 10) return null;
  const header = buf.toString("ascii", 0, 6);

  if (header !== "GIF87a" && header !== "GIF89a") return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);

  return isValidDimension(width, height) ? { width, height } : null;
}

function readWebpDimensions(buf: Buffer): TimelineImageDimension | null {
  if (buf.length < 30) return null;

  if (
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return null;
  }

  const chunk = buf.toString("ascii", 12, 16);

  if (chunk === "VP8X") {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);

    return isValidDimension(width, height) ? { width, height } : null;
  }

  if (chunk === "VP8 ") {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;

    return isValidDimension(width, height) ? { width, height } : null;
  }

  if (chunk === "VP8L") {
    if (buf[20] !== 0x2f) return null;
    const b1 = buf[21]!;
    const b2 = buf[22]!;
    const b3 = buf[23]!;
    const b4 = buf[24]!;
    const width = 1 + (((b2 & 0x3f) << 8) | b1);
    const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));

    return isValidDimension(width, height) ? { width, height } : null;
  }

  return null;
}

function readExifOrientation(payload: Buffer): number {
  if (payload.length < 14) return 1;

  if (payload.toString("ascii", 0, 6) !== "Exif\0\0") return 1;
  const tiff = payload.subarray(6);
  const endian = tiff.toString("ascii", 0, 2);
  const little = endian === "II";

  if (!little && endian !== "MM") return 1;

  const readU16 = (offset: number) =>
    little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);

  const readU32 = (offset: number) =>
    little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);

  if (readU16(2) !== 0x002a) return 1;
  const ifdOffset = readU32(4);

  if (ifdOffset + 2 > tiff.length) return 1;
  const count = readU16(ifdOffset);

  for (let i = 0; i < count; i += 1) {
    const entry = ifdOffset + 2 + i * 12;

    if (entry + 12 > tiff.length) break;

    if (readU16(entry) === 0x0112) {
      return readU16(entry + 8);
    }
  }

  return 1;
}

function readJpegDimensions(buf: Buffer): TimelineImageDimension | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  let orientation = 1;

  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;

    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }

    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) break;

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > buf.length) break;
    const length = buf.readUInt16BE(offset);

    if (length < 2 || offset + length > buf.length) break;

    if (marker === 0xe1) {
      orientation = readExifOrientation(
        buf.subarray(offset + 2, offset + length),
      );
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 7) break;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);

      if (!isValidDimension(width, height)) return null;

      return swapIfRotated(width, height, orientation);
    }

    offset += length;
  }

  return null;
}

function parseHeaderDimensions(buf: Buffer): TimelineImageDimension | null {
  return (
    readPngDimensions(buf) ??
    readJpegDimensions(buf) ??
    readWebpDimensions(buf) ??
    readGifDimensions(buf)
  );
}

function cacheSet(key: string, value: TimelineImageDimension | null): void {
  DIMENSION_CACHE.delete(key);
  DIMENSION_CACHE.set(key, value);

  if (DIMENSION_CACHE.size > MAX_CACHE_ENTRIES) {
    const oldest = DIMENSION_CACHE.keys().next().value;

    if (oldest !== undefined) DIMENSION_CACHE.delete(oldest);
  }
}

async function readLocalImageDimensions(
  absPath: string,
  sizeBytes: number,
  mtimeMs: number,
): Promise<TimelineImageDimension | null> {
  const cacheKey = `${absPath}:${sizeBytes}:${Math.floor(mtimeMs)}`;
  const cached = DIMENSION_CACHE.get(cacheKey);

  if (cached !== undefined) {
    DIMENSION_CACHE.delete(cacheKey);
    DIMENSION_CACHE.set(cacheKey, cached);

    return cached;
  }

  let result: TimelineImageDimension | null = null;

  try {
    const fh = await open(absPath, "r");

    try {
      const readSize = Math.min(HEADER_READ_BYTES, Math.max(sizeBytes, 0));
      const buffer = Buffer.alloc(readSize);
      const { bytesRead } = await fh.read(buffer, 0, readSize, 0);
      result = parseHeaderDimensions(buffer.subarray(0, bytesRead));
    } finally {
      await fh.close();
    }

    if (result === null && RASTER_EXT_PATTERN.test(absPath)) {
      const sharp = await loadSharp();
      const meta = await sharp(absPath).metadata();

      if (
        meta.width !== undefined &&
        meta.height !== undefined &&
        isValidDimension(meta.width, meta.height)
      ) {
        result = swapIfRotated(meta.width, meta.height, meta.orientation ?? 1);
      }
    }
  } catch {
    result = null;
  }

  cacheSet(cacheKey, result);

  return result;
}

type CandidateTarget =
  | { kind: "attachment"; key: string; relativePath: string }
  | { kind: "thread-storage"; key: string; relativePath: string };

function canonicalKeyFromUrl(parsed: URL): string {
  parsed.searchParams.delete("thumbnailWidth");
  parsed.searchParams.delete("thumbnailMode");
  parsed.searchParams.sort();

  return `${parsed.pathname}${parsed.search}`;
}

function buildProjectAttachmentKey(projectId: string, path: string): string {
  const parsed = new URL(
    `/api/v1/projects/${encodeURIComponent(projectId)}/attachments/content`,
    "http://omnyo.local",
  );

  parsed.searchParams.set("path", path);

  return canonicalKeyFromUrl(parsed);
}

function collectCandidateFromUrl(
  rawUrl: string,
  thread: Pick<Thread, "id" | "projectId">,
  candidates: Map<string, CandidateTarget>,
): void {
  if (candidates.size >= MAX_URLS_PER_RESPONSE) return;
  const decodedHtml = rawUrl.replaceAll("&amp;", "&");
  let parsed: URL;

  try {
    parsed = new URL(decodedHtml, "http://omnyo.local");
  } catch {
    return;
  }

  const key = canonicalKeyFromUrl(parsed);

  if (candidates.has(key)) return;

  const attachmentMatch =
    /^\/api\/v1\/projects\/([^/]+)\/attachments\/content$/u.exec(
      parsed.pathname,
    );

  if (attachmentMatch) {
    const projectId = decodeURIComponent(attachmentMatch[1]!);
    const relativePath = parsed.searchParams.get("path");

    if (projectId !== thread.projectId || !relativePath) return;

    if (!RASTER_EXT_PATTERN.test(relativePath)) return;
    candidates.set(key, { kind: "attachment", key, relativePath });

    return;
  }

  const storageMatch =
    /^\/api\/v1\/threads\/([^/]+)\/thread-storage\/files\/(.+)$/u.exec(
      parsed.pathname,
    );

  if (storageMatch) {
    const urlThreadId = decodeURIComponent(storageMatch[1]!);

    if (urlThreadId !== thread.id) return;
    let relativePath: string;

    try {
      relativePath = storageMatch[2]!
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
    } catch {
      return;
    }

    if (!relativePath || !RASTER_EXT_PATTERN.test(relativePath)) return;
    candidates.set(key, { kind: "thread-storage", key, relativePath });
  }
}

function scanRowsForCandidates(
  rows: readonly TimelineRow[],
  thread: Pick<Thread, "id" | "projectId">,
  candidates: Map<string, CandidateTarget>,
): void {
  for (const row of rows) {
    if (candidates.size >= MAX_URLS_PER_RESPONSE) return;

    if (row.kind === "conversation") {
      if (row.text) {
        RELATIVE_API_URL_PATTERN.lastIndex = 0;
        let match: RegExpExecArray | null;

        while (
          candidates.size < MAX_URLS_PER_RESPONSE &&
          (match = RELATIVE_API_URL_PATTERN.exec(row.text)) !== null
        ) {
          collectCandidateFromUrl(match[0], thread, candidates);
        }
      }

      if (row.role === "user" && row.attachments?.localImagePaths) {
        for (const rawPath of row.attachments.localImagePaths) {
          if (candidates.size >= MAX_URLS_PER_RESPONSE) break;

          if (
            !rawPath ||
            rawPath.startsWith("/") ||
            !RASTER_EXT_PATTERN.test(rawPath)
          ) {
            continue;
          }

          let canonical: string;

          try {
            canonical = canonicalProjectAttachmentPath(rawPath);
          } catch {
            continue;
          }

          const key = buildProjectAttachmentKey(thread.projectId, canonical);

          if (!candidates.has(key)) {
            candidates.set(key, {
              kind: "attachment",
              key,
              relativePath: canonical,
            });
          }
        }
      }
    } else if (row.kind === "turn" && row.children) {
      scanRowsForCandidates(row.children, thread, candidates);
    } else if (
      row.kind === "work" &&
      row.workKind === "delegation" &&
      row.childRows
    ) {
      scanRowsForCandidates(row.childRows, thread, candidates);
    }
  }
}

async function resolveCandidateDimension(
  args: {
    db: DbConnection;
    dataDir: string;
    thread: Pick<Thread, "id" | "projectId">;
    ownerUserId?: string;
  },
  candidate: CandidateTarget,
): Promise<[string, TimelineImageDimension] | null> {
  if (candidate.kind === "attachment") {
    let canonicalPath: string;

    try {
      canonicalPath = canonicalProjectAttachmentPath(candidate.relativePath);
    } catch {
      return null;
    }

    const row = getProjectAttachment(
      args.db,
      args.thread.projectId,
      canonicalPath,
    );

    if (
      !row ||
      row.deletionClaimedAt !== null ||
      row.readyAt === null ||
      (args.thread.projectId === PERSONAL_PROJECT_ID &&
        args.ownerUserId !== undefined &&
        args.ownerUserId !== LOCAL_OWNER_USER_ID &&
        row.ownerUserId !== args.ownerUserId)
    ) {
      return null;
    }

    try {
      const metadata = await readAttachmentMetadata(
        args.dataDir,
        args.thread.projectId,
        canonicalPath,
      );

      const fileStat = await stat(metadata.absolutePath);

      const dimensions = await readLocalImageDimensions(
        metadata.absolutePath,
        fileStat.size,
        fileStat.mtimeMs,
      );

      return dimensions === null ? null : [candidate.key, dimensions];
    } catch {
      return null;
    }
  }

  const rootPath = resolve(args.dataDir, "thread-storage", args.thread.id);
  const candidatePath = resolve(rootPath, candidate.relativePath);

  if (candidatePath === rootPath) return null;
  const contained = resolveContainedPath({ rootPath, candidatePath });

  if (!contained) return null;

  try {
    const fileStat = await stat(contained);

    if (!fileStat.isFile()) return null;

    const dimensions = await readLocalImageDimensions(
      contained,
      fileStat.size,
      fileStat.mtimeMs,
    );

    return dimensions === null ? null : [candidate.key, dimensions];
  } catch {
    return null;
  }
}

const CANDIDATES_BY_ROWS = new WeakMap<
  readonly TimelineRow[],
  Map<string, CandidateTarget[]>
>();

/** Resolves intrinsic dimensions for local project-attachment and thread-storage images in a timeline page. */
export async function resolveTimelineImageDimensions(args: {
  db: DbConnection;
  dataDir: string;
  thread: Pick<Thread, "id" | "projectId">;
  ownerUserId?: string;
  rows: readonly TimelineRow[];
}): Promise<Record<string, TimelineImageDimension> | undefined> {
  const scopeKey = `${args.thread.id}\0${args.thread.projectId}`;
  let byScope = CANDIDATES_BY_ROWS.get(args.rows);

  if (byScope === undefined) {
    byScope = new Map();
    CANDIDATES_BY_ROWS.set(args.rows, byScope);
  }

  let candidateList = byScope.get(scopeKey);

  if (candidateList === undefined) {
    const candidates = new Map<string, CandidateTarget>();
    scanRowsForCandidates(args.rows, args.thread, candidates);
    candidateList = [...candidates.values()];
    byScope.set(scopeKey, candidateList);
  }

  if (candidateList.length === 0) return undefined;

  const entries = await Promise.all(
    candidateList.map((candidate) =>
      resolveCandidateDimension(args, candidate),
    ),
  );

  const result: Record<string, TimelineImageDimension> = {};
  let count = 0;

  for (const entry of entries) {
    if (entry === null) continue;
    result[entry[0]] = entry[1];
    count += 1;
  }

  return count === 0 ? undefined : result;
}
