import { randomUUID } from "node:crypto";
import type {
  ExperimentalPluginRpcCallerUser,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  GENERAL_CHANNEL_ID,
  teamChatRpcContract,
  type AttachmentSummary,
  type ChannelSummary,
  type MessageSummary,
  type ReactionSummary,
  type SearchResultItem,
  type TeamChatBootstrap,
  type TeamProfileInput,
  type ThreadEntry,
} from "../contract";
import {
  attachmentDownloadUrl,
  isInlineRasterMime,
  removeAttachmentBlob,
} from "./attachments";
import {
  computeShowSlackImportOffer,
  getLatestSlackImportStatus,
  isChannelAudienceLocked,
  listVisibleProfiles,
} from "./slack/helpers";
import { createSlackImportModule } from "./slack/routes";

interface ChannelRow {
  id: string;
  kind: "public" | "private" | "dm";
  slug: string | null;
  name: string | null;
  topic: string | null;
  dm_key: string | null;
  created_by: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

interface MessageRow {
  rowid: number;
  id: string;
  channel_id: string;
  seq: number;
  parent_message_id: string | null;
  broadcast_to_channel: number;
  author_user_id: string;
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
}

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

interface ProfileRow {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  role: "owner" | "member";
  updated_at: number;
  revoked_at: number | null;
}

export interface TeamChatPresenceRegistry {
  listOnlineUserIds(): string[];
}

function requireCaller(
  callerUser: ExperimentalPluginRpcCallerUser | null | undefined,
): ExperimentalPluginRpcCallerUser {
  if (!callerUser || !callerUser.userId) {
    throw new Error("Authentication required");
  }

  return callerUser;
}

function slugifyChannelName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);

  return slug.length > 0 ? slug : "channel";
}

function extractMentions(
  db: Database.Database,
  body: string,
): {
  mentionUserIds: string[];
  mentionsChannel: boolean;
} {
  const handles = new Set<string>();
  let mentionsChannel = false;

  const pattern = /(?:^|[\s(])@([a-zA-Z0-9._-]{1,48})/gu;

  for (const match of body.matchAll(pattern)) {
    const token = match[1]!.toLowerCase();

    if (token === "channel") {
      mentionsChannel = true;
    } else {
      handles.add(token);
    }
  }

  if (handles.size === 0) {
    return { mentionUserIds: [], mentionsChannel };
  }

  const profiles = db
    .prepare<[], { user_id: string; handle: string }>(
      `SELECT user_id, LOWER(handle) AS handle FROM team_profiles WHERE source = 'omnyo'`,
    )
    .all();

  const byHandle = new Map(profiles.map((p) => [p.handle, p.user_id]));
  const mentionUserIds: string[] = [];

  for (const handle of handles) {
    const uid = byHandle.get(handle);

    if (uid && !mentionUserIds.includes(uid)) {
      mentionUserIds.push(uid);
    }
  }

  return { mentionUserIds, mentionsChannel };
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/u)
    .map((part) => part.replace(/["*^():]/gu, "").trim())
    .filter((part) => part.length > 0);

  if (tokens.length === 0) return null;

  return tokens.map((token) => `"${token}"*`).join(" ");
}

function buildSnippet(body: string, query: string): string {
  const clean = body.replace(/\s+/gu, " ").trim();

  if (clean.length <= 160) return clean;
  const term = query.trim().toLowerCase().split(/\s+/u)[0] ?? "";
  const idx = term ? clean.toLowerCase().indexOf(term) : -1;

  if (idx === -1) return `${clean.slice(0, 157)}…`;
  const start = Math.max(0, idx - 50);
  const end = Math.min(clean.length, idx + 110);

  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export function registerTeamChatService(args: {
  api: PluginApi;
  db: Database.Database;
  dataDir: string;
  presence: TeamChatPresenceRegistry;
}): void {
  const { api, db, dataDir, presence } = args;
  let lastSyncedRosterFingerprint: string | null = null;
  const ensuredUserIds = new Set<string>();

  function buildRosterFingerprint(
    teamMembers: NonNullable<
      ReturnType<NonNullable<typeof api.experimental_team>["listMembers"]>
    >,
  ): string {
    return teamMembers
      .map(
        (member) =>
          `${member.userId}\u0000${member.handle}\u0000${member.displayName}\u0000${member.avatarUrl ?? ""}\u0000${member.role}`,
      )
      .sort()
      .join("\u0001");
  }

  function syncAuthoritativeProfiles(): boolean {
    const teamMembers = api.experimental_team?.listMembers();

    if (!teamMembers || teamMembers.length === 0) {
      return false;
    }

    const fingerprint = buildRosterFingerprint(teamMembers);

    if (fingerprint === lastSyncedRosterFingerprint) {
      return true;
    }

    const now = Date.now();
    const activeIds = new Set(teamMembers.map((member) => member.userId));

    const upsertStmt = db.prepare(
      `INSERT INTO team_profiles (user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'omnyo')
       ON CONFLICT(user_id) DO UPDATE SET
         handle = excluded.handle,
         display_name = excluded.display_name,
         avatar_url = excluded.avatar_url,
         role = excluded.role,
         updated_at = excluded.updated_at,
         revoked_at = NULL,
         source = 'omnyo'`,
    );

    const joinGeneralStmt = db.prepare(
      `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
       VALUES (?, ?, 0, 0, ?)`,
    );

    const tx = db.transaction(() => {
      for (const member of teamMembers) {
        const cleanHandle = member.handle.replace(/^@+/u, "").toLowerCase();
        upsertStmt.run(
          member.userId,
          cleanHandle || member.userId,
          member.displayName,
          member.avatarUrl ?? null,
          member.role,
          now,
        );
        joinGeneralStmt.run(GENERAL_CHANNEL_ID, member.userId, now);
      }

      const existingRows = db
        .prepare<[], { user_id: string; revoked_at: number | null }>(
          `SELECT user_id, revoked_at FROM team_profiles WHERE source = 'omnyo'`,
        )
        .all();

      for (const row of existingRows) {
        if (row.user_id !== "local-owner" && !activeIds.has(row.user_id)) {
          if (row.revoked_at === null) {
            db.prepare(
              `UPDATE team_profiles SET revoked_at = ?, updated_at = ? WHERE user_id = ?`,
            ).run(now, now, row.user_id);
          }

          db.prepare(
            `DELETE FROM channel_members
             WHERE user_id = ?
               AND channel_id IN (SELECT id FROM channels WHERE kind != 'dm')`,
          ).run(row.user_id);
        }
      }
    });

    tx();
    lastSyncedRosterFingerprint = fingerprint;
    ensuredUserIds.clear();

    for (const member of teamMembers) {
      ensuredUserIds.add(member.userId);
    }

    return true;
  }

  function ensureProfile(
    caller: ExperimentalPluginRpcCallerUser,
    override?: { displayName?: string; handle?: string },
  ): void {
    const authoritative = syncAuthoritativeProfiles();

    if (
      authoritative &&
      !override?.displayName &&
      !override?.handle &&
      ensuredUserIds.has(caller.userId)
    ) {
      return;
    }

    const now = Date.now();

    const existing = db
      .prepare<[string], ProfileRow>(
        `SELECT * FROM team_profiles WHERE user_id = ? LIMIT 1`,
      )
      .get(caller.userId);

    if (!existing) {
      const displayName =
        (!authoritative ? override?.displayName?.trim() : undefined) ||
        (caller.role === "owner" ? "Owner" : caller.userId);

      const handle =
        (!authoritative
          ? override?.handle?.trim().replace(/^@+/u, "").toLowerCase()
          : undefined) ||
        (caller.role === "owner" ? "owner" : caller.userId.slice(0, 20));

      db.prepare(
        `INSERT OR IGNORE INTO team_profiles (
          user_id, handle, display_name, avatar_url, role, updated_at
        ) VALUES (?, ?, ?, NULL, ?, ?)`,
      ).run(caller.userId, handle, displayName, caller.role, now);
    } else if (!authoritative && (override?.displayName || override?.handle)) {
      db.prepare(
        `UPDATE team_profiles
         SET display_name = COALESCE(?, display_name),
             handle = COALESCE(?, handle),
             updated_at = ?
         WHERE user_id = ?`,
      ).run(
        override.displayName?.trim() ?? null,
        override.handle?.trim().replace(/^@+/u, "").toLowerCase() ?? null,
        now,
        caller.userId,
      );
    }

    db.prepare(
      `INSERT OR IGNORE INTO channel_members (
        channel_id, user_id, muted, last_read_seq, joined_at
      ) VALUES (?, ?, 0, 0, ?)`,
    ).run(GENERAL_CHANNEL_ID, caller.userId, now);

    if (authoritative) {
      ensuredUserIds.add(caller.userId);
    }
  }

  function upsertProfiles(profiles: readonly TeamProfileInput[]): void {
    lastSyncedRosterFingerprint = null;
    ensuredUserIds.clear();
    const now = Date.now();

    const upsertProfileStmt = db.prepare(
      `INSERT INTO team_profiles (user_id, handle, display_name, avatar_url, role, updated_at, revoked_at, source)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'omnyo')
       ON CONFLICT(user_id) DO UPDATE SET
         handle = excluded.handle,
         display_name = excluded.display_name,
         avatar_url = excluded.avatar_url,
         role = excluded.role,
         updated_at = excluded.updated_at,
         revoked_at = NULL,
         source = 'omnyo'`,
    );

    const joinGeneralStmt = db.prepare(
      `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
       VALUES (?, ?, 0, 0, ?)`,
    );

    const tx = db.transaction(() => {
      for (const p of profiles) {
        const cleanHandle = p.handle.replace(/^@+/u, "").toLowerCase();
        upsertProfileStmt.run(
          p.userId,
          cleanHandle || p.userId,
          p.displayName,
          p.avatarUrl ?? null,
          p.role ?? "member",
          now,
        );
        joinGeneralStmt.run(GENERAL_CHANNEL_ID, p.userId, now);
      }
    });

    tx();
  }

  function getChannelMemberIds(channelId: string): string[] {
    return db
      .prepare<[string], { user_id: string }>(
        `SELECT user_id FROM channel_members WHERE channel_id = ?`,
      )
      .all(channelId)
      .map((r) => r.user_id);
  }

  function getAllProfileUserIds(): string[] {
    return db
      .prepare<[], { user_id: string }>(
        `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
      )
      .all()
      .map((r) => r.user_id);
  }

  function requireChannel(channelId: string): ChannelRow {
    const channel = db
      .prepare<[string], ChannelRow>(
        `SELECT * FROM channels WHERE id = ? LIMIT 1`,
      )
      .get(channelId);

    if (!channel) {
      throw new Error(`Channel "${channelId}" not found`);
    }

    return channel;
  }

  function isChannelMember(channelId: string, userId: string): boolean {
    return (
      db
        .prepare<[string, string], { ok: number }>(
          `SELECT 1 AS ok FROM channel_members WHERE channel_id = ? AND user_id = ? LIMIT 1`,
        )
        .get(channelId, userId) !== undefined
    );
  }

  function requireChannelMember(channelId: string, userId: string): ChannelRow {
    const channel = requireChannel(channelId);

    if (!isChannelMember(channelId, userId)) {
      throw new Error("You do not have access to this channel");
    }

    return channel;
  }

  function hydrateChannel(
    channel: ChannelRow,
    viewerUserId: string,
  ): ChannelSummary {
    const members = db
      .prepare<
        [string],
        { user_id: string; muted: number; last_read_seq: number }
      >(
        `SELECT user_id, muted, last_read_seq FROM channel_members WHERE channel_id = ?`,
      )
      .all(channel.id);

    const viewerMember = members.find((m) => m.user_id === viewerUserId);
    const lastReadSeq = viewerMember?.last_read_seq ?? 0;

    const latestRow = db
      .prepare<[string], { max_seq: number | null }>(
        `SELECT MAX(seq) AS max_seq FROM messages WHERE channel_id = ? AND (parent_message_id IS NULL OR broadcast_to_channel = 1)`,
      )
      .get(channel.id);

    const latestSeq = latestRow?.max_seq ?? 0;

    let unreadCount = 0;
    let mentionUnreadCount = 0;

    if (viewerMember) {
      const unreadRow = db
        .prepare<[string, number, string], { cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM messages
           WHERE channel_id = ?
             AND seq > ?
             AND author_user_id != ?
             AND deleted_at IS NULL
             AND (parent_message_id IS NULL OR broadcast_to_channel = 1)`,
        )
        .get(channel.id, lastReadSeq, viewerUserId);

      unreadCount = unreadRow?.cnt ?? 0;

      if (channel.kind === "dm") {
        mentionUnreadCount = unreadCount;
      } else {
        const mentionRow = db
          .prepare<[string, number, string, string], { cnt: number }>(
            `SELECT COUNT(DISTINCT m.id) AS cnt
             FROM messages m
             JOIN message_mentions mm ON mm.message_id = m.id
             WHERE m.channel_id = ?
               AND m.seq > ?
               AND m.author_user_id != ?
               AND m.deleted_at IS NULL
               AND (
                 (mm.target_kind = 'user' AND mm.target_id = ?)
                 OR mm.target_kind = 'channel'
               )`,
          )
          .get(channel.id, lastReadSeq, viewerUserId, viewerUserId);

        mentionUnreadCount = mentionRow?.cnt ?? 0;
      }
    }

    const dmPeerUserId =
      channel.kind === "dm"
        ? (members.find((m) => m.user_id !== viewerUserId)?.user_id ??
          viewerUserId)
        : null;

    return {
      id: channel.id,
      kind: channel.kind,
      slug: channel.slug,
      name: channel.name,
      topic: channel.topic,
      createdBy: channel.created_by,
      createdAt: channel.created_at,
      updatedAt: channel.updated_at,
      archivedAt: channel.archived_at,
      isMember: viewerMember !== undefined,
      muted: viewerMember?.muted === 1,
      lastReadSeq,
      latestSeq,
      unreadCount,
      mentionUnreadCount,
      dmPeerUserId,
      memberUserIds: members.map((m) => m.user_id),
      audienceLocked: isChannelAudienceLocked(db, channel.id),
    };
  }

  function hydrateMessages(
    rows: readonly MessageRow[],
    viewerUserId: string,
  ): MessageSummary[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => "?").join(",");

    const reactionRows = db
      .prepare<
        string[],
        { message_id: string; user_id: string; emoji: string }
      >(
        `SELECT message_id, user_id, emoji FROM message_reactions WHERE message_id IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...ids);

    const attachmentRows = db
      .prepare<string[], AttachmentRow>(
        `SELECT * FROM attachments WHERE message_id IN (${placeholders}) AND status = 'attached' ORDER BY created_at ASC`,
      )
      .all(...ids);

    const mentionRows = db
      .prepare<
        string[],
        { message_id: string; target_kind: string; target_id: string }
      >(
        `SELECT message_id, target_kind, target_id FROM message_mentions WHERE message_id IN (${placeholders})`,
      )
      .all(...ids);

    const replyStatsRows = db
      .prepare<
        string[],
        {
          parent_message_id: string;
          reply_count: number;
          latest_reply_at: number | null;
        }
      >(
        `SELECT parent_message_id, COUNT(*) AS reply_count, MAX(created_at) AS latest_reply_at
         FROM messages
         WHERE parent_message_id IN (${placeholders}) AND deleted_at IS NULL
         GROUP BY parent_message_id`,
      )
      .all(...ids);

    const replyParticipantRows = db
      .prepare<string[], { parent_message_id: string; author_user_id: string }>(
        `SELECT DISTINCT parent_message_id, author_user_id
         FROM messages
         WHERE parent_message_id IN (${placeholders}) AND deleted_at IS NULL
         ORDER BY created_at DESC`,
      )
      .all(...ids);

    const reactionsByMsg = new Map<string, ReactionSummary[]>();

    for (const r of reactionRows) {
      let list = reactionsByMsg.get(r.message_id);

      if (!list) {
        list = [];
        reactionsByMsg.set(r.message_id, list);
      }

      let group = list.find((item) => item.emoji === r.emoji);

      if (!group) {
        group = { emoji: r.emoji, count: 0, userIds: [], reactedByMe: false };
        list.push(group);
      }

      group.count += 1;
      group.userIds.push(r.user_id);

      if (r.user_id === viewerUserId) {
        group.reactedByMe = true;
      }
    }

    const attachmentsByMsg = new Map<string, AttachmentSummary[]>();

    for (const a of attachmentRows) {
      if (!a.message_id) continue;
      let list = attachmentsByMsg.get(a.message_id);

      if (!list) {
        list = [];
        attachmentsByMsg.set(a.message_id, list);
      }

      list.push({
        id: a.id,
        channelId: a.channel_id,
        messageId: a.message_id,
        uploaderUserId: a.uploader_user_id,
        status: a.status,
        fileName: a.file_name,
        mime: a.mime,
        sizeBytes: a.size_bytes,
        width: a.width,
        height: a.height,
        isImage: isInlineRasterMime(a.mime),
        downloadUrl: attachmentDownloadUrl(a.id),
      });
    }

    const mentionsByMsg = new Map<
      string,
      { userIds: string[]; mentionsChannel: boolean }
    >();

    for (const m of mentionRows) {
      let entry = mentionsByMsg.get(m.message_id);

      if (!entry) {
        entry = { userIds: [], mentionsChannel: false };
        mentionsByMsg.set(m.message_id, entry);
      }

      if (m.target_kind === "channel") {
        entry.mentionsChannel = true;
      } else if (!entry.userIds.includes(m.target_id)) {
        entry.userIds.push(m.target_id);
      }
    }

    const replyStatsByRoot = new Map(
      replyStatsRows.map((row) => [row.parent_message_id, row]),
    );

    const replyParticipantsByRoot = new Map<string, string[]>();

    for (const row of replyParticipantRows) {
      let list = replyParticipantsByRoot.get(row.parent_message_id);

      if (!list) {
        list = [];
        replyParticipantsByRoot.set(row.parent_message_id, list);
      }

      if (list.length < 4 && !list.includes(row.author_user_id)) {
        list.push(row.author_user_id);
      }
    }

    return rows.map((row) => {
      const mentions = mentionsByMsg.get(row.id);
      const stats = replyStatsByRoot.get(row.id);

      return {
        id: row.id,
        channelId: row.channel_id,
        seq: row.seq,
        parentMessageId: row.parent_message_id,
        broadcastToChannel: row.broadcast_to_channel === 1,
        authorUserId: row.author_user_id,
        body: row.body,
        createdAt: row.created_at,
        editedAt: row.edited_at,
        deletedAt: row.deleted_at,
        reactions: reactionsByMsg.get(row.id) ?? [],
        attachments: attachmentsByMsg.get(row.id) ?? [],
        replyCount: stats?.reply_count ?? 0,
        latestReplyAt: stats?.latest_reply_at ?? null,
        replyParticipantUserIds: replyParticipantsByRoot.get(row.id) ?? [],
        mentionUserIds: mentions?.userIds ?? [],
        mentionsChannel: mentions?.mentionsChannel ?? false,
      };
    });
  }

  function listVisibleChannels(
    viewerUserId: string,
    includeArchived = false,
  ): ChannelSummary[] {
    const archiveClause = includeArchived ? "" : "AND c.archived_at IS NULL";

    const rows = db
      .prepare<[string], ChannelRow>(
        `SELECT c.*
         FROM channels c
         LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = ?
         WHERE (c.kind = 'public' OR cm.user_id IS NOT NULL)
           ${archiveClause}
         ORDER BY
           CASE c.kind WHEN 'public' THEN 0 WHEN 'private' THEN 1 ELSE 2 END,
           CASE WHEN c.id = '${GENERAL_CHANNEL_ID}' THEN 0 ELSE 1 END,
           LOWER(COALESCE(c.name, c.id)) ASC`,
      )
      .all(viewerUserId);

    return rows.map((row) => hydrateChannel(row, viewerUserId));
  }

  function computeThreadUnreadTotal(viewerUserId: string): number {
    const rows = db
      .prepare<
        [string, string, string, string, string, string],
        { unread_count: number }
      >(
        `SELECT COUNT(*) AS unread_count
         FROM messages r
         JOIN channel_members cm ON cm.channel_id = r.channel_id AND cm.user_id = ?
         JOIN messages root ON root.id = r.parent_message_id
         LEFT JOIN thread_reads tr ON tr.root_message_id = root.id AND tr.user_id = ?
         WHERE r.parent_message_id IS NOT NULL
           AND r.deleted_at IS NULL
           AND r.author_user_id != ?
           AND r.seq > COALESCE(tr.last_read_seq, 0)
           AND (
             root.author_user_id = ?
             OR EXISTS (
               SELECT 1 FROM messages myr
               WHERE myr.parent_message_id = root.id AND myr.author_user_id = ? AND myr.deleted_at IS NULL
             )
             OR EXISTS (
               SELECT 1 FROM message_mentions mm
               JOIN messages rm ON rm.id = mm.message_id
               WHERE (rm.id = root.id OR rm.parent_message_id = root.id)
                 AND mm.target_kind = 'user'
                 AND mm.target_id = ?
             )
           )`,
      )
      .get(
        viewerUserId,
        viewerUserId,
        viewerUserId,
        viewerUserId,
        viewerUserId,
        viewerUserId,
      );

    return rows?.unread_count ?? 0;
  }

  async function notifyChatPush(args: {
    channel: ChannelRow;
    message: MessageSummary;
    senderId: string;
    mentionUserIds: string[];
    mentionsChannel: boolean;
  }): Promise<void> {
    const recipientSet = new Set<string>();

    if (args.channel.kind === "dm") {
      for (const uid of getChannelMemberIds(args.channel.id)) {
        if (uid !== args.senderId) recipientSet.add(uid);
      }
    }

    if (args.mentionsChannel) {
      for (const uid of getChannelMemberIds(args.channel.id)) {
        if (uid !== args.senderId) recipientSet.add(uid);
      }
    }

    for (const uid of args.mentionUserIds) {
      if (uid !== args.senderId && isChannelMember(args.channel.id, uid)) {
        recipientSet.add(uid);
      }
    }

    if (args.message.parentMessageId) {
      const root = db
        .prepare<[string], { author_user_id: string }>(
          `SELECT author_user_id FROM messages WHERE id = ? LIMIT 1`,
        )
        .get(args.message.parentMessageId);

      if (root && root.author_user_id !== args.senderId) {
        recipientSet.add(root.author_user_id);
      }

      const repliers = db
        .prepare<[string], { author_user_id: string }>(
          `SELECT DISTINCT author_user_id FROM messages WHERE parent_message_id = ? AND deleted_at IS NULL`,
        )
        .all(args.message.parentMessageId);

      for (const replier of repliers) {
        if (replier.author_user_id !== args.senderId) {
          recipientSet.add(replier.author_user_id);
        }
      }
    }

    if (recipientSet.size === 0) return;

    const unmutedRows = db
      .prepare<[string], { user_id: string }>(
        `SELECT user_id FROM channel_members WHERE channel_id = ? AND muted = 0`,
      )
      .all(args.channel.id);

    const unmutedSet = new Set(unmutedRows.map((r) => r.user_id));

    const recipientUserIds = [...recipientSet].filter((uid) =>
      unmutedSet.has(uid),
    );

    if (recipientUserIds.length === 0) return;

    const senderProfile = db
      .prepare<[string], { display_name: string }>(
        `SELECT display_name FROM team_profiles WHERE user_id = ? LIMIT 1`,
      )
      .get(args.senderId);

    const senderName = senderProfile?.display_name ?? args.senderId;

    const channelTitle =
      args.channel.kind === "dm"
        ? `DM from ${senderName}`
        : `#${args.channel.name ?? "chat"}`;

    const routePath = args.message.parentMessageId
      ? `/plugins/${"team-chat"}/chat/c/${args.channel.id}/t/${args.message.parentMessageId}?msg=${encodeURIComponent(args.message.id)}`
      : `/plugins/${"team-chat"}/chat/c/${args.channel.id}?msg=${encodeURIComponent(args.message.id)}`;

    try {
      await api.sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "notifications.send",
        outputSchema: z.unknown(),
        input: {
          id: `team-chat:${args.message.id}`,
          title: `${senderName} in ${channelTitle}`,
          body:
            args.message.body.trim().slice(0, 180) ||
            (args.message.attachments.length > 0
              ? `Sent ${args.message.attachments.length} attachment(s)`
              : "New message"),
          recipientUserIds,
          routePath,
        },
      });
    } catch {}
  }

  const slackImportModule = createSlackImportModule({
    api,
    db,
    dataDir,
    syncAuthoritativeProfiles,
    invalidateProfileCache: () => {
      lastSyncedRosterFingerprint = null;
      ensuredUserIds.clear();
    },
  });

  api.rpc.register(teamChatRpcContract, {
    bootstrap: async (input, context): Promise<TeamChatBootstrap> => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller, {
        displayName: input?.displayName,
        handle: input?.handle,
      });

      if (
        (!api.experimental_team ||
          api.experimental_team.listMembers().length === 0) &&
        input?.profiles &&
        input.profiles.length > 0
      ) {
        upsertProfiles(input.profiles);
      }

      const channels = listVisibleChannels(caller.userId);
      const profiles = listVisibleProfiles(db, caller.userId, caller.role);
      const onlineUserIds = presence.listOnlineUserIds();

      const totalUnreadCount = channels.reduce(
        (sum, c) => sum + (c.muted ? 0 : c.unreadCount),
        0,
      );

      const mentionOrDmUnreadCount = channels.reduce(
        (sum, c) => sum + (c.muted ? 0 : c.mentionUnreadCount),
        0,
      );

      const totalThreadUnreadCount = computeThreadUnreadTotal(caller.userId);

      return {
        currentUserId: caller.userId,
        currentUserRole: caller.role,
        channels,
        profiles,
        onlineUserIds,
        totalUnreadCount,
        mentionOrDmUnreadCount,
        totalThreadUnreadCount,
        showSlackImportOffer: computeShowSlackImportOffer(db, caller.role),
        slackImportStatus:
          caller.role === "owner" ? getLatestSlackImportStatus(db) : "idle",
      };
    },

    "channels.list": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      return {
        channels: listVisibleChannels(
          caller.userId,
          input?.includeArchived ?? false,
        ),
      };
    },

    "channels.create": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const now = Date.now();
      const id = `ch_${randomUUID().replace(/-/gu, "")}`;
      const baseSlug = slugifyChannelName(input.name);

      const conflict = db
        .prepare<[string], { id: string }>(
          `SELECT id FROM channels WHERE kind != 'dm' AND archived_at IS NULL AND slug = ? LIMIT 1`,
        )
        .get(baseSlug);

      const slug = conflict ? `${baseSlug}-${id.slice(3, 7)}` : baseSlug;

      const requestedMembers = input.memberUserIds ?? [];

      for (const uid of requestedMembers) {
        const valid = db
          .prepare<[string], { user_id: string }>(
            `SELECT user_id FROM team_profiles
             WHERE user_id = ? AND source = 'omnyo' AND revoked_at IS NULL
             LIMIT 1`,
          )
          .get(uid);

        if (!valid) {
          throw new Error("Channels can only include active Omnyo teammates");
        }
      }

      const memberIds = new Set<string>([caller.userId, ...requestedMembers]);

      const tx = db.transaction(() => {
        db.prepare(
          `INSERT INTO channels (
            id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)`,
        ).run(
          id,
          input.kind,
          slug,
          input.name.trim(),
          input.topic?.trim() ?? null,
          caller.userId,
          now,
          now,
        );

        const joinStmt = db.prepare(
          `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
           VALUES (?, ?, 0, 0, ?)`,
        );

        for (const uid of memberIds) {
          joinStmt.run(id, uid, now);
        }
      });

      tx();

      const channel = hydrateChannel(requireChannel(id), caller.userId);

      const audience =
        input.kind === "public" ? getAllProfileUserIds() : [...memberIds];

      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: id },
        { userIds: audience },
      );

      return { channel };
    },

    "channels.update": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const existing = requireChannelMember(input.channelId, caller.userId);

      const now = Date.now();

      const nextSlug =
        input.name !== undefined && existing.kind !== "dm"
          ? slugifyChannelName(input.name)
          : existing.slug;

      if (input.name !== undefined || input.topic !== undefined) {
        if (existing.kind === "dm") {
          throw new Error("Cannot rename direct messages");
        }

        if (
          input.name !== undefined &&
          isChannelAudienceLocked(db, existing.id)
        ) {
          throw new Error("Cannot rename an imported Slack group DM");
        }

        db.prepare(
          `UPDATE channels SET name = COALESCE(?, name), slug = COALESCE(?, slug), topic = CASE WHEN ? THEN ? ELSE topic END, updated_at = ? WHERE id = ?`,
        ).run(
          input.name?.trim() ?? null,
          nextSlug,
          input.topic !== undefined ? 1 : 0,
          input.topic ?? null,
          now,
          existing.id,
        );
      }

      if (input.muted !== undefined) {
        db.prepare(
          `UPDATE channel_members SET muted = ? WHERE channel_id = ? AND user_id = ?`,
        ).run(input.muted ? 1 : 0, existing.id, caller.userId);
      }

      const channel = hydrateChannel(
        requireChannel(existing.id),
        caller.userId,
      );

      const audience =
        existing.kind === "public"
          ? getAllProfileUserIds()
          : getChannelMemberIds(existing.id);

      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: existing.id },
        { userIds: audience },
      );

      return { channel };
    },

    "channels.join": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const channel = requireChannel(input.channelId);

      if (channel.archived_at !== null) {
        throw new Error("Channel is archived");
      }

      if (
        channel.kind !== "public" &&
        !isChannelMember(channel.id, caller.userId)
      ) {
        throw new Error(
          "Only invited members can access private channels or DMs",
        );
      }

      db.prepare(
        `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
         VALUES (?, ?, 0, 0, ?)`,
      ).run(channel.id, caller.userId, Date.now());

      const updated = hydrateChannel(channel, caller.userId);
      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: channel.id },
        { userIds: getChannelMemberIds(channel.id) },
      );

      return { channel: updated };
    },

    "channels.leave": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const channel = requireChannel(input.channelId);

      if (channel.id === GENERAL_CHANNEL_ID) {
        throw new Error("Cannot leave #general");
      }

      if (channel.kind === "dm") {
        throw new Error("Cannot leave a direct message");
      }

      db.prepare(
        `DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?`,
      ).run(channel.id, caller.userId);

      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: channel.id },
        { userIds: [...getChannelMemberIds(channel.id), caller.userId] },
      );

      return { ok: true as const };
    },

    "channels.archive": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const channel = requireChannelMember(input.channelId, caller.userId);

      if (channel.id === GENERAL_CHANNEL_ID || channel.kind === "dm") {
        throw new Error("This conversation cannot be archived");
      }

      if (channel.created_by !== caller.userId && caller.role !== "owner") {
        throw new Error(
          "Only the channel creator or workspace owner can archive",
        );
      }

      db.prepare(
        `UPDATE channels SET archived_at = ?, updated_at = ? WHERE id = ?`,
      ).run(Date.now(), Date.now(), channel.id);

      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: channel.id },
        {
          userIds:
            channel.kind === "public"
              ? getAllProfileUserIds()
              : getChannelMemberIds(channel.id),
        },
      );

      return { ok: true as const };
    },

    "channels.openDm": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      if (
        (!api.experimental_team ||
          api.experimental_team.listMembers().length === 0) &&
        input.peerProfile
      ) {
        upsertProfiles([input.peerProfile]);
      }

      const peerProfile = db
        .prepare<[string], { revoked_at: number | null; source: string }>(
          `SELECT revoked_at, source FROM team_profiles WHERE user_id = ? LIMIT 1`,
        )
        .get(input.peerUserId);

      if (peerProfile && peerProfile.source !== "omnyo") {
        throw new Error(
          "Cannot open a direct message with an imported Slack placeholder before they join Omnyo",
        );
      }

      if (
        peerProfile?.revoked_at !== null &&
        peerProfile?.revoked_at !== undefined
      ) {
        throw new Error("Cannot message a removed team member");
      }

      const pair = [caller.userId, input.peerUserId].sort();
      const dmKey = pair.join("::");
      const now = Date.now();

      const existing = db
        .prepare<[string], ChannelRow>(
          `SELECT * FROM channels WHERE dm_key = ? LIMIT 1`,
        )
        .get(dmKey);

      let channelId: string;

      if (existing) {
        channelId = existing.id;
      } else {
        channelId = `dm_${randomUUID().replace(/-/gu, "")}`;

        const tx = db.transaction(() => {
          db.prepare(
            `INSERT INTO channels (
              id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
            ) VALUES (?, 'dm', NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
          ).run(channelId, dmKey, caller.userId, now, now);

          const joinStmt = db.prepare(
            `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
             VALUES (?, ?, 0, 0, ?)`,
          );

          joinStmt.run(channelId, caller.userId, now);
          joinStmt.run(channelId, input.peerUserId, now);
        });

        tx();

        api.realtime.publish(
          "chat",
          { type: "channel.updated", channelId },
          { userIds: pair },
        );
      }

      return {
        channel: hydrateChannel(requireChannel(channelId), caller.userId),
      };
    },

    "channels.inviteMember": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      if (
        (!api.experimental_team ||
          api.experimental_team.listMembers().length === 0) &&
        input.profile
      ) {
        upsertProfiles([input.profile]);
      }

      const targetProfile = db
        .prepare<[string], { revoked_at: number | null; source: string }>(
          `SELECT revoked_at, source FROM team_profiles WHERE user_id = ? LIMIT 1`,
        )
        .get(input.userId);

      if (targetProfile && targetProfile.source !== "omnyo") {
        throw new Error(
          "Cannot invite an imported Slack placeholder before they join Omnyo",
        );
      }

      if (
        targetProfile?.revoked_at !== null &&
        targetProfile?.revoked_at !== undefined
      ) {
        throw new Error("Cannot invite a removed team member");
      }

      const channel = requireChannel(input.channelId);

      if (channel.kind === "dm") {
        throw new Error("Cannot invite third members to a 1:1 DM");
      }

      if (isChannelAudienceLocked(db, channel.id)) {
        throw new Error("Cannot add members to an imported Slack group DM");
      }

      if (
        !isChannelMember(channel.id, caller.userId) &&
        caller.role !== "owner"
      ) {
        throw new Error("Only channel members or owner can invite teammates");
      }

      db.prepare(
        `INSERT OR IGNORE INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
         VALUES (?, ?, 0, 0, ?)`,
      ).run(channel.id, input.userId, Date.now());

      api.realtime.publish(
        "chat",
        { type: "channel.updated", channelId: channel.id },
        { userIds: getChannelMemberIds(channel.id) },
      );

      return { channel: hydrateChannel(channel, caller.userId) };
    },

    "messages.list": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const channel = requireChannelMember(input.channelId, caller.userId);
      const limit = input.limit ?? 50;

      const rows = input.beforeSeq
        ? db
            .prepare<[string, number, number], MessageRow>(
              `SELECT rowid, * FROM messages
               WHERE channel_id = ?
                 AND (parent_message_id IS NULL OR broadcast_to_channel = 1)
                 AND seq < ?
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(channel.id, input.beforeSeq, limit + 1)
        : db
            .prepare<[string, number], MessageRow>(
              `SELECT rowid, * FROM messages
               WHERE channel_id = ?
                 AND (parent_message_id IS NULL OR broadcast_to_channel = 1)
               ORDER BY seq DESC
               LIMIT ?`,
            )
            .all(channel.id, limit + 1);

      const hasMore = rows.length > limit;
      const sliced = rows.slice(0, limit).reverse();

      return {
        channel: hydrateChannel(channel, caller.userId),
        messages: hydrateMessages(sliced, caller.userId),
        hasMore,
      };
    },

    "messages.send": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const attachmentIds = input.attachmentIds ?? [];

      if (input.body.trim().length === 0 && attachmentIds.length === 0) {
        throw new Error("Message cannot be empty");
      }

      let createdRow!: MessageRow;
      let channelRow!: ChannelRow;
      let extracted!: ReturnType<typeof extractMentions>;

      const tx = db.transaction(() => {
        channelRow = requireChannelMember(input.channelId, caller.userId);

        if (channelRow.archived_at !== null) {
          throw new Error("Cannot send messages to an archived channel");
        }

        if (input.parentMessageId) {
          const root = db
            .prepare<[string], MessageRow>(
              `SELECT rowid, * FROM messages WHERE id = ? LIMIT 1`,
            )
            .get(input.parentMessageId);

          if (
            !root ||
            root.channel_id !== channelRow.id ||
            root.parent_message_id !== null ||
            root.deleted_at !== null
          ) {
            throw new Error(
              "Thread replies require a live root message in the same channel",
            );
          }
        }

        const maxSeqRow = db
          .prepare<[string], { next_seq: number }>(
            `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE channel_id = ?`,
          )
          .get(channelRow.id);

        const seq = maxSeqRow?.next_seq ?? 1;
        const messageId = `msg_${randomUUID().replace(/-/gu, "")}`;
        const now = Date.now();

        const broadcastToChannel =
          input.parentMessageId && input.broadcastToChannel ? 1 : 0;

        const info = db
          .prepare(
            `INSERT INTO messages (
              id, channel_id, seq, parent_message_id, broadcast_to_channel, author_user_id, body, created_at, edited_at, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
          )
          .run(
            messageId,
            channelRow.id,
            seq,
            input.parentMessageId ?? null,
            broadcastToChannel,
            caller.userId,
            input.body,
            now,
          );

        db.prepare(`INSERT INTO messages_fts (rowid, body) VALUES (?, ?)`).run(
          info.lastInsertRowid,
          input.body,
        );

        const claimStmt = db.prepare(
          `UPDATE attachments
           SET status = 'attached', message_id = ?
           WHERE id = ? AND uploader_user_id = ? AND channel_id = ? AND status = 'staged'`,
        );

        for (const attId of attachmentIds) {
          const claimed = claimStmt.run(
            messageId,
            attId,
            caller.userId,
            channelRow.id,
          );

          if (claimed.changes !== 1) {
            throw new Error(
              `Attachment "${attId}" is not staged for this user/channel`,
            );
          }
        }

        extracted = extractMentions(db, input.body);

        const mentionStmt = db.prepare(
          `INSERT OR IGNORE INTO message_mentions (message_id, target_kind, target_id) VALUES (?, ?, ?)`,
        );

        if (extracted.mentionsChannel) {
          mentionStmt.run(messageId, "channel", channelRow.id);
        }

        for (const targetUserId of extracted.mentionUserIds) {
          mentionStmt.run(messageId, "user", targetUserId);
        }

        if (!input.parentMessageId || broadcastToChannel === 1) {
          db.prepare(
            `UPDATE channel_members
             SET last_read_seq = MAX(last_read_seq, ?)
             WHERE channel_id = ? AND user_id = ?`,
          ).run(seq, channelRow.id, caller.userId);
        }

        if (input.parentMessageId) {
          db.prepare(
            `INSERT INTO thread_reads (user_id, root_message_id, last_read_seq, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id, root_message_id) DO UPDATE SET
               last_read_seq = MAX(thread_reads.last_read_seq, excluded.last_read_seq),
               updated_at = excluded.updated_at`,
          ).run(caller.userId, input.parentMessageId, seq, now);
        }

        createdRow = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE id = ?`,
          )
          .get(messageId)!;
      });

      tx.immediate();

      const [hydrated] = hydrateMessages([createdRow], caller.userId);

      if (!hydrated) {
        throw new Error("Failed to load sent message");
      }

      const memberIds = getChannelMemberIds(channelRow.id);
      api.realtime.publish(
        "chat",
        {
          type: "message.created",
          channelId: channelRow.id,
          parentMessageId: hydrated.parentMessageId,
          messageId: hydrated.id,
          seq: hydrated.seq,
        },
        { userIds: memberIds },
      );

      void notifyChatPush({
        channel: channelRow,
        message: hydrated,
        senderId: caller.userId,
        mentionUserIds: extracted.mentionUserIds,
        mentionsChannel: extracted.mentionsChannel,
      });

      return { message: hydrated };
    },

    "messages.edit": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      let updatedRow!: MessageRow;

      const tx = db.transaction(() => {
        const existing = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE id = ? LIMIT 1`,
          )
          .get(input.messageId);

        if (!existing || existing.deleted_at !== null) {
          throw new Error("Message not found");
        }

        requireChannelMember(existing.channel_id, caller.userId);

        if (existing.author_user_id !== caller.userId) {
          throw new Error("Only the author can edit a message");
        }

        const now = Date.now();
        db.prepare(
          `INSERT INTO messages_fts (messages_fts, rowid, body) VALUES ('delete', ?, ?)`,
        ).run(existing.rowid, existing.body);

        db.prepare(
          `UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND deleted_at IS NULL`,
        ).run(input.body, now, existing.id);

        db.prepare(`INSERT INTO messages_fts (rowid, body) VALUES (?, ?)`).run(
          existing.rowid,
          input.body,
        );

        db.prepare(`DELETE FROM message_mentions WHERE message_id = ?`).run(
          existing.id,
        );
        const extracted = extractMentions(db, input.body);

        const mentionStmt = db.prepare(
          `INSERT OR IGNORE INTO message_mentions (message_id, target_kind, target_id) VALUES (?, ?, ?)`,
        );

        if (extracted.mentionsChannel) {
          mentionStmt.run(existing.id, "channel", existing.channel_id);
        }

        for (const uid of extracted.mentionUserIds) {
          mentionStmt.run(existing.id, "user", uid);
        }

        updatedRow = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE id = ?`,
          )
          .get(existing.id)!;
      });

      tx.immediate();

      const [hydrated] = hydrateMessages([updatedRow], caller.userId);

      api.realtime.publish(
        "chat",
        {
          type: "message.updated",
          channelId: updatedRow.channel_id,
          parentMessageId: updatedRow.parent_message_id,
          messageId: updatedRow.id,
        },
        { userIds: getChannelMemberIds(updatedRow.channel_id) },
      );

      return { message: hydrated! };
    },

    "messages.delete": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      let tombstonedRow!: MessageRow;
      let attachmentsToDelete: AttachmentRow[] = [];

      const tx = db.transaction(() => {
        const existing = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE id = ? LIMIT 1`,
          )
          .get(input.messageId);

        if (!existing) {
          throw new Error("Message not found");
        }

        requireChannelMember(existing.channel_id, caller.userId);

        if (
          existing.author_user_id !== caller.userId &&
          caller.role !== "owner"
        ) {
          throw new Error("Only the author or workspace owner can delete");
        }

        attachmentsToDelete = db
          .prepare<[string], AttachmentRow>(
            `SELECT * FROM attachments WHERE message_id = ? AND status != 'deleted'`,
          )
          .all(existing.id);

        if (existing.deleted_at === null) {
          db.prepare(
            `INSERT INTO messages_fts (messages_fts, rowid, body) VALUES ('delete', ?, ?)`,
          ).run(existing.rowid, existing.body);

          db.prepare(
            `UPDATE messages SET deleted_at = ?, body = '' WHERE id = ?`,
          ).run(Date.now(), existing.id);

          db.prepare(`DELETE FROM message_mentions WHERE message_id = ?`).run(
            existing.id,
          );
          db.prepare(
            `UPDATE attachments SET status = 'deleted' WHERE message_id = ?`,
          ).run(existing.id);
        }

        tombstonedRow = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE id = ?`,
          )
          .get(existing.id)!;
      });

      tx.immediate();

      for (const att of attachmentsToDelete) {
        await removeAttachmentBlob({
          dataDir,
          blobPath: att.blob_path,
          attachmentId: att.id,
        });
      }

      const [hydrated] = hydrateMessages([tombstonedRow], caller.userId);

      api.realtime.publish(
        "chat",
        {
          type: "message.deleted",
          channelId: tombstonedRow.channel_id,
          parentMessageId: tombstonedRow.parent_message_id,
          messageId: tombstonedRow.id,
        },
        { userIds: getChannelMemberIds(tombstonedRow.channel_id) },
      );

      return { message: hydrated! };
    },

    "messages.getThread": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const rootRow = db
        .prepare<[string], MessageRow>(
          `SELECT rowid, * FROM messages WHERE id = ? LIMIT 1`,
        )
        .get(input.rootMessageId);

      if (!rootRow || rootRow.parent_message_id !== null) {
        throw new Error("Thread root not found");
      }

      const channel = requireChannelMember(rootRow.channel_id, caller.userId);

      const replyRows = db
        .prepare<[string], MessageRow>(
          `SELECT rowid, * FROM messages WHERE parent_message_id = ? ORDER BY seq ASC`,
        )
        .all(rootRow.id);

      const maxSeq = replyRows.reduce(
        (max, item) => Math.max(max, item.seq),
        rootRow.seq,
      );

      db.prepare(
        `INSERT INTO thread_reads (user_id, root_message_id, last_read_seq, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, root_message_id) DO UPDATE SET
           last_read_seq = MAX(thread_reads.last_read_seq, excluded.last_read_seq),
           updated_at = excluded.updated_at`,
      ).run(caller.userId, rootRow.id, maxSeq, Date.now());

      api.realtime.publish(
        "chat",
        {
          type: "read.updated",
          channelId: rootRow.channel_id,
          userId: caller.userId,
        },
        { userIds: [caller.userId] },
      );

      const hydrated = hydrateMessages([rootRow, ...replyRows], caller.userId);

      return {
        rootMessage: hydrated[0]!,
        replies: hydrated.slice(1),
        channelId: channel.id,
        channelName: channel.name ?? "Direct message",
        channelKind: channel.kind,
      };
    },

    "reactions.toggle": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const message = db
        .prepare<[string], MessageRow>(
          `SELECT rowid, * FROM messages WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
        )
        .get(input.messageId);

      if (!message) {
        throw new Error("Message not found");
      }

      requireChannelMember(message.channel_id, caller.userId);

      const existing = db
        .prepare<[string, string, string], { ok: number }>(
          `SELECT 1 AS ok FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ? LIMIT 1`,
        )
        .get(message.id, caller.userId, input.emoji);

      if (existing) {
        db.prepare(
          `DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?`,
        ).run(message.id, caller.userId, input.emoji);
      } else {
        db.prepare(
          `INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)`,
        ).run(message.id, caller.userId, input.emoji, Date.now());
      }

      const [hydrated] = hydrateMessages([message], caller.userId);

      api.realtime.publish(
        "chat",
        {
          type: "reaction.updated",
          channelId: message.channel_id,
          parentMessageId: message.parent_message_id,
          messageId: message.id,
        },
        { userIds: getChannelMemberIds(message.channel_id) },
      );

      return {
        messageId: message.id,
        channelId: message.channel_id,
        parentMessageId: message.parent_message_id,
        reactions: hydrated!.reactions,
      };
    },

    "reads.mark": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      requireChannelMember(input.channelId, caller.userId);

      db.prepare(
        `UPDATE channel_members
         SET last_read_seq = MAX(last_read_seq, ?)
         WHERE channel_id = ? AND user_id = ?`,
      ).run(input.seq, input.channelId, caller.userId);

      const row = db
        .prepare<[string, string], { last_read_seq: number }>(
          `SELECT last_read_seq FROM channel_members WHERE channel_id = ? AND user_id = ?`,
        )
        .get(input.channelId, caller.userId);

      api.realtime.publish(
        "chat",
        {
          type: "read.updated",
          channelId: input.channelId,
          userId: caller.userId,
        },
        { userIds: [caller.userId] },
      );

      return {
        channelId: input.channelId,
        lastReadSeq: row?.last_read_seq ?? input.seq,
      };
    },

    "threads.listMine": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);
      const limit = input?.limit ?? 40;

      const rootRows = db
        .prepare<
          [string, string, string, string, string, number],
          MessageRow & {
            channel_name: string | null;
            channel_kind: "public" | "private" | "dm";
            last_read_seq: number | null;
          }
        >(
          `SELECT root.rowid, root.*, c.name AS channel_name, c.kind AS channel_kind,
                  COALESCE(tr.last_read_seq, 0) AS last_read_seq
           FROM messages root
           JOIN channels c ON c.id = root.channel_id
           JOIN channel_members cm ON cm.channel_id = root.channel_id AND cm.user_id = ?
           LEFT JOIN thread_reads tr ON tr.root_message_id = root.id AND tr.user_id = ?
           WHERE root.parent_message_id IS NULL
             AND EXISTS (
               SELECT 1 FROM messages r WHERE r.parent_message_id = root.id AND r.deleted_at IS NULL
             )
             AND (
               root.author_user_id = ?
               OR EXISTS (
                 SELECT 1 FROM messages r2 WHERE r2.parent_message_id = root.id AND r2.author_user_id = ? AND r2.deleted_at IS NULL
               )
               OR EXISTS (
                 SELECT 1 FROM message_mentions mm
                 JOIN messages rm ON rm.id = mm.message_id
                 WHERE (rm.id = root.id OR rm.parent_message_id = root.id)
                   AND mm.target_kind = 'user' AND mm.target_id = ?
               )
             )
           ORDER BY (
             SELECT MAX(r3.created_at) FROM messages r3 WHERE r3.parent_message_id = root.id AND r3.deleted_at IS NULL
           ) DESC
           LIMIT ?`,
        )
        .all(
          caller.userId,
          caller.userId,
          caller.userId,
          caller.userId,
          caller.userId,
          limit,
        );

      const hydratedRoots = hydrateMessages(rootRows, caller.userId);

      const threads: ThreadEntry[] = rootRows.map((rootRow, index) => {
        const replyRows = db
          .prepare<[string], MessageRow>(
            `SELECT rowid, * FROM messages WHERE parent_message_id = ? ORDER BY seq ASC`,
          )
          .all(rootRow.id);

        const replies = hydrateMessages(replyRows, caller.userId);
        const readSeq = rootRow.last_read_seq ?? 0;

        const latestReplySeq = replies.reduce(
          (max, item) => Math.max(max, item.seq),
          0,
        );

        const unreadCount = replies.filter(
          (reply) =>
            reply.deletedAt === null &&
            reply.seq > readSeq &&
            reply.authorUserId !== caller.userId,
        ).length;

        return {
          rootMessage: hydratedRoots[index]!,
          channelId: rootRow.channel_id,
          channelName: rootRow.channel_name ?? "Direct message",
          channelKind: rootRow.channel_kind,
          lastReadSeq: readSeq,
          latestReplySeq,
          unreadCount,
          replies,
        };
      });

      const totalThreadUnreadCount = computeThreadUnreadTotal(caller.userId);

      return { threads, totalThreadUnreadCount };
    },

    "threads.markRead": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const root = db
        .prepare<[string], MessageRow>(
          `SELECT rowid, * FROM messages WHERE id = ? AND parent_message_id IS NULL LIMIT 1`,
        )
        .get(input.rootMessageId);

      if (!root) {
        throw new Error("Thread root not found");
      }

      requireChannelMember(root.channel_id, caller.userId);

      db.prepare(
        `INSERT INTO thread_reads (user_id, root_message_id, last_read_seq, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, root_message_id) DO UPDATE SET
           last_read_seq = MAX(thread_reads.last_read_seq, excluded.last_read_seq),
           updated_at = excluded.updated_at`,
      ).run(caller.userId, root.id, input.lastReadSeq, Date.now());

      const row = db
        .prepare<[string, string], { last_read_seq: number }>(
          `SELECT last_read_seq FROM thread_reads WHERE user_id = ? AND root_message_id = ?`,
        )
        .get(caller.userId, root.id);

      api.realtime.publish(
        "chat",
        {
          type: "read.updated",
          channelId: root.channel_id,
          userId: caller.userId,
        },
        { userIds: [caller.userId] },
      );

      return {
        rootMessageId: root.id,
        lastReadSeq: row?.last_read_seq ?? input.lastReadSeq,
      };
    },

    "search.messages": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const matchQuery = buildFtsQuery(input.query);

      if (!matchQuery) return { results: [] };

      if (input.channelId) {
        requireChannelMember(input.channelId, caller.userId);
      }

      const limit = input.limit ?? 25;

      const rows = input.channelId
        ? db
            .prepare<
              [string, string, string, number],
              MessageRow & {
                channel_name: string | null;
                channel_kind: "public" | "private" | "dm";
              }
            >(
              `SELECT m.rowid, m.*, c.name AS channel_name, c.kind AS channel_kind
               FROM messages_fts
               JOIN messages m ON m.rowid = messages_fts.rowid
               JOIN channels c ON c.id = m.channel_id
               JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = ?
               WHERE messages_fts MATCH ?
                 AND m.channel_id = ?
                 AND m.deleted_at IS NULL
                 AND c.archived_at IS NULL
               ORDER BY m.created_at DESC
               LIMIT ?`,
            )
            .all(caller.userId, matchQuery, input.channelId, limit)
        : db
            .prepare<
              [string, string, number],
              MessageRow & {
                channel_name: string | null;
                channel_kind: "public" | "private" | "dm";
              }
            >(
              `SELECT m.rowid, m.*, c.name AS channel_name, c.kind AS channel_kind
               FROM messages_fts
               JOIN messages m ON m.rowid = messages_fts.rowid
               JOIN channels c ON c.id = m.channel_id
               JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = ?
               WHERE messages_fts MATCH ?
                 AND m.deleted_at IS NULL
                 AND c.archived_at IS NULL
               ORDER BY m.created_at DESC
               LIMIT ?`,
            )
            .all(caller.userId, matchQuery, limit);

      const hydrated = hydrateMessages(rows, caller.userId);

      const results: SearchResultItem[] = rows.map((row, idx) => ({
        message: hydrated[idx]!,
        channelName: row.channel_name ?? "Direct message",
        channelKind: row.channel_kind,
        snippet: buildSnippet(row.body, input.query),
      }));

      return { results };
    },

    "attachments.delete": async (input, context) => {
      const caller = requireCaller(context.experimental_callerUser);
      ensureProfile(caller);

      const att = db
        .prepare<[string], AttachmentRow>(
          `SELECT * FROM attachments WHERE id = ? AND status != 'deleted' LIMIT 1`,
        )
        .get(input.attachmentId);

      if (!att) {
        throw new Error("Attachment not found");
      }

      if (att.uploader_user_id !== caller.userId && caller.role !== "owner") {
        throw new Error("Forbidden");
      }

      db.prepare(`UPDATE attachments SET status = 'deleted' WHERE id = ?`).run(
        att.id,
      );
      await removeAttachmentBlob({
        dataDir,
        blobPath: att.blob_path,
        attachmentId: att.id,
      });

      return { ok: true as const };
    },

    "members.prune": async (input, context) => {
      if (
        context.experimental_caller.kind !== "plugin" ||
        context.experimental_caller.pluginId !== "__omnyo_core_team__"
      ) {
        throw new Error("Forbidden");
      }

      const now = Date.now();

      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE team_profiles SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE user_id = ?`,
        ).run(now, now, input.userId);

        db.prepare(
          `DELETE FROM channel_members
           WHERE user_id = ?
             AND channel_id IN (SELECT id FROM channels WHERE kind != 'dm')`,
        ).run(input.userId);
      });

      tx();
      lastSyncedRosterFingerprint = null;
      ensuredUserIds.delete(input.userId);

      api.realtime.publish(
        "chat",
        { type: "channel.updated" },
        { userIds: getAllProfileUserIds() },
      );

      return { ok: true as const };
    },

    ...slackImportModule.rpcHandlers,
  });
}
