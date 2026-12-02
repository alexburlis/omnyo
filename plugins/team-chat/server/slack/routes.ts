import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  experimental_getHttpCallerUser,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  DEFAULT_IMPORT_ATTACHMENT_BYTES,
  DEFAULT_IMPORT_TOTAL_BYTES,
  MAX_IMPORT_ATTACHMENT_BYTES,
  MAX_IMPORT_ZIP_BYTES,
  MAX_UPLOAD_CHUNK_BYTES,
  type SlackImportJob,
  type SlackPrescanSummary,
} from "../../contract";
import { pathInside } from "../attachments";
import {
  claimIdentityVerified,
  listSlackIdentities,
  reconcileAcceptedSlackInvites,
  recordSlackInvites,
} from "./claims";
import { exportWorkspaceToSlackZip } from "./exporter";
import {
  buildSlackImportAvatarUrl,
  canViewerSeeProfile,
  computeShowSlackImportOffer,
  createPrefixedId,
  sanitizePathSegment,
} from "./helpers";
import { runSlackImportJob } from "./importer";
import {
  buildSkippedFilesCsv,
  resolveCachedAvatarFile,
  resolveCachedCustomEmojiFile,
  type MediaDownloadDeps,
} from "./media";
import {
  classifySlackUser,
  measureDiskBudget,
  prescanSlackExport,
  slackBestDisplayName,
  slackBestUsername,
} from "./zip-reader";

const UPLOAD_INIT_PATH = "/slack-import/upload-init";

const UPLOAD_CHUNK_PATH = "/slack-import/upload-chunk";

const UPLOAD_COMPLETE_PATH = "/slack-import/upload-complete";

const AVATAR_DOWNLOAD_PATH = "/slack-import/avatar";

const EXPORT_DOWNLOAD_PATH = "/slack-export/download";

const CUSTOM_EMOJI_PATH = "/custom-emoji";

const uploadInitSchema = z.object({
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive().max(MAX_IMPORT_ZIP_BYTES),
});

const uploadCompleteSchema = z.object({
  uploadId: z.string().min(1),
});

interface UploadSession {
  uploadId: string;
  filePath: string;
  expectedBytes: number;
  receivedBytes: number;
  createdAt: number;
  ownerUserId: string;
}

interface SlackJobRow {
  id: string;
  status:
    | "uploaded"
    | "scanned"
    | "running"
    | "completed"
    | "failed"
    | "cancelled";
  upload_id: string;
  zip_path: string;
  slack_team_id: string | null;
  slack_team_name: string | null;
  export_scope: "public_only" | "full_with_private_and_dms" | null;
  per_file_cap_bytes: number;
  total_budget_bytes: number;
  summary_json: string | null;
  progress_json: string | null;
  error_message: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

function formatJobRow(row: SlackJobRow): SlackImportJob {
  return {
    id: row.id,
    status: row.status,
    uploadId: row.upload_id,
    slackTeamId: row.slack_team_id,
    slackTeamName: row.slack_team_name,
    exportScope: row.export_scope,
    perFileCapBytes: row.per_file_cap_bytes,
    totalBudgetBytes: row.total_budget_bytes,
    summary: row.summary_json
      ? (JSON.parse(row.summary_json) as SlackPrescanSummary)
      : null,
    progress: row.progress_json ? JSON.parse(row.progress_json) : null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function getLatestJobRow(db: Database.Database): SlackJobRow | undefined {
  return db
    .prepare<[], SlackJobRow>(
      `SELECT * FROM slack_import_jobs ORDER BY created_at DESC LIMIT 1`,
    )
    .get();
}

export function createSlackImportModule(args: {
  api: PluginApi;
  db: Database.Database;
  dataDir: string;
  syncAuthoritativeProfiles: () => boolean;
  invalidateProfileCache: () => void;
  mediaDeps?: MediaDownloadDeps;
}) {
  const { api, db, dataDir } = args;
  const uploadSessions = new Map<string, UploadSession>();
  const activeRunControllers = new Map<string, AbortController>();
  const activeRunPromises = new Map<string, Promise<void>>();

  const requireOwnerCaller = (
    caller: { userId: string; role: "owner" | "member" } | null | undefined,
  ) => {
    if (!caller || !caller.userId) {
      throw new Error("Authentication required");
    }

    if (caller.role !== "owner") {
      throw new Error("Only the workspace owner can manage Slack imports");
    }

    return caller;
  };

  const persistPrescan = async (
    uploadId: string,
    ownerUserId: string,
    zipPathOverride?: string,
    includeArchived = true,
  ): Promise<{ jobId: string; summary: SlackPrescanSummary }> => {
    const safeUploadId = sanitizePathSegment(uploadId);

    const zipRelPath = join(
      "host-data",
      "slack-imports",
      `${safeUploadId}.zip`,
    );

    const zipPath = zipPathOverride ?? pathInside(dataDir, zipRelPath);

    const disk = await measureDiskBudget(dataDir);

    const { summary, metadata, userChannelStats } = await prescanSlackExport({
      zipPath,
      dataDir,
      perFileCapBytes: DEFAULT_IMPORT_ATTACHMENT_BYTES,
      includeArchived,
    });

    const jobId = createPrefixedId("imp");
    const now = Date.now();

    const totalBudget = Math.min(
      DEFAULT_IMPORT_TOTAL_BYTES,
      disk.maxAllowedBudgetBytes || DEFAULT_IMPORT_TOTAL_BYTES,
    );

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO slack_import_jobs (
          id, status, upload_id, zip_path, slack_team_id, slack_team_name,
          export_scope, per_file_cap_bytes, total_budget_bytes, summary_json,
          progress_json, error_message, created_by, created_at, updated_at, completed_at
        ) VALUES (?, 'scanned', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL)`,
      ).run(
        jobId,
        safeUploadId,
        zipPath,
        summary.slackTeamId,
        summary.slackTeamName,
        summary.exportScope,
        DEFAULT_IMPORT_ATTACHMENT_BYTES,
        totalBudget,
        JSON.stringify(summary),
        ownerUserId,
        now,
        now,
      );

      for (const user of metadata.users) {
        const cls = classifySlackUser(user, metadata.slackTeamId);
        const placeholderId = `slack:${metadata.slackTeamId.replace(/[^a-zA-Z0-9_-]/gu, "")}:${user.id.replace(/[^a-zA-Z0-9_-]/gu, "")}`;
        const stats = userChannelStats.get(user.id);
        const username = slackBestUsername(user);
        const displayName = slackBestDisplayName(user);

        db.prepare(
          `INSERT INTO slack_identity_map (
            slack_team_id, slack_user_id, team_chat_user_id, slack_username, display_name,
            email, avatar_url, is_bot, is_deleted, is_external, claim_state,
            channel_count, private_channel_count, dm_count, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'unclaimed', ?, ?, ?, ?)
          ON CONFLICT(slack_team_id, slack_user_id) DO UPDATE SET
            slack_username = excluded.slack_username,
            display_name = excluded.display_name,
            email = excluded.email,
            is_bot = excluded.is_bot,
            is_deleted = excluded.is_deleted,
            is_external = excluded.is_external,
            channel_count = excluded.channel_count,
            private_channel_count = excluded.private_channel_count,
            dm_count = excluded.dm_count,
            updated_at = excluded.updated_at`,
        ).run(
          metadata.slackTeamId,
          user.id,
          placeholderId,
          username,
          displayName,
          user.profile?.email ?? null,
          cls.isBot ? 1 : 0,
          cls.isDeleted ? 1 : 0,
          cls.isExternal ? 1 : 0,
          stats?.channelCount ?? 0,
          stats?.privateChannelCount ?? 0,
          stats?.dmCount ?? 0,
          now,
        );
      }
    });

    tx.immediate();

    return { jobId, summary };
  };

  api.http.route(
    "POST",
    UPLOAD_INIT_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      if (caller.role !== "owner") {
        return context.json(
          { error: "Only the owner can import Slack data" },
          403,
        );
      }

      const parsed = uploadInitSchema.safeParse(
        await context.req.json().catch(() => null),
      );

      if (!parsed.success) {
        return context.json({ error: "Invalid Slack export metadata" }, 400);
      }

      const uploadId = createPrefixedId("slk");
      const relPath = join("host-data", "slack-imports", `${uploadId}.zip`);
      const filePath = pathInside(dataDir, relPath);
      await mkdir(join(dataDir, "host-data", "slack-imports"), {
        recursive: true,
      });

      uploadSessions.set(uploadId, {
        uploadId,
        filePath,
        expectedBytes: parsed.data.sizeBytes,
        receivedBytes: 0,
        createdAt: Date.now(),
        ownerUserId: caller.userId,
      });

      return context.json(
        {
          uploadId,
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

      if (caller.role !== "owner") {
        return context.json(
          { error: "Only the owner can import Slack data" },
          403,
        );
      }

      const uploadId =
        context.req.query("uploadId")?.trim() ||
        context.req.header("x-slack-upload-id")?.trim();

      if (!uploadId) {
        return context.json({ error: "Missing uploadId" }, 400);
      }

      const session = uploadSessions.get(uploadId);

      if (!session || session.ownerUserId !== caller.userId) {
        return context.json({ error: "Upload session not found" }, 404);
      }

      const rawOffset = context.req.header("x-chunk-offset");

      if (rawOffset !== undefined) {
        const expectedOffset = Number.parseInt(rawOffset, 10);

        if (expectedOffset !== session.receivedBytes) {
          return context.json(
            { error: "Out-of-order upload chunk offset" },
            409,
          );
        }
      }

      const chunk = new Uint8Array(await context.req.arrayBuffer());

      if (chunk.byteLength === 0 || chunk.byteLength > MAX_UPLOAD_CHUNK_BYTES) {
        return context.json({ error: "Invalid chunk size" }, 400);
      }

      if (session.receivedBytes + chunk.byteLength > session.expectedBytes) {
        return context.json(
          { error: "Upload exceeds declared archive size" },
          413,
        );
      }

      await new Promise<void>((resolveWrite, rejectWrite) => {
        const ws = createWriteStream(session.filePath, {
          flags: session.receivedBytes === 0 ? "w" : "a",
        });

        ws.on("error", rejectWrite);
        ws.on("finish", () => resolveWrite());
        ws.end(chunk);
      });

      session.receivedBytes += chunk.byteLength;

      return context.json({
        ok: true,
        receivedBytes: session.receivedBytes,
      });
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

      if (caller.role !== "owner") {
        return context.json(
          { error: "Only the owner can import Slack data" },
          403,
        );
      }

      const parsed = uploadCompleteSchema.safeParse(
        await context.req.json().catch(() => null),
      );

      if (!parsed.success) {
        return context.json({ error: "Invalid uploadId" }, 400);
      }

      const session = uploadSessions.get(parsed.data.uploadId);

      if (!session || session.ownerUserId !== caller.userId) {
        return context.json({ error: "Upload session not found" }, 404);
      }

      if (session.receivedBytes !== session.expectedBytes) {
        return context.json(
          { error: "Uploaded size does not match expected archive size" },
          400,
        );
      }

      try {
        const result = await persistPrescan(
          session.uploadId,
          caller.userId,
          session.filePath,
        );

        uploadSessions.delete(session.uploadId);

        return context.json(result);
      } catch (error) {
        await rm(session.filePath, { force: true }).catch(() => undefined);
        uploadSessions.delete(session.uploadId);

        return context.json(
          {
            error:
              error instanceof Error
                ? error.message
                : "Failed to scan Slack export ZIP",
          },
          400,
        );
      }
    },
    { auth: "local" },
  );

  api.http.route(
    "GET",
    EXPORT_DOWNLOAD_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      if (caller.role !== "owner") {
        return context.json(
          { error: "Only the owner can download Slack exports" },
          403,
        );
      }

      const rawId = context.req.query("id")?.trim();

      if (!rawId) {
        return context.json({ error: "Missing export id" }, 400);
      }

      let safeId: string;

      try {
        safeId = sanitizePathSegment(rawId);
      } catch {
        return context.json({ error: "Invalid export id" }, 400);
      }

      const zipPath = pathInside(
        dataDir,
        join("host-data", "slack-exports", `${safeId}.zip`),
      );

      const fileStats = await stat(zipPath).catch(() => null);

      if (!fileStats || !fileStats.isFile()) {
        return context.json({ error: "Export not found" }, 404);
      }

      const data = await readFile(zipPath);

      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-length": String(fileStats.size),
          "content-disposition": `attachment; filename="omnyo-slack-export-${safeId}.zip"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    },
    { auth: "local" },
  );

  api.http.route(
    "GET",
    CUSTOM_EMOJI_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const name = context.req.query("name")?.trim();

      if (!name) {
        return context.json({ error: "Missing emoji name" }, 400);
      }

      const resolved = await resolveCachedCustomEmojiFile(dataDir, name);

      if (!resolved) {
        return context.json({ error: "Custom emoji not found" }, 404);
      }

      const fileStats = await stat(resolved.fullPath);
      const data = await readFile(resolved.fullPath);

      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "content-type": resolved.mime,
          "content-length": String(fileStats.size),
          "cache-control": "private, max-age=86400",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
        },
      });
    },
    { auth: "local" },
  );

  api.http.route(
    "GET",
    AVATAR_DOWNLOAD_PATH,
    async (context) => {
      const caller = experimental_getHttpCallerUser(context);

      if (!caller) {
        return context.json({ error: "Authentication required" }, 401);
      }

      const id = context.req.query("id")?.trim();

      if (!id) {
        return context.json({ error: "Missing avatar id" }, 400);
      }

      const resolved = await resolveCachedAvatarFile(dataDir, id);

      if (!resolved) {
        return context.json({ error: "Avatar not found" }, 404);
      }

      const expectedAvatarUrl = buildSlackImportAvatarUrl(id);

      const profileRow = db
        .prepare<[string], { user_id: string }>(
          `SELECT user_id FROM team_profiles WHERE avatar_url = ? LIMIT 1`,
        )
        .get(expectedAvatarUrl);

      if (!profileRow) {
        return context.json({ error: "Avatar not found" }, 404);
      }

      if (
        !canViewerSeeProfile(db, caller.userId, caller.role, profileRow.user_id)
      ) {
        return context.json({ error: "Forbidden" }, 403);
      }

      const fileStats = await stat(resolved.fullPath);
      const data = await readFile(resolved.fullPath);

      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "content-type": resolved.mime,
          "content-length": String(fileStats.size),
          "cache-control": "private, max-age=86400",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
        },
      });
    },
    { auth: "local" },
  );

  const waitForJob = async (jobId: string): Promise<void> => {
    const p = activeRunPromises.get(jobId);

    if (p) {
      await p;
    }
  };

  return {
    waitForJob,
    rpcHandlers: {
      "slackImport.getState": async (
        _input: unknown,
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);
        const latestRow = getLatestJobRow(db);

        const identities = listSlackIdentities(
          db,
          latestRow?.slack_team_id ?? null,
        );

        const skippedCountRow = latestRow
          ? db
              .prepare<[string], { cnt: number }>(
                `SELECT COUNT(*) AS cnt FROM slack_skipped_files WHERE job_id = ?`,
              )
              .get(latestRow.id)
          : undefined;

        const disk = await measureDiskBudget(dataDir);

        return {
          job: latestRow ? formatJobRow(latestRow) : null,
          identities,
          skippedFilesCount: skippedCountRow?.cnt ?? 0,
          showFirstRunOffer: computeShowSlackImportOffer(db, "owner"),
          freeDiskBytes: disk.freeDiskBytes,
          maxAllowedBudgetBytes: disk.maxAllowedBudgetBytes,
        };
      },

      "slackImport.prescan": async (
        input: { uploadId: string; includeArchived?: boolean },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        const caller = requireOwnerCaller(context.experimental_callerUser);

        return persistPrescan(
          input.uploadId,
          caller.userId,
          undefined,
          input.includeArchived ?? true,
        );
      },

      "slackImport.start": async (
        input: {
          jobId: string;
          perFileCapBytes?: number;
          totalBudgetBytes?: number;
          selectedChannelIds?: string[];
          includeArchived?: boolean;
        },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        const caller = requireOwnerCaller(context.experimental_callerUser);
        args.syncAuthoritativeProfiles();

        const row = db
          .prepare<[string], SlackJobRow>(
            `SELECT * FROM slack_import_jobs WHERE id = ? LIMIT 1`,
          )
          .get(input.jobId);

        if (!row) {
          throw new Error(`Import job "${input.jobId}" not found`);
        }

        if (activeRunPromises.has(row.id) || row.status === "running") {
          return { job: formatJobRow(row) };
        }

        const disk = await measureDiskBudget(dataDir);

        const perFileCapBytes = Math.min(
          input.perFileCapBytes ?? row.per_file_cap_bytes,
          MAX_IMPORT_ATTACHMENT_BYTES,
        );

        const requestedBudget =
          input.totalBudgetBytes ?? row.total_budget_bytes;

        const totalBudgetBytes = Math.min(
          requestedBudget,
          disk.maxAllowedBudgetBytes || requestedBudget,
        );

        const now = Date.now();
        db.prepare(
          `UPDATE slack_import_jobs
           SET status = 'running', per_file_cap_bytes = ?, total_budget_bytes = ?,
               error_message = NULL, updated_at = ?
           WHERE id = ?`,
        ).run(perFileCapBytes, totalBudgetBytes, now, row.id);

        const controller = new AbortController();
        activeRunControllers.set(row.id, controller);

        const runPromise = runSlackImportJob({
          api,
          db,
          dataDir,
          jobId: row.id,
          ownerUserId: caller.userId,
          selectedChannelIds: input.selectedChannelIds,
          includeArchived: input.includeArchived ?? true,
          signal: controller.signal,
          mediaDeps: args.mediaDeps,
        })
          .catch(() => undefined)
          .finally(() => {
            activeRunControllers.delete(row.id);
            activeRunPromises.delete(row.id);
          });

        activeRunPromises.set(row.id, runPromise);

        const refreshed = db
          .prepare<[string], SlackJobRow>(
            `SELECT * FROM slack_import_jobs WHERE id = ? LIMIT 1`,
          )
          .get(row.id)!;

        return { job: formatJobRow(refreshed) };
      },

      "slackImport.cancel": async (
        input: { jobId: string },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);
        const controller = activeRunControllers.get(input.jobId);

        if (controller) {
          controller.abort();
        }

        const row = db
          .prepare<[string], SlackJobRow>(
            `SELECT * FROM slack_import_jobs WHERE id = ? LIMIT 1`,
          )
          .get(input.jobId);

        if (
          row &&
          (row.status === "scanned" ||
            row.status === "uploaded" ||
            row.status === "running")
        ) {
          const now = Date.now();
          db.prepare(
            `UPDATE slack_import_jobs SET status = 'cancelled', updated_at = ?, completed_at = ? WHERE id = ?`,
          ).run(now, now, row.id);
          await rm(row.zip_path, { force: true }).catch(() => undefined);
        }

        return { ok: true as const };
      },

      "slackImport.dismiss": async (
        input: { jobId?: string } | null | undefined,
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);
        const now = Date.now();
        db.prepare(
          `INSERT INTO slack_import_prefs (key, value, updated_at)
           VALUES ('first_run_dismissed', '1', ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
        ).run(now);

        if (input?.jobId) {
          const row = db
            .prepare<[string], SlackJobRow>(
              `SELECT * FROM slack_import_jobs WHERE id = ? LIMIT 1`,
            )
            .get(input.jobId);

          if (row && row.status !== "running") {
            await rm(row.zip_path, { force: true }).catch(() => undefined);
          }
        }

        return { ok: true as const };
      },

      "slackImport.recordInvites": async (
        input: {
          invites: Array<{
            slackTeamId: string;
            slackUserId: string;
            inviteId: string;
            expectedGithubLogin?: string | null;
          }>;
        },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);
        recordSlackInvites(db, input.invites);

        return { ok: true as const };
      },

      "slackImport.claimIdentity": async (
        input: {
          slackTeamId: string;
          slackUserId: string;
          targetUserId: string;
        },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);
        args.syncAuthoritativeProfiles();
        const identity = claimIdentityVerified(db, input);
        args.invalidateProfileCache();

        const activeUsers = db
          .prepare<[], { user_id: string }>(
            `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
          )
          .all()
          .map((r) => r.user_id);

        api.realtime.publish(
          "chat",
          { type: "channel.updated" },
          { userIds: activeUsers },
        );

        return { identity };
      },

      "slackImport.reconcileAcceptedInvites": async (
        input: {
          acceptances: Array<{
            inviteId: string;
            expectedGithubLogin: string | null;
            acceptedByUserId: string;
            acceptedByGithubLogin: string | null;
            revokedAt: number | null;
          }>;
        },
        context: {
          experimental_caller: { kind: string; pluginId?: string };
        },
      ) => {
        if (
          context.experimental_caller.kind !== "plugin" ||
          context.experimental_caller.pluginId !== "__omnyo_core_team__"
        ) {
          throw new Error("Forbidden");
        }

        args.invalidateProfileCache();
        args.syncAuthoritativeProfiles();

        const reconciledCount = reconcileAcceptedSlackInvites(
          db,
          input.acceptances,
        );

        if (reconciledCount > 0) {
          const activeUsers = db
            .prepare<[], { user_id: string }>(
              `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
            )
            .all()
            .map((r) => r.user_id);

          api.realtime.publish(
            "chat",
            { type: "channel.updated" },
            { userIds: activeUsers },
          );
        }

        return { reconciledCount };
      },

      "slackImport.exportSkippedCsv": async (
        input: { jobId: string },
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        requireOwnerCaller(context.experimental_callerUser);

        return buildSkippedFilesCsv(db, input.jobId);
      },

      "slackExport.create": async (
        input:
          | {
              includeArchived?: boolean;
              includePrivateAndDms?: boolean;
              includeFiles?: boolean;
            }
          | null
          | undefined,
        context: {
          experimental_callerUser?: {
            userId: string;
            role: "owner" | "member";
          } | null;
        },
      ) => {
        const caller = requireOwnerCaller(context.experimental_callerUser);
        args.syncAuthoritativeProfiles();

        return exportWorkspaceToSlackZip({
          db,
          dataDir,
          ownerUserId: caller.userId,
          includeArchived: input?.includeArchived ?? true,
          includePrivateAndDms: input?.includePrivateAndDms ?? true,
          includeFiles: input?.includeFiles ?? true,
        });
      },
    },
  };
}
