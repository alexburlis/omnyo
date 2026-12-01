import { z } from "zod";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  experimental_useAppNavigate,
  useRealtime,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import type { Item } from "./app-logic.js";
import { assertNever } from "./assert-never.js";
import type { githubRpcContract } from "./server.js";
import { ReadModels } from "./read-models.js";

export type IssueDetail = PluginRpcResult<(typeof githubRpcContract)["getIssue"]>["issue"];

export type PullDetail = PluginRpcResult<(typeof githubRpcContract)["getPull"]>["pull"];

export type PullCheck = PullDetail["checks"][number];

export type ReviewThread = PullDetail["reviewThreads"][number];

export type PullFile = PullDetail["files"][number];

export type Status = PluginRpcResult<(typeof githubRpcContract)["status"]>;

export type RepoInfo = Status["repos"][number];

export type LinksMap = PluginRpcResult<(typeof githubRpcContract)["listLinks"]>["links"];

export type ThreadLink = LinksMap[string][number];

export const pullModels = new ReadModels<PullDetail>(32, 4 * 1024 * 1024, 30_000);

export const issueModels = new ReadModels<IssueDetail>(32, 2 * 1024 * 1024, 30_000);

export const statusModels = new ReadModels<Status>(1, 256 * 1024);

export const errorText = z
  .unknown()
  .transform((error) => (error instanceof Error ? error.message : String(error))).parse;

export function useReadModel<Value>(
  models: ReadModels<Value>,
  key: string,
  load: () => Promise<Value>,
) {
  const subscribe = useCallback(
    (listener: () => void) => models.subscribe(key, listener),
    [models, key],
  );

  const snapshot = useSyncExternalStore(subscribe, () => models.getSnapshot(key));

  useEffect(() => {
    void models.refresh(key, load);
  }, [models, key, load]);
  const invalidate = useCallback(() => models.invalidate(key), [models, key]);
  useRealtime("data-changed", invalidate);

  return { ...snapshot, reload: invalidate };
}

export function relativeTime(iso: string): string {
  const then = Date.parse(iso);

  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, (Date.now() - then) / 1000);

  if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))}m ago`;

  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;

  return `${Math.floor(seconds / 86400)}d ago`;
}

export function absoluteTime(iso: string): string {
  const then = Date.parse(iso);

  if (Number.isNaN(then)) return "";

  return new Date(then).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function useItems(model: ReadModels<Item[]>) {
  const rpc = useRpc<typeof githubRpcContract>();

  const load = useCallback(
    async () => (await rpc.call("listItems", { includeBody: false })).items,
    [rpc],
  );

  const { value, error, reload } = useReadModel(model, "all", load);

  return { items: value, error, reload };
}

type LinksState =
  | { kind: "loading"; links: LinksMap }
  | { kind: "ready"; links: LinksMap }
  | { kind: "failed"; links: LinksMap };

export function useLinks() {
  const rpc = useRpc<typeof githubRpcContract>();
  const [state, setState] = useState<LinksState>({ kind: "loading", links: {} });
  const requestSeqRef = useRef(0);

  const refetch = useCallback(() => {
    const requestId = ++requestSeqRef.current;

    rpc.call("listLinks").then(
      (result) => {
        if (requestSeqRef.current !== requestId) return;
        setState({ kind: "ready", links: result.links });
      },
      () => {
        if (requestSeqRef.current !== requestId) return;
        setState((prev) => ({ kind: "failed", links: prev.links }));
      },
    );
  }, [rpc]);

  useEffect(() => {
    refetch();

    return () => {
      requestSeqRef.current++;
    };
  }, [refetch]);
  useRealtime("links-changed", refetch);

  return { links: state.links, failed: state.kind === "failed" };
}

export function useSpawn() {
  const rpc = useRpc<typeof githubRpcContract>();
  const navigate = experimental_useAppNavigate();
  const [spawningKey, setSpawningKey] = useState<string | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const spawn = useCallback(
    (kind: "issue" | "pr", repo: string, number: number) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setSpawningKey(`${kind}:${repo}#${number}`);
      rpc
        .call(kind === "issue" ? "startWork" : "startReview", { repo, number })
        .then((result) => {
          if (mountedRef.current) navigate.toThread(result.threadId);
        })
        .catch((error) => toast.error(errorText(error)))
        .finally(() => {
          busyRef.current = false;

          if (mountedRef.current) setSpawningKey(null);
        });
    },
    [rpc, navigate],
  );

  return { spawn, spawningKey };
}

type RpcClient = ReturnType<typeof useRpc<typeof githubRpcContract>>;

type ViewerState =
  | { kind: "idle" }
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "ready"; login: string }
  | { kind: "failed" };

type ViewerStore = {
  state: ViewerState;
  listeners: Set<() => void>;
};

const viewerStores = new WeakMap<RpcClient, ViewerStore>();

function getViewerStore(rpc: RpcClient): ViewerStore {
  let store = viewerStores.get(rpc);

  if (store === undefined) {
    store = { state: { kind: "idle" }, listeners: new Set() };
    viewerStores.set(rpc, store);
  }

  return store;
}

function setViewerState(store: ViewerStore, next: ViewerState): void {
  store.state = next;

  for (const listener of store.listeners) listener();
}

function loadViewer(rpc: RpcClient, store: ViewerStore): void {
  if (store.state.kind === "loading" || store.state.kind === "ready") return;

  const promise = rpc.call("viewer").then(
    (result) => {
      setViewerState(store, { kind: "ready", login: result.login });
    },
    () => {
      setViewerState(store, { kind: "failed" });
    },
  );

  setViewerState(store, { kind: "loading", promise });
}

export function useViewer() {
  const rpc = useRpc<typeof githubRpcContract>();
  const store = getViewerStore(rpc);

  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);

      return () => store.listeners.delete(listener);
    },
    [store],
  );

  const state = useSyncExternalStore(subscribe, () => store.state);

  useEffect(() => {
    loadViewer(rpc, store);
  }, [rpc, store]);

  switch (state.kind) {
    case "idle":
    case "loading":
      return { login: null, failed: false };
    case "ready":
      return { login: state.login, failed: false };
    case "failed":
      return { login: null, failed: true };
    default:
      return assertNever(state);
  }
}

export function useStatus() {
  const rpc = useRpc<typeof githubRpcContract>();
  const fetchStatus = useCallback(() => rpc.call("status"), [rpc]);
  const { value: status, error } = useReadModel(statusModels, "status", fetchStatus);

  return { status, error };
}

export function useIssueMutations() {
  const rpc = useRpc<typeof githubRpcContract>();

  const setAssignees = useCallback(
    (repo: string, number: number, assignees: string[]) =>
      rpc.call("setAssignees", { repo, number, assignees }),
    [rpc],
  );

  const setLabels = useCallback(
    (repo: string, number: number, labels: string[]) =>
      rpc.call("setLabels", { repo, number, labels }),
    [rpc],
  );

  return { setAssignees, setLabels };
}

type RefreshState = { kind: "idle" } | { kind: "syncing" } | { kind: "failed"; failure: string };

let refreshState: RefreshState = { kind: "idle" };

const refreshListeners = new Set<() => void>();

function setRefreshState(next: RefreshState): void {
  refreshState = next;

  for (const listener of refreshListeners) listener();
}

function subscribeRefresh(listener: () => void) {
  refreshListeners.add(listener);

  return () => refreshListeners.delete(listener);
}

type RefreshProjection = { syncing: boolean; failure: string | null };

function projectRefresh(state: RefreshState): RefreshProjection {
  switch (state.kind) {
    case "idle":
      return { syncing: false, failure: null };
    case "syncing":
      return { syncing: true, failure: null };
    case "failed":
      return { syncing: false, failure: state.failure };
    default:
      return assertNever(state);
  }
}

export function useGithubRefresh() {
  const rpc = useRpc<typeof githubRpcContract>();
  const state = useSyncExternalStore(subscribeRefresh, () => refreshState);

  const refresh = useCallback(() => {
    if (refreshState.kind === "syncing") return;
    setRefreshState({ kind: "syncing" });
    rpc
      .call("refresh")
      .then(() => {
        pullModels.invalidate();
        statusModels.invalidate();
        setRefreshState({ kind: "idle" });
      })
      .catch((error) => {
        const failure = errorText(error);
        setRefreshState({ kind: "failed", failure });
        toast.error(`GitHub refresh failed: ${failure}`);
      });
  }, [rpc]);

  return { ...projectRefresh(state), refresh };
}
