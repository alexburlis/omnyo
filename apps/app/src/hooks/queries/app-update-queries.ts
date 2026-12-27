import { useContext } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import { appQueryClient } from "@/lib/app-query-client";
import { sdk } from "@/lib/sdk";
import { useSystemRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { systemAppUpdateQueryKey } from "./query-keys";
import type { QueryOptions } from "./query-helpers";

const ACTIVE_UPDATE_POLL_INTERVAL_MS = 1_000;

export function useAppUpdateStatus(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  const queryClient = useContext(QueryClientContext) ?? appQueryClient;
  useSystemRealtimeSubscription({ enabled });

  return useQuery<SystemAppUpdateStatus>(
    {
      queryKey: systemAppUpdateQueryKey(),
      queryFn: ({ signal }) => sdk.system.appUpdate({ signal }),
      enabled,
      refetchInterval: (query) =>
        query.state.data !== undefined &&
        ((query.state.data.activity.phase !== "idle" &&
          !query.state.data.installsWhenIdle) ||
          query.state.data.newTurnsPausedForUpdate)
          ? ACTIVE_UPDATE_POLL_INTERVAL_MS
          : false,
      staleTime: 60_000,
    },
    queryClient,
  );
}
