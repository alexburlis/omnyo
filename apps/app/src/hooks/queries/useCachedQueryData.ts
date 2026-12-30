import { useCallback, useSyncExternalStore } from "react";
import {
  hashKey,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

interface QueryHashDispatcher {
  listenersByHash: Map<string, Set<() => void>>;
  listenerCount: number;
  unsubscribe: (() => void) | null;
}

const dispatchersByClient = new WeakMap<QueryClient, QueryHashDispatcher>();

function getQueryHashDispatcher(queryClient: QueryClient): QueryHashDispatcher {
  let dispatcher = dispatchersByClient.get(queryClient);

  if (dispatcher === undefined) {
    dispatcher = {
      listenersByHash: new Map(),
      listenerCount: 0,
      unsubscribe: null,
    };
    dispatchersByClient.set(queryClient, dispatcher);
  }

  return dispatcher;
}

export function subscribeQueryHash(
  queryClient: QueryClient,
  queryHash: string,
  onChange: () => void,
): () => void {
  const dispatcher = getQueryHashDispatcher(queryClient);
  let bucket = dispatcher.listenersByHash.get(queryHash);

  if (bucket === undefined) {
    bucket = new Set();
    dispatcher.listenersByHash.set(queryHash, bucket);
  }

  bucket.add(onChange);
  dispatcher.listenerCount += 1;

  if (dispatcher.unsubscribe === null) {
    dispatcher.unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "observerAdded" ||
        event.type === "observerRemoved" ||
        event.type === "observerOptionsUpdated" ||
        event.type === "observerResultsUpdated"
      )
        return;

      const listeners = dispatcher.listenersByHash.get(event.query.queryHash);

      if (listeners === undefined) return;

      for (const listener of [...listeners]) listener();
    });
  }

  let unsubscribed = false;

  return () => {
    if (unsubscribed) return;
    unsubscribed = true;

    const currentBucket = dispatcher.listenersByHash.get(queryHash);

    if (currentBucket !== undefined && currentBucket.delete(onChange)) {
      dispatcher.listenerCount -= 1;

      if (currentBucket.size === 0) {
        dispatcher.listenersByHash.delete(queryHash);
      }
    }

    if (dispatcher.listenerCount === 0 && dispatcher.unsubscribe !== null) {
      dispatcher.unsubscribe();
      dispatcher.unsubscribe = null;
    }
  };
}

export function subscribeQueryHashes(
  queryClient: QueryClient,
  queryHashes: ReadonlySet<string>,
  onChange: () => void,
): () => void {
  if (queryHashes.size === 0) return () => {};

  const unsubscribes = [...queryHashes].map((queryHash) =>
    subscribeQueryHash(queryClient, queryHash, onChange),
  );

  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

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
      subscribeQueryHash(queryClient, queryHash, onStoreChange),
    [queryClient, queryHash],
  );

  const getSnapshot = useCallback(
    () => queryClient.getQueryCache().get<TData>(queryHash)?.state.data,
    [queryClient, queryHash],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
