import { isDeepStrictEqual } from "node:util";
import {
  getLatestThreadSequence,
  getStoredTurnRequestEventForTurn,
  queuedThreadMessages,
  terminalSessions,
  threadMoves,
  threadOwnerInputs,
  threadReceipts,
  threads,
  threadTurnMarks,
  threadWaitResults,
  threadWaits,
  type DbQueryConnection,
} from "@omnyo/db";
import { eq } from "drizzle-orm";
import {
  hasPausedQueue,
  writeReceipt,
} from "../../src/services/inbox/engine.js";
import {
  getWait,
  listConditions,
  type WaitRow,
} from "../../src/services/inbox/store.js";
import { cancelExplicitGeneration } from "../../src/services/inbox/explicit-dispatch.js";
import { hasConfirmedYield } from "../../src/services/inbox/yield-boundary.js";
import { parseStoredTurnRequestEvent } from "../../src/services/threads/thread-events.js";
import type { InboxWorld } from "./inbox-driver.js";

type Snapshot = { id: string; generation: number | null };

type WriteSet = {
  waits?: Snapshot[];
  waiterWaits?: Snapshot[];
  cancelledWaits?: Snapshot[];
  updatedWaits?: Snapshot[];
  createdWaitIds?: string[];
  runs?: { set: WriteSet }[];
};

function references(set: WriteSet): Snapshot[] {
  return [
    ...(set.waits ?? []),
    ...(set.waiterWaits ?? []),
    ...(set.cancelledWaits ?? []),
    ...(set.updatedWaits ?? []),
    ...(set.createdWaitIds ?? []).map((id) => ({ id, generation: null })),
    ...(set.runs ?? []).flatMap((run) => references(run.set)),
  ];
}

function source(tx: DbQueryConnection, id: string) {
  const thread = tx.select().from(threads).where(eq(threads.id, id)).get();

  if (!thread) throw new Error("Missing fixture chat");

  const waits = tx
    .select()
    .from(threadWaits)
    .where(eq(threadWaits.threadId, id))
    .orderBy(threadWaits.id)
    .all();

  const ids = waits.map((w) => w.id);
  const conditions = listConditions(tx, ids);

  const moves = tx
    .select()
    .from(threadMoves)
    .orderBy(threadMoves.id)
    .all()
    .flatMap((move) =>
      references(JSON.parse(move.writeSet))
        .filter((ref) => ids.includes(ref.id))
        .map((ref) => ({
          moveId: move.id,
          waitId: ref.id,
          generation: ref.generation,
          rootId: move.rootThreadId,
        })),
    );

  const suspended = waits.find((w) => w.explicitPhase === "waiting");

  const confirmed =
    suspended?.yieldEvidence &&
    hasConfirmedYield(tx, JSON.parse(suspended.yieldEvidence))
      ? suspended
      : null;

  return {
    thread,
    waits,
    conditions,
    moves,
    confirmed,
    paused: hasPausedQueue(tx, id),
    sequence: getLatestThreadSequence(tx, { threadId: id }),
    marks: tx
      .select()
      .from(threadTurnMarks)
      .where(eq(threadTurnMarks.threadId, id))
      .all(),
    jobs: tx
      .select()
      .from(terminalSessions)
      .where(eq(terminalSessions.threadId, id))
      .all(),
    inputs: tx
      .select()
      .from(threadOwnerInputs)
      .where(eq(threadOwnerInputs.threadId, id))
      .all(),
    results: tx
      .select()
      .from(threadWaitResults)
      .where(eq(threadWaitResults.threadId, id))
      .all(),
    queue: tx
      .select()
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, id))
      .orderBy(queuedThreadMessages.sortKey, queuedThreadMessages.id)
      .all(),
  };
}

function acceptedTurn(tx: DbQueryConnection, wait: WaitRow) {
  if (!wait.dispatchRequestId) return null;

  const marks = tx
    .select()
    .from(threadTurnMarks)
    .where(eq(threadTurnMarks.waitId, wait.id))
    .all();

  for (const mark of marks) {
    if (
      mark.threadId !== wait.threadId ||
      mark.waitGeneration !== wait.generation
    )
      continue;
    const event = getStoredTurnRequestEventForTurn(tx, mark);

    if (
      event &&
      parseStoredTurnRequestEvent(event).requestId === wait.dispatchRequestId
    )
      return mark.turnId;
  }

  return null;
}

type Owner =
  | {
      kind: "history" | "quarantine" | "legacy" | "in-flight" | "unowned";
      id: string;
    }
  | { kind: "turn"; id: string }
  | { kind: "suspension"; id: string; generation: number };

export function planCutover(
  world: InboxWorld,
  threadId: string,
  clientVersions: readonly number[],
) {
  const { db } = world.harness;

  if (!db.$client.memory)
    throw new Error("Cutover requires an in-memory fixture");
  const before = source(db, threadId);

  const candidates = before.waits.filter(
    (w) => !w.explicitPhase && !w.migrationLink,
  );

  const eligible = (w: WaitRow) =>
    w.createdBy === "agent" &&
    !w.ownerAccepted &&
    (w.kind === "event" || w.kind === "join" || w.kind === "chat");

  const pending = candidates.filter(
    (w) => eligible(w) && w.status !== "closed",
  );

  function classify(wait: WaitRow): Owner {
    const { id, dispatchQueuedMessageId: queueId } = wait;

    if (!eligible(wait)) return { kind: "legacy", id };

    if (wait.dispatchRequestId) {
      const turnId = acceptedTurn(db, wait);

      if (!turnId) return { kind: "in-flight", id: wait.dispatchRequestId };

      if (wait.status !== "closed") return { kind: "turn", id: turnId };
    }

    if (wait.status === "closed") return { kind: "history", id };

    if (queueId) {
      const row = before.queue.find((q) => q.id === queueId);
      const notice = row?.systemNotice && JSON.parse(row.systemNotice);

      if (
        !row ||
        row.requestedByInitiator !== "system" ||
        row.requestedByThreadId !== threadId ||
        row.payloadKind !== "inline" ||
        notice?.kind !== "external-message" ||
        notice.subject?.kind !== "message-source" ||
        notice.subject.source?.kind !== "script" ||
        notice.subject.source.label !== "Wait" ||
        wait.dispatchKey !== `${id}:${wait.generation}:resume` ||
        before.waits.filter((w) => w.dispatchQueuedMessageId === queueId)
          .length !== 1
      )
        return { kind: "unowned", id };

      if (row.claimToken !== null || row.claimedAt !== null)
        return { kind: "in-flight", id: queueId };
    } else if (wait.status !== "live" || wait.dispatchKey !== null)
      return { kind: "unowned", id };

    const { confirmed } = before;

    if (confirmed && pending.length === 1 && !before.paused) {
      const old = before.conditions.filter((c) => c.waitId === id);
      const next = before.conditions.filter((c) => c.waitId === confirmed.id);

      const job = before.jobs.find(
        (j) => j.singleCommand && "terminal-exit:" + j.id === wait.key,
      );

      if (
        job &&
        old.length === 1 &&
        old[0]?.kind === "event" &&
        old[0].target === wait.key &&
        old[0].conditionKey === "event:" + wait.key &&
        next.length === 1 &&
        next[0]?.conditionKey ===
          JSON.stringify({ kind: "terminal", id: job.id })
      )
        return {
          kind: "suspension",
          id: confirmed.id,
          generation: confirmed.generation,
        };
    }

    return { kind: "quarantine", id };
  }

  const links = candidates.map((w) => ({
    threadId,
    waitId: w.id,
    generation: w.generation,
    queueId: w.dispatchQueuedMessageId,
    requestId: w.dispatchRequestId,
    dispatchKey: w.dispatchKey,
    owner: classify(w),
    snapshots: before.moves.filter((m) => m.waitId === w.id),
  }));

  const changes = links.filter(
    ({ owner }) =>
      owner.kind === "history" ||
      owner.kind === "quarantine" ||
      owner.kind === "suspension",
  );

  const receipts = new Map<string, { id: string; createdAt: number }>();

  function convert() {
    return db.transaction(
      (tx) => {
        if (clientVersions.some((version) => version !== 1))
          return "legacy-client";

        if (!isDeepStrictEqual(before, source(tx, threadId))) return "changed";

        const blocker = links.find(
          (l) => l.owner.kind === "unowned" || l.owner.kind === "in-flight",
        );

        if (blocker) return blocker.owner.kind;

        if (!changes.length) return "unchanged";

        const now = Date.now();

        for (const link of changes) {
          const quarantine = link.owner.kind === "quarantine";

          if (link.queueId && link.owner.kind !== "history") {
            const removed = tx
              .delete(queuedThreadMessages)
              .where(eq(queuedThreadMessages.id, link.queueId))
              .run();

            if (removed.changes !== 1) throw new Error("Lost queue owner");
          }

          tx.update(threadWaits)
            .set({
              migrationLink: JSON.stringify(link),
              explicitPhase: quarantine ? "quarantined" : "migrated",
              ...(link.owner.kind === "history"
                ? {}
                : {
                    status: "closed" as const,
                    closedAt: now,
                    closedReason: quarantine
                      ? "reconciliation-required"
                      : "migrated",
                    dispatchQueuedMessageId: null,
                  }),
            })
            .where(eq(threadWaits.id, link.waitId))
            .run();

          if (quarantine) {
            const receipt = writeReceipt(tx, {
              threadId,
              waitId: link.waitId,
              cause: "problem",
              summary: "Review this previous wait before resuming.",
              outcomeRef: "cutover:" + link.waitId,
              coveredInputIds: [],
              now,
            });

            if (!receipt) throw new Error("Quarantine must be visible");
            receipts.set(link.waitId, receipt);
          }
        }

        return "converted";
      },
      { behavior: "immediate" },
    );
  }

  function rollback() {
    return db.transaction(
      (tx) => {
        const restore: typeof changes = [];

        for (const link of changes) {
          const row = getWait(tx, link.waitId);

          if (
            row?.generation !== link.generation ||
            row.migrationLink !== JSON.stringify(link) ||
            row.status !== "closed" ||
            row.dispatchRequestId !== link.requestId ||
            row.dispatchKey !== link.dispatchKey
          )
            return "changed";

          if (link.owner.kind === "quarantine") {
            const original = receipts.get(link.waitId);

            const receipt =
              original &&
              tx
                .select()
                .from(threadReceipts)
                .where(eq(threadReceipts.id, original.id))
                .get();

            if (
              !receipt ||
              receipt.handledAt !== null ||
              receipt.waitId !== link.waitId
            )
              return "changed";
          }

          if (link.owner.kind === "suspension") {
            const target = getWait(tx, link.owner.id);

            if (!target || target.generation !== link.owner.generation)
              return "changed";

            if (acceptedTurn(tx, target)) continue;

            if (target.dispatchRequestId) return "in-flight";

            if (target.explicitPhase === "closed") continue;

            if (target.explicitPhase !== "waiting") return "in-flight";
          }

          restore.push(link);
        }

        for (const link of restore) {
          const old = candidates.find((w) => w.id === link.waitId)!;

          if (
            link.owner.kind === "suspension" &&
            !cancelExplicitGeneration(tx, {
              threadId,
              waitId: link.owner.id,
              generation: link.owner.generation,
              now: Date.now(),
            })
          )
            throw new Error("Suspension ownership changed");
          tx.update(threadWaits)
            .set({
              migrationLink: old.migrationLink,
              explicitPhase: old.explicitPhase,
              status: old.status,
              closedAt: old.closedAt,
              closedReason: old.closedReason,
              dispatchQueuedMessageId: old.dispatchQueuedMessageId,
            })
            .where(eq(threadWaits.id, old.id))
            .run();
          const queue = before.queue.find((q) => q.id === link.queueId);

          if (queue && link.owner.kind !== "history")
            tx.insert(queuedThreadMessages).values(queue).run();

          if (link.owner.kind === "quarantine") {
            const receipt = receipts.get(old.id)!;
            tx.delete(threadReceipts)
              .where(eq(threadReceipts.id, receipt.id))
              .run();

            if (
              tx.select().from(threads).where(eq(threads.id, threadId)).get()
                ?.latestAttentionAt === receipt.createdAt
            )
              tx.update(threads)
                .set({ latestAttentionAt: before.thread.latestAttentionAt })
                .where(eq(threads.id, threadId))
                .run();
          }
        }

        return "rolled-back";
      },
      { behavior: "immediate" },
    );
  }

  return { links, convert, rollback };
}
