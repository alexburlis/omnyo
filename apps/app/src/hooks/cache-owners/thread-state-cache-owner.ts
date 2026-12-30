import type {
  QueryClient,
  QueryFilters,
  QueryKey,
} from "@tanstack/react-query";
import type {
  Environment,
  ThreadListEntry,
  ThreadWithRuntime,
} from "@omnyo/domain";
import type {
  ThreadArchiveAllResponse,
  ThreadResponse,
  ThreadStartMachinesResponse,
} from "@omnyo/server-contract";
import {
  allThreadQueryKeyPrefix,
  environmentQueryKey,
  shelvedThreadsListQueryKey,
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadSearchQueryKeyPrefix,
  threadsQueryKey,
  threadStartMachinesQueryKey,
} from "../queries/query-keys";
import {
  patchCachedQueryData,
  setQueryDataOverInFlightFetch,
} from "./cache-effect-utils";
import { removeEnvironmentScopedQueries } from "./environment-cache-effects";
import {
  invalidateThreadDeleteQueries,
  invalidateThreadListMembershipQueries,
  invalidateThreadListQueries,
  removeThreadScopedQueries,
} from "./mutation-cache-effects";
import {
  applyToCachedThreadListsAndSidebarNavigation,
  applyToCachedSidebarNavigationThreads,
  listSidebarNavigationThreads,
  getCachedSidebarNavigationThreads,
  restoreCachedSidebarNavigation,
  snapshotCachedSidebarNavigation,
  type CachedSidebarNavigationSnapshot,
} from "./query-cache";
import {
  applyToCachedThreadLists,
  getCachedThreadLists,
  iterateThreadListCacheEntries,
  restoreCachedThreadLists,
  restoreRemovedThreadEntries,
  type CachedThreadListSnapshot,
} from "./thread-list-cache-data";
import {
  getCachedThreadDetailListEntry,
  getCachedThreadSnapshots,
  insertArchivedEntriesIntoCachedLists,
  optimisticallyArchiveThreads,
  prependToFirstPage,
  removeLiveThreadsFromCachedLists,
  removeThreadsFromCachedArchivedLists,
  type CachedThreadSnapshot,
} from "./thread-archive-cache";
import {
  applyThreadPatches,
  holdPendingThreadPatches,
  type ThreadMetadataPatch,
} from "./pending-thread-patches";

import {
  holdPendingThreadArchives,
  holdPendingThreadUnarchives,
} from "./pending-thread-membership";
import {
  beginManualUnread,
  clearOptimisticReadFloor,
  getOptimisticReadFloor,
  recordOptimisticReadFloor,
} from "./thread-read-queue";
import {
  predictInboxSnapshot,
  readPredictedInboxSnapshot,
  type InboxPrediction,
} from "./inbox-snapshot-cache-owner";
import {
  archiveInboxThreads,
  captureInboxRows,
  hasInboxRows,
  removeInboxThreads,
  restoreInboxRows,
  retitleInboxThread,
  shelveInboxThread,
  type InboxPredict,
  type InboxRows,
} from "@/lib/inbox-predictions";

interface ThreadIdCacheArgs {
  queryClient: QueryClient;
  threadId: string;
}

interface ThreadRuntimeCacheArgs {
  queryClient: QueryClient;
  thread: ThreadWithRuntime;
}

interface ThreadPinSuccessArgs extends ThreadRuntimeCacheArgs {
  pinSortKey: string | null;
}

interface BeginThreadPinTransactionArgs extends ThreadIdCacheArgs {
  pinnedAt: number;
}

interface BeginThreadReadStateTransactionArgs extends ThreadIdCacheArgs {
  lastReadAt: number | null;
}

interface BeginThreadMetadataTransactionArgs extends ThreadIdCacheArgs {
  groupId?: string | null;
  parentThreadId?: string | null;
  sectionId?: string | null;
  title?: string | null;
}

interface ThreadMetadataUpdate {
  threadId: string;
  groupId?: string | null;
  parentThreadId?: string | null;
  sectionId?: string | null;
  title?: string | null;
  pinnedAt?: number | null;
  shelvedAt?: number | null;
}

interface BeginThreadShelfTransactionArgs extends ThreadIdCacheArgs {
  shelvedAt: number | null;
}

interface BeginThreadMetadataBatchTransactionArgs {
  queryClient: QueryClient;
  updates: readonly ThreadMetadataUpdate[];
}

interface RollbackThreadListMutationTransactionArgs extends ThreadIdCacheArgs {
  transaction: ThreadListMutationTransaction | undefined;
}

interface ArchiveThreadAndChildrenTransactionArgs {
  queryClient: QueryClient;
  threadId: string;
}

interface ArchiveMatchingThreadsTransactionArgs {
  root: string | ((thread: ThreadListEntry) => boolean);
  queryClient: QueryClient;
}

interface RollbackArchiveThreadsTransactionArgs {
  queryClient: QueryClient;
  transaction: ArchiveThreadsTransaction | undefined;
}

interface SettleArchiveThreadsTransactionArgs {
  queryClient: QueryClient;
  response: ThreadArchiveAllResponse | undefined;
  transaction: ArchiveThreadsTransaction | undefined;
}

interface RollbackDeleteThreadTransactionArgs {
  queryClient: QueryClient;
  transaction: DeleteThreadTransaction | undefined;
}

interface SettleDeleteThreadTransactionArgs extends ThreadIdCacheArgs {
  transaction: DeleteThreadTransaction | undefined;
}

export interface ThreadListMutationTransaction {
  inboxPrediction: InboxPrediction | null;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThread: ThreadWithRuntime | undefined;
  previousThreadLists: CachedThreadListSnapshot;
  releasePendingPatches: () => void;
}

export interface ThreadMetadataBatchTransaction {
  inboxPrediction: InboxPrediction | null;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreads: ReadonlyMap<string, ThreadWithRuntime | undefined>;
  previousThreadLists: CachedThreadListSnapshot;
  releasePendingPatches: () => void;
}

export interface ArchiveThreadsTransaction {
  inboxPrediction: InboxPrediction;
  releasePendingArchives: () => void;
  archivedThreadIds: string[];
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreadLists: CachedThreadListSnapshot;
  previousThreads: CachedThreadSnapshot[];
}

export interface DeleteThreadTransaction {
  environmentId: string | null | undefined;
  inboxPrediction: InboxPrediction;
  threadIds: string[];
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreads: CachedThreadSnapshot[];
  previousThreadLists: CachedThreadListSnapshot;
}

function predictInboxChange(
  queryClient: QueryClient,
  predict: InboxPredict | null,
): InboxPrediction | null {
  return predict === null ? null : predictInboxSnapshot(queryClient, predict);
}

function settlingWith(
  release: () => void,
  inboxPrediction: InboxPrediction | null,
): () => void {
  return () => {
    release();
    inboxPrediction?.settle();
  };
}

function removeThreadFromLists(queryClient: QueryClient, id: string): void {
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.filter((thread) => thread.id !== id),
  );
}

function updateThreadInLists(
  queryClient: QueryClient,
  thread: ThreadRuntimeCacheArgs["thread"],
): void {
  const updateThread = (list: ThreadListEntry[]) =>
    list.map((candidate) =>
      candidate.id === thread.id ? { ...candidate, ...thread } : candidate,
    );

  applyToCachedThreadListsAndSidebarNavigation(queryClient, updateThread);
}

function updateThreadPinStateInLists(
  queryClient: QueryClient,
  thread: ThreadPinSuccessArgs["thread"],
  pinSortKey: ThreadPinSuccessArgs["pinSortKey"],
): void {
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.map((candidate) =>
      candidate.id === thread.id
        ? { ...candidate, ...thread, pinSortKey }
        : candidate,
    ),
  );
}

function getOptimisticLastReadAt(
  thread: Pick<ThreadWithRuntime, "latestAttentionAt">,
  lastReadAt: number | null,
): number | null {
  if (lastReadAt === null) {
    return null;
  }

  return Math.max(lastReadAt, thread.latestAttentionAt);
}

export function applyThreadUpdateResult({
  queryClient,
  thread,
}: ThreadRuntimeCacheArgs): void {
  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(thread.id),
    thread,
  );
  invalidateThreadListQueries({ queryClient });
}

interface OptimisticThreadFieldTransactionOptions {
  cancelSidebarNavigation?: boolean;
  patch?: Partial<ThreadWithRuntime>;
  patchThread?: (thread: ThreadWithRuntime) => ThreadWithRuntime;
  applyToLists: (queryClient: QueryClient, threadId: string) => void;
  predictInbox?: () => InboxPredict | null;
  holdPending?: () => () => void;
}

function runOptimisticThreadFieldTransaction(
  queryClient: QueryClient,
  threadId: string,
  {
    cancelSidebarNavigation = true,
    applyToLists,
    patch,
    patchThread,
    predictInbox,
    holdPending,
  }: OptimisticThreadFieldTransactionOptions,
): ThreadListMutationTransaction {
  void queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });

  if (cancelSidebarNavigation) {
    void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });
  }

  const previousThread = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
    (thread) => {
      if (!thread) {
        return thread;
      }

      if (patchThread) {
        return patchThread(thread);
      }

      return {
        ...thread,
        ...(patch ?? {}),
      };
    },
  );
  applyToLists(queryClient, threadId);

  const inboxPrediction = predictInboxChange(
    queryClient,
    predictInbox?.() ?? null,
  );

  return {
    inboxPrediction,
    previousSidebarNavigation,
    previousThread,
    previousThreadLists,
    releasePendingPatches: settlingWith(
      holdPending?.() ?? (() => {}),
      inboxPrediction,
    ),
  };
}

function beginHeldThreadPatchTransaction(
  queryClient: QueryClient,
  threadId: string,
  patch: ThreadMetadataPatch,
): ThreadListMutationTransaction {
  const patches = new Map([[threadId, patch]]);

  const transaction = runOptimisticThreadFieldTransaction(
    queryClient,
    threadId,
    {
      applyToLists: (queryClient) => applyThreadPatches(queryClient, patches),
      predictInbox: () => inboxPatchPrediction(patches),
    },
  );

  return {
    ...transaction,
    releasePendingPatches: settlingWith(
      holdPendingThreadPatches(queryClient, patches),
      transaction.inboxPrediction,
    ),
  };
}

function inboxPatchPrediction(
  patches: ReadonlyMap<string, ThreadMetadataPatch>,
): InboxPredict | null {
  const changes = [...patches].filter(
    ([, patch]) =>
      typeof patch.title === "string" || patch.shelvedAt !== undefined,
  );

  if (changes.length === 0) return null;

  return (snapshot) =>
    changes.reduce((current, [threadId, patch]) => {
      const titled =
        typeof patch.title === "string"
          ? retitleInboxThread(current, threadId, patch.title)
          : current;

      return patch.shelvedAt === undefined
        ? titled
        : shelveInboxThread(titled, threadId, patch.shelvedAt !== null);
    }, snapshot);
}

export function settleThreadPatchTransaction(
  transaction: ThreadListMutationTransaction | undefined,
): void {
  transaction?.releasePendingPatches();
}

export function beginPinThreadTransaction({
  pinnedAt,
  queryClient,
  threadId,
}: BeginThreadPinTransactionArgs): ThreadListMutationTransaction {
  return beginHeldThreadPatchTransaction(queryClient, threadId, {
    pinnedAt,
    pinSortKey: null,
  });
}

export function beginUnpinThreadTransaction({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): ThreadListMutationTransaction {
  return beginHeldThreadPatchTransaction(queryClient, threadId, {
    pinnedAt: null,
    pinSortKey: null,
  });
}

export function beginThreadReadStateTransaction({
  lastReadAt,
  queryClient,
  threadId,
}: BeginThreadReadStateTransactionArgs): ThreadReadStateTransaction {
  const existingThread = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );

  const readQueueSeq =
    lastReadAt === null
      ? beginManualUnread(queryClient, threadId)
      : recordOptimisticReadFloor(
          queryClient,
          threadId,
          lastReadAt,
          existingThread?.latestAttentionAt ?? 0,
        );

  const interruptedQueryKeys = [
    threadQueryKey(threadId),
    threadsQueryKey(),
  ].flatMap((queryKey) =>
    queryClient
      .getQueryCache()
      .findAll({ queryKey })
      .filter((query) => query.state.fetchStatus !== "idle")
      .map((query) => query.queryKey),
  );

  const transaction = runOptimisticThreadFieldTransaction(
    queryClient,
    threadId,
    {
      cancelSidebarNavigation: false,
      applyToLists: (queryClient, threadId) =>
        applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
          list.map((thread) =>
            thread.id === threadId
              ? {
                  ...thread,
                  lastReadAt: getOptimisticLastReadAt(thread, lastReadAt),
                }
              : thread,
          ),
        ),
      patchThread: (thread) => ({
        ...thread,
        lastReadAt: getOptimisticLastReadAt(thread, lastReadAt),
      }),
    },
  );

  return { ...transaction, lastReadAt, interruptedQueryKeys, readQueueSeq };
}

export interface ThreadReadStateTransaction extends ThreadListMutationTransaction {
  lastReadAt: number | null;
  interruptedQueryKeys: QueryKey[];
  readQueueSeq: number;
}

export function settleThreadReadStateTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: ThreadReadStateTransaction | undefined;
}): void {
  for (const queryKey of transaction?.interruptedQueryKeys ?? []) {
    void queryClient.invalidateQueries(
      { exact: true, queryKey },
      { cancelRefetch: false },
    );
  }
}

export function rollbackThreadReadStateTransaction({
  queryClient,
  threadId,
  transaction,
}: ThreadIdCacheArgs & {
  transaction: ThreadReadStateTransaction | undefined;
}): void {
  if (!transaction) return;
  const { lastReadAt, readQueueSeq } = transaction;
  clearOptimisticReadFloor(queryClient, threadId, readQueueSeq);

  function restore<
    T extends Pick<
      ThreadWithRuntime,
      "id" | "lastReadAt" | "latestAttentionAt"
    >,
  >(
    current: T,
    previous:
      | Pick<ThreadWithRuntime, "lastReadAt" | "latestAttentionAt">
      | undefined,
  ): T {
    return current.id === threadId &&
      previous &&
      current.lastReadAt === getOptimisticLastReadAt(previous, lastReadAt)
      ? { ...current, lastReadAt: previous.lastReadAt }
      : current;
  }

  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
    (current) => current && restore(current, transaction.previousThread),
  );

  for (const snapshot of transaction.previousThreadLists) {
    const previous = [...iterateThreadListCacheEntries(snapshot.data)].find(
      (thread) => thread.id === threadId,
    );

    applyToCachedThreadLists(queryClient, {
      queryKey: snapshot.queryKey,
      mapper: (list) => list.map((thread) => restore(thread, previous)),
    });
  }

  const previous = transaction.previousSidebarNavigation
    ? listSidebarNavigationThreads(transaction.previousSidebarNavigation).find(
        (thread) => thread.id === threadId,
      )
    : undefined;

  applyToCachedSidebarNavigationThreads({
    queryClient,
    mapper: (list) => list.map((thread) => restore(thread, previous)),
  });
}

function findThreadMetadataInCache(
  queryClient: QueryClient,
  threadId: string,
):
  | Pick<ThreadWithRuntime, "parentThreadId" | "sectionId" | "title">
  | undefined {
  const thread = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );

  if (thread) return thread;

  const sidebarThread = getCachedSidebarNavigationThreads(queryClient).find(
    (entry) => entry.id === threadId,
  );

  if (sidebarThread) return sidebarThread;

  for (const { data } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    for (const entry of iterateThreadListCacheEntries(data)) {
      if (entry.id === threadId) return entry;
    }
  }

  return undefined;
}

interface ThreadRenameQueue {
  confirmed: string | null | undefined;
  tail: Promise<ThreadResponse | void>;
}

const renameQueues = new WeakMap<QueryClient, Map<string, ThreadRenameQueue>>();

export function isThreadRename(update: {
  title?: string | null | undefined;
}): update is { title: string | null } {
  return (
    update.title !== undefined &&
    Object.keys(update).every(
      (key) =>
        key === "id" ||
        key === "threadId" ||
        key === "title" ||
        key === "signal",
    )
  );
}

/** Show each edit immediately and serialize saves per chat so rollback can use the last accepted title. */
export function runThreadRename({
  queryClient,
  threadId,
  title,
  send,
}: ThreadIdCacheArgs & {
  title: string | null;
  send: () => Promise<ThreadResponse>;
}): Promise<ThreadResponse> {
  const queues =
    renameQueues.get(queryClient) ?? new Map<string, ThreadRenameQueue>();

  renameQueues.set(queryClient, queues);

  const queue: ThreadRenameQueue = queues.get(threadId) ?? {
    confirmed: findThreadMetadataInCache(queryClient, threadId)?.title,
    tail: Promise.resolve(),
  };

  queues.set(threadId, queue);

  const transaction = beginThreadMetadataTransaction({
    queryClient,
    threadId,
    title,
  });

  const write: Promise<ThreadResponse> = queue.tail
    .then(send, send)
    .then(
      (thread) => {
        queue.confirmed = thread.title;

        return thread;
      },
      (error: unknown) => {
        transaction.inboxPrediction?.discard();
        throw error;
      },
    )
    .finally(() => {
      transaction.releasePendingPatches();

      if (queue.tail !== write) return;
      queues.delete(threadId);

      // INVARIANT: Rolling back a rename must preserve concurrent edits to other fields.
      const confirmed = queue.confirmed;

      const reconcile = <T extends Pick<ThreadWithRuntime, "id" | "title">>(
        current: T,
      ): T =>
        current.id === threadId &&
        current.title === title &&
        confirmed !== undefined &&
        confirmed !== title
          ? { ...current, title: confirmed }
          : current;

      setQueryDataOverInFlightFetch<ThreadWithRuntime>(
        queryClient,
        threadQueryKey(threadId),
        (current) => current && reconcile(current),
      );
      void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
      void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

      if (confirmed !== title)
        applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
          list.map(reconcile),
        );
      invalidateThreadListQueries({ queryClient });
    });

  queue.tail = write;

  return write;
}

function resolveThreadMetadataPatch(
  queryClient: QueryClient,
  update: ThreadMetadataUpdate,
): ThreadMetadataPatch {
  const {
    groupId,
    pinnedAt,
    sectionId: rawSectionId,
    shelvedAt,
    threadId,
    title,
  } = update;

  let { parentThreadId } = update;
  let sectionId = rawSectionId;

  if (parentThreadId === null && sectionId === undefined) {
    const thread = findThreadMetadataInCache(queryClient, threadId);

    if (thread?.parentThreadId) {
      const parent = findThreadMetadataInCache(
        queryClient,
        thread.parentThreadId,
      );

      if (parent) {
        sectionId = parent.sectionId;
      } else {
        parentThreadId = undefined;
      }
    }
  }

  return {
    ...(pinnedAt !== undefined ? { pinnedAt, pinSortKey: null } : {}),
    ...(shelvedAt !== undefined ? { shelvedAt, shelfSortKey: null } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(sectionId !== undefined ? { sectionId } : {}),
    ...(groupId !== undefined ? { groupId } : {}),
    ...(parentThreadId !== undefined ? { parentThreadId } : {}),
  };
}

export function beginThreadMetadataTransaction({
  groupId,
  parentThreadId,
  sectionId,
  queryClient,
  threadId,
  title,
}: BeginThreadMetadataTransactionArgs): ThreadListMutationTransaction {
  const patch = resolveThreadMetadataPatch(queryClient, {
    groupId,
    parentThreadId,
    sectionId,
    threadId,
    title,
  });

  return beginHeldThreadPatchTransaction(queryClient, threadId, patch);
}

function threadDetailFilters(
  threadIds: readonly string[],
  ids: ReadonlySet<string> = new Set(threadIds),
): QueryFilters[] {
  if (threadIds.length < 2 || ids.size !== threadIds.length)
    return threadIds.map((id) => ({ queryKey: threadQueryKey(id) }));

  return [
    {
      queryKey: allThreadQueryKeyPrefix(),
      predicate: ({ queryKey }) =>
        typeof queryKey[1] === "string" && ids.has(queryKey[1]),
    },
  ];
}

export function beginThreadMetadataBatchTransaction({
  queryClient,
  updates,
}: BeginThreadMetadataBatchTransactionArgs): ThreadMetadataBatchTransaction {
  return runThreadMetadataBatchTransaction(queryClient, updates);
}

function runThreadMetadataBatchTransaction(
  queryClient: QueryClient,
  updates: BeginThreadMetadataBatchTransactionArgs["updates"],
  afterPatches?: () => void,
): ThreadMetadataBatchTransaction {
  const ids = new Set(updates.map((update) => update.threadId));
  const threadIds = [...ids];

  for (const filter of threadDetailFilters(threadIds, ids))
    void queryClient.cancelQueries(filter);
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousThreads = new Map(
    threadIds.map((threadId) => [
      threadId,
      queryClient.getQueryData<ThreadWithRuntime>(threadQueryKey(threadId)),
    ]),
  );

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const patches = new Map<string, ThreadMetadataPatch>();

  for (const update of updates) {
    patches.set(update.threadId, {
      ...patches.get(update.threadId),
      ...resolveThreadMetadataPatch(queryClient, update),
    });
  }

  applyThreadPatches(queryClient, patches);
  afterPatches?.();

  const inboxPrediction = predictInboxChange(
    queryClient,
    inboxPatchPrediction(patches),
  );

  return {
    inboxPrediction,
    previousSidebarNavigation,
    previousThreads,
    previousThreadLists,
    releasePendingPatches: settlingWith(
      holdPendingThreadPatches(queryClient, patches),
      inboxPrediction,
    ),
  };
}

export function rollbackThreadMetadataBatchTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: ThreadMetadataBatchTransaction | undefined;
}): void {
  if (!transaction) return;
  transaction.inboxPrediction?.discard();

  for (const [threadId, thread] of transaction.previousThreads) {
    queryClient.setQueryData(threadQueryKey(threadId), thread);
  }

  restoreCachedThreadLists(queryClient, transaction.previousThreadLists);
  restoreCachedSidebarNavigation(
    queryClient,
    transaction.previousSidebarNavigation,
  );
}

export function applyThreadMetadataBatchResult({
  queryClient,
  threads,
}: {
  queryClient: QueryClient;
  threads: readonly ThreadWithRuntime[];
}): void {
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));

  for (const thread of threads) {
    queryClient.setQueryData(threadQueryKey(thread.id), thread);
  }

  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.map((thread) => {
      const result = threadsById.get(thread.id);

      return result ? { ...thread, ...result } : thread;
    }),
  );
  invalidateThreadListQueries({ queryClient });
}

export function invalidateThreadMetadataBatch({
  queryClient,
  threadIds,
}: {
  queryClient: QueryClient;
  threadIds: readonly string[];
}): void {
  for (const filter of threadDetailFilters(threadIds))
    void queryClient.invalidateQueries(filter);

  invalidateThreadListQueries({ queryClient });
}

export function rollbackThreadListMutationTransaction({
  queryClient,
  threadId,
  transaction,
}: RollbackThreadListMutationTransactionArgs): void {
  if (!transaction) {
    return;
  }

  transaction.inboxPrediction?.discard();
  transaction.releasePendingPatches();
  queryClient.setQueryData(
    threadQueryKey(threadId),
    transaction.previousThread,
  );
  restoreCachedThreadLists(queryClient, transaction.previousThreadLists);
  restoreCachedSidebarNavigation(
    queryClient,
    transaction.previousSidebarNavigation,
  );
}

export function applyThreadPinStateResult({
  pinSortKey,
  queryClient,
  thread,
}: ThreadPinSuccessArgs): void {
  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(thread.id),
    thread,
  );
  updateThreadPinStateInLists(queryClient, thread, pinSortKey);
}

export function applyThreadOrderResult({
  queryClient,
  orderedRoots,
}: {
  queryClient: QueryClient;
  orderedRoots: readonly ThreadListEntry[];
}): void {
  const rootsById = new Map(orderedRoots.map((thread) => [thread.id, thread]));
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.map((thread) => {
      const result = rootsById.get(thread.id);

      return result ? { ...thread, ...result } : thread;
    }),
  );
}

export function settleThreadListMembershipMutation({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): void {
  invalidateThreadListMembershipQueries({ queryClient, threadId });
}

const MAX_ARCHIVED_REMEMBERED = 32;

function trimMapLru<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;

    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const archivedListEntries = new WeakMap<
  QueryClient,
  Map<string, ThreadListEntry>
>();

const archivedInboxRows = new WeakMap<QueryClient, Map<string, InboxRows>>();

function rememberArchivedInboxRows(
  queryClient: QueryClient,
  threadIds: readonly string[],
): void {
  const snapshot = readPredictedInboxSnapshot(queryClient);

  if (snapshot === undefined) return;
  const remembered = archivedInboxRows.get(queryClient) ?? new Map();
  archivedInboxRows.set(queryClient, remembered);

  for (const threadId of threadIds) {
    const rows = captureInboxRows(snapshot, [threadId]);

    if (hasInboxRows(rows)) {
      remembered.delete(threadId);
      remembered.set(threadId, rows);
    }
  }

  trimMapLru(remembered, MAX_ARCHIVED_REMEMBERED);
}

function takeArchivedInboxRows(
  queryClient: QueryClient,
  threadId: string,
): InboxRows | undefined {
  const remembered = archivedInboxRows.get(queryClient);
  const rows = remembered?.get(threadId);
  remembered?.delete(threadId);

  return rows;
}

function takeArchivedListEntry(
  queryClient: QueryClient,
  threadId: string,
): ThreadListEntry | undefined {
  const remembered = archivedListEntries.get(queryClient);
  const entry = remembered?.get(threadId);
  remembered?.delete(threadId);

  return entry;
}

export function beginUnarchiveThreadTransaction({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): ThreadListMutationTransaction {
  let restoredEntry: ThreadListEntry | undefined;

  return runOptimisticThreadFieldTransaction(queryClient, threadId, {
    holdPending: () =>
      holdPendingThreadUnarchives(
        queryClient,
        restoredEntry === undefined ? [] : [restoredEntry],
      ),
    applyToLists: (queryClient, threadId) => {
      const remembered = takeArchivedListEntry(queryClient, threadId);

      const thread =
        getCachedThreadLists(queryClient, {
          queryKey: threadsQueryKey(),
        })
          .flatMap(({ data }) => [...iterateThreadListCacheEntries(data)])
          .find((candidate) => candidate.id === threadId) ??
        getCachedSidebarNavigationThreads(queryClient).find(
          (candidate) => candidate.id === threadId,
        ) ??
        remembered ??
        getCachedThreadDetailListEntry(queryClient, threadId);

      removeThreadFromLists(queryClient, threadId);

      if (!thread) return;
      const restored = { ...thread, archivedAt: null };
      restoredEntry = restored;
      applyToCachedSidebarNavigationThreads({
        queryClient,
        mapper: (list, projectId) =>
          projectId === thread.projectId ? [...list, restored] : list,
      });
    },
    patch: { archivedAt: null },
    predictInbox: () => {
      const rows = takeArchivedInboxRows(queryClient, threadId);

      return rows === undefined
        ? null
        : (snapshot) => restoreInboxRows(snapshot, rows);
    },
  });
}

export async function settleUnarchiveThreadTransaction({
  queryClient,
  threadId,
  transaction,
}: ThreadIdCacheArgs & {
  transaction: ThreadListMutationTransaction | undefined;
}): Promise<void> {
  try {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) }),
      queryClient.cancelQueries({ queryKey: threadsQueryKey() }),
      queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() }),
    ]);
  } finally {
    settleThreadPatchTransaction(transaction);
    settleThreadListMembershipMutation({ queryClient, threadId });
  }
}

function beginArchiveMatchingThreadsTransaction({
  root,
  queryClient,
}: ArchiveMatchingThreadsTransactionArgs): ArchiveThreadsTransaction {
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const liveEntries = readCachedLiveThreadTree(queryClient, root).filter(
    (entry) => entry.archivedAt === null,
  );

  const archivedThreadIds = liveEntries.map((entry) => entry.id);
  const archivedIds = new Set(archivedThreadIds);

  for (const filter of threadDetailFilters(archivedThreadIds, archivedIds))
    void queryClient.cancelQueries(filter);

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const previousThreads = getCachedThreadSnapshots({
    queryClient,
    threadIds: archivedThreadIds,
  });

  const archivedAt = Date.now();

  const remembered = archivedListEntries.get(queryClient) ?? new Map();
  archivedListEntries.set(queryClient, remembered);

  for (const entry of liveEntries) {
    remembered.delete(entry.id);
    remembered.set(entry.id, entry);
  }

  trimMapLru(remembered, MAX_ARCHIVED_REMEMBERED);

  const archivedEntries = liveEntries.map((entry) => ({
    ...entry,
    archivedAt,
  }));

  rememberArchivedInboxRows(queryClient, archivedThreadIds);
  optimisticallyArchiveThreads({
    archivedAt,
    queryClient,
    threadIds: archivedThreadIds,
  });
  removeLiveThreadsFromCachedLists({
    matchesThread: (thread) => archivedIds.has(thread.id),
    queryClient,
  });
  insertArchivedEntriesIntoCachedLists({
    entries: archivedEntries,
    queryClient,
  });

  const inboxPrediction = predictInboxSnapshot(queryClient, (snapshot) =>
    archiveInboxThreads(snapshot, archivedThreadIds),
  );

  return {
    inboxPrediction,
    releasePendingArchives: settlingWith(
      holdPendingThreadArchives(
        queryClient,
        archivedThreadIds,
        archivedEntries,
      ),
      inboxPrediction,
    ),
    archivedThreadIds,
    previousSidebarNavigation,
    previousThreadLists,
    previousThreads,
  };
}

function getCachedThreadEntries(queryClient: QueryClient): ThreadListEntry[] {
  return [
    ...getCachedSidebarNavigationThreads(queryClient),
    ...getCachedThreadLists(queryClient, {
      queryKey: threadsQueryKey(),
    }).flatMap(({ data }) => [...iterateThreadListCacheEntries(data)]),
  ];
}

export function readCachedLiveThreadTree(
  queryClient: QueryClient,
  root: ArchiveMatchingThreadsTransactionArgs["root"],
): ThreadListEntry[] {
  const entries = new Map<string, ThreadListEntry>();

  for (const entry of getCachedThreadEntries(queryClient)) {
    if (entries.get(entry.id)?.archivedAt !== null)
      entries.set(entry.id, entry);
  }

  // INVARIANT: A deep link can load the chat and its children before the sidebar.
  if (typeof root === "string" && !entries.has(root)) {
    const detail = getCachedThreadDetailListEntry(queryClient, root);

    if (detail) entries.set(root, detail);
  }

  const treeIds = getCachedThreadTreeIds(
    entries.values(),
    typeof root === "string" ? (entry) => entry.id === root : root,
  );

  return [...treeIds].flatMap((id) => {
    const entry = entries.get(id);

    return entry === undefined || entry.deletedAt !== null ? [] : [entry];
  });
}

function getCachedThreadTreeIds(
  threads: Iterable<ThreadListEntry>,
  matchesRoot: (thread: ThreadListEntry) => boolean,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  const threadIds = new Set<string>();

  for (const thread of threads) {
    if (matchesRoot(thread)) threadIds.add(thread.id);

    if (thread.parentThreadId !== null) {
      const children = childrenByParent.get(thread.parentThreadId) ?? [];
      children.push(thread.id);
      childrenByParent.set(thread.parentThreadId, children);
    }
  }

  for (const threadId of threadIds) {
    for (const childId of childrenByParent.get(threadId) ?? [])
      threadIds.add(childId);
  }

  return threadIds;
}

function getCachedThreadFamilyIds(
  queryClient: QueryClient,
  threadId: string,
): Set<string> {
  const entries = getCachedThreadEntries(queryClient);

  const parentIds = new Map(
    entries.map((thread) => [thread.id, thread.parentThreadId]),
  );

  const lineage = new Set([threadId]);
  let rootId = threadId;

  for (
    let parentId = parentIds.get(rootId);
    parentId != null && !lineage.has(parentId);
    parentId = parentIds.get(rootId)
  ) {
    lineage.add(parentId);
    rootId = parentId;
  }

  const familyIds = getCachedThreadTreeIds(
    entries,
    (thread) => thread.id === rootId,
  );

  familyIds.add(threadId);

  return familyIds;
}

function markShelvedRootRead(queryClient: QueryClient, rootId: string): void {
  const readAt = Date.now();

  const markRead = <T extends ThreadWithRuntime>(thread: T): T => ({
    ...thread,
    lastReadAt: getOptimisticLastReadAt(thread, readAt),
  });

  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(rootId),
    (thread) => thread && markRead(thread),
  );
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.some((thread) => thread.id === rootId)
      ? list.map((thread) => (thread.id === rootId ? markRead(thread) : thread))
      : list,
  );
}

function getCachedFamilyEntries(
  queryClient: QueryClient,
  rootId: string,
  familyIds: ReadonlySet<string>,
): ThreadListEntry[] {
  const entries = new Map<string, ThreadListEntry>();

  for (const entry of getCachedThreadEntries(queryClient)) {
    if (
      familyIds.has(entry.id) &&
      entry.archivedAt === null &&
      !entries.has(entry.id)
    )
      entries.set(entry.id, entry);
  }

  return [...entries.values()].sort((left, right) =>
    left.id === rootId
      ? -1
      : right.id === rootId
        ? 1
        : right.id < left.id
          ? -1
          : right.id > left.id
            ? 1
            : 0,
  );
}

function moveFamilyToShelvedList(
  queryClient: QueryClient,
  entries: readonly ThreadListEntry[],
): void {
  for (const { queryKey, data } of getCachedThreadLists(queryClient, {
    queryKey: shelvedThreadsListQueryKey(),
  })) {
    const present = new Set(
      [...iterateThreadListCacheEntries(data)].map(({ id }) => id),
    );

    const missing = entries.filter((entry) => !present.has(entry.id));

    if (missing.length > 0)
      patchCachedQueryData(
        queryClient,
        queryKey,
        prependToFirstPage(data, missing),
      );
  }
}

function moveFamilyToSidebarNavigation(
  queryClient: QueryClient,
  entries: readonly ThreadListEntry[],
): void {
  const present = new Set(
    getCachedSidebarNavigationThreads(queryClient).map(({ id }) => id),
  );

  const missing = entries.filter((entry) => !present.has(entry.id));

  if (missing.length === 0) return;
  applyToCachedSidebarNavigationThreads({
    queryClient,
    mapper: (list, projectId) => {
      const added = missing.filter((entry) => entry.projectId === projectId);

      return added.length === 0 ? list : [...list, ...added];
    },
  });
}

export function beginThreadShelfTransaction({
  queryClient,
  shelvedAt,
  threadId,
}: BeginThreadShelfTransactionArgs) {
  const familyIds = getCachedThreadFamilyIds(queryClient, threadId);

  return runThreadMetadataBatchTransaction(
    queryClient,
    [...familyIds].map((familyThreadId) => ({
      threadId: familyThreadId,
      shelvedAt,
    })),
    () => {
      if (shelvedAt !== null) markShelvedRootRead(queryClient, threadId);
      const entries = getCachedFamilyEntries(queryClient, threadId, familyIds);

      if (shelvedAt === null)
        moveFamilyToSidebarNavigation(queryClient, entries);
      else moveFamilyToShelvedList(queryClient, entries);
    },
  );
}

export function beginArchiveThreadAndChildrenTransaction({
  queryClient,
  threadId,
}: ArchiveThreadAndChildrenTransactionArgs): ArchiveThreadsTransaction {
  return beginArchiveMatchingThreadsTransaction({
    queryClient,
    root: threadId,
  });
}

export function beginArchiveEnvironmentThreadsTransaction({
  queryClient,
  environmentId,
}: {
  queryClient: QueryClient;
  environmentId: string;
}): ArchiveThreadsTransaction {
  return beginArchiveMatchingThreadsTransaction({
    queryClient,
    root: (thread) =>
      thread.environmentId === environmentId && thread.archivedAt === null,
  });
}

function restoreThreadListMembership(
  queryClient: QueryClient,
  threadIds: ReadonlySet<string>,
  previousThreadLists: CachedThreadListSnapshot,
  previousSidebarNavigation: CachedSidebarNavigationSnapshot,
): void {
  restoreCachedThreadLists(queryClient, previousThreadLists, threadIds);

  if (!previousSidebarNavigation) return;

  const previousProjects = [
    previousSidebarNavigation.personalProject,
    ...previousSidebarNavigation.projects,
  ];

  applyToCachedSidebarNavigationThreads({
    queryClient,
    mapper: (list, projectId) =>
      restoreRemovedThreadEntries(
        list,
        previousProjects.find((project) => project.id === projectId)?.threads ??
          [],
        threadIds,
      ),
  });
}

export function rollbackArchiveThreadsTransaction({
  queryClient,
  transaction,
}: RollbackArchiveThreadsTransactionArgs): void {
  if (!transaction) {
    return;
  }

  transaction.inboxPrediction.discard();
  transaction.releasePendingArchives();
  removeThreadsFromCachedArchivedLists({
    queryClient,
    threadIds: new Set(transaction.archivedThreadIds),
  });

  restoreThreadListMembership(
    queryClient,
    new Set(transaction.archivedThreadIds),
    transaction.previousThreadLists,
    transaction.previousSidebarNavigation,
  );

  for (const snapshot of transaction.previousThreads) {
    queryClient.setQueryData(threadQueryKey(snapshot.id), snapshot.thread);
  }
}

export async function settleArchiveThreadsTransaction({
  queryClient,
  response,
  transaction,
}: SettleArchiveThreadsTransactionArgs): Promise<void> {
  const filters: QueryFilters[] = [
    { queryKey: threadsQueryKey() },
    { queryKey: sidebarNavigationQueryKey() },
    { queryKey: threadSearchQueryKeyPrefix() },
    ...threadDetailFilters(
      response?.archivedThreadIds ?? transaction?.archivedThreadIds ?? [],
    ),
  ];

  try {
    await Promise.all(
      filters.map((filter) => queryClient.cancelQueries(filter)),
    );
    await Promise.all(
      filters.map((filter) => queryClient.invalidateQueries(filter)),
    );
  } finally {
    transaction?.releasePendingArchives();
  }
}

export function beginDeleteThreadTransaction({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): DeleteThreadTransaction {
  void queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousThread = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const threadIds = [
    ...getCachedThreadTreeIds(
      getCachedThreadEntries(queryClient),
      (thread) => thread.id === threadId,
    ),
  ];

  if (!threadIds.includes(threadId)) threadIds.push(threadId);

  for (const id of threadIds) {
    void queryClient.cancelQueries({ queryKey: threadQueryKey(id) });
  }

  const previousThreads = getCachedThreadSnapshots({ queryClient, threadIds });
  const environmentId = previousThread?.environmentId;

  for (const id of threadIds)
    removeThreadScopedQueries({ queryClient, threadId: id });
  removeEnvironmentScopedQueries({ environmentId, queryClient });
  const removedIds = new Set(threadIds);
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.filter((thread) => !removedIds.has(thread.id)),
  );

  return {
    environmentId,
    inboxPrediction: predictInboxSnapshot(queryClient, (snapshot) =>
      removeInboxThreads(snapshot, threadIds),
    ),
    threadIds,
    previousSidebarNavigation,
    previousThreads,
    previousThreadLists,
  };
}

export function rollbackDeleteThreadTransaction({
  queryClient,
  transaction,
}: RollbackDeleteThreadTransactionArgs): void {
  if (!transaction) return;
  transaction.inboxPrediction.discard();

  for (const snapshot of transaction.previousThreads)
    queryClient.setQueryData(threadQueryKey(snapshot.id), snapshot.thread);
  restoreThreadListMembership(
    queryClient,
    new Set(transaction.threadIds),
    transaction.previousThreadLists,
    transaction.previousSidebarNavigation,
  );
}

export function settleDeleteThreadTransaction({
  queryClient,
  threadId,
  transaction,
}: SettleDeleteThreadTransactionArgs): void {
  transaction?.inboxPrediction.settle();

  for (const id of transaction?.threadIds ?? [threadId])
    removeThreadScopedQueries({ queryClient, threadId: id });
  removeEnvironmentScopedQueries({
    environmentId: transaction?.environmentId,
    queryClient,
  });
  invalidateThreadDeleteQueries({ queryClient });
}

export interface RestoreThreadEnvironmentTransaction {
  environmentId: string | null | undefined;
  previousEnvironment: Environment | undefined;
  previousThread: ThreadResponse | undefined;
  threadId: string;
}

export function beginRestoreThreadEnvironmentTransaction({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): RestoreThreadEnvironmentTransaction {
  void queryClient.cancelQueries({ queryKey: threadQueryKey(threadId) });

  const previousThread = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(threadId),
  );

  const environmentId = previousThread?.environmentId;

  if (environmentId) {
    void queryClient.cancelQueries({
      queryKey: environmentQueryKey(environmentId),
    });
  }

  const previousEnvironment = environmentId
    ? queryClient.getQueryData<Environment>(environmentQueryKey(environmentId))
    : undefined;

  if (previousThread) {
    queryClient.setQueryData<ThreadResponse>(threadQueryKey(threadId), {
      ...previousThread,
      canRestoreEnvironment: false,
    });
  }

  if (environmentId && previousEnvironment) {
    queryClient.setQueryData<Environment>(environmentQueryKey(environmentId), {
      ...previousEnvironment,
      status: "ready",
    });
  }

  return {
    environmentId,
    previousEnvironment,
    previousThread,
    threadId,
  };
}

export function rollbackRestoreThreadEnvironmentTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: RestoreThreadEnvironmentTransaction | undefined;
}): void {
  if (!transaction) return;

  if (transaction.previousThread !== undefined) {
    queryClient.setQueryData(
      threadQueryKey(transaction.threadId),
      transaction.previousThread,
    );
  }

  if (
    transaction.environmentId &&
    transaction.previousEnvironment !== undefined
  ) {
    queryClient.setQueryData(
      environmentQueryKey(transaction.environmentId),
      transaction.previousEnvironment,
    );
  }
}

export function applyThreadEnvironmentRestoreResult({
  queryClient,
  thread,
}: ThreadRuntimeCacheArgs): void {
  applyThreadUpdateResult({ queryClient, thread });

  if (thread.environmentId !== null) {
    void queryClient.invalidateQueries({
      queryKey: environmentQueryKey(thread.environmentId),
    });
  }
}

export interface MoveThreadStartTransaction {
  previousListing: ThreadStartMachinesResponse | undefined;
  threadId: string;
}

export function beginMoveThreadStartTransaction({
  hostId,
  queryClient,
  threadId,
}: {
  hostId: string;
  queryClient: QueryClient;
  threadId: string;
}): MoveThreadStartTransaction {
  const queryKey = threadStartMachinesQueryKey(threadId);
  void queryClient.cancelQueries({ queryKey });

  const previousListing =
    queryClient.getQueryData<ThreadStartMachinesResponse>(queryKey);

  if (previousListing !== undefined) {
    queryClient.setQueryData<ThreadStartMachinesResponse>(queryKey, {
      ...previousListing,
      originHostId: hostId,
    });
  }

  return { previousListing, threadId };
}

export function rollbackMoveThreadStartTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: MoveThreadStartTransaction | undefined;
}): void {
  if (!transaction) return;

  if (transaction.previousListing !== undefined) {
    queryClient.setQueryData(
      threadStartMachinesQueryKey(transaction.threadId),
      transaction.previousListing,
    );
  }
}

export function expectedChatEnvironment(
  queryClient: QueryClient,
  threadId: string,
) {
  const expectedEnvironmentId = queryClient.getQueryData<ThreadResponse>(
    threadQueryKey(threadId),
  )?.environmentId;

  return expectedEnvironmentId ? { expectedEnvironmentId } : {};
}

export function invalidateThreadStartMachinesQuery({
  queryClient,
  threadId,
}: ThreadIdCacheArgs): void {
  void queryClient.invalidateQueries({
    queryKey: threadStartMachinesQueryKey(threadId),
  });
}

export function applyThreadReadStateResult({
  queryClient,
  thread,
  readQueueSeq,
}: ThreadRuntimeCacheArgs & { readQueueSeq?: number }): void {
  if (readQueueSeq !== undefined) {
    const floor = getOptimisticReadFloor(queryClient, thread.id);

    if (floor !== undefined && floor.seq !== readQueueSeq) {
      return;
    }
  }

  queryClient.setQueryData<ThreadWithRuntime>(
    threadQueryKey(thread.id),
    thread,
  );
  updateThreadInLists(queryClient, thread);
}
