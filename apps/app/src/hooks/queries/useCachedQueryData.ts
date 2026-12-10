import { useCallback, useSyncExternalStore } from "react";
import { hashKey, useQueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * Reads a query's cached data and re-renders when that entry changes, without
 * registering a query observer. A `useQuery({ enabled: false })` observer
 * without a `queryFn` overwrites the owning query's options and logs a missing
 * `queryFn` error on every render; this hook does neither.
 */
export function useCachedQueryData<TData>(
  queryKey: QueryKey,
): TData | undefined {
  const queryClient = useQueryClient();
  const queryHash = hashKey(queryKey);

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onStoreChange();
      }),
    [queryClient, queryHash],
  );

  const getSnapshot = useCallback(
    () => queryClient.getQueryCache().get<TData>(queryHash)?.state.data,
    [queryClient, queryHash],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
