import { randomUUID } from "node:crypto";
import type { DbConnection, DbQueryConnection, DbTransaction } from "@omnyo/db";
import { getInboxThread } from "../inbox/family.js";
import {
  claimWaitStatus,
  findWaitsByKey,
  getWait,
  insertConditions,
  insertWait,
  listConditions,
  setCondition,
} from "../inbox/store.js";

export interface HandoffCallback {
  callbackId: string;
  destination: string;
  waitId: string;
}

function waitKey(callbackId: string) {
  return `callback:bot-handoff:${callbackId}`;
}

function active(
  db: DbQueryConnection,
  threadId: string,
  effect: CallbackAdmission,
) {
  const thread = getInboxThread(db, threadId);

  return (
    thread?.visibility === "visible" &&
    effect.lineage.length > 0 &&
    effect.lineage.every(
      (plan) => plan.authority.source.scope.projectId === thread.projectId,
    ) &&
    thread.deletedAt === null &&
    thread.archivedAt === null
  );
}

function recipientsKey(
  rows: readonly { operationId: string; target: string }[],
) {
  return JSON.stringify(rows.map((row) => [row.operationId, row.target]));
}

/** Verify the live grant, destination and ordered payload inside the write transaction. */
export interface CallbackAdmission {
  lineage: readonly {
    authority: { source: { scope: { projectId: string } } };
  }[];
  authorize(
    destination: string,
    rows: readonly { operationId: string; target: string }[],
  ): boolean;
}

export function reserveHandoffCallback(
  tx: DbTransaction,
  callbackId: string,
  destination: string,
  recipients: readonly { operationId: string; target: string }[],
  now: number,
  effect: CallbackAdmission,
): HandoffCallback {
  const operations = recipients.map((row) => row.operationId);

  if (
    !active(tx, destination, effect) ||
    effect.authorize(destination, recipients) !== true ||
    !callbackId ||
    operations.length < 1 ||
    operations.length > 3 ||
    new Set(operations).size !== operations.length ||
    new Set(recipients.map((r) => r.target)).size !== operations.length ||
    recipients.some((row) => !row.target) ||
    operations.some((operation) => !operation)
  )
    throw new Error("Invalid handoff callback.");

  const key = waitKey(callbackId);
  const [existing] = findWaitsByKey(tx, { threadId: destination, key });
  const conditionKey = recipientsKey(recipients);

  if (existing) {
    const [condition] = listConditions(tx, [existing.id]);

    if (
      existing.status !== "live" ||
      condition?.conditionKey !== conditionKey ||
      condition.target !== null
    )
      throw new Error("Handoff callback has changed.");

    return { callbackId, destination, waitId: existing.id };
  }

  const wait = insertWait(tx, {
    threadId: destination,
    key,
    generation: 1,
    kind: "event",
    status: "live",
    readiness: "all",
    createdBy: "agent",
    automationId: null,
    ownerAccepted: false,
    forText: "Bot handoff result",
    resumeText: null,
    marker: `[omnyo wait ${randomUUID()}]`,
    deadline: null,
    chainStartAt: now,
    nextCheckAt: null,
    checkIntervalMs: null,
    reminderAt: null,
    questionId: null,
    questionRevision: null,
    coversReceiptIds: [],
    proposalKind: null,
    afterWaitId: null,
    now,
  });

  insertConditions(tx, wait.id, [
    {
      key: conditionKey,
      kind: "event",
      target: null,
      label: "Bot handoff",
      afterSeq: null,
    },
  ]);

  return { callbackId, destination, waitId: wait.id };
}

export function handoffCallbackStatus(
  db: DbQueryConnection,
  ref: HandoffCallback,
) {
  const wait = getWait(db, ref.waitId);

  if (
    !wait ||
    wait.threadId !== ref.destination ||
    wait.key !== waitKey(ref.callbackId) ||
    wait.generation !== 1 ||
    wait.kind !== "event"
  )
    return "unknown";

  if (wait.dispatchKey === wait.key) return "delivered";

  return wait.status === "live" ? "absent" : "revoked";
}

export function withdrawHandoffCallback(
  db: DbConnection,
  ref: HandoffCallback,
  now: number,
) {
  return db.transaction(
    (tx) => {
      if (handoffCallbackStatus(tx, ref) !== "absent") return;

      claimWaitStatus(tx, {
        id: ref.waitId,
        generation: 1,
        from: ["live"],
        now,
        patch: { status: "closed", closedReason: "withdrawn", closedAt: now },
      });
    },
    { behavior: "immediate" },
  );
}

export function returnHandoffOnce(
  db: DbConnection,
  ref: HandoffCallback,
  results: readonly {
    operationId: string;
    target: string;
    outcome: { kind: string; text?: string };
  }[],
  enqueueProtected: (
    tx: DbTransaction,
    destination: string,
    text: string,
  ) => { id: string; threadId: string },
  now: number,
  effect: CallbackAdmission,
) {
  return db.transaction(
    (tx) => {
      const status = handoffCallbackStatus(tx, ref);

      if (status !== "absent") return status;

      if (
        !active(tx, ref.destination, effect) ||
        effect.authorize(ref.destination, results) !== true
      )
        return "revoked" as const;

      const conditions = listConditions(tx, [ref.waitId]);
      const condition = conditions[0];

      if (
        conditions.length !== 1 ||
        !condition ||
        condition.state !== "pending" ||
        condition.target !== null ||
        condition.conditionKey !== recipientsKey(results)
      )
        throw new Error("Unexpected callback recipients.");

      const text = JSON.stringify(results);
      const queued = enqueueProtected(tx, ref.destination, text);

      if (!queued.id || queued.threadId !== ref.destination)
        throw new Error("Incorrect handoff destination.");

      setCondition(tx, {
        waitId: ref.waitId,
        key: condition.conditionKey,
        state: "met",
        result: "Handoff returned",
        now,
      });

      const claimed = claimWaitStatus(tx, {
        id: ref.waitId,
        generation: 1,
        from: ["live"],
        now,
        patch: {
          status: "dispatched",
          dispatchKey: waitKey(ref.callbackId),
          dispatchQueuedMessageId: queued.id,
        },
      });

      if (!claimed)
        throw new Error("Handoff callback changed during delivery.");

      return "delivered" as const;
    },
    { behavior: "immediate" },
  );
}

interface BatchAdmission extends CallbackAdmission {
  callbackId: string;
  transfers: readonly {
    operationId: string;
    target: { assignmentId: string };
  }[];
  lineage: readonly {
    authority: {
      destination: string;
      source: { scope: { projectId: string } };
    };
  }[];
}

interface ReturnAdmission extends CallbackAdmission {
  callbackId: string;
  destination: string;
  results: Parameters<typeof returnHandoffOnce>[2];
}

export function createHandoffCallbacks(
  db: DbConnection,
  enqueue: Parameters<typeof returnHandoffOnce>[3],
  clock: () => number = Date.now,
) {
  function lookup(callbackId: string, destination: string) {
    const waits = findWaitsByKey(db, {
      key: waitKey(callbackId),
      threadId: destination,
    });

    if (waits.length > 1) throw new Error("Ambiguous handoff callback.");
    const [wait] = waits;

    return wait ? { callbackId, destination, waitId: wait.id } : null;
  }

  return {
    reserve(batch: BatchAdmission) {
      const destination = batch.lineage[0]?.authority.destination;

      if (!destination) throw new Error("No handoff destination.");

      return db.transaction(
        (tx) =>
          reserveHandoffCallback(
            tx,
            batch.callbackId,
            destination,
            batch.transfers.map(({ operationId, target }) => ({
              operationId,
              target: target.assignmentId,
            })),
            clock(),
            batch,
          ),
        { behavior: "immediate" },
      );
    },
    async callbackStatus(id: string, destination: string) {
      const ref = lookup(id, destination);

      return ref ? handoffCallbackStatus(db, ref) : ("unknown" as const);
    },
    async withdrawOnce(id: string, destination: string) {
      const ref = lookup(id, destination);

      if (ref) withdrawHandoffCallback(db, ref, clock());
    },
    async deliverOnce(input: ReturnAdmission) {
      const ref = lookup(input.callbackId, input.destination);

      return ref
        ? returnHandoffOnce(db, ref, input.results, enqueue, clock(), input)
        : ("unknown" as const);
    },
  };
}
