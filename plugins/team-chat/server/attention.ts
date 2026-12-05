import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { TeamAttentionItem } from "../contract-shared";
import { prepareCached } from "./stmt-cache";

const ATTENTION_QUERY = `SELECT m.id AS messageId, m.channel_id AS channelId, c.kind AS channelKind,
  c.name AS channelName, c.project_id AS projectId, m.author_user_id AS authorUserId,
  m.body, m.created_at AS createdAt, m.parent_message_id AS parentMessageId
  FROM messages m
  JOIN channels c ON c.id = m.channel_id
  JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = @userId
  WHERE m.deleted_at IS NULL AND c.archived_at IS NULL AND m.author_user_id != @userId
    AND ((c.kind = 'dm' AND (m.parent_message_id IS NULL OR m.broadcast_to_channel = 1))
      OR EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id
        AND ((mm.target_kind = 'user' AND mm.target_id = @userId) OR mm.target_kind = 'channel')))`;

export function listTeamAttention(
  db: Database.Database,
  userId: string,
): TeamAttentionItem[] {
  return prepareCached<{ userId: string }, TeamAttentionItem>(
    db,
    `${ATTENTION_QUERY}
    AND cm.muted = 0 AND m.seq > cm.last_read_seq
    AND NOT EXISTS (SELECT 1 FROM message_read_marks mr WHERE mr.message_id = m.id AND mr.user_id = @userId)
    ORDER BY m.created_at DESC, m.id DESC`,
  ).all({ userId });
}

function requireAttention(
  db: Database.Database,
  userId: string,
  messageId: string,
): TeamAttentionItem {
  const item = prepareCached<
    { userId: string; messageId: string },
    TeamAttentionItem
  >(db, `${ATTENTION_QUERY} AND m.id = @messageId`).get({ userId, messageId });

  if (!item)
    throw new Error(
      "This message is not available as a mention or direct message",
    );

  return item;
}

export function dismissTeamAttention(
  db: Database.Database,
  userId: string,
  messageId: string,
) {
  const item = requireAttention(db, userId, messageId);
  const token = randomUUID();

  const result = prepareCached<[string, string, string]>(
    db,
    "INSERT OR IGNORE INTO message_read_marks (message_id, user_id, token) VALUES (?, ?, ?)",
  ).run(messageId, userId, token);

  return {
    channelId: item.channelId,
    token: result.changes > 0 ? token : null,
  };
}

export function restoreTeamAttention(
  db: Database.Database,
  userId: string,
  messageId: string,
  token: string,
): string {
  const item = requireAttention(db, userId, messageId);
  prepareCached<[string, string, string]>(
    db,
    "DELETE FROM message_read_marks WHERE message_id = ? AND user_id = ? AND token = ?",
  ).run(messageId, userId, token);

  return item.channelId;
}

export function individuallyReadMessages(
  db: Database.Database,
  userId: string,
): Set<string> {
  return new Set(
    prepareCached<[string], { message_id: string }>(
      db,
      "SELECT message_id FROM message_read_marks WHERE user_id = ?",
    )
      .all(userId)
      .map((row) => row.message_id),
  );
}
