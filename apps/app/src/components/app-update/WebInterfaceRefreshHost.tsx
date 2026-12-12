import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSystemRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { readInterfaceSourceCommit } from "@/lib/version-summary";
import { watchWebInterfaceRefresh } from "@/lib/web-interface-refresh";

export function WebInterfaceRefreshHost() {
  const queryClient = useQueryClient();
  const enabled = readInterfaceSourceCommit() !== null;

  useSystemRealtimeSubscription({ enabled });
  useEffect(() => {
    if (!enabled) return;

    return watchWebInterfaceRefresh({
      hasPendingMutations: () => queryClient.isMutating() !== 0,
    });
  }, [enabled, queryClient]);

  return null;
}
