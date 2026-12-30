import { useRealtime, useRealtimeConnectionState } from "@omnyo/plugin-sdk/app";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { errorFromCatch, type SmError } from "./client.js";
import { REALTIME_CHANNEL } from "./contract.js";

export interface QuerySnapshot<Value> {
  data: Value | undefined;
  error: SmError | null;
  isLoading: boolean;
  updatedAt: number | null;
}

type QueryValue = NonNullable<object> | string | number | boolean | null;

type EntryState =
  | { kind: "idle" }
  | { kind: "loading"; generation: number; inflight: Promise<void>; dirty: boolean }
  | {
      kind: "failed";
      generation: number;
      data: QueryValue | undefined;
      error: SmError;
      updatedAt: number | null;
    }
  | { kind: "ready"; generation: number; data: QueryValue; updatedAt: number }
  | {
      kind: "refreshing";
      generation: number;
      data: QueryValue | undefined;
      error: SmError | null;
      updatedAt: number | null;
      inflight: Promise<void>;
      dirty: boolean;
    };

interface Entry {
  state: EntryState;
  snapshot: QuerySnapshot<QueryValue>;
  fetcher: (() => Promise<QueryValue>) | null;
  listeners: Set<() => void>;
  gcTimer: ReturnType<typeof setTimeout> | null;
}

const ENTRY_GC_MS = 60_000;

const MAX_QUERY_ENTRIES = 64;

const EMPTY: QuerySnapshot<QueryValue> = {
  data: undefined,
  error: null,
  isLoading: true,
  updatedAt: null,
};

export class QueryStore {
  private readonly entries = new Map<string, Entry>();

  private readonly globalListeners = new Set<() => void>();

  snapshot(key: string): QuerySnapshot<QueryValue> {
    return this.entries.get(key)?.snapshot ?? EMPTY;
  }

  subscribe(key: string, fetcher: () => Promise<QueryValue>, listener: () => void): () => void {
    let entry = this.entries.get(key);

    if (entry === undefined) {
      entry = {
        state: { kind: "idle" },
        snapshot: EMPTY,
        fetcher,
        listeners: new Set(),
        gcTimer: null,
      };
    } else {
      if (entry.gcTimer !== null) {
        clearTimeout(entry.gcTimer);
        entry.gcTimer = null;
      }

      this.entries.delete(key);
    }

    this.entries.set(key, entry);
    this.evictOverCapacity();

    entry.fetcher = fetcher;
    entry.listeners.add(listener);

    if (
      entry.state.kind === "idle" ||
      (entry.state.kind === "failed" && entry.state.updatedAt === null)
    )
      void this.fetch(key);

    const subscribedEntry = entry;

    return () => {
      subscribedEntry.listeners.delete(listener);

      if (subscribedEntry.listeners.size === 0) {
        subscribedEntry.fetcher = null;

        if (subscribedEntry.gcTimer !== null) clearTimeout(subscribedEntry.gcTimer);
        subscribedEntry.gcTimer = setTimeout(() => {
          subscribedEntry.gcTimer = null;

          if (subscribedEntry.listeners.size === 0 && this.entries.get(key) === subscribedEntry) {
            this.entries.delete(key);
          }
        }, ENTRY_GC_MS);
        subscribedEntry.gcTimer.unref?.();
      }
    };
  }

  private evictOverCapacity(): void {
    if (this.entries.size <= MAX_QUERY_ENTRIES) return;

    for (const [key, candidate] of this.entries) {
      if (this.entries.size <= MAX_QUERY_ENTRIES) break;

      if (candidate.listeners.size > 0) continue;

      if (candidate.gcTimer !== null) {
        clearTimeout(candidate.gcTimer);
        candidate.gcTimer = null;
      }

      candidate.fetcher = null;
      this.entries.delete(key);
    }
  }

  async fetch(key: string): Promise<void> {
    const entry = this.entries.get(key);

    if (entry === undefined || entry.fetcher === null) return;

    if (entry.state.kind === "loading" || entry.state.kind === "refreshing") {
      entry.state = { ...entry.state, dirty: true };

      return entry.state.inflight;
    }

    let resolveRun: () => void = () => {};

    const run = new Promise<void>((resolve) => {
      resolveRun = resolve;
    });

    const generation = entry.state.kind === "idle" ? 1 : entry.state.generation + 1;

    if (entry.state.kind === "idle") {
      entry.state = { kind: "loading", generation, inflight: run, dirty: false };
      entry.snapshot = EMPTY;
    } else {
      const data = entry.state.data;
      const error = entry.state.kind === "failed" ? entry.state.error : null;
      const updatedAt = entry.state.updatedAt;

      entry.state = {
        kind: "refreshing",
        generation,
        data,
        error,
        updatedAt,
        inflight: run,
        dirty: false,
      };
      entry.snapshot = { data, error, isLoading: true, updatedAt };
      this.notify(entry);
    }

    void this.runFetch(key, entry, generation, resolveRun);

    return run;
  }

  private async runFetch(
    key: string,
    entry: Entry,
    generation: number,
    resolveRun: () => void,
  ): Promise<void> {
    let shouldRefetch = false;

    const fetcher = entry.fetcher;

    if (fetcher === null) {
      resolveRun();

      return;
    }

    try {
      const data = await fetcher();

      if (
        (entry.state.kind === "loading" || entry.state.kind === "refreshing") &&
        entry.state.generation === generation
      ) {
        shouldRefetch = entry.state.dirty && entry.listeners.size > 0;
        const updatedAt = Date.now();
        entry.state = { kind: "ready", generation, data, updatedAt };
        entry.snapshot = { data, error: null, isLoading: false, updatedAt };
        this.notify(entry);
      }
    } catch (caught) {
      if (
        (entry.state.kind === "loading" || entry.state.kind === "refreshing") &&
        entry.state.generation === generation
      ) {
        shouldRefetch = entry.state.dirty && entry.listeners.size > 0;
        const prevData = entry.state.kind === "refreshing" ? entry.state.data : undefined;
        const prevUpdatedAt = entry.state.kind === "refreshing" ? entry.state.updatedAt : null;
        const error = errorFromCatch(caught instanceof Error ? caught : null);

        entry.state = {
          kind: "failed",
          generation,
          data: prevData,
          error,
          updatedAt: prevUpdatedAt,
        };
        entry.snapshot = { data: prevData, error, isLoading: false, updatedAt: prevUpdatedAt };
        this.notify(entry);
      }
    } finally {
      resolveRun();

      if (shouldRefetch) void this.fetch(key);
    }
  }

  set(key: string, data: QueryValue): void {
    const entry = this.entries.get(key);

    if (entry === undefined) return;

    const generation = entry.state.kind === "idle" ? 1 : entry.state.generation + 1;
    const updatedAt = Date.now();

    entry.state = { kind: "ready", generation, data, updatedAt };
    entry.snapshot = { data, error: null, isLoading: false, updatedAt };
    this.notify(entry);
  }

  refetchAll(): void {
    for (const [key, entry] of this.entries) if (entry.listeners.size > 0) void this.fetch(key);
  }

  refetchMatching(fragment: string): void {
    for (const [key, entry] of this.entries)
      if (entry.listeners.size > 0 && key.includes(fragment)) void this.fetch(key);
  }

  onAnyChange(listener: () => void): () => void {
    this.globalListeners.add(listener);

    return () => {
      this.globalListeners.delete(listener);
    };
  }

  private notify(entry: Entry): void {
    for (const listener of entry.listeners) listener();

    for (const listener of this.globalListeners) listener();
  }
}

const StoreContext = createContext<QueryStore | null>(null);

export function QueryProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new QueryStore());

  return (
    <StoreContext.Provider value={store}>
      <LiveRefresh store={store} />
      {children}
    </StoreContext.Provider>
  );
}

export function useLiveRefresh(store: QueryStore): void {
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);

  useRealtime(REALTIME_CHANNEL, () => {
    store.refetchAll();
  });

  useEffect(() => {
    const wasReconnecting = previous.current === "reconnecting";

    previous.current = connection;

    if (wasReconnecting && connection === "connected") store.refetchAll();
  }, [connection, store]);
}

function LiveRefresh({ store }: { store: QueryStore }) {
  useLiveRefresh(store);

  return null;
}

export function useQueryStore(): QueryStore {
  const store = useContext(StoreContext);

  if (store === null) throw new Error("State machines views must render inside QueryProvider");

  return store;
}

export function useStoreQuery<Value extends QueryValue>(
  store: QueryStore,
  key: string | null,
  fetcher: () => Promise<Value>,
): QuerySnapshot<Value> & { refetch: () => void } {
  const fetcherRef = useRef(fetcher);

  fetcherRef.current = fetcher;

  const stableFetcher = useCallback(() => fetcherRef.current(), []);

  const subscribe = useCallback(
    (listener: () => void) =>
      key === null ? () => undefined : store.subscribe(key, stableFetcher, listener),
    [key, stableFetcher, store],
  );

  const snapshot = useSyncExternalStore(subscribe, () =>
    key === null ? EMPTY : store.snapshot(key),
  );

  const refetch = useCallback(() => {
    if (key !== null) void store.fetch(key);
  }, [key, store]);

  return { ...narrowSnapshot<Value>(snapshot), refetch };
}

export function useSmQuery<Value extends QueryValue>(
  key: string | null,
  fetcher: () => Promise<Value>,
): QuerySnapshot<Value> & { refetch: () => void } {
  return useStoreQuery(useQueryStore(), key, fetcher);
}

function narrowSnapshot<Value extends QueryValue>(
  snapshot: QuerySnapshot<QueryValue>,
): QuerySnapshot<Value> {
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- one key is only subscribed with fetchers of one Value type
  return snapshot as QuerySnapshot<Value>;
}
