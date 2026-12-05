import type { TeamChatRole } from "../../contract-shared";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  SlackClaimState,
  TeamProfile,
  TeamProfileSource,
} from "../../contract";
import { prepareCached } from "../stmt-cache";

export interface ExtendedProfileRow {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  role: TeamChatRole;
  updated_at: number;
  revoked_at: number | null;
  source: TeamProfileSource;
  claim_state: SlackClaimState | null;
  claimed_user_id: string | null;
  claimed_display_name: string | null;
  claimed_handle: string | null;
  title: string | null;
  status_text: string | null;
  status_emoji: string | null;
  timezone: string | null;
}

export function isChannelAudienceLocked(
  db: Database.Database,
  channelId: string,
): boolean {
  const row = prepareCached<[string], { audience_locked: number }>(
    db,
    `SELECT audience_locked FROM slack_channel_map WHERE channel_id = ? LIMIT 1`,
  ).get(channelId);

  return row?.audience_locked === 1;
}

export function canViewerSeeProfile(
  db: Database.Database,
  viewerUserId: string,
  viewerRole: TeamChatRole,
  profileUserId: string,
): boolean {
  const row = prepareCached<[string], { source: string }>(
    db,
    `SELECT source FROM team_profiles WHERE user_id = ? LIMIT 1`,
  ).get(profileUserId);

  if (!row) return false;

  if (row.source === "omnyo" || viewerRole === "owner") {
    return true;
  }

  const shared = prepareCached<[string, string, string, string], { ok: number }>(
    db,
    `SELECT 1 AS ok
     FROM channel_members cm_viewer
     WHERE cm_viewer.user_id = ?
       AND (
         EXISTS (
           SELECT 1 FROM channel_members cm_target
           WHERE cm_target.channel_id = cm_viewer.channel_id AND cm_target.user_id = ?
         )
         OR EXISTS (
           SELECT 1 FROM messages m
           WHERE m.channel_id = cm_viewer.channel_id AND m.author_user_id = ?
         )
         OR EXISTS (
           SELECT 1 FROM message_mentions mm
           JOIN messages m ON m.id = mm.message_id
           WHERE m.channel_id = cm_viewer.channel_id AND mm.target_kind = 'user' AND mm.target_id = ?
         )
       )
     LIMIT 1`,
  ).get(viewerUserId, profileUserId, profileUserId, profileUserId);

  return shared !== undefined;
}

export function listVisibleProfiles(
  db: Database.Database,
  viewerUserId: string,
  viewerRole: TeamChatRole,
): TeamProfile[] {
  const rows = prepareCached<[], ExtendedProfileRow>(
    db,
    `SELECT tp.user_id, tp.handle, tp.display_name, tp.avatar_url, tp.role,
            tp.updated_at, tp.revoked_at, tp.source,
            tp.title, tp.status_text, tp.status_emoji, tp.timezone,
            sim.claim_state, sim.claimed_user_id,
            cp.display_name AS claimed_display_name,
            cp.handle AS claimed_handle
     FROM team_profiles tp
     LEFT JOIN slack_identity_map sim ON sim.team_chat_user_id = tp.user_id
     LEFT JOIN team_profiles cp ON cp.user_id = sim.claimed_user_id AND sim.claim_state = 'public_only'
     ORDER BY
       CASE WHEN tp.source = 'omnyo' AND tp.role = 'owner' THEN 0 WHEN tp.source = 'omnyo' THEN 1 ELSE 2 END,
       LOWER(tp.display_name) ASC`,
  ).all();

  let visibleExternalIds: Set<string> | null = null;

  if (viewerRole !== "owner" && rows.some((row) => row.source !== "omnyo")) {
    const visibleRows = prepareCached<[string, string, string], { uid: string }>(
      db,
      `SELECT cm_target.user_id AS uid
       FROM channel_members cm_viewer
       JOIN channel_members cm_target ON cm_target.channel_id = cm_viewer.channel_id
       WHERE cm_viewer.user_id = ?
       UNION
       SELECT m.author_user_id AS uid
       FROM channel_members cm_viewer
       JOIN messages m ON m.channel_id = cm_viewer.channel_id
       WHERE cm_viewer.user_id = ?
       UNION
       SELECT mm.target_id AS uid
       FROM message_mentions mm
       JOIN messages m ON m.id = mm.message_id
       JOIN channel_members cm_viewer ON cm_viewer.channel_id = m.channel_id AND cm_viewer.user_id = ?
       WHERE mm.target_kind = 'user'`,
    ).all(viewerUserId, viewerUserId, viewerUserId);

    visibleExternalIds = new Set(visibleRows.map((entry) => entry.uid));
  }

  const visible: TeamProfile[] = [];

  for (const row of rows) {
    if (
      row.source !== "omnyo" &&
      visibleExternalIds !== null &&
      !visibleExternalIds.has(row.user_id)
    ) {
      continue;
    }

    visible.push({
      userId: row.user_id,
      handle: row.handle,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      role: row.role,
      revokedAt: row.revoked_at ?? null,
      source: row.source,
      title: row.title ?? null,
      statusText: row.status_text ?? null,
      statusEmoji: row.status_emoji ?? null,
      timezone: row.timezone ?? null,
      ...(row.claim_state ? { claimState: row.claim_state } : {}),
      ...(row.claim_state === "public_only"
        ? {
            claimedDisplayName: row.claimed_display_name ?? null,
            claimedHandle: row.claimed_handle ?? null,
          }
        : {}),
    });
  }

  return visible;
}

export function computeShowSlackImportOffer(
  db: Database.Database,
  callerRole: TeamChatRole,
): boolean {
  if (callerRole !== "owner") {
    return false;
  }

  const dismissed = prepareCached<[], { value: string }>(
    db,
    `SELECT value FROM slack_import_prefs WHERE key = 'first_run_dismissed' LIMIT 1`,
  ).get();

  if (dismissed?.value === "1") {
    return false;
  }

  const hasJob = prepareCached<[], { ok: number }>(
    db,
    `SELECT 1 AS ok FROM slack_import_jobs LIMIT 1`,
  ).get();

  if (hasJob !== undefined) {
    return false;
  }

  const channelCount = prepareCached<[], { cnt: number }>(
    db,
    `SELECT COUNT(*) AS cnt FROM (SELECT 1 FROM channels WHERE archived_at IS NULL LIMIT 2)`,
  ).get();

  if ((channelCount?.cnt ?? 0) > 1) {
    return false;
  }

  const hasMessage = prepareCached<[], { ok: number }>(
    db,
    `SELECT 1 AS ok FROM messages LIMIT 1`,
  ).get();

  return hasMessage === undefined;
}

export function getLatestSlackImportStatus(
  db: Database.Database,
): "idle" | "scanned" | "running" | "completed" | "failed" | "cancelled" {
  const row = prepareCached<
    [],
    {
      status:
        | "uploaded"
        | "scanned"
        | "running"
        | "completed"
        | "failed"
        | "cancelled";
    }
  >(db, `SELECT status FROM slack_import_jobs ORDER BY created_at DESC LIMIT 1`).get();

  if (!row || row.status === "uploaded") {
    return "idle";
  }

  return row.status;
}

export function buildSlackImportAvatarUrl(avatarId: string): string {
  return `/api/v1/plugins/team-chat/http/slack-import/avatar?id=${encodeURIComponent(avatarId)}`;
}

export function buildCustomEmojiUrl(name: string): string {
  return `/api/v1/plugins/team-chat/http/custom-emoji?name=${encodeURIComponent(name)}`;
}

export function createPrefixedId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/gu, "")}`;
}

export function sanitizePathSegment(raw: string): string {
  const cleaned = raw.trim();

  if (!/^[a-zA-Z0-9_-]{4,80}$/u.test(cleaned)) {
    throw new Error("Invalid identifier");
  }

  return cleaned;
}
