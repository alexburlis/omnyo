import { registerCustomTheme } from "@pierre/diffs";
import {
  getOrCreateWorkerPoolSingleton,
  terminateWorkerPoolSingleton,
  type WorkerPoolManager,
} from "@pierre/diffs/worker";
import { registerResolvedCodeThemeFiles } from "./code-theme-registration";
import { createDiffWorker, getDiffWorkerPoolSize } from "./diff-worker-pool";
import {
  useSyncPierreWorkerPoolTheme,
  type CodeThemePair,
} from "./pierre-worker-pool-theme";

export const PIERRE_WORKER_POOL_AST_CACHE_SIZE = 24;

const WORKER_POOL_OPTIONS = {
  workerFactory: createDiffWorker,
  poolSize: getDiffWorkerPoolSize(),
  totalASTLRUCacheSize: PIERRE_WORKER_POOL_AST_CACHE_SIZE,
};

export function acquirePierreWorkerPool(
  theme: CodeThemePair,
): WorkerPoolManager {
  registerResolvedCodeThemeFiles(registerCustomTheme);

  return getOrCreateWorkerPoolSingleton({
    poolOptions: WORKER_POOL_OPTIONS,
    highlighterOptions: { theme },
  });
}

export function releasePierreWorkerPool(): void {
  terminateWorkerPoolSingleton();
}

export function PierreWorkerPoolThemeSync({
  pool,
  constructedTheme,
}: {
  pool: WorkerPoolManager;
  constructedTheme: CodeThemePair;
}) {
  useSyncPierreWorkerPoolTheme(pool, constructedTheme);

  return null;
}
