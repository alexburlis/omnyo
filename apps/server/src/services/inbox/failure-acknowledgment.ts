import {
  applyThreadLifecycleEventInTransaction,
  getActiveStoredTurnId,
  getLastStoredTurnRequestEvent,
  getLatestStoredThreadEventOfTypes,
  getStoredTurnRequestEventForTurn,
  listPendingInteractionsByThread,
  queuedThreadMessages,
  threadQuestions,
  type DbQueryConnection,
} from "@omnyo/db";
import {
  FAILURE_ERROR_CODES,
  type InboxFailureAcknowledgeRequest,
  type InboxFailureAcknowledgeResponse,
  type InboxFailureView,
  type Thread,
} from "@omnyo/domain";
import { and, eq } from "drizzle-orm";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { isThreadContinuationInFlight } from "../threads/thread-continuation-admission.js";
import { parseStoredTurnRequestEvent } from "../threads/thread-events.js";
import {
  hasLiveThreadStartInFlight,
  hasLiveThreadStopInFlight,
  threadCommandFailureCode,
} from "../threads/thread-lifecycle.js";
import { parseStoredSystemError } from "../threads/turn-failed.js";
import type { InboxActor } from "./actor.js";
import { getInboxThread, inboxRootOf, isInboxDomainRoot } from "./family.js";
import {
  getFailure,
  getLatestThreadFailure,
  getOpenTurnMark,
  insertReceipt,
  listActiveProducers,
  listOpenWaits,
  listOwnerInputs,
  setReceiptsHandled,
  updateFailure,
  type FailureRow,
} from "./store.js";

export function toFailureView(failure: FailureRow): InboxFailureView {
  return {
    id: failure.id,
    threadId: failure.threadId,
    turnId: failure.turnId,
    requestId: failure.requestId,
    state: failure.state,
    reason: failure.reason,
    resolvedBy: failure.resolvedBy,
  };
}

function refuse(message: string): never {
  throw new ApiError(409, "failure_acknowledgment_refused", message);
}

export function requireFailureActor(
  db: DbQueryConnection,
  threadId: string,
  actor: InboxActor,
): void {
  if (actor.kind === "owner") return;

  const thread = getInboxThread(db, threadId);

  const caller =
    actor.kind === "thread" ? getInboxThread(db, actor.threadId) : null;

  const root = inboxRootOf(db, threadId);

  if (
    thread !== null &&
    caller !== null &&
    caller.deletedAt === null &&
    caller.id !== thread.id &&
    (caller.id === (thread.parentThreadId ?? thread.lifecycleOwnerThreadId) ||
      caller.id === root?.id)
  )
    return;

  throw new ApiError(
    403,
    "failure_acknowledgment_forbidden",
    "Only the owner or this chat's existing parent or root can acknowledge its failure.",
  );
}

function requireInactiveTarget(db: DbQueryConnection, threadId: string) {
  const thread = getInboxThread(db, threadId);

  if (
    thread === null ||
    (thread.status !== "idle" && thread.status !== "error") ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    hasLiveThreadStartInFlight(threadId) ||
    hasLiveThreadStopInFlight(threadId) ||
    isThreadContinuationInFlight(threadId) ||
    getActiveStoredTurnId(db, threadId) !== null ||
    getOpenTurnMark(db, threadId) !== null
  )
    refuse("The chat must be inactive with no turn or recovery in flight.");

  if (
    db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, threadId))
      .get() !== undefined ||
    listPendingInteractionsByThread(db, {
      threadId,
      statuses: ["pending", "resolving"],
    }).length > 0 ||
    db
      .select({ id: threadQuestions.id })
      .from(threadQuestions)
      .where(
        and(
          eq(threadQuestions.threadId, threadId),
          eq(threadQuestions.state, "open"),
        ),
      )
      .get() !== undefined ||
    listOpenWaits(db, [threadId]).length > 0 ||
    listActiveProducers(db, [threadId]).length > 0 ||
    listOwnerInputs(db, { threadIds: [threadId], states: ["running"] }).length >
      0
  )
    refuse(
      "The chat still has queued work, input, a wait or an active producer.",
    );

  return thread;
}

function verifyFailureHistory(
  db: DbQueryConnection,
  failure: FailureRow,
): string {
  const threadId = failure.threadId;
  const latest = getLastStoredTurnRequestEvent(db, threadId);

  if (failure.turnId === null) {
    const setup = getLatestStoredThreadEventOfTypes(db, {
      threadId,
      types: ["system/error"],
      afterSequence: latest?.sequence ?? 0,
    });

    const error = parseStoredSystemError(setup);

    if (
      setup?.turnId !== null ||
      !error ||
      getLatestStoredThreadEventOfTypes(db, {
        threadId,
        types: ["turn/started"],
        afterSequence: 0,
      }) !== null
    )
      refuse("The failure is not an initial startup failure.");

    if (
      error.code === FAILURE_ERROR_CODES.threadProvisioningFailed &&
      failure.errorCode === error.code &&
      failure.requestId === null
    )
      return `workspace setup before the first turn (event ${setup.sequence})`;

    if (
      error.code !== FAILURE_ERROR_CODES.threadCommandFailed ||
      latest === null ||
      failure.requestId !== parseStoredTurnRequestEvent(latest).requestId ||
      failure.errorCode !==
        threadCommandFailureCode(error.commandErrorCode, error.errorInfo)
    )
      refuse("The startup failure does not match the latest request.");

    return `startup before the first turn (event ${setup.sequence}, request ${failure.requestId})`;
  }

  const stored = getStoredTurnRequestEventForTurn(db, {
    threadId,
    turnId: failure.turnId,
  });

  if (stored === null)
    refuse("The failure's stored turn request could not be identified.");

  const request = parseStoredTurnRequestEvent(stored);

  if (
    (failure.requestId !== null && failure.requestId !== request.requestId) ||
    latest?.sequence !== stored.sequence
  )
    refuse("The failure's stored request has changed.");

  return `turn ${failure.turnId}, request ${request.requestId}`;
}

export function acknowledgeFailure(
  deps: Pick<AppDeps, "db" | "hub">,
  args: InboxFailureAcknowledgeRequest & {
    threadId: string;
    failureId: string;
    actor: InboxActor;
    now: number;
  },
): { response: InboxFailureAcknowledgeResponse; settledThread: Thread | null } {
  return deps.db.transaction(
    (tx) => {
      requireFailureActor(tx, args.threadId, args.actor);
      const target = requireInactiveTarget(tx, args.threadId);
      const failure = getFailure(tx, args.failureId);

      if (failure === null || failure.threadId !== args.threadId)
        throw new ApiError(404, "failure_not_found", "Failure not found.");

      if (
        failure.turnId !== args.turnId ||
        getLatestThreadFailure(tx, args.threadId)?.id !== failure.id
      )
        refuse("The failure or its stored turn has changed.");

      const identity = verifyFailureHistory(tx, failure);

      if (failure.state === "resolved") {
        if (failure.resolvedBy !== "acknowledged")
          refuse("This failure was resolved by another action.");

        return {
          response: { failure: toFailureView(failure), acknowledged: false },
          settledThread: null,
        };
      }

      if (
        failure.state !== "actionable" ||
        failure.retryQueuedMessageId !== null ||
        failure.decisionDeadline !== null
      )
        refuse("The failure still has a retry decision or scheduled recovery.");

      const actorLabel =
        args.actor.kind === "thread"
          ? `parent chat ${args.actor.threadId}`
          : "owner";

      const resolvedReceiptIds = [
        ...(failure.receiptId === null ? [] : [failure.receiptId]),
      ];

      if (isInboxDomainRoot(target)) {
        const receipt = insertReceipt(tx, {
          threadId: args.threadId,
          rootThreadId: target.id,
          cause: "result",
          summary: `Acknowledged failure ${failure.id} for ${identity}, by ${actorLabel}: ${args.reason}`,
          outcomeRef: failure.id,
          waitId: null,
          coveredInputIds: [],
          now: args.now,
        });

        resolvedReceiptIds.unshift(receipt.id);
      }

      if (resolvedReceiptIds.length > 0)
        setReceiptsHandled(tx, {
          ids: resolvedReceiptIds,
          moveId: null,
          now: args.now,
        });

      const resolved = updateFailure(
        tx,
        failure.id,
        { state: "resolved", resolvedBy: "acknowledged", resolvedAt: args.now },
        args.now,
      );

      if (resolved === null) refuse("The failure no longer exists.");

      let settledThread: Thread | null = null;

      if (target.status === "error") {
        const transition = applyThreadLifecycleEventInTransaction(
          tx,
          deps.hub,
          {
            threadId: target.id,
            event: { type: "failure.acknowledged" },
          },
        );

        if (!transition.applied)
          refuse("The chat changed while acknowledging its failure.");

        settledThread = transition.thread;
      }

      return {
        response: { failure: toFailureView(resolved), acknowledged: true },
        settledThread,
      };
    },
    { behavior: "immediate" },
  );
}
