import {
  hashKey,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  delegatedActivity,
  PERSONAL_PROJECT_ID,
  type ThreadListEntry,
} from "@omnyo/domain";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import {
  listSidebarNavigationThreads,
  readSidebarNavigation,
} from "@/hooks/cache-owners/query-cache";
import { afterInitialCatalogFrame } from "@/lib/initial-catalog-frame";
import { apiClient } from "@/lib/api-server";
import { request, requestOptions } from "@/lib/api";
import {
  useEnvironmentListRealtimeSubscription,
  useHostListRealtimeSubscription,
  useProjectListRealtimeSubscription,
  useThreadListRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import type { QueryOptions } from "./query-helpers";
import { sidebarNavigationQueryKey } from "./query-keys";
import { REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY } from "./query-policies";
import {
  readCachedSidebarBootstrap,
  writeCachedSidebarBootstrap,
} from "@/lib/sidebar-bootstrap-cache";

function fetchSidebarNavigation(
  queryClient: QueryClient,
  signal?: AbortSignal,
): Promise<SidebarBootstrapResponse> {
  return afterInitialCatalogFrame(
    () =>
      readSidebarNavigation(queryClient, () =>
        request<SidebarBootstrapResponse>(
          apiClient["sidebar-bootstrap"].$get(
            undefined,
            requestOptions(signal),
          ),
        ),
      ),
    signal,
  );
}

const displayCache = new WeakMap<
  SidebarBootstrapResponse,
  SidebarBootstrapResponse
>();

export function withDelegatedActivity(
  data: SidebarBootstrapResponse,
): SidebarBootstrapResponse {
  const cached = displayCache.get(data);

  if (cached) return cached;
  const updates = delegatedActivity(listSidebarNavigationThreads(data));

  function project<T extends { threads: ThreadListEntry[] }>(item: T): T {
    if (!item.threads.some((t) => updates.has(t.id))) return item;

    return {
      ...item,
      threads: item.threads.map((t) => updates.get(t.id) ?? t),
    };
  }

  const display = updates.size
    ? {
        ...data,
        projects: data.projects.map(project),
        personalProject: project(data.personalProject),
      }
    : data;

  displayCache.set(data, display);

  return display;
}

function readSidebarNavigationPlaceholder():
  | SidebarBootstrapResponse
  | undefined {
  return readCachedSidebarBootstrap() ?? undefined;
}

export function useSidebarNavigation(options?: QueryOptions) {
  const queryClient = useQueryClient();
  const enabled = options?.enabled ?? true;
  useEnvironmentListRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });
  useProjectListRealtimeSubscription({ enabled });
  useThreadListRealtimeSubscription({ enabled });

  const query = useQuery<SidebarBootstrapResponse>({
    queryKey: sidebarNavigationQueryKey(),
    select: withDelegatedActivity,
    queryFn: async ({ signal }) => {
      const response = await fetchSidebarNavigation(queryClient, signal);

      if (!signal.aborted) writeCachedSidebarBootstrap(response);

      return response;
    },
    enabled,
    ...REALTIME_OWNED_STATIC_CACHE_QUERY_POLICY,
    placeholderData: readSidebarNavigationPlaceholder,
  });

  return query;
}

const SIDEBAR_NAVIGATION_QUERY_HASH = hashKey(sidebarNavigationQueryKey());

export function useImmediateSidebarNavigation(options?: QueryOptions) {
  const queryClient = useQueryClient();

  const subscribe = useCallback(
    (onWrite: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query.queryHash === SIDEBAR_NAVIGATION_QUERY_HASH
        ) {
          onWrite();
        }
      }),
    [queryClient],
  );

  const readWriteCount = useCallback(
    () =>
      queryClient.getQueryState(sidebarNavigationQueryKey())?.dataUpdateCount ??
      0,
    [queryClient],
  );

  useSyncExternalStore(subscribe, readWriteCount, readWriteCount);

  return useSidebarNavigation(options);
}

export function useProjectDisplayName(
  projectId: string | undefined,
): string | undefined {
  const { data } = useSidebarNavigation({ enabled: Boolean(projectId) });

  if (!data || !projectId) {
    return undefined;
  }

  if (projectId === PERSONAL_PROJECT_ID) {
    return data.personalProject.name;
  }

  return data.projects.find((project) => project.id === projectId)?.name;
}

interface SidebarNavigationThreadSelection<T> {
  data: T | undefined;
  isBootstrapPending: boolean;
}

export function useSidebarNavigationThreadSelection<T>(
  select: (threads: ThreadListEntry[]) => T,
): SidebarNavigationThreadSelection<T> {
  const result = useSidebarNavigation({ enabled: false });

  const data = useMemo(
    () =>
      result.data === undefined
        ? undefined
        : select(listSidebarNavigationThreads(result.data)),
    [result.data, select],
  );

  return {
    data,
    isBootstrapPending: data === undefined && result.isFetching,
  };
}
