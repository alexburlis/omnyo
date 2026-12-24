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

export const itemModels = new ReadModels<Item[]>(1, 8 * 1024 * 1024, 30_000);

export const linksModels = new ReadModels<LinksMap>(1, 512 * 1024, 30_000);

export const viewerModels = new ReadModels<string>(1, 64 * 1024, 5 * 60_000);

const EMPTY_LINKS: LinksMap = {};

export const errorText = z
  .unknown()
  .transform((error) => (error instanceof Error ? error.message : String(error))).parse;

export function escapeCssValue(value: string): string {
  return window.CSS?.escape?.(value) ?? value.replace(/["\\]/g, "\\$&");
}

export function useReadModel<Value>(
  models: ReadModels<Value>,
  key: string,
  load: () => Promise<Value>,
  realtimeChannel: string | null = "data-changed",
) {
  const subscribe = useCallback(
    (listener: () => void) => models.subscribe(key, listener),
    [models, key],
  );

  const snapshot = useSyncExternalStore(subscribe, () => models.getSnapshot(key));

  useEffect(() => {
    void models.refresh(key, load);
  }, [models, key, load]);

  const handleRealtime = useCallback(() => {
    if (realtimeChannel !== null) {
      models.invalidate(key);
    }
  }, [models, key, realtimeChannel]);

  useRealtime(realtimeChannel ?? "data-changed", handleRealtime);

  const reload = useCallback(() => models.invalidate(key), [models, key]);

  return { ...snapshot, reload };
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

export function useItems(model: ReadModels<Item[]> = itemModels) {
  const rpc = useRpc<typeof githubRpcContract>();

  const load = useCallback(
    async () => (await rpc.call("listItems", { includeBody: false })).items,
    [rpc],
  );

  const { value, error, refreshing, reload } = useReadModel(model, "all", load);

  return { items: value, error, refreshing, reload };
}

export function useLinks() {
  const rpc = useRpc<typeof githubRpcContract>();

  const fetchLinks = useCallback(async () => (await rpc.call("listLinks")).links, [rpc]);

  const { value, error, refreshing } = useReadModel(
    linksModels,
    "links",
    fetchLinks,
    "links-changed",
  );

  return {
    links: value ?? EMPTY_LINKS,
    failed: error !== null,
    refreshing,
  };
}

export function usePullReader() {
  const rpc = useRpc<typeof githubRpcContract>();

  return useCallback(
    async (repo: string, number: number) => {
      const previous = pullModels.getSnapshot(repo + "#" + number).value;

      const cached =
        previous?.headRefOid &&
        previous.baseRefOid &&
        previous.files.length === previous.changedFiles
          ? { head: previous.headRefOid, base: previous.baseRefOid }
          : undefined;

      const result = await rpc.call(
        "getPull",
        cached ? { repo, number, cached } : { repo, number },
      );

      if (!result.filesUnchanged) return result.pull;

      if (
        !previous ||
        result.pull.headRefOid !== previous.headRefOid ||
        result.pull.baseRefOid !== previous.baseRefOid
      )
        throw new Error("The cached diff is out of date. Reload the pull request.");

      return { ...result.pull, files: previous.files };
    },
    [rpc],
  );
}

let warming = false;

export function useWarmPull() {
  const load = usePullReader();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const warm = useCallback(
    (item: Item) => {
      cancel();

      if (item.kind !== "pr") return;
      timer.current = setTimeout(() => {
        if (warming || document.hidden) return;
        warming = true;
        void pullModels
          .refresh(item.repo + "#" + item.number, () => load(item.repo, item.number))
          .finally(() => {
            warming = false;
          });
      }, 180);
    },
    [cancel, load],
  );

  return { warm, cancel };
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
    (
      kind: "issue" | "pr",
      repo: string,
      number: number,
      focus?: import("./pull-review.js").ReviewFocus,
    ) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setSpawningKey(`${kind}:${repo}#${number}`);
      (kind === "issue"
        ? rpc.call("startWork", { repo, number })
        : rpc.call("startReview", focus ? { repo, number, focus } : { repo, number })
      )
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

export function useViewer() {
  const rpc = useRpc<typeof githubRpcContract>();

  const fetchViewer = useCallback(async () => (await rpc.call("viewer")).login, [rpc]);

  const { value, error } = useReadModel(viewerModels, "viewer", fetchViewer, null);

  return { login: value, failed: value === null && error !== null };
}

export function useStatus() {
  const rpc = useRpc<typeof githubRpcContract>();
  const fetchStatus = useCallback(() => rpc.call("status"), [rpc]);
  const { value: status, error, refreshing } = useReadModel(statusModels, "status", fetchStatus);

  return { status, error, refreshing };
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
        issueModels.invalidate();
        statusModels.invalidate();
        itemModels.invalidate();
        linksModels.invalidate();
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

export function resetGithubReadModelsForTest(): void {
  pullModels.clear();
  issueModels.clear();
  statusModels.clear();
  itemModels.clear();
  linksModels.clear();
  viewerModels.clear();
  setRefreshState({ kind: "idle" });
}
