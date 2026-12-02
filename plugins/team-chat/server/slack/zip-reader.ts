import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat, statfs } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";
import {
  DEFAULT_IMPORT_ATTACHMENT_BYTES,
  MAX_IMPORT_ZIP_BYTES,
  MIN_IMPORT_DISK_RESERVE_BYTES,
  type SlackPrescanChannel,
  type SlackPrescanSummary,
} from "../../contract";

export const MAX_ZIP_ENTRIES = 200_000;

export const MAX_CENTRAL_DIRECTORY_BYTES = 128 * 1024 * 1024;

export const MAX_ENTRY_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

export const MAX_TOTAL_PARSED_JSON_BYTES = 1024 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;

const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;

const ZIP64_EOCD_SIGNATURE = 0x06064b50;

const CENTRAL_FILE_HEADER_SIGNATURE = 0x02014b50;

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

const MIN_VALID_SLACK_EPOCH_SEC = 1_356_998_400;

const CHURN_SUBTYPES = new Set([
  "channel_join",
  "channel_leave",
  "group_join",
  "group_leave",
]);

export interface ZipEntryMeta {
  name: string;
  isDirectory: boolean;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipReadBudget {
  consumedBytes: number;
  maxTotalBytes: number;
}

export interface BoundedZipArchive {
  filePath: string;
  fileSize: number;
  entriesByPath: ReadonlyMap<string, ZipEntryMeta>;
  entries: readonly ZipEntryMeta[];
  readEntryBuffer(entryPath: string, budget?: ZipReadBudget): Promise<Buffer>;
  readEntryJson<T>(
    entryPath: string,
    budget?: ZipReadBudget,
  ): Promise<T | null>;
}

export interface SlackUserRecord {
  id: string;
  team_id?: string;
  name?: string;
  real_name?: string;
  deleted?: boolean;
  is_admin?: boolean;
  is_owner?: boolean;
  is_primary_owner?: boolean;
  is_bot?: boolean;
  is_app_user?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  is_stranger?: boolean;
  tz?: string;
  profile?: {
    display_name?: string;
    display_name_normalized?: string;
    real_name?: string;
    real_name_normalized?: string;
    email?: string;
    title?: string;
    status_text?: string;
    status_emoji?: string;
    image_512?: string;
    image_192?: string;
    image_72?: string;
    image_48?: string;
    bot_id?: string;
  };
}

export interface SlackPinRecord {
  id?: string;
  type?: string;
  user?: string;
  owner?: string;
  created?: number | string;
}

export interface SlackBookmarkRecord {
  id?: string;
  channel_id?: string;
  title?: string;
  link?: string;
  url?: string;
  emoji?: string;
  type?: string;
}

export interface SlackChannelRecord {
  id: string;
  name?: string;
  is_archived?: boolean;
  is_general?: boolean;
  creator?: string;
  user?: string;
  members?: string[];
  topic?: { value?: string };
  purpose?: { value?: string };
  created?: number | string;
  updated?: number | string;
  pins?: SlackPinRecord[];
  bookmarks?: SlackBookmarkRecord[];
  properties?: {
    canvas?: {
      file_id?: string;
      is_empty?: boolean;
    };
  };
  folderPrefix?: string;
}

export interface SlackFileRecord {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
  permalink?: string;
  external_url?: string;
  is_external?: boolean;
  mode?: string;
  preview?: string;
  plain_text?: string;
  initial_comment?: { user?: string; comment?: string };
  pinned_to?: string[];
  channels?: string[];
  groups?: string[];
  ims?: string[];
  shares?: Record<
    string,
    Record<string, Array<{ channel_name?: string; ts?: string }>>
  >;
}

export interface SlackMessageAttachmentRecord {
  pretext?: string;
  title?: string;
  title_link?: string;
  text?: string;
  fallback?: string;
  author_name?: string;
  author_link?: string;
  footer?: string;
  ts?: number | string;
  image_url?: string;
  is_msg_unfurl?: boolean;
  is_share?: boolean;
  channel_name?: string;
  from_url?: string;
  fields?: Array<{ title?: string; value?: string }>;
  blocks?: Array<Record<string, unknown>>;
  files?: SlackFileRecord[];
}

export interface SlackMessageRecord {
  type?: string;
  subtype?: string;
  hidden?: boolean;
  ts?: string;
  thread_ts?: string;
  deleted_ts?: string;
  user?: string;
  bot_id?: string;
  username?: string;
  bot_profile?: {
    id?: string;
    name?: string;
    app_id?: string;
    icons?: {
      image_72?: string;
      image_48?: string;
      image_36?: string;
    };
  };
  icons?: {
    image_72?: string;
    image_48?: string;
    image_36?: string;
  };
  user_profile?: {
    display_name?: string;
    real_name?: string;
    name?: string;
    image_72?: string;
  };
  text?: string;
  edited?: { user?: string; ts?: string };
  reactions?: Array<{ name?: string; users?: string[]; count?: number }>;
  file?: SlackFileRecord;
  files?: SlackFileRecord[];
  comment?: { user?: string; comment?: string };
  pinned_to?: string[];
  pinned_info?: {
    channel_id?: string;
    pinned_by?: string;
    pinned_ts?: number;
  };
  root?: SlackMessageRecord;
  message?: SlackMessageRecord;
  previous_message?: SlackMessageRecord;
  room?: {
    id?: string;
    name?: string;
    created_by?: string;
    date_start?: number;
    date_end?: number;
    participants?: string[];
    participant_history?: string[];
  };
  attachments?: SlackMessageAttachmentRecord[];
  blocks?: Array<Record<string, unknown>>;
}

export interface SlackUserGroupRecord {
  id: string;
  team_id?: string;
  name?: string;
  handle?: string;
  description?: string;
  created_by?: string;
  date_create?: number;
  users?: string[];
  prefs?: { channels?: string[]; groups?: string[] };
  date_delete?: number;
}

export interface SlackCanvasRecord {
  id: string;
  title?: string;
  name?: string;
  user?: string;
  created?: number;
  url_private_download?: string;
  url_private?: string;
  channels?: string[];
  groups?: string[];
  ims?: string[];
  shares?: Record<
    string,
    Record<string, Array<{ channel_name?: string; ts?: string }>>
  >;
}

export interface SlackListRecord {
  id: string;
  name?: string;
  title?: string;
  description?: string;
  creator?: string;
  date_created?: number;
  fields?: Array<{ column_id?: string; id?: string; label?: string; name?: string; type?: string }>;
  items?: Array<Record<string, unknown>>;
  channels?: string[];
  groups?: string[];
}

function readUInt64LEAsSafeNumber(
  buf: Buffer,
  offset: number,
  label: string,
): number {
  const big = buf.readBigUInt64LE(offset);

  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Invalid ZIP: ${label} exceeds safe integer range`);
  }

  return Number(big);
}

function isIgnorableMacZipPath(rawPath: string): boolean {
  const cleaned = rawPath.replace(/^(?:\.\/)+/u, "");

  return (
    cleaned === "__MACOSX" ||
    cleaned.startsWith("__MACOSX/") ||
    cleaned === ".DS_Store" ||
    cleaned.endsWith("/.DS_Store") ||
    cleaned.split("/").some((seg) => seg.startsWith("._"))
  );
}

function normalizeAndValidateZipEntryPath(rawPath: string): {
  normalized: string;
  isDirectory: boolean;
  ignored: boolean;
} {
  if (rawPath.includes("\0")) {
    throw new Error("Invalid ZIP entry path: contains NUL byte");
  }

  if (rawPath.includes("\\")) {
    throw new Error(`Invalid ZIP entry path "${rawPath}": contains backslash`);
  }

  if (rawPath.startsWith("/") || /^[A-Za-z]:/u.test(rawPath)) {
    throw new Error(
      `Invalid ZIP entry path "${rawPath}": absolute paths are forbidden`,
    );
  }

  if (isIgnorableMacZipPath(rawPath)) {
    return {
      normalized: rawPath.normalize("NFC"),
      isDirectory: rawPath.endsWith("/"),
      ignored: true,
    };
  }

  let stripped = rawPath;

  while (stripped.startsWith("./")) {
    stripped = stripped.slice(2);
  }

  if (stripped === "" && rawPath.endsWith("/")) {
    return { normalized: "", isDirectory: true, ignored: true };
  }

  const isDirectory = stripped.endsWith("/");
  const trimmed = isDirectory ? stripped.slice(0, -1) : stripped;

  if (trimmed.length === 0) {
    throw new Error("Invalid ZIP entry path: empty path");
  }

  const segments = trimmed.split("/");

  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(
        `Invalid ZIP entry path "${rawPath}": path traversal segment`,
      );
    }
  }

  return {
    normalized: segments.join("/").normalize("NFC"),
    isDirectory,
    ignored: false,
  };
}

function parseZip64ExtraField(
  extra: Buffer,
  needUncompressed: boolean,
  needCompressed: boolean,
  needOffset: boolean,
): {
  uncompressedSize?: number;
  compressedSize?: number;
  localHeaderOffset?: number;
} {
  let cursor = 0;

  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor);
    const dataSize = extra.readUInt16LE(cursor + 2);
    const dataStart = cursor + 4;
    const dataEnd = dataStart + dataSize;

    if (dataEnd > extra.length) {
      break;
    }

    if (headerId === 0x0001) {
      let fieldCursor = dataStart;

      const out: {
        uncompressedSize?: number;
        compressedSize?: number;
        localHeaderOffset?: number;
      } = {};

      if (needUncompressed) {
        if (fieldCursor + 8 > dataEnd) {
          throw new Error(
            "Invalid ZIP64 extra field: missing uncompressed size",
          );
        }

        out.uncompressedSize = readUInt64LEAsSafeNumber(
          extra,
          fieldCursor,
          "ZIP64 uncompressed size",
        );
        fieldCursor += 8;
      }

      if (needCompressed) {
        if (fieldCursor + 8 > dataEnd) {
          throw new Error("Invalid ZIP64 extra field: missing compressed size");
        }

        out.compressedSize = readUInt64LEAsSafeNumber(
          extra,
          fieldCursor,
          "ZIP64 compressed size",
        );
        fieldCursor += 8;
      }

      if (needOffset) {
        if (fieldCursor + 8 > dataEnd) {
          throw new Error(
            "Invalid ZIP64 extra field: missing local header offset",
          );
        }

        out.localHeaderOffset = readUInt64LEAsSafeNumber(
          extra,
          fieldCursor,
          "ZIP64 local header offset",
        );
      }

      return out;
    }

    cursor = dataEnd;
  }

  throw new Error("Invalid ZIP: missing required ZIP64 extra field");
}

export async function openBoundedZip(
  zipPath: string,
): Promise<BoundedZipArchive> {
  const fileStats = await stat(zipPath);
  const fileSize = fileStats.size;

  if (fileSize < 22) {
    throw new Error(
      "Invalid ZIP: file is smaller than End of Central Directory",
    );
  }

  if (fileSize > MAX_IMPORT_ZIP_BYTES) {
    throw new Error("Invalid ZIP: archive exceeds maximum allowed size");
  }

  const handle = await open(zipPath, "r");

  try {
    const tailLen = Math.min(fileSize, 65_557);
    const tailStart = fileSize - tailLen;
    const tail = Buffer.allocUnsafe(tailLen);
    await handle.read(tail, 0, tailLen, tailStart);

    const eocdMatches: number[] = [];

    for (let pos = tail.length - 22; pos >= 0; pos--) {
      if (tail.readUInt32LE(pos) === EOCD_SIGNATURE) {
        const commentLen = tail.readUInt16LE(pos + 20);

        if (pos + 22 + commentLen === tail.length) {
          eocdMatches.push(pos);
        }
      }
    }

    if (eocdMatches.length === 0) {
      throw new Error(
        "Invalid ZIP: missing End of Central Directory signature",
      );
    }

    if (eocdMatches.length > 1) {
      throw new Error(
        "Invalid ZIP: ambiguous End of Central Directory markers",
      );
    }

    const eocdTailPos = eocdMatches[0]!;
    const eocdFileOffset = tailStart + eocdTailPos;
    const diskNumber = tail.readUInt16LE(eocdTailPos + 4);
    const cdStartDisk = tail.readUInt16LE(eocdTailPos + 6);
    const entriesOnDisk = tail.readUInt16LE(eocdTailPos + 8);
    let totalEntries = tail.readUInt16LE(eocdTailPos + 10);
    let cdSize = tail.readUInt32LE(eocdTailPos + 12);
    let cdOffset = tail.readUInt32LE(eocdTailPos + 16);

    const needsZip64 =
      diskNumber === 0xffff ||
      cdStartDisk === 0xffff ||
      entriesOnDisk === 0xffff ||
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff;

    let cdEndBoundary = eocdFileOffset;

    if (needsZip64) {
      if (eocdFileOffset < 20) {
        throw new Error(
          "Invalid ZIP64: missing End of Central Directory locator",
        );
      }

      const locatorOffset = eocdFileOffset - 20;
      const locator = Buffer.allocUnsafe(20);
      await handle.read(locator, 0, 20, locatorOffset);

      if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
        throw new Error("Invalid ZIP64: bad EOCD locator signature");
      }

      const zip64EocdDisk = locator.readUInt32LE(4);

      const zip64EocdOffset = readUInt64LEAsSafeNumber(
        locator,
        8,
        "ZIP64 EOCD offset",
      );

      const totalDisks = locator.readUInt32LE(16);

      if (zip64EocdDisk !== 0 || totalDisks > 1) {
        throw new Error("Invalid ZIP64: multi-disk archives are not supported");
      }

      if (zip64EocdOffset < 0 || zip64EocdOffset + 56 > locatorOffset) {
        throw new Error("Invalid ZIP64: EOCD offset outside archive bounds");
      }

      const zip64Eocd = Buffer.allocUnsafe(56);
      await handle.read(zip64Eocd, 0, 56, zip64EocdOffset);

      if (zip64Eocd.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        throw new Error("Invalid ZIP64: bad EOCD signature");
      }

      const disk64 = zip64Eocd.readUInt32LE(16);
      const cdDisk64 = zip64Eocd.readUInt32LE(20);

      if (disk64 !== 0 || cdDisk64 !== 0) {
        throw new Error("Invalid ZIP64: multi-disk archives are not supported");
      }

      const entriesOnDisk64 = readUInt64LEAsSafeNumber(
        zip64Eocd,
        24,
        "ZIP64 disk entries",
      );

      const totalEntries64 = readUInt64LEAsSafeNumber(
        zip64Eocd,
        32,
        "ZIP64 total entries",
      );

      const cdSize64 = readUInt64LEAsSafeNumber(
        zip64Eocd,
        40,
        "ZIP64 central directory size",
      );

      const cdOffset64 = readUInt64LEAsSafeNumber(
        zip64Eocd,
        48,
        "ZIP64 central directory offset",
      );

      if (entriesOnDisk64 !== totalEntries64) {
        throw new Error("Invalid ZIP64: inconsistent disk entry counts");
      }

      totalEntries = totalEntries64;
      cdSize = cdSize64;
      cdOffset = cdOffset64;
      cdEndBoundary = zip64EocdOffset;
    } else {
      if (
        diskNumber !== 0 ||
        cdStartDisk !== 0 ||
        entriesOnDisk !== totalEntries
      ) {
        throw new Error("Invalid ZIP: multi-disk archives are not supported");
      }
    }

    if (totalEntries > MAX_ZIP_ENTRIES) {
      throw new Error(
        `Invalid ZIP: entry count ${totalEntries} exceeds limit ${MAX_ZIP_ENTRIES}`,
      );
    }

    if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) {
      throw new Error(
        `Invalid ZIP: central directory size ${cdSize} exceeds limit ${MAX_CENTRAL_DIRECTORY_BYTES}`,
      );
    }

    if (cdOffset < 0 || cdOffset + cdSize > cdEndBoundary) {
      throw new Error(
        "Invalid ZIP: central directory extends past EOCD boundary",
      );
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);

    if (cdSize > 0) {
      let readTotal = 0;

      while (readTotal < cdSize) {
        const { bytesRead } = await handle.read(
          cdBuf,
          readTotal,
          cdSize - readTotal,
          cdOffset + readTotal,
        );

        if (bytesRead <= 0) {
          throw new Error(
            "Invalid ZIP: unexpected EOF reading central directory",
          );
        }

        readTotal += bytesRead;
      }
    }

    const entries: ZipEntryMeta[] = [];
    const entriesByPath = new Map<string, ZipEntryMeta>();
    let parsedRecords = 0;
    let cursor = 0;

    while (cursor < cdSize) {
      if (cursor + 46 > cdSize) {
        throw new Error(
          "Invalid ZIP: truncated central directory entry header",
        );
      }

      if (cdBuf.readUInt32LE(cursor) !== CENTRAL_FILE_HEADER_SIGNATURE) {
        throw new Error("Invalid ZIP: invalid central directory signature");
      }

      const bitFlag = cdBuf.readUInt16LE(cursor + 8);
      const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
      const entryCrc32 = cdBuf.readUInt32LE(cursor + 16);
      let compressedSize = cdBuf.readUInt32LE(cursor + 20);
      let uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
      const fileNameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const externalAttrs = cdBuf.readUInt32LE(cursor + 38);
      let localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

      const recordEnd = cursor + 46 + fileNameLen + extraLen + commentLen;

      if (recordEnd > cdSize) {
        throw new Error(
          "Invalid ZIP: central directory record exceeds declared directory size",
        );
      }

      const extraStart = cursor + 46 + fileNameLen;
      const extraEnd = extraStart + extraLen;

      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        const zip64Fields = parseZip64ExtraField(
          cdBuf.subarray(extraStart, extraEnd),
          uncompressedSize === 0xffffffff,
          compressedSize === 0xffffffff,
          localHeaderOffset === 0xffffffff,
        );

        if (zip64Fields.uncompressedSize !== undefined) {
          uncompressedSize = zip64Fields.uncompressedSize;
        }

        if (zip64Fields.compressedSize !== undefined) {
          compressedSize = zip64Fields.compressedSize;
        }

        if (zip64Fields.localHeaderOffset !== undefined) {
          localHeaderOffset = zip64Fields.localHeaderOffset;
        }
      }

      if ((bitFlag & 0x1) !== 0) {
        throw new Error("Invalid ZIP: encrypted archives are not supported");
      }

      const unixMode = (externalAttrs >>> 16) & 0o170000;

      if (unixMode === 0o120000) {
        throw new Error("Invalid ZIP: symbolic links are not allowed");
      }

      const rawName = cdBuf
        .subarray(cursor + 46, cursor + 46 + fileNameLen)
        .toString("utf8");

      const { normalized, isDirectory, ignored } =
        normalizeAndValidateZipEntryPath(rawName);

      parsedRecords += 1;

      if (ignored) {
        cursor = recordEnd;
        continue;
      }

      if (!isDirectory) {
        if (compressionMethod !== 0 && compressionMethod !== 8) {
          throw new Error(
            `Invalid ZIP: unsupported compression method ${compressionMethod} for "${normalized}"`,
          );
        }

        if (entriesByPath.has(normalized)) {
          throw new Error(`Invalid ZIP: duplicate entry "${normalized}"`);
        }
      }

      if (localHeaderOffset < 0 || localHeaderOffset + 30 > cdOffset) {
        throw new Error(
          `Invalid ZIP: local header offset out of bounds for "${normalized}"`,
        );
      }

      const meta: ZipEntryMeta = {
        name: normalized,
        isDirectory,
        compressionMethod,
        crc32: entryCrc32,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      };

      entries.push(meta);

      if (!isDirectory) {
        entriesByPath.set(normalized, meta);
      }

      cursor = recordEnd;
    }

    if (parsedRecords !== totalEntries || cursor !== cdSize) {
      throw new Error(
        `Invalid ZIP: EOCD entry count (${totalEntries}) disagrees with parsed entries (${parsedRecords})`,
      );
    }

    const readEntryBuffer = async (
      entryPath: string,
      budget?: ZipReadBudget,
    ): Promise<Buffer> => {
      const meta = entriesByPath.get(entryPath.normalize("NFC"));

      if (!meta) {
        throw new Error(`ZIP entry not found: "${entryPath}"`);
      }

      if (meta.uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error(
          `ZIP entry "${entryPath}" exceeds ${MAX_ENTRY_UNCOMPRESSED_BYTES} byte uncompressed cap`,
        );
      }

      if (
        budget &&
        budget.consumedBytes + meta.uncompressedSize > budget.maxTotalBytes
      ) {
        throw new Error("ZIP total parsed uncompressed limit exceeded");
      }

      const readHandle = await open(zipPath, "r");

      let dataStart: number;

      try {
        const lfh = Buffer.allocUnsafe(30);
        await readHandle.read(lfh, 0, 30, meta.localHeaderOffset);

        if (lfh.readUInt32LE(0) !== LOCAL_FILE_HEADER_SIGNATURE) {
          throw new Error(
            `Invalid ZIP: corrupt local file header for "${entryPath}"`,
          );
        }

        const lfhNameLen = lfh.readUInt16LE(26);
        const lfhExtraLen = lfh.readUInt16LE(28);
        dataStart = meta.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;

        if (dataStart < 0 || dataStart + meta.compressedSize > cdOffset) {
          throw new Error(
            `Invalid ZIP: compressed stream exceeds bounds for "${entryPath}"`,
          );
        }
      } finally {
        await readHandle.close();
      }

      if (meta.compressedSize === 0) {
        if (0 >>> 0 !== meta.crc32 >>> 0) {
          throw new Error(
            `Invalid ZIP: CRC32 mismatch on empty "${entryPath}"`,
          );
        }

        return Buffer.alloc(0);
      }

      const chunks: Buffer[] = [];
      let uncompressedRead = 0;

      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          uncompressedRead += chunk.length;

          if (uncompressedRead > MAX_ENTRY_UNCOMPRESSED_BYTES) {
            callback(
              new Error(
                `ZIP entry "${entryPath}" decompressed beyond ${MAX_ENTRY_UNCOMPRESSED_BYTES} bytes`,
              ),
            );

            return;
          }

          if (budget) {
            budget.consumedBytes += chunk.length;

            if (budget.consumedBytes > budget.maxTotalBytes) {
              callback(
                new Error("ZIP total uncompressed metadata limit exceeded"),
              );

              return;
            }
          }

          chunks.push(chunk);
          callback();
        },
      });

      const sourceStream = createReadStream(zipPath, {
        start: dataStart,
        end: dataStart + meta.compressedSize - 1,
      });

      if (meta.compressionMethod === 8) {
        await pipeline(sourceStream, createInflateRaw(), limiter);
      } else {
        await pipeline(sourceStream, limiter);
      }

      const out = Buffer.concat(chunks);
      const actualCrc = crc32(out) >>> 0;

      if (actualCrc !== meta.crc32 >>> 0) {
        throw new Error(`Invalid ZIP: CRC32 mismatch on "${entryPath}"`);
      }

      return out;
    };

    const readEntryJson = async <T>(
      entryPath: string,
      budget?: ZipReadBudget,
    ): Promise<T | null> => {
      const normalizedKey = entryPath.normalize("NFC");

      if (!entriesByPath.has(normalizedKey)) {
        return null;
      }

      const buf = await readEntryBuffer(normalizedKey, budget);

      return JSON.parse(buf.toString("utf8")) as T;
    };

    return {
      filePath: zipPath,
      fileSize,
      entriesByPath,
      entries,
      readEntryBuffer,
      readEntryJson,
    };
  } finally {
    await handle.close();
  }
}

export function detectExportRootPrefix(archive: BoundedZipArchive): string {
  if (
    archive.entriesByPath.has("users.json") ||
    archive.entriesByPath.has("org_users.json") ||
    archive.entriesByPath.has("channels.json")
  ) {
    return "";
  }

  const firstLevel = new Set<string>();

  for (const entry of archive.entries) {
    if (entry.isDirectory) continue;
    const parts = entry.name.split("/");

    if (
      parts.length === 2 &&
      (parts[1] === "users.json" ||
        parts[1] === "org_users.json" ||
        parts[1] === "channels.json")
    ) {
      firstLevel.add(`${parts[0]}/`);
    }

    if (
      parts.length === 4 &&
      parts[1] === "teams" &&
      (parts[3] === "channels.json" || parts[3] === "users.json")
    ) {
      firstLevel.add(`${parts[0]}/`);
    }
  }

  if (firstLevel.size === 1) {
    return [...firstLevel][0]!;
  }

  return "";
}

export function parseSlackTsMs(ts: string | undefined): number {
  if (!ts) return 0;
  const num = Number.parseFloat(ts);

  if (!Number.isFinite(num) || num < 0) return 0;

  return Math.round(num * 1000);
}

export function parseSlackEpochMs(
  raw: number | string | undefined,
): number | null {
  if (raw === undefined || raw === null) return null;

  const num =
    typeof raw === "number" ? raw : Number.parseFloat(String(raw).trim());

  if (!Number.isFinite(num) || num <= 0) return null;

  if (num > 1_000_000_000_000) {
    return num >= MIN_VALID_SLACK_EPOCH_SEC * 1000 ? Math.round(num) : null;
  }

  if (num < MIN_VALID_SLACK_EPOCH_SEC) {
    return null;
  }

  return Math.round(num * 1000);
}

export function parseSlackTsTuple(ts: string | undefined): [number, number] {
  if (!ts) return [0, 0];
  const [secRaw, fracRaw = "0"] = ts.split(".", 2);
  const sec = Number.parseInt(secRaw ?? "0", 10);
  const micros = Number.parseInt(fracRaw.padEnd(6, "0").slice(0, 6), 10);

  return [Number.isFinite(sec) ? sec : 0, Number.isFinite(micros) ? micros : 0];
}

export function compareSlackTs(
  a: string | undefined,
  b: string | undefined,
): number {
  const [aSec, aMic] = parseSlackTsTuple(a);
  const [bSec, bMic] = parseSlackTsTuple(b);

  if (aSec !== bSec) return aSec - bSec;

  if (aMic !== bMic) return aMic - bMic;

  return (a ?? "").localeCompare(b ?? "");
}

export function isChurnSlackMessage(msg: SlackMessageRecord): boolean {
  return msg.subtype !== undefined && CHURN_SUBTYPES.has(msg.subtype);
}

export function collectMessageFiles(msg: SlackMessageRecord): SlackFileRecord[] {
  const out: SlackFileRecord[] = [];
  const seenIds = new Set<string>();

  const pushFile = (f: SlackFileRecord | undefined) => {
    if (!f) return;

    if (f.id) {
      if (seenIds.has(f.id)) return;
      seenIds.add(f.id);
    }

    out.push(f);
  };

  for (const f of msg.files ?? []) {
    pushFile(f);
  }

  if (msg.file) {
    pushFile(msg.file);
  }

  for (const att of msg.attachments ?? []) {
    for (const f of att.files ?? []) {
      pushFile(f);
    }
  }

  return out;
}

export function getSlackDmMembers(ch: SlackChannelRecord): string[] {
  if (Array.isArray(ch.members) && ch.members.length > 0) {
    return ch.members;
  }

  if (ch.user) {
    return [ch.user];
  }

  return [];
}

export function listChannelDayEntries(
  archive: BoundedZipArchive,
  rootPrefix: string,
  channel: SlackChannelRecord,
): string[] {
  const basePrefix = (channel.folderPrefix ?? rootPrefix).normalize("NFC");
  const candidateFolders: string[] = [];

  if (channel.name) {
    candidateFolders.push(`${basePrefix}${channel.name.normalize("NFC")}/`);
  }

  if (channel.id && channel.id !== channel.name) {
    candidateFolders.push(`${basePrefix}${channel.id.normalize("NFC")}/`);
  }

  const found: string[] = [];

  for (const folder of candidateFolders) {
    for (const entry of archive.entries) {
      if (
        !entry.isDirectory &&
        entry.name.startsWith(folder) &&
        entry.name.endsWith(".json")
      ) {
        const rest = entry.name.slice(folder.length);

        if (!rest.includes("/") && !rest.startsWith("._")) {
          found.push(entry.name);
        }
      }
    }

    if (found.length > 0) {
      break;
    }
  }

  found.sort();

  return found;
}

export function deriveSlackTeamId(
  users: readonly SlackUserRecord[],
  rootPrefix: string,
): string {
  for (const user of users) {
    if (
      user.team_id &&
      !user.is_stranger &&
      !user.is_restricted &&
      !user.is_ultra_restricted
    ) {
      return user.team_id;
    }
  }

  for (const user of users) {
    if (user.team_id) return user.team_id;
  }

  const digest = createHash("sha256")
    .update(
      users
        .map((u) => u.id)
        .sort()
        .join(",") ||
        rootPrefix ||
        "slack",
    )
    .digest("hex")
    .slice(0, 12);

  return `T${digest.toUpperCase()}`;
}

export function classifySlackUser(
  user: SlackUserRecord,
  workspaceTeamId: string,
): { isBot: boolean; isDeleted: boolean; isExternal: boolean } {
  const isBot =
    user.is_bot === true ||
    user.is_app_user === true ||
    user.id === "USLACKBOT";

  const isDeleted = user.deleted === true;

  const isExternal =
    user.is_stranger === true ||
    user.is_restricted === true ||
    user.is_ultra_restricted === true ||
    (Boolean(user.team_id) && user.team_id !== workspaceTeamId);

  return { isBot, isDeleted, isExternal };
}

export function slackBestDisplayName(user: SlackUserRecord): string {
  const candidates = [
    user.profile?.display_name,
    user.profile?.real_name,
    user.real_name,
    user.name,
    user.id,
  ];

  for (const c of candidates) {
    const trimmed = c?.trim();

    if (trimmed) return trimmed;
  }

  return user.id;
}

export function slackBestUsername(user: SlackUserRecord): string {
  const raw = (user.name ?? user.profile?.display_name ?? user.id)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");

  return raw.slice(0, 40) || user.id.toLowerCase();
}

export async function measureDiskBudget(dataDir: string): Promise<{
  freeDiskBytes: number;
  maxAllowedBudgetBytes: number;
}> {
  try {
    const stats = await statfs(dataDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);

    const reserve = Math.min(
      MIN_IMPORT_DISK_RESERVE_BYTES,
      Math.floor(totalBytes * 0.2),
    );

    const maxAllowedBudgetBytes = Math.max(0, freeBytes - reserve);

    return { freeDiskBytes: freeBytes, maxAllowedBudgetBytes };
  } catch {
    return { freeDiskBytes: 0, maxAllowedBudgetBytes: 0 };
  }
}

function parseEmojiManifest(
  raw: unknown,
): Map<string, string> {
  const out = new Map<string, string>();

  if (!raw || typeof raw !== "object") {
    return out;
  }

  const record =
    "emoji" in raw &&
    raw.emoji &&
    typeof raw.emoji === "object" &&
    !Array.isArray(raw.emoji)
      ? (raw.emoji as Record<string, unknown>)
      : (raw as Record<string, unknown>);

  for (const [name, val] of Object.entries(record)) {
    if (typeof val === "string" && name.trim().length > 0) {
      out.set(name.trim().toLowerCase(), val.trim());
    }
  }

  return out;
}

export interface SlackExportLoadedMetadata {
  archive: BoundedZipArchive;
  budget: ZipReadBudget;
  rootPrefix: string;
  slackTeamId: string;
  slackTeamName: string;
  users: SlackUserRecord[];
  publicChannels: SlackChannelRecord[];
  privateChannels: SlackChannelRecord[];
  mpimChannels: SlackChannelRecord[];
  dmChannels: SlackChannelRecord[];
  userGroups: SlackUserGroupRecord[];
  canvases: SlackCanvasRecord[];
  lists: SlackListRecord[];
  bookmarks: SlackBookmarkRecord[];
  emojiManifest: Map<string, string>;
  embeddedFilesById: Map<string, string>;
  embeddedEmojisByName: Map<string, string>;
  embeddedAvatarsById: Map<string, string>;
  embeddedCanvasesById: Map<string, string>;
  exportScope: "public_only" | "full_with_private_and_dms";
}

export async function loadSlackExportMetadata(
  zipPath: string,
): Promise<SlackExportLoadedMetadata> {
  const archive = await openBoundedZip(zipPath);

  const budget: ZipReadBudget = {
    consumedBytes: 0,
    maxTotalBytes: MAX_TOTAL_PARSED_JSON_BYTES,
  };

  const rootPrefix = detectExportRootPrefix(archive);

  const usersById = new Map<string, SlackUserRecord>();
  const publicChannelsById = new Map<string, SlackChannelRecord>();
  const privateChannelsById = new Map<string, SlackChannelRecord>();
  const mpimChannelsById = new Map<string, SlackChannelRecord>();
  const dmChannelsById = new Map<string, SlackChannelRecord>();
  const userGroupsById = new Map<string, SlackUserGroupRecord>();
  const canvasesById = new Map<string, SlackCanvasRecord>();
  const listsById = new Map<string, SlackListRecord>();
  const bookmarks: SlackBookmarkRecord[] = [];
  const emojiManifest = new Map<string, string>();

  const loadWorkspaceSlice = async (prefix: string) => {
    const usersRaw =
      (await archive.readEntryJson<SlackUserRecord[]>(
        `${prefix}users.json`,
        budget,
      )) ?? [];

    const orgUsersRaw =
      (await archive.readEntryJson<SlackUserRecord[]>(
        `${prefix}org_users.json`,
        budget,
      )) ?? [];

    for (const u of [...usersRaw, ...orgUsersRaw]) {
      if (u?.id) {
        usersById.set(u.id, u);
      }
    }

    const pubs =
      (await archive.readEntryJson<SlackChannelRecord[]>(
        `${prefix}channels.json`,
        budget,
      )) ?? [];

    for (const ch of pubs) {
      if (ch?.id && !publicChannelsById.has(ch.id)) {
        publicChannelsById.set(ch.id, { ...ch, folderPrefix: prefix });
      }
    }

    const privs =
      (await archive.readEntryJson<SlackChannelRecord[]>(
        `${prefix}groups.json`,
        budget,
      )) ?? [];

    for (const ch of privs) {
      if (ch?.id && !privateChannelsById.has(ch.id)) {
        privateChannelsById.set(ch.id, { ...ch, folderPrefix: prefix });
      }
    }

    const mpims =
      (await archive.readEntryJson<SlackChannelRecord[]>(
        `${prefix}mpims.json`,
        budget,
      )) ?? [];

    for (const ch of mpims) {
      if (ch?.id && !mpimChannelsById.has(ch.id)) {
        mpimChannelsById.set(ch.id, { ...ch, folderPrefix: prefix });
      }
    }

    const dms =
      (await archive.readEntryJson<SlackChannelRecord[]>(
        `${prefix}dms.json`,
        budget,
      )) ?? [];

    for (const ch of dms) {
      if (ch?.id && !dmChannelsById.has(ch.id)) {
        dmChannelsById.set(ch.id, { ...ch, folderPrefix: prefix });
      }
    }

    const groups =
      (await archive.readEntryJson<SlackUserGroupRecord[]>(
        `${prefix}usergroups.json`,
        budget,
      )) ?? [];

    for (const ug of groups) {
      if (ug?.id && !userGroupsById.has(ug.id)) {
        userGroupsById.set(ug.id, ug);
      }
    }

    const sliceCanvases =
      (await archive.readEntryJson<SlackCanvasRecord[]>(
        `${prefix}canvases.json`,
        budget,
      )) ?? [];

    for (const c of sliceCanvases) {
      if (c?.id && !canvasesById.has(c.id)) {
        canvasesById.set(c.id, c);
      }
    }

    const sliceLists =
      (await archive.readEntryJson<SlackListRecord[]>(
        `${prefix}lists.json`,
        budget,
      )) ?? [];

    for (const l of sliceLists) {
      if (l?.id && !listsById.has(l.id)) {
        listsById.set(l.id, l);
      }
    }

    const sliceBookmarks =
      (await archive.readEntryJson<SlackBookmarkRecord[]>(
        `${prefix}bookmarks.json`,
        budget,
      )) ?? [];

    for (const bm of sliceBookmarks) {
      if (bm) {
        bookmarks.push(bm);
      }
    }

    const emojiRaw =
      (await archive.readEntryJson<unknown>(
        `${prefix}emoji.json`,
        budget,
      )) ??
      (await archive.readEntryJson<unknown>(
        `${prefix}custom_emoji.json`,
        budget,
      ));

    for (const [k, v] of parseEmojiManifest(emojiRaw)) {
      if (!emojiManifest.has(k)) {
        emojiManifest.set(k, v);
      }
    }
  };

  await loadWorkspaceSlice(rootPrefix);

  const gridTeamPrefixes = new Set<string>();
  const teamsBase = `${rootPrefix}teams/`;

  for (const entry of archive.entries) {
    if (entry.isDirectory || !entry.name.startsWith(teamsBase)) continue;
    const rest = entry.name.slice(teamsBase.length);
    const slash = rest.indexOf("/");

    if (slash > 0) {
      gridTeamPrefixes.add(`${teamsBase}${rest.slice(0, slash + 1)}`);
    }
  }

  for (const teamPrefix of [...gridTeamPrefixes].sort()) {
    await loadWorkspaceSlice(teamPrefix);
  }

  const users = [...usersById.values()];
  const publicChannels = [...publicChannelsById.values()];
  const privateChannels = [...privateChannelsById.values()];
  const mpimChannels = [...mpimChannelsById.values()];
  const dmChannels = [...dmChannelsById.values()];
  const userGroups = [...userGroupsById.values()];
  const canvases = [...canvasesById.values()];
  const lists = [...listsById.values()];

  const embeddedFilesById = new Map<string, string>();
  const embeddedEmojisByName = new Map<string, string>();
  const embeddedAvatarsById = new Map<string, string>();
  const embeddedCanvasesById = new Map<string, string>();

  for (const entry of archive.entries) {
    if (entry.isDirectory) continue;

    const rel = entry.name.startsWith(rootPrefix)
      ? entry.name.slice(rootPrefix.length)
      : entry.name;

    const parts = rel.split("/");

    if (
      parts.length >= 3 &&
      (parts[0] === "__uploads" || parts[0] === "files") &&
      parts[1]
    ) {
      embeddedFilesById.set(parts[1], entry.name);
    } else if (parts.length === 2 && parts[0] === "__emojis" && parts[1]) {
      const base = parts[1].replace(/\.[a-z0-9]+$/iu, "").toLowerCase();

      if (base) {
        embeddedEmojisByName.set(base, entry.name);
      }
    } else if (parts.length === 2 && parts[0] === "__avatars" && parts[1]) {
      const base = parts[1].replace(/\.[a-z0-9]+$/iu, "");

      if (base) {
        embeddedAvatarsById.set(base, entry.name);
      }
    } else if (entry.name.toLowerCase().endsWith(".html")) {
      const match = /(F[A-Z0-9]{6,})/u.exec(entry.name);

      if (match) {
        embeddedCanvasesById.set(match[1]!, entry.name);
      }
    }
  }

  if (
    users.length === 0 &&
    publicChannels.length === 0 &&
    privateChannels.length === 0 &&
    dmChannels.length === 0 &&
    mpimChannels.length === 0
  ) {
    throw new Error(
      "This ZIP does not look like a Slack Workspace Export (missing users.json and channels.json)",
    );
  }

  const hasPrivateOrDmsInFiles =
    archive.entriesByPath.has(`${rootPrefix}groups.json`) ||
    archive.entriesByPath.has(`${rootPrefix}dms.json`) ||
    archive.entriesByPath.has(`${rootPrefix}mpims.json`) ||
    privateChannels.length > 0 ||
    dmChannels.length > 0 ||
    mpimChannels.length > 0;

  const exportScope: "public_only" | "full_with_private_and_dms" =
    hasPrivateOrDmsInFiles ? "full_with_private_and_dms" : "public_only";

  const slackTeamId = deriveSlackTeamId(users, rootPrefix);

  const slackTeamName = rootPrefix
    ? rootPrefix.replace(/\/$/u, "")
    : `Slack (${slackTeamId})`;

  return {
    archive,
    budget,
    rootPrefix,
    slackTeamId,
    slackTeamName,
    users,
    publicChannels,
    privateChannels,
    mpimChannels,
    dmChannels,
    userGroups,
    canvases,
    lists,
    bookmarks,
    emojiManifest,
    embeddedFilesById,
    embeddedEmojisByName,
    embeddedAvatarsById,
    embeddedCanvasesById,
    exportScope,
  };
}

export async function prescanSlackExport(args: {
  zipPath: string;
  dataDir: string;
  perFileCapBytes?: number;
  includeArchived?: boolean;
}): Promise<{
  summary: SlackPrescanSummary;
  metadata: SlackExportLoadedMetadata;
  userChannelStats: Map<
    string,
    { channelCount: number; privateChannelCount: number; dmCount: number }
  >;
}> {
  const metadata = await loadSlackExportMetadata(args.zipPath);

  const perFileCapBytes =
    args.perFileCapBytes ?? DEFAULT_IMPORT_ATTACHMENT_BYTES;

  const includeArchived = args.includeArchived ?? false;
  const { archive, budget, rootPrefix } = metadata;

  let skippedArchivedCount = 0;
  let archivedChannelCount = 0;
  let skippedEmptyOrSlackbotDmCount = 0;
  let totalMessages = 0;
  let eligibleFileCount = 0;
  let eligibleFileBytes = 0;
  let oversizedFileCount = 0;
  let unknownSizeFileCount = 0;
  let pinnedMessageCount = 0;
  let dateRangeMinMs: number | null = null;
  let dateRangeMaxMs: number | null = null;

  const userChannelStats = new Map<
    string,
    { channelCount: number; privateChannelCount: number; dmCount: number }
  >();

  const bumpUserStat = (
    userId: string,
    kind: "public" | "private" | "dm" | "mpim",
  ) => {
    let entry = userChannelStats.get(userId);

    if (!entry) {
      entry = { channelCount: 0, privateChannelCount: 0, dmCount: 0 };
      userChannelStats.set(userId, entry);
    }

    entry.channelCount += 1;

    if (kind === "private") {
      entry.privateChannelCount += 1;
    } else if (kind === "dm" || kind === "mpim") {
      entry.dmCount += 1;
    }
  };

  const scannedChannels: SlackPrescanChannel[] = [];

  const scanChannel = async (
    channel: SlackChannelRecord,
    slackKind: "public" | "private" | "dm" | "mpim",
  ) => {
    const isArchived = channel.is_archived === true;

    if (isArchived) {
      archivedChannelCount += 1;

      if (!includeArchived) {
        skippedArchivedCount += 1;

        return;
      }
    }

    const dmMembers =
      slackKind === "dm" ? getSlackDmMembers(channel) : (channel.members ?? []);

    if (slackKind === "dm" && dmMembers.includes("USLACKBOT")) {
      skippedEmptyOrSlackbotDmCount += 1;

      return;
    }

    const dayFiles = listChannelDayEntries(archive, rootPrefix, channel);
    let messageCount = 0;
    let fileCount = 0;
    let fileBytes = 0;
    let channelOversized = 0;
    const seenTs = new Set<string>();
    const channelPinTsSet = new Set<string>();

    for (const pin of channel.pins ?? []) {
      if (pin.id) {
        channelPinTsSet.add(pin.id);
      }
    }

    for (const dayFile of dayFiles) {
      const parsed = await archive.readEntryJson<unknown>(dayFile, budget);
      const rows = Array.isArray(parsed) ? (parsed as SlackMessageRecord[]) : [];

      for (const msg of rows) {
        if (!msg || typeof msg !== "object" || !msg.ts || isChurnSlackMessage(msg)) {
          continue;
        }

        if (
          msg.subtype === "message_changed" ||
          msg.subtype === "message_deleted" ||
          msg.subtype === "message_replied"
        ) {
          continue;
        }

        if (seenTs.has(msg.ts)) continue;
        seenTs.add(msg.ts);

        const tsMs = parseSlackTsMs(msg.ts);

        if (tsMs > 0) {
          dateRangeMinMs =
            dateRangeMinMs === null ? tsMs : Math.min(dateRangeMinMs, tsMs);
          dateRangeMaxMs =
            dateRangeMaxMs === null ? tsMs : Math.max(dateRangeMaxMs, tsMs);
        }

        messageCount += 1;

        if ((msg.pinned_to?.length ?? 0) > 0 || msg.pinned_info) {
          channelPinTsSet.add(msg.ts);
        }

        for (const file of collectMessageFiles(msg)) {
          if ((file.pinned_to?.length ?? 0) > 0) {
            channelPinTsSet.add(msg.ts);
          }

          const embeddedEntry = file.id
            ? metadata.embeddedFilesById.get(file.id)
            : undefined;

          if (
            !embeddedEntry &&
            (file.is_external === true || file.mode === "external")
          ) {
            continue;
          }

          const url = file.url_private_download ?? file.url_private;

          if (!embeddedEntry && !url) continue;

          const sizeFromZip = embeddedEntry
            ? archive.entriesByPath.get(embeddedEntry)?.uncompressedSize
            : undefined;

          const effectiveSize =
            typeof file.size === "number" && Number.isFinite(file.size)
              ? file.size
              : sizeFromZip;

          if (typeof effectiveSize !== "number" || !Number.isFinite(effectiveSize)) {
            unknownSizeFileCount += 1;
            fileCount += 1;
            eligibleFileCount += 1;
          } else if (effectiveSize > perFileCapBytes) {
            channelOversized += 1;
            oversizedFileCount += 1;
          } else {
            fileCount += 1;
            fileBytes += effectiveSize;
            eligibleFileCount += 1;
            eligibleFileBytes += effectiveSize;
          }
        }
      }
    }

    if (slackKind === "dm" && messageCount === 0) {
      skippedEmptyOrSlackbotDmCount += 1;

      return;
    }

    totalMessages += messageCount;
    pinnedMessageCount += channelPinTsSet.size;

    for (const uid of dmMembers) {
      bumpUserStat(uid, slackKind);
    }

    scannedChannels.push({
      slackChannelId: channel.id,
      name:
        channel.name?.trim() ||
        (slackKind === "dm"
          ? `dm-${channel.id}`
          : slackKind === "mpim"
            ? `group-dm-${channel.id}`
            : channel.id),
      slackKind,
      isGeneral: channel.is_general === true || channel.name === "general",
      isArchived,
      memberCount: dmMembers.length,
      messageCount,
      fileCount,
      fileBytes,
      oversizedCount: channelOversized,
      pinCount: channelPinTsSet.size,
      bookmarkCount: channel.bookmarks?.length ?? 0,
    });
  };

  for (const ch of metadata.publicChannels) {
    await scanChannel(ch, "public");
  }

  for (const ch of metadata.privateChannels) {
    await scanChannel(ch, "private");
  }

  for (const ch of metadata.mpimChannels) {
    await scanChannel(ch, "mpim");
  }

  for (const ch of metadata.dmChannels) {
    await scanChannel(ch, "dm");
  }

  let activeHumanUserCount = 0;
  let botUserCount = 0;
  let deletedUserCount = 0;
  let externalUserCount = 0;

  for (const u of metadata.users) {
    const cls = classifySlackUser(u, metadata.slackTeamId);

    if (cls.isBot) botUserCount += 1;
    else if (cls.isDeleted) deletedUserCount += 1;
    else if (cls.isExternal) externalUserCount += 1;
    else activeHumanUserCount += 1;
  }

  const disk = await measureDiskBudget(args.dataDir);

  const summary: SlackPrescanSummary = {
    slackTeamId: metadata.slackTeamId,
    slackTeamName: metadata.slackTeamName,
    exportScope: metadata.exportScope,
    dateRangeMinMs,
    dateRangeMaxMs,
    publicChannelCount: scannedChannels.filter((c) => c.slackKind === "public")
      .length,
    privateChannelCount: scannedChannels.filter(
      (c) => c.slackKind === "private",
    ).length,
    dmCount: scannedChannels.filter((c) => c.slackKind === "dm").length,
    mpimCount: scannedChannels.filter((c) => c.slackKind === "mpim").length,
    skippedArchivedCount,
    archivedChannelCount,
    skippedEmptyOrSlackbotDmCount,
    activeHumanUserCount,
    botUserCount,
    deletedUserCount,
    externalUserCount,
    totalMessages,
    eligibleFileCount,
    eligibleFileBytes,
    oversizedFileCount,
    unknownSizeFileCount,
    pinnedMessageCount,
    userGroupCount: metadata.userGroups.length,
    canvasCount: metadata.canvases.length,
    listCount: metadata.lists.length,
    customEmojiCount: new Set([
      ...metadata.emojiManifest.keys(),
      ...metadata.embeddedEmojisByName.keys(),
    ]).size,
    embeddedFileCount: metadata.embeddedFilesById.size,
    freeDiskBytes: disk.freeDiskBytes,
    maxAllowedBudgetBytes: disk.maxAllowedBudgetBytes,
    channels: scannedChannels,
  };

  return { summary, metadata, userChannelStats };
}
