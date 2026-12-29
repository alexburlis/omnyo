import type { WorkerPoolManager, WorkerStats } from "@pierre/diffs/worker";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useResolvedCodeThemePair } from "@/lib/code-theme";
import {
  PierreWorkerPoolGateContext,
  type PierreWorkerPoolGate,
} from "@/lib/pierre-worker-pool-gate";
import { createRetryingModuleLoader } from "@/lib/plugin-frontend-lazy";

type PierreWorkerPoolModule = typeof import("@/lib/pierre-worker-pool");

const loadPierreWorkerPool = createRetryingModuleLoader<PierreWorkerPoolModule>(
  () => import("@/lib/pierre-worker-pool"),
);

export const PIERRE_WORKER_POOL_HIDDEN_RELEASE_MS = 60_000;

export const PIERRE_WORKER_POOL_IDLE_RELEASE_MS = 3 * 60_000;

function isWorkerPoolIdle(stats: WorkerStats): boolean {
  return (
    stats.themeSubscribers === 0 &&
    stats.busyWorkers === 0 &&
    stats.queuedTasks === 0 &&
    stats.activeTasks === 0
  );
}

interface LoadedPool {
  module: PierreWorkerPoolModule;
  pool: WorkerPoolManager;
  constructedTheme: { dark: string; light: string };
}

export function ThreadDetailWorkerPoolProvider({
  children,
}: {
  children: ReactNode;
}) {
  const canUseWorkers = typeof Worker !== "undefined";
  const theme = useResolvedCodeThemePair();
  const [requested, setRequested] = useState(false);
  const [loaded, setLoaded] = useState<LoadedPool | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const [initializedPool, setInitializedPool] =
    useState<WorkerPoolManager | null>(null);

  const resetIdleTimerRef = useRef<(() => void) | null>(null);

  const request = useCallback(() => {
    setRequested(true);
    resetIdleTimerRef.current?.();
  }, []);

  useEffect(() => {
    if (!requested || !canUseWorkers) return;
    let cancelled = false;
    void loadPierreWorkerPool().then(
      (module) => {
        if (cancelled) return;
        setLoaded((current) => {
          if (current !== null) return current;

          return {
            module,
            pool: module.acquirePierreWorkerPool(theme),
            constructedTheme: theme,
          };
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        console.warn(
          `diff worker pool load failed; diffs highlight on the main thread: ${error instanceof Error ? error.message : String(error)}`,
        );
        setLoadFailed(true);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [canUseWorkers, requested, theme]);

  useEffect(() => {
    if (loaded === null) return;
    let cancelled = false;

    const markInitialized = () => {
      if (!cancelled) setInitializedPool(loaded.pool);
    };

    void loaded.pool.initialize().then(markInitialized, markInitialized);

    return () => {
      cancelled = true;
      loaded.module.releasePierreWorkerPool();
    };
  }, [loaded]);

  useEffect(() => {
    if (loaded === null) return;
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const releasePool = () => {
      setLoaded(null);
      setInitializedPool(null);
      setRequested(false);
    };

    const clearHiddenTimer = () => {
      if (hiddenTimer !== null) {
        clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
    };

    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const scheduleIdleTimer = () => {
      if (idleTimer !== null) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;

        if (isWorkerPoolIdle(loaded.pool.getStats())) {
          releasePool();
        }
      }, PIERRE_WORKER_POOL_IDLE_RELEASE_MS);
    };

    const syncIdle = (stats: WorkerStats) => {
      if (isWorkerPoolIdle(stats)) {
        scheduleIdleTimer();
      } else {
        clearIdleTimer();
      }
    };

    resetIdleTimerRef.current = () => {
      clearIdleTimer();

      if (isWorkerPoolIdle(loaded.pool.getStats())) {
        scheduleIdleTimer();
      }
    };

    syncIdle(loaded.pool.getStats());
    const unsubscribeStats = loaded.pool.subscribeToStatChanges(syncIdle);

    const hasDocument = typeof document !== "undefined";

    const syncVisibility = () => {
      if (!hasDocument) return;

      if (document.hidden) {
        if (hiddenTimer === null) {
          hiddenTimer = setTimeout(() => {
            hiddenTimer = null;
            releasePool();
          }, PIERRE_WORKER_POOL_HIDDEN_RELEASE_MS);
        }
      } else {
        clearHiddenTimer();
      }
    };

    if (hasDocument) {
      syncVisibility();
      document.addEventListener("visibilitychange", syncVisibility);
    }

    return () => {
      resetIdleTimerRef.current = null;
      clearHiddenTimer();
      clearIdleTimer();
      unsubscribeStats();

      if (hasDocument) {
        document.removeEventListener("visibilitychange", syncVisibility);
      }
    };
  }, [loaded]);

  const ready =
    !canUseWorkers ||
    loadFailed ||
    (loaded !== null && initializedPool === loaded.pool);

  const pool = loaded?.pool;

  const gate = useMemo<PierreWorkerPoolGate>(
    () => ({ ready, pool, request }),
    [pool, ready, request],
  );

  return (
    <PierreWorkerPoolGateContext.Provider value={gate}>
      {children}
      {loaded === null ? null : (
        <loaded.module.PierreWorkerPoolThemeSync
          pool={loaded.pool}
          constructedTheme={loaded.constructedTheme}
        />
      )}
    </PierreWorkerPoolGateContext.Provider>
  );
}
