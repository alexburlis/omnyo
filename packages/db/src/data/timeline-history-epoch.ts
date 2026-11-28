import { eq, sql } from "drizzle-orm";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import { threadHistoryEpochs } from "../schema.js";

function historyStateQuery(db: DbQueryConnection) {
  return db
    .select({
      epoch: threadHistoryEpochs.epoch,
      rewriteEpoch: threadHistoryEpochs.rewriteEpoch,
      highWaterSequence: threadHistoryEpochs.highWaterSequence,
    })
    .from(threadHistoryEpochs)
    .where(eq(threadHistoryEpochs.threadId, sql.placeholder("threadId")))
    .prepare();
}

export function getThreadHistoryState(
  db: DbQueryConnection,
  threadId: string,
): { epoch: string; rewriteEpoch: string; highWaterSequence: number } {
  const row = prepareCachedQuery(db, historyStateQuery).get({ threadId });

  if (row === undefined) throw new Error("Missing timeline history epoch");

  return row;
}

export function getThreadHistoryEpoch(
  db: DbQueryConnection,
  threadId: string,
): string {
  return getThreadHistoryState(db, threadId).epoch;
}

export function listThreadRewriteEpochs(
  db: DbQueryConnection,
  threadIds: readonly string[],
): Map<string, string> {
  const result = new Map<string, string>();

  if (threadIds.length === 0) return result;

  if (threadIds.length === 1) {
    const threadId = threadIds[0]!;
    const row = prepareCachedQuery(db, historyStateQuery).get({ threadId });

    if (row !== undefined) result.set(threadId, row.rewriteEpoch);

    return result;
  }

  for (const row of db.all<{ threadId: string; rewriteEpoch: string }>(sql`
    SELECT
      ${threadHistoryEpochs.threadId} AS threadId,
      ${threadHistoryEpochs.rewriteEpoch} AS rewriteEpoch
    FROM ${threadHistoryEpochs}
    WHERE ${threadHistoryEpochs.threadId} IN (
      SELECT value FROM json_each(${JSON.stringify(threadIds)})
    )
  `)) {
    result.set(row.threadId, row.rewriteEpoch);
  }

  return result;
}
