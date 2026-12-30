import { useMemo } from "react";
import {
  queryOptions,
  skipToken,
  useQuery,
  type QueryObserverOptions,
} from "@tanstack/react-query";
import { MACHINE_PING_MS, hostSchema, type Host } from "@omnyo/domain";
import type {
  HostDirectoryListing,
  HostDiscoveredReposResponse,
} from "@omnyo/server-contract";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import { useDocumentVisible } from "@/lib/document-visibility";
import { sdk } from "@/lib/sdk";
import { useHostListRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  checkoutDecisionQueryKey,
  hostDirectoryQueryKey,
  hostDiscoveredReposQueryKey,
  hostsQueryKey,
  machineHealthQueryKey,
} from "./query-keys";
import type { QueryOptions } from "./query-helpers";

import { keepNewerByUpdatedAt } from "../cache-owners/cache-effect-utils";

const hostsStructuralSharing: Exclude<
  QueryObserverOptions<Host[]>["structuralSharing"],
  boolean | undefined
> = (cached, response) => {
  const incoming = hostSchema.array().parse(response);

  if (!Array.isArray(cached) || cached.length === 0) {
    return incoming;
  }

  const cachedById = new Map<string, Host>();

  for (const item of cached) {
    if (
      typeof item === "object" &&
      item !== null &&
      "id" in item &&
      typeof item.id === "string"
    ) {
      cachedById.set(item.id, item as Host);
    }
  }

  return incoming.map((host) =>
    keepNewerByUpdatedAt(cachedById.get(host.id), host),
  );
};

export function hostsQueryOptions(includeCreating = false) {
  return queryOptions<Host[]>({
    queryKey: hostsQueryKey(includeCreating),
    queryFn: ({ signal }) => sdk.hosts.list({ signal, includeCreating }),
    structuralSharing: hostsStructuralSharing,
    staleTime: 5 * 60_000,
  });
}

export function useHosts(
  options?: QueryOptions & { includeCreating?: boolean },
) {
  const enabled = options?.enabled ?? true;
  const includeCreating = options?.includeCreating ?? false;
  useHostListRealtimeSubscription({ enabled });

  return useQuery({
    ...hostsQueryOptions(includeCreating),
    enabled,
  });
}

export function useMachineHealth() {
  const visible = useDocumentVisible();

  return useQuery({
    queryKey: machineHealthQueryKey(),
    queryFn: ({ signal }) => sdk.hosts.health({ signal }),
    enabled: visible,
    refetchInterval: MACHINE_PING_MS,
    retry: false,
    gcTime: 0,
  });
}

export type HostScope = "persistent" | "all";

export function selectHosts(
  hosts: readonly Host[] | undefined,
  scope: HostScope,
): Host[] {
  const everyHost = hosts ? [...hosts] : [];

  return scope === "all"
    ? everyHost
    : everyHost.filter((host) => host.type !== "ephemeral");
}

export function selectPrimaryHost(
  hosts: readonly Host[] | undefined,
  primaryHostId: string | null,
): Host | null {
  const availableHosts = selectHosts(hosts, "persistent");

  if (availableHosts.length === 0) return null;

  if (primaryHostId !== null) {
    return availableHosts.find((host) => host.id === primaryHostId) ?? null;
  }

  return (
    availableHosts.find((host) => host.status === "connected") ??
    availableHosts[0] ??
    null
  );
}

export function usePrimaryHost(options?: QueryOptions): Host | null {
  const { data: hosts } = useHosts(options);
  const primaryHostId = useSystemConfig(options).data?.primaryHostId ?? null;

  return useMemo(
    () => selectPrimaryHost(hosts, primaryHostId),
    [hosts, primaryHostId],
  );
}

export function useCheckoutDecision(
  scope: {
    hostId: string;
    projectId: string;
    targetPath?: string;
    provisioningId?: string;
  },
  enabled: boolean,
) {
  const connection = useServerConnectionState();
  const { hostId, projectId, targetPath } = scope;
  const reconnecting = connection === "reconnecting";

  const query = useQuery({
    queryKey: checkoutDecisionQueryKey(scope),
    queryFn:
      enabled && !reconnecting
        ? async ({ signal }) => {
            const result = await sdk.projects.sources.inspectCheckout({
              hostId,
              projectId,
              targetPath,
              signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
            });

            if (result.hostId !== hostId)
              throw new Error("The checkout belongs to another machine.");

            return result;
          }
        : skipToken,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  return { query, reconnecting };
}

export function useHostDiscoveredRepos(
  hostId: string | null,
  options?: QueryOptions,
) {
  return useQuery<HostDiscoveredReposResponse>({
    queryKey: hostDiscoveredReposQueryKey(hostId),
    queryFn:
      hostId === null
        ? skipToken
        : ({ signal }) =>
            sdk.hosts.experimental_discoverRepos({ hostId, signal }),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function hostDirectoryQueryOptions(hostId: string, path: string | null) {
  return queryOptions<HostDirectoryListing>({
    queryKey: hostDirectoryQueryKey(hostId, path),
    queryFn: ({ signal }) =>
      sdk.hosts.directory({
        hostId,
        ...(path ? { path } : {}),
        signal,
      }),
    staleTime: 30_000,
  });
}
