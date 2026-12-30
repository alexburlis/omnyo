import { startTransition } from "react";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { nanoid } from "nanoid";
import type {
  ClientTurnRequestId,
  Environment,
  PromptHistoryEntry,
  ResolvedThreadExecutionOptions,
  ThreadListEntry,
  ThreadQueuedMessage,
  ThreadRuntimeState,
  ThreadStatus,
} from "@omnyo/domain";
import type {
  CreateQueuedMessageRequest,
  PromptHistoryResponse,
  SendMessageResponse,
  SendQueuedMessageResponse,
  SendQueuedMessageMode,
  ThreadQueuedMessageListResponse,
  ThreadResponse,
  ThreadSearchResponse,
  ThreadTimelineResponse,
  TimelineRow,
  TimelineUserConversationRow,
  UpdateQueuedMessageRequest,
} from "@omnyo/server-contract";
import type { AppCreateThreadRequest } from "@omnyo/client-core";
import {
  projectCachedThreadListEntries,
  restoreCachedThreadListEntries,
} from "./thread-answer-cache-owner";
import { buildOptimisticUserMessageRow } from "./optimistic-user-message";
import {
  beginPendingComposerStatus,
  beginPendingQueuedMessagesRead,
  cancelPendingComposerThreadStatusReads,
  confirmPendingQueuedMessageRemoval,
  releasePendingComposerQueuedMessage,
  releasePendingQueuedMessageRemoval,
  retainPendingComposerQueuedMessage,
  retainPendingQueuedMessageRemoval,
  settlePendingComposerStatus,
} from "./pending-composer-cache-owner";
import {
  acceptPendingSentMessage,
  addPendingSentMessage,
  removePendingSentMessage,
  updatePendingSentMessageInput,
} from "./pending-sent-messages";
import {
  registerOptimisticVoiceEntry,
  unregisterOptimisticVoiceEntry,
  type OptimisticVoiceMeta,
} from "@/lib/voice-transcription-store";
import { prependPromptHistoryEntry } from "@/lib/prompt-history";
import {
  optimisticSendWait,
  predictCachedThreadSendWait,
} from "./dispatch-readiness-cache-owner";
import {
  localQueuedMessageWork,
  withLocalThreadWork,
} from "./local-thread-work";
import { carryQueuedMessageRenderKey } from "./queued-message-render-keys";
import {
  applyQueuedMessageReorder,
  collectLeadQueuedMessageGroupIds,
  preserveLeadQueuedMessageGroupAfterReorder,
  type QueuedMessageReorderRequest,
} from "@/lib/queued-message-reorder";
import type {
  EditMessageMutationRequest,
  SendThreadMessageMutationRequest,
} from "../mutations/mutation-request-types";
import {
  optimisticallyInsertThread,
  applyToCachedThreadListsAndSidebarNavigation,
  updateCachedThread,
} from "./query-cache";
import {
  predictInboxSnapshot,
  type InboxPrediction,
} from "./inbox-snapshot-cache-owner";
import {
  scheduleInboxSend,
  startInboxTurn,
  stopInboxTurn,
} from "@/lib/inbox-predictions";
import {
  environmentQueryKey,
  projectPromptHistoryQueryKey,
  projectSourceBranchesQueryKeyPrefix,
  sidebarNavigationQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  threadSearchQueryKeyPrefix,
  threadsQueryKey,
  threadTimelineQueryKeyPrefix,
  threadTimelineTurnSummaryDetailsQueryKeyPrefix,
} from "../queries/query-keys";
import { threadDefaultExecutionOptionsQueryKey } from "../queries/thread-default-execution-options-query";
import {
  invalidateProjectPromptHistoryQueries,
  invalidateThreadAcceptedMessageQueriesWithoutRealtime,
  invalidateThreadQueuedMessageListQuery,
  invalidateThreadQueueQueries,
  markThreadAcceptedMessageQueriesStale,
  invalidateThreadQueuedMessageSendQueries,
  invalidateThreadListMembershipQueries,
  refetchThreadListsAfterComposerThreadCreate,
} from "./mutation-cache-effects";

interface ThreadIdCacheArgs {
  queryClient: QueryClient;
  threadId: string;
}

interface PrefetchThreadQueuedMessagesArgs extends ThreadIdCacheArgs {
  load: (signal: AbortSignal) => Promise<ThreadQueuedMessageListResponse>;
}

type ThreadBannerActivityKind = "goal" | "plan";

interface BeginCreateThreadTransactionArgs {
  queryClient: QueryClient;
}

interface CreateThreadSuccessArgs {
  queryClient: QueryClient;
  request: AppCreateThreadRequest;
  thread: ThreadResponse;
}

interface SendThreadMessageTransactionArgs {
  queryClient: QueryClient;
  request: SendThreadMessageMutationRequest;
}

interface CreateQueuedMessageRequestWithThreadId extends CreateQueuedMessageRequest {
  id: string;
  pendingVoice?: OptimisticVoiceMeta;
}

interface CreateQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: CreateQueuedMessageRequestWithThreadId;
}

interface UpdateQueuedMessageRequestWithThreadId extends UpdateQueuedMessageRequest {
  id: string;
  queuedMessageId: string;
}

interface UpdateQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: UpdateQueuedMessageRequestWithThreadId;
}

interface RollbackUpdateQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: UpdateQueuedMessageRequestWithThreadId;
  transaction: UpdateQueuedMessageTransaction | undefined;
}

interface RemoveQueuedMessageRequest {
  id: string;
  queuedMessageId: string;
}

interface SendQueuedMessageRequest extends RemoveQueuedMessageRequest {
  mode: SendQueuedMessageMode;
  requestId?: ClientTurnRequestId;
}

interface RemoveQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: RemoveQueuedMessageRequest;
}

interface SendQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: SendQueuedMessageRequest;
}

interface RollbackSendThreadMessageTransactionArgs {
  queryClient: QueryClient;
  request: SendThreadMessageMutationRequest;
  transaction: SendThreadMessageTransaction | undefined;
}

interface RollbackCreateQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: CreateQueuedMessageRequestWithThreadId;
  transaction: CreateQueuedMessageTransaction | undefined;
}

interface RollbackRemoveQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: RemoveQueuedMessageRequest;
  transaction: RemoveQueuedMessageTransaction | undefined;
}

interface ApplyQueuedMessageSendResultArgs {
  queryClient: QueryClient;
  request: SendQueuedMessageRequest;
  result: Exclude<SendQueuedMessageResponse, { delivery: "already-sent" }>;
  transaction: RemoveQueuedMessageTransaction | undefined;
}

interface ApplySendThreadMessageSuccessArgs {
  queryClient: QueryClient;
  realtimeConnected: boolean;
  request: SendThreadMessageMutationRequest;
  result: SendMessageResponse;
  transaction: SendThreadMessageTransaction | undefined;
}

interface QueuedMessageSuccessArgs {
  queryClient: QueryClient;
  queuedMessage: ThreadQueuedMessage;
  threadId: string;
  transaction: CreateQueuedMessageTransaction | undefined;
}

interface ReorderQueuedMessageRequest extends QueuedMessageReorderRequest {
  id: string;
}

interface SetQueuedMessageGroupBoundaryRequest {
  groupBoundaryQueuedMessageId: string;
  id: string;
}

interface ReorderQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: ReorderQueuedMessageRequest;
}

interface SetQueuedMessageGroupBoundaryTransactionArgs {
  queryClient: QueryClient;
  request: SetQueuedMessageGroupBoundaryRequest;
}

interface RollbackQueuedMessageTransactionArgs {
  queryClient: QueryClient;
  request: ReorderQueuedMessageRequest;
  transaction: ReorderQueuedMessageTransaction | undefined;
}

interface ApplyQueuedMessagesResultArgs {
  queryClient: QueryClient;
  queuedMessages: ThreadQueuedMessageListResponse;
  request: Pick<ReorderQueuedMessageRequest, "id">;
}

interface RollbackStopThreadTransactionArgs extends ThreadIdCacheArgs {
  transaction: StopThreadTransaction | undefined;
}

interface SendThreadMessageAcceptedTurnTransaction {
  kind: "accepted-turn";
  optimisticCreatedAt: number;
  optimisticRowId: string;
  optimisticThreadDataUpdateCount: number | null;
  previousThread: ThreadResponse | undefined;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  inboxPrediction: InboxPrediction | null;
  deferredActivation: boolean;
  touchedThreadStatus: boolean;
}

interface SendThreadMessageQueuedTransaction {
  kind: "queued-message";
  inboxPrediction: InboxPrediction | null;
  optimisticCreatedAt: number;
  optimisticQueuedMessageId: string;
  previousThreadDataUpdateCount: number | null;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
}

export type SendThreadMessageTransaction =
  | SendThreadMessageAcceptedTurnTransaction
  | SendThreadMessageQueuedTransaction;

export interface ReorderQueuedMessageTransaction {
  previousQueuedMessages: ThreadQueuedMessageListResponse | undefined;
}

export interface CreateQueuedMessageTransaction {
  optimisticCreatedAt: number;
  optimisticQueuedMessageId: string;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
}

export interface UpdateQueuedMessageTransaction {
  optimisticUpdatedAt: number | null;
  previousQueuedMessage: ThreadQueuedMessage | undefined;
}

export interface RemoveQueuedMessageTransaction {
  pendingStatusToken: string | null;
  inboxPrediction: InboxPrediction | null;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  optimisticCreatedAt: number | null;
  optimisticQueueDataUpdateCount: number;
  optimisticRowIds: readonly string[];
  optimisticThreadDataUpdateCount: number | null;
  previousQueuedMessages: ThreadQueuedMessageListResponse | undefined;
  previousThread: ThreadResponse | undefined;
  removedQueuedMessageIds: readonly string[];
}

export interface RestoreQueuedMessageTransaction {
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  optimisticQueueDataUpdateCount: number;
  previousQueuedMessages: ThreadQueuedMessageListResponse | undefined;
}

export interface ThreadBannerCancellationTransaction {
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  searchSnapshots: readonly [QueryKey, ThreadSearchResponse | undefined][];
  threadId: string;
  timelineSnapshots: readonly {
    optimisticDataUpdateCount: number | null;
    previous: ThreadTimelineResponse;
    queryKey: QueryKey;
  }[];
}

export interface StopThreadTransaction {
  previousThread: ThreadResponse | undefined;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  inboxPrediction: InboxPrediction;
  optimisticThreadDataUpdateCount: number | null;
}

interface TimelineSnapshot {
  queryKey: QueryKey;
  previous: ThreadTimelineResponse;
  optimisticDataUpdateCount: number;
}

export interface EditMessageTransaction {
  inboxPrediction: InboxPrediction | null;
  listRollback: ReadonlyMap<ThreadListEntry, ThreadListEntry>;
  optimisticThreadDataUpdateCount: number | null;
  pendingStatusToken: string | null;
  previousThread: ThreadResponse | undefined;
  timelineSnapshots: readonly TimelineSnapshot[];
}

interface EditMessageTransactionArgs {
  queryClient: QueryClient;
  request: EditMessageMutationRequest & { messageId: string };
}

interface SettleEditMessageTransactionArgs {
  queryClient: QueryClient;
  threadId: string;
  transaction: EditMessageTransaction | undefined;
}

function getQueryDataUpdateCount(
  queryClient: QueryClient,
  queryKey: QueryKey,
): number | null {
  return queryClient.getQueryState(queryKey)?.dataUpdateCount ?? null;
}

function getQueuedMessages(
  queryClient: QueryClient,
  threadId: string,
): ThreadQueuedMessageListResponse | undefined {
  return queryClient.getQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(threadId),
  );
}

function updateQueuedMessages(
  queryClient: QueryClient,
  threadId: string,
  updater: (
    current: ThreadQueuedMessageListResponse | undefined,
  ) => ThreadQueuedMessageListResponse | undefined,
): void {
  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(threadId),
    updater,
  );
}

function buildAcceptedPromptHistoryEntry(
  createdAt: number,
  input: PromptHistoryEntry["input"],
): PromptHistoryEntry {
  return {
    id: `optimistic-prompt-history:${nanoid()}`,
    createdAt,
    input,
  };
}

function buildQueuedPromptHistoryEntry(
  queuedMessage: ThreadQueuedMessage,
): PromptHistoryEntry {
  return {
    id: `queued-message:${queuedMessage.id}`,
    createdAt: queuedMessage.createdAt,
    input: queuedMessage.content,
  };
}

function applyQueuedMessageGroupBoundary(
  queuedMessages: readonly ThreadQueuedMessage[],
  groupBoundaryQueuedMessageId: string,
): ThreadQueuedMessage[] {
  const boundaryIndex = queuedMessages.findIndex(
    (queuedMessage) => queuedMessage.id === groupBoundaryQueuedMessageId,
  );

  if (boundaryIndex === -1) return [...queuedMessages];

  return queuedMessages.map((queuedMessage, index) => ({
    ...queuedMessage,
    groupWithNext: index < boundaryIndex,
  }));
}

function queuedMessageSendGroup(
  queuedMessages: readonly ThreadQueuedMessage[] | undefined,
  queuedMessageId: string,
): ThreadQueuedMessage[] {
  if (!queuedMessages) return [];

  const queuedMessageIndex = queuedMessages.findIndex(
    (queuedMessage) => queuedMessage.id === queuedMessageId,
  );

  if (queuedMessageIndex === -1) return [];

  if (queuedMessageIndex !== 0) return [queuedMessages[queuedMessageIndex]!];

  const group: ThreadQueuedMessage[] = [];

  for (const queuedMessage of queuedMessages) {
    group.push(queuedMessage);

    if (!queuedMessage.groupWithNext) break;
  }

  return group;
}

function removeQueuedMessagesAndRepairGroupEdges(
  queuedMessages: ThreadQueuedMessageListResponse | undefined,
  removeIds: ReadonlySet<string>,
): ThreadQueuedMessageListResponse | undefined {
  if (!queuedMessages) return queuedMessages;

  return queuedMessages.flatMap((queuedMessage, index) => {
    if (removeIds.has(queuedMessage.id)) return [];
    const nextQueuedMessage = queuedMessages[index + 1];

    if (
      nextQueuedMessage &&
      removeIds.has(nextQueuedMessage.id) &&
      queuedMessage.groupWithNext
    ) {
      return [{ ...queuedMessage, groupWithNext: false }];
    }

    return [queuedMessage];
  });
}

function getCachedDefaultExecutionOptions(
  queryClient: QueryClient,
  threadId: string,
): ResolvedThreadExecutionOptions | null | undefined {
  return queryClient.getQueryData<ResolvedThreadExecutionOptions | null>(
    threadDefaultExecutionOptionsQueryKey(threadId),
  );
}

function buildOptimisticQueuedMessage(
  queryClient: QueryClient,
  request: CreateQueuedMessageRequestWithThreadId & { sendAt?: number },
  createdAt: number,
  waitingOn?: NonNullable<ThreadQueuedMessage["waitingOn"]>,
): ThreadQueuedMessage {
  const defaultExecutionOptions = getCachedDefaultExecutionOptions(
    queryClient,
    request.id,
  );

  const scheduledSendAt =
    request.sendAt !== undefined && request.sendAt > createdAt
      ? request.sendAt
      : null;

  return {
    id: `optimistic-queued-${nanoid()}`,
    origin: null,
    originPluginId: null,
    initiator: "user",
    senderThreadId: null,
    threadId: request.id,
    content: request.input,
    model: request.model ?? defaultExecutionOptions?.model ?? "pending",
    reasoningLevel:
      request.reasoningLevel ??
      defaultExecutionOptions?.reasoningLevel ??
      "medium",
    permissionMode:
      request.permissionMode ??
      defaultExecutionOptions?.permissionMode ??
      "auto",
    serviceTier:
      request.serviceTier ?? defaultExecutionOptions?.serviceTier ?? "default",
    groupWithNext: false,
    sendAt: scheduledSendAt,
    waitingOn:
      waitingOn ?? (scheduledSendAt === null ? null : { kind: "time" }),
    failureReason: null,
    payload: { kind: "inline" },
    editable: request.pendingVoice === undefined,
    createdAt,
    updatedAt: createdAt,
  };
}

function insertOptimisticQueuedMessage(
  queryClient: QueryClient,
  request: CreateQueuedMessageRequestWithThreadId & { sendAt?: number },
  waitingOn?: NonNullable<ThreadQueuedMessage["waitingOn"]>,
): CreateQueuedMessageTransaction {
  const optimisticCreatedAt = Date.now();

  const optimisticQueuedMessage = buildOptimisticQueuedMessage(
    queryClient,
    request,
    optimisticCreatedAt,
    waitingOn,
  );

  if (request.pendingVoice !== undefined) {
    registerOptimisticVoiceEntry(
      optimisticQueuedMessage.id,
      request.pendingVoice,
    );
  }

  beginPendingComposerStatus(
    queryClient,
    request.id,
    optimisticQueuedMessage.id,
    "queued",
    { queuedMessage: optimisticQueuedMessage },
  );

  retainPendingComposerQueuedMessage(
    queryClient,
    request.id,
    optimisticQueuedMessage,
  );

  updateQueuedMessages(queryClient, request.id, (currentQueuedMessages) => [
    ...(currentQueuedMessages ?? []),
    optimisticQueuedMessage,
  ]);

  return {
    optimisticCreatedAt,
    optimisticQueuedMessageId: optimisticQueuedMessage.id,
    listRollback: projectCachedThreadListEntries(
      queryClient,
      request.id,
      (thread) =>
        withLocalThreadWork({ ...thread, queuedWork: "waiting" }, [
          localQueuedMessageWork(thread, optimisticQueuedMessage),
        ]),
    ),
  };
}

function restoreQueuedMessageSnapshotIfUnchanged(
  queryClient: QueryClient,
  threadId: string,
  optimisticQueueDataUpdateCount: number,
  previousQueuedMessages: ThreadQueuedMessageListResponse | undefined,
): boolean {
  const queryKey = threadQueuedMessagesQueryKey(threadId);

  if (
    queryClient.getQueryState(queryKey)?.dataUpdateCount !==
    optimisticQueueDataUpdateCount
  ) {
    return false;
  }

  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    queryKey,
    previousQueuedMessages ?? [],
  );

  updateCachedQueuedWork(queryClient, threadId);

  return true;
}

function queuedWorkOf(
  messages: readonly ThreadQueuedMessage[],
): ThreadListEntry["queuedWork"] {
  return messages.some((message) => message.failureReason !== null)
    ? "failed"
    : messages.length > 0
      ? "waiting"
      : "none";
}

function workMentions(
  thread: ThreadListEntry,
  ids: ReadonlySet<string>,
): boolean {
  return (
    thread.work !== null &&
    (thread.work.activity.some((activity) => ids.has(activity.id)) ||
      thread.work.waits.some((wait) => ids.has(wait.id)) ||
      (ids.size > 0 && thread.work.primary.label === "blocked"))
  );
}

function withQueuedMessageWork(
  thread: ThreadListEntry,
  messages: readonly ThreadQueuedMessage[],
  removedIds: ReadonlySet<string>,
): ThreadListEntry {
  const next: ThreadListEntry = {
    ...thread,
    queuedWork: queuedWorkOf(messages),
    work:
      thread.work === null
        ? null
        : {
            ...thread.work,
            activity: thread.work.activity.filter(
              (activity) => !removedIds.has(activity.id),
            ),
            waits: thread.work.waits.filter((wait) => !removedIds.has(wait.id)),
          },
  };

  return withLocalThreadWork(
    next,
    messages.map((message) => localQueuedMessageWork(next, message)),
  );
}

function updateCachedQueuedWork(
  queryClient: QueryClient,
  threadId: string,
  removedIds: ReadonlySet<string> = new Set(),
): void {
  const messages = getQueuedMessages(queryClient, threadId);

  if (messages === undefined) return;

  const queuedWork = queuedWorkOf(messages);

  applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
    threads.map((thread) =>
      thread.id === threadId &&
      (thread.queuedWork !== queuedWork || workMentions(thread, removedIds))
        ? withQueuedMessageWork(thread, messages, removedIds)
        : thread,
    ),
  );
}

function removeOptimisticQueuedMessage(
  queryClient: QueryClient,
  threadId: string,
  optimisticQueuedMessageId: string,
): boolean {
  releasePendingComposerQueuedMessage(
    queryClient,
    threadId,
    optimisticQueuedMessageId,
  );
  let removed = false;
  updateQueuedMessages(queryClient, threadId, (currentQueuedMessages) => {
    if (!currentQueuedMessages) return currentQueuedMessages;

    const nextQueuedMessages = currentQueuedMessages.filter(
      (queuedMessage) => queuedMessage.id !== optimisticQueuedMessageId,
    );

    removed = nextQueuedMessages.length !== currentQueuedMessages.length;

    return removed ? nextQueuedMessages : currentQueuedMessages;
  });

  if (removed)
    updateCachedQueuedWork(
      queryClient,
      threadId,
      new Set([optimisticQueuedMessageId]),
    );

  return removed;
}

function reconcileAuthoritativeQueuedMessage(
  queryClient: QueryClient,
  threadId: string,
  queuedMessage: ThreadQueuedMessage,
  optimisticQueuedMessageId: string | null,
  insertWhenMissing: boolean,
): void {
  if (optimisticQueuedMessageId !== null)
    releasePendingComposerQueuedMessage(
      queryClient,
      threadId,
      optimisticQueuedMessageId,
    );
  updateQueuedMessages(queryClient, threadId, (currentQueuedMessages) => {
    if (!currentQueuedMessages) {
      return insertWhenMissing ? [queuedMessage] : currentQueuedMessages;
    }

    const authoritativeIndex = currentQueuedMessages.findIndex(
      (currentQueuedMessage) => currentQueuedMessage.id === queuedMessage.id,
    );

    if (authoritativeIndex !== -1) {
      const nextQueuedMessages = currentQueuedMessages.filter(
        (message) => message.id !== optimisticQueuedMessageId,
      );

      const index = nextQueuedMessages.findIndex(
        (message) => message.id === queuedMessage.id,
      );

      nextQueuedMessages[index] = queuedMessage;

      return nextQueuedMessages;
    }

    const optimisticIndex =
      optimisticQueuedMessageId === null
        ? -1
        : currentQueuedMessages.findIndex(
            (currentQueuedMessage) =>
              currentQueuedMessage.id === optimisticQueuedMessageId,
          );

    if (optimisticIndex !== -1 && optimisticQueuedMessageId !== null) {
      carryQueuedMessageRenderKey(
        queryClient,
        optimisticQueuedMessageId,
        queuedMessage.id,
      );
      const nextQueuedMessages = [...currentQueuedMessages];
      nextQueuedMessages[optimisticIndex] = queuedMessage;

      return nextQueuedMessages;
    }

    return insertWhenMissing
      ? [...currentQueuedMessages, queuedMessage]
      : currentQueuedMessages;
  });
}

function removeCachedQueuedMessage(
  queryClient: QueryClient,
  request: RemoveQueuedMessageRequest,
): RemoveQueuedMessageTransaction {
  const queryKey = threadQueuedMessagesQueryKey(request.id);

  const previousQueuedMessages = getQueuedMessages(queryClient, request.id);
  const removedIds = new Set([request.queuedMessageId]);

  releasePendingComposerQueuedMessage(
    queryClient,
    request.id,
    request.queuedMessageId,
  );
  updateQueuedMessages(queryClient, request.id, (currentQueuedMessages) =>
    removeQueuedMessagesAndRepairGroupEdges(currentQueuedMessages, removedIds),
  );

  const remaining = getQueuedMessages(queryClient, request.id);

  return {
    pendingStatusToken: null,
    inboxPrediction: null,
    listRollback:
      remaining === undefined
        ? new Map()
        : projectCachedThreadListEntries(queryClient, request.id, (thread) =>
            withQueuedMessageWork(thread, remaining, removedIds),
          ),
    optimisticCreatedAt: null,
    optimisticQueueDataUpdateCount:
      getQueryDataUpdateCount(queryClient, queryKey) ?? 0,
    optimisticRowIds: [],
    optimisticThreadDataUpdateCount: null,
    previousQueuedMessages,
    previousThread: undefined,
    removedQueuedMessageIds: [],
  };
}

function prependProjectPromptHistory(
  queryClient: QueryClient,
  projectId: string,
  entry: PromptHistoryEntry,
): void {
  queryClient.setQueryData<PromptHistoryResponse>(
    projectPromptHistoryQueryKey(projectId),
    (currentEntries) => prependPromptHistoryEntry(currentEntries, entry),
  );
}

function prependThreadPromptHistory(
  queryClient: QueryClient,
  threadId: string,
  entry: PromptHistoryEntry,
): void {
  queryClient.setQueryData<PromptHistoryResponse>(
    threadPromptHistoryQueryKey(threadId),
    (currentEntries) => prependPromptHistoryEntry(currentEntries, entry),
  );
}

function hasUnmanagedCheckoutIntent(request: AppCreateThreadRequest): boolean {
  return (
    request.environment.type === "host" &&
    request.environment.workspace.type === "unmanaged" &&
    request.environment.workspace.branch !== undefined
  );
}

export { predictCachedThreadSendWait };

function applyOptimisticAcceptedTurnThreadState(
  queryClient: QueryClient,
  threadId: string,
): ReadonlyMap<ThreadListEntry, ThreadListEntry> {
  applyOptimisticAcceptedTurnDetailState(queryClient, threadId);

  return applyOptimisticAcceptedTurnListState(queryClient, threadId);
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

function applyOptimisticAcceptedTurnDetailState(
  queryClient: QueryClient,
  threadId: string,
): void {
  updateCachedThread(queryClient, threadId, (thread) =>
    withLocalThreadWork(withAcceptedTurnStatus(thread)),
  );
}

function applyOptimisticAcceptedTurnListState(
  queryClient: QueryClient,
  threadId: string,
): ReadonlyMap<ThreadListEntry, ThreadListEntry> {
  const queuedWork =
    (getQueuedMessages(queryClient, threadId)?.length ?? 0) > 0
      ? "waiting"
      : "none";

  return projectCachedThreadListEntries(queryClient, threadId, (thread) =>
    withLocalThreadWork({ ...withAcceptedTurnStatus(thread), queuedWork }),
  );
}

function isRestingThreadStatus(status: ThreadStatus): boolean {
  return status === "idle" || status === "pending" || status === "error";
}

function restoreOptimisticThreadSnapshotIfUnchanged(
  queryClient: QueryClient,
  threadId: string,
  optimisticThreadDataUpdateCount: number | null,
  previousThread: ThreadResponse | undefined,
): boolean {
  if (
    optimisticThreadDataUpdateCount === null ||
    previousThread === undefined ||
    getQueryDataUpdateCount(queryClient, threadQueryKey(threadId)) !==
      optimisticThreadDataUpdateCount
  ) {
    return false;
  }

  queryClient.setQueryData<ThreadResponse>(
    threadQueryKey(threadId),
    previousThread,
  );

  return true;
}

function removePendingSentMessages(
  queryClient: QueryClient,
  threadId: string,
  rowIds: readonly string[],
): void {
  for (const rowId of rowIds)
    removePendingSentMessage(queryClient, threadId, rowId);
}

function withStoppingThreadStatus<
  T extends Parameters<typeof withLocalThreadWork>[0],
>(thread: T): T {
  return withLocalThreadWork<T>({
    ...thread,
    status: "stopping",
    runtime: { ...thread.runtime, displayStatus: "stopping" },
  });
}

function applyOptimisticStopRequest(
  queryClient: QueryClient,
  threadId: string,
): ReadonlyMap<ThreadListEntry, ThreadListEntry> {
  updateCachedThread(queryClient, threadId, withStoppingThreadStatus);

  return projectCachedThreadListEntries(
    queryClient,
    threadId,
    withStoppingThreadStatus,
  );
}

function clearThreadBannerActivity(
  thread: ThreadListEntry,
  threadId: string,
  kind: ThreadBannerActivityKind,
): ThreadListEntry {
  if (thread.id !== threadId) {
    return thread;
  }

  return {
    ...thread,
    activity: {
      ...thread.activity,
      ...(kind === "plan"
        ? { activePlanModeCount: 0 }
        : { activeGoalCount: 0 }),
    },
  };
}

function applyAuthoritativeThreadBannerCancellation(
  queryClient: QueryClient,
  threadId: string,
  kind: ThreadBannerActivityKind,
): void {
  for (const [
    queryKey,
    timeline,
  ] of queryClient.getQueriesData<ThreadTimelineResponse>({
    queryKey: threadTimelineQueryKeyPrefix(threadId),
  })) {
    if (!timeline) {
      continue;
    }

    queryClient.setQueryData<ThreadTimelineResponse>(queryKey, {
      ...timeline,
      ...(kind === "plan" ? { activePromptMode: null } : { goal: null }),
    });
  }

  applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
    threads.map((thread) => clearThreadBannerActivity(thread, threadId, kind)),
  );

  queryClient.setQueriesData<ThreadSearchResponse>(
    { queryKey: threadSearchQueryKeyPrefix() },
    (response) => {
      if (!response) {
        return response;
      }

      const mapGroup = (group: ThreadSearchResponse["active"]) => ({
        ...group,
        results: group.results.map((result) => ({
          ...result,
          thread: clearThreadBannerActivity(result.thread, threadId, kind),
        })),
      });

      return {
        active: mapGroup(response.active),
        archived: mapGroup(response.archived),
      };
    },
  );
}

export function applyThreadPlanCancellationResult({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): void {
  applyAuthoritativeThreadBannerCancellation(queryClient, threadId, "plan");
}

export function applyThreadGoalClearResult({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): void {
  applyAuthoritativeThreadBannerCancellation(queryClient, threadId, "goal");
}

export function beginThreadBannerCancellationTransaction({
  kind,
  queryClient,
  threadId,
}: ThreadIdCacheArgs & {
  kind: ThreadBannerActivityKind;
}): ThreadBannerCancellationTransaction {
  void queryClient.cancelQueries({
    queryKey: threadTimelineQueryKeyPrefix(threadId),
  });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });
  void queryClient.cancelQueries({ queryKey: threadSearchQueryKeyPrefix() });

  const previousTimelines = queryClient
    .getQueriesData<ThreadTimelineResponse>({
      queryKey: threadTimelineQueryKeyPrefix(threadId),
    })
    .filter(
      (entry): entry is [QueryKey, ThreadTimelineResponse] =>
        entry[1] !== undefined,
    );

  const searchSnapshots = queryClient.getQueriesData<ThreadSearchResponse>({
    queryKey: threadSearchQueryKeyPrefix(),
  });

  for (const [queryKey, timeline] of previousTimelines) {
    queryClient.setQueryData<ThreadTimelineResponse>(queryKey, {
      ...timeline,
      ...(kind === "plan" ? { activePromptMode: null } : { goal: null }),
    });
  }

  const timelineSnapshots = previousTimelines.map(([queryKey, previous]) => ({
    queryKey,
    previous,
    optimisticDataUpdateCount: getQueryDataUpdateCount(queryClient, queryKey),
  }));

  const listRollback = projectCachedThreadListEntries(
    queryClient,
    threadId,
    (thread) => clearThreadBannerActivity(thread, threadId, kind),
  );

  queryClient.setQueriesData<ThreadSearchResponse>(
    { queryKey: threadSearchQueryKeyPrefix() },
    (response) => {
      if (!response) {
        return response;
      }

      const mapGroup = (group: ThreadSearchResponse["active"]) => ({
        ...group,
        results: group.results.map((result) => ({
          ...result,
          thread: clearThreadBannerActivity(result.thread, threadId, kind),
        })),
      });

      return {
        active: mapGroup(response.active),
        archived: mapGroup(response.archived),
      };
    },
  );

  return {
    listRollback,
    searchSnapshots,
    threadId,
    timelineSnapshots,
  };
}

export function rollbackThreadBannerCancellationTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: ThreadBannerCancellationTransaction | undefined;
}): void {
  if (!transaction) return;

  restoreCachedThreadListEntries(queryClient, transaction.listRollback);

  for (const [queryKey, previous] of transaction.searchSnapshots) {
    queryClient.setQueryData<ThreadSearchResponse | undefined>(
      queryKey,
      previous,
    );
  }

  let timelineRestored = true;

  for (const snapshot of transaction.timelineSnapshots) {
    if (
      getQueryDataUpdateCount(queryClient, snapshot.queryKey) ===
      snapshot.optimisticDataUpdateCount
    ) {
      queryClient.setQueryData(snapshot.queryKey, snapshot.previous);
    } else {
      timelineRestored = false;
    }
  }

  if (!timelineRestored) {
    void queryClient.invalidateQueries({
      queryKey: threadTimelineQueryKeyPrefix(transaction.threadId),
    });
  }
}

export function beginCreateThreadTransaction({
  queryClient,
}: BeginCreateThreadTransactionArgs): void {
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
}

export function prefetchThreadQueuedMessages({
  load,
  queryClient,
  threadId,
}: PrefetchThreadQueuedMessagesArgs): Promise<void> {
  return queryClient.prefetchQuery<ThreadQueuedMessageListResponse>({
    queryKey: threadQueuedMessagesQueryKey(threadId),
    queryFn: async ({ signal }) => {
      const reconcile = beginPendingQueuedMessagesRead(queryClient, threadId);

      return reconcile(await load(signal));
    },
  });
}

function cancelThreadMessageReads(
  queryClient: QueryClient,
  threadId: string,
): void {
  void queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) });
  void queryClient.cancelQueries({
    queryKey: threadQueuedMessagesQueryKey(threadId),
  });
  void queryClient.cancelQueries({
    queryKey: threadTimelineQueryKeyPrefix(threadId),
  });
  void queryClient.cancelQueries({
    queryKey: threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId),
  });
}

function settleComposerDeliveryStatus(
  queryClient: QueryClient,
  threadId: string,
  token: string,
  delivery: SendMessageResponse["delivery"],
): void {
  settlePendingComposerStatus(
    queryClient,
    threadId,
    token,
    delivery === "stored" || delivery === "waiting" ? "sent" : delivery,
  );
}

export function applyCreateThreadResult({
  queryClient,
  request,
  thread,
}: CreateThreadSuccessArgs): void {
  queryClient.setQueryData<ThreadResponse>(threadQueryKey(thread.id), thread);

  const environmentId =
    request.environment.type === "reuse"
      ? request.environment.environmentId
      : thread.environmentId;

  const cachedHostId =
    environmentId === null
      ? null
      : (queryClient.getQueryData<Environment>(
          environmentQueryKey(environmentId),
        )?.hostId ?? null);

  const selectedHostId =
    request.environment.type === "provider" &&
    request.environment.machine?.type === "existing"
      ? request.environment.machine.hostId
      : request.environment.type === "host"
        ? (request.environment.hostId ?? null)
        : null;

  optimisticallyInsertThread(
    queryClient,
    thread,
    cachedHostId ?? selectedHostId,
  );

  if (request.input.length > 0) {
    prependProjectPromptHistory(
      queryClient,
      request.projectId,
      buildAcceptedPromptHistoryEntry(thread.createdAt, request.input),
    );
  }

  invalidateProjectPromptHistoryQueries({
    queryClient,
    projectId: request.projectId,
  });

  if (hasUnmanagedCheckoutIntent(request)) {
    queryClient.invalidateQueries({
      queryKey: projectSourceBranchesQueryKeyPrefix(request.projectId),
    });
  }

  refetchThreadListsAfterComposerThreadCreate({ queryClient });
}

function isAlreadyRunningThread(thread: ThreadResponse | undefined): boolean {
  return (
    thread !== undefined &&
    thread.runtime.displayStatus !== "waiting-for-host" &&
    (thread.status === "active" ||
      thread.status === "starting" ||
      thread.runtime.displayStatus === "provisioning")
  );
}

export function beginSendThreadMessageTransaction({
  queryClient,
  request,
}: SendThreadMessageTransactionArgs): SendThreadMessageTransaction {
  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(request.id),
  );

  const waitingOn = optimisticSendWait(queryClient, request, previousThread);

  const alreadyRunning =
    waitingOn === undefined && isAlreadyRunningThread(previousThread);

  if (alreadyRunning) {
    void queryClient.cancelQueries({
      queryKey: threadTimelineQueryKeyPrefix(request.id),
    });
  } else {
    cancelThreadMessageReads(queryClient, request.id);
  }

  if (waitingOn !== undefined) {
    const transaction = insertOptimisticQueuedMessage(
      queryClient,
      request,
      waitingOn,
    );

    const { sendAt } = request;

    return {
      kind: "queued-message",
      inboxPrediction:
        waitingOn.kind === "time" && sendAt !== undefined
          ? predictInboxSnapshot(queryClient, (snapshot) =>
              scheduleInboxSend(snapshot, request.id, sendAt),
            )
          : null,
      previousThreadDataUpdateCount: getQueryDataUpdateCount(
        queryClient,
        threadQueryKey(request.id),
      ),
      ...transaction,
    };
  }

  const optimisticCreatedAt = Date.now();

  const optimisticRow = buildOptimisticUserMessageRow({
    clientRequestId: request.requestId ?? null,
    createdAt: optimisticCreatedAt,
    input: request.input,
    mode: request.mode,
    threadId: request.id,
    threadStatus: previousThread?.status ?? null,
  });

  if (request.pendingVoice !== undefined) {
    registerOptimisticVoiceEntry(optimisticRow.id, request.pendingVoice);
    addPendingSentMessage(queryClient, request.id, optimisticRow);

    return {
      kind: "accepted-turn",
      inboxPrediction: null,
      previousThread,
      listRollback: new Map(),
      optimisticCreatedAt,
      optimisticRowId: optimisticRow.id,
      optimisticThreadDataUpdateCount: null,
      deferredActivation: true,
      touchedThreadStatus: false,
    };
  }

  if (alreadyRunning) {
    addPendingSentMessage(queryClient, request.id, optimisticRow);

    return {
      kind: "accepted-turn",
      inboxPrediction: null,
      previousThread,
      listRollback: new Map(),
      optimisticCreatedAt,
      optimisticRowId: optimisticRow.id,
      optimisticThreadDataUpdateCount: null,
      deferredActivation: false,
      touchedThreadStatus: false,
    };
  }

  beginPendingComposerStatus(
    queryClient,
    request.id,
    optimisticRow.id,
    "active",
  );

  const listRollback = applyOptimisticAcceptedTurnListState(
    queryClient,
    request.id,
  );

  applyOptimisticAcceptedTurnDetailState(queryClient, request.id);
  addPendingSentMessage(queryClient, request.id, optimisticRow);

  return {
    kind: "accepted-turn",
    inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
      startInboxTurn(snapshot, request.id),
    ),
    previousThread,
    listRollback,
    optimisticCreatedAt,
    optimisticRowId: optimisticRow.id,
    optimisticThreadDataUpdateCount: getQueryDataUpdateCount(
      queryClient,
      threadQueryKey(request.id),
    ),
    deferredActivation: false,
    touchedThreadStatus: true,
  };
}

export function applyPreparedSendThreadMessageInput({
  queryClient,
  threadId,
  input,
  transaction,
}: {
  queryClient: QueryClient;
  threadId: string;
  input: readonly SendThreadMessageMutationRequest["input"][number][];
  transaction: SendThreadMessageTransaction | undefined;
}): void {
  if (!transaction) return;

  if (transaction.kind === "queued-message") {
    unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
    updateQueuedMessages(queryClient, threadId, (current) =>
      current?.map((message) =>
        message.id === transaction.optimisticQueuedMessageId
          ? { ...message, content: [...input], editable: true }
          : message,
      ),
    );

    return;
  }

  unregisterOptimisticVoiceEntry(transaction.optimisticRowId);
  updatePendingSentMessageInput(
    queryClient,
    threadId,
    transaction.optimisticRowId,
    input,
  );

  if (transaction.deferredActivation) {
    transaction.deferredActivation = false;

    const currentThread = queryClient.getQueryData<ThreadResponse>(
      threadQueryKey(threadId),
    );

    if (!isAlreadyRunningThread(currentThread)) {
      beginPendingComposerStatus(
        queryClient,
        threadId,
        transaction.optimisticRowId,
        "active",
      );
      transaction.listRollback = applyOptimisticAcceptedTurnListState(
        queryClient,
        threadId,
      );
      applyOptimisticAcceptedTurnDetailState(queryClient, threadId);
      transaction.optimisticThreadDataUpdateCount = getQueryDataUpdateCount(
        queryClient,
        threadQueryKey(threadId),
      );
      transaction.inboxPrediction = predictInboxSnapshot(
        queryClient,
        (snapshot) => startInboxTurn(snapshot, threadId),
      );
      transaction.touchedThreadStatus = true;
    }
  }
}

export function applyPreparedCreateQueuedMessageInput({
  queryClient,
  threadId,
  input,
  transaction,
}: {
  queryClient: QueryClient;
  threadId: string;
  input: readonly SendThreadMessageMutationRequest["input"][number][];
  transaction: CreateQueuedMessageTransaction | undefined;
}): void {
  if (!transaction) return;
  unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
  updateQueuedMessages(queryClient, threadId, (current) =>
    current?.map((message) =>
      message.id === transaction.optimisticQueuedMessageId
        ? { ...message, content: [...input], editable: true }
        : message,
    ),
  );
}

export function rollbackSendThreadMessageTransaction({
  queryClient,
  request,
  transaction,
}: RollbackSendThreadMessageTransactionArgs): void {
  transaction?.inboxPrediction?.discard();

  if (transaction?.kind === "queued-message") {
    unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
    removeOptimisticQueuedMessage(
      queryClient,
      request.id,
      transaction.optimisticQueuedMessageId,
    );

    const hasQueuedMessages =
      (getQueuedMessages(queryClient, request.id)?.length ?? 0) > 0;

    restoreCachedThreadListEntries(
      queryClient,
      transaction.listRollback,
      (thread) => ({
        ...thread,
        queuedWork: hasQueuedMessages ? "waiting" : "none",
      }),
    );

    settlePendingComposerStatus(
      queryClient,
      request.id,
      transaction.optimisticQueuedMessageId,
      "failed",
    );

    return;
  }

  if (transaction?.kind !== "accepted-turn") {
    return;
  }

  unregisterOptimisticVoiceEntry(transaction.optimisticRowId);

  if (transaction.deferredActivation) {
    removePendingSentMessage(
      queryClient,
      request.id,
      transaction.optimisticRowId,
    );

    return;
  }

  removePendingSentMessage(
    queryClient,
    request.id,
    transaction.optimisticRowId,
  );

  if (transaction.touchedThreadStatus) {
    restoreCachedThreadListEntries(queryClient, transaction.listRollback);
    restoreOptimisticThreadSnapshotIfUnchanged(
      queryClient,
      request.id,
      transaction.optimisticThreadDataUpdateCount,
      transaction.previousThread,
    );
    settlePendingComposerStatus(
      queryClient,
      request.id,
      transaction.optimisticRowId,
      "failed",
    );
  }
}

export function applySendThreadMessageSuccess({
  queryClient,
  realtimeConnected,
  request,
  result,
  transaction,
}: ApplySendThreadMessageSuccessArgs): void {
  if (transaction?.kind === "accepted-turn") {
    unregisterOptimisticVoiceEntry(transaction.optimisticRowId);
    acceptPendingSentMessage(
      queryClient,
      request.id,
      transaction.optimisticRowId,
    );
  } else if (transaction?.kind === "queued-message") {
    unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
  }

  const optimisticCreatedAt = transaction?.optimisticCreatedAt ?? Date.now();

  if (result.delivery === "queued" && transaction?.kind === "accepted-turn")
    transaction.inboxPrediction?.discard();
  else transaction?.inboxPrediction?.settle();

  prependThreadPromptHistory(
    queryClient,
    request.id,
    buildAcceptedPromptHistoryEntry(optimisticCreatedAt, request.input),
  );

  if (result.delivery === "queued") {
    const optimisticTimelineRowRemoved =
      transaction?.kind === "accepted-turn"
        ? removePendingSentMessage(
            queryClient,
            request.id,
            transaction.optimisticRowId,
          )
        : false;

    reconcileAuthoritativeQueuedMessage(
      queryClient,
      request.id,
      result.queuedMessage,
      transaction?.kind === "queued-message"
        ? transaction.optimisticQueuedMessageId
        : null,
      transaction === undefined || optimisticTimelineRowRemoved,
    );

    if (transaction?.kind === "accepted-turn" && optimisticTimelineRowRemoved) {
      if (transaction.touchedThreadStatus) {
        restoreCachedThreadListEntries(
          queryClient,
          transaction.listRollback,
          (thread) => ({ ...thread, queuedWork: "waiting" }),
        );
        restoreOptimisticThreadSnapshotIfUnchanged(
          queryClient,
          request.id,
          transaction.optimisticThreadDataUpdateCount,
          transaction.previousThread,
        );
      } else {
        applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
          threads.map((thread) =>
            thread.id === request.id
              ? { ...thread, queuedWork: "waiting" }
              : thread,
          ),
        );
      }
    }

    invalidateThreadQueueQueries({ queryClient, threadId: request.id });

    if (
      transaction !== undefined &&
      (transaction.kind !== "accepted-turn" || transaction.touchedThreadStatus)
    )
      settlePendingComposerStatus(
        queryClient,
        request.id,
        transaction.kind === "accepted-turn"
          ? transaction.optimisticRowId
          : transaction.optimisticQueuedMessageId,
        result.delivery,
      );

    return;
  }

  if (transaction?.kind === "queued-message") {
    const optimisticQueuedMessageRemoved = removeOptimisticQueuedMessage(
      queryClient,
      request.id,
      transaction.optimisticQueuedMessageId,
    );

    if (
      optimisticQueuedMessageRemoved &&
      getQueryDataUpdateCount(queryClient, threadQueryKey(request.id)) ===
        transaction.previousThreadDataUpdateCount
    ) {
      applyOptimisticAcceptedTurnThreadState(queryClient, request.id);
    }

    invalidateThreadQueuedMessageListQuery({
      queryClient,
      threadId: request.id,
    });
    void queryClient.invalidateQueries({
      queryKey: threadTimelineQueryKeyPrefix(request.id),
    });
  }

  const applyAcceptedMessageQueries = realtimeConnected
    ? markThreadAcceptedMessageQueriesStale
    : invalidateThreadAcceptedMessageQueriesWithoutRealtime;

  applyAcceptedMessageQueries({
    queryClient,
    threadId: request.id,
  });

  if (
    transaction !== undefined &&
    (transaction.kind !== "accepted-turn" || transaction.touchedThreadStatus)
  )
    settleComposerDeliveryStatus(
      queryClient,
      request.id,
      transaction.kind === "accepted-turn"
        ? transaction.optimisticRowId
        : transaction.optimisticQueuedMessageId,
      result.delivery,
    );
}

export function beginCreateQueuedMessageTransaction({
  queryClient,
  request,
}: CreateQueuedMessageTransactionArgs): CreateQueuedMessageTransaction {
  void queryClient.cancelQueries({
    queryKey: threadQueuedMessagesQueryKey(request.id),
  });

  return insertOptimisticQueuedMessage(queryClient, request);
}

export function rollbackCreateQueuedMessageTransaction({
  queryClient,
  request,
  transaction,
}: RollbackCreateQueuedMessageTransactionArgs): void {
  if (!transaction) {
    return;
  }

  unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
  restoreCachedThreadListEntries(queryClient, transaction.listRollback);

  removeOptimisticQueuedMessage(
    queryClient,
    request.id,
    transaction.optimisticQueuedMessageId,
  );
  settlePendingComposerStatus(
    queryClient,
    request.id,
    transaction.optimisticQueuedMessageId,
    "failed",
  );
}

export function applyQueuedMessageCreateResult({
  queryClient,
  queuedMessage,
  threadId,
  transaction,
}: QueuedMessageSuccessArgs): void {
  if (transaction !== undefined) {
    unregisterOptimisticVoiceEntry(transaction.optimisticQueuedMessageId);
    releasePendingComposerQueuedMessage(
      queryClient,
      threadId,
      transaction.optimisticQueuedMessageId,
    );
  }

  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(threadId),
    (currentQueuedMessages) => {
      if (!currentQueuedMessages) {
        return [queuedMessage];
      }

      if (
        currentQueuedMessages.some(
          (currentQueuedMessage) =>
            currentQueuedMessage.id === queuedMessage.id,
        )
      ) {
        return transaction === undefined
          ? currentQueuedMessages
          : currentQueuedMessages.filter(
              (message) => message.id !== transaction.optimisticQueuedMessageId,
            );
      }

      const optimisticQueuedMessageId =
        transaction?.optimisticQueuedMessageId ?? null;

      if (optimisticQueuedMessageId !== null) {
        const optimisticIndex = currentQueuedMessages.findIndex(
          (currentQueuedMessage) =>
            currentQueuedMessage.id === optimisticQueuedMessageId,
        );

        if (optimisticIndex !== -1) {
          carryQueuedMessageRenderKey(
            queryClient,
            optimisticQueuedMessageId,
            queuedMessage.id,
          );
          const nextQueuedMessages = [...currentQueuedMessages];
          nextQueuedMessages[optimisticIndex] = queuedMessage;

          return nextQueuedMessages;
        }
      }

      return [...currentQueuedMessages, queuedMessage];
    },
  );
  prependThreadPromptHistory(
    queryClient,
    threadId,
    buildQueuedPromptHistoryEntry(queuedMessage),
  );
  invalidateThreadQueueQueries({ queryClient, threadId });

  if (transaction !== undefined)
    settlePendingComposerStatus(
      queryClient,
      threadId,
      transaction.optimisticQueuedMessageId,
      "queued",
    );
}

export function beginUpdateQueuedMessageTransaction({
  queryClient,
  request,
}: UpdateQueuedMessageTransactionArgs): UpdateQueuedMessageTransaction {
  const queryKey = threadQueuedMessagesQueryKey(request.id);
  void queryClient.cancelQueries({ queryKey });

  const previousQueuedMessage = queryClient
    .getQueryData<ThreadQueuedMessageListResponse>(queryKey)
    ?.find((queuedMessage) => queuedMessage.id === request.queuedMessageId);

  const optimisticUpdatedAt = previousQueuedMessage
    ? Math.max(Date.now(), previousQueuedMessage.updatedAt + 1)
    : null;

  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    queryKey,
    (currentQueuedMessages) =>
      currentQueuedMessages?.map((queuedMessage) =>
        queuedMessage.id === request.queuedMessageId
          ? {
              ...queuedMessage,
              content: request.input,
              model: request.model ?? queuedMessage.model,
              serviceTier: request.serviceTier ?? queuedMessage.serviceTier,
              reasoningLevel:
                request.reasoningLevel ?? queuedMessage.reasoningLevel,
              permissionMode:
                request.permissionMode ?? queuedMessage.permissionMode,
              updatedAt: optimisticUpdatedAt ?? queuedMessage.updatedAt,
            }
          : queuedMessage,
      ),
  );

  return { optimisticUpdatedAt, previousQueuedMessage };
}

export function rollbackUpdateQueuedMessageTransaction({
  queryClient,
  request,
  transaction,
}: RollbackUpdateQueuedMessageTransactionArgs): void {
  const previousQueuedMessage = transaction?.previousQueuedMessage;
  const optimisticUpdatedAt = transaction?.optimisticUpdatedAt;

  if (
    previousQueuedMessage !== undefined &&
    optimisticUpdatedAt !== null &&
    optimisticUpdatedAt !== undefined
  ) {
    queryClient.setQueryData<ThreadQueuedMessageListResponse>(
      threadQueuedMessagesQueryKey(request.id),
      (currentQueuedMessages) =>
        currentQueuedMessages?.map((queuedMessage) =>
          queuedMessage.id === request.queuedMessageId &&
          queuedMessage.updatedAt === optimisticUpdatedAt
            ? {
                ...queuedMessage,
                content: previousQueuedMessage.content,
                model: previousQueuedMessage.model,
                serviceTier: previousQueuedMessage.serviceTier,
                reasoningLevel: previousQueuedMessage.reasoningLevel,
                permissionMode: previousQueuedMessage.permissionMode,
                updatedAt: previousQueuedMessage.updatedAt,
              }
            : queuedMessage,
        ),
    );
  }

  invalidateThreadQueueQueries({ queryClient, threadId: request.id });
}

export function applyQueuedMessageUpdateResult({
  queryClient,
  queuedMessage,
  threadId,
}: Omit<QueuedMessageSuccessArgs, "transaction">): void {
  releasePendingComposerQueuedMessage(queryClient, threadId, queuedMessage.id);
  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(threadId),
    (currentQueuedMessages) =>
      currentQueuedMessages?.map((currentQueuedMessage) =>
        currentQueuedMessage.id === queuedMessage.id
          ? queuedMessage
          : currentQueuedMessage,
      ) ?? [queuedMessage],
  );
  invalidateThreadQueueQueries({ queryClient, threadId });
}

export function beginRemoveQueuedMessageTransaction({
  queryClient,
  request,
}: RemoveQueuedMessageTransactionArgs): RemoveQueuedMessageTransaction {
  void queryClient.cancelQueries({
    queryKey: threadQueuedMessagesQueryKey(request.id),
  });

  return removeCachedQueuedMessage(queryClient, request);
}

function isPlainUserQueuedMessage(message: ThreadQueuedMessage): boolean {
  return (
    message.payload.kind === "inline" &&
    message.initiator === "user" &&
    message.senderThreadId === null &&
    (message.messageSource === undefined ||
      message.messageSource.kind === "user")
  );
}

function beginAcceptedQueuedMessageSend(
  queryClient: QueryClient,
  request: SendQueuedMessageRequest,
  previousQueuedMessages: ThreadQueuedMessageListResponse | undefined,
  previousThread: ThreadResponse,
  sentGroup: readonly ThreadQueuedMessage[],
): RemoveQueuedMessageTransaction {
  const queueKey = threadQueuedMessagesQueryKey(request.id);
  const removedIds = new Set(sentGroup.map((message) => message.id));
  const resting = isRestingThreadStatus(previousThread.status);
  const pendingStatusToken = nanoid();
  const optimisticCreatedAt = Date.now();

  for (const id of removedIds)
    releasePendingComposerQueuedMessage(queryClient, request.id, id);
  retainPendingQueuedMessageRemoval(queryClient, request.id, removedIds);
  updateQueuedMessages(queryClient, request.id, (currentQueuedMessages) =>
    removeQueuedMessagesAndRepairGroupEdges(currentQueuedMessages, removedIds),
  );

  const remaining = getQueuedMessages(queryClient, request.id) ?? [];

  beginPendingComposerStatus(
    queryClient,
    request.id,
    pendingStatusToken,
    "active",
  );

  const listRollback = projectCachedThreadListEntries(
    queryClient,
    request.id,
    (thread) =>
      withQueuedMessageWork(
        resting ? withAcceptedTurnStatus(thread) : thread,
        remaining,
        removedIds,
      ),
  );

  if (resting) applyOptimisticAcceptedTurnDetailState(queryClient, request.id);

  const { requestId } = request;

  const optimisticRows =
    requestId !== undefined && sentGroup.every(isPlainUserQueuedMessage)
      ? sentGroup.map((message): TimelineUserConversationRow => {
          const row = buildOptimisticUserMessageRow({
            clientRequestId: requestId,
            createdAt: optimisticCreatedAt,
            input: message.content,
            mode: request.mode,
            threadId: request.id,
            threadStatus: previousThread.status,
          });

          return {
            ...row,
            turnRequest: {
              ...row.turnRequest,
              isGrouped: sentGroup.length > 1,
            },
          };
        })
      : [];

  for (const row of optimisticRows) {
    addPendingSentMessage(queryClient, request.id, row);
  }

  return {
    pendingStatusToken,
    inboxPrediction: resting
      ? predictInboxSnapshot(queryClient, (snapshot) =>
          startInboxTurn(snapshot, request.id),
        )
      : null,
    listRollback,
    optimisticCreatedAt,
    optimisticQueueDataUpdateCount:
      getQueryDataUpdateCount(queryClient, queueKey) ?? 0,
    optimisticRowIds: optimisticRows.map((row) => row.id),
    optimisticThreadDataUpdateCount: getQueryDataUpdateCount(
      queryClient,
      threadQueryKey(request.id),
    ),
    previousQueuedMessages,
    previousThread,
    removedQueuedMessageIds: [...removedIds],
  };
}

export function beginSendQueuedMessageTransaction({
  queryClient,
  request,
}: SendQueuedMessageTransactionArgs): RemoveQueuedMessageTransaction {
  cancelThreadMessageReads(queryClient, request.id);
  const previousQueuedMessages = getQueuedMessages(queryClient, request.id);

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(request.id),
  );

  const sentGroup = queuedMessageSendGroup(
    previousQueuedMessages,
    request.queuedMessageId,
  );

  if (
    previousThread !== undefined &&
    sentGroup.length > 0 &&
    optimisticSendWait(
      queryClient,
      { id: request.id, mode: request.mode, sendNow: true },
      previousThread,
    ) === undefined
  ) {
    return beginAcceptedQueuedMessageSend(
      queryClient,
      request,
      previousQueuedMessages,
      previousThread,
      sentGroup,
    );
  }

  const pendingStatusToken = nanoid();

  const dispatchingMessage = {
    id: request.queuedMessageId,
    sendAt: null,
    waitingOn: null,
  };

  beginPendingComposerStatus(
    queryClient,
    request.id,
    pendingStatusToken,
    "queued",
    { queuedMessage: dispatchingMessage },
  );

  const listRollback = projectCachedThreadListEntries(
    queryClient,
    request.id,
    (thread) =>
      withLocalThreadWork({ ...thread, queuedWork: "waiting" }, [
        localQueuedMessageWork(thread, dispatchingMessage),
      ]),
  );

  return {
    pendingStatusToken,
    inboxPrediction: null,
    listRollback,
    optimisticCreatedAt: Date.now(),
    optimisticQueueDataUpdateCount:
      getQueryDataUpdateCount(
        queryClient,
        threadQueuedMessagesQueryKey(request.id),
      ) ?? 0,
    optimisticRowIds: [],
    optimisticThreadDataUpdateCount: getQueryDataUpdateCount(
      queryClient,
      threadQueryKey(request.id),
    ),
    previousQueuedMessages: getQueuedMessages(queryClient, request.id),
    previousThread,
    removedQueuedMessageIds: [],
  };
}

export function rollbackRemoveQueuedMessageTransaction({
  queryClient,
  request,
  transaction,
}: RollbackRemoveQueuedMessageTransactionArgs): void {
  if (!transaction) {
    return;
  }

  transaction.inboxPrediction?.discard();
  releasePendingQueuedMessageRemoval(
    queryClient,
    request.id,
    transaction.removedQueuedMessageIds,
  );
  removePendingSentMessages(
    queryClient,
    request.id,
    transaction.optimisticRowIds,
  );
  restoreCachedThreadListEntries(queryClient, transaction.listRollback);

  const queueRestored = restoreQueuedMessageSnapshotIfUnchanged(
    queryClient,
    request.id,
    transaction.optimisticQueueDataUpdateCount,
    transaction.previousQueuedMessages,
  );

  if (!queueRestored) {
    invalidateThreadQueueQueries({ queryClient, threadId: request.id });
  }

  if (transaction.removedQueuedMessageIds.length > 0)
    restoreOptimisticThreadSnapshotIfUnchanged(
      queryClient,
      request.id,
      transaction.optimisticThreadDataUpdateCount,
      transaction.previousThread,
    );

  if (transaction.pendingStatusToken !== null)
    settlePendingComposerStatus(
      queryClient,
      request.id,
      transaction.pendingStatusToken,
      "failed",
    );
}

export function settleQueuedMessageAlreadySent({
  queryClient,
  request,
  transaction,
}: RollbackRemoveQueuedMessageTransactionArgs): void {
  rollbackRemoveQueuedMessageTransaction({ queryClient, request, transaction });
  releasePendingComposerQueuedMessage(
    queryClient,
    request.id,
    request.queuedMessageId,
  );
  updateQueuedMessages(queryClient, request.id, (messages) =>
    removeQueuedMessagesAndRepairGroupEdges(
      messages,
      new Set([request.queuedMessageId]),
    ),
  );
  invalidateThreadQueuedMessageSendQueries({
    queryClient,
    threadId: request.id,
  });
}

export function applyQueuedMessageSendResult({
  queryClient,
  request,
  result,
  transaction,
}: ApplyQueuedMessageSendResultArgs): void {
  const accepted =
    transaction !== undefined && transaction.removedQueuedMessageIds.length > 0;

  if (result.delivery === "queued") {
    if (transaction !== undefined) {
      restoreCachedThreadListEntries(queryClient, transaction.listRollback);
    }

    if (accepted) {
      transaction.inboxPrediction?.discard();
      releasePendingQueuedMessageRemoval(
        queryClient,
        request.id,
        transaction.removedQueuedMessageIds,
      );
      removePendingSentMessages(
        queryClient,
        request.id,
        transaction.optimisticRowIds,
      );
      restoreQueuedMessageSnapshotIfUnchanged(
        queryClient,
        request.id,
        transaction.optimisticQueueDataUpdateCount,
        transaction.previousQueuedMessages,
      );
      restoreOptimisticThreadSnapshotIfUnchanged(
        queryClient,
        request.id,
        transaction.optimisticThreadDataUpdateCount,
        transaction.previousThread,
      );
    }

    reconcileAuthoritativeQueuedMessage(
      queryClient,
      request.id,
      result.queuedMessage,
      null,
      transaction === undefined ||
        accepted ||
        getQueryDataUpdateCount(
          queryClient,
          threadQueuedMessagesQueryKey(request.id),
        ) === transaction.optimisticQueueDataUpdateCount,
    );
  } else if (transaction !== undefined) {
    const sendIds = new Set([request.queuedMessageId]);

    releasePendingComposerQueuedMessage(
      queryClient,
      request.id,
      request.queuedMessageId,
    );
    releasePendingQueuedMessageRemoval(
      queryClient,
      request.id,
      transaction.removedQueuedMessageIds,
    );
    transaction.inboxPrediction?.settle();
    confirmPendingQueuedMessageRemoval(queryClient, request.id, sendIds);

    for (const rowId of transaction.optimisticRowIds)
      acceptPendingSentMessage(queryClient, request.id, rowId);

    const hasPendingMessage = getQueuedMessages(queryClient, request.id)?.some(
      (message) => sendIds.has(message.id),
    );

    updateQueuedMessages(queryClient, request.id, (messages) =>
      removeQueuedMessagesAndRepairGroupEdges(messages, sendIds),
    );

    if (
      hasPendingMessage &&
      getQueryDataUpdateCount(queryClient, threadQueryKey(request.id)) ===
        transaction.optimisticThreadDataUpdateCount
    ) {
      applyOptimisticAcceptedTurnThreadState(queryClient, request.id);
    }
  }

  invalidateThreadQueuedMessageSendQueries({
    queryClient,
    threadId: request.id,
  });

  if (transaction?.pendingStatusToken)
    settleComposerDeliveryStatus(
      queryClient,
      request.id,
      transaction.pendingStatusToken,
      result.delivery,
    );
}

export function beginReorderQueuedMessageTransaction({
  queryClient,
  request,
}: ReorderQueuedMessageTransactionArgs): ReorderQueuedMessageTransaction {
  const queryKey = threadQueuedMessagesQueryKey(request.id);
  void queryClient.cancelQueries({ queryKey });
  const previousQueuedMessages = getQueuedMessages(queryClient, request.id);

  updateQueuedMessages(queryClient, request.id, (currentQueuedMessages) => {
    if (!currentQueuedMessages) return currentQueuedMessages;

    const originalLeadGroupIds = collectLeadQueuedMessageGroupIds(
      currentQueuedMessages,
    );

    const reordered = applyQueuedMessageReorder({
      queuedMessages: currentQueuedMessages,
      request,
    });

    return request.groupBoundaryQueuedMessageId !== undefined
      ? applyQueuedMessageGroupBoundary(
          reordered,
          request.groupBoundaryQueuedMessageId,
        )
      : preserveLeadQueuedMessageGroupAfterReorder({
          queuedMessages: reordered,
          originalLeadGroupIds,
        });
  });

  return { previousQueuedMessages };
}

export function rollbackReorderQueuedMessageTransaction({
  queryClient,
  request,
  transaction,
}: RollbackQueuedMessageTransactionArgs): void {
  if (transaction?.previousQueuedMessages !== undefined) {
    queryClient.setQueryData<ThreadQueuedMessageListResponse>(
      threadQueuedMessagesQueryKey(request.id),
      transaction.previousQueuedMessages,
    );
  }

  invalidateThreadQueueQueries({
    queryClient,
    threadId: request.id,
  });
}

export function applyQueuedMessagesResult({
  queryClient,
  queuedMessages,
  request,
}: ApplyQueuedMessagesResultArgs): void {
  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(request.id),
    queuedMessages,
  );
  invalidateThreadQueueQueries({
    queryClient,
    threadId: request.id,
  });
}

export function beginSetQueuedMessageGroupBoundaryTransaction({
  queryClient,
  request,
}: SetQueuedMessageGroupBoundaryTransactionArgs): ReorderQueuedMessageTransaction {
  const queryKey = threadQueuedMessagesQueryKey(request.id);
  void queryClient.cancelQueries({ queryKey });
  const previousQueuedMessages = getQueuedMessages(queryClient, request.id);

  updateQueuedMessages(queryClient, request.id, (currentQueuedMessages) =>
    currentQueuedMessages
      ? applyQueuedMessageGroupBoundary(
          currentQueuedMessages,
          request.groupBoundaryQueuedMessageId,
        )
      : currentQueuedMessages,
  );

  return { previousQueuedMessages };
}

export function beginRestoreQueuedMessageTransaction({
  optimisticIndex,
  optimisticMessage,
  queryClient,
  queuedMessageId,
  threadId,
}: {
  optimisticIndex?: number;
  optimisticMessage?: ThreadQueuedMessage;
  queryClient: QueryClient;
  queuedMessageId: string;
  threadId: string;
}): RestoreQueuedMessageTransaction | undefined {
  if (!optimisticMessage) return undefined;

  const queryKey = threadQueuedMessagesQueryKey(threadId);
  void queryClient.cancelQueries({ queryKey });
  releasePendingQueuedMessageRemoval(queryClient, threadId, [queuedMessageId]);

  const previousQueuedMessages = getQueuedMessages(queryClient, threadId);

  updateQueuedMessages(queryClient, threadId, (currentQueuedMessages) => {
    const existing = currentQueuedMessages ?? [];

    if (existing.some((message) => message.id === optimisticMessage.id)) {
      return existing;
    }

    const next = [...existing];

    const index =
      optimisticIndex === undefined
        ? next.length
        : Math.max(0, Math.min(optimisticIndex, next.length));

    next.splice(index, 0, optimisticMessage);

    return next;
  });

  const nextQueuedMessages = getQueuedMessages(queryClient, threadId) ?? [];

  const listRollback = projectCachedThreadListEntries(
    queryClient,
    threadId,
    (thread) =>
      withQueuedMessageWork(thread, nextQueuedMessages, new Set<string>()),
  );

  return {
    listRollback,
    optimisticQueueDataUpdateCount:
      getQueryDataUpdateCount(queryClient, queryKey) ?? 0,
    previousQueuedMessages,
  };
}

export function rollbackRestoreQueuedMessageTransaction({
  queryClient,
  queuedMessageId,
  threadId,
  transaction,
}: {
  queryClient: QueryClient;
  queuedMessageId: string;
  threadId: string;
  transaction: RestoreQueuedMessageTransaction | undefined;
}): void {
  if (!transaction) return;

  restoreCachedThreadListEntries(queryClient, transaction.listRollback);

  const restored = restoreQueuedMessageSnapshotIfUnchanged(
    queryClient,
    threadId,
    transaction.optimisticQueueDataUpdateCount,
    transaction.previousQueuedMessages,
  );

  if (!restored) {
    updateQueuedMessages(queryClient, threadId, (current) =>
      current?.filter((message) => message.id !== queuedMessageId),
    );
  }

  invalidateThreadQueueQueries({ queryClient, threadId });
}

export function applyQueuedMessageRestoreResult({
  queryClient,
  queuedMessage,
  threadId,
}: {
  queryClient: QueryClient;
  queuedMessage: ThreadQueuedMessage;
  threadId: string;
}): void {
  queryClient.setQueryData<ThreadQueuedMessageListResponse>(
    threadQueuedMessagesQueryKey(threadId),
    (current) => {
      if (!current) return [queuedMessage];

      return current.some((candidate) => candidate.id === queuedMessage.id)
        ? current.map((candidate) =>
            candidate.id === queuedMessage.id ? queuedMessage : candidate,
          )
        : [...current, queuedMessage];
    },
  );
  invalidateThreadQueueQueries({ queryClient, threadId });
}

export function applyQueuedMessageDeleteResult({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): void {
  invalidateThreadQueueQueries({ queryClient, threadId });
}

export function beginStopThreadTransaction({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): StopThreadTransaction {
  void cancelPendingComposerThreadStatusReads(queryClient, threadId);
  void queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(threadId),
  );

  let listRollback!: ReturnType<typeof applyOptimisticStopRequest>;
  let inboxPrediction!: ReturnType<typeof predictInboxSnapshot>;

  startTransition(() => {
    listRollback = applyOptimisticStopRequest(queryClient, threadId);
    inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
      stopInboxTurn(snapshot, threadId),
    );
  });

  return {
    previousThread,
    listRollback,
    inboxPrediction,
    optimisticThreadDataUpdateCount: getQueryDataUpdateCount(
      queryClient,
      threadQueryKey(threadId),
    ),
  };
}

export function rollbackStopThreadTransaction({
  queryClient,
  threadId,
  transaction,
}: RollbackStopThreadTransactionArgs): void {
  if (!transaction) {
    return;
  }

  transaction.inboxPrediction.discard();

  if (
    !restoreOptimisticThreadSnapshotIfUnchanged(
      queryClient,
      threadId,
      transaction.optimisticThreadDataUpdateCount,
      transaction.previousThread,
    )
  )
    void queryClient.invalidateQueries({ queryKey: threadQueryKey(threadId) });

  restoreCachedThreadListEntries(queryClient, transaction.listRollback);
}

export function settleStopThreadTransaction({
  queryClient,
  threadId,
  transaction,
}: ThreadIdCacheArgs & {
  transaction: StopThreadTransaction | undefined;
}): void {
  transaction?.inboxPrediction.settle();
  invalidateThreadListMembershipQueries({ queryClient, threadId });
}

function replaceTimelineMessage(
  rows: readonly TimelineRow[],
  messageId: string,
  replacement: Pick<
    TimelineUserConversationRow,
    "attachments" | "mentions" | "text"
  >,
): TimelineRow[] | null {
  let changed = false;

  const next = rows.map((row): TimelineRow => {
    if (
      row.id === messageId &&
      row.kind === "conversation" &&
      row.role === "user"
    ) {
      changed = true;

      return { ...row, ...replacement };
    }

    if (row.kind === "turn" && row.children !== null) {
      const children = replaceTimelineMessage(
        row.children,
        messageId,
        replacement,
      );

      if (children !== null) {
        changed = true;

        return { ...row, children };
      }
    }

    return row;
  });

  return changed ? next : null;
}

export function beginEditMessageTransaction({
  queryClient,
  request,
}: EditMessageTransactionArgs): EditMessageTransaction {
  for (const queryKey of [
    threadTimelineQueryKeyPrefix(request.id),
    threadTimelineTurnSummaryDetailsQueryKeyPrefix(request.id),
  ])
    void queryClient.cancelQueries({ queryKey });

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(request.id),
  );

  const edited = buildOptimisticUserMessageRow({
    clientRequestId: null,
    createdAt: Date.now(),
    input: request.input,
    mode: "start",
    threadId: request.id,
    threadStatus: previousThread?.status ?? null,
  });

  const timelineSnapshots: TimelineSnapshot[] = [];

  for (const [
    queryKey,
    timeline,
  ] of queryClient.getQueriesData<ThreadTimelineResponse>({
    queryKey: threadTimelineQueryKeyPrefix(request.id),
  })) {
    const rows =
      timeline === undefined
        ? null
        : replaceTimelineMessage(timeline.rows, request.messageId, {
            attachments: edited.attachments,
            mentions: edited.mentions,
            text: edited.text,
          });

    if (timeline === undefined || rows === null) continue;

    queryClient.setQueryData<ThreadTimelineResponse>(queryKey, {
      ...timeline,
      rows,
    });
    timelineSnapshots.push({
      queryKey,
      previous: timeline,
      optimisticDataUpdateCount:
        queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0,
    });
  }

  const startsTurn =
    previousThread !== undefined &&
    optimisticSendWait(
      queryClient,
      { id: request.id, mode: "start", sendNow: true },
      previousThread,
    ) === undefined;

  if (!startsTurn)
    return {
      inboxPrediction: null,
      listRollback: new Map(),
      optimisticThreadDataUpdateCount: null,
      pendingStatusToken: null,
      previousThread,
      timelineSnapshots,
    };

  const pendingStatusToken = nanoid();
  beginPendingComposerStatus(
    queryClient,
    request.id,
    pendingStatusToken,
    "active",
  );

  const listRollback = applyOptimisticAcceptedTurnThreadState(
    queryClient,
    request.id,
  );

  return {
    inboxPrediction: isRestingThreadStatus(previousThread.status)
      ? predictInboxSnapshot(queryClient, (snapshot) =>
          startInboxTurn(snapshot, request.id),
        )
      : null,
    listRollback,
    optimisticThreadDataUpdateCount: getQueryDataUpdateCount(
      queryClient,
      threadQueryKey(request.id),
    ),
    pendingStatusToken,
    previousThread,
    timelineSnapshots,
  };
}

export function rollbackEditMessageTransaction({
  queryClient,
  threadId,
  transaction,
}: SettleEditMessageTransactionArgs): void {
  if (transaction === undefined) return;

  transaction.inboxPrediction?.discard();

  let timelineRestored = true;

  for (const snapshot of transaction.timelineSnapshots) {
    if (
      getQueryDataUpdateCount(queryClient, snapshot.queryKey) ===
      snapshot.optimisticDataUpdateCount
    )
      queryClient.setQueryData(snapshot.queryKey, snapshot.previous);
    else timelineRestored = false;
  }

  if (!timelineRestored)
    void queryClient.invalidateQueries({
      queryKey: threadTimelineQueryKeyPrefix(threadId),
    });

  if (transaction.pendingStatusToken === null) return;

  restoreCachedThreadListEntries(queryClient, transaction.listRollback);
  restoreOptimisticThreadSnapshotIfUnchanged(
    queryClient,
    threadId,
    transaction.optimisticThreadDataUpdateCount,
    transaction.previousThread,
  );
  settlePendingComposerStatus(
    queryClient,
    threadId,
    transaction.pendingStatusToken,
    "failed",
  );
}

export function applyEditMessageResult({
  queryClient,
  threadId,
  transaction,
}: SettleEditMessageTransactionArgs): void {
  transaction?.inboxPrediction?.settle();

  if (transaction?.pendingStatusToken)
    settlePendingComposerStatus(
      queryClient,
      threadId,
      transaction.pendingStatusToken,
      "sent",
    );
}
