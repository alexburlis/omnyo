import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import {
  pendingInteractions,
  projectAttachmentThreads,
  promptHistoryEntries,
  queuedThreadMessages,
  terminalSessions,
  threadComments,
  threadDynamicContextFileStates,
  threadFailures,
  threadPluginMetadata,
  threadProducers,
  threadQuestions,
  threadReceipts,
  threadTabs,
  threadMoves,
  threadTurnMarks,
  threadWaitResults,
  threadWaits,
} from "../schema.js";

const content = [
  promptHistoryEntries,
  threadComments,
  pendingInteractions,
  threadQuestions,
  threadPluginMetadata,
  threadTabs,
  threadMoves,
  threadWaitResults,
  threadWaits,
  threadFailures,
  threadTurnMarks,
  threadDynamicContextFileStates,
  queuedThreadMessages,
  terminalSessions,
  threadProducers,
  threadReceipts,
] as const;

export function purgeDeletedThreadContent(
  db: DbQueryConnection,
  threadId: string,
  limit: number,
  historyDrained: boolean,
): boolean {
  db.run(sql`
    UPDATE threads SET title = NULL, title_fallback = NULL, startup_context = NULL
    WHERE id = ${threadId} AND deleted_at IS NOT NULL
      AND (title IS NOT NULL OR title_fallback IS NOT NULL OR startup_context IS NOT NULL)
  `);

  let remaining = limit;

  for (const table of content) {
    const owner = "rootThreadId" in table ? table.rootThreadId : table.threadId;

    const eligible =
      table === terminalSessions
        ? sql`AND status = 'exited'`
        : table === threadProducers
          ? sql`AND status = 'ended'`
          : table === queuedThreadMessages
            ? sql`AND claimed_at IS NULL AND claim_token IS NULL`
            : sql.empty();

    remaining -= db.run(sql`
      DELETE FROM ${table} WHERE rowid IN (
        SELECT rowid FROM ${table}
        WHERE ${owner} = ${threadId} ${eligible}
        LIMIT ${remaining}
      )
    `).changes;

    if (remaining === 0) return false;
  }

  if (!historyDrained) return false;

  return (
    db.run(sql`
    DELETE FROM ${projectAttachmentThreads} WHERE rowid IN (
      SELECT rowid FROM ${projectAttachmentThreads}
      WHERE thread_id = ${threadId} LIMIT ${remaining}
    )
  `).changes < remaining
  );
}
