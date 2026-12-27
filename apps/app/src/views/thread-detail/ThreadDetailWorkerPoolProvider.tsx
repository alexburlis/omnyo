import type { WorkerPoolManager } from "@pierre/diffs/worker";
import {
  useCallback,
  useEffect,
  useMemo,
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

  const request = useCallback(() => {
    setRequested(true);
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
    if (loaded === null || typeof document === "undefined") return;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const syncVisibility = () => {
      if (document.hidden) {
        if (idleTimer === null) {
          idleTimer = setTimeout(() => {
            idleTimer = null;
            setLoaded(null);
            setInitializedPool(null);
            setRequested(false);
          }, 60_000);
        }
      } else {
        clearTimer();
      }
    };

    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);

    return () => {
      clearTimer();
      document.removeEventListener("visibilitychange", syncVisibility);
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
