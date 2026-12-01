import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState } from "@omnyo/plugin-sdk/app";
import { useTasksRpc } from "./data.js";

const SIDEBAR_OPEN_TASK_COUNT_TTL_MS = 60_000;

const sidebarOpenTaskCountCache = new WeakMap<
  object,
  { count: number; fetchedAt: number }
>();

function readCachedSidebarOpenTaskCount(rpc: object): number | null {
  const entry = sidebarOpenTaskCountCache.get(rpc);

  if (!entry) return null;

  if (Date.now() - entry.fetchedAt >= SIDEBAR_OPEN_TASK_COUNT_TTL_MS) {
    sidebarOpenTaskCountCache.delete(rpc);

    return null;
  }

  return entry.count;
}

export function TasksSidebarAccessory() {
  const rpc = useTasksRpc();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const connectionState = useRealtimeConnectionState();

  const requestState = useRef({
    isMounted: true,
    isRunning: false,
    refreshQueued: false,
  });

  const [count, setCount] = useState<number | null>(() =>
    readCachedSidebarOpenTaskCount(rpc),
  );

  const refresh = useCallback(() => {
    const request = requestState.current;

    if (!request.isMounted) return;
    request.refreshQueued = true;

    if (request.isRunning) return;
    request.isRunning = true;

    void (async () => {
      try {
        while (request.isMounted && request.refreshQueued) {
          request.refreshQueued = false;

          try {
            const { openTaskCount } = await rpcRef.current.call(
              "sidebarOpenTaskCount",
            );

            sidebarOpenTaskCountCache.set(rpcRef.current, {
              count: openTaskCount,
              fetchedAt: Date.now(),
            });

            if (request.isMounted) setCount(openTaskCount);
          } catch {}
        }
      } finally {
        request.isRunning = false;
      }
    })();
  }, []);

  useEffect(() => {
    const request = requestState.current;
    request.isMounted = true;

    return () => {
      request.isMounted = false;
      request.refreshQueued = false;
    };
  }, []);

  useEffect(() => {
    if (connectionState !== "connected") return;

    const cached = readCachedSidebarOpenTaskCount(rpc);

    if (cached !== null) {
      setCount(cached);

      return;
    }

    refresh();
  }, [connectionState, refresh, rpc]);

  useRealtime("tasks:changed", refresh);
  useRealtime("projects:changed", refresh);

  return count === null || count === 0 ? null : (
    <span className="text-muted-foreground tabular-nums">{count}</span>
  );
}
