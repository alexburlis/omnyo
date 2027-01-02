import type { useRpc, useSdk } from "@omnyo/plugin-sdk/app";
import type { CanvasRpcContract } from "../contract";
import type { NodeWorkspace } from "./node";

type Rpc = ReturnType<typeof useRpc<CanvasRpcContract>>;

const workspaceCaches = new WeakMap<object, Map<string, Promise<NodeWorkspace>>>();

const projectInfoCaches = new WeakMap<object, Map<string, Promise<{ name: string | null }>>>();

export type CanvasViewer = {
  userId: string;
  role: "owner" | "admin" | "member";
  membershipGeneration?: number;
};

const viewerCache = new WeakMap<object, Promise<CanvasViewer>>();

function readFromCache<Value>(
  store: WeakMap<object, Map<string, Promise<Value>>>,
  rpc: Rpc,
  key: string,
  fetcher: () => Promise<Value>,
): Promise<Value> {
  let cache = store.get(rpc);

  if (cache === undefined) {
    cache = new Map();
    store.set(rpc, cache);
  }

  const existing = cache.get(key);

  if (existing !== undefined) return existing;

  const entry = fetcher().finally(() => cache.delete(key));
  cache.set(key, entry);

  return entry;
}

export function readCachedWorkspace(rpc: Rpc, threadId: string): Promise<NodeWorkspace> {
  return readFromCache(workspaceCaches, rpc, threadId, () =>
    rpc.call("workspace.get", { threadId }, { pageLoad: true }),
  );
}

export function readProjectActions(rpc: Rpc, threadIds: string[]) {
  return rpc.call(
    "project.actions",
    { threadIds },
    { pageLoad: true, timeoutMs: 10_000, retryOnServiceUnavailable: true },
  );
}

export function readProjectCanvas(rpc: Rpc, projectId: string) {
  return rpc.call(
    "project.get",
    { projectId },
    {
      pageLoad: true,
      timeoutMs: 10_000,
      retryOnConnectionError: true,
      retryOnServiceUnavailable: true,
      retryOnHeaderTimeout: true,
      retryOnBodyTimeout: true,
    },
  );
}

export function readProjectUnseen(rpc: Rpc, projectId: string) {
  return rpc.call(
    "project.unseen",
    { projectId },
    {
      pageLoad: true,
      timeoutMs: 10_000,
      retryOnConnectionError: true,
      retryOnHeaderTimeout: true,
      retryOnBodyTimeout: true,
    },
  );
}

export function readCachedProjectInfo(
  rpc: Rpc,
  projectId: string,
): Promise<{ name: string | null }> {
  return readFromCache(projectInfoCaches, rpc, projectId, () =>
    rpc.call("project.info", { projectId }, { pageLoad: true }),
  );
}

export function readCachedCanvasViewer(
  rpc: Rpc,
  sdk: ReturnType<typeof useSdk>,
): Promise<CanvasViewer> {
  const existing = viewerCache.get(sdk);

  if (existing) return existing;

  const viewer = rpc
    .call(
      "access.viewer",
      {},
      {
        pageLoad: true,
        timeoutMs: 10_000,
        retryOnHeaderTimeout: true,
        retryOnBodyTimeout: true,
      },
    )
    .finally(() => {
      viewerCache.delete(sdk);
    });

  viewerCache.set(sdk, viewer);

  return viewer;
}
