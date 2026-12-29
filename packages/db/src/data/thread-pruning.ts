import {
  drainPendingThreadPruningWork,
  THREAD_PRUNING_PENDING_POLICY,
} from "./thread-pruning-work.js";
import { isBeforeLatestThreadEvent } from "./event-pruning-guards.js";
import {
  advanceLiveEventPruning,
  emptyResolvedItemPruningProbe,
} from "./resolved-item-pruning.js";
import { pruneRateLimitSnapshotWindow } from "./rate-limit-pruning.js";
import { compactSupersededItemStartsWindow } from "./superseded-start-pruning.js";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import {
  events,
  threadPruningCursors,
  threadPruningWork,
  threads,
} from "../schema.js";
import {
  getHighWaterMarks,
  pruneContextWindowUsageEventsInTransaction,
  pruneTokenUsageEventsInTransaction,
} from "./events.js";

export const THREAD_PRUNING_POLICIES = [
  "rate-limits",
  "usage",
  "turn-diffs",
  "resolved-items",
  "superseded-starts",
] as const;

export type ThreadPruningPolicy = (typeof THREAD_PRUNING_POLICIES)[number];

const VERSION_BY_POLICY: Record<ThreadPruningPolicy, number> = {
  "rate-limits": 1,
  usage: 1,
  "turn-diffs": 1,
  "resolved-items": 2,
  "superseded-starts": 1,
};

export const THREAD_PRUNING_MAX_BATCH_SIZE = 500;

const RATE_LIMIT_BATCH_SIZE = 64;

const LIVE_BATCH_SIZE = 128;

const STALE_THREAD_PRUNING_CURSOR_CLEANUP_LIMIT = 256;

export interface ThreadPruningOptions {
  onlyIdleOrArchived?: boolean;
}

const idleOrArchivedThreadCondition = sql`(${threads.status} NOT IN ('active', 'starting', 'stopping') AND (${threads.archivedAt} IS NOT NULL OR (${threads.deletedAt} IS NULL AND ${threads.status} IN ('idle', 'error'))))`;

function isThreadIdleOrArchived(thread: {
  status: string;
  archivedAt: number | null;
  deletedAt: number | null;
}): boolean {
  if (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "stopping"
  ) {
    return false;
  }

  return (
    thread.archivedAt !== null ||
    (thread.deletedAt === null &&
      (thread.status === "idle" || thread.status === "error"))
  );
}

export function pruneStaleThreadPruningCursors(
  db: DbQueryConnection,
  limit = STALE_THREAD_PRUNING_CURSOR_CLEANUP_LIMIT,
): number {
  return db.run(sql`
    DELETE FROM thread_pruning_cursors
    WHERE (policy, scope) IN (
      SELECT c.policy, c.scope
      FROM thread_pruning_cursors c
      LEFT JOIN threads t ON t.id = c.thread_id
      WHERE c.thread_id IS NOT NULL
        AND (
          t.id IS NULL
          OR t.deleted_at IS NOT NULL
          OR (
            t.archived_at IS NOT NULL
            AND NOT (
              c.policy IN ('deltas', 'background')
              AND EXISTS (
                SELECT 1 FROM thread_pruning_cursors active
                WHERE active.scope = ''
                  AND active.policy = 'resolved-items'
                  AND active.current_thread_id = c.thread_id
              )
            )
          )
        )
      LIMIT ${limit}
    )
  `).changes;
}

export function getNextThreadPruningPolicy(
  db: DbConnection,
  excluded: ReadonlySet<string>,
  scope = "",
  options?: ThreadPruningOptions,
): ThreadPruningPolicy | null {
  const onlyIdleOrArchived = options?.onlyIdleOrArchived === true;

  const rows = db
    .select({
      policy: threadPruningCursors.policy,
      version: threadPruningCursors.version,
      currentThreadId: threadPruningCursors.currentThreadId,
      updatedAt: threadPruningCursors.updatedAt,
    })
    .from(threadPruningCursors)
    .where(
      and(
        eq(threadPruningCursors.scope, scope),
        inArray(threadPruningCursors.policy, [...THREAD_PRUNING_POLICIES]),
      ),
    )
    .all();

  const hasIncoming = onlyIdleOrArchived
    ? db
        .select({ threadId: threadPruningWork.threadId })
        .from(threadPruningWork)
        .innerJoin(threads, eq(threadPruningWork.threadId, threads.id))
        .where(
          and(
            eq(threadPruningWork.policy, THREAD_PRUNING_PENDING_POLICY),
            idleOrArchivedThreadCondition,
          ),
        )
        .limit(1)
        .get() !== undefined
    : db
        .select({ threadId: threadPruningWork.threadId })
        .from(threadPruningWork)
        .where(eq(threadPruningWork.policy, THREAD_PRUNING_PENDING_POLICY))
        .limit(1)
        .get() !== undefined;

  const hasAnyThread =
    scope === "" &&
    db
      .select({ id: threads.id })
      .from(threads)
      .where(onlyIdleOrArchived ? idleOrArchivedThreadCondition : undefined)
      .limit(1)
      .get() !== undefined;

  const isCursorThreadEligible = (threadId: string): boolean => {
    if (!onlyIdleOrArchived) {
      return true;
    }

    const thread = db
      .select({
        status: threads.status,
        archivedAt: threads.archivedAt,
        deletedAt: threads.deletedAt,
      })
      .from(threads)
      .where(eq(threads.id, threadId))
      .get();

    return thread === undefined || isThreadIdleOrArchived(thread);
  };

  const hasPolicyWork = (policy: ThreadPruningPolicy): boolean =>
    onlyIdleOrArchived
      ? db
          .select({ id: threadPruningWork.threadId })
          .from(threadPruningWork)
          .innerJoin(threads, eq(threadPruningWork.threadId, threads.id))
          .where(
            and(
              eq(threadPruningWork.policy, policy),
              idleOrArchivedThreadCondition,
            ),
          )
          .limit(1)
          .get() !== undefined
      : db
          .select({ id: threadPruningWork.threadId })
          .from(threadPruningWork)
          .where(eq(threadPruningWork.policy, policy))
          .limit(1)
          .get() !== undefined;

  const pending =
    scope === ""
      ? new Set(
          THREAD_PRUNING_POLICIES.filter((policy) => {
            const row = rows.find((r) => r.policy === policy);

            if (
              row !== undefined &&
              row.currentThreadId !== null &&
              !isCursorThreadEligible(row.currentThreadId)
            ) {
              return false;
            }

            return (
              hasIncoming ||
              hasPolicyWork(policy) ||
              (row !== undefined && row.currentThreadId !== null) ||
              (policy === "superseded-starts" &&
                row === undefined &&
                hasAnyThread) ||
              (policy === "resolved-items" &&
                hasAnyThread &&
                (row === undefined ||
                  row.version !== VERSION_BY_POLICY["resolved-items"]))
            );
          }),
        )
      : new Set(THREAD_PRUNING_POLICIES);

  const updated = new Map(rows.map((row) => [row.policy, row.updatedAt]));

  return (
    THREAD_PRUNING_POLICIES.filter(
      (policy) => !excluded.has(policy) && pending.has(policy),
    ).sort((a, b) => (updated.get(a) ?? 0) - (updated.get(b) ?? 0))[0] ?? null
  );
}

function advanceThreadPruningTransaction(
  db: DbConnection,
  policy: ThreadPruningPolicy,
  threadScope: string | undefined,
  requestedBatchSize: number,
  options?: ThreadPruningOptions,
) {
  const scope = threadScope ?? "";
  const onlyIdleOrArchived = options?.onlyIdleOrArchived === true;

  const batchSize =
    threadScope === undefined ? requestedBatchSize : LIVE_BATCH_SIZE;

  const result = db.transaction(
    (tx) => {
      if (threadScope === undefined) {
        pruneStaleThreadPruningCursors(tx);
      }

      drainPendingThreadPruningWork(tx, threadScope);

      const latestAdvance = tx
        .select({ updatedAt: threadPruningCursors.updatedAt })
        .from(threadPruningCursors)
        .where(
          and(
            eq(threadPruningCursors.scope, scope),
            inArray(threadPruningCursors.policy, [...THREAD_PRUNING_POLICIES]),
          ),
        )
        .all();

      const now = Math.max(
        Date.now(),
        ...latestAdvance.map((row) => row.updatedAt + 1),
      );

      const insertedCursor = tx
        .insert(threadPruningCursors)
        .values({
          policy,
          scope,
          threadId: threadScope ?? null,
          version: VERSION_BY_POLICY[policy],
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();

      if (
        policy === "superseded-starts" &&
        threadScope === undefined &&
        insertedCursor.changes === 1
      ) {
        tx.run(
          sql`INSERT OR IGNORE INTO thread_pruning_work (policy, thread_id) SELECT 'superseded-starts', id FROM threads`,
        );
      }

      let cursor = tx
        .select()
        .from(threadPruningCursors)
        .where(
          and(
            eq(threadPruningCursors.policy, policy),
            eq(threadPruningCursors.scope, scope),
          ),
        )
        .get();

      if (!cursor) throw new Error("Missing thread pruning cursor");

      if (
        policy === "resolved-items" &&
        threadScope === undefined &&
        (insertedCursor.changes === 1 ||
          cursor.version !== VERSION_BY_POLICY[policy])
      ) {
        tx.run(
          sql`INSERT OR IGNORE INTO thread_pruning_work (policy, thread_id) SELECT 'resolved-items', id FROM threads`,
        );
      }

      if (cursor.version !== VERSION_BY_POLICY[policy]) {
        cursor = {
          policy,
          scope,
          threadId: threadScope ?? null,
          version: VERSION_BY_POLICY[policy],
          lastThreadId: "",
          currentThreadId: null,
          step: 0,
          sequence: 0,
          upperSequence: 0,
          workRevision: 0,
          cycle: 0,
          latestRootSequence: 0,
          latestContextSequence: 0,
          ...emptyResolvedItemPruningProbe(),
          updatedAt: now,
        };
      }

      let action:
        | "advanced"
        | "cycle-complete"
        | "thread-complete"
        | "missing-thread"
        | "skipped-active" = "advanced";

      let removed = 0;
      let scanned = 0;
      let removedBytes = 0;

      if (cursor.currentThreadId === null) {
        let next =
          threadScope === undefined
            ? onlyIdleOrArchived
              ? tx
                  .select({
                    id: threadPruningWork.threadId,
                    revision: threadPruningWork.revision,
                  })
                  .from(threadPruningWork)
                  .innerJoin(
                    threads,
                    eq(threadPruningWork.threadId, threads.id),
                  )
                  .where(
                    and(
                      eq(threadPruningWork.policy, policy),
                      gt(threadPruningWork.threadId, cursor.lastThreadId),
                      idleOrArchivedThreadCondition,
                    ),
                  )
                  .orderBy(threadPruningWork.threadId)
                  .limit(1)
                  .get()
              : tx
                  .select({
                    id: threadPruningWork.threadId,
                    revision: threadPruningWork.revision,
                  })
                  .from(threadPruningWork)
                  .where(
                    and(
                      eq(threadPruningWork.policy, policy),
                      gt(threadPruningWork.threadId, cursor.lastThreadId),
                    ),
                  )
                  .orderBy(threadPruningWork.threadId)
                  .limit(1)
                  .get()
            : tx
                .select({ id: threads.id })
                .from(threads)
                .where(eq(threads.id, threadScope))
                .get();

        if (!next && threadScope === undefined && cursor.lastThreadId !== "") {
          next = onlyIdleOrArchived
            ? tx
                .select({
                  id: threadPruningWork.threadId,
                  revision: threadPruningWork.revision,
                })
                .from(threadPruningWork)
                .innerJoin(threads, eq(threadPruningWork.threadId, threads.id))
                .where(
                  and(
                    eq(threadPruningWork.policy, policy),
                    idleOrArchivedThreadCondition,
                  ),
                )
                .orderBy(threadPruningWork.threadId)
                .limit(1)
                .get()
            : tx
                .select({
                  id: threadPruningWork.threadId,
                  revision: threadPruningWork.revision,
                })
                .from(threadPruningWork)
                .where(eq(threadPruningWork.policy, policy))
                .orderBy(threadPruningWork.threadId)
                .limit(1)
                .get();

          if (next) {
            cursor.lastThreadId = "";
            cursor.cycle += 1;
          }
        }

        if (!next) {
          cursor.lastThreadId = "";
          cursor.cycle += 1;
          action = "cycle-complete";
        } else {
          cursor.currentThreadId = next.id;
          cursor.workRevision =
            tx
              .select({ revision: threadPruningWork.revision })
              .from(threadPruningWork)
              .where(
                and(
                  eq(threadPruningWork.threadId, next.id),
                  eq(threadPruningWork.policy, policy),
                ),
              )
              .get()?.revision ?? 0;
          cursor.upperSequence = getHighWaterMarks(tx, [next.id])[next.id] ?? 0;
          cursor.sequence = 0;
          cursor.step = 0;
          cursor.latestRootSequence = 0;
          cursor.latestContextSequence = 0;
          Object.assign(cursor, emptyResolvedItemPruningProbe());
        }
      }

      const threadId = cursor.currentThreadId;

      if (threadId !== null) {
        const thread = tx
          .select({
            id: threads.id,
            status: threads.status,
            archivedAt: threads.archivedAt,
            deletedAt: threads.deletedAt,
          })
          .from(threads)
          .where(eq(threads.id, threadId))
          .get();

        if (!thread) {
          action = "missing-thread";
        } else if (onlyIdleOrArchived && !isThreadIdleOrArchived(thread)) {
          return {
            policy,
            action: "skipped-active" as const,
            threadId,
            scanned: 0,
            removed: 0,
            removedBytes: 0,
            cursor,
          };
        } else if (policy === "rate-limits") {
          const batch = pruneRateLimitSnapshotWindow(tx, {
            threadId,
            afterSequence: cursor.sequence,
            throughSequence: cursor.upperSequence,
            limit:
              threadScope === undefined
                ? Math.min(RATE_LIMIT_BATCH_SIZE, batchSize)
                : LIVE_BATCH_SIZE,
          });

          scanned = batch.scanned;
          removed = batch.removed;
          cursor.sequence = batch.nextSequence;

          if (batch.complete || cursor.sequence >= cursor.upperSequence)
            action = "thread-complete";
        } else if (policy === "resolved-items") {
          const batch = advanceLiveEventPruning(tx, {
            threadId,
            kind: cursor.step === 0 ? "deltas" : "background",
            limit: batchSize,
          });

          scanned = batch.scanned;
          removed = batch.removed;

          if (batch.complete) {
            if (cursor.step === 0) cursor.step = 1;
            else action = "thread-complete";
          }
        } else if (policy === "superseded-starts") {
          const batch = compactSupersededItemStartsWindow(tx, {
            threadId,
            afterSequence: cursor.sequence,
            throughSequence: cursor.upperSequence,
            limit: batchSize,
          });

          scanned = batch.scanned;
          removed = batch.removed;
          removedBytes = batch.removedBytes;
          cursor.sequence = batch.nextSequence;

          if (batch.complete || cursor.sequence >= cursor.upperSequence)
            action = "thread-complete";
        } else {
          const type =
            policy === "turn-diffs"
              ? "turn/diff/updated"
              : cursor.step <= 1
                ? "thread/contextWindowUsage/updated"
                : "thread/tokenUsage/updated";

          const rows = tx.all<{ id: string; sequence: number }>(sql`
            SELECT id, sequence FROM events INDEXED BY events_thread_type_sequence_idx
            WHERE thread_id = ${threadId} AND type = ${type}
              AND sequence > ${cursor.sequence} AND sequence <= ${cursor.upperSequence}
            ORDER BY sequence LIMIT ${batchSize}
          `);

          scanned = rows.length;
          const last = rows.at(-1);
          const throughSequence = last?.sequence ?? cursor.sequence;

          if (last) {
            const window = {
              threadId,
              afterSequence: cursor.sequence,
              throughSequence: last.sequence,
              candidateIds: rows.map((row) => row.id),
            };

            const relevantIds = rows.map((row) => row.id);
            const bytesQuery = sql`SELECT COALESCE(SUM(octet_length(data)), 0) AS bytes FROM events WHERE ${inArray(events.id, relevantIds)} AND ${events.type} = ${type}`;

            const before =
              threadScope !== undefined ||
              (policy === "usage" && (cursor.step === 0 || cursor.step === 2))
                ? 0
                : (tx.get<{ bytes: number }>(bytesQuery)?.bytes ?? 0);

            if (policy === "turn-diffs") {
              removed = tx
                .delete(events)
                .where(
                  and(
                    inArray(
                      events.id,
                      rows.map((row) => row.id),
                    ),
                    isBeforeLatestThreadEvent(threadId),
                  ),
                )
                .run().changes;
            } else {
              const args = {
                ...window,
                usageKeepers: {
                  latestRootSequence: cursor.latestRootSequence,
                  latestContextSequence: cursor.latestContextSequence,
                },
              };

              switch (cursor.step) {
                case 0:
                case 2: {
                  const type =
                    cursor.step === 0
                      ? "thread/contextWindowUsage/updated"
                      : "thread/tokenUsage/updated";

                  const hasContext =
                    cursor.step === 0
                      ? sql`CASE WHEN json_valid(data) THEN json_extract(data, '$.contextWindowUsage.modelContextWindow') IS NOT NULL ELSE 0 END`
                      : sql`0`;

                  const usage = tx.all<{
                    sequence: number;
                    hasContext: number;
                  }>(sql`
                  SELECT sequence, ${hasContext} AS hasContext FROM events candidate INDEXED BY events_thread_type_sequence_idx
                  WHERE thread_id = ${threadId} AND sequence > ${window.afterSequence} AND sequence <= ${window.throughSequence} AND type = ${type}
                  AND NOT EXISTS (SELECT 1 FROM events nested WHERE nested.thread_id = candidate.thread_id AND nested.turn_id = candidate.turn_id AND nested.type = 'turn/started' AND nested.parent_tool_call_id IS NOT NULL)
                  ORDER BY sequence
                `);

                  for (const row of usage) {
                    cursor.latestRootSequence = row.sequence;

                    if (cursor.step === 0 && row.hasContext)
                      cursor.latestContextSequence = row.sequence;
                  }

                  break;
                }

                case 1:
                  removed = pruneContextWindowUsageEventsInTransaction(
                    tx,
                    args,
                  );
                  break;
                case 3:
                  removed = pruneTokenUsageEventsInTransaction(tx, args);
                  break;
                default:
                  throw new Error("Invalid usage pruning step");
              }
            }

            if (removed > 0 && threadScope === undefined) {
              const after = tx.get<{ bytes: number }>(bytesQuery)?.bytes ?? 0;
              removedBytes = before - after;
            }

            cursor.sequence = throughSequence;
          }

          if (
            rows.length < batchSize ||
            cursor.sequence >= cursor.upperSequence
          ) {
            if (policy === "usage" && cursor.step < 3) {
              cursor.step += 1;
              cursor.sequence = 0;
              Object.assign(cursor, emptyResolvedItemPruningProbe());

              if (cursor.step === 2) {
                cursor.latestRootSequence = 0;
                cursor.latestContextSequence = 0;
              }
            } else action = "thread-complete";
          }
        }

        if (action !== "advanced") {
          if (threadScope === undefined)
            tx.delete(threadPruningWork)
              .where(
                and(
                  eq(threadPruningWork.policy, policy),
                  eq(threadPruningWork.threadId, threadId),
                  sql`${threadPruningWork.revision} <= ${cursor.workRevision}`,
                ),
              )
              .run();
          cursor.lastThreadId = threadId;
          cursor.currentThreadId = null;
          Object.assign(cursor, emptyResolvedItemPruningProbe());
          cursor.sequence = 0;
          cursor.step = 0;
        }
      }

      cursor.updatedAt = now;
      tx.update(threadPruningCursors)
        .set(cursor)
        .where(
          and(
            eq(threadPruningCursors.policy, policy),
            eq(threadPruningCursors.scope, scope),
          ),
        )
        .run();

      return {
        policy,
        action,
        threadId,
        scanned,
        removed,
        removedBytes,
        cursor,
      };
    },
    { behavior: "immediate" },
  );

  return result;
}

export function advanceThreadPruning(
  db: DbConnection,
  target: ThreadPruningPolicy | { threadId: string },
  batchSize = THREAD_PRUNING_MAX_BATCH_SIZE,
  options?: ThreadPruningOptions,
) {
  const timeout: unknown = db.$client.pragma("busy_timeout", { simple: true });

  if (typeof timeout !== "number")
    throw new Error("Invalid SQLite busy timeout");
  db.$client.pragma("busy_timeout = 0");

  try {
    const threadScope =
      typeof target === "string" ? undefined : target.threadId;

    const policy =
      typeof target === "string"
        ? target
        : getNextThreadPruningPolicy(db, new Set(), target.threadId);

    if (policy === null) throw new Error("Missing live pruning policy");

    return advanceThreadPruningTransaction(
      db,
      policy,
      threadScope,
      Math.min(THREAD_PRUNING_MAX_BATCH_SIZE, Math.max(1, batchSize)),
      options,
    );
  } finally {
    db.$client.pragma(`busy_timeout = ${timeout}`);
  }
}
