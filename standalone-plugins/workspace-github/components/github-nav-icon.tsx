import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { assertNever } from "../assert-never.js";
import type { githubRpcContract } from "../server.js";

type Counts = PluginRpcResult<(typeof githubRpcContract)["counts"]>;

type NavCountsState =
  | { kind: "loading" }
  | { kind: "awaiting_sync" }
  | { kind: "ready"; counts: Counts }
  | { kind: "failed" };

let navCountsState: NavCountsState = { kind: "loading" };

let navCountsSequence = 0;

const listeners = new Set<() => void>();

const readSnapshot = () => navCountsState;

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

function publish(next: NavCountsState): void {
  navCountsState = next;

  for (const listener of listeners) listener();
}

function resetCountsStore(): void {
  navCountsSequence += 1;
  publish({ kind: "loading" });
}

function invalidateCountsRequests(): void {
  navCountsSequence += 1;
}

function beginCountsRequest(): number {
  navCountsSequence += 1;

  return navCountsSequence;
}

function resolveCountsRequest(sequence: number, counts: Counts, connected: boolean): void {
  if (sequence !== navCountsSequence) return;

  if (counts.lastSyncedAt === null) {
    publish({ kind: "awaiting_sync" });

    return;
  }

  publish({
    kind: "ready",
    counts: {
      ...counts,
      stale: counts.stale || !connected,
    },
  });
}

function failCountsRequest(sequence: number): void {
  if (sequence !== navCountsSequence) return;
  publish({ kind: "failed" });
}

function markCountsDisconnected(): void {
  if (navCountsState.kind === "ready" && !navCountsState.counts.stale) {
    publish({
      kind: "ready",
      counts: { ...navCountsState.counts, stale: true },
    });
  }
}

function countLabel(state: NavCountsState): string {
  switch (state.kind) {
    case "loading":
    case "awaiting_sync":
      return "GitHub counts unavailable until the first sync";
    case "failed":
      return "GitHub counts unavailable; open GitHub to check sync status";
    case "ready":
      return `${state.counts.prs} open pull requests · ${state.counts.issues} open issues${state.counts.needsReview === null ? " · review requests unavailable" : ` · ${state.counts.needsReview} need your review`}${state.counts.stale ? " · may be out of date" : ""}`;
    default:
      return assertNever(state);
  }
}

export function GithubNavCounts() {
  const rpc = useRpc<typeof githubRpcContract>();
  const connection = useRealtimeConnectionState();
  const currentConnection = useRef(connection);
  currentConnection.current = connection;
  const previousConnection = useRef(connection);
  const refresh = useRef<(() => void) | null>(null);
  const state = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);

  useEffect(() => {
    let disposed = false;

    refresh.current = () => {
      const request = beginCountsRequest();
      rpc.call("counts", null).then(
        (counts) => {
          if (!disposed) {
            resolveCountsRequest(request, counts, currentConnection.current === "connected");
          }
        },
        () => {
          if (!disposed) failCountsRequest(request);
        },
      );
    };

    resetCountsStore();
    refresh.current();

    return () => {
      disposed = true;
      invalidateCountsRequests();
      refresh.current = null;
    };
  }, [rpc]);

  useRealtime("data-changed", () => refresh.current?.());
  useEffect(() => {
    if (connection === "connected" && previousConnection.current !== "connected")
      refresh.current?.();
    else if (connection !== "connected") markCountsDisconnected();
    previousConnection.current = connection;
  }, [connection]);

  return (
    <span className="sr-only" role="status" aria-live="polite">
      {countLabel(state)}
    </span>
  );
}

export function useGithubNavBadge(): ExperimentalPluginNavPanelBadge {
  const state = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  const label = countLabel(state);

  if (state.kind !== "ready") return { tone: "info", stale: true, label };
  const waiting = state.counts.needsReview ?? 0;

  return {
    count: waiting > 0 ? waiting : state.counts.prs + state.counts.issues,
    tone: waiting > 0 ? "attention" : "info",
    stale: state.counts.stale,
    label,
  };
}
