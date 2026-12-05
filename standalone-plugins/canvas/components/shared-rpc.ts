import type { useRpc } from "@omnyo/plugin-sdk/app";
import type { CanvasRpcContract } from "../contract";
import type { NodeWorkspace } from "./node";

type Rpc = ReturnType<typeof useRpc<CanvasRpcContract>>;

const ttlMs = 10_000;

interface CachedEntry<Value> {
  promise: Promise<Value>;
  expiresAt: number;
}

const workspaceCaches = new WeakMap<object, Map<string, CachedEntry<NodeWorkspace>>>();

const projectInfoCaches = new WeakMap<object, Map<string, CachedEntry<{ name: string | null }>>>();

export type CanvasViewer = { userId: string; role: "owner" | "admin" | "member" };

const viewerCache = new WeakMap<object, Promise<CanvasViewer>>();

function readFromCache<Value>(
  store: WeakMap<object, Map<string, CachedEntry<Value>>>,
  rpc: Rpc,
  key: string,
  fetcher: () => Promise<Value>,
): Promise<Value> {
  let cache = store.get(rpc);

  if (cache === undefined) {
    cache = new Map();
    store.set(rpc, cache);
  }

  const now = Date.now();
  const existing = cache.get(key);

  if (existing !== undefined && existing.expiresAt > now) return existing.promise;

  const entry: CachedEntry<Value> = {
    promise: fetcher()
      .then((value) => {
        entry.expiresAt = Date.now() + ttlMs;

        return value;
      })
      .catch((reason) => {
        if (cache?.get(key) === entry) cache.delete(key);
        throw reason;
      }),
    expiresAt: now + ttlMs,
  };

  cache.set(key, entry);

  return entry.promise;
}

export function readCachedWorkspace(rpc: Rpc, threadId: string): Promise<NodeWorkspace> {
  return readFromCache(workspaceCaches, rpc, threadId, () =>
    rpc.call("workspace.get", { threadId }),
  );
}

export function readCachedProjectInfo(
  rpc: Rpc,
  projectId: string,
): Promise<{ name: string | null }> {
  return readFromCache(projectInfoCaches, rpc, projectId, () =>
    rpc.call("project.info", { projectId }),
  );
}

export function readCachedCanvasViewer(rpc: Rpc): Promise<CanvasViewer> {
  const existing = viewerCache.get(rpc);

  if (existing) return existing;

  const viewer = rpc.call("access.viewer", {}).catch((error) => {
    viewerCache.delete(rpc);
    throw error;
  });

  viewerCache.set(rpc, viewer);

  return viewer;
}
