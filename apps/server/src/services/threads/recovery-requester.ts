import {
  getLatestStoredThreadEventOfTypes,
  getStoredTurnRequestEventForTurn,
  type DbQueryConnection,
} from "@omnyo/db";
import type { StartedOnBehalfOf } from "@omnyo/domain";
import { z } from "zod";
import {
  wasFailedTurnInputAccepted,
  type FailedTurnRecord,
} from "./turn-failed.js";

const failedCompletion = z.object({
  status: z.enum(["interrupted", "failed"]),
});

function failedTurnId(
  db: DbQueryConnection,
  threadId: string,
  afterSequence: number,
): string | null {
  const terminal = getLatestStoredThreadEventOfTypes(db, {
    threadId,
    types: ["turn/completed", "client/turn/rejected"],
    afterSequence,
  });

  if (terminal?.type !== "turn/completed") return null;

  try {
    return failedCompletion.safeParse(JSON.parse(terminal.data)).success
      ? terminal.turnId
      : null;
  } catch {
    return null;
  }
}

// SAFETY: An unaccepted steer or an older turn cannot delegate for this recovery.
export function recoveryRequester(
  db: DbQueryConnection,
  threadId: string,
  failed: FailedTurnRecord,
  interrupted?: { turnId: string | null; replayInput: boolean },
): StartedOnBehalfOf | null {
  const { request, requestSequence } = failed;

  const senderThreadId =
    request.initiator === "agent"
      ? request.senderThreadId
      : request.initiator === "system"
        ? request.interactionSenderThreadId
        : null;

  if (!senderThreadId || senderThreadId === threadId) return null;

  // INVARIANT: Replaying an undelivered system recovery preserves its already verified sender.
  if (
    request.initiator === "system" &&
    (interrupted?.replayInput ??
      !wasFailedTurnInputAccepted(db, { threadId, failed }))
  )
    return { initiator: "system", senderThreadId };

  const turnId = interrupted
    ? interrupted.turnId
    : failedTurnId(db, threadId, requestSequence);

  if (turnId === null) return null;
  const accepted = getStoredTurnRequestEventForTurn(db, { threadId, turnId });

  return accepted?.sequence === requestSequence
    ? { initiator: "system", senderThreadId }
    : null;
}
