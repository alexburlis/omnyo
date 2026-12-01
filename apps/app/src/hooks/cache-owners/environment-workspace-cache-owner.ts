import type { QueryClient } from "@tanstack/react-query";
import type {
  Environment,
  ThreadListEntry,
  ThreadPullRequest,
  ThreadPullRequestAttentionState,
} from "@omnyo/domain";
import type { EnvironmentPullRequestResponse } from "@omnyo/server-contract";
import {
  environmentPullRequestQueryKey,
  environmentQueryKey,
  sidebarNavigationQueryKey,
  threadSearchQueryKeyPrefix,
  threadsQueryKey,
} from "../queries/query-keys";
import {
  keepNewerByUpdatedAt,
  patchCachedQueryData,
} from "./cache-effect-utils";
import {
  invalidateEnvironmentActionQueries,
  invalidateEnvironmentWorkspaceStateQueries,
} from "./environment-cache-effects";
import {
  applyToCachedThreadListsAndSidebarNavigation,
  applyToCachedSidebarNavigationThreads,
  listSidebarNavigationThreads,
  snapshotCachedSidebarNavigation,
  type CachedSidebarNavigationSnapshot,
  type CachedThreadListsAndSidebarNavigationMapper,
} from "./query-cache";
import {
  applyToCachedThreadLists,
  getCachedThreadLists,
  iterateThreadListCacheEntries,
  type CachedThreadListSnapshot,
} from "./thread-list-cache-data";

interface EnvironmentUpdateResultArgs {
  environment: Environment;
  queryClient: QueryClient;
}

interface ApplyEnvironmentNameToCachedThreadArgs {
  environment: Environment;
  thread: ThreadListEntry;
}

interface BeginEnvironmentNameUpdateTransactionArgs {
  environmentId: string;
  name: string | null;
  queryClient: QueryClient;
}

interface RollbackEnvironmentNameUpdateTransactionArgs {
  queryClient: QueryClient;
  transaction: EnvironmentNameUpdateTransaction | undefined;
}

interface CompleteEnvironmentNameUpdateTransactionArgs {
  environment: Environment;
  queryClient: QueryClient;
  transaction: EnvironmentNameUpdateTransaction | undefined;
}

export interface EnvironmentNameUpdateTransaction {
  environmentId: string;
  name: string | null;
  previousEnvironment: Environment | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreadLists: CachedThreadListSnapshot;
}

export interface EnvironmentUpdateTransaction {
  environmentId: string;
  mergeBaseBranch: string | null | undefined;
  name: string | null | undefined;
  previousEnvironment: Environment | undefined;
  previousSidebarNavigation: CachedSidebarNavigationSnapshot;
  previousThreadLists: CachedThreadListSnapshot;
}

export type OptimisticPullRequestAction =
  | "pull_request_ready"
  | "pull_request_draft";

export interface EnvironmentPullRequestActionTransaction {
  environmentId: string;
  optimisticState: ThreadPullRequest["state"];
  previousPullRequest: EnvironmentPullRequestResponse | undefined;
}

function applyEnvironmentNameToThread(
  thread: ThreadListEntry,
  environmentId: string,
  name: string | null,
): ThreadListEntry {
  return thread.environmentId === environmentId
    ? { ...thread, environmentName: name }
    : thread;
}

function applyEnvironmentNameToCachedThread({
  environment,
  thread,
}: ApplyEnvironmentNameToCachedThreadArgs): ThreadListEntry {
  return applyEnvironmentNameToThread(thread, environment.id, environment.name);
}

function isEnvironmentNameCurrent(
  queryClient: QueryClient,
  environmentId: string,
  name: string | null,
): boolean {
  const environment = queryClient.getQueryData<Environment>(
    environmentQueryKey(environmentId),
  );

  if (environment !== undefined) return environment.name === name;

  for (const snapshot of getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  })) {
    const thread = [...iterateThreadListCacheEntries(snapshot.data)].find(
      (entry) => entry.environmentId === environmentId,
    );

    if (thread !== undefined) return thread.environmentName === name;
  }

  const sidebarNavigation = snapshotCachedSidebarNavigation(queryClient);

  const thread = sidebarNavigation
    ? listSidebarNavigationThreads(sidebarNavigation).find(
        (entry) => entry.environmentId === environmentId,
      )
    : undefined;

  return thread === undefined || thread.environmentName === name;
}

export function beginEnvironmentNameUpdateTransaction({
  environmentId,
  name,
  queryClient,
}: BeginEnvironmentNameUpdateTransactionArgs): EnvironmentNameUpdateTransaction {
  void queryClient.cancelQueries({
    queryKey: environmentQueryKey(environmentId),
  });
  void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
  void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });

  const previousEnvironment = queryClient.getQueryData<Environment>(
    environmentQueryKey(environmentId),
  );

  const previousThreadLists = getCachedThreadLists(queryClient, {
    queryKey: threadsQueryKey(),
  });

  const previousSidebarNavigation =
    snapshotCachedSidebarNavigation(queryClient);

  queryClient.setQueryData<Environment>(
    environmentQueryKey(environmentId),
    (environment) =>
      environment === undefined ? environment : { ...environment, name },
  );
  applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
    threads.map((thread) =>
      applyEnvironmentNameToThread(thread, environmentId, name),
    ),
  );

  return {
    environmentId,
    name,
    previousEnvironment,
    previousSidebarNavigation,
    previousThreadLists,
  };
}

export function rollbackEnvironmentNameUpdateTransaction({
  queryClient,
  transaction,
}: RollbackEnvironmentNameUpdateTransactionArgs): void {
  if (transaction === undefined) return;
  const { environmentId, name } = transaction;
  queryClient.setQueryData<Environment>(
    environmentQueryKey(environmentId),
    (environment) =>
      environment?.name === name &&
      transaction.previousEnvironment !== undefined
        ? { ...environment, name: transaction.previousEnvironment.name }
        : environment,
  );

  const restoreThread = (
    thread: ThreadListEntry,
    previousName: string | null | undefined,
  ): ThreadListEntry =>
    thread.environmentId === environmentId &&
    thread.environmentName === name &&
    previousName !== undefined
      ? { ...thread, environmentName: previousName }
      : thread;

  for (const snapshot of transaction.previousThreadLists) {
    const previousName = [...iterateThreadListCacheEntries(snapshot.data)].find(
      (thread) => thread.environmentId === environmentId,
    )?.environmentName;

    applyToCachedThreadLists(queryClient, {
      queryKey: snapshot.queryKey,
      mapper: (threads) =>
        threads.map((thread) => restoreThread(thread, previousName)),
    });
  }

  const previousName = transaction.previousSidebarNavigation
    ? listSidebarNavigationThreads(transaction.previousSidebarNavigation).find(
        (thread) => thread.environmentId === environmentId,
      )?.environmentName
    : undefined;

  applyToCachedSidebarNavigationThreads({
    queryClient,
    mapper: (threads) =>
      threads.map((thread) => restoreThread(thread, previousName)),
  });
}

export function completeEnvironmentNameUpdateTransaction({
  environment,
  queryClient,
  transaction,
}: CompleteEnvironmentNameUpdateTransactionArgs): void {
  if (
    transaction !== undefined &&
    !isEnvironmentNameCurrent(
      queryClient,
      transaction.environmentId,
      transaction.name,
    )
  ) {
    return;
  }

  applyEnvironmentUpdateResult({ environment, queryClient });
}

interface BeginEnvironmentUpdateTransactionArgs {
  environmentId: string;
  mergeBaseBranch?: string | null;
  name?: string | null;
  queryClient: QueryClient;
}

interface RollbackEnvironmentUpdateTransactionArgs {
  queryClient: QueryClient;
  transaction: EnvironmentUpdateTransaction | undefined;
}

interface CompleteEnvironmentUpdateTransactionArgs {
  environment: Environment;
  queryClient: QueryClient;
  transaction: EnvironmentUpdateTransaction | undefined;
}

function isEnvironmentMergeBaseCurrent(
  queryClient: QueryClient,
  environmentId: string,
  mergeBaseBranch: string | null,
): boolean {
  const environment = queryClient.getQueryData<Environment>(
    environmentQueryKey(environmentId),
  );

  return (
    environment === undefined || environment.mergeBaseBranch === mergeBaseBranch
  );
}

export function beginEnvironmentUpdateTransaction({
  environmentId,
  mergeBaseBranch,
  name,
  queryClient,
}: BeginEnvironmentUpdateTransactionArgs): EnvironmentUpdateTransaction {
  void queryClient.cancelQueries({
    queryKey: environmentQueryKey(environmentId),
  });

  if (name !== undefined) {
    void queryClient.cancelQueries({ queryKey: threadsQueryKey() });
    void queryClient.cancelQueries({ queryKey: sidebarNavigationQueryKey() });
  }

  const previousEnvironment = queryClient.getQueryData<Environment>(
    environmentQueryKey(environmentId),
  );

  const previousThreadLists =
    name !== undefined
      ? getCachedThreadLists(queryClient, {
          queryKey: threadsQueryKey(),
        })
      : [];

  const previousSidebarNavigation =
    name !== undefined
      ? snapshotCachedSidebarNavigation(queryClient)
      : undefined;

  patchCachedQueryData<Environment>(
    queryClient,
    environmentQueryKey(environmentId),
    (environment) =>
      environment === undefined
        ? environment
        : {
            ...environment,
            ...(name !== undefined ? { name } : {}),
            ...(mergeBaseBranch !== undefined ? { mergeBaseBranch } : {}),
          },
  );

  if (name !== undefined) {
    applyToCachedThreadListsAndSidebarNavigation(queryClient, (threads) =>
      threads.map((thread) =>
        applyEnvironmentNameToThread(thread, environmentId, name),
      ),
    );
  }

  return {
    environmentId,
    mergeBaseBranch,
    name,
    previousEnvironment,
    previousSidebarNavigation,
    previousThreadLists,
  };
}

export function rollbackEnvironmentUpdateTransaction({
  queryClient,
  transaction,
}: RollbackEnvironmentUpdateTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const { environmentId, mergeBaseBranch, name, previousEnvironment } =
    transaction;

  patchCachedQueryData<Environment>(
    queryClient,
    environmentQueryKey(environmentId),
    (environment) => {
      if (environment === undefined || previousEnvironment === undefined) {
        return environment;
      }

      return {
        ...environment,
        ...(name !== undefined && environment.name === name
          ? { name: previousEnvironment.name }
          : {}),
        ...(mergeBaseBranch !== undefined &&
        environment.mergeBaseBranch === mergeBaseBranch
          ? { mergeBaseBranch: previousEnvironment.mergeBaseBranch }
          : {}),
      };
    },
  );

  if (name !== undefined) {
    rollbackEnvironmentNameUpdateTransaction({
      queryClient,
      transaction: {
        environmentId,
        name,
        previousEnvironment,
        previousSidebarNavigation: transaction.previousSidebarNavigation,
        previousThreadLists: transaction.previousThreadLists,
      },
    });
  }
}

export function completeEnvironmentUpdateTransaction({
  environment,
  queryClient,
  transaction,
}: CompleteEnvironmentUpdateTransactionArgs): void {
  if (transaction !== undefined) {
    if (
      transaction.name !== undefined &&
      !isEnvironmentNameCurrent(
        queryClient,
        transaction.environmentId,
        transaction.name,
      )
    ) {
      return;
    }

    if (
      transaction.mergeBaseBranch !== undefined &&
      !isEnvironmentMergeBaseCurrent(
        queryClient,
        transaction.environmentId,
        transaction.mergeBaseBranch,
      )
    ) {
      return;
    }
  }

  applyEnvironmentUpdateResult({ environment, queryClient });
}

function nextAttentionForReadyPullRequest(
  pullRequest: ThreadPullRequest,
): ThreadPullRequestAttentionState {
  if (pullRequest.checks.state === "failing") {
    return "checks_failed";
  }

  if (pullRequest.checks.state === "pending") {
    return "checks_pending";
  }

  if (pullRequest.inMergeQueue === true) {
    return "queued";
  }

  if (pullRequest.mergeability.state === "conflicts") {
    return "conflicts";
  }

  if (pullRequest.mergeability.state === "mergeable") {
    return "ready_to_merge";
  }

  return "none";
}

interface BeginEnvironmentPullRequestActionTransactionArgs {
  action: OptimisticPullRequestAction;
  environmentId: string;
  queryClient: QueryClient;
}

interface RollbackEnvironmentPullRequestActionTransactionArgs {
  queryClient: QueryClient;
  transaction: EnvironmentPullRequestActionTransaction | undefined;
}

interface CompleteEnvironmentPullRequestActionTransactionArgs {
  environmentId: string;
  queryClient: QueryClient;
}

export function beginEnvironmentPullRequestActionTransaction({
  action,
  environmentId,
  queryClient,
}: BeginEnvironmentPullRequestActionTransactionArgs): EnvironmentPullRequestActionTransaction {
  const queryKey = environmentPullRequestQueryKey(environmentId);
  void queryClient.cancelQueries({ queryKey });

  const previousPullRequest =
    queryClient.getQueryData<EnvironmentPullRequestResponse>(queryKey);

  const optimisticState: ThreadPullRequest["state"] =
    action === "pull_request_ready" ? "open" : "draft";

  patchCachedQueryData<EnvironmentPullRequestResponse>(
    queryClient,
    queryKey,
    (current) => {
      if (current?.outcome !== "available") {
        return current;
      }

      const nextAttention =
        action === "pull_request_ready"
          ? nextAttentionForReadyPullRequest(current.pullRequest)
          : "draft";

      return {
        ...current,
        pullRequest: {
          ...current.pullRequest,
          state: optimisticState,
          attention: nextAttention,
        },
      };
    },
  );

  return {
    environmentId,
    optimisticState,
    previousPullRequest,
  };
}

export function rollbackEnvironmentPullRequestActionTransaction({
  queryClient,
  transaction,
}: RollbackEnvironmentPullRequestActionTransactionArgs): void {
  if (transaction === undefined) {
    return;
  }

  const queryKey = environmentPullRequestQueryKey(transaction.environmentId);

  patchCachedQueryData<EnvironmentPullRequestResponse>(
    queryClient,
    queryKey,
    (current) => {
      if (
        current?.outcome === "available" &&
        current.pullRequest.state !== transaction.optimisticState
      ) {
        return current;
      }

      return transaction.previousPullRequest;
    },
  );
}

export function completeEnvironmentPullRequestActionTransaction({
  environmentId,
  queryClient,
}: CompleteEnvironmentPullRequestActionTransactionArgs): void {
  invalidateEnvironmentActionQueries({ environmentId, queryClient });
}

export function applyEnvironmentUpdateResult({
  environment,
  queryClient,
}: EnvironmentUpdateResultArgs): void {
  environment = keepNewerByUpdatedAt(
    queryClient.getQueryData<Environment>(environmentQueryKey(environment.id)),
    environment,
  );
  queryClient.setQueryData<Environment>(
    environmentQueryKey(environment.id),
    environment,
  );

  const applyEnvironmentName: CachedThreadListsAndSidebarNavigationMapper = (
    threads,
  ) =>
    threads.map((thread) =>
      applyEnvironmentNameToCachedThread({ environment, thread }),
    );

  applyToCachedThreadListsAndSidebarNavigation(
    queryClient,
    applyEnvironmentName,
  );
  queryClient.invalidateQueries({ queryKey: threadSearchQueryKeyPrefix() });
  invalidateEnvironmentWorkspaceStateQueries({
    environmentId: environment.id,
    queryClient,
  });
}
