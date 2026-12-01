import type { PluginApi } from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { GENERAL_CHANNEL_ID } from "../contract";

const TEAM_CHAT_MIGRATIONS: string[] = [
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
];

export function openTeamChatDatabase(api: PluginApi): Database.Database {
  const db = api.storage.database();

  db.pragma("foreign_keys = ON");
  api.storage.migrate(db, TEAM_CHAT_MIGRATIONS);

  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO channels (
      id, kind, slug, name, topic, dm_key, created_by, created_at, updated_at, archived_at
    ) VALUES (?, 'public', 'general', 'general', ?, NULL, 'local-owner', ?, ?, NULL)`,
  ).run(GENERAL_CHANNEL_ID, "Team-wide announcements and daily chat", now, now);

  db.prepare(
    `INSERT OR IGNORE INTO team_profiles (
      user_id, handle, display_name, avatar_url, role, updated_at
    ) VALUES ('local-owner', 'owner', 'Owner', NULL, 'owner', ?)`,
  ).run(now);

  db.prepare(
    `INSERT OR IGNORE INTO channel_members (
      channel_id, user_id, muted, last_read_seq, joined_at
    ) VALUES (?, 'local-owner', 0, 0, ?)`,
  ).run(GENERAL_CHANNEL_ID, now);

  return db;
}
