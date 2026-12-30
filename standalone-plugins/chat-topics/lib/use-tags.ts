import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useRealtime, useRpc, useSdk } from "@omnyo/plugin-sdk/app";
import type { rpcContract } from "./contract.ts";
import { CHANGED_CHANNEL, changedPayloadSchema } from "./records.ts";
import {
  effectiveTagId,
  findTag,
  tagListSchema,
  metadataTagSchema,
  type Tag,
  type TagRecord,
} from "./tags.ts";

const METADATA_PAGE = 200;

const RETRY_MS = 5000;

export type TagListLoad =
  | { kind: "loading"; tags: readonly Tag[]; requestId: number }
  | { kind: "ready"; tags: readonly Tag[]; requestId: number }
  | {
      kind: "retry-wait";
      tags: readonly Tag[];
      requestId: number;
      timer: ReturnType<typeof setTimeout>;
    };

export type ThreadTagEntry =
  | { kind: "synced"; record: TagRecord | null; version: number }
  | {
      kind: "saving";
      optimisticTagId: string | null;
      confirmed: TagRecord | null;
      token: number;
      version: number;
    };

export type ThreadTagsLoad =
  | { kind: "loading"; requestId: number }
  | { kind: "ready"; requestId: number }
  | { kind: "retry-wait"; requestId: number; timer: ReturnType<typeof setTimeout> };

export interface TagState {
  tags: readonly Tag[];
  failed: boolean;
  tagIdOf: (threadId: string) => string | null;
  setTag: (threadId: string, tagId: string | null) => Promise<void>;
}

export interface TagListClient {
  listTags: () => Promise<readonly Tag[]>;
}

export interface ThreadTagsClient {
  loadMetadata: (threadIds: readonly string[]) => Promise<ReadonlyMap<string, TagRecord>>;
  setThreadTag: (threadId: string, tagId: string | null) => Promise<TagRecord>;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function createTagListController(client: TagListClient, retryMs = RETRY_MS) {
  let state: TagListLoad = { kind: "loading", tags: [], requestId: 0 };
  let snapshot = { tags: state.tags, failed: false };
  let disposed = false;
  const listeners = new Set<() => void>();

  const emit = (next: TagListLoad) => {
    state = next;
    snapshot = { tags: next.tags, failed: next.kind === "retry-wait" };

    for (const listener of listeners) listener();
  };

  const cancelRetry = () => {
    if (state.kind === "retry-wait") clearTimeout(state.timer);
  };

  const start = () => {
    if (disposed) return;
    cancelRetry();
    const requestId = state.requestId + 1;
    emit({ kind: "loading", tags: state.tags, requestId });

    void client.listTags().then(
      (tags) => {
        if (disposed || state.kind !== "loading" || state.requestId !== requestId) return;
        emit({ kind: "ready", tags, requestId });
      },
      (error) => {
        console.warn("Chat Topics could not load the tag list", error);

        if (disposed || state.kind !== "loading" || state.requestId !== requestId) return;

        const timer = setTimeout(() => {
          if (!disposed && state.kind === "retry-wait" && state.requestId === requestId) start();
        }, retryMs);

        emit({ kind: "retry-wait", tags: state.tags, requestId, timer });
      },
    );
  };

  const replace = (tags: readonly Tag[]) => {
    if (disposed) return;
    cancelRetry();
    emit({ kind: "ready", tags, requestId: state.requestId + 1 });
  };

  const mount = () => {
    disposed = false;
  };

  const dispose = () => {
    disposed = true;
    cancelRetry();
    state = {
      kind: state.kind === "ready" ? "ready" : "loading",
      tags: state.tags,
      requestId: state.requestId + 1,
    };
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => snapshot;

  const inspect = () => state.kind;

  return { mount, start, replace, dispose, subscribe, getSnapshot, inspect };
}

export function createThreadTagsController(client: ThreadTagsClient, retryMs = RETRY_MS) {
  let load: ThreadTagsLoad = { kind: "loading", requestId: 0 };
  let entries: ReadonlyMap<string, ThreadTagEntry> = new Map();
  let snapshot = { failed: false, entries };
  let currentKey = "";
  let nextToken = 0;
  let disposed = false;
  const listeners = new Set<() => void>();

  const emit = (nextLoad: ThreadTagsLoad, nextEntries: ReadonlyMap<string, ThreadTagEntry>) => {
    load = nextLoad;
    entries = nextEntries;
    snapshot = { failed: nextLoad.kind === "retry-wait", entries: nextEntries };

    for (const listener of listeners) listener();
  };

  const cancelRetry = () => {
    if (load.kind === "retry-wait") clearTimeout(load.timer);
  };

  const captureVersions = (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, entries.get(id)?.version ?? 0]));

  const mergeFetched = (
    ids: readonly string[],
    found: ReadonlyMap<string, TagRecord>,
    startVersions: ReadonlyMap<string, number>,
  ) => {
    const next = new Map(entries);

    for (const id of ids) {
      const existing = next.get(id);
      const startVersion = startVersions.get(id) ?? 0;

      if (
        existing !== undefined &&
        (existing.kind === "saving" || existing.version !== startVersion)
      )
        continue;

      next.set(id, {
        kind: "synced",
        record: found.get(id) ?? null,
        version: startVersion + 1,
      });
    }

    return next;
  };

  const armRetry = (requestId: number) => {
    const timer = setTimeout(() => {
      if (!disposed && load.kind === "retry-wait" && load.requestId === requestId)
        runLoad(currentKey);
    }, retryMs);

    return { kind: "retry-wait", requestId, timer } as const;
  };

  function runLoad(key: string) {
    if (disposed) return;
    currentKey = key;
    cancelRetry();
    const requestId = load.requestId + 1;
    const ids = key === "" ? [] : key.split(",");
    const activeIds = new Set(ids);
    let prunedEntries: Map<string, ThreadTagEntry> | null = null;

    for (const [id, entry] of entries) {
      if (!activeIds.has(id) && entry.kind !== "saving") {
        if (prunedEntries === null) prunedEntries = new Map(entries);
        prunedEntries.delete(id);
      }
    }

    const startVersions = captureVersions(ids);
    emit({ kind: "loading", requestId }, prunedEntries ?? entries);

    void client.loadMetadata(ids).then(
      (found) => {
        if (disposed || load.kind !== "loading" || load.requestId !== requestId) return;
        emit({ kind: "ready", requestId }, mergeFetched(ids, found, startVersions));
      },
      (error) => {
        console.warn("Chat Topics could not load chat tags", error);

        if (disposed || load.kind !== "loading" || load.requestId !== requestId) return;
        emit(armRetry(requestId), entries);
      },
    );
  }

  const refreshThreads = (ids: readonly string[]) => {
    if (disposed || ids.length === 0) return;
    const startVersions = captureVersions(ids);

    void client.loadMetadata(ids).then(
      (found) => {
        if (disposed) return;
        emit(load, mergeFetched(ids, found, startVersions));
      },
      (error) => {
        console.warn("Chat Topics could not refresh chat tags", error);

        if (disposed) return;

        switch (load.kind) {
          case "ready":
            emit(armRetry(load.requestId), entries);

            return;
          case "loading":
          case "retry-wait":
            return;
          default:
            return assertNever(load);
        }
      },
    );
  };

  const setTag = async (threadId: string, tagId: string | null) => {
    nextToken += 1;
    const token = nextToken;
    const existing = entries.get(threadId);

    const confirmed =
      existing === undefined
        ? null
        : existing.kind === "synced"
          ? existing.record
          : existing.confirmed;

    const version = (existing?.version ?? 0) + 1;
    const savingEntries = new Map(entries);
    savingEntries.set(threadId, {
      kind: "saving",
      optimisticTagId: tagId,
      confirmed,
      token,
      version,
    });
    emit(load, savingEntries);

    try {
      const record = await client.setThreadTag(threadId, tagId);

      if (disposed) return;
      const latest = entries.get(threadId);

      if (latest?.kind !== "saving" || latest.token !== token) return;
      const syncedEntries = new Map(entries);
      syncedEntries.set(threadId, { kind: "synced", record, version: latest.version + 1 });
      emit(load, syncedEntries);
    } catch (error) {
      if (!disposed) {
        const latest = entries.get(threadId);

        if (latest?.kind === "saving" && latest.token === token) {
          const revertedEntries = new Map(entries);
          revertedEntries.set(threadId, {
            kind: "synced",
            record: latest.confirmed,
            version: latest.version + 1,
          });
          emit(load, revertedEntries);
        }
      }

      throw error;
    }
  };

  const mount = () => {
    disposed = false;
  };

  const dispose = () => {
    disposed = true;
    cancelRetry();
    load = { kind: load.kind === "ready" ? "ready" : "loading", requestId: load.requestId + 1 };
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const getSnapshot = () => snapshot;

  const inspect = () => ({ load: load.kind, entries });

  return {
    mount,
    setKeys: runLoad,
    reconnect: () => runLoad(currentKey),
    refreshThreads,
    setTag,
    dispose,
    subscribe,
    getSnapshot,
    inspect,
  };
}

export function useTagList() {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();

  const controller = useMemo(
    () =>
      createTagListController({
        listTags: async () => tagListSchema.parse((await rpc.call("tags.list", {})).tags),
      }),
    [rpc],
  );

  useEffect(() => {
    controller.mount();
    controller.start();

    return () => controller.dispose();
  }, [controller]);

  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(
    () =>
      sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected") controller.start();
        },
      }),
    [sdk, controller],
  );

  const replace = useCallback(
    (next: readonly Tag[]) => {
      controller.replace(next);
    },
    [controller],
  );

  useRealtime(CHANGED_CHANNEL, (payload) => {
    const parsed = changedPayloadSchema.safeParse(payload);

    if (parsed.success && parsed.data.kind === "tags") replace(parsed.data.tags);
  });

  return { tags: snapshot.tags, failed: snapshot.failed, replace };
}

export function useTags(threadIds: readonly string[]): TagState {
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const list = useTagList();
  const key = [...threadIds].sort().join(",");

  const loadMetadata = useCallback(
    async (ids: readonly string[]) => {
      const found = new Map<string, TagRecord>();

      for (let start = 0; start < ids.length; start += METADATA_PAGE) {
        const { threads } = await sdk.threads.experimental_listPluginMetadata({
          threadIds: ids.slice(start, start + METADATA_PAGE),
        });

        for (const entry of threads) {
          const record = metadataTagSchema.parse(entry.metadata);

          if (record !== null) found.set(entry.threadId, record);
        }
      }

      return found;
    },
    [sdk],
  );

  const controller = useMemo(
    () =>
      createThreadTagsController({
        loadMetadata,
        setThreadTag: (threadId, tagId) => rpc.call("tag.set", { threadId, tagId }),
      }),
    [loadMetadata, rpc],
  );

  useEffect(() => {
    controller.mount();

    return () => controller.dispose();
  }, [controller]);

  useEffect(() => {
    controller.setKeys(key);
  }, [controller, key]);

  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(
    () =>
      sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected") controller.reconnect();
        },
      }),
    [sdk, controller],
  );

  useRealtime(CHANGED_CHANNEL, (payload) => {
    const parsed = changedPayloadSchema.safeParse(payload);

    if (!parsed.success || parsed.data.kind !== "threads" || parsed.data.threadIds.length === 0)
      return;
    controller.refreshThreads(parsed.data.threadIds);
  });

  const setTag = useCallback(
    (threadId: string, tagId: string | null) => controller.setTag(threadId, tagId),
    [controller],
  );

  const { tags } = list;

  const tagIdOf = useCallback(
    (threadId: string) => {
      const entry = snapshot.entries.get(threadId);

      if (entry === undefined) return null;

      return entry.kind === "saving"
        ? (findTag(tags, entry.optimisticTagId)?.id ?? null)
        : effectiveTagId(entry.record, tags);
    },
    [snapshot.entries, tags],
  );

  return useMemo(
    () => ({ tags, failed: snapshot.failed || list.failed, tagIdOf, setTag }),
    [tags, snapshot.failed, list.failed, tagIdOf, setTag],
  );
}
