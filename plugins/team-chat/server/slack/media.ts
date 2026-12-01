import { lookup as dnsLookup } from "node:dns";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { dirname, extname, join } from "node:path";
import type Database from "better-sqlite3";
import {
  INLINE_RASTER_MIMES,
  MAX_IMPORT_ATTACHMENT_BYTES,
  MIN_IMPORT_DISK_RESERVE_BYTES,
} from "../../contract";
import {
  detectInlineRaster,
  pathInside,
  readHeadBytes,
  safeDownloadMime,
  sanitizeFileName,
} from "../attachments";
import { createPrefixedId } from "./helpers";
import type { SlackFileRecord } from "./zip-reader";

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export const MAX_MEDIA_REDIRECTS = 5;

export const MEDIA_TIMEOUT_MS = 20_000;

const deniedIpv4 = new BlockList();

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  deniedIpv4.addSubnet(network, prefix, "ipv4");
}

const deniedIpv6 = new BlockList();

for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:2::", 48],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  deniedIpv6.addSubnet(network, prefix, "ipv6");
}

export interface SlackDnsResolver {
  (
    hostname: string,
    callback: (
      error: NodeJS.ErrnoException | null,
      addresses: readonly { address: string; family: number }[],
    ) => void,
  ): void;
}

export type HttpsRequestImpl = (
  url: URL,
  options: RequestOptions,
  callback: (response: IncomingMessage) => void,
) => ClientRequest;

export interface MediaDownloadDeps {
  resolveDns?: SlackDnsResolver;
  requestImpl?: HttpsRequestImpl;
  timeoutMs?: number;
}

const defaultDnsResolver: SlackDnsResolver = (hostname, callback) =>
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addrs) =>
    callback(err, addrs),
  );

function normalizedHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/gu, "")
    .replace(/\.$/u, "")
    .toLowerCase();
}

export function assertPublicSlackAddress(address: string): void {
  const family = isIP(address);

  if (family === 0) {
    throw new Error(`Invalid resolved IP address: ${address}`);
  }

  const denied =
    family === 4
      ? deniedIpv4.check(address, "ipv4")
      : deniedIpv6.check(address, "ipv6");

  if (denied) {
    throw new Error(`Blocked non-public destination IP: ${address}`);
  }
}

export function isAllowedSlackMediaHost(rawHostname: string): boolean {
  const host = normalizedHostname(rawHostname);

  return (
    host === "files.slack.com" ||
    host === "slack.com" ||
    host.endsWith(".slack.com") ||
    host === "slack-edge.com" ||
    host.endsWith(".slack-edge.com") ||
    host === "secure.gravatar.com"
  );
}

export function assertAllowedSlackMediaUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);

  if (url.protocol !== "https:") {
    throw new Error("Slack media downloads require https URLs");
  }

  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("Slack media URLs cannot embed credentials");
  }

  if (url.port !== "" && url.port !== "443") {
    throw new Error("Slack media downloads require standard HTTPS port 443");
  }

  const host = normalizedHostname(url.hostname);

  if (isIP(host) !== 0) {
    assertPublicSlackAddress(host);
  }

  if (!isAllowedSlackMediaHost(host)) {
    throw new Error(`Disallowed Slack media host: ${host}`);
  }

  return url;
}

export function createSlackMediaLookup(
  resolveDns: SlackDnsResolver = defaultDnsResolver,
): LookupFunction {
  return (hostname, options, callback) => {
    resolveDns(hostname, (error, addresses) => {
      if (error !== null) {
        callback(error, "", 0);

        return;
      }

      try {
        if (addresses.length === 0) {
          throw new Error(`Host ${hostname} resolved to zero addresses`);
        }

        for (const addr of addresses) {
          assertPublicSlackAddress(addr.address);
        }

        if (options.all) {
          callback(null, [...addresses]);

          return;
        }

        const first = addresses[0]!;
        callback(null, first.address, first.family);
      } catch (lookupError) {
        callback(
          lookupError instanceof Error
            ? lookupError
            : new Error(String(lookupError)),
          "",
          0,
        );
      }
    });
  };
}

export function scrubUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;

  try {
    const parsed = new URL(rawUrl);
    parsed.search = "";
    parsed.hash = "";
    parsed.username = "";
    parsed.password = "";

    return parsed.toString();
  } catch {
    return rawUrl.split(/[?#]/u, 1)[0] ?? null;
  }
}

export async function downloadAllowedSlackMedia(args: {
  url: string;
  destPath?: string;
  maxBytes: number;
  signal?: AbortSignal;
  deps?: MediaDownloadDeps;
}): Promise<{
  bytes: number;
  contentType: string | undefined;
  buffer?: Buffer;
}> {
  const sendRequest = args.deps?.requestImpl ?? request;
  const lookup = createSlackMediaLookup(args.deps?.resolveDns);
  const timeoutMs = args.deps?.timeoutMs ?? MEDIA_TIMEOUT_MS;

  let currentUrl = assertAllowedSlackMediaUrl(args.url);

  for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop++) {
    const hopResult = await new Promise<
      | { kind: "redirect"; location: string }
      | {
          kind: "ok";
          bytes: number;
          contentType: string | undefined;
          buffer?: Buffer;
        }
    >((resolvePromise, rejectPromise) => {
      const timeoutController = new AbortController();

      const timer = setTimeout(() => {
        timeoutController.abort(new Error("Slack media request timed out"));
      }, timeoutMs);

      const combinedSignal = args.signal
        ? AbortSignal.any([args.signal, timeoutController.signal])
        : timeoutController.signal;

      let settled = false;

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      };

      const finishResolve = (
        val:
          | { kind: "redirect"; location: string }
          | {
              kind: "ok";
              bytes: number;
              contentType: string | undefined;
              buffer?: Buffer;
            },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise(val);
      };

      let outgoing: ClientRequest;

      try {
        outgoing = sendRequest(
          currentUrl,
          {
            method: "GET",
            headers: {
              accept: "*/*",
            },
            lookup,
            signal: combinedSignal,
          },
          (incoming) => {
            const status = incoming.statusCode ?? 0;

            if (status >= 300 && status < 400 && incoming.headers.location) {
              incoming.resume();

              const nextUrl = new URL(
                incoming.headers.location,
                currentUrl,
              ).toString();

              finishResolve({ kind: "redirect", location: nextUrl });

              return;
            }

            if (status < 200 || status >= 300) {
              incoming.resume();
              finishReject(
                new Error(`Download failed with HTTP status ${status}`),
              );

              return;
            }

            const declaredLength = Number.parseInt(
              String(incoming.headers["content-length"] ?? ""),
              10,
            );

            if (
              Number.isFinite(declaredLength) &&
              declaredLength > args.maxBytes
            ) {
              incoming.destroy();
              finishReject(
                new Error(
                  `File size ${declaredLength} exceeds cap ${args.maxBytes}`,
                ),
              );

              return;
            }

            const contentType =
              typeof incoming.headers["content-type"] === "string"
                ? incoming.headers["content-type"]
                : undefined;

            let received = 0;

            if (args.destPath) {
              const writer = createWriteStream(args.destPath, { flags: "w" });

              writer.on("error", (err) => {
                incoming.destroy();
                finishReject(err);
              });

              writer.on("finish", () => {
                finishResolve({ kind: "ok", bytes: received, contentType });
              });

              incoming.on("data", (chunk: Buffer) => {
                received += chunk.length;

                if (received > args.maxBytes) {
                  const err = new Error(
                    `Downloaded file exceeds cap ${args.maxBytes}`,
                  );

                  incoming.destroy(err);
                  writer.destroy(err);
                  finishReject(err);

                  return;
                }

                if (!writer.write(chunk)) {
                  incoming.pause();
                  writer.once("drain", () => incoming.resume());
                }
              });

              incoming.on("end", () => {
                writer.end();
              });

              incoming.on("error", (err) => {
                writer.destroy();
                finishReject(err);
              });
            } else {
              const chunks: Buffer[] = [];

              incoming.on("data", (chunk: Buffer) => {
                received += chunk.length;

                if (received > args.maxBytes) {
                  const err = new Error(
                    `Downloaded file exceeds cap ${args.maxBytes}`,
                  );

                  incoming.destroy(err);
                  finishReject(err);

                  return;
                }

                chunks.push(chunk);
              });

              incoming.on("end", () => {
                finishResolve({
                  kind: "ok",
                  bytes: received,
                  contentType,
                  buffer: Buffer.concat(chunks),
                });
              });

              incoming.on("error", finishReject);
            }
          },
        );
      } catch (err) {
        finishReject(err);

        return;
      }

      outgoing.on("error", finishReject);
      outgoing.end();
    });

    if (hopResult.kind === "ok") {
      return {
        bytes: hopResult.bytes,
        contentType: hopResult.contentType,
        buffer: hopResult.buffer,
      };
    }

    currentUrl = assertAllowedSlackMediaUrl(hopResult.location);
  }

  throw new Error("Exceeded maximum redirect hops downloading Slack media");
}

export interface StagedSlackFileResult {
  kind: "staged";
  attachmentId: string;
  channelId: string;
  uploaderUserId: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  blobPath: string;
}

export interface SkippedSlackFileResult {
  kind: "skipped";
  slackFileId: string | null;
  fileName: string;
  sizeBytes: number | null;
  reason: string;
  scrubbedPermalink: string | null;
}

export type ProcessedSlackFileResult =
  | StagedSlackFileResult
  | SkippedSlackFileResult;

interface StageRow {
  att_id: string;
  job_id: string;
  channel_id: string;
  uploader_user_id: string;
  file_name: string;
  mime: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  temp_rel_path: string;
  blob_rel_path: string;
  status: "downloading" | "staged" | "committed";
}

export async function reconcileInterruptedFileStage(args: {
  db: Database.Database;
  dataDir: string;
  jobId: string;
}): Promise<void> {
  const downloadingRows = args.db
    .prepare<[string], StageRow>(
      `SELECT * FROM slack_import_file_stage WHERE job_id = ? AND status = 'downloading'`,
    )
    .all(args.jobId);

  for (const row of downloadingRows) {
    try {
      const tempFull = pathInside(args.dataDir, row.temp_rel_path);
      await rm(tempFull, { force: true }).catch(() => undefined);
    } catch {}

    args.db
      .prepare(`DELETE FROM slack_import_file_stage WHERE att_id = ?`)
      .run(row.att_id);
  }

  const stagedRows = args.db
    .prepare<[string], StageRow>(
      `SELECT * FROM slack_import_file_stage WHERE job_id = ? AND status = 'staged'`,
    )
    .all(args.jobId);

  for (const row of stagedRows) {
    const committed = args.db
      .prepare<[string], { ok: number }>(
        `SELECT 1 AS ok FROM attachments WHERE id = ? AND status = 'attached' LIMIT 1`,
      )
      .get(row.att_id);

    if (committed) {
      args.db
        .prepare(
          `UPDATE slack_import_file_stage SET status = 'committed' WHERE att_id = ?`,
        )
        .run(row.att_id);

      continue;
    }

    try {
      const blobFull = pathInside(args.dataDir, row.blob_rel_path);
      const info = await stat(blobFull).catch(() => null);

      if (!info || !info.isFile()) {
        args.db
          .prepare(`DELETE FROM slack_import_file_stage WHERE att_id = ?`)
          .run(row.att_id);
      }
    } catch {
      args.db
        .prepare(`DELETE FROM slack_import_file_stage WHERE att_id = ?`)
        .run(row.att_id);
    }
  }
}

export async function stageSlackAttachment(args: {
  db: Database.Database;
  dataDir: string;
  jobId: string;
  channelId: string;
  uploaderUserId: string;
  file: SlackFileRecord;
  perFileCapBytes: number;
  remainingBudgetBytes: number;
  reusedAttIds?: Set<string>;
  signal?: AbortSignal;
  deps?: MediaDownloadDeps;
}): Promise<ProcessedSlackFileResult> {
  const fileName = sanitizeFileName(
    args.file.name ?? args.file.title ?? args.file.id ?? "attachment",
  );

  const sizeBytes =
    typeof args.file.size === "number" && Number.isFinite(args.file.size)
      ? args.file.size
      : null;

  const scrubbedPermalink = scrubUrl(
    args.file.permalink ??
      args.file.url_private_download ??
      args.file.url_private,
  );

  const slackFileId = args.file.id ?? null;

  if (args.file.is_external === true || args.file.mode === "external") {
    return {
      kind: "skipped",
      slackFileId,
      fileName,
      sizeBytes,
      reason: "external_link",
      scrubbedPermalink,
    };
  }

  const downloadUrl = args.file.url_private_download ?? args.file.url_private;

  if (!downloadUrl) {
    return {
      kind: "skipped",
      slackFileId,
      fileName,
      sizeBytes,
      reason: "missing_download_url",
      scrubbedPermalink,
    };
  }

  const effectiveCap = Math.min(
    args.perFileCapBytes,
    MAX_IMPORT_ATTACHMENT_BYTES,
  );

  if (sizeBytes !== null && sizeBytes > effectiveCap) {
    return {
      kind: "skipped",
      slackFileId,
      fileName,
      sizeBytes,
      reason: "exceeds_file_cap",
      scrubbedPermalink,
    };
  }

  if (sizeBytes !== null && sizeBytes > args.remainingBudgetBytes) {
    return {
      kind: "skipped",
      slackFileId,
      fileName,
      sizeBytes,
      reason: "exceeds_workspace_budget",
      scrubbedPermalink,
    };
  }

  if (sizeBytes !== null && sizeBytes > 0) {
    try {
      const { statfs } = await import("node:fs/promises");
      const stats = await statfs(args.dataDir);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);

      const reserve = Math.min(
        MIN_IMPORT_DISK_RESERVE_BYTES,
        Math.floor(totalBytes * 0.2),
      );

      if (freeBytes - sizeBytes < reserve) {
        return {
          kind: "skipped",
          slackFileId,
          fileName,
          sizeBytes,
          reason: "insufficient_disk_reserve",
          scrubbedPermalink,
        };
      }
    } catch {}
  }

  const existingStagedRows = args.db
    .prepare<[string, string, string, string], StageRow>(
      `SELECT * FROM slack_import_file_stage s
       WHERE s.job_id = ?
         AND s.channel_id = ?
         AND s.uploader_user_id = ?
         AND s.file_name = ?
         AND s.status = 'staged'
         AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id = s.att_id)
       ORDER BY s.created_at ASC`,
    )
    .all(args.jobId, args.channelId, args.uploaderUserId, fileName);

  const existingStaged = existingStagedRows.find(
    (row) => !args.reusedAttIds?.has(row.att_id),
  );

  if (existingStaged) {
    const blobFull = pathInside(args.dataDir, existingStaged.blob_rel_path);
    const info = await stat(blobFull).catch(() => null);

    if (info && info.isFile()) {
      args.reusedAttIds?.add(existingStaged.att_id);

      return {
        kind: "staged",
        attachmentId: existingStaged.att_id,
        channelId: existingStaged.channel_id,
        uploaderUserId: existingStaged.uploader_user_id,
        fileName: existingStaged.file_name,
        mime: existingStaged.mime,
        sizeBytes: existingStaged.size_bytes,
        width: existingStaged.width,
        height: existingStaged.height,
        blobPath: existingStaged.blob_rel_path,
      };
    }
  }

  const attId = createPrefixedId("att");

  const tempRelPath = join(
    "host-data",
    "slack-imports",
    "tmp",
    args.jobId,
    attId,
  );

  const blobRelPath = join("blobs", attId, fileName);
  const tempFullPath = pathInside(args.dataDir, tempRelPath);
  const blobFullPath = pathInside(args.dataDir, blobRelPath);

  await mkdir(dirname(tempFullPath), { recursive: true });
  await mkdir(dirname(blobFullPath), { recursive: true });

  const now = Date.now();
  args.db
    .prepare(
      `INSERT INTO slack_import_file_stage (
        att_id, job_id, channel_id, uploader_user_id, file_name, mime, size_bytes,
        width, height, temp_rel_path, blob_rel_path, status, created_at
      ) VALUES (?, ?, ?, ?, ?, 'application/octet-stream', 0, NULL, NULL, ?, ?, 'downloading', ?)`,
    )
    .run(
      attId,
      args.jobId,
      args.channelId,
      args.uploaderUserId,
      fileName,
      tempRelPath,
      blobRelPath,
      now,
    );

  const wireMax = Math.min(effectiveCap, args.remainingBudgetBytes);

  try {
    const downloaded = await downloadAllowedSlackMedia({
      url: downloadUrl,
      destPath: tempFullPath,
      maxBytes: wireMax,
      signal: args.signal,
      deps: args.deps,
    });

    const head = await readHeadBytes(tempFullPath);
    const raster = detectInlineRaster(head);

    const mime = raster
      ? raster.mime
      : safeDownloadMime(downloaded.contentType ?? args.file.mimetype);

    await rename(tempFullPath, blobFullPath);

    args.db
      .prepare(
        `UPDATE slack_import_file_stage
         SET mime = ?, size_bytes = ?, width = ?, height = ?, status = 'staged'
         WHERE att_id = ?`,
      )
      .run(
        mime,
        downloaded.bytes,
        raster?.width ?? null,
        raster?.height ?? null,
        attId,
      );

    return {
      kind: "staged",
      attachmentId: attId,
      channelId: args.channelId,
      uploaderUserId: args.uploaderUserId,
      fileName,
      mime,
      sizeBytes: downloaded.bytes,
      width: raster?.width ?? null,
      height: raster?.height ?? null,
      blobPath: blobRelPath,
    };
  } catch (error) {
    await rm(tempFullPath, { force: true }).catch(() => undefined);
    await rm(dirname(blobFullPath), { recursive: true, force: true }).catch(
      () => undefined,
    );
    args.db
      .prepare(`DELETE FROM slack_import_file_stage WHERE att_id = ?`)
      .run(attId);

    const msg = error instanceof Error ? error.message : String(error);

    const reason =
      msg.includes("Blocked non-public") || msg.includes("Disallowed")
        ? "blocked_ssrf"
        : msg.includes("exceeds cap")
          ? "exceeds_file_cap"
          : msg.includes("404") || msg.includes("410") || msg.includes("403")
            ? "expired_or_inaccessible_url"
            : "download_failed";

    return {
      kind: "skipped",
      slackFileId,
      fileName,
      sizeBytes,
      reason,
      scrubbedPermalink,
    };
  }
}

export async function cacheSlackAvatar(args: {
  dataDir: string;
  avatarId: string;
  sourceUrl: string;
  deps?: MediaDownloadDeps;
}): Promise<string | null> {
  try {
    const result = await downloadAllowedSlackMedia({
      url: args.sourceUrl,
      maxBytes: MAX_AVATAR_BYTES,
      deps: args.deps,
    });

    if (!result.buffer || result.buffer.length === 0) {
      return null;
    }

    const raster = detectInlineRaster(result.buffer);

    if (!raster) {
      return null;
    }

    let ext = "png";

    for (const [candidateExt, allowedMime] of INLINE_RASTER_MIMES.entries()) {
      if (allowedMime === raster.mime) {
        ext = candidateExt;
        break;
      }
    }

    const safeAvatarId = args.avatarId.replace(/[^a-zA-Z0-9_-]/gu, "_");
    const relPath = join("avatars", `${safeAvatarId}.${ext}`);
    const fullPath = pathInside(args.dataDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });

    const tempPath = pathInside(
      args.dataDir,
      join("host-data", "slack-imports", `av_${safeAvatarId}_${Date.now()}`),
    );

    await mkdir(dirname(tempPath), { recursive: true });
    await import("node:fs/promises").then((fs) =>
      fs.writeFile(tempPath, result.buffer!),
    );
    await rename(tempPath, fullPath);

    return `${safeAvatarId}.${ext}`;
  } catch {
    return null;
  }
}

export async function resolveCachedAvatarFile(
  dataDir: string,
  avatarIdParam: string,
): Promise<{ fullPath: string; mime: string } | null> {
  const safeId = avatarIdParam.replace(/[^a-zA-Z0-9_-]/gu, "_");

  if (!safeId || safeId !== avatarIdParam) {
    return null;
  }

  for (const [ext, mime] of INLINE_RASTER_MIMES.entries()) {
    const candidate = pathInside(dataDir, join("avatars", `${safeId}.${ext}`));
    const info = await stat(candidate).catch(() => null);

    if (info && info.isFile()) {
      return { fullPath: candidate, mime };
    }
  }

  const ext = extname(safeId).slice(1).toLowerCase();

  if (ext && INLINE_RASTER_MIMES.has(ext)) {
    const candidate = pathInside(dataDir, join("avatars", safeId));
    const info = await stat(candidate).catch(() => null);

    if (info && info.isFile()) {
      return { fullPath: candidate, mime: INLINE_RASTER_MIMES.get(ext)! };
    }
  }

  return null;
}

function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/u.test(raw) ? `'${raw}` : raw;

  if (/[",\n\r]/u.test(safe)) {
    return `"${safe.replace(/"/gu, '""')}"`;
  }

  return safe;
}

export function buildSkippedFilesCsv(
  db: Database.Database,
  jobId: string,
): { fileName: string; csv: string; count: number } {
  const rows = db
    .prepare<
      [string],
      {
        channel_name: string;
        file_name: string;
        size_bytes: number | null;
        reason: string;
        slack_permalink: string | null;
        created_at: number;
      }
    >(
      `SELECT channel_name, file_name, size_bytes, reason, slack_permalink, created_at
       FROM slack_skipped_files
       WHERE job_id = ?
       ORDER BY created_at ASC`,
    )
    .all(jobId);

  const lines = ["channel,file_name,size_bytes,reason,slack_permalink"];

  for (const row of rows) {
    lines.push(
      [
        escapeCsvCell(row.channel_name),
        escapeCsvCell(row.file_name),
        row.size_bytes === null ? "" : String(row.size_bytes),
        escapeCsvCell(row.reason),
        escapeCsvCell(scrubUrl(row.slack_permalink) ?? ""),
      ].join(","),
    );
  }

  return {
    fileName: `slack-skipped-files-${jobId}.csv`,
    csv: `${lines.join("\n")}\n`,
    count: rows.length,
  };
}
