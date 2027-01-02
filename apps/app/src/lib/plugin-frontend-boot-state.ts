import { useSyncExternalStore } from "react";
import {
  boundedFrontendRead,
  identifyPluginError,
} from "./plugin-request-error";
import type { PluginRequestError } from "@omnyo/plugin-sdk";

let activeFrontendIds: ReadonlySet<string> = new Set();

export function setPluginFrontendActiveIds(ids: ReadonlySet<string>): void {
  if (setsEqual(activeFrontendIds, ids)) return;
  activeFrontendIds = new Set(ids);
  notify();
}

export function usePluginFrontendActive(pluginId: string): boolean {
  return useSyncExternalStore(subscribe, () => activeFrontendIds.has(pluginId));
}

let frontendErrors: ReadonlyMap<string, PluginRequestError> = new Map();

export function setPluginFrontendErrors(
  errors: ReadonlyMap<string, PluginRequestError>,
): void {
  if (phase instanceof StartupDelay) {
    phase = "complete";
    settledOnce = true;
  }

  frontendErrors = errors;
  notify();
}

export function usePluginFrontendError(
  pluginId: string,
): PluginRequestError | null {
  return useSyncExternalStore(
    subscribe,
    () => frontendErrors.get(pluginId) ?? frontendErrors.get("*") ?? null,
  );
}

class StartupDelay extends Error {
  constructor(
    message: string,
    readonly recover: () => void,
  ) {
    super(message);
  }
}

type PluginFrontendBootPhase = "idle" | "booting" | StartupDelay | "complete";

export interface PluginFrontendDiscoverySnapshot {
  readonly inventoryLoaded: boolean;
  readonly startingPluginIds: ReadonlySet<string>;
  readonly pendingEagerPluginIds: ReadonlySet<string>;
}

let phase: PluginFrontendBootPhase = "idle";

let settleFloorReached = false;

let serverPluginsStarting = false;

let reconcilePending = false;

let loadFailed = false;

let settledOnce = false;

let loadingDeadlineReached = false;

let inventoryLoaded = false;

let initialThreadListResolved = false;

let startingPluginIds: ReadonlySet<string> = new Set();

const pendingTokensByPluginId = new Map<string, Set<symbol>>();

let discoverySnapshot: PluginFrontendDiscoverySnapshot = Object.freeze({
  inventoryLoaded: false,
  startingPluginIds: new Set<string>(),
  pendingEagerPluginIds: new Set<string>(),
});

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function setsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;

  for (const value of left) {
    if (!right.has(value)) return false;
  }

  return true;
}

function rebuildDiscoverySnapshot(): boolean {
  const nextPending = new Set(pendingTokensByPluginId.keys());

  if (
    discoverySnapshot.inventoryLoaded === inventoryLoaded &&
    setsEqual(discoverySnapshot.startingPluginIds, startingPluginIds) &&
    setsEqual(discoverySnapshot.pendingEagerPluginIds, nextPending)
  ) {
    return false;
  }

  discoverySnapshot = Object.freeze({
    inventoryLoaded,
    startingPluginIds: new Set(startingPluginIds),
    pendingEagerPluginIds: nextPending,
  });

  return true;
}

export function isPluginFrontendDiscovering(): boolean {
  return (
    (phase === "booting" || phase instanceof StartupDelay) && !inventoryLoaded
  );
}

export function usePluginFrontendDiscovering(pluginId: string): boolean {
  const getSnapshot = () =>
    isPluginFrontendDiscovering() ||
    discoverySnapshot.pendingEagerPluginIds.has(pluginId);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export const PLUGIN_STARTUP_READ_DEADLINE_MS = 15_000;

export function usePluginFrontendLoadStatus() {
  return useSyncExternalStore(subscribe, () =>
    loadFailed ? "failed" : phase === "complete" ? "ready" : "pending",
  );
}

export function usePluginFrontendStartupDelayed(): boolean {
  return useSyncExternalStore(subscribe, () => phase instanceof StartupDelay);
}

export function readPluginStartup<T>(
  request: Promise<T>,
  operation: string,
  deadlineMs: number,
  resume: () => void,
  resumeFailure?: (cause: unknown) => boolean,
): Promise<T> {
  return boundedFrontendRead(request, operation, deadlineMs, (message) => {
    const delay = new StartupDelay(message, () => {
      void boundedFrontendRead(
        request,
        operation + " recovery",
        deadlineMs,
      ).then(
        () => {
          if (phase === delay) resume();
        },
        (cause: unknown) => {
          if (phase !== delay || resumeFailure?.(cause)) return;
          handlePluginFrontendBootError(cause);
          markPluginFrontendsSettled();
        },
      );
    });

    return delay;
  });
}

export function handlePluginFrontendBootError(error: unknown): void {
  if (error instanceof StartupDelay) {
    if (phase === error) return;
    phase = error;
    error.recover();
    notify();

    return;
  }

  const failure = identifyPluginError("plugins", "frontend", error, "frontend");
  loadFailed = true;
  setPluginFrontendErrors(new Map([["*", failure]]));
  console.warn(`plugin frontend boot failed: ${failure.message}`);
}

export function markPluginFrontendBootStarted(): void {
  if (
    phase !== "idle" &&
    !(phase instanceof StartupDelay) &&
    !(phase === "complete" && loadFailed)
  )
    return;
  phase = "booting";
  loadFailed = false;

  if (frontendErrors.has("*")) {
    const next = new Map(frontendErrors);
    next.delete("*");
    frontendErrors = next;
  }

  notify();
}

export function markPluginFrontendsSettled(): void {
  if (phase instanceof StartupDelay || (phase === "complete" && settledOnce))
    return;
  phase = "complete";
  settledOnce = true;
  notify();
}

export function markPluginFrontendSettleFloorReached(): void {
  if (settleFloorReached) return;
  settleFloorReached = true;
  notify();
}

export function markPluginFrontendLoadingDeadlineReached(): void {
  if (loadingDeadlineReached) return;
  loadingDeadlineReached = true;
  notify();
}

export function setPluginFrontendLoadFailed(failed: boolean): void {
  if (loadFailed === failed) return;
  loadFailed = failed;
  notify();
}

export function setServerPluginsStarting(starting: boolean): void {
  let changed = false;

  if (serverPluginsStarting !== starting) {
    serverPluginsStarting = starting;
    changed = true;
  }

  if (!starting && startingPluginIds.size > 0) {
    startingPluginIds = new Set();

    if (rebuildDiscoverySnapshot()) changed = true;
  }

  if (changed) notify();
}

export function setPluginFrontendReconcilePending(pending: boolean): void {
  if (reconcilePending === pending) return;
  reconcilePending = pending;
  notify();
}

export function beginPluginFrontendDiscoveryPass(args: {
  passToken: symbol;
  startingPluginIds: ReadonlySet<string>;
  pendingEagerPluginIds: ReadonlySet<string>;
}): void {
  let changed = false;
  inventoryLoaded = true;
  const nextStarting = new Set(args.startingPluginIds);

  if (!setsEqual(startingPluginIds, nextStarting)) {
    startingPluginIds = nextStarting;
  }

  const nextServerStarting = nextStarting.size > 0;

  if (serverPluginsStarting !== nextServerStarting) {
    serverPluginsStarting = nextServerStarting;
    changed = true;
  }

  for (const pluginId of args.pendingEagerPluginIds) {
    let tokens = pendingTokensByPluginId.get(pluginId);

    if (tokens === undefined) {
      tokens = new Set();
      pendingTokensByPluginId.set(pluginId, tokens);
    }

    tokens.add(args.passToken);
  }

  if (rebuildDiscoverySnapshot()) changed = true;

  if (changed) notify();
}

export function settlePluginFrontendDiscoveryPlugin(
  passToken: symbol,
  pluginId: string,
): void {
  const tokens = pendingTokensByPluginId.get(pluginId);

  if (tokens === undefined || !tokens.delete(passToken)) return;

  if (tokens.size === 0) {
    pendingTokensByPluginId.delete(pluginId);
  }

  if (rebuildDiscoverySnapshot()) notify();
}

export function finishPluginFrontendDiscoveryPass(passToken: symbol): void {
  let removed = false;

  for (const [pluginId, tokens] of [...pendingTokensByPluginId]) {
    if (!tokens.delete(passToken)) continue;
    removed = true;

    if (tokens.size === 0) {
      pendingTokensByPluginId.delete(pluginId);
    }
  }

  if (removed && rebuildDiscoverySnapshot()) notify();
}

export function clearPluginFrontendDiscoveryOnAuthError(): void {
  let changed = false;
  inventoryLoaded = true;
  startingPluginIds = new Set();

  if (serverPluginsStarting) {
    serverPluginsStarting = false;
    changed = true;
  }

  if (rebuildDiscoverySnapshot()) changed = true;

  if (changed) notify();
}

export function markInitialThreadListResolved(): void {
  if (initialThreadListResolved) return;
  initialThreadListResolved = true;
  notify();
}

export function getInitialThreadListResolved(): boolean {
  return initialThreadListResolved;
}

export function useInitialThreadListResolved(): boolean {
  return useSyncExternalStore(
    subscribe,
    getInitialThreadListResolved,
    getInitialThreadListResolved,
  );
}

export function getPluginFrontendDiscoverySnapshot(): PluginFrontendDiscoverySnapshot {
  return discoverySnapshot;
}

export function usePluginFrontendDiscovery(): PluginFrontendDiscoverySnapshot {
  return useSyncExternalStore(
    subscribe,
    getPluginFrontendDiscoverySnapshot,
    getPluginFrontendDiscoverySnapshot,
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function getSettledSnapshot(): boolean {
  return (
    !serverPluginsStarting &&
    !reconcilePending &&
    (phase === "complete" || (phase === "idle" && settleFloorReached))
  );
}

function getBootCompleteSnapshot(): boolean {
  return phase === "complete" && !serverPluginsStarting && !reconcilePending;
}

export function usePluginFrontendsSettled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSettledSnapshot,
    getSettledSnapshot,
  );
}

export function usePluginFrontendBootComplete(): boolean {
  return useSyncExternalStore(
    subscribe,
    getBootCompleteSnapshot,
    getBootCompleteSnapshot,
  );
}

function getSettledOnceSnapshot(): boolean {
  return settledOnce;
}

export function usePluginFrontendsSettledOnce(): boolean {
  return useSyncExternalStore(
    subscribe,
    getSettledOnceSnapshot,
    getSettledOnceSnapshot,
  );
}

function getLoadingDeadlineReachedSnapshot(): boolean {
  return loadingDeadlineReached;
}

export function usePluginFrontendLoadingDeadlineReached(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLoadingDeadlineReachedSnapshot,
    getLoadingDeadlineReachedSnapshot,
  );
}

function getLoadFailedSnapshot(): boolean {
  return loadFailed;
}

export function usePluginFrontendLoadFailed(): boolean {
  return useSyncExternalStore(
    subscribe,
    getLoadFailedSnapshot,
    getLoadFailedSnapshot,
  );
}

export function resetPluginFrontendBootStateForTest(): void {
  frontendErrors = new Map();
  activeFrontendIds = new Set();
  phase = "idle";
  settleFloorReached = false;
  serverPluginsStarting = false;
  reconcilePending = false;
  loadFailed = false;
  settledOnce = false;
  loadingDeadlineReached = false;
  inventoryLoaded = false;
  initialThreadListResolved = false;
  startingPluginIds = new Set();
  pendingTokensByPluginId.clear();
  rebuildDiscoverySnapshot();
}
