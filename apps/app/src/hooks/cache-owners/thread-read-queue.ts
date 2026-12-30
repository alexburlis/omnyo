import { notifyManager, type QueryClient } from "@tanstack/react-query";
import type { ThreadListEntry, ThreadWithRuntime } from "@omnyo/domain";
import type {
  SidebarBootstrapResponse,
  ThreadResponse,
} from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import {
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadsQueryKey,
} from "../queries/query-keys";
import { patchCachedQueryData } from "./cache-effect-utils";
import {
  applyToCachedThreadLists,
  getCachedThreadLists,
  iterateThreadListCacheEntries,
} from "./thread-list-cache-data";

export interface ThreadReadFloorEntry {
  readAt: number | null;
  latestAttentionAt: number;
  seq: number;
  inFlightAttentionAt: number | null;
  inFlight: Promise<void> | null;
  unconfirmedFromLastReadAt?: number | null;
}

type ThreadReadLike = Pick<
  ThreadWithRuntime,
  "id" | "lastReadAt" | "latestAttentionAt"
>;

const readFloorsByClient = new WeakMap<
  QueryClient,
  Map<string, ThreadReadFloorEntry>
>();

function getClientReadFloors(
  queryClient: QueryClient,
): Map<string, ThreadReadFloorEntry> {
  let floors = readFloorsByClient.get(queryClient);

  if (!floors) {
    floors = new Map();
    readFloorsByClient.set(queryClient, floors);
  }

  return floors;
}

function isAbortLikeObject(error: { name?: unknown; code?: unknown }): boolean {
  return (
    error.name === "AbortError" ||
    error.code === "ABORT_ERR" ||
    error.code === "ERR_CANCELED"
  );
}

function findThreadReadState(
  queryClient: QueryClient,
  threadId: string,
): { lastReadAt: number | null; latestAttentionAt: number } | null {
  const thread = queryClient.getQueryData<ThreadWithRuntime>(
    threadQueryKey(threadId),
  );

  if (thread) {
    return {
      lastReadAt: thread.lastReadAt,
      latestAttentionAt: thread.latestAttentionAt,
    };
  }

  const navigation = queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );

  if (navigation) {
    for (const project of navigation.projects) {
      const entry = project.threads.find((item) => item.id === threadId);

      if (entry) {
        return {
          lastReadAt: entry.lastReadAt,
          latestAttentionAt: entry.latestAttentionAt,
        };
      }
    }

    const personal = navigation.personalProject.threads.find(
      (item) => item.id === threadId,
    );

    if (personal) {
      return {
        lastReadAt: personal.lastReadAt,
        latestAttentionAt: personal.latestAttentionAt,
      };
    }
  }

  for (const { data } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    for (const entry of iterateThreadListCacheEntries(data)) {
      if (entry.id === threadId) {
        return {
          lastReadAt: entry.lastReadAt,
          latestAttentionAt: entry.latestAttentionAt,
        };
      }
    }
  }

  return null;
}

function patchReadAtInSidebar(
  queryClient: QueryClient,
  threadId: string,
  transform: <T extends ThreadReadLike>(thread: T) => T,
): void {
  const queryKey = sidebarNavigationQueryKey();

  const current = queryClient.getQueryData<SidebarBootstrapResponse>(queryKey);

  if (!current) return;

  let projectsChanged = false;

  const mapProject = <TProject extends { threads: ThreadListEntry[] }>(
    project: TProject,
  ): TProject => {
    let changed = false;

    const nextThreads = project.threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      const next = transform(thread);

      if (next !== thread) changed = true;

      return next;
    });

    if (!changed) return project;
    projectsChanged = true;

    return { ...project, threads: nextThreads };
  };

  const nextProjects = current.projects.map(mapProject);
  const nextPersonal = mapProject(current.personalProject);

  if (!projectsChanged) return;

  patchCachedQueryData<SidebarBootstrapResponse>(queryClient, queryKey, {
    ...current,
    projects: nextProjects,
    personalProject: nextPersonal,
  });
}

function patchReadAtAcrossCaches(
  queryClient: QueryClient,
  threadId: string,
  transform: <T extends ThreadReadLike>(thread: T) => T,
): void {
  notifyManager.batch(() => {
    queryClient.setQueryData<ThreadWithRuntime>(
      threadQueryKey(threadId),
      (current) => (current ? transform(current) : current),
    );
    applyToCachedThreadLists(queryClient, {
      queryKey: threadsQueryKey(),
      mapper: (list) =>
        list.some((thread) => thread.id === threadId)
          ? list.map((thread) =>
              thread.id === threadId ? transform(thread) : thread,
            )
          : list,
    });
    patchReadAtInSidebar(queryClient, threadId, transform);
  });
}

export function getOptimisticReadFloor(
  queryClient: QueryClient,
  threadId: string,
): ThreadReadFloorEntry | undefined {
  return readFloorsByClient.get(queryClient)?.get(threadId);
}

export function applyOptimisticReadFloor<T extends ThreadReadLike>(
  queryClient: QueryClient,
  thread: T,
): T {
  const entry = readFloorsByClient.get(queryClient)?.get(thread.id);

  if (!entry || entry.readAt === null) return thread;

  if (thread.latestAttentionAt > entry.readAt) return thread;

  if (thread.lastReadAt !== null && thread.lastReadAt >= entry.readAt) {
    return thread;
  }

  return {
    ...thread,
    lastReadAt: Math.max(entry.readAt, thread.latestAttentionAt),
  };
}

export function hasOptimisticReadFloorForAttention(
  queryClient: QueryClient,
  threadId: string,
  latestAttentionAt: number,
): boolean {
  const entry = readFloorsByClient.get(queryClient)?.get(threadId);

  if (!entry || entry.readAt === null) return false;

  return entry.readAt >= latestAttentionAt;
}

export function recordOptimisticReadFloor(
  queryClient: QueryClient,
  threadId: string,
  readAt: number,
  latestAttentionAt: number,
): number {
  const floors = getClientReadFloors(queryClient);
  const existing = floors.get(threadId);
  const seq = (existing?.seq ?? 0) + 1;
  floors.set(threadId, {
    readAt: Math.max(readAt, latestAttentionAt),
    latestAttentionAt,
    seq,
    inFlightAttentionAt: existing?.inFlightAttentionAt ?? null,
    inFlight: existing?.inFlight ?? null,
  });

  return seq;
}

export function beginManualUnread(
  queryClient: QueryClient,
  threadId: string,
): number {
  const floors = getClientReadFloors(queryClient);
  const existing = floors.get(threadId);
  const seq = (existing?.seq ?? 0) + 1;
  floors.set(threadId, {
    readAt: null,
    latestAttentionAt: existing?.latestAttentionAt ?? 0,
    seq,
    inFlightAttentionAt: null,
    inFlight: null,
  });

  return seq;
}

export function clearOptimisticReadFloor(
  queryClient: QueryClient,
  threadId: string,
  expectedSeq?: number,
): void {
  const floors = readFloorsByClient.get(queryClient);

  if (!floors) return;

  if (expectedSeq !== undefined && floors.get(threadId)?.seq !== expectedSeq) {
    return;
  }

  floors.delete(threadId);
}

export interface MarkThreadReadOptimisticallyOptions {
  force?: boolean;
  send?: (threadId: string) => Promise<ThreadResponse>;
  now?: number;
}

/**
 * Marks a thread read on frame 0 and dispatches a coalesced, non-aborting
 * background POST /threads/:id/read request.
 */
export function markThreadReadOptimistically(
  queryClient: QueryClient,
  threadId: string,
  options?: MarkThreadReadOptimisticallyOptions,
): Promise<void> | undefined {
  if (!threadId) return undefined;

  const state = findThreadReadState(queryClient, threadId);

  if (!state) return undefined;

  const alreadyRead =
    state.lastReadAt !== null && state.lastReadAt >= state.latestAttentionAt;

  if (alreadyRead && !options?.force) return undefined;

  const floors = getClientReadFloors(queryClient);
  const existing = floors.get(threadId);

  if (
    !options?.force &&
    existing?.inFlight !== null &&
    existing?.inFlight !== undefined &&
    existing.inFlightAttentionAt !== null &&
    existing.inFlightAttentionAt >= state.latestAttentionAt
  ) {
    return existing.inFlight;
  }

  const previousLastReadAt =
    existing?.unconfirmedFromLastReadAt !== undefined
      ? existing.unconfirmedFromLastReadAt
      : state.lastReadAt;

  const targetAttentionAt = state.latestAttentionAt;

  const optimisticReadAt = Math.max(
    options?.now ?? Date.now(),
    targetAttentionAt,
  );

  const seq = (existing?.seq ?? 0) + 1;

  const entry: ThreadReadFloorEntry = {
    readAt: optimisticReadAt,
    latestAttentionAt: targetAttentionAt,
    seq,
    inFlightAttentionAt: targetAttentionAt,
    inFlight: null,
    unconfirmedFromLastReadAt: previousLastReadAt,
  };

  floors.set(threadId, entry);

  patchReadAtAcrossCaches(queryClient, threadId, (thread) => {
    if (thread.latestAttentionAt > optimisticReadAt) return thread;

    if (thread.lastReadAt !== null && thread.lastReadAt >= optimisticReadAt) {
      return thread;
    }

    return {
      ...thread,
      lastReadAt: Math.max(optimisticReadAt, thread.latestAttentionAt),
    };
  });

  const send =
    options?.send ?? ((id: string) => sdk.threads.markRead({ threadId: id }));

  const request = send(threadId)
    .then((serverThread) => {
      const current = floors.get(threadId);

      if (current?.seq !== seq) return;

      current.inFlight = null;
      current.inFlightAttentionAt = null;
      delete current.unconfirmedFromLastReadAt;

      if (
        serverThread.lastReadAt !== null &&
        serverThread.lastReadAt >= targetAttentionAt
      ) {
        current.readAt = Math.max(current.readAt ?? 0, serverThread.lastReadAt);
      }

      patchReadAtAcrossCaches(queryClient, threadId, (thread) => {
        if (thread.latestAttentionAt > (serverThread.lastReadAt ?? -Infinity)) {
          return thread;
        }

        return serverThread.lastReadAt === thread.lastReadAt
          ? thread
          : { ...thread, lastReadAt: serverThread.lastReadAt };
      });
    })
    .catch((error: unknown) => {
      const current = floors.get(threadId);

      if (current?.seq !== seq) return;

      current.inFlight = null;
      current.inFlightAttentionAt = null;

      if (
        typeof error === "object" &&
        error !== null &&
        isAbortLikeObject(error)
      ) {
        return;
      }

      floors.delete(threadId);
      patchReadAtAcrossCaches(queryClient, threadId, (thread) =>
        thread.lastReadAt === optimisticReadAt
          ? { ...thread, lastReadAt: previousLastReadAt }
          : thread,
      );
    });

  entry.inFlight = request;

  return request;
}

export function resetThreadReadQueueForTests(queryClient: QueryClient): void {
  readFloorsByClient.delete(queryClient);
}
