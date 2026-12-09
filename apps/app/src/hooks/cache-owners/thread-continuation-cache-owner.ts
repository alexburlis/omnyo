import type { QueryClient } from "@tanstack/react-query";
import type { ThreadListEntry } from "@omnyo/domain";
import type {
  ThreadContinueResponse,
  ThreadContinueState,
  ThreadResponse,
} from "@omnyo/server-contract";
import { startInboxTurn, startInboxTurns } from "@/lib/inbox-predictions";
import {
  threadContinuationsQueryKey,
  threadQueryKey,
} from "../queries/query-keys";
import {
  predictInboxSnapshot,
  readPredictedInboxSnapshot,
  type InboxPrediction,
} from "./inbox-snapshot-cache-owner";
import { withLocalThreadWork } from "./local-thread-work";
import {
  beginPendingComposerStatus,
  cancelPendingComposerThreadStatusReads,
  settlePendingComposerStatus,
} from "./pending-composer-cache-owner";
import {
  getCachedSidebarNavigationThreads,
  updateCachedThread,
} from "./query-cache";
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

export async function invalidateAllThreadContinuations(
  queryClient: QueryClient,
  threadIds: readonly string[],
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: threadContinuationsQueryKey() }),
    ...threadIds.map((threadId) =>
      queryClient.invalidateQueries({ queryKey: threadQueryKey(threadId) }),
    ),
  ]);
}

/**
 * Collects unique failed thread IDs across the cached inbox snapshot and sidebar thread list.
 */
export function collectCachedFailedThreadIds(
  queryClient: QueryClient,
): string[] {
  const failedIds = new Set<string>();
  const snapshot = readPredictedInboxSnapshot(queryClient);

  for (const entry of snapshot?.inbox ?? []) {
    if (
      entry.card?.kind === "problem" ||
      entry.state === "failed" ||
      entry.reason.kind === "failure"
    ) {
      failedIds.add(entry.card?.failure?.threadId ?? entry.threadId);
      failedIds.add(entry.threadId);
    }
  }

  for (const entry of snapshot?.waiting ?? []) {
    if (entry.waiting?.retry != null) {
      failedIds.add(entry.threadId);
    }
  }

  for (const thread of getCachedSidebarNavigationThreads(queryClient)) {
    if (thread.status === "error" || thread.work?.primary.label === "failed") {
      failedIds.add(thread.id);
    }
  }

  return [...failedIds];
}

export interface ContinueThreadTransaction {
  threadId: string;
  token: string;
  previousThread: ThreadResponse | undefined;
  optimisticThreadDataUpdateCount: number | null;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  inboxPrediction: InboxPrediction;
}

export interface ContinueThreadsTransaction {
  transactions: Map<string, Omit<ContinueThreadTransaction, "inboxPrediction">>;
  inboxPrediction: InboxPrediction;
  threadIds: readonly string[];
}

const BLOCKED_CONTINUE_ACTIONS: ReadonlySet<ThreadContinueState["action"]> =
  new Set(["unavailable", "restore-workspace"]);

const STARTS_TURN: ReadonlySet<ThreadContinueState["action"]> = new Set([
  "retry",
  "continue",
  "retry-queued",
  "startup",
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

  if (state !== undefined) {
    if (BLOCKED_CONTINUE_ACTIONS.has(state.action)) {
      return false;
    }

    if (
      !state.available &&
      !state.canRetryNow &&
      !STARTS_TURN.has(state.action)
    ) {
      return false;
    }
  }

  return (
    predictCachedThreadSendWait(queryClient, {
      id: threadId,
      mode: "auto",
      sendNow: true,
    }) === undefined
  );
}

function beginPerThreadCacheState(
  queryClient: QueryClient,
  threadId: string,
): Omit<ContinueThreadTransaction, "inboxPrediction"> | null {
  if (!predictsContinuedTurn(queryClient, threadId)) return null;

  void cancelPendingComposerThreadStatusReads(queryClient, threadId);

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
  };
}

function revertPerThreadCacheState(
  queryClient: QueryClient,
  transaction: Omit<ContinueThreadTransaction, "inboxPrediction">,
  outcome: "queued" | "failed",
): void {
  const { threadId, token } = transaction;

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

export function beginContinueThreadTransaction(
  queryClient: QueryClient,
  threadId: string,
): ContinueThreadTransaction | null {
  const base = beginPerThreadCacheState(queryClient, threadId);

  if (base === null) return null;

  return {
    ...base,
    inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurn(snapshot, threadId, { clearsFailure: true }),
    ),
  };
}

/**
 * Starts an optimistic transition across all candidate threads in one atomic inbox update.
 */
export function beginContinueThreadsTransaction(
  queryClient: QueryClient,
  threadIds: readonly string[],
): ContinueThreadsTransaction {
  const transactions = new Map<
    string,
    Omit<ContinueThreadTransaction, "inboxPrediction">
  >();

  const startedIds: string[] = [];

  for (const threadId of new Set(threadIds)) {
    const entry = beginPerThreadCacheState(queryClient, threadId);

    if (entry !== null) {
      transactions.set(threadId, entry);
      startedIds.push(threadId);
    }
  }

  return {
    threadIds: startedIds,
    transactions,
    inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurns(snapshot, startedIds, { clearsFailure: true }),
    ),
  };
}

function revertContinueThreadTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadTransaction,
  outcome: "queued" | "failed",
): void {
  transaction.inboxPrediction.discard();
  revertPerThreadCacheState(queryClient, transaction, outcome);
}

export function rollbackContinueThreadTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadTransaction | null | undefined,
): void {
  if (transaction)
    revertContinueThreadTransaction(queryClient, transaction, "failed");
}

export function rollbackContinueThreadsTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadsTransaction | null | undefined,
): void {
  if (!transaction) return;

  transaction.inboxPrediction.discard();

  for (const entry of transaction.transactions.values()) {
    revertPerThreadCacheState(queryClient, entry, "failed");
  }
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

/**
 * Keeps succeeded batch continuations running while reverting only individual failed/blocked threads.
 */
export function settleContinueThreadsTransaction(
  queryClient: QueryClient,
  transaction: ContinueThreadsTransaction | null | undefined,
  results: readonly ThreadContinueResponse[],
): void {
  if (!transaction) return;

  const byId = new Map(results.map((result) => [result.threadId, result]));
  const failedIds: string[] = [];

  for (const [threadId, entry] of transaction.transactions) {
    const result = byId.get(threadId);

    if (result?.outcome === "sent") {
      settlePendingComposerStatus(queryClient, threadId, entry.token, "sent");
      continue;
    }

    const revertOutcome = result?.outcome === "queued" ? "queued" : "failed";

    revertPerThreadCacheState(queryClient, entry, revertOutcome);
    failedIds.push(threadId);
  }

  transaction.inboxPrediction.discard();

  const succeededIds = transaction.threadIds.filter(
    (id) => !failedIds.includes(id),
  );

  if (succeededIds.length > 0) {
    predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurns(snapshot, succeededIds, { clearsFailure: true }),
    ).settle();
  }
}
