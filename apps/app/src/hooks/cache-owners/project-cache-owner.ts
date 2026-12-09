import type { QueryClient } from "@tanstack/react-query";
import type {
  LocalPathProjectSource,
  ProjectSource,
  ThreadListEntry,
} from "@omnyo/domain";
import type {
  CreateProjectRequest,
  ProjectResponse,
  ProjectWithThreadsResponse,
  SidebarBootstrapResponse,
  UpdateProjectRequest,
} from "@omnyo/server-contract";
import {
  projectsQueryKey,
  sidebarNavigationQueryKey,
  threadsQueryKey,
} from "../queries/query-keys";
import { patchCachedQueryData } from "./cache-effect-utils";
import { createRandomUuid } from "@/lib/random-uuid";
import {
  invalidateProjectDeleteQueries,
  invalidateProjectListQueries,
  invalidateProjectSourceQueries,
  invalidateProjectUpdateQueries,
} from "./mutation-cache-effects";
import {
  applyToCachedThreadListsAndSidebarNavigation,
  snapshotCachedSidebarNavigation,
  type CachedSidebarNavigationSnapshot,
} from "./query-cache";
import {
  getCachedThreadLists,
  iterateThreadListCacheEntries,
  restoreCachedThreadLists,
  type CachedThreadListSnapshot,
} from "./thread-list-cache-data";

export const OPTIMISTIC_PROJECT_ID_PREFIX = "optimistic-project-";

const OPTIMISTIC_SOURCE_ID_PREFIX = "optimistic-source-";

const pendingProjectIdPromises = new Map<string, Promise<string>>();

const resolvedProjectIds = new Map<string, string>();

const pendingSourceIdPromises = new Map<string, Promise<string>>();

const resolvedSourceIds = new Map<string, string>();

interface ApplyProjectCreateResultArgs {
  project: ProjectResponse;
  queryClient: QueryClient;
}

interface ApplyProjectDeleteResultArgs {
  projectId: string;
  queryClient: QueryClient;
}

interface BeginProjectCreateTransactionArgs {
  optimisticId?: string;
  queryClient: QueryClient;
  request: CreateProjectRequest;
}

export interface ProjectCreateTransaction {
  optimisticProject: ProjectResponse;
  optimisticProjectId: string;
  rejectProjectId: (error: unknown) => void;
  resolveProjectId: (projectId: string) => void;
}

interface CompleteProjectCreateTransactionArgs {
  project: ProjectResponse;
  queryClient: QueryClient;
  transaction: ProjectCreateTransaction | undefined;
}

interface RollbackProjectCreateTransactionArgs {
  error: unknown;
  queryClient: QueryClient;
  transaction: ProjectCreateTransaction | undefined;
}

interface BeginProjectUpdateTransactionArgs {
  patch: UpdateProjectRequest;
  projectId: string;
  queryClient: QueryClient;
}

export interface ProjectUpdateTransaction {
  patch: UpdateProjectRequest;
  previousProjects: readonly ProjectResponse[] | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  projectId: string;
}

interface CompleteProjectUpdateTransactionArgs {
  project: ProjectResponse;
  queryClient: QueryClient;
  transaction: ProjectUpdateTransaction | undefined;
}

interface RollbackProjectUpdateTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectUpdateTransaction | undefined;
}

interface BeginProjectDeleteTransactionArgs {
  projectId: string;
  queryClient: QueryClient;
}

export interface ProjectDeleteTransaction {
  affectedThreadIds: Set<string>;
  previousProjects: readonly ProjectResponse[] | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreadLists: CachedThreadListSnapshot;
  projectId: string;
}

interface CompleteProjectDeleteTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectDeleteTransaction | undefined;
}

interface RollbackProjectDeleteTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectDeleteTransaction | undefined;
}

interface BeginProjectReorderTransactionArgs {
  nextProjectId: string | null;
  previousProjectId: string | null;
  projectId: string;
  queryClient: QueryClient;
}

export interface ProjectReorderTransaction {
  expectedOrderedIds: readonly string[] | null;
  previousProjects: readonly ProjectResponse[] | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  projectId: string;
}

interface CompleteProjectReorderTransactionArgs {
  projects: readonly ProjectResponse[];
  queryClient: QueryClient;
  transaction: ProjectReorderTransaction | undefined;
}

interface RollbackProjectReorderTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectReorderTransaction | undefined;
}

interface BeginProjectSourceAddLocalTransactionArgs {
  hostId: string;
  path: string;
  projectId: string;
  queryClient: QueryClient;
}

export interface ProjectSourceAddLocalTransaction {
  optimisticSource: LocalPathProjectSource;
  projectId: string;
  rejectSourceId: (error: unknown) => void;
  resolveSourceId: (sourceId: string) => void;
}

interface CompleteProjectSourceAddLocalTransactionArgs {
  queryClient: QueryClient;
  source: ProjectSource;
  transaction: ProjectSourceAddLocalTransaction | undefined;
}

interface RollbackProjectSourceAddLocalTransactionArgs {
  error: unknown;
  queryClient: QueryClient;
  transaction: ProjectSourceAddLocalTransaction | undefined;
}

interface BeginProjectSourceUpdateTransactionArgs {
  path: string;
  projectId: string;
  queryClient: QueryClient;
  sourceId: string;
}

export interface ProjectSourceUpdateTransaction {
  path: string;
  previousProjects: readonly ProjectResponse[] | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  projectId: string;
  sourceId: string;
}

interface CompleteProjectSourceUpdateTransactionArgs {
  queryClient: QueryClient;
  source: ProjectSource;
  transaction: ProjectSourceUpdateTransaction | undefined;
}

interface RollbackProjectSourceUpdateTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectSourceUpdateTransaction | undefined;
}

interface BeginProjectSourceRemoveTransactionArgs {
  projectId: string;
  queryClient: QueryClient;
  sourceId: string;
}

export interface ProjectSourceRemoveTransaction {
  previousProjects: readonly ProjectResponse[] | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  projectId: string;
  sourceId: string;
}

interface CompleteProjectSourceRemoveTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectSourceRemoveTransaction | undefined;
}

interface RollbackProjectSourceRemoveTransactionArgs {
  queryClient: QueryClient;
  transaction: ProjectSourceRemoveTransaction | undefined;
}

export function createOptimisticProjectId(): string {
  return `${OPTIMISTIC_PROJECT_ID_PREFIX}${createRandomUuid()}`;
}

export function isOptimisticProjectId(projectId: string): boolean {
  return projectId.startsWith(OPTIMISTIC_PROJECT_ID_PREFIX);
}

export async function resolvePendingProjectId(
  projectId: string,
): Promise<string> {
  const resolved = resolvedProjectIds.get(projectId);

  if (resolved !== undefined) {
    return resolved;
  }

  const pending = pendingProjectIdPromises.get(projectId);

  if (pending !== undefined) {
    return pending;
  }

  return projectId;
}

export async function resolvePendingProjectSourceId(
  sourceId: string,
): Promise<string> {
  const resolved = resolvedSourceIds.get(sourceId);

  if (resolved !== undefined) {
    return resolved;
  }

  const pending = pendingSourceIdPromises.get(sourceId);

  if (pending !== undefined) {
    return pending;
  }

  return sourceId;
}

function projectIdCandidates(projectId: string): ReadonlySet<string> {
  const resolved = resolvedProjectIds.get(projectId);

  return resolved === undefined
    ? new Set([projectId])
    : new Set([projectId, resolved]);
}

function sourceIdCandidates(sourceId: string): ReadonlySet<string> {
  const resolved = resolvedSourceIds.get(sourceId);

  return resolved === undefined
    ? new Set([sourceId])
    : new Set([sourceId, resolved]);
}

function matchesProjectId(
  candidateId: string,
  targetIds: ReadonlySet<string>,
): boolean {
  return targetIds.has(candidateId);
}

function getResolvedProjectIdSync(projectId: string): string {
  return resolvedProjectIds.get(projectId) ?? projectId;
}

function removeProjectFromProjectList(
  currentProjects: readonly ProjectResponse[],
  targetIds: ReadonlySet<string>,
): ProjectResponse[] {
  return currentProjects.filter((project) => !targetIds.has(project.id));
}

function removeProjectFromSidebarNavigation(
  currentNavigation: SidebarBootstrapResponse,
  targetIds: ReadonlySet<string>,
): SidebarBootstrapResponse {
  return {
    ...currentNavigation,
    orderedProjectIds: currentNavigation.orderedProjectIds.filter(
      (id) => !targetIds.has(id),
    ),
    projects: currentNavigation.projects.filter(
      (project) => !targetIds.has(project.id),
    ),
  };
}

function projectToSidebarProject(
  project: ProjectResponse,
): ProjectWithThreadsResponse {
  return {
    ...project,
    threads: [],
    defaultExecutionOptions: null,
  };
}

function applyProjectToProjectList(
  currentProjects: readonly ProjectResponse[],
  project: ProjectResponse,
): ProjectResponse[] {
  if (
    !currentProjects.some((currentProject) => currentProject.id === project.id)
  ) {
    return [...currentProjects, project];
  }

  return currentProjects.map((currentProject) =>
    currentProject.id === project.id ? project : currentProject,
  );
}

function applyProjectToSidebarNavigation(
  currentNavigation: SidebarBootstrapResponse,
  project: ProjectResponse,
): SidebarBootstrapResponse {
  if (currentNavigation.personalProject.id === project.id) {
    return {
      ...currentNavigation,
      personalProject: {
        ...currentNavigation.personalProject,
        ...project,
      },
    };
  }

  const existingProject = currentNavigation.projects.find(
    (currentProject) => currentProject.id === project.id,
  );

  if (!existingProject) {
    return {
      ...currentNavigation,
      orderedProjectIds: [...currentNavigation.orderedProjectIds, project.id],
      projects: [
        ...currentNavigation.projects,
        projectToSidebarProject(project),
      ],
    };
  }

  return {
    ...currentNavigation,
    projects: currentNavigation.projects.map((currentProject) =>
      currentProject.id === project.id
        ? {
            ...currentProject,
            ...project,
          }
        : currentProject,
    ),
  };
}

function updateProjectInSidebarNavigation(
  navigation: SidebarBootstrapResponse,
  project: ProjectResponse,
): SidebarBootstrapResponse {
  if (navigation.personalProject.id === project.id) {
    return {
      ...navigation,
      personalProject: {
        ...navigation.personalProject,
        ...project,
      },
    };
  }

  return {
    ...navigation,
    projects: navigation.projects.map((current) =>
      current.id === project.id ? { ...current, ...project } : current,
    ),
  };
}

function mapProjectsInCaches(
  queryClient: QueryClient,
  mapper: <T extends ProjectResponse>(project: T) => T,
): void {
  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (projects) => projects?.map((project) => mapper(project)),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) =>
      navigation
        ? {
            ...navigation,
            personalProject: mapper(navigation.personalProject),
            projects: navigation.projects.map((project) => mapper(project)),
          }
        : navigation,
  );
}

function applyProjectPatch<T extends ProjectResponse>(
  project: T,
  patch: UpdateProjectRequest,
): T {
  return {
    ...project,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.customIcon !== undefined
      ? { customIcon: patch.customIcon, customIconUrl: null }
      : {}),
  };
}

function reorderIdsByNeighbors(
  ids: readonly string[],
  targetIds: ReadonlySet<string>,
  previousTargetIds: ReadonlySet<string> | null,
  nextTargetIds: ReadonlySet<string> | null,
): string[] {
  const movingId = ids.find((id) => targetIds.has(id));

  if (movingId === undefined) {
    return [...ids];
  }

  const remaining = ids.filter((id) => id !== movingId);

  let insertIndex = remaining.length;

  if (previousTargetIds !== null) {
    const previousIndex = remaining.findIndex((id) =>
      previousTargetIds.has(id),
    );

    if (previousIndex !== -1) {
      insertIndex = previousIndex + 1;
    }
  } else if (nextTargetIds !== null) {
    const nextIndex = remaining.findIndex((id) => nextTargetIds.has(id));

    if (nextIndex !== -1) {
      insertIndex = nextIndex;
    }
  }

  if (
    previousTargetIds === null &&
    nextTargetIds !== null &&
    insertIndex === remaining.length
  ) {
    insertIndex = 0;
  }

  if (previousTargetIds === null && nextTargetIds === null) {
    insertIndex = 0;
  }

  const next = [...remaining];
  next.splice(insertIndex, 0, movingId);

  return next;
}

function reorderEntriesByOrderedIds<T extends { id: string }>(
  entries: readonly T[],
  orderedIds: readonly string[],
): T[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const seen = new Set(orderedIds);

  return [
    ...orderedIds.flatMap((id) => {
      const entry = byId.get(id);

      return entry ? [entry] : [];
    }),
    ...entries.filter((entry) => !seen.has(entry.id)),
  ];
}

function restoreProjectInProjectList(
  currentProjects: readonly ProjectResponse[] | undefined,
  previousProjects: readonly ProjectResponse[] | undefined,
  targetIds: ReadonlySet<string>,
): ProjectResponse[] | undefined {
  if (currentProjects === undefined || previousProjects === undefined) {
    return currentProjects === undefined ? undefined : [...currentProjects];
  }

  if (currentProjects.some((project) => targetIds.has(project.id))) {
    return currentProjects as ProjectResponse[];
  }

  const originalIndex = previousProjects.findIndex((project) =>
    targetIds.has(project.id),
  );

  if (originalIndex === -1) {
    return currentProjects as ProjectResponse[];
  }

  const original = previousProjects[originalIndex];

  if (!original) {
    return currentProjects as ProjectResponse[];
  }

  const restored = [...currentProjects];
  restored.splice(Math.min(originalIndex, restored.length), 0, original);

  return restored;
}

function restoreProjectInOrderedIds(
  currentIds: readonly string[],
  previousIds: readonly string[] | undefined,
  targetIds: ReadonlySet<string>,
): string[] {
  if (previousIds === undefined) {
    return [...currentIds];
  }

  if (currentIds.some((id) => targetIds.has(id))) {
    return [...currentIds];
  }

  const originalIndex = previousIds.findIndex((id) => targetIds.has(id));

  if (originalIndex === -1) {
    return [...currentIds];
  }

  const originalId = previousIds[originalIndex];

  if (!originalId) {
    return [...currentIds];
  }

  const restored = [...currentIds];
  restored.splice(Math.min(originalIndex, restored.length), 0, originalId);

  return restored;
}

function restoreProjectInSidebarProjects(
  currentProjects: readonly ProjectWithThreadsResponse[],
  previousProjects: readonly ProjectWithThreadsResponse[] | undefined,
  targetIds: ReadonlySet<string>,
): ProjectWithThreadsResponse[] {
  if (previousProjects === undefined) {
    return [...currentProjects];
  }

  if (currentProjects.some((project) => targetIds.has(project.id))) {
    return [...currentProjects];
  }

  const originalIndex = previousProjects.findIndex((project) =>
    targetIds.has(project.id),
  );

  if (originalIndex === -1) {
    return [...currentProjects];
  }

  const original = previousProjects[originalIndex];

  if (!original) {
    return [...currentProjects];
  }

  const restored = [...currentProjects];
  restored.splice(Math.min(originalIndex, restored.length), 0, original);

  return restored;
}

function replaceProjectIdInThreads(
  threads: readonly ThreadListEntry[],
  fromProjectId: string,
  toProjectId: string,
): ThreadListEntry[] {
  let changed = false;

  const next = threads.map((thread) => {
    if (thread.projectId !== fromProjectId) {
      return thread;
    }

    changed = true;

    return {
      ...thread,
      projectId: toProjectId,
    };
  });

  return changed ? next : [...threads];
}

export function beginProjectCreateTransaction({
  optimisticId,
  queryClient,
  request,
}: BeginProjectCreateTransactionArgs): ProjectCreateTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const optimisticProjectId = optimisticId ?? createOptimisticProjectId();
  const now = Date.now();

  const optimisticSource: LocalPathProjectSource = {
    id: `${OPTIMISTIC_SOURCE_ID_PREFIX}${createRandomUuid()}`,
    projectId: optimisticProjectId,
    type: "local_path",
    hostId: request.source.hostId,
    path: request.source.path,
    isDefault: true,
    createdAt: now,
    updatedAt: now,
  };

  const optimisticProject: ProjectResponse = {
    id: optimisticProjectId,
    kind: "standard",
    name: request.name,
    gitRemoteUrl: null,
    customIcon: null,
    createdAt: now,
    updatedAt: now,
    sources: [optimisticSource],
  };

  let resolveProjectId: (projectId: string) => void = () => {};

  let rejectProjectId: (error: unknown) => void = () => {};

  const idPromise = new Promise<string>((resolve, reject) => {
    resolveProjectId = resolve;
    rejectProjectId = reject;
  });

  void idPromise.catch(() => {});
  pendingProjectIdPromises.set(optimisticProjectId, idPromise);

  applyProjectCreateResult({ project: optimisticProject, queryClient });

  return {
    optimisticProject,
    optimisticProjectId,
    rejectProjectId,
    resolveProjectId,
  };
}

export function completeProjectCreateTransaction({
  project,
  queryClient,
  transaction,
}: CompleteProjectCreateTransactionArgs): void {
  if (transaction === undefined) {
    applyProjectCreateResult({ project, queryClient });
    invalidateProjectListQueries({ queryClient });

    return;
  }

  const { optimisticProjectId } = transaction;
  resolvedProjectIds.set(optimisticProjectId, project.id);
  pendingProjectIdPromises.delete(optimisticProjectId);
  transaction.resolveProjectId(project.id);

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (currentProjects) => {
      if (!currentProjects) {
        return [project];
      }

      const withoutDuplicate = currentProjects.filter(
        (entry) => entry.id !== project.id,
      );

      if (withoutDuplicate.some((entry) => entry.id === optimisticProjectId)) {
        return withoutDuplicate.map((entry) =>
          entry.id === optimisticProjectId ? project : entry,
        );
      }

      return [...withoutDuplicate, project];
    },
  );

  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) => {
      if (!currentNavigation) {
        return currentNavigation;
      }

      const existingOptimistic = currentNavigation.projects.find(
        (entry) => entry.id === optimisticProjectId,
      );

      const mergedProject: ProjectWithThreadsResponse = existingOptimistic
        ? {
            ...existingOptimistic,
            ...project,
            threads: replaceProjectIdInThreads(
              existingOptimistic.threads,
              optimisticProjectId,
              project.id,
            ),
          }
        : projectToSidebarProject(project);

      const seenIds = new Set<string>();
      const nextOrderedIds: string[] = [];

      for (const id of currentNavigation.orderedProjectIds) {
        const mappedId = id === optimisticProjectId ? project.id : id;

        if (!seenIds.has(mappedId)) {
          seenIds.add(mappedId);
          nextOrderedIds.push(mappedId);
        }
      }

      if (!seenIds.has(project.id)) {
        nextOrderedIds.push(project.id);
      }

      const projectsWithoutRealDuplicate = currentNavigation.projects.filter(
        (entry) => entry.id !== project.id,
      );

      const nextProjects = existingOptimistic
        ? projectsWithoutRealDuplicate.map((entry) =>
            entry.id === optimisticProjectId ? mergedProject : entry,
          )
        : [...projectsWithoutRealDuplicate, mergedProject];

      return {
        ...currentNavigation,
        orderedProjectIds: nextOrderedIds,
        projects: nextProjects,
      };
    },
  );

  applyToCachedThreadListsAndSidebarNavigation(queryClient, (list) =>
    replaceProjectIdInThreads(list, optimisticProjectId, project.id),
  );

  invalidateProjectListQueries({ queryClient });
}

export function rollbackProjectCreateTransaction({
  error,
  queryClient,
  transaction,
}: RollbackProjectCreateTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const { optimisticProjectId } = transaction;
  pendingProjectIdPromises.delete(optimisticProjectId);
  transaction.rejectProjectId(error);

  const targetIds = new Set([optimisticProjectId]);

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (currentProjects) =>
      currentProjects
        ? removeProjectFromProjectList(currentProjects, targetIds)
        : currentProjects,
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) =>
      currentNavigation
        ? removeProjectFromSidebarNavigation(currentNavigation, targetIds)
        : currentNavigation,
  );
}

export function beginProjectUpdateTransaction({
  patch,
  projectId,
  queryClient,
}: BeginProjectUpdateTransactionArgs): ProjectUpdateTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousProjects =
    queryClient.getQueryData<ProjectResponse[]>(projectsQueryKey());

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const targetIds = projectIdCandidates(projectId);

  mapProjectsInCaches(queryClient, (project) =>
    matchesProjectId(project.id, targetIds)
      ? applyProjectPatch(project, patch)
      : project,
  );

  return {
    patch,
    previousProjects,
    previousSidebarNavigation,
    projectId,
  };
}

export function completeProjectUpdateTransaction({
  project,
  queryClient,
}: CompleteProjectUpdateTransactionArgs): void {
  applyProjectUpdateResult({ project, queryClient });
  invalidateProjectUpdateQueries({
    projectId: project.id,
    queryClient,
  });
}

export function rollbackProjectUpdateTransaction({
  queryClient,
  transaction,
}: RollbackProjectUpdateTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const targetIds = projectIdCandidates(transaction.projectId);

  const previousProjectByList = transaction.previousProjects?.find((entry) =>
    targetIds.has(entry.id),
  );

  const previousSidebarProject =
    transaction.previousSidebarNavigation &&
    targetIds.has(transaction.previousSidebarNavigation.personalProject.id)
      ? transaction.previousSidebarNavigation.personalProject
      : transaction.previousSidebarNavigation?.projects.find((entry) =>
          targetIds.has(entry.id),
        );

  const restoreFields = <T extends ProjectResponse>(
    current: T,
    previous: ProjectResponse | undefined,
  ): T => {
    if (!previous) {
      return current;
    }

    return {
      ...current,
      ...(transaction.patch.name !== undefined &&
      current.name === transaction.patch.name
        ? { name: previous.name }
        : {}),
      ...(transaction.patch.customIcon !== undefined &&
      current.customIcon === transaction.patch.customIcon
        ? {
            customIcon: previous.customIcon,
            customIconUrl: previous.customIconUrl ?? null,
          }
        : {}),
    };
  };

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (projects) =>
      projects?.map((current) =>
        targetIds.has(current.id)
          ? restoreFields(current, previousProjectByList)
          : current,
      ),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      if (targetIds.has(navigation.personalProject.id)) {
        return {
          ...navigation,
          personalProject: restoreFields(
            navigation.personalProject,
            previousSidebarProject,
          ),
        };
      }

      return {
        ...navigation,
        projects: navigation.projects.map((current) =>
          targetIds.has(current.id)
            ? restoreFields(current, previousSidebarProject)
            : current,
        ),
      };
    },
  );
}

export function beginProjectDeleteTransaction({
  projectId,
  queryClient,
}: BeginProjectDeleteTransactionArgs): ProjectDeleteTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });

  const previousProjects =
    queryClient.getQueryData<ProjectResponse[]>(projectsQueryKey());

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const targetIds = projectIdCandidates(projectId);
  const affectedThreadIds = new Set<string>();

  for (const snapshot of previousThreadLists) {
    for (const thread of iterateThreadListCacheEntries(snapshot.data)) {
      if (targetIds.has(thread.projectId)) {
        affectedThreadIds.add(thread.id);
      }
    }
  }

  if (previousSidebarNavigation) {
    for (const project of previousSidebarNavigation.projects) {
      for (const thread of project.threads) {
        if (targetIds.has(thread.projectId)) {
          affectedThreadIds.add(thread.id);
        }
      }
    }

    for (const thread of previousSidebarNavigation.personalProject.threads) {
      if (targetIds.has(thread.projectId)) {
        affectedThreadIds.add(thread.id);
      }
    }
  }

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (currentProjects) =>
      currentProjects
        ? removeProjectFromProjectList(currentProjects, targetIds)
        : currentProjects,
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) =>
      currentNavigation
        ? removeProjectFromSidebarNavigation(currentNavigation, targetIds)
        : currentNavigation,
  );
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
    threads.filter((thread) => !targetIds.has(thread.projectId)),
  );

  return {
    affectedThreadIds,
    previousProjects,
    previousSidebarNavigation,
    previousThreadLists,
    projectId,
  };
}

export function completeProjectDeleteTransaction({
  queryClient,
  transaction,
}: CompleteProjectDeleteTransactionArgs): void {
  if (transaction === undefined) {
    invalidateProjectDeleteQueries({ queryClient });

    return;
  }

  applyProjectDeleteResult({
    projectId: getResolvedProjectIdSync(transaction.projectId),
    queryClient,
  });
}

export function rollbackProjectDeleteTransaction({
  queryClient,
  transaction,
}: RollbackProjectDeleteTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const targetIds = projectIdCandidates(transaction.projectId);

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (currentProjects) =>
      restoreProjectInProjectList(
        currentProjects,
        transaction.previousProjects,
        targetIds,
      ),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) =>
      currentNavigation
        ? {
            ...currentNavigation,
            orderedProjectIds: restoreProjectInOrderedIds(
              currentNavigation.orderedProjectIds,
              transaction.previousSidebarNavigation?.orderedProjectIds,
              targetIds,
            ),
            projects: restoreProjectInSidebarProjects(
              currentNavigation.projects,
              transaction.previousSidebarNavigation?.projects,
              targetIds,
            ),
          }
        : currentNavigation,
  );
  restoreCachedThreadLists(
    queryClient,
    transaction.previousThreadLists,
    transaction.affectedThreadIds,
  );
}

export function beginProjectReorderTransaction({
  nextProjectId,
  previousProjectId,
  projectId,
  queryClient,
}: BeginProjectReorderTransactionArgs): ProjectReorderTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousProjects =
    queryClient.getQueryData<ProjectResponse[]>(projectsQueryKey());

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const targetIds = projectIdCandidates(projectId);

  const previousTargetIds =
    previousProjectId === null ? null : projectIdCandidates(previousProjectId);

  const nextTargetIds =
    nextProjectId === null ? null : projectIdCandidates(nextProjectId);

  let expectedOrderedIds: readonly string[] | null = null;

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (projects) => {
      if (!projects) {
        return projects;
      }

      const nextIds = reorderIdsByNeighbors(
        projects.map((entry) => entry.id),
        targetIds,
        previousTargetIds,
        nextTargetIds,
      );

      return reorderEntriesByOrderedIds(projects, nextIds);
    },
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      const nextOrderedIds = reorderIdsByNeighbors(
        navigation.orderedProjectIds,
        targetIds,
        previousTargetIds,
        nextTargetIds,
      );

      expectedOrderedIds = nextOrderedIds;

      const nextSidebarProjectIds = reorderIdsByNeighbors(
        navigation.projects.map((entry) => entry.id),
        targetIds,
        previousTargetIds,
        nextTargetIds,
      );

      return {
        ...navigation,
        orderedProjectIds: nextOrderedIds,
        projects: reorderEntriesByOrderedIds(
          navigation.projects,
          nextSidebarProjectIds,
        ),
      };
    },
  );

  return {
    expectedOrderedIds,
    previousProjects,
    previousSidebarNavigation,
    projectId,
  };
}

export function completeProjectReorderTransaction({
  projects,
  queryClient,
  transaction,
}: CompleteProjectReorderTransactionArgs): void {
  if (!Array.isArray(projects)) {
    invalidateProjectListQueries({ queryClient });

    return;
  }

  const currentNavigation = queryClient.getQueryData<SidebarBootstrapResponse>(
    sidebarNavigationQueryKey(),
  );

  const isLatestOrder =
    transaction?.expectedOrderedIds == null ||
    currentNavigation === undefined ||
    (currentNavigation.orderedProjectIds.length ===
      transaction.expectedOrderedIds.length &&
      currentNavigation.orderedProjectIds.every(
        (id, index) => id === transaction.expectedOrderedIds?.[index],
      ));

  if (!isLatestOrder) {
    return;
  }

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    () => [...projects],
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      const orderedServerIds = projects.map((entry) => entry.id);

      const personalIndex = navigation.orderedProjectIds.indexOf(
        navigation.personalProject.id,
      );

      const nextOrderedIds = [...orderedServerIds];

      if (personalIndex !== -1) {
        nextOrderedIds.splice(
          Math.min(personalIndex, nextOrderedIds.length),
          0,
          navigation.personalProject.id,
        );
      } else {
        nextOrderedIds.push(navigation.personalProject.id);
      }

      return {
        ...navigation,
        orderedProjectIds: nextOrderedIds,
        projects: reorderEntriesByOrderedIds(
          navigation.projects,
          orderedServerIds,
        ),
      };
    },
  );
  invalidateProjectListQueries({ queryClient });
}

export function rollbackProjectReorderTransaction({
  queryClient,
  transaction,
}: RollbackProjectReorderTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  if (transaction.previousProjects !== undefined) {
    const previousOrder = transaction.previousProjects.map((entry) => entry.id);

    patchCachedQueryData<ProjectResponse[]>(
      queryClient,
      projectsQueryKey(),
      (current) =>
        current ? reorderEntriesByOrderedIds(current, previousOrder) : current,
    );
  }

  if (transaction.previousSidebarNavigation !== undefined) {
    const previousOrderedIds =
      transaction.previousSidebarNavigation.orderedProjectIds;

    const previousSidebarIds =
      transaction.previousSidebarNavigation.projects.map((entry) => entry.id);

    patchCachedQueryData<SidebarBootstrapResponse>(
      queryClient,
      sidebarNavigationQueryKey(),
      (current) =>
        current
          ? {
              ...current,
              orderedProjectIds: [...previousOrderedIds],
              projects: reorderEntriesByOrderedIds(
                current.projects,
                previousSidebarIds,
              ),
            }
          : current,
    );
  }
}

export function beginProjectSourceAddLocalTransaction({
  hostId,
  path,
  projectId,
  queryClient,
}: BeginProjectSourceAddLocalTransactionArgs): ProjectSourceAddLocalTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const now = Date.now();
  const optimisticSourceId = `${OPTIMISTIC_SOURCE_ID_PREFIX}${createRandomUuid()}`;

  const optimisticSource: LocalPathProjectSource = {
    id: optimisticSourceId,
    projectId,
    type: "local_path",
    hostId,
    path,
    isDefault: false,
    createdAt: now,
    updatedAt: now,
  };

  let resolveSourceId: (sourceId: string) => void = () => {};

  let rejectSourceId: (error: unknown) => void = () => {};

  const sourceIdPromise = new Promise<string>((resolve, reject) => {
    resolveSourceId = resolve;
    rejectSourceId = reject;
  });

  void sourceIdPromise.catch(() => {});
  pendingSourceIdPromises.set(optimisticSourceId, sourceIdPromise);

  const targetIds = projectIdCandidates(projectId);

  mapProjectsInCaches(queryClient, (project) => {
    if (!matchesProjectId(project.id, targetIds)) {
      return project;
    }

    const nextSource: LocalPathProjectSource = {
      ...optimisticSource,
      projectId: project.id,
      isDefault: project.sources.length === 0,
    };

    return {
      ...project,
      sources: [...project.sources, nextSource],
    };
  });

  return {
    optimisticSource,
    projectId,
    rejectSourceId,
    resolveSourceId,
  };
}

export function completeProjectSourceAddLocalTransaction({
  queryClient,
  source,
  transaction,
}: CompleteProjectSourceAddLocalTransactionArgs): void {
  if (transaction === undefined) {
    invalidateProjectSourceQueries({
      projectId: source.projectId,
      queryClient,
    });

    return;
  }

  const optimisticSourceId = transaction.optimisticSource.id;
  resolvedSourceIds.set(optimisticSourceId, source.id);
  pendingSourceIdPromises.delete(optimisticSourceId);
  transaction.resolveSourceId(source.id);

  const targetIds = new Set([
    ...projectIdCandidates(transaction.projectId),
    source.projectId,
  ]);

  mapProjectsInCaches(queryClient, (project) => {
    if (!matchesProjectId(project.id, targetIds)) {
      return project;
    }

    const withoutDuplicate = project.sources.filter(
      (entry) => entry.id !== source.id,
    );

    const hasOptimistic = withoutDuplicate.some(
      (entry) => entry.id === optimisticSourceId,
    );

    return {
      ...project,
      sources: hasOptimistic
        ? withoutDuplicate.map((entry) =>
            entry.id === optimisticSourceId ? source : entry,
          )
        : [...withoutDuplicate, source],
    };
  });

  invalidateProjectSourceQueries({
    projectId: source.projectId,
    queryClient,
  });
}

export function rollbackProjectSourceAddLocalTransaction({
  error,
  queryClient,
  transaction,
}: RollbackProjectSourceAddLocalTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const optimisticSourceId = transaction.optimisticSource.id;
  pendingSourceIdPromises.delete(optimisticSourceId);
  transaction.rejectSourceId(error);

  const targetIds = projectIdCandidates(transaction.projectId);

  mapProjectsInCaches(queryClient, (project) =>
    matchesProjectId(project.id, targetIds)
      ? {
          ...project,
          sources: project.sources.filter(
            (source) => source.id !== optimisticSourceId,
          ),
        }
      : project,
  );
}

export function beginProjectSourceUpdateTransaction({
  path,
  projectId,
  queryClient,
  sourceId,
}: BeginProjectSourceUpdateTransactionArgs): ProjectSourceUpdateTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousProjects =
    queryClient.getQueryData<ProjectResponse[]>(projectsQueryKey());

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const targetProjectIds = projectIdCandidates(projectId);
  const targetSourceIds = sourceIdCandidates(sourceId);

  mapProjectsInCaches(queryClient, (project) =>
    matchesProjectId(project.id, targetProjectIds)
      ? {
          ...project,
          sources: project.sources.map((source) =>
            targetSourceIds.has(source.id) ? { ...source, path } : source,
          ),
        }
      : project,
  );

  return {
    path,
    previousProjects,
    previousSidebarNavigation,
    projectId,
    sourceId,
  };
}

export function completeProjectSourceUpdateTransaction({
  queryClient,
  source,
  transaction,
}: CompleteProjectSourceUpdateTransactionArgs): void {
  const targetProjectIds = new Set([
    ...(transaction ? projectIdCandidates(transaction.projectId) : []),
    source.projectId,
  ]);

  const targetSourceIds = new Set([
    ...(transaction ? sourceIdCandidates(transaction.sourceId) : []),
    source.id,
  ]);

  mapProjectsInCaches(queryClient, (project) =>
    matchesProjectId(project.id, targetProjectIds)
      ? {
          ...project,
          sources: project.sources.map((entry) =>
            targetSourceIds.has(entry.id) ? source : entry,
          ),
        }
      : project,
  );

  invalidateProjectSourceQueries({
    projectId: source.projectId,
    queryClient,
  });
}

export function rollbackProjectSourceUpdateTransaction({
  queryClient,
  transaction,
}: RollbackProjectSourceUpdateTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const targetProjectIds = projectIdCandidates(transaction.projectId);
  const targetSourceIds = sourceIdCandidates(transaction.sourceId);

  const restoreSourceInProject = <T extends ProjectResponse>(
    current: T,
    previous: ProjectResponse | undefined,
  ): T => {
    if (!previous) {
      return current;
    }

    return {
      ...current,
      sources: current.sources.map((source) => {
        if (
          !targetSourceIds.has(source.id) ||
          source.path !== transaction.path
        ) {
          return source;
        }

        const previousSource = previous.sources.find((entry) =>
          targetSourceIds.has(entry.id),
        );

        return previousSource
          ? { ...source, path: previousSource.path }
          : source;
      }),
    };
  };

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (projects) =>
      projects?.map((project) =>
        targetProjectIds.has(project.id)
          ? restoreSourceInProject(
              project,
              transaction.previousProjects?.find((entry) =>
                targetProjectIds.has(entry.id),
              ),
            )
          : project,
      ),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      if (targetProjectIds.has(navigation.personalProject.id)) {
        return {
          ...navigation,
          personalProject: restoreSourceInProject(
            navigation.personalProject,
            transaction.previousSidebarNavigation?.personalProject,
          ),
        };
      }

      return {
        ...navigation,
        projects: navigation.projects.map((project) =>
          targetProjectIds.has(project.id)
            ? restoreSourceInProject(
                project,
                transaction.previousSidebarNavigation?.projects.find((entry) =>
                  targetProjectIds.has(entry.id),
                ),
              )
            : project,
        ),
      };
    },
  );
}

export function beginProjectSourceRemoveTransaction({
  projectId,
  queryClient,
  sourceId,
}: BeginProjectSourceRemoveTransactionArgs): ProjectSourceRemoveTransaction {
  void queryClient.cancelQueries({ queryKey: projectsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousProjects =
    queryClient.getQueryData<ProjectResponse[]>(projectsQueryKey());

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  const targetProjectIds = projectIdCandidates(projectId);
  const targetSourceIds = sourceIdCandidates(sourceId);

  mapProjectsInCaches(queryClient, (project) =>
    matchesProjectId(project.id, targetProjectIds)
      ? {
          ...project,
          sources: project.sources.filter(
            (source) => !targetSourceIds.has(source.id),
          ),
        }
      : project,
  );

  return {
    previousProjects,
    previousSidebarNavigation,
    projectId,
    sourceId,
  };
}

export function completeProjectSourceRemoveTransaction({
  queryClient,
  transaction,
}: CompleteProjectSourceRemoveTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  invalidateProjectSourceQueries({
    projectId: getResolvedProjectIdSync(transaction.projectId),
    queryClient,
  });
}

export function rollbackProjectSourceRemoveTransaction({
  queryClient,
  transaction,
}: RollbackProjectSourceRemoveTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const targetProjectIds = projectIdCandidates(transaction.projectId);
  const targetSourceIds = sourceIdCandidates(transaction.sourceId);

  const restoreRemovedSource = <T extends ProjectResponse>(
    current: T,
    previous: ProjectResponse | undefined,
  ): T => {
    if (!previous) {
      return current;
    }

    if (current.sources.some((source) => targetSourceIds.has(source.id))) {
      return current;
    }

    const originalIndex = previous.sources.findIndex((source) =>
      targetSourceIds.has(source.id),
    );

    if (originalIndex === -1) {
      return current;
    }

    const originalSource = previous.sources[originalIndex];

    if (!originalSource) {
      return current;
    }

    const restoredSources = [...current.sources];
    restoredSources.splice(
      Math.min(originalIndex, restoredSources.length),
      0,
      originalSource,
    );

    return {
      ...current,
      sources: restoredSources,
    };
  };

  patchCachedQueryData<ProjectResponse[]>(
    queryClient,
    projectsQueryKey(),
    (projects) =>
      projects?.map((project) =>
        targetProjectIds.has(project.id)
          ? restoreRemovedSource(
              project,
              transaction.previousProjects?.find((entry) =>
                targetProjectIds.has(entry.id),
              ),
            )
          : project,
      ),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) => {
      if (!navigation) {
        return navigation;
      }

      if (targetProjectIds.has(navigation.personalProject.id)) {
        return {
          ...navigation,
          personalProject: restoreRemovedSource(
            navigation.personalProject,
            transaction.previousSidebarNavigation?.personalProject,
          ),
        };
      }

      return {
        ...navigation,
        projects: navigation.projects.map((project) =>
          targetProjectIds.has(project.id)
            ? restoreRemovedSource(
                project,
                transaction.previousSidebarNavigation?.projects.find((entry) =>
                  targetProjectIds.has(entry.id),
                ),
              )
            : project,
        ),
      };
    },
  );
}

export function applyProjectCreateResult({
  project,
  queryClient,
}: ApplyProjectCreateResultArgs): void {
  queryClient.setQueryData<ProjectResponse[]>(
    projectsQueryKey(),
    (currentProjects) =>
      currentProjects
        ? applyProjectToProjectList(currentProjects, project)
        : [project],
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) =>
      currentNavigation
        ? applyProjectToSidebarNavigation(currentNavigation, project)
        : currentNavigation,
  );
}

export function applyProjectUpdateResult({
  project,
  queryClient,
}: ApplyProjectCreateResultArgs): void {
  queryClient.setQueryData<ProjectResponse[]>(projectsQueryKey(), (projects) =>
    projects?.map((current) => (current.id === project.id ? project : current)),
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (navigation) =>
      navigation
        ? updateProjectInSidebarNavigation(navigation, project)
        : navigation,
  );
}

export function applyProjectDeleteResult({
  projectId,
  queryClient,
}: ApplyProjectDeleteResultArgs): void {
  const targetIds = new Set([projectId]);

  queryClient.setQueryData<ProjectResponse[]>(
    projectsQueryKey(),
    (currentProjects) =>
      currentProjects
        ? removeProjectFromProjectList(currentProjects, targetIds)
        : currentProjects,
  );
  patchCachedQueryData<SidebarBootstrapResponse>(
    queryClient,
    sidebarNavigationQueryKey(),
    (currentNavigation) =>
      currentNavigation
        ? removeProjectFromSidebarNavigation(currentNavigation, targetIds)
        : currentNavigation,
  );
  invalidateProjectDeleteQueries({ queryClient });
}
