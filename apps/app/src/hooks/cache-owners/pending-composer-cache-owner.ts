import type { QueryClient } from "@tanstack/react-query";
import type {
  ThreadListEntry,
  ThreadQueuedMessage,
  QueuedMessageWork,
  ThreadStatusChangeMetadata,
  ThreadWorkSummary,
} from "@omnyo/domain";
import type {
  SidebarBootstrapResponse,
  ThreadResponse,
} from "@omnyo/server-contract";
import {
  sidebarNavigationQueryKey,
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadsQueryKey,
} from "../queries/query-keys";
import { patchCachedQueryData } from "./cache-effect-utils";
import { isPagedThreadListQueryKey } from "./query-cache";
import {
  localQueuedMessageWork,
  projectLocalThreadWork,
  type LocalQueuedMessage,
} from "./local-thread-work";
import { applyToCachedThreadLists } from "./thread-list-cache-data";

interface RetainedQueuedMessage {
  row: ThreadQueuedMessage;
  accepted: boolean;
}

const removedQueuedMessagesByClient = new WeakMap<
  QueryClient,
  Map<string, Map<string, "pending" | "confirmed">>
>();

const pendingQueuedMessagesByClient = new WeakMap<
  QueryClient,
  Map<string, Map<string, RetainedQueuedMessage>>
>();

type ThreadStatusFields = Omit<ThreadStatusChangeMetadata, "activity">;

function threadStatusSnapshot({
  status,
  runtime,
  latestAttentionAt,
  lastMessageAt,
  updatedAt,
}: ThreadStatusFields): ThreadStatusFields {
  return { status, runtime, latestAttentionAt, lastMessageAt, updatedAt };
}

interface ComposerInput {
  kind: "active" | "queued";
  accepted: boolean;
  acceptedAfter: number | null;
  awaitsQueueDispatch: boolean;
  queuedMessage: LocalQueuedMessage | null;
  localWork: QueuedMessageWork | null;
}

interface ComposerThreadState {
  generation: number;
  authoritative: ThreadStatusFields | null;
  inputs: Map<string, ComposerInput>;
}

const threadStateByClient = new WeakMap<
  QueryClient,
  Map<string, ComposerThreadState>
>();

const generationByClient = new WeakMap<QueryClient, number>();

function advanceComposerGeneration(
  queryClient: QueryClient,
  state: ComposerThreadState,
): void {
  const generation = (generationByClient.get(queryClient) ?? 0) + 1;
  generationByClient.set(queryClient, generation);
  state.generation = generation;
}

export function getComposerStateGeneration(queryClient: QueryClient): number {
  return generationByClient.get(queryClient) ?? 0;
}

function composerThreadState(
  queryClient: QueryClient,
  threadId: string,
): ComposerThreadState {
  let threads = threadStateByClient.get(queryClient);

  if (threads === undefined) {
    threads = new Map();
    threadStateByClient.set(queryClient, threads);
  }

  let state = threads.get(threadId);

  if (state === undefined) {
    state = { generation: 0, authoritative: null, inputs: new Map() };
    threads.set(threadId, state);
  }

  return state;
}

export function retainPendingComposerThreadState(
  queryClient: QueryClient,
  threadId: string,
  token: string,
  kind: "active" | "queued",
  previous: ThreadStatusFields | undefined,
  queuedMessage: LocalQueuedMessage | null = null,
  localWork: QueuedMessageWork | null = null,
  awaitsQueueDispatch = false,
): void {
  const state = composerThreadState(queryClient, threadId);
  state.authoritative ??= previous ? threadStatusSnapshot(previous) : null;
  state.inputs.set(token, {
    kind,
    accepted: false,
    acceptedAfter: null,
    awaitsQueueDispatch,
    queuedMessage,
    localWork,
  });
  advanceComposerGeneration(queryClient, state);
}

export function settlePendingComposerThreadState(
  queryClient: QueryClient,
  threadId: string,
  token: string,
  outcome: "sent" | "queued" | "failed",
): ThreadStatusFields | null {
  const state = composerThreadState(queryClient, threadId);
  const input = state.inputs.get(token);

  if (input === undefined) return null;

  if (outcome === "failed") {
    state.inputs.delete(token);

    if (state.inputs.size === 0 && state.authoritative === null) {
      threadStateByClient.get(queryClient)?.delete(threadId);
    }
  } else {
    input.accepted = true;
    input.acceptedAfter = state.authoritative?.updatedAt ?? null;
    input.kind = outcome === "sent" ? "active" : "queued";
  }

  advanceComposerGeneration(queryClient, state);

  return [...state.inputs.values()].some((pending) => pending.kind === "active")
    ? null
    : state.authoritative;
}

export function pendingComposerThreadStatusQueryKeys(threadId: string) {
  return [
    sidebarNavigationQueryKey(),
    threadsQueryKey(),
    threadQueryKey(threadId),
    threadDetailBootstrapQueryKey(threadId),
  ];
}

export function cancelPendingComposerThreadStatusReads(
  queryClient: QueryClient,
  threadId: string,
): Promise<void[]> {
  const threadsPrefix = threadsQueryKey()[0];

  return Promise.all(
    pendingComposerThreadStatusQueryKeys(threadId).map((queryKey) =>
      queryClient.cancelQueries({
        queryKey,
        ...(queryKey[0] === threadsPrefix
          ? {
              predicate: (query) => !isPagedThreadListQueryKey(query.queryKey),
            }
          : {}),
      }),
    ),
  );
}

function readCachedSidebarNavigationThread(
  queryClient: QueryClient,
  threadId: string,
): ThreadListEntry | undefined {
  const navigation = queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );

  if (!navigation) return undefined;

  for (const project of navigation.projects) {
    const match = project.threads.find((thread) => thread.id === threadId);

    if (match !== undefined) return match;
  }

  return navigation.personalProject.threads.find(
    (thread) => thread.id === threadId,
  );
}

function restoreCachedThreadStatus(
  queryClient: QueryClient,
  threadId: string,
  restore: ThreadStatusFields,
): void {
  const mapRestored = (threads: ThreadListEntry[]) =>
    threads.map((thread) =>
      thread.id === threadId && thread.updatedAt <= restore.updatedAt
        ? { ...thread, ...restore }
        : thread,
    );

  applyToCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
    mapper: mapRestored,
  });

  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) return navigation;

      return {
        ...navigation,
        projects: navigation.projects.map((project) => ({
          ...project,
          threads: mapRestored(project.threads),
        })),
        personalProject: {
          ...navigation.personalProject,
          threads: mapRestored(navigation.personalProject.threads),
        },
      };
    },
  );

  queryClient.setQueryData<ThreadResponse>(
    threadQueryKey(threadId),
    (thread) => {
      if (!thread) return thread;

      return thread.updatedAt <= restore.updatedAt
        ? { ...thread, ...restore }
        : thread;
    },
  );
}

export function beginPendingComposerStatus(
  queryClient: QueryClient,
  threadId: string,
  token: string,
  kind: "active" | "queued",
  {
    cancelReads = true,
    previous,
    queuedMessage = null,
  }: {
    cancelReads?: boolean;
    previous?: ThreadStatusFields | undefined;
    queuedMessage?: LocalQueuedMessage | null;
  } = {},
): void {
  if (cancelReads)
    void cancelPendingComposerThreadStatusReads(queryClient, threadId);

  retainPendingComposerThreadState(
    queryClient,
    threadId,
    token,
    kind,
    previous ??
      queryClient.getQueryData<ThreadResponse>(threadQueryKey(threadId)) ??
      readCachedSidebarNavigationThread(queryClient, threadId),
    queuedMessage,
  );
}

export function settlePendingComposerStatus(
  queryClient: QueryClient,
  threadId: string,
  token: string,
  outcome: "sent" | "queued" | "failed",
  { cancelReads = true }: { cancelReads?: boolean } = {},
): void {
  if (cancelReads)
    void cancelPendingComposerThreadStatusReads(queryClient, threadId);

  const restore = settlePendingComposerThreadState(
    queryClient,
    threadId,
    token,
    outcome,
  );

  if (restore !== null) {
    restoreCachedThreadStatus(queryClient, threadId, restore);
  }

  for (const queryKey of pendingComposerThreadStatusQueryKeys(threadId)) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export function getComposerThreadStateGeneration(
  queryClient: QueryClient,
  threadId: string,
): number {
  return threadStateByClient.get(queryClient)?.get(threadId)?.generation ?? 0;
}

export function hasPendingComposerThreadState(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  return [
    ...(threadStateByClient.get(queryClient)?.get(threadId)?.inputs.values() ??
      []),
  ].some((input) => !input.accepted);
}

function isDispatchingAcceptedQueue(incoming: ThreadStatusFields): boolean {
  if (incoming.status !== "idle") return false;

  if (carriesWork(incoming) && incoming.work !== null)
    return (
      incoming.work.primary.label === "working" &&
      incoming.work.activity.some((item) => item.kind === "queue") &&
      incoming.work.requiredInput.length === 0 &&
      incoming.work.failures.length === 0 &&
      incoming.work.waits.length === 0
    );

  if ("queuedWork" in incoming && incoming.queuedWork === "waiting")
    return true;

  if (
    "queuedMessageCount" in incoming &&
    typeof incoming.queuedMessageCount === "number" &&
    incoming.queuedMessageCount > 0
  )
    return true;

  return false;
}

export function reconcileComposerThreadState<T extends ThreadStatusFields>(
  queryClient: QueryClient,
  threadId: string,
  current: T | undefined,
  incoming: T,
  source: "realtime" | "fresh-read" | "stale-read" = "realtime",
): T {
  const state = composerThreadState(queryClient, threadId);
  state.authoritative ??= current ? threadStatusSnapshot(current) : null;
  const previous = state.authoritative;

  if (
    previous !== null &&
    incoming.updatedAt < previous.updatedAt &&
    current !== undefined
  )
    return current;

  if (
    source !== "stale-read" &&
    (previous === null || incoming.updatedAt >= previous.updatedAt)
  )
    state.authoritative = threadStatusSnapshot(incoming);

  const stoppedAfterAcceptance =
    source === "realtime" &&
    current?.status === "stopping" &&
    (incoming.status === "idle" || incoming.status === "error");

  for (const [token, input] of state.inputs) {
    if (!input.accepted) continue;

    if (
      (source === "fresh-read" &&
        !(
          input.kind === "active" &&
          input.awaitsQueueDispatch &&
          isDispatchingAcceptedQueue(incoming)
        )) ||
      (stoppedAfterAcceptance &&
        input.kind === "active" &&
        input.acceptedAfter !== null &&
        incoming.updatedAt > input.acceptedAfter) ||
      (source === "realtime" &&
        input.kind === "active" &&
        input.acceptedAfter !== null &&
        incoming.updatedAt > input.acceptedAfter &&
        incoming.status === "error")
    )
      state.inputs.delete(token);
  }

  let projected =
    previous !== null && incoming.updatedAt < previous.updatedAt
      ? { ...incoming, ...previous }
      : incoming;

  let clearInterimQueuedWork = false;
  let hasQueuedInput = false;

  for (const input of state.inputs.values()) {
    if (
      input.kind === "active" &&
      incoming.status !== "active" &&
      incoming.status !== "starting" &&
      incoming.status !== "stopping"
    ) {
      projected = {
        ...projected,
        status: current?.status === "stopping" ? "stopping" : "active",
        runtime: {
          ...projected.runtime,
          displayStatus:
            current?.runtime.displayStatus === "waiting-for-host"
              ? "waiting-for-host"
              : current?.status === "stopping"
                ? "stopping"
                : "active",
        },
      };

      if (
        input.accepted &&
        input.awaitsQueueDispatch &&
        isDispatchingAcceptedQueue(incoming)
      )
        clearInterimQueuedWork = true;
    }

    if (input.kind === "queued") {
      hasQueuedInput = true;

      if ("queuedWork" in incoming)
        projected = { ...projected, queuedWork: "waiting" };
    }
  }

  if (
    clearInterimQueuedWork &&
    !hasQueuedInput &&
    "queuedWork" in projected &&
    projected.queuedWork === "waiting"
  )
    projected = { ...projected, queuedWork: "none" };

  const unaccepted = [...state.inputs.values()].filter(
    (input) => !input.accepted,
  );

  const promotedToActive =
    projected.status !== incoming.status &&
    projected.status === "active" &&
    carriesWork(projected) &&
    projected.work?.primary.label !== "working";

  if ((unaccepted.length === 0 && !promotedToActive) || !carriesWork(projected))
    return projected;

  const thread = {
    id: threadId,
    status: projected.status,
    runtime: projected.runtime,
    work: projected.work,
  };

  return {
    ...projected,
    work: projectLocalThreadWork(
      thread,
      unaccepted.flatMap((input) =>
        input.localWork !== null
          ? [input.localWork]
          : input.queuedMessage === null
            ? []
            : [localQueuedMessageWork(thread, input.queuedMessage)],
      ),
      {
        preserveFailures: unaccepted.some((input) => input.localWork !== null),
      },
    ),
  };
}

function carriesWork<T extends object>(
  value: T,
): value is T & { work: ThreadWorkSummary | null } {
  return "work" in value;
}

export function retainPendingComposerQueuedMessage(
  queryClient: QueryClient,
  threadId: string,
  row: ThreadQueuedMessage,
  options?: { accepted?: boolean },
): void {
  let threads = pendingQueuedMessagesByClient.get(queryClient);

  if (threads === undefined) {
    threads = new Map();
    pendingQueuedMessagesByClient.set(queryClient, threads);
  }

  let rows = threads.get(threadId);

  if (rows === undefined) {
    rows = new Map();
    threads.set(threadId, rows);
  }

  rows.set(row.id, { row, accepted: options?.accepted === true });
}

export function beginPendingQueuedMessagesRead(
  queryClient: QueryClient,
  threadId: string,
): (fetched: ThreadQueuedMessage[]) => ThreadQueuedMessage[] {
  const pending = pendingQueuedMessagesByClient.get(queryClient)?.get(threadId);
  const acceptedBeforeRead = new Set<string>();

  if (pending !== undefined) {
    for (const [id, entry] of pending) {
      if (entry.accepted) acceptedBeforeRead.add(id);
    }
  }

  return (fetched) =>
    mergePendingComposerQueuedMessages(
      queryClient,
      threadId,
      fetched,
      acceptedBeforeRead,
    );
}

export function releasePendingComposerQueuedMessage(
  queryClient: QueryClient,
  threadId: string,
  rowId: string,
): void {
  const threads = pendingQueuedMessagesByClient.get(queryClient);
  const rows = threads?.get(threadId);

  if (rows === undefined) return;
  rows.delete(rowId);

  if (rows.size === 0) threads?.delete(threadId);
}

function removedQueuedMessages(
  queryClient: QueryClient,
  threadId: string,
): Map<string, "pending" | "confirmed"> {
  let threads = removedQueuedMessagesByClient.get(queryClient);

  if (threads === undefined) {
    threads = new Map();
    removedQueuedMessagesByClient.set(queryClient, threads);
  }

  let removed = threads.get(threadId);

  if (removed === undefined) {
    removed = new Map();
    threads.set(threadId, removed);
  }

  return removed;
}

export function retainPendingQueuedMessageRemoval(
  queryClient: QueryClient,
  threadId: string,
  queuedMessageIds: Iterable<string>,
): void {
  const removed = removedQueuedMessages(queryClient, threadId);

  for (const id of queuedMessageIds) removed.set(id, "pending");
}

export function confirmPendingQueuedMessageRemoval(
  queryClient: QueryClient,
  threadId: string,
  queuedMessageIds: Iterable<string>,
): void {
  const removed = removedQueuedMessages(queryClient, threadId);

  for (const id of queuedMessageIds) removed.set(id, "confirmed");
}

export function releasePendingQueuedMessageRemoval(
  queryClient: QueryClient,
  threadId: string,
  queuedMessageIds: Iterable<string>,
): void {
  const threads = removedQueuedMessagesByClient.get(queryClient);
  const removed = threads?.get(threadId);

  if (removed === undefined) return;

  for (const id of queuedMessageIds) removed.delete(id);

  if (removed.size === 0) threads?.delete(threadId);
}

export function mergePendingComposerQueuedMessages(
  queryClient: QueryClient,
  threadId: string,
  fetched: ThreadQueuedMessage[],
  acceptedBeforeRead?: ReadonlySet<string>,
): ThreadQueuedMessage[] {
  const fetchedIds = new Set(fetched.map((row) => row.id));
  const removedMap = removedQueuedMessagesByClient.get(queryClient);
  let removed = removedMap?.get(threadId);

  if (removed !== undefined) {
    for (const [id, state] of removed)
      if (state === "confirmed" && !fetchedIds.has(id)) removed.delete(id);

    if (removed.size === 0) {
      removedMap?.delete(threadId);
      removed = undefined;
    }
  }

  const messages =
    removed === undefined
      ? fetched
      : fetched.filter((row) => !removed.has(row.id));

  const pendingMap = pendingQueuedMessagesByClient.get(queryClient);
  const pending = pendingMap?.get(threadId);

  if (pending === undefined || pending.size === 0) return messages;

  for (const [id, entry] of pending) {
    if (
      entry.accepted &&
      (fetchedIds.has(id) || acceptedBeforeRead?.has(id) === true)
    ) {
      pending.delete(id);
    }
  }

  if (pending.size === 0) {
    pendingMap?.delete(threadId);

    return messages;
  }

  const existing = new Set(messages.map((row) => row.id));

  const missing = [...pending.values()]
    .filter(
      ({ row }) => !existing.has(row.id) && !(removed?.has(row.id) === true),
    )
    .map(({ row }) => row);

  return missing.length === 0 ? messages : [...messages, ...missing];
}
