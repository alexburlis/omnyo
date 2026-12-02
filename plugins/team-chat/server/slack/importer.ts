import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import {
  GENERAL_CHANNEL_ID,
  type SlackImportProgress,
  type SlackPrescanSummary,
} from "../../contract";
import { attachmentDownloadUrl } from "../attachments";
import { createPrefixedId } from "./helpers";
import {
  cacheCustomEmoji,
  cacheSlackAvatar,
  convertSlackCanvasHtmlToMarkdown,
  downloadAllowedSlackMedia,
  reconcileInterruptedFileStage,
  scrubUrl,
  stageSlackAttachment,
  stageTextBlobAttachment,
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
  collectMessageFiles,
  compareSlackTs,
  getSlackDmMembers,
  isChurnSlackMessage,
  listChannelDayEntries,
  loadSlackExportMetadata,
  parseSlackEpochMs,
  parseSlackTsMs,
  prescanSlackExport,
  slackBestDisplayName,
  slackBestUsername,
  type SlackChannelRecord,
  type SlackFileRecord,
  type SlackMessageRecord,
  type SlackUserRecord,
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
  files: SlackFileRecord[];
  pinnedByUserId: string | null;
  pinnedAtMs: number | null;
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
  const botKey =
    msg.bot_id ?? msg.bot_profile?.id ?? msg.username ?? "bot";

  return makePlaceholderUserId(slackTeamId, `BOT_${botKey}`);
}

function isSafeBookmarkUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();

  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/api/v1/plugins/team-chat/http/")
  ) {
    return trimmed;
  }

  return null;
}

export async function runSlackImportJob(args: {
  api: PluginApi;
  db: Database.Database;
  dataDir: string;
  jobId: string;
  ownerUserId: string;
  selectedChannelIds?: string[];
  includeArchived?: boolean;
  signal: AbortSignal;
  mediaDeps?: MediaDownloadDeps;
  onBeforeBatchCommit?: (info: {
    channelId: string;
    batchIndex: number;
  }) => Promise<void> | void;
}): Promise<void> {
  const { api, db, dataDir, jobId, ownerUserId, signal, mediaDeps } = args;
  const includeArchived = args.includeArchived ?? true;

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

    const prescanResult = await prescanSlackExport({
      zipPath: jobRow.zip_path,
      dataDir,
      perFileCapBytes: jobRow.per_file_cap_bytes,
      includeArchived,
    });

    const prescanSummary: SlackPrescanSummary = prescanResult.summary;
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
      if (!includeArchived && ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "public" });
    }

    for (const ch of metadata.privateChannels) {
      if (!includeArchived && ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "private" });
    }

    for (const ch of metadata.mpimChannels) {
      if (!includeArchived && ch.is_archived === true) continue;

      if (selectedSet && !selectedSet.has(ch.id)) continue;
      candidateChannels.push({ record: ch, slackKind: "mpim" });
    }

    const activeDmIds = new Set(
      prescanSummary.channels
        .filter((c) => c.slackKind === "dm")
        .map((c) => c.slackChannelId),
    );

    for (const ch of metadata.dmChannels) {
      if (!includeArchived && ch.is_archived === true) continue;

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

    const botIdToSlackUserId = new Map<string, string>();

    for (const u of metadata.users) {
      if (u.profile?.bot_id) {
        botIdToSlackUserId.set(u.profile.bot_id, u.id);
      }
    }

    const userLookup = new Map<string, SlackMrkdwnUserTarget>();
    const avatarSourceByPlaceholder = new Map<string, string>();
    const nowStart = Date.now();

    const ensureUserIdentity = (
      slackUserId: string,
      inlineProfile?: SlackMessageRecord["user_profile"],
    ): SlackMrkdwnUserTarget => {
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

      const foundRecord = metadata.users.find((u) => u.id === slackUserId);

      const userRecord: SlackUserRecord = foundRecord ?? {
        id: slackUserId,
        name: inlineProfile?.name ?? slackUserId,
        real_name: inlineProfile?.real_name,
        profile: inlineProfile
          ? {
              display_name: inlineProfile.display_name,
              real_name: inlineProfile.real_name,
              image_72: inlineProfile.image_72,
            }
          : undefined,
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
        userRecord.profile?.image_512 ??
        userRecord.profile?.image_192 ??
        userRecord.profile?.image_72 ??
        userRecord.profile?.image_48 ??
        null;

      if (
        avatarUrl ||
        metadata.embeddedAvatarsById.has(slackUserId)
      ) {
        avatarSourceByPlaceholder.set(placeholderId, avatarUrl ?? "");
      }

      const titleVal = userRecord.profile?.title?.trim().slice(0, 120) || null;

      const statusTextVal =
        userRecord.profile?.status_text?.trim().slice(0, 120) || null;

      const statusEmojiRaw = userRecord.profile?.status_emoji?.trim();

      const statusEmojiVal = statusEmojiRaw
        ? normalizeSlackEmoji(statusEmojiRaw.replace(/^:|:$/gu, ""))
        : null;

      const tzVal = userRecord.tz?.trim().slice(0, 80) || null;

      db.prepare(
        `INSERT OR IGNORE INTO team_profiles (
          user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source,
          title, status_text, status_emoji, timezone
        ) VALUES (?, ?, ?, NULL, 'member', ?, NULL, ?, ?, ?, ?, ?)`,
      ).run(
        placeholderId,
        handle,
        displayName,
        nowStart,
        source,
        titleVal,
        statusTextVal,
        statusEmojiVal,
        tzVal,
      );

      db.prepare(
        `UPDATE team_profiles
         SET title = COALESCE(title, ?),
             status_text = COALESCE(status_text, ?),
             status_emoji = COALESCE(status_emoji, ?),
             timezone = COALESCE(timezone, ?)
         WHERE user_id = ? AND source != 'omnyo'`,
      ).run(titleVal, statusTextVal, statusEmojiVal, tzVal, placeholderId);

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

    const userGroupsBySlackId = new Map<string, string>();

    for (const ug of metadata.userGroups) {
      if (ug.date_delete && ug.date_delete > 0) continue;

      const existingUgMap = db
        .prepare<[string, string], { group_id: string }>(
          `SELECT group_id FROM slack_usergroup_map WHERE slack_team_id = ? AND slack_group_id = ? LIMIT 1`,
        )
        .get(slackTeamId, ug.id);

      const baseHandle = slugifyChannel(ug.handle ?? ug.name ?? ug.id);
      let groupId: string;
      let finalHandle = baseHandle;

      if (existingUgMap) {
        groupId = existingUgMap.group_id;

        const existingGroup = db
          .prepare<[string], { handle: string }>(
            `SELECT handle FROM user_groups WHERE id = ? LIMIT 1`,
          )
          .get(groupId);

        if (existingGroup) {
          finalHandle = existingGroup.handle;
        }
      } else {
        const byHandle = db
          .prepare<[string], { id: string }>(
            `SELECT id FROM user_groups WHERE handle = ? LIMIT 1`,
          )
          .get(baseHandle);

        if (byHandle) {
          groupId = byHandle.id;
        } else {
          groupId = createPrefixedId("ug");

          const createdBy = ug.created_by
            ? ensureUserIdentity(ug.created_by).teamChatUserId
            : ownerUserId;

          const createdAt =
            parseSlackEpochMs(ug.date_create) ?? nowStart;

          db.prepare(
            `INSERT INTO user_groups (id, handle, name, description, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            groupId,
            finalHandle,
            (ug.name?.trim() || finalHandle).slice(0, 80),
            ug.description?.trim().slice(0, 240) || null,
            createdBy,
            createdAt,
            nowStart,
          );
        }

        db.prepare(
          `INSERT OR IGNORE INTO slack_usergroup_map (slack_team_id, slack_group_id, group_id)
           VALUES (?, ?, ?)`,
        ).run(slackTeamId, ug.id, groupId);
      }

      for (const uid of ug.users ?? []) {
        const mapped = ensureUserIdentity(uid).teamChatUserId;
        db.prepare(
          `INSERT OR IGNORE INTO user_group_members (group_id, user_id, added_at)
           VALUES (?, ?, ?)`,
        ).run(groupId, mapped, nowStart);
      }

      userGroupsBySlackId.set(ug.id, finalHandle);
    }

    for (const [emojiName, entryPath] of metadata.embeddedEmojisByName) {
      if (signal.aborted) break;

      const cached = await cacheCustomEmoji({
        dataDir,
        name: emojiName,
        embeddedZip: { archive, entryPath, budget },
      });

      if (cached) {
        db.prepare(
          `INSERT OR IGNORE INTO custom_emojis (name, blob_path, mime, created_by, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(emojiName, cached.blobPath, cached.mime, ownerUserId, nowStart);
      }
    }

    for (const [emojiName, rawTarget] of metadata.emojiManifest) {
      if (signal.aborted) break;

      const existing = db
        .prepare<[string], { name: string }>(
          `SELECT name FROM custom_emojis WHERE name = ? LIMIT 1`,
        )
        .get(emojiName);

      if (existing) continue;

      let resolved = rawTarget;
      const visited = new Set<string>([emojiName]);

      for (let depth = 0; depth < 5; depth++) {
        if (!resolved.startsWith("alias:")) break;
        const targetName = resolved.slice("alias:".length).trim().toLowerCase();

        if (!targetName || visited.has(targetName)) {
          resolved = "";
          break;
        }

        visited.add(targetName);
        resolved = metadata.emojiManifest.get(targetName) ?? "";
      }

      if (!resolved) continue;

      const embeddedName = visited.size > 1
        ? [...visited].find((n) => metadata.embeddedEmojisByName.has(n))
        : undefined;

      const embeddedEntry = embeddedName
        ? metadata.embeddedEmojisByName.get(embeddedName)
        : undefined;

      const cached = embeddedEntry
        ? await cacheCustomEmoji({
            dataDir,
            name: emojiName,
            embeddedZip: { archive, entryPath: embeddedEntry, budget },
          })
        : resolved.startsWith("https://")
          ? await cacheCustomEmoji({
              dataDir,
              name: emojiName,
              sourceUrl: resolved,
              deps: mediaDeps,
            })
          : null;

      if (cached) {
        db.prepare(
          `INSERT OR IGNORE INTO custom_emojis (name, blob_path, mime, created_by, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(emojiName, cached.blobPath, cached.mime, ownerUserId, nowStart);
      }
    }

    const cacheAvatarForProfile = async (
      placeholderId: string,
      remoteUrl: string | null,
      slackUserId?: string,
    ) => {
      const existingProf = db
        .prepare<[string], { avatar_url: string | null }>(
          `SELECT avatar_url FROM team_profiles WHERE user_id = ? LIMIT 1`,
        )
        .get(placeholderId);

      if (existingProf?.avatar_url) return;

      const embeddedPath = slackUserId
        ? metadata.embeddedAvatarsById.get(slackUserId)
        : undefined;

      const avatarFileName = await cacheSlackAvatar({
        dataDir,
        avatarId: placeholderId.replace(/[^a-zA-Z0-9_-]/gu, "_"),
        sourceUrl: remoteUrl,
        ...(embeddedPath
          ? { embeddedZip: { archive, entryPath: embeddedPath, budget } }
          : {}),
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
    };

    for (const [placeholderId, remoteUrl] of avatarSourceByPlaceholder) {
      if (signal.aborted) break;
      const prefix = `slack:${slackTeamId.replace(/[^a-zA-Z0-9_-]/gu, "")}:`;

      const slackUserId = placeholderId.startsWith(prefix)
        ? placeholderId.slice(prefix.length)
        : undefined;

      await cacheAvatarForProfile(placeholderId, remoteUrl || null, slackUserId);
    }

    const channelSlugsBySlackId = new Map<string, string>();
    const resolvedChannelIdBySlackId = new Map<string, string>();
    const preImportMaxSeqByChannelId = new Map<string, number>();

    const insertBookmarksForChannel = (
      channelId: string,
      bookmarks: ReadonlyArray<{
        title?: string;
        link?: string;
        url?: string;
        emoji?: string;
      }>,
    ) => {
      let sortOrder = 0;

      for (const bm of bookmarks) {
        const safeUrl = isSafeBookmarkUrl(bm.link ?? bm.url);
        const title = bm.title?.trim().slice(0, 120);

        if (!safeUrl || !title) continue;

        const existing = db
          .prepare<[string, string, string], { id: string }>(
            `SELECT id FROM channel_bookmarks WHERE channel_id = ? AND title = ? AND url = ? LIMIT 1`,
          )
          .get(channelId, title, safeUrl);

        if (existing) continue;

        const emoji = bm.emoji?.trim()
          ? normalizeSlackEmoji(bm.emoji.replace(/^:|:$/gu, ""))
          : null;

        db.prepare(
          `INSERT INTO channel_bookmarks (
            id, channel_id, title, url, emoji, kind, created_by, created_at, sort_order
          ) VALUES (?, ?, ?, ?, ?, 'link', ?, ?, ?)`,
        ).run(
          createPrefixedId("bm"),
          channelId,
          title,
          safeUrl,
          emoji,
          ownerUserId,
          nowStart,
          sortOrder,
        );
        sortOrder += 1;
      }
    };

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

      const rawMembers =
        slackKind === "dm" ? getSlackDmMembers(ch) : (ch.members ?? []);

      const memberTargetIds: string[] = [];
      const memberSet = new Set<string>();

      for (const slackMemberId of rawMembers) {
        const target = ensureUserIdentity(slackMemberId);

        if (!memberSet.has(target.teamChatUserId)) {
          memberSet.add(target.teamChatUserId);
          memberTargetIds.push(target.teamChatUserId);
        }
      }

      const topicValue = ch.topic?.value?.trim().slice(0, 500) || null;
      const descriptionValue = ch.purpose?.value?.trim().slice(0, 500) || null;
      const createdAt = parseSlackEpochMs(ch.created) ?? nowStart;

      const createdBy = ch.creator
        ? ensureUserIdentity(ch.creator).teamChatUserId
        : (memberTargetIds[0] ?? ownerUserId);

      const archivedAt =
        ch.is_archived === true
          ? (parseSlackEpochMs(ch.updated) ?? nowStart)
          : null;

      let channelId: string;

      if (existingMap) {
        channelId = existingMap.channel_id;
      } else {
        const rawSlug = slugifyChannel(ch.name ?? ch.id);

        const isGeneralCandidate =
          slackKind === "public" &&
          archivedAt === null &&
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

            if (topicValue) {
              db.prepare(
                `UPDATE channels SET topic = ? WHERE id = ? AND (topic IS NULL OR topic = 'Team-wide announcements and daily chat')`,
              ).run(topicValue, GENERAL_CHANNEL_ID);
            }

            if (descriptionValue) {
              db.prepare(
                `UPDATE channels SET description = COALESCE(description, ?) WHERE id = ?`,
              ).run(descriptionValue, GENERAL_CHANNEL_ID);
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
                id, kind, slug, name, topic, description, dm_key, is_group_dm, created_by, created_at, updated_at, archived_at
              ) VALUES (?, 'public', ?, ?, ?, ?, NULL, 0, ?, ?, ?, NULL)`,
            ).run(
              channelId,
              uniqueSlug,
              uniqueSlug,
              topicValue,
              descriptionValue,
              createdBy,
              createdAt,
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
                id, kind, slug, name, topic, description, dm_key, is_group_dm, created_by, created_at, updated_at, archived_at
              ) VALUES (?, 'dm', NULL, NULL, NULL, NULL, ?, 0, ?, ?, ?, ?)`,
            ).run(
              channelId,
              dmKeyToUse,
              u1,
              createdAt,
              nowStart,
              archivedAt,
            );
          }
        } else if (slackKind === "mpim") {
          const uniqueMembers = [...new Set(memberTargetIds)];
          const canonicalKey = `gdm::${[...uniqueMembers].sort().join("::")}`;

          const existingMpim = db
            .prepare<[string], { id: string }>(
              `SELECT id FROM channels WHERE dm_key = ? LIMIT 1`,
            )
            .get(canonicalKey);

          let dmKeyToUse = canonicalKey;
          let reusedId: string | null = null;

          if (existingMpim) {
            const msgCount = db
              .prepare<[string], { cnt: number }>(
                `SELECT COUNT(*) AS cnt FROM messages WHERE channel_id = ?`,
              )
              .get(existingMpim.id);

            if ((msgCount?.cnt ?? 0) === 0) {
              reusedId = existingMpim.id;
            } else {
              dmKeyToUse = `slack:${slackTeamId}:${ch.id}`;
            }
          }

          const participantNames = uniqueMembers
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

          channelSlugsBySlackId.set(ch.id, slugifyChannel(mpimName));

          if (reusedId) {
            channelId = reusedId;
          } else {
            channelId = createPrefixedId("dm");
            db.prepare(
              `INSERT INTO channels (
                id, kind, slug, name, topic, description, dm_key, is_group_dm, created_by, created_at, updated_at, archived_at
              ) VALUES (?, 'dm', NULL, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
            ).run(
              channelId,
              mpimName,
              topicValue,
              descriptionValue ?? "Imported Slack group DM",
              dmKeyToUse,
              createdBy,
              createdAt,
              nowStart,
              archivedAt,
            );
          }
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
              id, kind, slug, name, topic, description, dm_key, is_group_dm, created_by, created_at, updated_at, archived_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)`,
          ).run(
            channelId,
            kind,
            slug,
            displayName,
            topicValue,
            descriptionValue,
            createdBy,
            createdAt,
            nowStart,
            archivedAt,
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

      const combinedBookmarks = [
        ...(ch.bookmarks ?? []),
        ...metadata.bookmarks.filter((b) => b.channel_id === ch.id),
      ];

      if (combinedBookmarks.length > 0) {
        insertBookmarksForChannel(channelId, combinedBookmarks);
      }

      resolvedChannelIdBySlackId.set(ch.id, channelId);

      return channelId;
    };

    for (const item of candidateChannels) {
      resolveChannelForConversation(item.record, item.slackKind);
    }

    const reusedAttIds = new Set<string>();
    const touchedChannelIds = new Set<string>();
    const cachedBotAvatars = new Set<string>();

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

        const parsed = await archive.readEntryJson<unknown>(dayFile, budget);

        const records = Array.isArray(parsed)
          ? (parsed as SlackMessageRecord[])
          : [];

        for (const rec of records) {
          if (!rec || typeof rec !== "object") continue;

          if (rec.subtype === "message_changed" && rec.message?.ts) {
            const targetTs = rec.message.ts;
            const prev = dedupedByTs.get(targetTs);

            dedupedByTs.set(targetTs, {
              ...prev,
              ...rec.message,
              reactions: rec.message.reactions ?? prev?.reactions,
              files: rec.message.files ?? prev?.files,
            });
            continue;
          }

          if (rec.subtype === "message_deleted" && rec.deleted_ts) {
            const prev = dedupedByTs.get(rec.deleted_ts);

            dedupedByTs.set(rec.deleted_ts, {
              ...prev,
              type: "message",
              subtype: "tombstone",
              ts: rec.deleted_ts,
              user: prev?.user ?? rec.previous_message?.user ?? rec.user,
              text: "",
            });
            continue;
          }

          if (rec.subtype === "message_replied") {
            if (rec.message?.ts && !dedupedByTs.has(rec.message.ts)) {
              dedupedByTs.set(rec.message.ts, { ...rec.message });
            }

            continue;
          }

          if (!rec.ts || isChurnSlackMessage(rec)) continue;

          if (
            rec.subtype === "thread_broadcast" &&
            rec.root?.ts &&
            !dedupedByTs.has(rec.root.ts)
          ) {
            dedupedByTs.set(rec.root.ts, { ...rec.root });
          }

          const existing = dedupedByTs.get(rec.ts);

          if (!existing) {
            dedupedByTs.set(rec.ts, { ...rec });
          } else {
            const mergedSubtype =
              existing.subtype === "thread_broadcast" ||
              rec.subtype === "thread_broadcast"
                ? "thread_broadcast"
                : (existing.subtype ?? rec.subtype);

            const recFiles = collectMessageFiles(rec);
            const existingFiles = collectMessageFiles(existing);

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
                recFiles.length >= existingFiles.length
                  ? recFiles
                  : existingFiles,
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

      const channelPinCandidates = new Map<
        string,
        { pinnedBy: string; pinnedAt: number }
      >();

      const filePinCandidates = new Map<
        string,
        { pinnedBy: string; pinnedAt: number }
      >();

      for (const pin of ch.pins ?? []) {
        if (!pin.id) continue;

        const pinnedBy = pin.user
          ? ensureUserIdentity(pin.user).teamChatUserId
          : ownerUserId;

        const pinnedAt = parseSlackEpochMs(pin.created) ?? nowStart;

        if (pin.type === "F") {
          filePinCandidates.set(pin.id, { pinnedBy, pinnedAt });
        } else {
          channelPinCandidates.set(pin.id, { pinnedBy, pinnedAt });
        }
      }

      const preparedByTs = new Map<string, PreparedSlackMessage>();
      const earliestReplyAtByMissingRoot = new Map<string, number>();

      const allRawSorted = [...dedupedByTs.values()].sort((a, b) =>
        compareSlackTs(a.ts, b.ts),
      );

      for (const raw of allRawSorted) {
        const ts = raw.ts!;

        if (dbMessageIdByTs.has(ts)) continue;

        let authorUserId: string;

        const effectiveUserId =
          raw.subtype === "file_comment" && raw.comment?.user
            ? raw.comment.user
            : raw.subtype === "huddle_thread" && raw.room?.created_by
              ? raw.room.created_by
              : raw.user;

        if (effectiveUserId) {
          authorUserId = ensureUserIdentity(
            effectiveUserId,
            raw.user_profile,
          ).teamChatUserId;
        } else if (raw.bot_id && botIdToSlackUserId.has(raw.bot_id)) {
          authorUserId = ensureUserIdentity(
            botIdToSlackUserId.get(raw.bot_id)!,
          ).teamChatUserId;
        } else {
          const botId = makeBotAuthorUserId(slackTeamId, raw);

          const botHandle = `bot-${createHash("sha256")
            .update(botId)
            .digest("hex")
            .slice(0, 8)}`;

          const botDisplayName =
            raw.bot_profile?.name?.trim() ||
            raw.username?.trim() ||
            "Slack App";

          db.prepare(
            `INSERT OR IGNORE INTO team_profiles (
              user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source
            ) VALUES (?, ?, ?, NULL, 'member', ?, NULL, 'slack_bot')`,
          ).run(botId, botHandle, botDisplayName, nowStart);

          const botIconUrl =
            raw.bot_profile?.icons?.image_72 ??
            raw.bot_profile?.icons?.image_48 ??
            raw.icons?.image_72 ??
            raw.icons?.image_48 ??
            null;

          if (botIconUrl && !cachedBotAvatars.has(botId)) {
            cachedBotAvatars.add(botId);
            await cacheAvatarForProfile(botId, botIconUrl);
          }

          authorUserId = botId;
        }

        let workingMsg = raw;

        if (
          raw.subtype === "huddle_thread" &&
          (!raw.text ||
            raw.text.trim() === "This content can't be displayed.")
        ) {
          const participants = (
            raw.room?.participant_history ??
            raw.room?.participants ??
            []
          )
            .map((pid) => `@${ensureUserIdentity(pid).handle}`)
            .join(", ");

          const durationMin =
            raw.room?.date_start && raw.room?.date_end
              ? Math.max(
                  1,
                  Math.round(
                    (raw.room.date_end - raw.room.date_start) / 60,
                  ),
                )
              : null;

          const label = durationMin ? `Huddle (${durationMin}m)` : "Huddle";

          workingMsg = {
            ...raw,
            text: participants ? `${label} — ${participants}` : label,
          };
        }

        const converted = convertSlackMessageContent(workingMsg, {
          usersBySlackId: userLookup,
          channelSlugsBySlackId,
          userGroupsBySlackId,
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

        const files = collectMessageFiles(raw);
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

        let pinnedByUserId: string | null = null;
        let pinnedAtMs: number | null = null;

        const pinFromChannel = channelPinCandidates.get(ts);

        if (pinFromChannel) {
          pinnedByUserId = pinFromChannel.pinnedBy;
          pinnedAtMs = pinFromChannel.pinnedAt;
        } else if (
          (raw.pinned_to?.includes(ch.id) ?? false) ||
          (raw.pinned_to?.length ?? 0) > 0 ||
          raw.pinned_info
        ) {
          pinnedByUserId = raw.pinned_info?.pinned_by
            ? ensureUserIdentity(raw.pinned_info.pinned_by).teamChatUserId
            : authorUserId;
          pinnedAtMs =
            parseSlackEpochMs(raw.pinned_info?.pinned_ts) ?? createdAt;
        } else {
          for (const f of files) {
            if ((f.pinned_to?.length ?? 0) > 0) {
              pinnedByUserId = authorUserId;
              pinnedAtMs = createdAt;
              break;
            }

            if (f.id && filePinCandidates.has(f.id)) {
              const fPin = filePinCandidates.get(f.id)!;
              pinnedByUserId = fPin.pinnedBy;
              pinnedAtMs = fPin.pinnedAt;
              break;
            }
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
          pinnedByUserId,
          pinnedAtMs,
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
            pinnedByUserId: null,
            pinnedAtMs: null,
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

            const embeddedEntryPath = file.id
              ? metadata.embeddedFilesById.get(file.id)
              : undefined;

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
              ...(embeddedEntryPath
                ? {
                    embeddedZip: {
                      archive,
                      entryPath: embeddedEntryPath,
                      budget,
                    },
                  }
                : {}),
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

          const insertPinStmt = db.prepare(
            `INSERT OR IGNORE INTO channel_pins (
              channel_id, message_id, pinned_by, pinned_at
            ) VALUES (?, ?, ?, ?)`,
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
                if (outcome.snippetFallback) {
                  skippedNotes.push(
                    `**${outcome.fileName}**\n\`\`\`${outcome.snippetFallback.filetype}\n${outcome.snippetFallback.content}\n\`\`\``,
                  );
                } else if (outcome.externalUrl) {
                  skippedNotes.push(
                    `[${outcome.fileName}](${outcome.externalUrl})`,
                  );
                } else {
                  skippedNotes.push(
                    `_Skipped file: ${outcome.fileName} (${formatSkippedSize(outcome.sizeBytes)}) — ${outcome.reason}_`,
                  );
                }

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

            if (msg.pinnedByUserId && msg.deletedAt === null) {
              insertPinStmt.run(
                channelId,
                messageId,
                msg.pinnedByUserId,
                msg.pinnedAtMs ?? msg.createdAt,
              );
            }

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

    const ensureAuxiliaryChannel = (
      auxSlackId: string,
      slug: string,
      name: string,
      topic: string,
    ): string => {
      const existing = db
        .prepare<[string, string], { channel_id: string }>(
          `SELECT channel_id FROM slack_channel_map WHERE slack_team_id = ? AND slack_channel_id = ? LIMIT 1`,
        )
        .get(slackTeamId, auxSlackId);

      if (existing) {
        return existing.channel_id;
      }

      const channelId = createPrefixedId("ch");

      const conflict = db
        .prepare<[string], { id: string }>(
          `SELECT id FROM channels WHERE kind != 'dm' AND archived_at IS NULL AND slug = ? LIMIT 1`,
        )
        .get(slug);

      const finalSlug = conflict ? `${slug}-${channelId.slice(3, 7)}` : slug;

      db.prepare(
        `INSERT INTO channels (
          id, kind, slug, name, topic, description, dm_key, is_group_dm, created_by, created_at, updated_at, archived_at
        ) VALUES (?, 'public', ?, ?, ?, NULL, NULL, 0, ?, ?, ?, NULL)`,
      ).run(channelId, finalSlug, name, topic, ownerUserId, nowStart, nowStart);

      db.prepare(
        `INSERT INTO slack_channel_map (
          slack_team_id, slack_channel_id, channel_id, slack_kind, audience_locked, last_imported_ts, history_complete, updated_at
        ) VALUES (?, ?, ?, 'public', 0, NULL, 1, ?)`,
      ).run(slackTeamId, auxSlackId, channelId, nowStart);

      const activeMembers = db
        .prepare<[], { user_id: string }>(
          `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
        )
        .all();

      for (const m of activeMembers) {
        db.prepare(
          `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
           VALUES (?, ?, 0, 0, ?)`,
        ).run(channelId, m.user_id, nowStart);
      }

      return channelId;
    };

    const postAuxiliaryDocument = async (opts: {
      slackItemKey: string;
      targetSlackChannelIds: string[];
      fallbackAuxKey: string;
      fallbackSlug: string;
      fallbackName: string;
      fallbackTopic: string;
      authorUserId: string;
      createdAt: number;
      title: string;
      body: string;
      fileName: string;
      mime: string;
      fileContent: Buffer;
      bookmarkKind: "canvas" | "list";
      bookmarkEmoji: string;
    }) => {
      const targets = opts.targetSlackChannelIds
        .map((sid) => ({
          slackChannelId: sid,
          channelId: resolvedChannelIdBySlackId.get(sid),
        }))
        .filter(
          (entry): entry is { slackChannelId: string; channelId: string } =>
            Boolean(entry.channelId),
        );

      if (targets.length === 0) {
        targets.push({
          slackChannelId: opts.fallbackAuxKey,
          channelId: ensureAuxiliaryChannel(
            opts.fallbackAuxKey,
            opts.fallbackSlug,
            opts.fallbackName,
            opts.fallbackTopic,
          ),
        });
      }

      for (const target of targets) {
        const alreadyImported = db
          .prepare<[string, string, string], { message_id: string }>(
            `SELECT message_id FROM slack_message_map
             WHERE slack_team_id = ? AND slack_channel_id = ? AND slack_ts = ? LIMIT 1`,
          )
          .get(slackTeamId, target.slackChannelId, opts.slackItemKey);

        if (alreadyImported) continue;

        const staged = await stageTextBlobAttachment({
          db,
          dataDir,
          jobId,
          channelId: target.channelId,
          uploaderUserId: opts.authorUserId,
          fileName: opts.fileName,
          mime: opts.mime,
          content: opts.fileContent,
        });

        const tx = db.transaction(() => {
          const maxRow = db
            .prepare<[string], { max_seq: number }>(
              `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?`,
            )
            .get(target.channelId);

          const seq = (maxRow?.max_seq ?? 0) + 1;
          const messageId = createPrefixedId("msg");

          const info = db
            .prepare(
              `INSERT INTO messages (
                id, channel_id, seq, parent_message_id, broadcast_to_channel,
                author_user_id, body, created_at, edited_at, deleted_at
              ) VALUES (?, ?, ?, NULL, 0, ?, ?, ?, NULL, NULL)`,
            )
            .run(
              messageId,
              target.channelId,
              seq,
              opts.authorUserId,
              opts.body,
              opts.createdAt,
            );

          db.prepare(
            `INSERT INTO messages_fts (rowid, body) VALUES (?, ?)`,
          ).run(info.lastInsertRowid, opts.body);

          db.prepare(
            `INSERT INTO slack_message_map (slack_team_id, slack_channel_id, slack_ts, message_id)
             VALUES (?, ?, ?, ?)`,
          ).run(
            slackTeamId,
            target.slackChannelId,
            opts.slackItemKey,
            messageId,
          );

          db.prepare(
            `INSERT INTO attachments (
              id, channel_id, message_id, uploader_user_id, status,
              file_name, mime, size_bytes, width, height, blob_path, created_at
            ) VALUES (?, ?, ?, ?, 'attached', ?, ?, ?, NULL, NULL, ?, ?)`,
          ).run(
            staged.attachmentId,
            target.channelId,
            messageId,
            staged.uploaderUserId,
            staged.fileName,
            staged.mime,
            staged.sizeBytes,
            staged.blobPath,
            opts.createdAt,
          );

          db.prepare(
            `UPDATE slack_import_file_stage SET status = 'committed' WHERE att_id = ?`,
          ).run(staged.attachmentId);

          db.prepare(
            `INSERT OR IGNORE INTO channel_pins (channel_id, message_id, pinned_by, pinned_at)
             VALUES (?, ?, ?, ?)`,
          ).run(target.channelId, messageId, opts.authorUserId, opts.createdAt);

          db.prepare(
            `INSERT INTO channel_bookmarks (
              id, channel_id, title, url, emoji, kind, created_by, created_at, sort_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
          ).run(
            createPrefixedId("bm"),
            target.channelId,
            opts.title.slice(0, 120),
            attachmentDownloadUrl(staged.attachmentId),
            opts.bookmarkEmoji,
            opts.bookmarkKind,
            opts.authorUserId,
            opts.createdAt,
          );
        });

        tx.immediate();
        touchedChannelIds.add(target.channelId);
      }
    };

    for (const canvas of metadata.canvases) {
      if (signal.aborted) break;

      const title = canvas.title?.trim() || canvas.name?.trim() || canvas.id;

      const authorUserId = canvas.user
        ? ensureUserIdentity(canvas.user).teamChatUserId
        : ownerUserId;

      const createdAt = parseSlackEpochMs(canvas.created) ?? nowStart;

      let markdownContent = `# ${title}`;
      const embeddedHtmlPath = metadata.embeddedCanvasesById.get(canvas.id);

      try {
        let htmlBuf: Buffer | undefined;

        if (embeddedHtmlPath) {
          htmlBuf = await archive.readEntryBuffer(embeddedHtmlPath, budget);
        } else {
          const url = canvas.url_private_download ?? canvas.url_private;

          if (url) {
            const downloaded = await downloadAllowedSlackMedia({
              url,
              maxBytes: 10 * 1024 * 1024,
              signal,
              deps: mediaDeps,
            });

            htmlBuf = downloaded.buffer;
          }
        }

        if (htmlBuf && htmlBuf.length > 0) {
          const convertedMd = convertSlackCanvasHtmlToMarkdown(
            htmlBuf.toString("utf8"),
          );

          if (convertedMd.length > 0) {
            markdownContent = convertedMd;
          }
        }
      } catch {}

      const targetSlackIds = [
        ...(canvas.channels ?? []),
        ...(canvas.groups ?? []),
        ...(canvas.ims ?? []),
        ...Object.keys(canvas.shares?.public ?? {}),
        ...Object.keys(canvas.shares?.private ?? {}),
      ];

      const preview = markdownContent.slice(0, 2000);
      const safeFile = `${slugifyChannel(title)}.md`;

      await postAuxiliaryDocument({
        slackItemKey: `canvas:${canvas.id}`,
        targetSlackChannelIds: targetSlackIds,
        fallbackAuxKey: "AUX_CANVASES",
        fallbackSlug: "slack-canvases",
        fallbackName: "slack-canvases",
        fallbackTopic: "Imported standalone Slack canvases",
        authorUserId,
        createdAt,
        title,
        body: `**Canvas: ${title}**\n\n${preview}`,
        fileName: safeFile,
        mime: "text/markdown",
        fileContent: Buffer.from(markdownContent, "utf8"),
        bookmarkKind: "canvas",
        bookmarkEmoji: "📄",
      });
    }

    for (const list of metadata.lists) {
      if (signal.aborted) break;

      const title = list.name?.trim() || list.title?.trim() || list.id;

      const authorUserId = list.creator
        ? ensureUserIdentity(list.creator).teamChatUserId
        : ownerUserId;

      const createdAt = parseSlackEpochMs(list.date_created) ?? nowStart;

      const fields = list.fields ?? [];
      const items = list.items ?? [];
      const lines: string[] = [`**List: ${title}**`];

      if (list.description) {
        lines.push(list.description);
      }

      if (fields.length > 0) {
        lines.push(
          `| ${fields.map((f) => f.label ?? f.name ?? f.column_id ?? "Col").join(" | ")} |`,
        );
        lines.push(`| ${fields.map(() => "---").join(" | ")} |`);

        for (const row of items.slice(0, 50)) {
          const cells = fields.map((f) => {
            const key = f.column_id ?? f.id ?? f.label ?? "";
            const val = row[key];

            return val === undefined || val === null
              ? ""
              : String(val).replace(/\|/gu, "/").slice(0, 80);
          });

          lines.push(`| ${cells.join(" | ")} |`);
        }
      } else if (items.length > 0) {
        for (const row of items.slice(0, 50)) {
          lines.push(`- ${JSON.stringify(row).slice(0, 200)}`);
        }
      }

      const body = lines.join("\n");
      const targetSlackIds = [...(list.channels ?? []), ...(list.groups ?? [])];

      await postAuxiliaryDocument({
        slackItemKey: `list:${list.id}`,
        targetSlackChannelIds: targetSlackIds,
        fallbackAuxKey: "AUX_LISTS",
        fallbackSlug: "slack-lists",
        fallbackName: "slack-lists",
        fallbackTopic: "Imported standalone Slack lists",
        authorUserId,
        createdAt,
        title,
        body,
        fileName: `${slugifyChannel(title)}.json`,
        mime: "application/json",
        fileContent: Buffer.from(JSON.stringify(list, null, 2), "utf8"),
        bookmarkKind: "list",
        bookmarkEmoji: "📋",
      });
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
