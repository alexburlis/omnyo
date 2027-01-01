import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  Thread,
  ThreadListEntry,
  ThreadStatusChangeMetadata,
} from "@omnyo/domain";
import {
  applyToCachedThreadLists,
  getCachedThreadLists,
  iterateThreadListCacheEntries,
} from "./thread-list-cache-data";
import { bumpDiffPatchEvictionGeneration } from "./environment-diff-patch-cache-owner";
import { patchCachedQueryData } from "./cache-effect-utils";
import { applyOptimisticReadFloor } from "./thread-read-queue";
import { readCachedSidebarBootstrap } from "@/lib/sidebar-bootstrap-cache";
import {
  getComposerThreadStateGeneration,
  getComposerStateGeneration,
  hasPendingComposerThreadState,
  reconcileComposerThreadState,
} from "./pending-composer-cache-owner";
import type {
  SidebarBootstrapResponse,
  ThreadResponse,
  ThreadWithIncludesResponse,
} from "@omnyo/server-contract";
import {
  ARCHIVED_THREADS_LIST_KIND,
  SHELVED_THREADS_LIST_KIND,
  ENVIRONMENT_WORK_STATUS_QUERY_KEY,
  environmentDiffFilesQueryKeyPrefix,
  environmentDiffPatchQueryKeyPrefix,
  environmentFilePreviewQueryKeyPrefix,
  environmentMergeBaseBranchesQueryKeyPrefix,
  environmentPullRequestQueryKey,
  environmentQueryKey,
  environmentWorkStatusQueryKey,
  environmentWorkStatusQueryKeyPrefix,
  SIDEBAR_NAVIGATION_QUERY_KEY,
  sidebarNavigationQueryKey,
  THREADS_QUERY_KEY,
  threadQueryKey,
  threadsQueryKey,
  type EnvironmentWorkStatusQueryKey,
  type ArchivedThreadsListFilters,
  type ThreadListQueryFilters,
} from "../queries/query-keys";

interface EnvironmentInvalidationParams {
  environmentId: string;
}

interface EnvironmentDiffPatchRemovalParams {
  environmentId: string;
  queryClient: QueryClient;
}

interface ProjectThreadListInvalidationParams {
  projectId: string;
  queryClient: QueryClient;
}

interface CachedGlobalThreadListInvalidationParams {
  queryClient: QueryClient;
}

type SidebarNavigationProject = SidebarBootstrapResponse["projects"][number];

export type CachedThreadListsAndSidebarNavigationMapper = (
  threads: ThreadListEntry[],
) => ThreadListEntry[];

type SidebarNavigationThreadMapper = (
  threads: ThreadListEntry[],
  projectId: string,
) => ThreadListEntry[];

interface ApplyToCachedSidebarNavigationThreadsArgs {
  mapper: SidebarNavigationThreadMapper;
  queryClient: QueryClient;
}

export type CachedSidebarNavigationSnapshot =
  | SidebarBootstrapResponse
  | undefined;

function getThreadListFiltersFromQueryKey(
  queryKey: QueryKey,
): ThreadListQueryFilters | undefined {
  if (queryKey[0] !== THREADS_QUERY_KEY) {
    return undefined;
  }

  const candidate = queryKey[1];

  if (candidate === undefined) {
    return undefined;
  }

  if (!isThreadListQueryFilters(candidate)) {
    return undefined;
  }

  return candidate;
}

function isThreadListQueryFilters(
  candidate: unknown,
): candidate is ThreadListQueryFilters {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    return false;
  }

  if (!("archived" in candidate) || typeof candidate.archived !== "boolean") {
    return false;
  }

  if (
    "projectId" in candidate &&
    candidate.projectId !== undefined &&
    typeof candidate.projectId !== "string"
  ) {
    return false;
  }

  if (
    "parentThreadId" in candidate &&
    candidate.parentThreadId !== undefined &&
    typeof candidate.parentThreadId !== "string"
  ) {
    return false;
  }

  if (
    "limit" in candidate &&
    candidate.limit !== undefined &&
    typeof candidate.limit !== "number"
  ) {
    return false;
  }

  return true;
}

function isPagedThreadListFilters(
  candidate: unknown,
): candidate is ArchivedThreadsListFilters {
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    return false;
  }

  for (const key of Object.keys(candidate)) {
    if (key !== "projectId" && key !== "kind") {
      return false;
    }
  }

  if ("projectId" in candidate && candidate.projectId !== undefined) {
    if (typeof candidate.projectId !== "string") {
      return false;
    }
  }

  if (
    "kind" in candidate &&
    candidate.kind !== undefined &&
    candidate.kind !== "all" &&
    candidate.kind !== "root" &&
    candidate.kind !== "child"
  ) {
    return false;
  }

  return true;
}

const PAGED_THREAD_LIST_KINDS: ReadonlySet<unknown> = new Set([
  ARCHIVED_THREADS_LIST_KIND,
  SHELVED_THREADS_LIST_KIND,
]);

function getPagedThreadListFiltersFromQueryKey(
  queryKey: QueryKey,
): ArchivedThreadsListFilters | undefined {
  if (
    queryKey[0] !== THREADS_QUERY_KEY ||
    !PAGED_THREAD_LIST_KINDS.has(queryKey[1])
  ) {
    return undefined;
  }

  const filters = queryKey[2];

  if (!isPagedThreadListFilters(filters)) {
    return undefined;
  }

  return filters;
}

export function isPagedThreadListQueryKey(queryKey: QueryKey): boolean {
  return getPagedThreadListFiltersFromQueryKey(queryKey) !== undefined;
}

export function getCachedThreadListQueryKeys(
  queryClient: QueryClient,
): QueryKey[] {
  const queryKeys: QueryKey[] = [];

  for (const [queryKey] of queryClient.getQueriesData({
    queryKey: threadsQueryKey(),
  })) {
    if (
      getThreadListFiltersFromQueryKey(queryKey) !== undefined ||
      getPagedThreadListFiltersFromQueryKey(queryKey) !== undefined
    ) {
      queryKeys.push(queryKey);
    }
  }

  return queryKeys;
}

function getThreadListProjectIdFromQueryKey(
  queryKey: QueryKey,
): string | undefined {
  const pagedFilters = getPagedThreadListFiltersFromQueryKey(queryKey);

  if (pagedFilters) {
    return pagedFilters.projectId;
  }

  if (queryKey[0] !== THREADS_QUERY_KEY) {
    return undefined;
  }

  return getThreadListFiltersFromQueryKey(queryKey)?.projectId;
}

export function getCachedProjectThreadListInvalidationQueryKeys({
  projectId,
  queryClient,
}: ProjectThreadListInvalidationParams): QueryKey[] {
  const queryKeys: QueryKey[] = [];

  for (const [queryKey] of queryClient.getQueriesData({
    queryKey: threadsQueryKey(),
  })) {
    if (getThreadListProjectIdFromQueryKey(queryKey) === projectId) {
      queryKeys.push(queryKey);
    }
  }

  return queryKeys;
}

export function getCachedGlobalThreadListInvalidationQueryKeys({
  queryClient,
}: CachedGlobalThreadListInvalidationParams): QueryKey[] {
  const queryKeys: QueryKey[] = [];

  for (const [queryKey] of queryClient.getQueriesData({
    queryKey: threadsQueryKey(),
  })) {
    const pagedFilters = getPagedThreadListFiltersFromQueryKey(queryKey);

    if (pagedFilters !== undefined && pagedFilters.projectId === undefined) {
      queryKeys.push(queryKey);
      continue;
    }

    const filters = getThreadListFiltersFromQueryKey(queryKey);

    if (filters !== undefined && filters.projectId === undefined) {
      queryKeys.push(queryKey);
    }
  }

  return queryKeys;
}

function haveSameArrayElements<T>(
  previous: readonly T[],
  next: readonly T[],
): boolean {
  if (previous === next) return true;

  if (previous.length !== next.length) return false;

  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }

  return true;
}

function mapSidebarNavigationProjectThreads(
  project: SidebarNavigationProject,
  mapper: SidebarNavigationThreadMapper,
): SidebarNavigationProject {
  const nextThreads = mapper(project.threads, project.id);

  if (haveSameArrayElements(project.threads, nextThreads)) {
    return project;
  }

  return {
    ...project,
    threads: nextThreads,
  };
}

export function applyToCachedSidebarNavigationThreads({
  mapper,
  queryClient,
}: ApplyToCachedSidebarNavigationThreadsArgs): void {
  const queryKey = sidebarNavigationQueryKey();

  const currentNavigation =
    queryClient.getQueryData<SidebarBootstrapResponse>(queryKey);

  if (!currentNavigation) {
    return;
  }

  let projectsChanged = false;

  const nextProjects = currentNavigation.projects.map((project) => {
    const nextProject = mapSidebarNavigationProjectThreads(project, mapper);

    if (nextProject !== project) {
      projectsChanged = true;
    }

    return nextProject;
  });

  const nextPersonalProject = mapSidebarNavigationProjectThreads(
    currentNavigation.personalProject,
    mapper,
  );

  if (
    !projectsChanged &&
    nextPersonalProject === currentNavigation.personalProject
  ) {
    return;
  }

  patchCachedQueryData<SidebarBootstrapResponse>(queryClient, queryKey, {
    ...currentNavigation,
    projects: projectsChanged ? nextProjects : currentNavigation.projects,
    personalProject: nextPersonalProject,
  });
}

export function applyToCachedThreadListsAndSidebarNavigation(
  queryClient: QueryClient,
  mapper: CachedThreadListsAndSidebarNavigationMapper,
): void {
  applyToCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
    mapper,
  });
  applyToCachedSidebarNavigationThreads({
    queryClient,
    mapper,
  });
}

export function listSidebarNavigationThreads(
  navigation: SidebarBootstrapResponse,
): ThreadListEntry[] {
  return [
    ...navigation.projects.flatMap((project) => project.threads),
    ...navigation.personalProject.threads,
  ];
}

export function getCachedSidebarNavigationThreads(
  queryClient: QueryClient,
): ThreadListEntry[] {
  const navigation = queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );

  if (!navigation) {
    return [];
  }

  return listSidebarNavigationThreads(navigation);
}

export function findSidebarNavigationThreadPlaceholder(
  queryClient: QueryClient,
  threadId: string,
): ThreadListEntry | undefined {
  if (!threadId) {
    return undefined;
  }

  const cached = getCachedSidebarNavigationThreads(queryClient).find(
    (thread) => thread.id === threadId,
  );

  if (cached !== undefined) {
    return cached;
  }

  const persisted = readCachedSidebarBootstrap();

  return persisted === null
    ? undefined
    : listSidebarNavigationThreads(persisted).find(
        (thread) => thread.id === threadId,
      );
}

export function snapshotCachedSidebarNavigation(
  queryClient: QueryClient,
): CachedSidebarNavigationSnapshot {
  return queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );
}

export function restoreCachedSidebarNavigation(
  queryClient: QueryClient,
  snapshot: CachedSidebarNavigationSnapshot,
): void {
  patchCachedQueryData(queryClient, sidebarNavigationQueryKey(), snapshot);
}

export function getEnvironmentRecordInvalidationQueryKeys({
  environmentId,
}: EnvironmentInvalidationParams): QueryKey[] {
  return [environmentQueryKey(environmentId)];
}

export function getEnvironmentWorkspaceStateInvalidationQueryKeys({
  environmentId,
}: EnvironmentInvalidationParams): QueryKey[] {
  return [
    environmentWorkStatusQueryKeyPrefix(environmentId),
    environmentPullRequestQueryKey(environmentId),
    environmentDiffFilesQueryKeyPrefix(environmentId),
    environmentFilePreviewQueryKeyPrefix(environmentId),
  ];
}

export function removeEnvironmentDiffPatchQueries({
  environmentId,
  queryClient,
}: EnvironmentDiffPatchRemovalParams): void {
  bumpDiffPatchEvictionGeneration(environmentId);
  queryClient.removeQueries({
    queryKey: environmentDiffPatchQueryKeyPrefix(environmentId),
  });
}

export function getEnvironmentBranchListInvalidationQueryKeys({
  environmentId,
}: EnvironmentInvalidationParams): QueryKey[] {
  return [environmentMergeBaseBranchesQueryKeyPrefix(environmentId)];
}

function isEnvironmentWorkStatusQueryKeyForEnvironment(
  queryKey: QueryKey,
  environmentId: string,
): queryKey is EnvironmentWorkStatusQueryKey {
  return (
    queryKey[0] === ENVIRONMENT_WORK_STATUS_QUERY_KEY &&
    queryKey[1] === environmentId &&
    (typeof queryKey[2] === "string" || queryKey[2] === null)
  );
}

function isMergeBaseEnvironmentWorkStatusQueryKey(
  queryKey: QueryKey,
  environmentId: string,
): queryKey is EnvironmentWorkStatusQueryKey {
  return (
    isEnvironmentWorkStatusQueryKeyForEnvironment(queryKey, environmentId) &&
    typeof queryKey[2] === "string"
  );
}

export function getCachedEnvironmentRefWorkspaceStateInvalidationQueryKeys(
  queryClient: QueryClient,
  { environmentId }: EnvironmentInvalidationParams,
): QueryKey[] {
  const queryKeys: QueryKey[] = [];

  for (const [queryKey] of queryClient.getQueriesData({
    queryKey: environmentWorkStatusQueryKeyPrefix(environmentId),
  })) {
    if (isMergeBaseEnvironmentWorkStatusQueryKey(queryKey, environmentId)) {
      queryKeys.push(environmentWorkStatusQueryKey(environmentId, queryKey[2]));
    }
  }

  queryKeys.push(environmentDiffFilesQueryKeyPrefix(environmentId));

  return queryKeys;
}

export function getEnvironmentActionInvalidationQueryKeys({
  environmentId,
}: EnvironmentInvalidationParams): QueryKey[] {
  return [
    ...getEnvironmentWorkspaceStateInvalidationQueryKeys({ environmentId }),
    ...getEnvironmentBranchListInvalidationQueryKeys({ environmentId }),
    threadsQueryKey(),
  ];
}

export function getCachedThreadListPlaceholder(
  queryClient: QueryClient,
  threadId: string,
): ThreadListEntry | undefined {
  if (!threadId) {
    return undefined;
  }

  for (const { data } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    for (const thread of iterateThreadListCacheEntries(data)) {
      if (thread.id === threadId) {
        return thread;
      }
    }
  }

  return undefined;
}

export function updateCachedThread(
  queryClient: QueryClient,
  threadId: string,
  updater: (thread: ThreadResponse) => ThreadResponse,
): void {
  queryClient.setQueryData<ThreadResponse>(
    threadQueryKey(threadId),
    (thread) => {
      if (!thread) {
        return thread;
      }

      return updater(thread);
    },
  );
}

function threadMatchesListFilters(
  thread: Thread,
  filters: ThreadListQueryFilters | undefined,
): boolean {
  if (!filters) {
    return false;
  }

  if (filters.archived && thread.archivedAt == null) {
    return false;
  }

  if (!filters.archived && thread.archivedAt != null) {
    return false;
  }

  if (filters?.projectId && thread.projectId !== filters.projectId) {
    return false;
  }

  if (
    filters?.hasParent !== undefined &&
    (thread.parentThreadId !== null) !== filters.hasParent
  ) {
    return false;
  }

  if (
    filters?.parentThreadId !== undefined &&
    thread.parentThreadId !== filters.parentThreadId
  ) {
    return false;
  }

  if (
    filters?.sourceThreadId !== undefined &&
    thread.sourceThreadId !== filters.sourceThreadId
  ) {
    return false;
  }

  if (
    filters?.originKind !== undefined &&
    thread.originKind !== filters.originKind
  ) {
    return false;
  }

  if (thread.visibility === "hidden" || thread.pluginHome) {
    return false;
  }

  return true;
}

export function optimisticallyInsertThread(
  queryClient: QueryClient,
  thread: ThreadResponse,
  environmentHostId: string | null = null,
): void {
  const queuedWork = thread.queuedMessageCount > 0 ? "waiting" : "none";

  const insertedThread: ThreadListEntry = {
    ...thread,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
      activeGoalCount: 0,
      activeSubagentCount: 0,
    },
    environmentBranchName: null,
    environmentHostId,
    environmentName: null,
    environmentPath: null,
    environmentProviderId: null,
    environmentIsWorktree: null,
    environmentWorkspaceDisplayKind: "other",
    runtime: thread.runtime,
    hasPendingInteraction: false,
    pinSortKey: null,
    shelfSortKey: null,
    queuedWork,
  };

  const upsertThread = (threads: ThreadListEntry[]): ThreadListEntry[] => {
    const existingIndex = threads.findIndex(
      (candidate) => candidate.id === thread.id,
    );

    if (existingIndex === -1) {
      return [insertedThread, ...threads];
    }

    return threads.map((candidate, index) =>
      index === existingIndex
        ? {
            ...candidate,
            queuedWork:
              candidate.queuedWork === "none"
                ? queuedWork
                : candidate.queuedWork,
          }
        : candidate,
    );
  };

  for (const { queryKey, data } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    if (!Array.isArray(data)) {
      continue;
    }

    const filters = getThreadListFiltersFromQueryKey(queryKey);

    if (!threadMatchesListFilters(thread, filters)) {
      continue;
    }

    patchCachedQueryData<ThreadListEntry[]>(
      queryClient,
      queryKey,
      upsertThread(data),
    );
  }

  if (
    thread.visibility === "hidden" ||
    thread.pluginHome ||
    thread.archivedAt !== null
  ) {
    return;
  }

  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      const updateProject = (
        project: SidebarNavigationProject,
      ): SidebarNavigationProject =>
        project.id === thread.projectId
          ? mapSidebarNavigationProjectThreads(project, upsertThread)
          : project;

      return {
        ...navigation,
        projects: navigation.projects.map(updateProject),
        personalProject: updateProject(navigation.personalProject),
      };
    },
  );
}

export function updateCachedThreadListPendingInteractionState(
  queryClient: QueryClient,
  threadId: string,
  hasPendingInteraction: boolean,
): void {
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) => {
    if (!list.some((thread) => thread.id === threadId)) {
      return list;
    }

    return list.map((thread) =>
      thread.id === threadId
        ? {
            ...thread,
            hasPendingInteraction,
            work:
              thread.hasPendingInteraction === hasPendingInteraction
                ? thread.work
                : null,
          }
        : thread,
    );
  });
}

const THREAD_LIST_PLACEMENT_FIELDS = [
  "projectId",
  "parentThreadId",
  "sourceThreadId",
  "originKind",
  "visibility",
  "archivedAt",
  "shelvedAt",
  "shelfSortKey",
  "sectionId",
  "pinnedAt",
  "pinSortKey",
  "environmentHostId",
] as const satisfies readonly (keyof ThreadListEntry)[];

function findCachedThreadListEntry(
  queryClient: QueryClient,
  threadId: string,
): ThreadListEntry | undefined {
  const sidebarEntry = getCachedSidebarNavigationThreads(queryClient).find(
    (thread) => thread.id === threadId,
  );

  if (sidebarEntry) {
    return sidebarEntry;
  }

  for (const { data } of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    for (const thread of iterateThreadListCacheEntries(data)) {
      if (thread.id === threadId) {
        return thread;
      }
    }
  }

  return undefined;
}

export function isCachedThreadListPlacementCurrent(
  queryClient: QueryClient,
  entry: ThreadListEntry,
): boolean {
  const cached = findCachedThreadListEntry(queryClient, entry.id);

  return (
    cached !== undefined &&
    THREAD_LIST_PLACEMENT_FIELDS.every(
      (field) => cached[field] === entry[field],
    )
  );
}

export function patchThreadDetailFromListEntry(
  queryClient: QueryClient,
  entry: ThreadListEntry,
): void {
  updateCachedThread(queryClient, entry.id, (thread) => {
    if (entry.updatedAt < thread.updatedAt) return thread;

    if (entry.environmentId === thread.environmentId)
      return { ...thread, work: entry.work };

    return {
      ...thread,
      environmentId: entry.environmentId,
      updatedAt: entry.updatedAt,
      work: entry.work,
    };
  });
}

export function replaceCachedThreadListEntry(
  queryClient: QueryClient,
  entry: ThreadListEntry,
): void {
  patchThreadDetailFromListEntry(queryClient, entry);

  const placementCurrent = isCachedThreadListPlacementCurrent(
    queryClient,
    entry,
  );

  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    list.some((thread) => thread.id === entry.id)
      ? list.map((thread) =>
          thread.id !== entry.id
            ? thread
            : applyOptimisticReadFloor(
                queryClient,
                placementCurrent
                  ? reconcileComposerThreadState(
                      queryClient,
                      entry.id,
                      thread,
                      entry,
                    )
                  : entry.updatedAt < thread.updatedAt
                    ? thread
                    : reconcileComposerThreadState(
                        queryClient,
                        entry.id,
                        thread,
                        {
                          ...thread,
                          work: entry.work,
                        },
                      ),
              ),
        )
      : list,
  );
}

export function updateCachedThreadListStatusState(
  queryClient: QueryClient,
  threadId: string,
  statusChange: ThreadStatusChangeMetadata,
): void {
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) => {
    if (!list.some((thread) => thread.id === threadId)) {
      return list;
    }

    return list.map((thread) =>
      thread.id === threadId
        ? reconcileComposerThreadState(queryClient, threadId, thread, {
            ...thread,
            ...statusChange,
            work: null,
          })
        : thread,
    );
  });
}

export function updateCachedThreadStatusState(
  queryClient: QueryClient,
  threadId: string,
  statusChange: ThreadStatusChangeMetadata,
): void {
  updateCachedThread(queryClient, threadId, (thread) =>
    reconcileComposerThreadState(queryClient, threadId, thread, {
      ...thread,
      ...statusChange,
      work: null,
    }),
  );
}

function indexThreadsById(threads: readonly ThreadListEntry[]) {
  const byId = new Map<string, ThreadListEntry>();

  for (const thread of threads) byId.set(thread.id, thread);

  return byId;
}

function captureThreadListRead(
  queryClient: QueryClient,
  previous: readonly ThreadListEntry[],
) {
  const baseline = indexThreadsById(previous);
  const generation = getComposerStateGeneration(queryClient);

  return (
    incoming: ThreadListEntry[],
    byId: ReadonlyMap<string, ThreadListEntry>,
  ): ThreadListEntry[] => {
    return incoming.map((thread) => {
      const cached = byId.get(thread.id);
      const before = baseline.get(thread.id);

      const stale =
        cached !== before ||
        getComposerThreadStateGeneration(queryClient, thread.id) > generation ||
        hasPendingComposerThreadState(queryClient, thread.id);

      if (stale && cached !== undefined) {
        return applyOptimisticReadFloor(queryClient, cached);
      }

      return applyOptimisticReadFloor(
        queryClient,
        reconcileComposerThreadState(
          queryClient,
          thread.id,
          cached,
          thread,
          stale ? "stale-read" : "fresh-read",
        ),
      );
    });
  };
}

export async function readSidebarNavigation(
  queryClient: QueryClient,
  load: () => Promise<SidebarBootstrapResponse>,
): Promise<SidebarBootstrapResponse> {
  const reconcile = captureThreadListRead(
    queryClient,
    getCachedSidebarNavigationThreads(queryClient),
  );

  const response = await load();

  const currentById = indexThreadsById(
    getCachedSidebarNavigationThreads(queryClient),
  );

  const project = (
    entry: SidebarNavigationProject,
  ): SidebarNavigationProject => ({
    ...entry,
    threads: reconcile(entry.threads, currentById),
  });

  return {
    ...response,
    projects: response.projects.map(project),
    personalProject: project(response.personalProject),
  };
}

export async function readThreadList(
  queryClient: QueryClient,
  key: QueryKey,
  load: () => Promise<ThreadListEntry[]>,
): Promise<ThreadListEntry[]> {
  const previous = queryClient.getQueryData<ThreadListEntry[]>(key) ?? [];
  const reconcile = captureThreadListRead(queryClient, previous);
  const response = await load();

  const current = queryClient.getQueryData<ThreadListEntry[]>(key) ?? [];

  return reconcile(response, indexThreadsById(current));
}

export async function readThreadState<
  T extends ThreadResponse | ThreadWithIncludesResponse,
>(
  queryClient: QueryClient,
  threadId: string,
  load: () => Promise<T>,
): Promise<T> {
  const key = threadQueryKey(threadId);
  const previous = queryClient.getQueryData<ThreadResponse>(key);
  const generation = getComposerThreadStateGeneration(queryClient, threadId);
  const response = await load();
  const current = queryClient.getQueryData<ThreadResponse>(key);

  const stale =
    current !== previous ||
    generation !== getComposerThreadStateGeneration(queryClient, threadId) ||
    hasPendingComposerThreadState(queryClient, threadId);

  if (stale && current !== undefined) {
    const merged = { ...response, ...current };

    if (
      response.environmentId !== current.environmentId &&
      response.updatedAt > current.updatedAt
    ) {
      merged.environmentId = response.environmentId;
      merged.updatedAt = response.updatedAt;
    }

    return applyOptimisticReadFloor(queryClient, merged);
  }

  return applyOptimisticReadFloor(
    queryClient,
    reconcileComposerThreadState(
      queryClient,
      threadId,
      current ? { ...response, ...current } : undefined,
      response,
      stale ? "stale-read" : "fresh-read",
    ),
  );
}

export function getFetchingThreadListQueryKeys(
  queryClient: QueryClient,
): QueryKey[] {
  return queryClient
    .getQueryCache()
    .findAll({ fetchStatus: "fetching" })
    .map((query) => query.queryKey)
    .filter(
      (queryKey) =>
        queryKey[0] === SIDEBAR_NAVIGATION_QUERY_KEY ||
        getThreadListFiltersFromQueryKey(queryKey) !== undefined ||
        getPagedThreadListFiltersFromQueryKey(queryKey) !== undefined,
    );
}
