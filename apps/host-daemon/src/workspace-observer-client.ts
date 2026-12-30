import { isMissingWatchPath } from "./watcher/watch-error.js";
import type { ChildProcess } from "node:child_process";
import {
  abandonManagedChild,
  forkManagedIpcChild,
} from "./lib/managed-child-ipc.js";
import type {
  HostWatcher,
  WatchWorkspaceArgs,
  WatchPathRootArgs,
  WatchThreadStorageArgs,
} from "./watcher/index.js";
import type { HostDaemonWatchSet } from "@omnyo/host-daemon-contract";
import type { HostDaemonLogger } from "./logger.js";
import { readProviderProcessMemory } from "./memory-pressure.js";
import type { WatchManager, WatchManagerOptions } from "./watch-manager.js";
import {
  workspaceObserverResponseSchema,
  type WorkspaceObserverCommand,
  type WorkspaceObserverResponse,
} from "./workspace-observer-protocol.js";

export type WatchManagerClient = Pick<
  WatchManager,
  | "replaceWatchSet"
  | "replaceAuthoritativeWatchSet"
  | "workspaceWatchCount"
  | "threadStorageWatchTargetCount"
  | "shutdown"
>;

type Options = Omit<
  WatchManagerOptions,
  "hostWatcher" | "provisionWorkspace" | "refreshWorkspace"
> & {
  logger: Pick<HostDaemonLogger, "warn"> &
    Partial<Pick<HostDaemonLogger, "info">>;
  readProcessMemory?: (
    pids: readonly number[],
  ) => Promise<ReadonlyMap<number, number>>;
};

type WatchDataDirSkillsRootArgs = Parameters<
  NonNullable<HostWatcher["watchDataDirSkillsRoot"]>
>[0];

type RawWatch =
  | { kind: "workspace"; args: WatchWorkspaceArgs }
  | { kind: "path"; args: WatchPathRootArgs }
  | { kind: "thread-storage"; args: WatchThreadStorageArgs }
  | { kind: "skills"; args: WatchDataDirSkillsRootArgs };

type Result = Extract<WorkspaceObserverResponse, { kind: "result" }>;

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
}

interface ChildState {
  child: ChildProcess;
  pending: Map<number, Pending>;
  rawWatches: Set<number>;
  ready: Promise<void>;
  readySettled: boolean;
  resolveReady: () => void;
  rejectReady: (error: Error) => void;
  readyTimer: ReturnType<typeof setTimeout>;
}

const START_TIMEOUT_MS = 5_000;

const SOURCE_START_TIMEOUT_MS = 30_000;

const REQUEST_TIMEOUT_MS = 10_000;

const SHUTDOWN_TIMEOUT_MS = 2_000;

export const DEFAULT_WORKSPACE_OBSERVER_MAX_RSS_BYTES = 128 * 1024 * 1024;

const OBSERVER_ENTRY_CANDIDATES = [
  "./omnyo-workspace-observer-child.mjs",
  "./workspace-observer-child.js",
  "./workspace-observer-child.ts",
];

type ObserverLifecycle =
  | { kind: "idle"; recoveryAvailable: boolean }
  | {
      kind: "starting";
      state: ChildState;
      promise: Promise<ChildState>;
      recoveryAvailable: boolean;
    }
  | { kind: "running"; state: ChildState; recoveryAvailable: boolean }
  | { kind: "recovering"; timer: ReturnType<typeof setTimeout> }
  | { kind: "recycling"; state: ChildState; promise: Promise<boolean> }
  | { kind: "disposing"; state: ChildState }
  | { kind: "disposed" };

export function createIsolatedWatchManager(
  options: Options,
): WatchManagerClient & {
  hostWatcher: HostWatcher;
  recycleIfOversized(maxRssBytes?: number): Promise<boolean>;
} {
  let lifecycle: ObserverLifecycle = { kind: "idle", recoveryAvailable: true };
  let nextId = 0;
  let workspaceWatches = 0;
  let threadStorageTargets = 0;
  let latestWatchSet: HostDaemonWatchSet | null = null;
  const rawWatches = new Map<number, RawWatch>();

  function currentLifecycle(): ObserverLifecycle {
    return lifecycle;
  }

  function isClosedLifecycle(current: ObserverLifecycle): boolean {
    return current.kind === "disposed" || current.kind === "disposing";
  }

  function activeOwner(): ChildState | null {
    switch (lifecycle.kind) {
      case "starting":
      case "running":
      case "recycling":
      case "disposing":
        return lifecycle.state;

      default:
        return null;
    }
  }

  function rawError(watch: RawWatch, message: string): void {
    switch (watch.kind) {
      case "workspace":
        watch.args.onWatchError({
          kind: "workspace-watch-error",
          environmentId: watch.args.environmentId,
          rootPath: watch.args.workspacePath,
          message,
        });
        break;
      case "path":
        watch.args.onWatchError({ rootPath: watch.args.rootPath, message });
        break;
      case "thread-storage":
        watch.args.onWatchError({
          kind: "thread-storage-watch-error",
          rootPath: watch.args.threadStoragePath,
          message,
        });
        break;
      case "skills":
        watch.args.onWatchError({
          kind: "data-dir-skills-watch-error",
          rootPath: watch.args.dataDirSkillsRootPath,
          message,
        });
        break;
      default: {
        const impossible: never = watch;
        throw new Error(`Unsupported observer watch: ${impossible}`);
      }
    }
  }

  function cleanupChildState(state: ChildState, error: Error): void {
    workspaceWatches = 0;
    threadStorageTargets = 0;
    clearTimeout(state.readyTimer);
    state.rejectReady(error);

    for (const pending of state.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }

    state.pending.clear();

    abandonManagedChild(state.child, (cause) => {
      options.logger.warn(
        { err: cause },
        "Workspace observer IPC did not disconnect",
      );
    });
  }

  function retire(state: ChildState, error: Error): void {
    if (activeOwner() !== state) return;

    const current = lifecycle;

    if (current.kind === "disposing") {
      cleanupChildState(state, error);

      return;
    }

    if (current.kind === "recycling") {
      lifecycle = { kind: "idle", recoveryAvailable: true };
      cleanupChildState(state, error);

      return;
    }

    const canRecover =
      current.kind === "running" || current.kind === "starting"
        ? current.recoveryAvailable
        : false;

    lifecycle = { kind: "idle", recoveryAvailable: false };
    cleanupChildState(state, error);
    options.logger.warn(
      { err: error },
      "Workspace observer stopped; filesystem updates require recovery",
    );

    for (const target of latestWatchSet?.workspaceTargets ?? [])
      options.onWorkspaceStatusWatchError?.({
        error: {
          kind: "workspace-watch-error",
          environmentId: target.environmentId,
          rootPath: target.workspaceContext.workspacePath,
          message: error.message,
        },
      });

    for (const watch of rawWatches.values()) rawError(watch, error.message);

    if (canRecover && (latestWatchSet !== null || rawWatches.size > 0)) {
      options.logger.warn(
        {},
        "Workspace observer will restart once and restore its watches",
      );

      const timer = setTimeout(() => {
        if (lifecycle.kind !== "recovering" || lifecycle.timer !== timer) {
          return;
        }

        lifecycle = { kind: "idle", recoveryAvailable: false };
        void ensure().catch((cause: unknown) => {
          options.logger.warn(
            { err: cause },
            "Workspace observer recovery failed; awaiting a new watch request",
          );
        });
      }, 250);

      timer.unref?.();
      lifecycle = { kind: "recovering", timer };
    }
  }

  function handle(state: ChildState, input: unknown): void {
    if (activeOwner() !== state) return;
    const parsed = workspaceObserverResponseSchema.safeParse(input);

    if (!parsed.success) {
      retire(state, new Error("Workspace observer sent an invalid response"));

      return;
    }

    const message = parsed.data;

    switch (message.kind) {
      case "backend-failure":
        retire(
          state,
          new Error(
            `Workspace watcher failed at ${message.rootPath}: ${message.message}`,
          ),
        );
        break;
      case "ready":
        clearTimeout(state.readyTimer);
        state.readySettled = true;
        state.resolveReady();
        break;
      case "result": {
        const pending = state.pending.get(message.id);

        if (!pending) return;
        state.pending.delete(message.id);
        clearTimeout(pending.timer);
        workspaceWatches = message.workspaceWatches;
        threadStorageTargets = message.threadStorageTargets;
        pending.resolve(message);
        break;
      }

      case "failure": {
        const pending = state.pending.get(message.id);

        if (!pending) return;
        state.pending.delete(message.id);
        clearTimeout(pending.timer);
        pending.reject(new Error(message.message));
        break;
      }

      case "storage-change":
        options.onThreadStorageChanged?.({
          environmentId: message.environmentId,
          threadId: message.threadId,
        });
        break;
      case "storage-error":
        options.onThreadStorageWatchError?.({
          error: {
            kind: "thread-storage-watch-error",
            rootPath: message.rootPath,
            message: message.message,
          },
        });
        break;
      case "workspace-change":
        options.onWorkspaceStatusChanged?.({
          environmentId: message.environmentId,
          changeKinds: message.changeKinds,
        });
        break;
      case "metadata-change":
        options.onWorkspaceMetadataChanged?.({
          environmentId: message.environmentId,
          workspace: message.workspace,
        });
        break;
      case "workspace-error":
        options.onWorkspaceStatusWatchError?.({
          error: {
            kind: "workspace-watch-error",
            environmentId: message.environmentId,
            rootPath: message.rootPath,
            message: message.message,
          },
        });
        break;
      case "watch-ready": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "path" || watch?.kind === "workspace")
          watch.args.onReady();
        break;
      }

      case "watch-error": {
        const watch = rawWatches.get(message.watchId);

        if (watch) rawError(watch, message.message);
        break;
      }

      case "watch-path-change": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "path") watch.args.onChange(message.changes);
        break;
      }

      case "watch-workspace-change": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "workspace")
          watch.args.onChange({
            kind: "workspace-status-changed",
            environmentId: watch.args.environmentId,
            changedPaths: message.changedPaths,
            changeKinds: message.changeKinds,
          });
        break;
      }

      case "watch-storage-change": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "thread-storage") watch.args.onChange();
        break;
      }

      case "watch-skills-change": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "skills")
          watch.args.onChange({
            kind: "injected-skills-changed",
            sourceType: "data-dir",
            changedPaths: message.changedPaths,
          });
        break;
      }

      case "watch-rescan": {
        const watch = rawWatches.get(message.watchId);

        if (watch?.kind === "path") watch.args.onRescanRequired();
        else if (watch?.kind === "workspace")
          watch.args.onChange({
            kind: "workspace-status-changed",
            environmentId: watch.args.environmentId,
            changedPaths: [watch.args.workspacePath],
            changeKinds: [
              "workspace-content-changed",
              "workspace-git-changed",
              "workspace-git-repository-created",
              "shared-git-refs-changed",
            ],
          });
        else if (watch?.kind === "skills")
          watch.args.onChange({
            kind: "injected-skills-changed",
            sourceType: "data-dir",
            changedPaths: [watch.args.dataDirSkillsRootPath],
          });
        break;
      }

      default: {
        const impossible: never = message;
        throw new Error(`Unsupported observer response: ${impossible}`);
      }
    }
  }

  function send(
    state: ChildState,
    command: WorkspaceObserverCommand,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Result> {
    if (activeOwner() !== state)
      return Promise.reject(new Error("Workspace observer is unavailable"));
    const id = ++nextId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          retire(
            state,
            new Error(
              `Workspace observer ${command.kind} timed out after ${timeoutMs}ms`,
            ),
          ),
        timeoutMs,
      );

      timer.unref?.();
      state.pending.set(id, { timer, resolve, reject });

      try {
        state.child.send({ ...command, id }, (error) => {
          if (error)
            retire(
              state,
              new Error("Workspace observer connection failed", {
                cause: error,
              }),
            );
        });
      } catch (error) {
        retire(
          state,
          new Error("Workspace observer connection failed", { cause: error }),
        );
      }
    });
  }

  function watchCommand(
    watchId: number,
    watch: RawWatch,
  ): WorkspaceObserverCommand {
    switch (watch.kind) {
      case "workspace":
        return {
          kind: "watch",
          watchId,
          watch: {
            kind: "workspace",
            environmentId: watch.args.environmentId,
            rootPath: watch.args.workspacePath,
          },
        };
      case "path":
        return {
          kind: "watch",
          watchId,
          watch: {
            kind: "path",
            rootPath: watch.args.rootPath,
            ignoredPaths: [...watch.args.ignoredPaths],
            ...(watch.args.shallow ? { shallow: true } : {}),
          },
        };
      case "thread-storage":
        return {
          kind: "watch",
          watchId,
          watch: {
            kind: "thread-storage",
            rootPath: watch.args.threadStoragePath,
          },
        };
      case "skills":
        return {
          kind: "watch",
          watchId,
          watch: { kind: "skills", rootPath: watch.args.dataDirSkillsRootPath },
        };
      default: {
        const impossible: never = watch;
        throw new Error(`Unsupported observer watch: ${impossible}`);
      }
    }
  }

  async function register(
    state: ChildState,
    watchId: number,
    watch: RawWatch,
  ): Promise<void> {
    if (state.rawWatches.has(watchId) || !rawWatches.has(watchId)) return;
    state.rawWatches.add(watchId);

    try {
      await send(state, watchCommand(watchId, watch));
    } catch (error) {
      if (
        activeOwner() !== state ||
        !(error instanceof Error) ||
        !isMissingWatchPath(error.message)
      )
        throw error;

      if (rawWatches.has(watchId)) rawError(watch, error.message);
    }
  }

  function ensure(): Promise<ChildState> {
    if (isClosedLifecycle(lifecycle))
      return Promise.reject(new Error("Workspace observer is closed"));

    if (lifecycle.kind === "starting") return lifecycle.promise;

    if (lifecycle.kind === "running") return Promise.resolve(lifecycle.state);

    if (lifecycle.kind === "recycling") {
      return Promise.reject(new Error("Workspace observer is unavailable"));
    }

    let recoveryAvailable = true;

    if (lifecycle.kind === "recovering") {
      clearTimeout(lifecycle.timer);
      recoveryAvailable = false;
    } else if (lifecycle.kind === "idle") {
      recoveryAvailable = lifecycle.recoveryAvailable;
    }

    const { child, entry } = forkManagedIpcChild({
      baseUrl: import.meta.url,
      candidates: OBSERVER_ENTRY_CANDIDATES,
      execArgv: ["--max-old-space-size=96"],
      missingMessage: "Workspace observer child entry is missing",
    });

    let resolveReady: () => void = () => undefined;
    let rejectReady: (error: Error) => void = () => undefined;

    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    const state: ChildState = {
      child,
      ready,
      readySettled: false,
      resolveReady,
      rejectReady,
      pending: new Map(),
      rawWatches: new Set(),
      readyTimer: setTimeout(
        () => retire(state, new Error("Workspace observer startup timed out")),
        entry.endsWith(".ts") ? SOURCE_START_TIMEOUT_MS : START_TIMEOUT_MS,
      ),
    };

    state.readyTimer.unref?.();
    child.on("message", (input: unknown) => handle(state, input));
    child.on("error", (error) => retire(state, error));
    child.on("exit", (code, signal) =>
      retire(state, new Error(`Workspace observer exited (${signal ?? code})`)),
    );

    const pending = (async () => {
      await ready;
      await send(state, {
        kind: "initialize",
        threadStorageRootPath: options.threadStorageRootPath ?? null,
        shellPath: options.shellEnv?.().PATH,
      });

      for (const [watchId, watch] of rawWatches)
        await register(state, watchId, watch);

      if (latestWatchSet !== null)
        await send(state, {
          kind: "replace",
          authoritative: true,
          watchSet: latestWatchSet,
          shellPath: options.shellEnv?.().PATH,
        });

      const settledLifecycle = currentLifecycle();

      if (
        settledLifecycle.kind === "starting" &&
        settledLifecycle.state === state
      ) {
        lifecycle = { kind: "running", state, recoveryAvailable: true };
      }

      return state;
    })().catch((error: unknown) => {
      const failure =
        error instanceof Error
          ? error
          : new Error("Workspace observer startup failed");

      retire(state, failure);
      throw failure;
    });

    lifecycle = {
      kind: "starting",
      state,
      promise: pending,
      recoveryAvailable,
    };

    return pending;
  }

  function startWatch(watch: RawWatch): () => Promise<void> {
    const id = ++nextId;
    rawWatches.set(id, watch);
    void ensure()
      .then((state) => register(state, id, watch))
      .catch((error: unknown) => {
        if (rawWatches.has(id))
          rawError(
            watch,
            error instanceof Error
              ? error.message
              : "Workspace observer watch failed",
          );
      });

    return async () => {
      if (!rawWatches.delete(id)) return;
      const state = activeOwner();

      if (state && state.rawWatches.delete(id))
        await send(
          state,
          { kind: "stop-watch", watchId: id },
          SHUTDOWN_TIMEOUT_MS,
        );
    };
  }

  async function replace(
    watchSet: HostDaemonWatchSet,
    authoritative: boolean,
  ): Promise<void> {
    if (
      authoritative ||
      latestWatchSet === null ||
      watchSet.generation > latestWatchSet.generation
    )
      latestWatchSet = watchSet;
    const state = await ensure();
    await send(state, {
      kind: "replace",
      authoritative,
      watchSet,
      shellPath: options.shellEnv?.().PATH,
    });
  }

  return {
    hostWatcher: {
      watchWorkspace: (args) => startWatch({ kind: "workspace", args }),
      watchPathRoot: (args) => startWatch({ kind: "path", args }),
      watchThreadStorage: (args) =>
        startWatch({ kind: "thread-storage", args }),
      watchDataDirSkillsRoot: (args) => startWatch({ kind: "skills", args }),
    },
    replaceWatchSet: (watchSet) => replace(watchSet, false),
    replaceAuthoritativeWatchSet: (watchSet) => replace(watchSet, true),
    workspaceWatchCount: () => workspaceWatches,
    threadStorageWatchTargetCount: () => threadStorageTargets,
    recycleIfOversized(maxRssBytes = DEFAULT_WORKSPACE_OBSERVER_MAX_RSS_BYTES) {
      if (
        lifecycle.kind !== "running" ||
        !lifecycle.state.readySettled ||
        lifecycle.state.pending.size > 0
      ) {
        return Promise.resolve(false);
      }

      const state = lifecycle.state;
      const priorRecovery = lifecycle.recoveryAvailable;
      const pid = state.child.pid;

      if (pid === undefined) {
        return Promise.resolve(false);
      }

      const readMemory = options.readProcessMemory ?? readProviderProcessMemory;

      const promise = (async () => {
        const memory = await readMemory([pid]);
        const rssBytes = memory.get(pid);
        const recyclingCheck = currentLifecycle();

        if (
          rssBytes === undefined ||
          rssBytes < maxRssBytes ||
          recyclingCheck.kind !== "recycling" ||
          recyclingCheck.state !== state ||
          state.pending.size > 0
        ) {
          if (
            recyclingCheck.kind === "recycling" &&
            recyclingCheck.state === state
          ) {
            lifecycle = {
              kind: "running",
              state,
              recoveryAvailable: priorRecovery,
            };
          }

          return false;
        }

        try {
          await send(state, { kind: "shutdown" }, SHUTDOWN_TIMEOUT_MS);
        } catch {
        } finally {
          retire(state, new Error("Workspace observer recycled for memory"));
        }

        if (
          !isClosedLifecycle(currentLifecycle()) &&
          (latestWatchSet !== null || rawWatches.size > 0)
        ) {
          await ensure();
        }

        options.logger.info?.(
          { pid, rssBytes, maxRssBytes },
          "Recycled oversized workspace observer child",
        );

        return true;
      })();

      lifecycle = { kind: "recycling", state, promise };

      return promise;
    },
    async shutdown() {
      if (isClosedLifecycle(lifecycle)) return;

      if (lifecycle.kind === "recovering") {
        clearTimeout(lifecycle.timer);
      }

      const state = activeOwner();
      rawWatches.clear();

      if (!state) {
        lifecycle = { kind: "disposed" };

        return;
      }

      lifecycle = { kind: "disposing", state };

      try {
        await send(state, { kind: "shutdown" }, SHUTDOWN_TIMEOUT_MS);
      } catch (error) {
        options.logger.warn(
          { err: error },
          "Workspace observer shutdown required termination",
        );
      } finally {
        lifecycle = { kind: "disposed" };
        cleanupChildState(state, new Error("Workspace observer is closed"));
      }
    },
  };
}
