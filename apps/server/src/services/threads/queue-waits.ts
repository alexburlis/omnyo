import {
  clearQueuedThreadMessageWaitingOn,
  createUniqueQueuedThreadMessageInTransaction,
  QueuedMessageThreadUnavailableError,
  getQueuedThreadMessage,
  requeueClaimedQueuedThreadMessages,
  type ClaimedQueuedThreadMessageRow,
  type DbConnection,
  type DbNotifier,
  type DbQueryConnection,
  type QueuedThreadMessageRow,
} from "@omnyo/db";
import type {
  PromptInput,
  QueuedMessageDeliveryMode,
  QueuedMessagePayload,
  QueuedMessageSystemNotice,
  QueuedMessageWaitingOn,
  ResolvedThreadExecutionOptions,
  StartedOnBehalfOf,
  Thread,
  ThreadCreateOrigin,
  ThreadQueuedMessage,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import {
  emitPluginMessageDispatched,
  emitPluginMessageQueued,
} from "../plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import {
  assertThreadHostAcceptsWork,
  type HostIsolationSource,
} from "./thread-host-admission.js";

type QueueWaitDeps = {
  db: DbQueryConnection;
  hub: DbNotifier;
  hostSessions?: HostIsolationSource;
};

export const QUEUED_MESSAGE_CLAIM_LOST_CODE = "queued_message_claim_lost";

export const QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE =
  "queued_message_auto_send_paused";

const preemptableQueuedMessageClaimTokens = new Set<string>();

export function addPreemptableQueuedMessageClaims(
  claims: readonly { claimToken: string }[],
): void {
  for (const claim of claims) {
    preemptableQueuedMessageClaimTokens.add(claim.claimToken);
  }
}

export function stopPreemptableQueuedMessageClaims(
  claims: readonly { claimToken: string }[],
): void {
  for (const claim of claims) {
    preemptableQueuedMessageClaimTokens.delete(claim.claimToken);
  }
}

export function isPreemptableQueuedMessageClaim(
  claimToken: string | null | undefined,
): boolean {
  return (
    typeof claimToken === "string" &&
    preemptableQueuedMessageClaimTokens.has(claimToken)
  );
}

export function preemptableQueuedMessageClaims(): ReadonlySet<string> {
  return preemptableQueuedMessageClaimTokens;
}

export function createQueuedMessageClaimLostError(): ApiError {
  return new ApiError(
    409,
    QUEUED_MESSAGE_CLAIM_LOST_CODE,
    "Queued message claim expired before it could be sent",
  );
}

export function createQueuedMessageAutoSendPausedError(): ApiError {
  return new ApiError(
    409,
    QUEUED_MESSAGE_AUTO_SEND_PAUSED_CODE,
    "Queued message auto-send was paused by a manual stop",
  );
}

export interface SettleQueueRowArgs {
  row: QueuedThreadMessageRow;
}

export interface QueuedDispatchMessage {
  input: PromptInput[];
  execution: ResolvedThreadExecutionOptions;
  senderThreadId: string | null;

  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  requestedBy: StartedOnBehalfOf | null;
  payload: QueuedMessagePayload;

  systemNotice: QueuedMessageSystemNotice | null;
  deliveryMode: QueuedMessageDeliveryMode;
}

export interface RecordQueuedMessageWaitArgs {
  thread: Thread;
  message: QueuedDispatchMessage;
  waitingOn: QueuedMessageWaitingOn;

  sendAt: number | null;

  claimed: readonly ClaimedQueuedThreadMessageRow[] | null;
}

function recordQueuedMessageWaitInternal(
  deps: QueueWaitDeps,
  args: RecordQueuedMessageWaitArgs,
): ThreadQueuedMessage | null {
  const claimed = args.claimed ?? [];
  const leadClaim = claimed[0];
  let row: QueuedThreadMessageRow | null;

  if (leadClaim === undefined) {
    const queued = deps.db.transaction(
      (tx) => {
        assertThreadHostAcceptsWork(
          tx,
          args.thread,
          undefined,
          deps.hostSessions,
        );

        return createUniqueQueuedThreadMessageInTransaction(tx, {
          threadId: args.thread.id,
          content: args.message.input,
          senderThreadId: args.message.senderThreadId,
          origin: args.message.origin,
          originPluginId: args.message.originPluginId,
          requestedBy: args.message.requestedBy,
          model: args.message.execution.model,
          reasoningLevel: args.message.execution.reasoningLevel,
          permissionMode: args.message.execution.permissionMode,
          serviceTier: args.message.execution.serviceTier,
          waitingOn: args.waitingOn,
          sendAt: args.sendAt,
          payload: args.message.payload,
          systemNotice: args.message.systemNotice,
          deliveryMode: args.message.deliveryMode,
        });
      },
      { behavior: "immediate" },
    );

    if (!queued.created) return toThreadQueuedMessage(queued.row);
    row = queued.row;
  } else {
    row = requeueClaimedQueuedThreadMessages(deps.db, deps.hub, {
      claims: claimed.map((claim) => ({
        id: claim.id,
        claimToken: claim.claimToken,
      })),
      threadId: args.thread.id,
      waitingOn: args.waitingOn,
      sendAt: args.sendAt,
    });
  }

  if (row === null) {
    return null;
  }

  const entry = toThreadQueuedMessage(row);
  emitPluginMessageQueued(entry);
  deps.hub.notifyThread(
    args.thread.id,
    ["queue-changed"],
    audienceForThread(deps.db, args.thread.id),
  );

  return entry;
}

export function recordQueuedMessageWait(
  deps: QueueWaitDeps,
  args: RecordQueuedMessageWaitArgs,
): ThreadQueuedMessage | null {
  try {
    return recordQueuedMessageWaitInternal(deps, args);
  } catch (error) {
    if (error instanceof QueuedMessageThreadUnavailableError) {
      throw new ApiError(409, "thread_not_writable", error.message);
    }

    throw error;
  }
}

export function settleQueueRowDispatched(args: SettleQueueRowArgs): void {
  emitPluginMessageDispatched(toThreadQueuedMessage(args.row));
}

export function clearQueuedMessageWait(
  deps: { db: DbConnection; hub: DbNotifier },
  args: { queuedMessageId: string; threadId: string },
): QueuedThreadMessageRow | null {
  const row = getQueuedThreadMessage(deps.db, args.queuedMessageId);

  return clearQueuedThreadMessageWaitingOn(deps.db, deps.hub, {
    id: args.queuedMessageId,
    threadId: args.threadId,
    ...(row !== null && row.sendAt !== null && row.sendAt > Date.now()
      ? { retainSendAt: row.sendAt }
      : {}),
  });
}
