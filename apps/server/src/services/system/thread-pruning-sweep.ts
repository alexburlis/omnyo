import { performance } from "node:perf_hooks";
import {
  advanceThreadPruning,
  getNextThreadPruningPolicy,
  getDatabaseMaintenanceActivity,
  isDatabaseMaintenanceIdle,
  THREAD_PRUNING_POLICIES,
  type DbConnection,
} from "@omnyo/db";
import type { AppDeps } from "../../types.js";
import { purgeCompactedThreadHistories } from "../threads/history-compaction.js";

export interface ThreadPruningSweepLimits {
  elapsedBudgetMs: number;
  maxAdvances: number;
}

export const THREAD_PRUNING_SWEEP_LIMITS: ThreadPruningSweepLimits = {
  elapsedBudgetMs: 400,
  maxAdvances: 128,
};

export const THREAD_PRUNING_ADVANCE_TARGET_MS = 25;

export const THREAD_PRUNING_SWEEP_BATCH_SIZE = 256;

export const BUSY_THREAD_PRUNING_BATCH_SIZE = 32;

export const BUSY_THREAD_PRUNING_MAX_ADVANCES = 4;

const MIN_BATCH_SIZE = 16;

type ThreadPruningPolicy = (typeof THREAD_PRUNING_POLICIES)[number];

const batchSizesByConnection = new WeakMap<
  DbConnection,
  Map<ThreadPruningPolicy, number>
>();

export function nextThreadPruningBatchSize(
  current: number,
  scanned: number,
  elapsedMs: number,
): number {
  if (scanned === 0) return current;

  if (elapsedMs > THREAD_PRUNING_ADVANCE_TARGET_MS)
    return Math.max(
      MIN_BATCH_SIZE,
      Math.floor((scanned * THREAD_PRUNING_ADVANCE_TARGET_MS) / elapsedMs),
    );

  return Math.min(THREAD_PRUNING_SWEEP_BATCH_SIZE, Math.ceil(current * 1.25));
}

export async function runThreadPruningSweep(
  deps: Pick<AppDeps, "db" | "hub" | "logger">,
  limits: ThreadPruningSweepLimits,
): Promise<void> {
  const startedAt = performance.now();
  const completed = new Set<string>();
  const compactedThreadIds = new Set<string>();
  let advances = 0;
  let removed = 0;
  let scanned = 0;
  let removedBytes = 0;
  let maxAdvanceMs = 0;
  let reason = "budget";
  let sawBusy = false;
  let sweepError: unknown = null;
  let hasSweepError = false;

  const batchSizes =
    batchSizesByConnection.get(deps.db) ??
    new Map<ThreadPruningPolicy, number>();

  batchSizesByConnection.set(deps.db, batchSizes);

  try {
    while (
      advances < limits.maxAdvances &&
      performance.now() - startedAt < limits.elapsedBudgetMs &&
      completed.size < THREAD_PRUNING_POLICIES.length
    ) {
      const activity = getDatabaseMaintenanceActivity(deps.db);
      const busy = !isDatabaseMaintenanceIdle(activity);

      if (busy) {
        sawBusy = true;

        if (advances >= BUSY_THREAD_PRUNING_MAX_ADVANCES) {
          reason = "busy";
          break;
        }
      }

      const policy = getNextThreadPruningPolicy(
        deps.db,
        completed,
        "",
        busy ? { onlyIdleOrArchived: true } : undefined,
      );

      if (policy === null) {
        if (busy) {
          reason = "busy";
          deps.logger.debug(
            { activity, advances },
            "Thread pruning skipped while app work is active",
          );
        }

        break;
      }

      const currentBatchSize =
        batchSizes.get(policy) ?? THREAD_PRUNING_SWEEP_BATCH_SIZE;

      const batchSize = busy
        ? Math.min(currentBatchSize, BUSY_THREAD_PRUNING_BATCH_SIZE)
        : currentBatchSize;

      const advanceStartedAt = performance.now();

      const result = advanceThreadPruning(
        deps.db,
        policy,
        batchSize,
        busy ? { onlyIdleOrArchived: true } : undefined,
      );

      const advanceElapsedMs = performance.now() - advanceStartedAt;
      maxAdvanceMs = Math.max(maxAdvanceMs, advanceElapsedMs);

      if (!busy || advanceElapsedMs > THREAD_PRUNING_ADVANCE_TARGET_MS) {
        batchSizes.set(
          policy,
          nextThreadPruningBatchSize(
            busy ? batchSize : currentBatchSize,
            result.scanned,
            advanceElapsedMs,
          ),
        );
      }

      if (result.action === "skipped-active") {
        completed.add(policy);
        continue;
      }

      if (advanceElapsedMs >= 50)
        deps.logger.warn(
          { ...result, advanceElapsedMs, batchSize },
          "Slow thread pruning advance",
        );
      advances += 1;
      scanned += result.scanned;
      removed += result.removed;
      removedBytes += result.removedBytes;

      if (result.removed > 0 && result.threadId !== null)
        compactedThreadIds.add(result.threadId);
      deps.logger.debug(
        { ...result, advanceElapsedMs, batchSize },
        "Thread pruning policy advanced",
      );

      if (result.action === "cycle-complete") completed.add(policy);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    if (sawBusy) reason = "busy";
    else if (completed.size === THREAD_PRUNING_POLICIES.length)
      reason = "cycle-complete";
  } catch (error) {
    reason = "failed";
    sweepError = error;
    hasSweepError = true;
  }

  try {
    await purgeCompactedThreadHistories(
      deps,
      compactedThreadIds,
      "Pruned history cache cleanup failed",
    );
  } catch (error) {
    reason = "failed";

    if (!hasSweepError) {
      sweepError = error;
      hasSweepError = true;
    }
  } finally {
    deps.logger.debug(
      {
        advances,
        removed,
        scanned,
        removedBytes,
        maxAdvanceMs,
        reason,
        elapsedMs: performance.now() - startedAt,
      },
      "Thread pruning sweep finished",
    );
  }

  if (hasSweepError) {
    throw sweepError;
  }
}
