import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { DbConnection, DbTransaction } from "../connection.js";
import { queuedThreadMessages, threadFailures } from "../schema.js";

export function resolveOpenFailuresForThreadInTransaction(
  db: DbTransaction,
  threadId: string,
  now: number,
): number {
  return db
    .update(threadFailures)
    .set({
      state: "resolved",
      resolvedBy: "handoff",
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(threadFailures.threadId, threadId),
        ne(threadFailures.state, "resolved"),
      ),
    )
    .run().changes;
}

export function listRetryingFailures(
  db: DbConnection,
  ids: readonly string[],
): Map<string, { id: string; reason: string; errorCode: string | null }> {
  const latest = new Map<
    string,
    {
      id: string;
      reason: string;
      errorCode: string | null;
      state: string;
      retryQueuedMessageId: string | null;
      decisionDeadline: number | null;
    }
  >();

  for (let offset = 0; offset < ids.length; offset += 400) {
    for (const row of db
      .select({
        id: threadFailures.id,
        threadId: threadFailures.threadId,
        state: threadFailures.state,
        reason: threadFailures.reason,
        errorCode: threadFailures.errorCode,
        retryQueuedMessageId: threadFailures.retryQueuedMessageId,
        decisionDeadline: threadFailures.decisionDeadline,
      })
      .from(threadFailures)
      .where(
        and(
          inArray(threadFailures.threadId, ids.slice(offset, offset + 400)),
          ne(threadFailures.state, "resolved"),
        ),
      )
      .orderBy(asc(threadFailures.createdAt), asc(sql`rowid`))
      .all())
      latest.set(row.threadId, row);
  }

  const heldRetryIds = [
    ...new Set(
      [...latest.values()].flatMap((row) =>
        row.state === "held" &&
        row.retryQueuedMessageId !== null &&
        row.decisionDeadline === null
          ? [row.retryQueuedMessageId]
          : [],
      ),
    ),
  ];

  const liveRetryIds = new Set<string>();

  for (let offset = 0; offset < heldRetryIds.length; offset += 400) {
    for (const row of db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(
        and(
          inArray(
            queuedThreadMessages.id,
            heldRetryIds.slice(offset, offset + 400),
          ),
          isNull(queuedThreadMessages.failureReason),
        ),
      )
      .all())
      liveRetryIds.add(row.id);
  }

  return new Map(
    [...latest]
      .filter(([, row]) => {
        if (row.state === "deciding") return true;

        if (row.state !== "held") return false;

        if (row.retryQueuedMessageId !== null && row.decisionDeadline === null)
          return liveRetryIds.has(row.retryQueuedMessageId);

        return true;
      })
      .map(([threadId, row]) => [
        threadId,
        { id: row.id, reason: row.reason, errorCode: row.errorCode },
      ]),
  );
}
