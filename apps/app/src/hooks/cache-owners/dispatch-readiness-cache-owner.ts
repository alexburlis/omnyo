import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  Environment,
  Host,
  QueuedMessageWaitingOn,
  ThreadQueuedMessage,
  ThreadWithRuntime,
} from "@omnyo/domain";
import {
  threadDispatchReadinessSchema,
  type SystemAppUpdateStatus,
  type ThreadQueuedMessageListResponse,
  type ThreadResponse,
  type ThreadWithIncludesResponse,
} from "@omnyo/server-contract";
import type { SendThreadMessageMutationRequest } from "../mutations/mutation-request-types";
import {
  allThreadPluginBootstrapQueryKeyPrefix,
  environmentQueryKey,
  hostsQueryKey,
  systemAppUpdateQueryKey,
  threadPluginBootstrapQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
} from "../queries/query-keys";

function cachedThreadHost(
  queryClient: QueryClient,
  thread: ThreadWithRuntime | undefined,
): Host | undefined {
  if (thread?.environmentId == null) return undefined;

  const hostId = queryClient.getQueryData<Pick<Environment, "hostId">>(
    environmentQueryKey(thread.environmentId),
  )?.hostId;

  if (hostId === undefined) return undefined;

  return queryClient
    .getQueryData<Host[]>(hostsQueryKey())
    ?.find((host) => host.id === hostId);
}

function isMachineWaitingForExecution(host: Host): boolean {
  return (
    host.lifecycle.suspendedAt !== null ||
    host.lifecycle.phase === "suspending" ||
    host.lifecycle.phase === "suspended" ||
    host.lifecycle.phase === "resuming"
  );
}

function hasCachedAutomaticRetry(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  return (
    queryClient
      .getQueryData<ThreadQueuedMessageListResponse>(
        threadQueuedMessagesQueryKey(threadId),
      )
      ?.some((message) => message.payload.kind === "retry") ?? false
  );
}

export function optimisticSendWait(
  queryClient: QueryClient,
  request: Pick<
    SendThreadMessageMutationRequest,
    "id" | "mode" | "sendAt" | "sendNow" | "expectedPluginWait"
  >,
  thread: ThreadWithRuntime | undefined,
  preview = false,
): NonNullable<ThreadQueuedMessage["waitingOn"]> | undefined {
  const sendNow = request.sendNow === true;

  if (!sendNow && request.expectedPluginWait !== undefined)
    return request.expectedPluginWait;

  const resting =
    thread === undefined ||
    thread.status === "idle" ||
    thread.status === "pending" ||
    thread.status === "error";

  if (
    resting &&
    queryClient.getQueryData<SystemAppUpdateStatus>(systemAppUpdateQueryKey())
      ?.newTurnsPausedForUpdate === true
  )
    return { kind: "server-update" };

  if (!sendNow && request.sendAt !== undefined && request.sendAt > Date.now())
    return { kind: "time" };

  if (thread?.status === "stopping") return { kind: "stopping" };

  if (!sendNow && resting && hasCachedAutomaticRetry(queryClient, request.id))
    return { kind: "thread-busy" };

  const host = cachedThreadHost(queryClient, thread);

  if (host !== undefined && isMachineWaitingForExecution(host))
    return { kind: "host-offline", hostName: host.name };

  if (resting && host?.availability === "away")
    return { kind: "host-away", hostName: host.name };

  if (
    host?.status === "disconnected" &&
    (resting || request.mode === "queue-if-active")
  )
    return { kind: "host-offline", hostName: host.name };

  if (thread?.status === "active" || thread?.status === "starting")
    return request.mode === "queue-if-active"
      ? { kind: "thread-busy" }
      : undefined;

  if (sendNow || !preview) return undefined;

  return readCachedThreadDispatchWait({ queryClient, threadId: request.id });
}

export function predictCachedThreadSendWait(
  queryClient: QueryClient,
  request: Pick<
    SendThreadMessageMutationRequest,
    "id" | "mode" | "sendAt" | "sendNow"
  >,
): NonNullable<ThreadQueuedMessage["waitingOn"]> | undefined {
  return optimisticSendWait(
    queryClient,
    request,
    queryClient.getQueryData<ThreadResponse>(threadQueryKey(request.id)),
    true,
  );
}

export function readCachedThreadDispatchWait({
  queryClient,
  threadId,
}: {
  queryClient: QueryClient;
  threadId: string;
}): QueuedMessageWaitingOn | undefined {
  const queryKey = threadPluginBootstrapQueryKey(threadId);

  if (queryClient.getQueryState(queryKey)?.isInvalidated) return undefined;

  const bootstrap =
    queryClient.getQueryData<ThreadWithIncludesResponse>(queryKey);

  for (const entry of bootstrap?.experimental_pluginData ?? []) {
    if (entry.dispatchReadiness !== true || !entry.outcome.ok) continue;

    const readiness = threadDispatchReadinessSchema.safeParse(
      entry.outcome.result,
    );

    if (readiness.success && readiness.data.action === "wait")
      return {
        kind: "plugin",
        pluginId: entry.pluginId,
        reason: readiness.data.reason,
      };
  }

  return undefined;
}

function matchesDispatchReadinessQuery(
  bootstrap: ThreadWithIncludesResponse | undefined,
  fetchStatus: string,
  pluginId: string | null,
  includeAll: boolean,
): boolean {
  return (
    includeAll ||
    (bootstrap === undefined && fetchStatus === "fetching") ||
    (bootstrap?.experimental_pluginData?.some(
      (entry) =>
        entry.dispatchReadiness === true &&
        (pluginId === null || entry.pluginId === pluginId),
    ) ??
      false)
  );
}

export function partitionCachedDispatchReadinessQueryKeys({
  queryClient,
  pluginId,
  includeAll,
}: {
  queryClient: QueryClient;
  pluginId: string | null;
  includeAll: boolean;
}): {
  active: QueryKey[];
  inactiveFetching: QueryKey[];
  inactiveIdle: QueryKey[];
} {
  const active: QueryKey[] = [];
  const inactiveFetching: QueryKey[] = [];
  const inactiveIdle: QueryKey[] = [];

  for (const query of queryClient.getQueryCache().findAll({
    queryKey: allThreadPluginBootstrapQueryKeyPrefix(),
  })) {
    const bootstrap = query.state.data as
      | ThreadWithIncludesResponse
      | undefined;

    if (
      !matchesDispatchReadinessQuery(
        bootstrap,
        query.state.fetchStatus,
        pluginId,
        includeAll,
      )
    ) {
      continue;
    }

    if (query.isActive()) {
      active.push(query.queryKey);
    } else if (query.state.fetchStatus === "fetching") {
      inactiveFetching.push(query.queryKey);
    } else {
      inactiveIdle.push(query.queryKey);
    }
  }

  return { active, inactiveFetching, inactiveIdle };
}

export function getCachedDispatchReadinessQueryKeys({
  queryClient,
  pluginId,
  includeAll,
}: {
  queryClient: QueryClient;
  pluginId: string | null;
  includeAll: boolean;
}): QueryKey[] {
  const { active, inactiveFetching, inactiveIdle } =
    partitionCachedDispatchReadinessQueryKeys({
      queryClient,
      pluginId,
      includeAll,
    });

  return [...active, ...inactiveFetching, ...inactiveIdle];
}
