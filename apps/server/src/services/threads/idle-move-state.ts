import {
  findStoredEventRow,
  getLatestCompletedThreadContextClearSequence,
  threadIdleMoves,
  type DbQueryConnection,
  getThread,
} from "@omnyo/db";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import {
  pathLooksRuntimeReadable,
  type Thread,
  type PromptInput,
} from "@omnyo/domain";
import { getEnvironment } from "@omnyo/db";
import { ApiError } from "../../errors.js";

/** A draft kept by the editor must prove its destination on the first send. */
export function assertIdleDraft(
  db: DbQueryConnection,
  thread: Thread,
  payload: { expectedEnvironmentId?: string; input: PromptInput[] },
) {
  if (!pendingIdleHistory(db, thread.id)) return;

  if (
    !thread.environmentId ||
    payload.expectedEnvironmentId !== thread.environmentId
  )
    idleConflict("Refresh this chat on the new machine before sending.");
  const target = getEnvironment(db, thread.environmentId)?.hostId;

  for (const item of payload.input) {
    if (
      (item.type === "localImage" || item.type === "localFile") &&
      pathLooksRuntimeReadable(item.path) &&
      (!target || item.hostId !== target)
    )
      idleConflict(
        "This draft contains a machine-local file. Reattach it on the new machine.",
      );

    if (
      item.type === "text" &&
      item.mentions.some(
        ({ resource }) =>
          (resource.kind === "path" || resource.kind === "attachment") &&
          pathLooksRuntimeReadable(resource.path),
      )
    )
      idleConflict(
        "Replace the draft’s absolute path mention with a file on the new machine.",
      );
  }
}

export function idleConflict(message: string): never {
  throw new ApiError(409, "placement_refused", message);
}

export function idleMoveAttempt(db: DbQueryConnection, threadId: string) {
  return db
    .select()
    .from(threadIdleMoves)
    .where(
      and(
        eq(threadIdleMoves.threadId, threadId),
        eq(threadIdleMoves.status, "preparing"),
      ),
    )
    .get();
}

export function assertIdlePlacement(
  db: DbQueryConnection,
  thread: Pick<Thread, "id" | "environmentId">,
  expected?: string,
) {
  if (idleMoveAttempt(db, thread.id))
    idleConflict(
      "A machine move is in progress. Your message has not been sent.",
    );

  if (
    (expected !== undefined && expected !== thread.environmentId) ||
    getThread(db, thread.id)?.environmentId !== thread.environmentId
  )
    idleConflict("The chat changed machines. Refresh before sending.");
}

/** The first confirmed turn consumes the reference. A failed preflight or queued request cannot consume it. */
export function pendingIdleHistory(db: DbQueryConnection, threadId: string) {
  const sequence = db
    .select({ sequence: threadIdleMoves.sequence })
    .from(threadIdleMoves)
    .where(
      and(
        eq(threadIdleMoves.threadId, threadId),
        isNotNull(threadIdleMoves.sequence),
      ),
    )
    .orderBy(desc(threadIdleMoves.sequence))
    .limit(1)
    .get()?.sequence;

  if (
    !sequence ||
    (getLatestCompletedThreadContextClearSequence(db, { threadId }) ?? 0) >
      sequence ||
    findStoredEventRow(db, {
      threadId,
      type: "turn/started",
      afterSequence: sequence,
    }) ||
    findStoredEventRow(db, {
      threadId,
      type: "turn/input/accepted",
      afterSequence: sequence,
    })
  )
    return null;

  return sequence;
}
