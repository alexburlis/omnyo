import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import {
  GENERAL_CHANNEL_ID,
  type SlackImportProgress,
  type SlackPrescanSummary,
} from "../../contract";
import { createPrefixedId } from "./helpers";
import {
  cacheSlackAvatar,
  reconcileInterruptedFileStage,
  scrubUrl,
  stageSlackAttachment,
  type MediaDownloadDeps,
  type ProcessedSlackFileResult,
  type StagedSlackFileResult,
} from "./media";
import {
  convertSlackMessageContent,
  normalizeSlackEmoji,
  type SlackMrkdwnUserTarget,
} from "./mrkdwn";
import {
  classifySlackUser,
  compareSlackTs,
  isChurnSlackMessage,
  listChannelDayEntries,
  loadSlackExportMetadata,
  parseSlackTsMs,
  prescanSlackExport,
  slackBestDisplayName,
  slackBestUsername,
  type SlackChannelRecord,
  type SlackMessageRecord,
} from "./zip-reader";

const IMPORT_BATCH_SIZE = 250;

const FORMAT_BYTE_MB = 1024 * 1024;

interface PreparedSlackMessage {
  slackTs: string;
  threadTs: string | null;
  isReply: boolean;
  isSyntheticTombstone: boolean;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  authorUserId: string;
  body: string;
  mentionUserIds: string[];
  mentionsChannel: boolean;
  broadcastToChannel: boolean;
  reactions: Array<{ emoji: string; userId: string }>;
  files: NonNullable<SlackMessageRecord["files"]>;
}

function slugifyChannel(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);

  return slug.length > 0 ? slug : "channel";
}

function formatSkippedSize(sizeBytes: number | null): string {
  if (sizeBytes === null) return "unknown size";

  if (sizeBytes >= FORMAT_BYTE_MB) {
    return `${(sizeBytes / FORMAT_BYTE_MB).toFixed(1)} MB`;
  }

  return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
}

function makePlaceholderUserId(
  slackTeamId: string,
  slackUserId: string,
): string {
  const safeTeam = slackTeamId.replace(/[^a-zA-Z0-9_-]/gu, "");
  const safeUser = slackUserId.replace(/[^a-zA-Z0-9_-]/gu, "");

  return `slack:${safeTeam}:${safeUser}`;
}

function makeBotAuthorUserId(
  slackTeamId: string,
  msg: SlackMessageRecord,
): string {
  const botKey = msg.bot_id ?? msg.username ?? "bot";

  return makePlaceholderUserId(slackTeamId, `BOT_${botKey}`);
}

export async function runSlackImportJob(args: {
  api: PluginApi;
  db: Database.Database;
  dataDir: string;
  jobId: string;
  ownerUserId: string;
  selectedChannelIds?: string[];
  signal: AbortSignal;
  mediaDeps?: MediaDownloadDeps;
  onBeforeBatchCommit?: (info: {
    channelId: string;
    batchIndex: number;
  }) => Promise<void> | void;
}): Promise<void> {
  const { api, db, dataDir, jobId, ownerUserId, signal, mediaDeps } = args;

  const jobRow = db
    .prepare<
      [string],
      {
        id: string;
        zip_path: string;
        upload_id: string;
        per_file_cap_bytes: number;
        total_budget_bytes: number;
        summary_json: string | null;
      }
    >(
      `SELECT id, zip_path, upload_id, per_file_cap_bytes, total_budget_bytes, summary_json
       FROM slack_import_jobs WHERE id = ? LIMIT 1`,
    )
    .get(jobId);

  if (!jobRow) {
    throw new Error(`Slack import job "${jobId}" not found`);
  }

  const updateJobProgress = (
    progress: SlackImportProgress,
    status: "running" | "completed" | "failed" | "cancelled" = "running",
    errorMessage: string | null = null,
  ) => {
    const now = Date.now();
    db.prepare(
      `UPDATE slack_import_jobs
       SET status = ?, progress_json = ?, error_message = ?, updated_at = ?,
           completed_at = CASE WHEN ? IN ('completed', 'failed', 'cancelled') THEN ? ELSE completed_at END
       WHERE id = ?`,
    ).run(
      status,
      JSON.stringify(progress),
      errorMessage,
      now,
      status,
      now,
      jobId,
    );

    api.realtime.publish(
      "chat",
      {
        type: "import.progress",
        jobId,
        status,
        ...progress,
      },
      { userIds: [ownerUserId] },
    );
  };

  let downloadedBytes = 0;
  let downloadedFiles = 0;
  let skippedFiles = 0;
  let processedChannels = 0;
  let processedMessages = 0;
  let totalChannels = 0;
  let totalMessages = 0;
  let currentChannelName: string | null = null;

  const emitProgress = (
    phase: string,
    status: "running" | "completed" | "failed" | "cancelled" = "running",
    errorMessage: string | null = null,
  ) => {
    updateJobProgress(
      {
        phase,
        processedChannels,
        totalChannels,
        processedMessages,
        totalMessages,
        downloadedFiles,
        downloadedBytes,
        skippedFiles,
        currentChannelName,
      },
      status,
      errorMessage,
    );
  };

  try {
    await reconcileInterruptedFileStage({ db, dataDir, jobId });

    const prescanSummary: SlackPrescanSummary | null = jobRow.summary_json
      ? (JSON.parse(jobRow.summary_json) as SlackPrescanSummary)
      : (
          await prescanSlackExport({
            zipPath: jobRow.zip_path,
            dataDir,
            perFileCapBytes: jobRow.per_file_cap_bytes,
          })
        ).summary;

    const metadata = await loadSlackExportMetadata(jobRow.zip_path);
    const { archive, budget, rootPrefix, slackTeamId } = metadata;

    const selectedSet = args.selectedChannelIds
      ? new Set(args.selectedChannelIds)
      : null;

    const candidateChannels: Array<{
      record: SlackChannelRecord;
      slackKind: "public" | "private" | "dm" | "mpim";
    }> = [];

    for (const ch of metadata.publicChannels) {
      if (ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "public" });
    }

    for (const ch of metadata.privateChannels) {
      if (ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "private" });
    }

    for (const ch of metadata.mpimChannels) {
      if (ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "mpim" });
    }

    const activeDmIds = new Set(
      prescanSummary.channels
        .filter((c) => c.slackKind === "dm")
        .map((c) => c.slackChannelId),
    );

    for (const ch of metadata.dmChannels) {
      if (ch.is_archived === true) continue;

      if (!activeDmIds.has(ch.id)) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "dm" });
    }

    totalChannels = candidateChannels.length;
    totalMessages = prescanSummary.channels
      .filter((c) => !selectedSet || selectedSet.has(c.slackChannelId))
      .reduce((acc, c) => acc + c.messageCount, 0);

    emitProgress("Preparing profiles and channels");

    const usedHandles = new Set<string>(
      db
        .prepare<[], { handle: string }>(
          `SELECT LOWER(handle) AS handle FROM team_profiles`,
        )
        .all()
        .map((r) => r.handle),
    );

    const userLookup = new Map<string, SlackMrkdwnUserTarget>();
    const avatarSourceByPlaceholder = new Map<string, string>();
    const nowStart = Date.now();

    const ensureUserIdentity = (slackUserId: string): SlackMrkdwnUserTarget => {
      const existingCached = userLookup.get(slackUserId);

      if (existingCached) {
        return existingCached;
      }

      const existingMap = db
        .prepare<
          [string, string],
          {
            team_chat_user_id: string;
            claim_state: string;
            claimed_user_id: string | null;
          }
        >(
          `SELECT team_chat_user_id, claim_state, claimed_user_id
           FROM slack_identity_map
           WHERE slack_team_id = ? AND slack_user_id = ?
           LIMIT 1`,
        )
        .get(slackTeamId, slackUserId);

      if (existingMap) {
        const effectiveUserId =
          existingMap.claim_state === "verified" && existingMap.claimed_user_id
            ? existingMap.claimed_user_id
            : existingMap.team_chat_user_id;

        const prof = db
          .prepare<
            [string],
            { handle: string; source: SlackMrkdwnUserTarget["source"] }
          >(
            `SELECT handle, source FROM team_profiles WHERE user_id = ? LIMIT 1`,
          )
          .get(effectiveUserId);

        if (prof) {
          const target: SlackMrkdwnUserTarget = {
            teamChatUserId: effectiveUserId,
            handle: prof.handle,
            source: prof.source,
          };

          userLookup.set(slackUserId, target);

          return target;
        }
      }

      const userRecord = metadata.users.find((u) => u.id === slackUserId) ?? {
        id: slackUserId,
        name: slackUserId,
      };

      const cls = classifySlackUser(userRecord, slackTeamId);

      const source: SlackMrkdwnUserTarget["source"] = cls.isBot
        ? "slack_bot"
        : cls.isExternal
          ? "slack_external"
          : "slack_import";

      const placeholderId =
        existingMap?.team_chat_user_id ??
        makePlaceholderUserId(slackTeamId, slackUserId);

      const baseHandle = slackBestUsername(userRecord);
      let handle = baseHandle;
      let suffix = 2;

      while (usedHandles.has(handle)) {
        handle = `${baseHandle}-${suffix}`;
        suffix += 1;
      }

      usedHandles.add(handle);

      const displayName = slackBestDisplayName(userRecord);

      const avatarUrl =
        userRecord.profile?.image_192 ??
        userRecord.profile?.image_72 ??
        userRecord.profile?.image_48 ??
        null;

      if (avatarUrl) {
        avatarSourceByPlaceholder.set(placeholderId, avatarUrl);
      }

      db.prepare(
        `INSERT OR IGNORE INTO team_profiles (
          user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source
        ) VALUES (?, ?, ?, NULL, 'member', ?, NULL, ?)`,
      ).run(placeholderId, handle, displayName, nowStart, source);

      const statsRow = db
        .prepare<
          [string, string],
          {
            channel_count: number;
            private_channel_count: number;
            dm_count: number;
          }
        >(
          `SELECT channel_count, private_channel_count, dm_count
           FROM slack_identity_map
           WHERE slack_team_id = ? AND slack_user_id = ? LIMIT 1`,
        )
        .get(slackTeamId, slackUserId);

      db.prepare(
        `INSERT INTO slack_identity_map (
          slack_team_id, slack_user_id, team_chat_user_id, slack_username, display_name,
          email, avatar_url, is_bot, is_deleted, is_external, claim_state,
          channel_count, private_channel_count, dm_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unclaimed', ?, ?, ?, ?)
        ON CONFLICT(slack_team_id, slack_user_id) DO UPDATE SET
          slack_username = excluded.slack_username,
          display_name = excluded.display_name,
          email = excluded.email,
          is_bot = excluded.is_bot,
          is_deleted = excluded.is_deleted,
          is_external = excluded.is_external,
          updated_at = excluded.updated_at`,
      ).run(
        slackTeamId,
        slackUserId,
        placeholderId,
        baseHandle,
        displayName,
        userRecord.profile?.email ?? null,
        scrubUrl(avatarUrl),
        cls.isBot ? 1 : 0,
        cls.isDeleted ? 1 : 0,
        cls.isExternal ? 1 : 0,
        statsRow?.channel_count ?? 0,
        statsRow?.private_channel_count ?? 0,
        statsRow?.dm_count ?? 0,
        nowStart,
      );

      const target: SlackMrkdwnUserTarget = {
        teamChatUserId: placeholderId,
        handle,
        source,
      };

      userLookup.set(slackUserId, target);

      return target;
    };

    for (const user of metadata.users) {
      ensureUserIdentity(user.id);
    }

    for (const [placeholderId, remoteUrl] of avatarSourceByPlaceholder) {
      if (signal.aborted) break;

      const existingProf = db
        .prepare<[string], { avatar_url: string | null }>(
          `SELECT avatar_url FROM team_profiles WHERE user_id = ? LIMIT 1`,
        )
        .get(placeholderId);

      if (existingProf?.avatar_url) continue;

      const avatarFileName = await cacheSlackAvatar({
        dataDir,
        avatarId: placeholderId.replace(/[^a-zA-Z0-9_-]/gu, "_"),
        sourceUrl: remoteUrl,
        deps: mediaDeps,
      });

      if (avatarFileName) {
        const avatarId = avatarFileName.replace(/\.[a-z0-9]+$/iu, "");
        const localAvatarUrl = `/api/v1/plugins/team-chat/http/slack-import/avatar?id=${encodeURIComponent(avatarId)}`;
        db.prepare(
          `UPDATE team_profiles SET avatar_url = ? WHERE user_id = ?`,
        ).run(localAvatarUrl, placeholderId);
        db.prepare(
          `UPDATE slack_identity_map SET avatar_url = ? WHERE team_chat_user_id = ?`,
        ).run(localAvatarUrl, placeholderId);
      }
    }

    const channelSlugsBySlackId = new Map<string, string>();
    const resolvedChannelIdBySlackId = new Map<string, string>();
    const preImportMaxSeqByChannelId = new Map<string, number>();

    const resolveChannelForConversation = (
      ch: SlackChannelRecord,
      slackKind: "public" | "private" | "dm" | "mpim",
    ): string => {
      const existingMap = db
        .prepare<[string, string], { channel_id: string }>(
          `SELECT channel_id FROM slack_channel_map
           WHERE slack_team_id = ? AND slack_channel_id = ? LIMIT 1`,
        )
        .get(slackTeamId, ch.id);

      const memberTargetIds: string[] = [];
      const memberSet = new Set<string>();

      for (const slackMemberId of ch.members ?? []) {
        const target = ensureUserIdentity(slackMemberId);

        if (!memberSet.has(target.teamChatUserId)) {
          memberSet.add(target.teamChatUserId);
          memberTargetIds.push(target.teamChatUserId);
        }
      }

      let channelId: string;

      if (existingMap) {
        channelId = existingMap.channel_id;
      } else {
        const rawSlug = slugifyChannel(ch.name ?? ch.id);

        const isGeneralCandidate =
          slackKind === "public" &&
          (ch.is_general === true || rawSlug === "general");

        if (isGeneralCandidate) {
          const generalMsgRow = db
            .prepare<[string], { cnt: number }>(
              `SELECT COUNT(*) AS cnt FROM messages WHERE channel_id = ?`,
            )
            .get(GENERAL_CHANNEL_ID);

          if ((generalMsgRow?.cnt ?? 0) === 0) {
            channelId = GENERAL_CHANNEL_ID;
            channelSlugsBySlackId.set(ch.id, "general");

            if (ch.topic?.value?.trim()) {
              db.prepare(
                `UPDATE channels SET topic = ? WHERE id = ? AND (topic IS NULL OR topic = 'Team-wide announcements and daily chat')`,
              ).run(ch.topic.value.trim().slice(0, 240), GENERAL_CHANNEL_ID);
            }
          } else {
            channelId = createPrefixedId("ch");

            const uniqueSlug = db
              .prepare<[string], { id: string }>(
                `SELECT id FROM channels WHERE kind != 'dm' AND archived_at IS NULL AND slug = ? LIMIT 1`,
              )
              .get("general-slack")
              ? `general-slack-${channelId.slice(3, 7)}`
              : "general-slack";

            channelSlugsBySlackId.set(ch.id, uniqueSlug);
            db.prepare(
              `INSERT INTO channels (
                id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
              ) VALUES (?, 'public', ?, ?, ?, NULL, ?, ?, ?, NULL)`,
            ).run(
              channelId,
              uniqueSlug,
              uniqueSlug,
              ch.topic?.value?.trim().slice(0, 240) ?? null,
              ownerUserId,
              nowStart,
              nowStart,
            );
          }
        } else if (slackKind === "dm") {
          const u1 = memberTargetIds[0] ?? ownerUserId;
          const u2 = memberTargetIds[1] ?? u1;
          const canonicalKey = [u1, u2].sort().join("::");

          const existingDm = db
            .prepare<[string], { id: string }>(
              `SELECT id FROM channels WHERE dm_key = ? LIMIT 1`,
            )
            .get(canonicalKey);

          let dmKeyToUse = canonicalKey;
          let reusedId: string | null = null;

          if (existingDm) {
            const msgCount = db
              .prepare<[string], { cnt: number }>(
                `SELECT COUNT(*) AS cnt FROM messages WHERE channel_id = ?`,
              )
              .get(existingDm.id);

            if ((msgCount?.cnt ?? 0) === 0) {
              reusedId = existingDm.id;
            } else {
              dmKeyToUse = `slack:${slackTeamId}:${ch.id}`;
            }
          }

          if (reusedId) {
            channelId = reusedId;
          } else {
            channelId = createPrefixedId("dm");
            db.prepare(
              `INSERT INTO channels (
                id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
              ) VALUES (?, 'dm', NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
            ).run(channelId, dmKeyToUse, u1, nowStart, nowStart);
          }
        } else if (slackKind === "mpim") {
          channelId = createPrefixedId("ch");

          const participantNames = memberTargetIds
            .map((uid) => {
              const row = db
                .prepare<[string], { display_name: string }>(
                  `SELECT display_name FROM team_profiles WHERE user_id = ? LIMIT 1`,
                )
                .get(uid);

              return row?.display_name ?? uid;
            })
            .sort((a, b) => a.localeCompare(b));

          const mpimName = (
            participantNames.join(", ") ||
            ch.name ||
            ch.id
          ).slice(0, 64);

          const slug = `mpim-${createHash("sha256")
            .update(`${slackTeamId}:${ch.id}`)
            .digest("hex")
            .slice(0, 10)}`;

          channelSlugsBySlackId.set(ch.id, slug);
          db.prepare(
            `INSERT INTO channels (
              id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
            ) VALUES (?, 'private', ?, ?, ?, NULL, ?, ?, ?, NULL)`,
          ).run(
            channelId,
            slug,
            mpimName,
            "Imported Slack group DM",
            memberTargetIds[0] ?? ownerUserId,
            nowStart,
            nowStart,
          );
        } else {
          channelId = createPrefixedId("ch");
          const kind = slackKind === "private" ? "private" : "public";

          const conflict = db
            .prepare<[string], { id: string }>(
              `SELECT id FROM channels WHERE kind != 'dm' AND archived_at IS NULL AND slug = ? LIMIT 1`,
            )
            .get(rawSlug);

          const slug = conflict
            ? `${rawSlug}-${channelId.slice(3, 7)}`
            : rawSlug;

          const displayName = (ch.name?.trim() || slug).slice(0, 64);

          channelSlugsBySlackId.set(ch.id, slug);
          db.prepare(
            `INSERT INTO channels (
              id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
            ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)`,
          ).run(
            channelId,
            kind,
            slug,
            displayName,
            ch.topic?.value?.trim().slice(0, 240) ??
              ch.purpose?.value?.trim().slice(0, 240) ??
              null,
            memberTargetIds[0] ?? ownerUserId,
            nowStart,
            nowStart,
          );
        }

        db.prepare(
          `INSERT INTO slack_channel_map (
            slack_team_id, slack_channel_id, channel_id, slack_kind, audience_locked, last_imported_ts, history_complete, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, 0, ?)`,
        ).run(
          slackTeamId,
          ch.id,
          channelId,
          slackKind,
          slackKind === "mpim" ? 1 : 0,
          nowStart,
        );
      }

      const preMax = db
        .prepare<[string], { max_seq: number }>(
          `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?`,
        )
        .get(channelId);

      preImportMaxSeqByChannelId.set(channelId, preMax?.max_seq ?? 0);

      const joinStmt = db.prepare(
        `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
         VALUES (?, ?, 0, 0, ?)`,
      );

      for (const uid of memberTargetIds) {
        joinStmt.run(channelId, uid, nowStart);
      }

      resolvedChannelIdBySlackId.set(ch.id, channelId);

      return channelId;
    };

    for (const item of candidateChannels) {
      resolveChannelForConversation(item.record, item.slackKind);
    }

    const reusedAttIds = new Set<string>();
    const touchedChannelIds = new Set<string>();

    for (const item of candidateChannels) {
      if (signal.aborted) {
        emitProgress("Cancelled", "cancelled");

        return;
      }

      const ch = item.record;
      const channelId = resolvedChannelIdBySlackId.get(ch.id)!;
      const channelName = ch.name?.trim() || channelId;
      currentChannelName = channelName;
      emitProgress(`Importing #${channelName}`);

      const dayFiles = listChannelDayEntries(archive, rootPrefix, ch);
      const dedupedByTs = new Map<string, SlackMessageRecord>();

      for (const dayFile of dayFiles) {
        if (signal.aborted) {
          emitProgress("Cancelled", "cancelled");

          return;
        }

        const records =
          (await archive.readEntryJson<SlackMessageRecord[]>(
            dayFile,
            budget,
          )) ?? [];

        for (const rec of records) {
          if (!rec.ts || isChurnSlackMessage(rec)) continue;

          const existing = dedupedByTs.get(rec.ts);

          if (!existing) {
            dedupedByTs.set(rec.ts, { ...rec });
          } else {
            const mergedSubtype =
              existing.subtype === "thread_broadcast" ||
              rec.subtype === "thread_broadcast"
                ? "thread_broadcast"
                : (existing.subtype ?? rec.subtype);

            dedupedByTs.set(rec.ts, {
              ...existing,
              ...rec,
              subtype: mergedSubtype,
              text:
                (rec.text?.length ?? 0) >= (existing.text?.length ?? 0)
                  ? rec.text
                  : existing.text,
              reactions:
                (rec.reactions?.length ?? 0) >=
                (existing.reactions?.length ?? 0)
                  ? rec.reactions
                  : existing.reactions,
              files:
                (rec.files?.length ?? 0) >= (existing.files?.length ?? 0)
                  ? rec.files
                  : existing.files,
            });
          }
        }
      }

      const existingMapRows = db
        .prepare<[string, string], { slack_ts: string; message_id: string }>(
          `SELECT slack_ts, message_id FROM slack_message_map
           WHERE slack_team_id = ? AND slack_channel_id = ?`,
        )
        .all(slackTeamId, ch.id);

      const dbMessageIdByTs = new Map<string, string>(
        existingMapRows.map((r) => [r.slack_ts, r.message_id]),
      );

      const preparedByTs = new Map<string, PreparedSlackMessage>();
      const earliestReplyAtByMissingRoot = new Map<string, number>();

      const allRawSorted = [...dedupedByTs.values()].sort((a, b) =>
        compareSlackTs(a.ts, b.ts),
      );

      for (const raw of allRawSorted) {
        const ts = raw.ts!;

        if (dbMessageIdByTs.has(ts)) continue;

        let authorUserId: string;

        if (raw.user) {
          authorUserId = ensureUserIdentity(raw.user).teamChatUserId;
        } else {
          const botId = makeBotAuthorUserId(slackTeamId, raw);

          const botHandle = `bot-${createHash("sha256")
            .update(botId)
            .digest("hex")
            .slice(0, 8)}`;

          db.prepare(
            `INSERT OR IGNORE INTO team_profiles (
              user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source
            ) VALUES (?, ?, ?, NULL, 'member', ?, NULL, 'slack_bot')`,
          ).run(
            botId,
            botHandle,
            raw.username?.trim() || "Slack App",
            nowStart,
          );
          authorUserId = botId;
        }

        const converted = convertSlackMessageContent(raw, {
          usersBySlackId: userLookup,
          channelSlugsBySlackId,
        });

        const isReply = Boolean(raw.thread_ts && raw.thread_ts !== ts);
        const createdAt = parseSlackTsMs(ts) || nowStart;
        const editedAt = raw.edited?.ts ? parseSlackTsMs(raw.edited.ts) : null;

        const reactions: Array<{ emoji: string; userId: string }> = [];

        for (const r of raw.reactions ?? []) {
          if (!r.name) continue;
          const emoji = normalizeSlackEmoji(r.name);

          for (const u of r.users ?? []) {
            const reactor = ensureUserIdentity(u).teamChatUserId;
            reactions.push({ emoji, userId: reactor });
          }
        }

        const files = raw.files ?? [];
        let body = converted.body;

        if (
          !converted.isDeleted &&
          body.trim().length === 0 &&
          files.length === 0
        ) {
          body = "_(Empty Slack message)_";
        }

        if (isReply && raw.thread_ts && !dbMessageIdByTs.has(raw.thread_ts)) {
          const prev = earliestReplyAtByMissingRoot.get(raw.thread_ts);

          if (prev === undefined || createdAt < prev) {
            earliestReplyAtByMissingRoot.set(raw.thread_ts, createdAt);
          }
        }

        preparedByTs.set(ts, {
          slackTs: ts,
          threadTs: raw.thread_ts ?? null,
          isReply,
          isSyntheticTombstone: false,
          createdAt,
          editedAt,
          deletedAt: converted.isDeleted ? createdAt : null,
          authorUserId,
          body,
          mentionUserIds: converted.mentionUserIds,
          mentionsChannel: converted.mentionsChannel,
          broadcastToChannel: isReply ? converted.broadcastToChannel : false,
          reactions,
          files,
        });
      }

      for (const [
        missingRootTs,
        earliestReplyAt,
      ] of earliestReplyAtByMissingRoot) {
        if (
          !preparedByTs.has(missingRootTs) &&
          !dbMessageIdByTs.has(missingRootTs)
        ) {
          preparedByTs.set(missingRootTs, {
            slackTs: missingRootTs,
            threadTs: null,
            isReply: false,
            isSyntheticTombstone: true,
            createdAt: parseSlackTsMs(missingRootTs) || earliestReplyAt,
            editedAt: null,
            deletedAt: earliestReplyAt,
            authorUserId: ownerUserId,
            body: "",
            mentionUserIds: [],
            mentionsChannel: false,
            broadcastToChannel: false,
            reactions: [],
            files: [],
          });
        }
      }

      const timelineItems = [...preparedByTs.values()].sort((a, b) => {
        const cmp = compareSlackTs(a.slackTs, b.slackTs);

        if (cmp !== 0) return cmp;

        return Number(a.isReply) - Number(b.isReply);
      });

      const batchTotal = Math.ceil(timelineItems.length / IMPORT_BATCH_SIZE);
      let latestImportedTs: string | null = null;
      const newThreadRootIds: string[] = [];

      for (let b = 0; b < batchTotal; b++) {
        if (signal.aborted) {
          emitProgress("Cancelled", "cancelled");

          return;
        }

        const batchSlice = timelineItems.slice(
          b * IMPORT_BATCH_SIZE,
          (b + 1) * IMPORT_BATCH_SIZE,
        );

        const stagedFilesByTs = new Map<string, ProcessedSlackFileResult[]>();

        for (const itemMsg of batchSlice) {
          if (signal.aborted) {
            emitProgress("Cancelled", "cancelled");

            return;
          }

          if (itemMsg.files.length === 0 || itemMsg.isSyntheticTombstone) {
            continue;
          }

          const results: ProcessedSlackFileResult[] = [];

          for (const file of itemMsg.files) {
            const remainingBudgetBytes = Math.max(
              0,
              jobRow.total_budget_bytes - downloadedBytes,
            );

            const outcome = await stageSlackAttachment({
              db,
              dataDir,
              jobId,
              channelId,
              uploaderUserId: itemMsg.authorUserId,
              file,
              perFileCapBytes: jobRow.per_file_cap_bytes,
              remainingBudgetBytes,
              reusedAttIds,
              signal,
              deps: mediaDeps,
            });

            if (outcome.kind === "staged") {
              downloadedFiles += 1;
              downloadedBytes += outcome.sizeBytes;
            } else {
              skippedFiles += 1;
            }

            results.push(outcome);
          }

          stagedFilesByTs.set(itemMsg.slackTs, results);
        }

        if (args.onBeforeBatchCommit) {
          await args.onBeforeBatchCommit({ channelId, batchIndex: b });
        }

        const commitBatch = db.transaction(() => {
          const maxRow = db
            .prepare<[string], { max_seq: number }>(
              `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?`,
            )
            .get(channelId);

          const batchBaseSeq = maxRow?.max_seq ?? 0;

          const assignedItems = batchSlice.map((msg, idx) => ({
            msg,
            seq: batchBaseSeq + idx + 1,
            messageId: createPrefixedId("msg"),
          }));

          for (const entry of assignedItems) {
            dbMessageIdByTs.set(entry.msg.slackTs, entry.messageId);
          }

          const rootsFirst = [
            ...assignedItems.filter((itemEntry) => !itemEntry.msg.isReply),
            ...assignedItems.filter((itemEntry) => itemEntry.msg.isReply),
          ];

          const insertMsgStmt = db.prepare(
            `INSERT INTO messages (
              id, channel_id, seq, parent_message_id, broadcast_to_channel,
              author_user_id, body, created_at, edited_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );

          const insertFtsStmt = db.prepare(
            `INSERT INTO messages_fts (rowid, body) VALUES (?, ?)`,
          );

          const insertMsgMapStmt = db.prepare(
            `INSERT INTO slack_message_map (
              slack_team_id, slack_channel_id, slack_ts, message_id
            ) VALUES (?, ?, ?, ?)`,
          );

          const insertReactionStmt = db.prepare(
            `INSERT OR IGNORE INTO message_reactions (
              message_id, user_id, emoji, created_at
            ) VALUES (?, ?, ?, ?)`,
          );

          const insertMentionStmt = db.prepare(
            `INSERT OR IGNORE INTO message_mentions (
              message_id, target_kind, target_id
            ) VALUES (?, ?, ?)`,
          );

          const insertAttStmt = db.prepare(
            `INSERT INTO attachments (
              id, channel_id, message_id, uploader_user_id, status,
              file_name, mime, size_bytes, width, height, blob_path, created_at
            ) VALUES (?, ?, ?, ?, 'attached', ?, ?, ?, ?, ?, ?, ?)`,
          );

          const commitStageStmt = db.prepare(
            `UPDATE slack_import_file_stage SET status = 'committed' WHERE att_id = ?`,
          );

          const insertSkipStmt = db.prepare(
            `INSERT INTO slack_skipped_files (
              id, job_id, channel_id, channel_name, message_id,
              slack_file_id, file_name, size_bytes, reason, slack_permalink, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );

          for (const entry of rootsFirst) {
            const { msg, seq, messageId } = entry;
            let parentMessageId: string | null = null;

            if (msg.isReply && msg.threadTs) {
              parentMessageId = dbMessageIdByTs.get(msg.threadTs) ?? null;
            }

            const fileOutcomes = stagedFilesByTs.get(msg.slackTs) ?? [];
            const skippedNotes: string[] = [];
            const stagedToCommit: StagedSlackFileResult[] = [];

            for (const outcome of fileOutcomes) {
              if (outcome.kind === "staged") {
                stagedToCommit.push(outcome);
              } else {
                skippedNotes.push(
                  `_Skipped file: ${outcome.fileName} (${formatSkippedSize(outcome.sizeBytes)}) — ${outcome.reason}_`,
                );
                insertSkipStmt.run(
                  createPrefixedId("skip"),
                  jobId,
                  channelId,
                  channelName,
                  messageId,
                  outcome.slackFileId,
                  outcome.fileName,
                  outcome.sizeBytes,
                  outcome.reason,
                  outcome.scrubbedPermalink,
                  nowStart,
                );
              }
            }

            let finalBody = msg.body;

            if (skippedNotes.length > 0) {
              finalBody = finalBody
                ? `${finalBody}\n\n${skippedNotes.join("\n")}`
                : skippedNotes.join("\n");
            }

            const info = insertMsgStmt.run(
              messageId,
              channelId,
              seq,
              parentMessageId,
              msg.broadcastToChannel ? 1 : 0,
              msg.authorUserId,
              finalBody,
              msg.createdAt,
              msg.editedAt,
              msg.deletedAt,
            );

            if (msg.deletedAt === null && finalBody.trim().length > 0) {
              insertFtsStmt.run(info.lastInsertRowid, finalBody);
            }

            insertMsgMapStmt.run(slackTeamId, ch.id, msg.slackTs, messageId);

            if (parentMessageId) {
              newThreadRootIds.push(parentMessageId);
            }

            for (const reaction of msg.reactions) {
              insertReactionStmt.run(
                messageId,
                reaction.userId,
                reaction.emoji,
                msg.createdAt,
              );
            }

            if (msg.mentionsChannel) {
              insertMentionStmt.run(messageId, "channel", channelId);
            }

            for (const targetUid of msg.mentionUserIds) {
              insertMentionStmt.run(messageId, "user", targetUid);
            }

            for (const staged of stagedToCommit) {
              insertAttStmt.run(
                staged.attachmentId,
                channelId,
                messageId,
                staged.uploaderUserId,
                staged.fileName,
                staged.mime,
                staged.sizeBytes,
                staged.width,
                staged.height,
                staged.blobPath,
                msg.createdAt,
              );
              commitStageStmt.run(staged.attachmentId);
            }

            latestImportedTs = msg.slackTs;
          }
        });

        commitBatch.immediate();
        touchedChannelIds.add(channelId);
        processedMessages += batchSlice.filter(
          (m) => !m.isSyntheticTombstone,
        ).length;
        emitProgress(`Importing #${channelName}`);
      }

      const preMaxSeq = preImportMaxSeqByChannelId.get(channelId) ?? 0;

      if (preMaxSeq === 0) {
        const finalMax = db
          .prepare<[string], { max_seq: number }>(
            `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?`,
          )
          .get(channelId);

        const channelMaxSeq = finalMax?.max_seq ?? 0;

        if (channelMaxSeq > 0) {
          db.prepare(
            `UPDATE channel_members
             SET last_read_seq = MAX(last_read_seq, ?)
             WHERE channel_id = ? AND last_read_seq = 0`,
          ).run(channelMaxSeq, channelId);

          for (const rootId of new Set(newThreadRootIds)) {
            const rootMax = db
              .prepare<[string, string], { max_seq: number }>(
                `SELECT COALESCE(MAX(seq), 0) AS max_seq
                 FROM messages WHERE parent_message_id = ? OR id = ?`,
              )
              .get(rootId, rootId);

            const rMaxSeq = rootMax?.max_seq ?? 0;

            if (rMaxSeq > 0) {
              const members = db
                .prepare<[string], { user_id: string }>(
                  `SELECT user_id FROM channel_members WHERE channel_id = ?`,
                )
                .all(channelId);

              for (const m of members) {
                db.prepare(
                  `INSERT OR IGNORE INTO thread_reads (user_id, root_message_id, last_read_seq, updated_at)
                   VALUES (?, ?, ?, ?)`,
                ).run(m.user_id, rootId, rMaxSeq, nowStart);
              }
            }
          }
        }
      }

      if (latestImportedTs) {
        db.prepare(
          `UPDATE slack_channel_map
           SET last_imported_ts = ?, history_complete = 1, updated_at = ?
           WHERE slack_team_id = ? AND slack_channel_id = ?`,
        ).run(latestImportedTs, Date.now(), slackTeamId, ch.id);
      }

      processedChannels += 1;
      emitProgress(`Finished #${channelName}`);
    }

    currentChannelName = null;
    emitProgress("Completed", "completed");

    await rm(jobRow.zip_path, { force: true }).catch(() => undefined);

    const activeOmnyoUsers = db
      .prepare<[], { user_id: string }>(
        `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
      )
      .all()
      .map((r) => r.user_id);

    api.realtime.publish(
      "chat",
      {
        type: "channel.updated",
        channelId:
          touchedChannelIds.size > 0
            ? [...touchedChannelIds][0]
            : GENERAL_CHANNEL_ID,
      },
      { userIds: activeOmnyoUsers },
    );
  } catch (error) {
    if (signal.aborted) {
      emitProgress("Cancelled", "cancelled");

      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    emitProgress("Failed", "failed", message);
    throw error;
  }
}
