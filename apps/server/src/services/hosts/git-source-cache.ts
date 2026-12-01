import type { HostDaemonOnlineRpcResult } from "@omnyo/host-daemon-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { WorkSessionDeps } from "../../types.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import { callHostRetryableOnlineRpc } from "./online-rpc.js";

const GIT_SOURCE_INSPECTION_TTL_MS = 30_000;

const BRANCH_OPTIONS_TTL_MS = 15_000;

const MAX_GIT_SOURCE_CACHE_ENTRIES = 256;

type GitSourceInspectionResult =
  HostDaemonOnlineRpcResult<"host.inspect_git_source">;

type GitBranchOptionsResult =
  HostDaemonOnlineRpcResult<"host.list_branch_options">;

const gitSourceInspectionCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, GitSourceInspectionResult>
>();

const branchOptionsCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, GitBranchOptionsResult>
>();

const subscribedGitSourceCacheDbs = new WeakSet<object>();

function ensureGitSourceCacheSubscription(deps: WorkSessionDeps): void {
  if (subscribedGitSourceCacheDbs.has(deps.db)) return;
  subscribedGitSourceCacheDbs.add(deps.db);

  if (typeof deps.hub.onChangedMessage !== "function") return;
  deps.hub.onChangedMessage((message) => {
    const inspectionCache = gitSourceInspectionCaches.get(deps.db);
    const branchCache = branchOptionsCaches.get(deps.db);

    if (
      message.entity === "host" &&
      message.changes.some(
        (change) =>
          change === "host-connected" || change === "host-disconnected",
      )
    ) {
      const prefix = `${message.id}\0`;
      const branchPrefix = `${JSON.stringify([message.id]).slice(0, -1)},`;

      inspectionCache?.invalidateWhere((key) => key.startsWith(prefix));
      branchCache?.invalidateWhere((key) => key.startsWith(branchPrefix));

      return;
    }

    if (
      (message.entity === "environment" &&
        message.changes.includes("git-refs-changed")) ||
      (message.entity === "project" &&
        message.changes.includes("project-sources-changed"))
    ) {
      inspectionCache?.clear();
      branchCache?.clear();
    }
  });
}

function getInspectionCache(
  deps: WorkSessionDeps,
): AsyncTtlMemo<string, GitSourceInspectionResult> {
  ensureGitSourceCacheSubscription(deps);
  let cache = gitSourceInspectionCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<string, GitSourceInspectionResult>({
      ttlMs: GIT_SOURCE_INSPECTION_TTL_MS,
      maxEntries: MAX_GIT_SOURCE_CACHE_ENTRIES,
    });
    gitSourceInspectionCaches.set(deps.db, cache);
  }

  return cache;
}

function getBranchOptionsCache(
  deps: WorkSessionDeps,
): AsyncTtlMemo<string, GitBranchOptionsResult> {
  ensureGitSourceCacheSubscription(deps);
  let cache = branchOptionsCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<string, GitBranchOptionsResult>({
      ttlMs: BRANCH_OPTIONS_TTL_MS,
      maxEntries: MAX_GIT_SOURCE_CACHE_ENTRIES,
    });
    branchOptionsCaches.set(deps.db, cache);
  }

  return cache;
}

export function inspectGitSourceCached(
  deps: WorkSessionDeps,
  args: {
    hostId: string;
    path: string;
    remoteRefresh: "background" | "blocking";
  },
): Promise<GitSourceInspectionResult> {
  const key = `${args.hostId}\0${args.path}`;

  return getInspectionCache(deps).run(
    key,
    () =>
      callHostRetryableOnlineRpc(deps, {
        hostId: args.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.inspect_git_source",
          path: args.path,
          remoteRefresh: args.remoteRefresh,
        },
      }),
    args.remoteRefresh === "blocking",
  );
}

export function listBranchOptionsCached(
  deps: WorkSessionDeps,
  args: {
    hostId: string;
    path: string;
    query?: string;
    selectedBranch?: string;
    limit: number;
    refresh?: boolean;
  },
): Promise<GitBranchOptionsResult> {
  const key = JSON.stringify([
    args.hostId,
    args.path,
    args.query ?? "",
    args.selectedBranch ?? "",
    args.limit,
  ]);

  return getBranchOptionsCache(deps).run(
    key,
    () =>
      callHostRetryableOnlineRpc(deps, {
        hostId: args.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "host.list_branch_options",
          path: args.path,
          ...(args.query ? { query: args.query } : {}),
          ...(args.selectedBranch
            ? { selectedBranch: args.selectedBranch }
            : {}),
          limit: args.limit,
          remoteRefresh: "none",
        },
      }),
    args.refresh === true,
  );
}
