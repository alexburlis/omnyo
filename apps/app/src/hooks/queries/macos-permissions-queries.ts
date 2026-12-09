import { useMemo } from "react";
import {
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { Host } from "@omnyo/domain";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import type { QueryOptions } from "./query-helpers";
import { hostMacosPermissionsQueryKey } from "./query-keys";

export const MACOS_PERMISSIONS_REFETCH_INTERVAL_MS = 5 * 60_000;

export const MACOS_PERMISSIONS_STALE_TIME_MS = 60_000;

const EMPTY_MACOS_PERMISSIONS_LIST: readonly (
  | HostMacosPermissionsResponse
  | null
  | undefined
)[] = Object.freeze([]);

function hasMacosPermissionsApi(): boolean {
  return typeof sdk?.hosts?.macosPermissions === "function";
}

function combineMacosPermissionsResults(
  results: UseQueryResult<HostMacosPermissionsResponse | null>[],
) {
  return results.length === 0
    ? EMPTY_MACOS_PERMISSIONS_LIST
    : results.map((result) => result.data);
}

export function hostMacosPermissionsQueryOptions(
  hostId: string | null,
  enabled = true,
) {
  const canQuery = enabled && hostId !== null && hasMacosPermissionsApi();

  return queryOptions<HostMacosPermissionsResponse | null>({
    queryKey: hostMacosPermissionsQueryKey(hostId),
    queryFn: canQuery
      ? ({ signal }) => sdk.hosts.macosPermissions({ hostId, signal })
      : skipToken,
    staleTime: MACOS_PERMISSIONS_STALE_TIME_MS,
    refetchInterval: canQuery ? MACOS_PERMISSIONS_REFETCH_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: canQuery,
    retry: false,
  });
}

export function useHostMacosPermissions(
  hostId: string | null,
  options?: QueryOptions,
) {
  return useQuery(hostMacosPermissionsQueryOptions(hostId, options?.enabled));
}

export function useHostsMacosPermissions(
  hosts: readonly Host[],
  options?: QueryOptions,
): ReadonlyMap<string, HostMacosPermissionsResponse> {
  const apiAvailable = hasMacosPermissionsApi();
  const enabled = (options?.enabled ?? true) && apiAvailable;

  const connectedHosts = useMemo(
    () =>
      enabled
        ? hosts.filter(
            (host) => host.type !== "ephemeral" && host.status === "connected",
          )
        : [],
    [enabled, hosts],
  );

  const permissionsList = useQueries({
    queries: connectedHosts.map((host) => ({
      queryKey: hostMacosPermissionsQueryKey(host.id),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        try {
          return await sdk.hosts.macosPermissions({ hostId: host.id, signal });
        } catch {
          return null;
        }
      },
      staleTime: MACOS_PERMISSIONS_STALE_TIME_MS,
      refetchInterval: MACOS_PERMISSIONS_REFETCH_INTERVAL_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
      retry: false,
    })),
    combine: combineMacosPermissionsResults,
  });

  return useMemo(() => {
    const byHostId = new Map<string, HostMacosPermissionsResponse>();

    for (let index = 0; index < connectedHosts.length; index += 1) {
      const host = connectedHosts[index];
      const data = permissionsList[index];

      if (host !== undefined && data !== undefined && data !== null) {
        byHostId.set(host.id, data);
      }
    }

    return byHostId;
  }, [connectedHosts, permissionsList]);
}
