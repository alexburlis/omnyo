import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  experimental_getHttpCallerUser,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  INLINE_RASTER_MIMES,
  MAX_ATTACHMENT_BYTES,
  MAX_UPLOAD_CHUNK_BYTES,
} from "../contract";

const DOWNLOAD_PATH = "/attachments/download";

const UPLOAD_INIT_PATH = "/attachments/upload-init";

const UPLOAD_CHUNK_PATH = "/attachments/upload-chunk";

const UPLOAD_COMPLETE_PATH = "/attachments/upload-complete";

const ACTIVE_OR_HTML_MIMES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml",
]);

const uploadInitSchema = z.object({
  channelId: z.string().min(1),
  fileName: z.string().min(1).max(255),
  mime: z.string().max(128).optional(),
  sizeBytes: z.number().int().positive(),
});

const uploadCompleteSchema = z.object({
  attachmentId: z.string().min(1),
});

interface AttachmentRow {
  id: string;
  channel_id: string;
  message_id: string | null;
  uploader_user_id: string;
  status: "uploading" | "staged" | "attached" | "deleted";
  file_name: string;
  mime: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  blob_path: string;
  created_at: number;
}

interface DatabaseListRow {
  name: string;
  file: string;
}

export function attachmentDownloadUrl(attachmentId: string): string {
  return `/api/v1/plugins/team-chat/http${DOWNLOAD_PATH}?id=${encodeURIComponent(attachmentId)}`;
}

export function sanitizeFileName(raw: string): string {
  const leaf = basename(raw.replace(/\\/gu, "/"))
    .replace(/[\x00-\x1f\x7f"<>|:*?]/gu, "_")
    .replace(/^\.+/u, "")
    .trim();

  if (leaf.length === 0 || leaf === "." || leaf === "..") {
    return "attachment";
  }

  return leaf.slice(0, 180);
}

export function pathInside(root: string, relativePath: string): string {
  const absRoot = resolve(root);
  const absCandidate = resolve(absRoot, relativePath);

  if (
    absCandidate !== absRoot &&
    !absCandidate.startsWith(`${absRoot}${sep}`)
  ) {
    throw new Error("Path escapes plugin data directory");
  }

  return absCandidate;
}

export function teamChatDataDirectory(
  api: PluginApi,
  db: Database.Database,
): string {
  const main = db
    .prepare<[], DatabaseListRow>("PRAGMA database_list")
    .all()
    .find((row) => row.name === "main");

  if (!main?.file) {
    throw new Error("Team Chat storage requires a file-backed SQLite database");
  }

  return dirname(main.file);
}

function bytesMatch(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (bytes.length < offset + expected.length) return false;

  return expected.every((val, index) => bytes[offset + index] === val);
}

export interface DetectedRaster {
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  width: number | null;
  height: number | null;
}

function readUInt24LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16);
}

function parseJpegDimensions(bytes: Uint8Array): {
  width: number | null;
  height: number | null;
} {
  let offset = 2;

  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    offset += 2;

    if (marker === 0xd8 || marker === 0xd9) continue;

    if (offset + 2 > bytes.length) break;
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;

    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (offset + 7 <= bytes.length) {
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;

        return { width, height };
      }

      break;
    }

    if (length < 2) break;
    offset += length;
  }

  return { width: null, height: null };
}

function parseWebpDimensions(bytes: Uint8Array): {
  width: number | null;
  height: number | null;
} {
  if (bytes.length < 30) return { width: null, height: null };

  const chunk = String.fromCharCode(
    bytes[12]!,
    bytes[13]!,
    bytes[14]!,
    bytes[15]!,
  );

  if (chunk === "VP8 " && bytes.length >= 30) {
    const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
    const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;

    return { width, height };
  }

  if (chunk === "VP8L" && bytes.length >= 25) {
    const bits =
      bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);

    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;

    return { width, height };
  }

  if (chunk === "VP8X" && bytes.length >= 30) {
    const width = readUInt24LE(bytes, 24) + 1;
    const height = readUInt24LE(bytes, 27) + 1;

    return { width, height };
  }

  return { width: null, height: null };
}

export function detectInlineRaster(bytes: Uint8Array): DetectedRaster | null {
  if (bytesMatch(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    const width =
      bytes.length >= 24
        ? ((bytes[16]! << 24) |
            (bytes[17]! << 16) |
            (bytes[18]! << 8) |
            bytes[19]!) >>>
          0
        : null;

    const height =
      bytes.length >= 24
        ? ((bytes[20]! << 24) |
            (bytes[21]! << 16) |
            (bytes[22]! << 8) |
            bytes[23]!) >>>
          0
        : null;

    return { mime: "image/png", width, height };
  }

  if (bytesMatch(bytes, 0, [0xff, 0xd8, 0xff])) {
    const dims = parseJpegDimensions(bytes);

    return { mime: "image/jpeg", ...dims };
  }

  if (
    bytesMatch(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    bytesMatch(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    const width = bytes.length >= 10 ? bytes[6]! | (bytes[7]! << 8) : null;

    const height = bytes.length >= 10 ? bytes[8]! | (bytes[9]! << 8) : null;

    return { mime: "image/gif", width, height };
  }

  if (
    bytesMatch(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
    bytesMatch(bytes, 8, [0x57, 0x45, 0x42, 0x50])
  ) {
    const dims = parseWebpDimensions(bytes);

    return { mime: "image/webp", ...dims };
  }

  return null;
}

export function isInlineRasterMime(mime: string): boolean {
  const normalized = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";

  for (const allowed of INLINE_RASTER_MIMES.values()) {
    if (allowed === normalized) return true;
  }

  return false;
}

export function safeDownloadMime(claimedMime: string | undefined): string {
  const normalized = claimedMime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";

  if (
    normalized.length === 0 ||
    ACTIVE_OR_HTML_MIMES.has(normalized) ||
    isInlineRasterMime(normalized)
  ) {
    return "application/octet-stream";
  }

  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/u.test(normalized)
    ? normalized
    : "application/octet-stream";
}

function isChannelMember(
  db: Database.Database,
  channelId: string,
  userId: string,
): boolean {
  const row = db
    .prepare<[string, string], { ok: number }>(
      `SELECT 1 AS ok FROM channel_members WHERE channel_id = ? AND user_id = ? LIMIT 1`,
    )
    .get(channelId, userId);

  return row !== undefined;
}

export async function readHeadBytes(
  filePath: string,
  maxBytes = 65_536,
): Promise<Uint8Array> {
  const handle = await open(filePath, "r");

  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);

    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function sweepExpiredUploads(args: {
  db: Database.Database;
  dataDir: string;
  now?: number;
  maxAgeMs?: number;
}): Promise<number> {
  const now = args.now ?? Date.now();
  const maxAgeMs = args.maxAgeMs ?? 24 * 60 * 60 * 1000;
  const cutoff = now - maxAgeMs;

  const expired = args.db
    .prepare<[number], AttachmentRow>(
      `SELECT * FROM attachments WHERE status IN ('uploading', 'staged') AND created_at < ?`,
    )
    .all(cutoff);

  for (const row of expired) {
    const tmpPath = pathInside(args.dataDir, join("tmp", row.id));
    await rm(tmpPath, { force: true }).catch(() => undefined);

    if (row.blob_path.length > 0) {
      const blobFull = pathInside(args.dataDir, row.blob_path);
      await rm(dirname(blobFull), { recursive: true, force: true }).catch(
        () => undefined,
      );
    }

    args.db
      .prepare(`UPDATE attachments SET status = 'deleted' WHERE id = ?`)
      .run(row.id);
  }

  let removedCount = expired.length;

  const runningJobsExist = (() => {
    try {
      const row = args.db
        .prepare<[], { ok: number }>(
          `SELECT 1 AS ok FROM slack_import_jobs WHERE status = 'running' LIMIT 1`,
        )
        .get();

      return row !== undefined;
    } catch {
      return false;
    }
  })();

  const runningUploadIds = new Set<string>();
  const runningJobIds = new Set<string>();

  if (runningJobsExist) {
    try {
      const activeRows = args.db
        .prepare<[], { id: string; upload_id: string }>(
          `SELECT id, upload_id FROM slack_import_jobs WHERE status = 'running'`,
        )
        .all();

      for (const r of activeRows) {
        runningJobIds.add(r.id);
        runningUploadIds.add(r.upload_id);
      }
    } catch {}
  }

  const slackImportsDir = pathInside(
    args.dataDir,
    join("host-data", "slack-imports"),
  );

  const slackTmpDir = pathInside(
    args.dataDir,
    join("host-data", "slack-imports", "tmp"),
  );

  try {
    const entries = await readdir(slackImportsDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name === "tmp") continue;
      const fullPath = join(slackImportsDir, entry.name);
      const baseId = entry.name.replace(/\.zip$/u, "");

      if (runningUploadIds.has(baseId)) continue;

      const info = await stat(fullPath).catch(() => null);

      if (info && info.mtimeMs < cutoff) {
        await rm(fullPath, { recursive: true, force: true }).catch(
          () => undefined,
        );
        removedCount += 1;
      }
    }
  } catch {}

  try {
    const tmpEntries = await readdir(slackTmpDir, { withFileTypes: true });

    for (const entry of tmpEntries) {
      if (runningJobIds.has(entry.name)) continue;
      const fullPath = join(slackTmpDir, entry.name);
      const info = await stat(fullPath).catch(() => null);

      if (!info || info.mtimeMs < cutoff) {
        await rm(fullPath, { recursive: true, force: true }).catch(
          () => undefined,
        );
        removedCount += 1;
      }
    }
  } catch {}

  const slackExportsDir = pathInside(
    args.dataDir,
    join("host-data", "slack-exports"),
  );

  try {
    const exportEntries = await readdir(slackExportsDir, {
      withFileTypes: true,
    });

    for (const entry of exportEntries) {
      const fullPath = join(slackExportsDir, entry.name);
      const info = await stat(fullPath).catch(() => null);

      if (!info || info.mtimeMs < cutoff) {
        await rm(fullPath, { recursive: true, force: true }).catch(
          () => undefined,
        );
        removedCount += 1;
      }
    }
  } catch {}

  return removedCount;
}

export async function removeAttachmentBlob(args: {
  dataDir: string;
  blobPath: string;
  attachmentId: string;
}): Promise<void> {
  const tmpPath = pathInside(args.dataDir, join("tmp", args.attachmentId));
  await rm(tmpPath, { force: true }).catch(() => undefined);

  if (args.blobPath.length > 0) {
    const blobFull = pathInside(args.dataDir, args.blobPath);
    await rm(dirname(blobFull), { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

export function registerTeamChatAttachments(
  api: PluginApi,
  db: Database.Database,
): { dataDir: string } {
  const dataDir = teamChatDataDirectory(api, db);

  api.http.route(
    "POST",
    UPLOAD_INIT_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const parsed = uploadInitSchema.safeParse(
        await context.req.json().catch(() => null),
      );

      if (!parsed.success) {
        return context.json({ error: "Invalid attachment metadata" }, 400);
      }

      if (parsed.data.sizeBytes > MAX_ATTACHMENT_BYTES) {
        return context.json(
          { error: "Attachments must be 25 MB or smaller" },
          413,
        );
      }

      if (!isChannelMember(db, parsed.data.channelId, caller.userId)) {
        return context.json({ error: "Not a member of this channel" }, 403);
      }

      const id = `att_${randomUUID().replace(/-/gu, "")}`;
      const safeName = sanitizeFileName(parsed.data.fileName);
      const blobPath = join("blobs", id, safeName);
      pathInside(dataDir, blobPath);
      const tmpPath = pathInside(dataDir, join("tmp", id));
      await mkdir(dirname(tmpPath), { recursive: true });

      const now = Date.now();
      const claimedMime = safeDownloadMime(parsed.data.mime);

      db.prepare(
        `INSERT INTO attachments (
          id, channel_id, message_id, uploader_user_id, status, file_name, mime, size_bytes, width, height, blob_path, created_at
        ) VALUES (?, ?, NULL, ?, 'uploading', ?, ?, 0, NULL, NULL, ?, ?)`,
      ).run(
        id,
        parsed.data.channelId,
        caller.userId,
        safeName,
        claimedMime,
        blobPath,
        now,
      );

      return context.json(
        {
          attachmentId: id,
          fileName: safeName,
          maxChunkBytes: MAX_UPLOAD_CHUNK_BYTES,
        },
        201,
      );
    },
    { auth: "local" },
  );

  api.http.route(
    "POST",
    UPLOAD_CHUNK_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const attachmentId =
        context.req.header("x-attachment-id")?.trim() ??
        context.req.query("attachmentId")?.trim() ??
        "";

      if (!attachmentId) {
        return context.json({ error: "Missing attachmentId" }, 400);
      }

      const row = db
        .prepare<[string], AttachmentRow>(
          `SELECT * FROM attachments WHERE id = ? LIMIT 1`,
        )
        .get(attachmentId);

      if (!row || row.uploader_user_id !== caller.userId) {
        return context.json({ error: "Attachment not found" }, 404);
      }

      if (row.status !== "uploading") {
        return context.json({ error: "Attachment upload is not active" }, 409);
      }

      const tmpPath = pathInside(dataDir, join("tmp", row.id));
      await mkdir(dirname(tmpPath), { recursive: true });

      const existingBytes = await stat(tmpPath)
        .then((entry) => entry.size)
        .catch(() => 0);

      let writtenThisChunk = 0;

      if (context.req.raw.body) {
        const reader = context.req.raw.body.getReader();
        const stream = createWriteStream(tmpPath, { flags: "a" });

        try {
          for (;;) {
            const { done, value } = await reader.read();

            if (done) break;

            if (value) {
              writtenThisChunk += value.byteLength;

              if (writtenThisChunk > MAX_UPLOAD_CHUNK_BYTES + 1024) {
                stream.destroy();
                await reader.cancel().catch(() => undefined);

                return context.json(
                  { error: "Upload chunk exceeds 4 MB limit" },
                  413,
                );
              }

              if (existingBytes + writtenThisChunk > MAX_ATTACHMENT_BYTES) {
                stream.destroy();
                await reader.cancel().catch(() => undefined);

                return context.json(
                  { error: "Attachment exceeds 25 MB limit" },
                  413,
                );
              }

              await new Promise<void>((res, rej) => {
                stream.write(value, (err) => (err ? rej(err) : res()));
              });
            }
          }

          await new Promise<void>((res, rej) => {
            stream.end((err?: Error | null) => (err ? rej(err) : res()));
          });
        } catch (error) {
          stream.destroy();
          throw error;
        }
      } else {
        const buf = new Uint8Array(await context.req.raw.arrayBuffer());
        writtenThisChunk = buf.byteLength;

        if (writtenThisChunk > MAX_UPLOAD_CHUNK_BYTES + 1024) {
          return context.json(
            { error: "Upload chunk exceeds 4 MB limit" },
            413,
          );
        }

        if (existingBytes + writtenThisChunk > MAX_ATTACHMENT_BYTES) {
          return context.json({ error: "Attachment exceeds 25 MB limit" }, 413);
        }

        const stream = createWriteStream(tmpPath, { flags: "a" });
        await new Promise<void>((res, rej) => {
          stream.end(buf, (err?: Error | null) => (err ? rej(err) : res()));
        });
      }

      const totalBytes = existingBytes + writtenThisChunk;
      db.prepare(`UPDATE attachments SET size_bytes = ? WHERE id = ?`).run(
        totalBytes,
        row.id,
      );

      return context.json({ ok: true, receivedBytes: totalBytes });
    },
    { auth: "local-binary" },
  );

  api.http.route(
    "POST",
    UPLOAD_COMPLETE_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const parsed = uploadCompleteSchema.safeParse(
        await context.req.json().catch(() => null),
      );

      if (!parsed.success) {
        return context.json({ error: "Missing attachmentId" }, 400);
      }

      const row = db
        .prepare<[string], AttachmentRow>(
          `SELECT * FROM attachments WHERE id = ? LIMIT 1`,
        )
        .get(parsed.data.attachmentId);

      if (!row || row.uploader_user_id !== caller.userId) {
        return context.json({ error: "Attachment not found" }, 404);
      }

      if (row.status !== "uploading") {
        return context.json(
          { error: "Attachment upload already finalized" },
          409,
        );
      }

      const tmpPath = pathInside(dataDir, join("tmp", row.id));
      const fileStat = await stat(tmpPath).catch(() => null);

      if (
        fileStat === null ||
        fileStat.size <= 0 ||
        fileStat.size > MAX_ATTACHMENT_BYTES
      ) {
        return context.json(
          { error: "Uploaded file missing or invalid size" },
          400,
        );
      }

      const head = await readHeadBytes(tmpPath);
      const raster = detectInlineRaster(head);
      const finalMime = raster ? raster.mime : safeDownloadMime(row.mime);
      const safeName = sanitizeFileName(row.file_name);
      const blobRelPath = join("blobs", row.id, safeName);
      const blobFullPath = pathInside(dataDir, blobRelPath);

      await mkdir(dirname(blobFullPath), { recursive: true });
      await rename(tmpPath, blobFullPath);

      db.prepare(
        `UPDATE attachments
         SET status = 'staged',
             file_name = ?,
             mime = ?,
             size_bytes = ?,
             width = ?,
             height = ?,
             blob_path = ?
         WHERE id = ? AND status = 'uploading'`,
      ).run(
        safeName,
        finalMime,
        fileStat.size,
        raster?.width ?? null,
        raster?.height ?? null,
        blobRelPath,
        row.id,
      );

      return context.json({
        attachment: {
          id: row.id,
          channelId: row.channel_id,
          messageId: null,
          uploaderUserId: row.uploader_user_id,
          status: "staged",
          fileName: safeName,
          mime: finalMime,
          sizeBytes: fileStat.size,
          width: raster?.width ?? null,
          height: raster?.height ?? null,
          isImage: raster !== null,
          downloadUrl: attachmentDownloadUrl(row.id),
        },
      });
    },
    { auth: "local" },
  );

  api.http.route(
    "GET",
    DOWNLOAD_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const attachmentId = context.req.query("id")?.trim() ?? "";

      if (!attachmentId) {
        return context.json({ error: "Missing attachment id" }, 400);
      }

      const row = db
        .prepare<[string], AttachmentRow>(
          `SELECT * FROM attachments WHERE id = ? LIMIT 1`,
        )
        .get(attachmentId);

      if (!row || row.status === "deleted" || row.status === "uploading") {
        return context.json({ error: "Attachment not found" }, 404);
      }

      if (row.status === "staged") {
        if (row.uploader_user_id !== caller.userId) {
          return context.json({ error: "Forbidden" }, 403);
        }
      } else if (!isChannelMember(db, row.channel_id, caller.userId)) {
        return context.json({ error: "Forbidden" }, 403);
      }

      const blobFullPath = pathInside(dataDir, row.blob_path);
      const fileStat = await stat(blobFullPath).catch(() => null);

      if (!fileStat) {
        return context.json({ error: "Attachment file missing" }, 404);
      }

      const inline = isInlineRasterMime(row.mime);
      const safeName = sanitizeFileName(row.file_name);
      const contentType = inline ? row.mime : safeDownloadMime(row.mime);

      const disposition = inline
        ? `inline; filename="${safeName}"`
        : `attachment; filename="${safeName}"`;

      const webStream = Readable.toWeb(
        createReadStream(blobFullPath),
      ) as ReadableStream<Uint8Array>;

      return new Response(webStream, {
        status: 200,
        headers: {
          "content-type": contentType,
          "content-length": String(fileStat.size),
          "content-disposition": disposition,
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
          "cache-control": "private, max-age=3600",
        },
      });
    },
    { auth: "local" },
  );

  return { dataDir };
}
