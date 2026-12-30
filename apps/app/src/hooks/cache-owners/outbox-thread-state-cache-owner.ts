import { startTransition } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  type QueuedMessageWork,
  type ResolvedThreadExecutionOptions,
  type ThreadListEntry,
  type ThreadQueuedMessage,
  type ThreadRuntimeState,
  type ThreadStatus,
  type ThreadWorkSummary,
} from "@omnyo/domain";
import type {
  SubmissionReceipt,
  ThreadQueuedMessageListResponse,
  ThreadResponse,
} from "@omnyo/server-contract";
import type { OutboxEntry } from "@/lib/send-outbox/send-outbox-entry";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { queueInboxSend, startInboxTurn } from "@/lib/inbox-predictions";
import { wsManager } from "@/lib/ws";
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
  retainPendingComposerQueuedMessage,
  retainPendingComposerThreadState,
  settlePendingComposerThreadState,
} from "./pending-composer-cache-owner";
import { carryQueuedMessageRenderKey } from "./queued-message-render-keys";
import {
  applyToCachedThreadListsAndSidebarNavigation,
  getCachedSidebarNavigationThreads,
  updateCachedThread,
} from "./query-cache";
import { invalidateQueryKeysWithoutCancelingActiveFetches } from "./realtime-cache-registry";
import {
  sidebarNavigationQueryKey,
  threadDetailBootstrapQueryKey,
  threadQueuedMessagesQueryKey,
  threadQueryKey,
  threadsQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import { threadDefaultExecutionOptionsQueryKey } from "../queries/thread-default-execution-options-query";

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

const CONNECTED_DELIVERY_RECONCILE_DELAY_MS = 2_000;

const pendingConnectedReconciliations = new WeakMap<
  QueryClient,
  Map<string, ReturnType<typeof setTimeout>>
>();

function invalidateOutboxThreadQueries(
  queryClient: QueryClient,
  threadId: string,
): void {
  for (const queryKey of [
    sidebarNavigationQueryKey(),
    threadsQueryKey(),
    threadQueryKey(threadId),
  ])
    void queryClient.invalidateQueries({ queryKey });

  invalidateQueryKeysWithoutCancelingActiveFetches({
    queryClient,
    queryKeys: [threadQueuedMessagesQueryKey(threadId)],
  });
}

export function clearPendingConnectedReconciliation(
  queryClient: QueryClient,
  threadId: string,
): void {
  const timers = pendingConnectedReconciliations.get(queryClient);
  const existing = timers?.get(threadId);

  if (existing === undefined) return;
  clearTimeout(existing);
  timers?.delete(threadId);
}

function scheduleOutboxThreadReconciliation(
  queryClient: QueryClient,
  threadId: string,
): void {
  let timers = pendingConnectedReconciliations.get(queryClient);

  if (!timers) {
    timers = new Map();
    pendingConnectedReconciliations.set(queryClient, timers);
  }

  const existing = timers.get(threadId);

  if (existing !== undefined) clearTimeout(existing);

  const timer = setTimeout(() => {
    timers.delete(threadId);
    invalidateOutboxThreadQueries(queryClient, threadId);
  }, CONNECTED_DELIVERY_RECONCILE_DELAY_MS);

  timers.set(threadId, timer);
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

  const refresh = (immediate = false) => {
    if (!immediate && wsManager.getConnectionState() === "connected") {
      scheduleOutboxThreadReconciliation(queryClient, threadId);

      return;
    }

    clearPendingConnectedReconciliation(queryClient, threadId);
    invalidateOutboxThreadQueries(queryClient, threadId);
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

    let rollback!: ReturnType<typeof projectCachedThreadListEntries>;
    startTransition(() => {
      rollback = projectCachedThreadListEntries(
        queryClient,
        threadId,
        (current) =>
          withLocalThreadWork<ThreadListEntry>(
            options.markWaiting
              ? { ...current, queuedWork: "waiting" }
              : current,
            [fact],
            { preserveFailures: true },
          ),
      );
    });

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
        refresh(true);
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

    let inboxPrediction!: InboxPrediction;
    startTransition(() => {
      inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
        queueInboxSend(snapshot, threadId, reason, inboxFallback),
      );
    });

    return beginQueuedFact(fact, {
      markWaiting: true,
      inboxPrediction,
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
      let inboxPrediction!: InboxPrediction;
      startTransition(() => {
        inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
          queueInboxSend(snapshot, threadId, fact.wait.reason, inboxFallback),
        );
      });

      return beginQueuedFact(fact, {
        markWaiting: true,
        inboxPrediction,
      });
    }

    if (fact.kind === "activity") {
      let inboxPrediction: InboxPrediction | null = null;
      startTransition(() => {
        inboxPrediction =
          predictedWait.kind === "stopping"
            ? null
            : predictInboxSnapshot(queryClient, (snapshot) =>
                startInboxTurn(snapshot, threadId, { fallback: inboxFallback }),
              );
      });

      return beginQueuedFact(fact, {
        markWaiting: false,
        inboxPrediction,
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

  let rollback!: ReturnType<typeof projectCachedThreadListEntries>;
  let inboxPrediction!: InboxPrediction;

  startTransition(() => {
    rollback = projectCachedThreadListEntries(
      queryClient,
      threadId,
      (current) => withLocalThreadWork(withAcceptedTurnStatus(current), []),
    );
  });

  updateCachedThread(queryClient, threadId, (current) =>
    withLocalThreadWork(withAcceptedTurnStatus(current), []),
  );

  const dataUpdateCount = queryClient.getQueryState(
    threadQueryKey(threadId),
  )?.dataUpdateCount;

  startTransition(() => {
    inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurn(snapshot, threadId, { fallback: inboxFallback }),
    );
  });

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

      refresh(true);
    },
  };
}

function buildDeliveredOutboxQueuedMessage({
  attachments,
  message,
  queryClient,
  receipt,
  submissionId,
}: {
  attachments: OutboxEntry["attachments"];
  message: Extract<
    OutboxEntry["action"],
    { kind: "thread-message" }
  >["message"];
  queryClient: QueryClient;
  receipt: SubmissionReceipt;
  submissionId: string;
}): ThreadQueuedMessage {
  const paths = new Map(
    attachments.map((file) => [file.token, file.uploadedPath]),
  );

  const defaultExecutionOptions =
    queryClient.getQueryData<ResolvedThreadExecutionOptions | null>(
      threadDefaultExecutionOptionsQueryKey(receipt.threadId),
    );

  const cachedThread =
    queryClient.getQueryData<ThreadResponse>(
      threadQueryKey(receipt.threadId),
    ) ??
    getCachedSidebarNavigationThreads(queryClient).find(
      (current) => current.id === receipt.threadId,
    );

  return {
    id: receipt.queuedMessageId,
    origin: null,
    originPluginId: null,
    initiator: "user",
    ...(message.messageSource === undefined
      ? {}
      : { messageSource: message.messageSource }),
    senderThreadId: message.senderThreadId ?? null,
    threadId: receipt.threadId,
    content: message.input.map((part) => {
      const withSubmissionId = { ...part, submissionId };

      if (
        withSubmissionId.type !== "localImage" &&
        withSubmissionId.type !== "localFile"
      )
        return withSubmissionId;

      return {
        ...withSubmissionId,
        path: paths.get(withSubmissionId.path) ?? withSubmissionId.path,
      };
    }),
    model: message.model ?? defaultExecutionOptions?.model ?? "pending",
    reasoningLevel:
      message.reasoningLevel ??
      defaultExecutionOptions?.reasoningLevel ??
      "medium",
    permissionMode:
      message.permissionMode ??
      defaultExecutionOptions?.permissionMode ??
      "auto",
    serviceTier:
      message.serviceTier ?? defaultExecutionOptions?.serviceTier ?? "default",
    groupWithNext: false,
    sendAt: null,
    waitingOn:
      cachedThread?.status === "stopping"
        ? { kind: "stopping" }
        : { kind: "thread-busy" },
    failureReason: null,
    payload: { kind: "inline" },
    editable: false,
    createdAt: receipt.acceptedAt,
    updatedAt: receipt.acceptedAt,
  };
}

export function applyOutboxThreadMessageDelivered({
  entry,
  queryClient,
  receipt,
  triggerRefresh = false,
}: {
  entry: OutboxEntry;
  queryClient: QueryClient;
  receipt: SubmissionReceipt;
  triggerRefresh?: boolean;
}): void {
  if (entry.action.kind !== "thread-message") return;

  carryQueuedMessageRenderKey(
    queryClient,
    `optimistic-queued-${entry.submissionId}`,
    receipt.queuedMessageId,
  );

  if (!receipt.replayed) {
    const delivered = buildDeliveredOutboxQueuedMessage({
      attachments: entry.attachments,
      message: entry.action.message,
      queryClient,
      receipt,
      submissionId: entry.submissionId,
    });

    retainPendingComposerQueuedMessage(
      queryClient,
      receipt.threadId,
      delivered,
      { accepted: true },
    );

    queryClient.setQueryData<ThreadQueuedMessageListResponse>(
      threadQueuedMessagesQueryKey(receipt.threadId),
      (current) => {
        if (!current) return [delivered];

        if (current.some((message) => message.id === delivered.id))
          return current;

        return [...current, delivered];
      },
    );
  }

  if (triggerRefresh) {
    invalidateQueryKeysWithoutCancelingActiveFetches({
      queryClient,
      queryKeys: [threadQueuedMessagesQueryKey(receipt.threadId)],
    });
  }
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
