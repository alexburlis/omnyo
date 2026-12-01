import type { QueryClient } from "@tanstack/react-query";
import {
  type QueuedMessageWork,
  type ThreadListEntry,
  type ThreadRuntimeState,
  type ThreadStatus,
  type ThreadWorkSummary,
} from "@omnyo/domain";
import type {
  ThreadQueuedMessageListResponse,
  ThreadResponse,
} from "@omnyo/server-contract";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { queueInboxSend, startInboxTurn } from "@/lib/inbox-predictions";
import {
  predictInboxSnapshot,
  type InboxPrediction,
} from "./inbox-snapshot-cache-owner";
import {
  projectCachedThreadListEntries,
  restoreCachedThreadListEntries,
} from "./thread-answer-cache-owner";
import {
  localQueuedMessageWork,
  withLocalThreadWork,
} from "./local-thread-work";
import { predictCachedThreadSendWait } from "./dispatch-readiness-cache-owner";
import {
  retainPendingComposerThreadState,
  settlePendingComposerThreadState,
} from "./pending-composer-cache-owner";
import {
  applyToCachedThreadListsAndSidebarNavigation,
  getCachedSidebarNavigationThreads,
  updateCachedThread,
} from "./query-cache";
import {
  sidebarNavigationQueryKey,
  threadDetailBootstrapQueryKey,
  threadQueuedMessagesQueryKey,
  threadQueryKey,
  threadsQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";

export interface OutboxThreadPrediction {
  startsTurn: boolean;
  settle: () => void;
  discard: () => void;
}

interface OutboxWorkThread {
  id: string;
  status: ThreadStatus;
  runtime: ThreadRuntimeState;
  work?: ThreadWorkSummary | null;
}

function withAcceptedTurnStatus<
  T extends { status: ThreadStatus; runtime: ThreadRuntimeState },
>(thread: T): T {
  return {
    ...thread,
    status: "active",
    runtime: {
      ...thread.runtime,
      displayStatus:
        thread.runtime.displayStatus === "waiting-for-host"
          ? "waiting-for-host"
          : "active",
    },
  };
}

export function beginOutboxThreadMessageTransaction({
  queryClient,
  threadId,
  submissionId,
  connected,
}: {
  queryClient: QueryClient;
  threadId: string;
  submissionId: string;
  connected: boolean;
}): OutboxThreadPrediction {
  const token = `outbox:${submissionId}`;

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(threadId),
  );

  const sidebarThread = getCachedSidebarNavigationThreads(queryClient).find(
    (current) => current.id === threadId,
  );

  const thread = previousThread ?? sidebarThread;
  const work = previousThread?.work ?? sidebarThread?.work ?? null;

  const alreadyRunning =
    thread !== undefined &&
    thread.runtime.displayStatus !== "waiting-for-host" &&
    (thread.status === "active" ||
      thread.status === "starting" ||
      thread.runtime.displayStatus === "provisioning");

  const hasFailure =
    thread?.status === "error" || (work?.failures.length ?? 0) > 0;

  const hasRequiredInput =
    sidebarThread?.hasPendingInteraction === true ||
    (work?.requiredInput.length ?? 0) > 0;

  const inboxFallback =
    thread === undefined
      ? undefined
      : {
          projectId: thread.projectId,
          title: getThreadDisplayTitle(thread),
          shelved: thread.shelvedAt !== null,
          sortAt: Date.now(),
        };

  let finished = false;

  const refresh = () => {
    for (const queryKey of [
      sidebarNavigationQueryKey(),
      threadsQueryKey(),
      threadQueryKey(threadId),
      threadQueuedMessagesQueryKey(threadId),
    ])
      void queryClient.invalidateQueries({ queryKey });
  };

  const onceRefresh = () => {
    if (finished) return;
    finished = true;
    refresh();
  };

  const cancelReads = () => {
    for (const queryKey of [
      sidebarNavigationQueryKey(),
      threadsQueryKey(),
      threadQueryKey(threadId),
      threadDetailBootstrapQueryKey(threadId),
    ])
      void queryClient.cancelQueries({ queryKey });
  };

  const withoutLocalWork = <T extends OutboxWorkThread>(current: T): T => {
    const currentWork = current.work;

    if (
      currentWork == null ||
      ![...currentWork.activity, ...currentWork.waits].some(
        (item) => item.id === token,
      )
    )
      return current;

    const projected = withLocalThreadWork(
      {
        ...current,
        work: {
          ...currentWork,
          activity: currentWork.activity.filter((item) => item.id !== token),
          waits: currentWork.waits.filter((item) => item.id !== token),
        },
      },
      [],
      { preserveFailures: true },
    );

    return "queuedWork" in projected
      ? {
          ...projected,
          queuedWork:
            projected.work.activity.some((item) => item.kind === "queue") ||
            projected.work.waits.some((item) =>
              item.id.startsWith("outbox:"),
            ) ||
            (queryClient.getQueryData<ThreadQueuedMessageListResponse>(
              threadQueuedMessagesQueryKey(threadId),
            )?.length ?? 0) > 0
              ? "waiting"
              : "none",
        }
      : projected;
  };

  const beginQueuedFact = (
    fact: QueuedMessageWork,
    options: {
      markWaiting: boolean;
      inboxPrediction: InboxPrediction | null;
    },
  ): OutboxThreadPrediction => {
    cancelReads();
    retainPendingComposerThreadState(
      queryClient,
      threadId,
      token,
      "queued",
      thread,
      null,
      fact,
    );

    const rollback = projectCachedThreadListEntries(
      queryClient,
      threadId,
      (current) =>
        withLocalThreadWork<ThreadListEntry>(
          options.markWaiting ? { ...current, queuedWork: "waiting" } : current,
          [fact],
          { preserveFailures: true },
        ),
    );

    updateCachedThread(queryClient, threadId, (current) =>
      withLocalThreadWork(current, [fact], { preserveFailures: true }),
    );

    const dataUpdateCount = queryClient.getQueryState(
      threadQueryKey(threadId),
    )?.dataUpdateCount;

    return {
      startsTurn: false,
      settle() {
        if (finished) return;
        finished = true;
        settlePendingComposerThreadState(
          queryClient,
          threadId,
          token,
          "queued",
        );
        options.inboxPrediction?.settle();
        refresh();
      },
      discard() {
        if (finished) return;
        finished = true;
        settlePendingComposerThreadState(
          queryClient,
          threadId,
          token,
          "failed",
        );
        options.inboxPrediction?.discard();
        restoreCachedThreadListEntries(queryClient, rollback);
        applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
          threads.map((current) =>
            current.id === threadId ? withoutLocalWork(current) : current,
          ),
        );

        if (
          previousThread !== undefined &&
          queryClient.getQueryState(threadQueryKey(threadId))
            ?.dataUpdateCount === dataUpdateCount
        )
          queryClient.setQueryData(threadQueryKey(threadId), previousThread);
        else updateCachedThread(queryClient, threadId, withoutLocalWork);
        refresh();
      },
    };
  };

  if (!connected) {
    const reason = "Waiting for a connection to send your message.";

    const fact: QueuedMessageWork = {
      kind: "wait",
      wait: {
        id: token,
        reason,
        actor: { kind: "external", id: null, label: "Message delivery" },
      },
    };

    return beginQueuedFact(fact, {
      markWaiting: true,
      inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
        queueInboxSend(snapshot, threadId, reason, inboxFallback),
      ),
    });
  }

  if (alreadyRunning || hasFailure || hasRequiredInput) {
    return {
      startsTurn: false,
      settle: onceRefresh,
      discard: onceRefresh,
    };
  }

  const predictedWait = predictCachedThreadSendWait(queryClient, {
    id: threadId,
    mode: "queue-if-active",
  });

  if (predictedWait !== undefined) {
    const waitThread: OutboxWorkThread = thread ?? {
      id: threadId,
      status: "idle",
      runtime: { displayStatus: "idle" },
      work: null,
    };

    const fact = localQueuedMessageWork(waitThread, {
      id: token,
      sendAt: null,
      waitingOn: predictedWait,
    });

    if (fact.kind === "wait") {
      return beginQueuedFact(fact, {
        markWaiting: true,
        inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
          queueInboxSend(snapshot, threadId, fact.wait.reason, inboxFallback),
        ),
      });
    }

    if (fact.kind === "activity") {
      return beginQueuedFact(fact, {
        markWaiting: false,
        inboxPrediction:
          predictedWait.kind === "stopping"
            ? null
            : predictInboxSnapshot(queryClient, (snapshot) =>
                startInboxTurn(snapshot, threadId, { fallback: inboxFallback }),
              ),
      });
    }

    return {
      startsTurn: false,
      settle: onceRefresh,
      discard: onceRefresh,
    };
  }

  cancelReads();
  retainPendingComposerThreadState(
    queryClient,
    threadId,
    token,
    "active",
    thread,
    null,
    null,
    true,
  );

  const rollback = projectCachedThreadListEntries(
    queryClient,
    threadId,
    (current) => withLocalThreadWork(withAcceptedTurnStatus(current), []),
  );

  updateCachedThread(queryClient, threadId, (current) =>
    withLocalThreadWork(withAcceptedTurnStatus(current), []),
  );

  const dataUpdateCount = queryClient.getQueryState(
    threadQueryKey(threadId),
  )?.dataUpdateCount;

  const inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
    startInboxTurn(snapshot, threadId, { fallback: inboxFallback }),
  );

  return {
    startsTurn: true,
    settle() {
      if (finished) return;
      finished = true;
      settlePendingComposerThreadState(queryClient, threadId, token, "sent");
      inboxPrediction.settle();
      refresh();
    },
    discard() {
      if (finished) return;
      finished = true;

      const restore = settlePendingComposerThreadState(
        queryClient,
        threadId,
        token,
        "failed",
      );

      inboxPrediction.discard();
      restoreCachedThreadListEntries(queryClient, rollback);

      if (restore !== null) {
        applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
          threads.map((current) =>
            current.id === threadId &&
            current.updatedAt <= restore.updatedAt &&
            (current.status !== restore.status ||
              current.runtime.displayStatus !== restore.runtime.displayStatus)
              ? withLocalThreadWork({ ...current, ...restore }, [], {
                  preserveFailures: true,
                })
              : current,
          ),
        );
      }

      if (
        previousThread !== undefined &&
        queryClient.getQueryState(threadQueryKey(threadId))?.dataUpdateCount ===
          dataUpdateCount
      ) {
        queryClient.setQueryData(threadQueryKey(threadId), previousThread);
      } else if (restore !== null) {
        updateCachedThread(queryClient, threadId, (current) =>
          current.updatedAt <= restore.updatedAt &&
          (current.status !== restore.status ||
            current.runtime.displayStatus !== restore.runtime.displayStatus)
            ? withLocalThreadWork({ ...current, ...restore }, [], {
                preserveFailures: true,
              })
            : current,
        );
      }

      refresh();
    },
  };
}

export async function invalidateThreadTimelineAfterDelivery(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries(
      { queryKey: threadQueuedMessagesQueryKey(threadId) },
      { throwOnError: true },
    ),
    queryClient.invalidateQueries(
      { queryKey: threadTimelineQueryKey(threadId) },
      { throwOnError: true },
    ),
  ]);
}
