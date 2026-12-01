import type { QueryClient } from "@tanstack/react-query";
import type { ThreadListEntry } from "@omnyo/domain";
import type {
  ThreadContinueResponse,
  ThreadContinueState,
  ThreadResponse,
} from "@omnyo/server-contract";
import { startInboxTurn } from "@/lib/inbox-predictions";
import {
  threadContinuationsQueryKey,
  threadQueryKey,
} from "../queries/query-keys";
import {
  predictInboxSnapshot,
  type InboxPrediction,
} from "./inbox-snapshot-cache-owner";
import { withLocalThreadWork } from "./local-thread-work";
import {
  beginPendingComposerStatus,
  cancelPendingComposerThreadStatusReads,
  settlePendingComposerStatus,
} from "./pending-composer-cache-owner";
import { updateCachedThread } from "./query-cache";
import { predictCachedThreadSendWait } from "./thread-runtime-cache-owner";
import {
  projectCachedThreadListEntries,
  restoreCachedThreadListEntries,
} from "./thread-answer-cache-owner";

export function threadContinuationQueryKey(threadId: string) {
  return [...threadContinuationsQueryKey(), threadId];
}

export async function invalidateThreadContinuation(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: threadContinuationQueryKey(threadId),
    }),
    queryClient.invalidateQueries({ queryKey: threadQueryKey(threadId) }),
  ]);
}

export interface ContinueThreadTransaction {
  threadId: string;
  token: string;
  previousThread: ThreadResponse | undefined;
  optimisticThreadDataUpdateCount: number | null;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  inboxPrediction: InboxPrediction;
}

const STARTS_TURN: ReadonlySet<ThreadContinueState["action"]> = new Set([
  "retry",
  "continue",
]);

let nextContinueToken = 0;

function runningThread<T extends ThreadResponse | ThreadListEntry>(
  thread: T,
): T {
  return withLocalThreadWork({
    ...thread,
    status: "active",
    runtime: {
      ...thread.runtime,
      displayStatus:
        thread.runtime.displayStatus === "waiting-for-host"
          ? "waiting-for-host"
          : "active",
    },
  });
}

function predictsContinuedTurn(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  const state = queryClient.getQueryData<ThreadContinueState>(
    threadContinuationQueryKey(threadId),
  );

  return (
    state !== undefined &&
    state.available &&
    !state.pending &&
    STARTS_TURN.has(state.action) &&
    predictCachedThreadSendWait(queryClient, { id: threadId, mode: "auto" }) ===
      undefined
  );
}

export async function beginContinueThreadTransaction(
  queryClient: QueryClient,
  threadId: string,
): Promise<ContinueThreadTransaction | null> {
  if (!predictsContinuedTurn(queryClient, threadId)) return null;

  await cancelPendingComposerThreadStatusReads(queryClient, threadId);

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(threadId),
  );

  nextContinueToken += 1;
  const token = `continue:${threadId}:${nextContinueToken}`;

  beginPendingComposerStatus(queryClient, threadId, token, "active", {
    cancelReads: false,
    previous: previousThread,
  });

  const listRollback = projectCachedThreadListEntries(
    queryClient,
    threadId,
    runningThread,
  );

  updateCachedThread(queryClient, threadId, runningThread);

  return {
    threadId,
    token,
    previousThread,
    optimisticThreadDataUpdateCount:
      queryClient.getQueryState(threadQueryKey(threadId))?.dataUpdateCount ??
      null,
    listRollback,
    inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurn(snapshot, threadId, { clearsFailure: true }),
    ),
  };
}

function revertContinueThreadTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadTransaction,
  outcome: "queued" | "failed",
): void {
  const { threadId, token } = transaction;
  transaction.inboxPrediction.discard();

  void cancelPendingComposerThreadStatusReads(queryClient, threadId);

  restoreCachedThreadListEntries(queryClient, transaction.listRollback);

  if (
    transaction.previousThread !== undefined &&
    transaction.optimisticThreadDataUpdateCount !== null &&
    queryClient.getQueryState(threadQueryKey(threadId))?.dataUpdateCount ===
      transaction.optimisticThreadDataUpdateCount
  )
    queryClient.setQueryData<ThreadResponse>(
      threadQueryKey(threadId),
      transaction.previousThread,
    );

  settlePendingComposerStatus(queryClient, threadId, token, outcome, {
    cancelReads: false,
  });
}

export function rollbackContinueThreadTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadTransaction | null | undefined,
): void {
  if (transaction)
    revertContinueThreadTransaction(queryClient, transaction, "failed");
}

export function settleContinueThreadTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadTransaction | null | undefined,
  outcome: ThreadContinueResponse["outcome"],
): void {
  if (!transaction) return;

  switch (outcome) {
    case "sent":
      transaction.inboxPrediction.settle();
      settlePendingComposerStatus(
        queryClient,
        transaction.threadId,
        transaction.token,
        "sent",
      );

      return;
    case "queued":
      revertContinueThreadTransaction(queryClient, transaction, "queued");

      return;
    case "pending":
    case "blocked":
      revertContinueThreadTransaction(queryClient, transaction, "failed");
  }
}
