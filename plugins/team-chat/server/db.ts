import type { PluginApi } from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { GENERAL_CHANNEL_ID } from "../contract";
import { prepareCached } from "./stmt-cache";

export const TEAM_CHAT_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS team_profiles (
    user_id TEXT PRIMARY KEY,
    handle TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    role TEXT NOT NULL DEFAULT 'member',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('public', 'private', 'dm')),
    slug TEXT,
    name TEXT,
    topic TEXT,
    dm_key TEXT UNIQUE,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    archived_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS channel_members (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    muted INTEGER NOT NULL DEFAULT 0,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    parent_message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    broadcast_to_channel INTEGER NOT NULL DEFAULT 0,
    author_user_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted_at INTEGER,
    UNIQUE (channel_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS messages_channel_parent_seq_idx
    ON messages (channel_id, parent_message_id, seq)`,
  `CREATE TABLE IF NOT EXISTS thread_reads (
    user_id TEXT NOT NULL,
    root_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    last_read_seq INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, root_message_id)
  )`,
  `CREATE TABLE IF NOT EXISTS message_reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  )`,
  `CREATE TABLE IF NOT EXISTS message_mentions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    target_kind TEXT NOT NULL CHECK(target_kind IN ('user', 'channel')),
    target_id TEXT NOT NULL,
    PRIMARY KEY (message_id, target_kind, target_id)
  )`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    uploader_user_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('uploading', 'staged', 'attached', 'deleted')),
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    blob_path TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS attachments_status_created_idx
    ON attachments (status, created_at)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts
    USING fts5(body, content='messages', content_rowid='rowid')`,
  `ALTER TABLE team_profiles ADD COLUMN revoked_at INTEGER`,
  `CREATE INDEX IF NOT EXISTS messages_parent_deleted_created_idx
    ON messages (parent_message_id, deleted_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS attachments_message_status_idx
    ON attachments (message_id, status)`,
  `ALTER TABLE team_profiles ADD COLUMN source TEXT NOT NULL DEFAULT 'omnyo'`,
  `CREATE TABLE IF NOT EXISTS slack_import_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('uploaded', 'scanned', 'running', 'completed', 'failed', 'cancelled')),
    upload_id TEXT NOT NULL,
    zip_path TEXT NOT NULL,
    slack_team_id TEXT,
    slack_team_name TEXT,
    export_scope TEXT,
    per_file_cap_bytes INTEGER NOT NULL,
    total_budget_bytes INTEGER NOT NULL,
    summary_json TEXT,
    progress_json TEXT,
    error_message TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS slack_identity_map (
    slack_team_id TEXT NOT NULL,
    slack_user_id TEXT NOT NULL,
    team_chat_user_id TEXT NOT NULL,
    slack_username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT,
    avatar_url TEXT,
    is_bot INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    is_external INTEGER NOT NULL DEFAULT 0,
    invite_id TEXT,
    expected_github_login TEXT,
    claim_state TEXT NOT NULL DEFAULT 'unclaimed' CHECK(claim_state IN ('unclaimed', 'public_only', 'verified')),
    claimed_user_id TEXT,
    channel_count INTEGER NOT NULL DEFAULT 0,
    private_channel_count INTEGER NOT NULL DEFAULT 0,
    dm_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (slack_team_id, slack_user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS slack_identity_invite_idx
    ON slack_identity_map (invite_id)`,
  `CREATE TABLE IF NOT EXISTS slack_channel_map (
    slack_team_id TEXT NOT NULL,
    slack_channel_id TEXT NOT NULL,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    slack_kind TEXT NOT NULL CHECK(slack_kind IN ('public', 'private', 'dm', 'mpim')),
    audience_locked INTEGER NOT NULL DEFAULT 0,
    last_imported_ts TEXT,
    history_complete INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (slack_team_id, slack_channel_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS slack_channel_map_channel_idx
    ON slack_channel_map (channel_id)`,
  `CREATE TABLE IF NOT EXISTS slack_message_map (
    slack_team_id TEXT NOT NULL,
    slack_channel_id TEXT NOT NULL,
    slack_ts TEXT NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    PRIMARY KEY (slack_team_id, slack_channel_id, slack_ts)
  )`,
  `CREATE TABLE IF NOT EXISTS slack_skipped_files (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES slack_import_jobs(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    message_id TEXT,
    slack_file_id TEXT,
    file_name TEXT NOT NULL,
    size_bytes INTEGER,
    reason TEXT NOT NULL,
    slack_permalink TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS slack_import_file_stage (
    att_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES slack_import_jobs(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    uploader_user_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    temp_rel_path TEXT NOT NULL,
    blob_rel_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('downloading', 'staged', 'committed')),
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS slack_import_prefs (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `ALTER TABLE channels ADD COLUMN description TEXT`,
  `ALTER TABLE channels ADD COLUMN is_group_dm INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE team_profiles ADD COLUMN title TEXT`,
  `ALTER TABLE team_profiles ADD COLUMN status_text TEXT`,
  `ALTER TABLE team_profiles ADD COLUMN status_emoji TEXT`,
  `ALTER TABLE team_profiles ADD COLUMN timezone TEXT`,
  `CREATE TABLE IF NOT EXISTS channel_pins (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by TEXT NOT NULL,
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS channel_pins_channel_pinned_idx
    ON channel_pins (channel_id, pinned_at DESC)`,
  `CREATE TABLE IF NOT EXISTS channel_bookmarks (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    emoji TEXT,
    kind TEXT NOT NULL DEFAULT 'link' CHECK(kind IN ('link', 'canvas', 'list')),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS channel_bookmarks_channel_idx
    ON channel_bookmarks (channel_id, sort_order ASC, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS user_groups (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_group_members (
    group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS custom_emojis (
    name TEXT PRIMARY KEY,
    blob_path TEXT NOT NULL,
    mime TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS slack_usergroup_map (
    slack_team_id TEXT NOT NULL,
    slack_group_id TEXT NOT NULL,
    group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
    PRIMARY KEY (slack_team_id, slack_group_id)
  )`,
  `CREATE INDEX IF NOT EXISTS channel_members_user_channel_idx
    ON channel_members (user_id, channel_id)`,
  `CREATE INDEX IF NOT EXISTS messages_channel_timeline_seq_idx
    ON messages (channel_id, seq DESC)
    WHERE parent_message_id IS NULL OR broadcast_to_channel = 1`,
  `CREATE INDEX IF NOT EXISTS messages_channel_unread_idx
    ON messages (channel_id, seq, author_user_id)
    WHERE deleted_at IS NULL AND (parent_message_id IS NULL OR broadcast_to_channel = 1)`,
  `CREATE INDEX IF NOT EXISTS messages_parent_seq_idx
    ON messages (parent_message_id, seq)
    WHERE parent_message_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS messages_parent_live_author_idx
    ON messages (parent_message_id, author_user_id, created_at)
    WHERE parent_message_id IS NOT NULL AND deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS messages_author_channel_idx
    ON messages (author_user_id, channel_id)`,
  `CREATE INDEX IF NOT EXISTS messages_author_parent_idx
    ON messages (author_user_id, parent_message_id, deleted_at, id)`,
  `CREATE INDEX IF NOT EXISTS messages_channel_author_idx
    ON messages (channel_id, author_user_id)`,
  `CREATE INDEX IF NOT EXISTS message_mentions_target_msg_idx
    ON message_mentions (target_kind, target_id, message_id)`,
  `CREATE INDEX IF NOT EXISTS message_reactions_msg_created_idx
    ON message_reactions (message_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS slack_identity_team_chat_user_idx
    ON slack_identity_map (team_chat_user_id)`,
  `CREATE INDEX IF NOT EXISTS channel_pins_message_idx
    ON channel_pins (message_id)`,
  `CREATE INDEX IF NOT EXISTS attachments_status_filename_idx
    ON attachments (status, file_name)
    WHERE status = 'attached'`,
  `CREATE INDEX IF NOT EXISTS team_profiles_source_revoked_idx
    ON team_profiles (source, revoked_at, user_id)`,
  `ALTER TABLE channels ADD COLUMN project_id TEXT`,
  `CREATE TABLE IF NOT EXISTS message_read_marks (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES team_profiles(user_id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  )`,
  `ALTER TABLE team_profiles ADD COLUMN membership_generation INTEGER`,
  `ALTER TABLE channels ADD COLUMN bot_generation INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE channel_members ADD COLUMN bot_epoch TEXT`,
  `UPDATE channel_members SET bot_epoch=lower(hex(randomblob(16)))`,
  `CREATE TRIGGER bot_join_epoch AFTER INSERT ON channel_members BEGIN
    UPDATE channel_members SET bot_epoch=lower(hex(randomblob(16)))
      WHERE channel_id=NEW.channel_id AND user_id=NEW.user_id;
  END`,
  `CREATE TABLE team_bot_withdrawals (
    id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, generation INTEGER NOT NULL,
    member_id TEXT, epoch TEXT, requested_at INTEGER NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('prepared','detached','done'))
  )`,
  `CREATE INDEX team_bot_pending ON team_bot_withdrawals(channel_id,member_id) WHERE phase='prepared'`,
  `ALTER TABLE messages ADD COLUMN bot_handle TEXT`,
  `CREATE TABLE team_bot_requests (
    id TEXT PRIMARY KEY, member_id TEXT NOT NULL, review_id TEXT NOT NULL,
    grant_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    question_id TEXT UNIQUE REFERENCES messages(id),
    source_id TEXT REFERENCES messages(id), source_digest TEXT,
    UNIQUE (member_id,review_id)
  )`,
  `CREATE INDEX team_bot_history ON team_bot_requests(grant_id,revision,member_id)`,
  `CREATE TABLE team_bot_replies (
    request_id TEXT PRIMARY KEY REFERENCES team_bot_requests(id),
    answer_revision TEXT NOT NULL, excerpt TEXT NOT NULL, review_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('pending','declined','posted')),
    message_id TEXT UNIQUE REFERENCES messages(id), decided_by TEXT, decided_at INTEGER
  )`,
];

export function openTeamChatDatabase(api: PluginApi): Database.Database {
  const db = api.storage.database();

  db.pragma("foreign_keys = ON");

  try {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("temp_store = MEMORY");
    db.pragma("cache_size = -32768");
    db.pragma("mmap_size = 268435456");
    db.pragma("busy_timeout = 5000");
  } catch {}

  api.storage.migrate(db, TEAM_CHAT_MIGRATIONS);

  const now = Date.now();
  prepareCached(
    db,
    `INSERT OR IGNORE INTO channels (
      id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
    ) VALUES (?, 'public', 'general', 'general', ?, NULL, 'local-owner', ?, ?, NULL)`,
  ).run(GENERAL_CHANNEL_ID, "Team-wide announcements and daily chat", now, now);

  prepareCached(
    db,
    `INSERT OR IGNORE INTO team_profiles (
      user_id, handle, display_name, avatar_url, role, updated_at
    ) VALUES ('local-owner', 'owner', 'Owner', NULL, 'owner', ?)`,
  ).run(now);

  prepareCached(
    db,
    `INSERT OR IGNORE INTO channel_members (
      channel_id, user_id, muted, last_read_seq, joined_at
    ) VALUES (?, 'local-owner', 0, 0, ?)`,
  ).run(GENERAL_CHANNEL_ID, now);

  return db;
}
