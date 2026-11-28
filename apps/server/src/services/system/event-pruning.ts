import { performance } from "node:perf_hooks";
import {
  getThread,
  listThreadRewriteEpochs,
  advanceThreadPruning,
} from "@omnyo/db";
import type { ThreadEventType } from "@omnyo/domain";
import { roundDurationMs } from "@omnyo/process-utils";
import { purgeCompactedThreadHistories } from "../threads/history-compaction.js";
import type { AppDeps } from "../../types.js";

type ThreadEventPruningMode = "active" | "archived" | "idle";

interface PruneThreadEventHistoryArgs {
  mode: ThreadEventPruningMode;
  threadId: string;
}

interface ThreadEventPruningResult {
  latestSequence: number;
  policy: string;
  scanned: number;
  totalRemoved: number;
}

interface MaybePruneActiveThreadEventHistoryArgs {
  latestPrunableSequence: number;
  threadId: string;
}

interface ActiveThreadPruneState {
  lastPrunedAt: number;
  lastPrunedSequence: number;
}

const ACTIVE_THREAD_EVENT_PRUNE_MIN_SEQUENCE_DELTA = 250;

const ACTIVE_THREAD_EVENT_PRUNE_MIN_INTERVAL_MS = 30_000;

const SLOW_THREAD_EVENT_PRUNE_LOG_THRESHOLD_MS = 50;

const SNAPSHOT_THREAD_EVENT_TYPES: readonly ThreadEventType[] = [
  "thread/contextWindowUsage/updated",
  "thread/tokenUsage/updated",
  "turn/diff/updated",
] as const;

const ACTIVE_PRUNE_TRIGGER_THREAD_EVENT_TYPES: readonly ThreadEventType[] = [
  ...SNAPSHOT_THREAD_EVENT_TYPES,
  "provider/rateLimits/updated",
  "item/backgroundTask/progress",
] as const;

const activePruneTriggerThreadEventTypeSet = new Set<ThreadEventType>(
  ACTIVE_PRUNE_TRIGGER_THREAD_EVENT_TYPES,
);

const activeThreadPruneStateByThreadId = new Map<
  string,
  ActiveThreadPruneState
>();

export function isActivePruneTriggerThreadEventType(
  eventType: ThreadEventType,
): boolean {
  return activePruneTriggerThreadEventTypeSet.has(eventType);
}

export function pruneThreadEventHistory(
  deps: Pick<AppDeps, "db">,
  args: PruneThreadEventHistoryArgs,
): ThreadEventPruningResult {
  const result = advanceThreadPruning(deps.db, { threadId: args.threadId });

  return {
    latestSequence: result.cursor.upperSequence,
    policy: result.policy,
    scanned: result.scanned,
    totalRemoved: result.removed,
  };
}

function readThreadRewriteEpochBestEffort(
  db: AppDeps["db"],
  threadId: string,
): string | null {
  try {
    return listThreadRewriteEpochs(db, [threadId]).get(threadId) ?? null;
  } catch {
    return null;
  }
}

export function pruneThreadEventHistoryBestEffort(
  deps: Pick<AppDeps, "db" | "logger" | "hub">,
  args: PruneThreadEventHistoryArgs,
): ThreadEventPruningResult | null {
  const startedAt = performance.now();
  const rewriteEpoch = readThreadRewriteEpochBestEffort(deps.db, args.threadId);

  try {
    const result = pruneThreadEventHistory(deps, args);

    const durationMs = performance.now() - startedAt;

    if (durationMs >= SLOW_THREAD_EVENT_PRUNE_LOG_THRESHOLD_MS) {
      deps.logger.warn(
        {
          durationMs: roundDurationMs(durationMs),
          latestSequence: result.latestSequence,
          mode: args.mode,
          threadId: args.threadId,
          totalRemoved: result.totalRemoved,
        },
        "Slow thread event pruning",
      );
    }

    return result;
  } catch (error) {
    deps.logger.warn(
      {
        durationMs: roundDurationMs(performance.now() - startedAt),
        mode: args.mode,
        threadId: args.threadId,
        err: error,
      },
      "Failed to prune thread event history",
    );

    return null;
  } finally {
    const nextRewriteEpoch = readThreadRewriteEpochBestEffort(
      deps.db,
      args.threadId,
    );

    if (nextRewriteEpoch !== rewriteEpoch) {
      void purgeCompactedThreadHistories(deps, new Set([args.threadId])).catch(
        (error) =>
          deps.logger.error(
            { error, threadId: args.threadId },
            "History cache invalidation failed",
          ),
      );
    }
  }
}

export function maybePruneActiveThreadEventHistory(
  deps: Pick<AppDeps, "db" | "logger" | "hub">,
  args: MaybePruneActiveThreadEventHistoryArgs,
): ThreadEventPruningResult | null {
  const lastState = activeThreadPruneStateByThreadId.get(args.threadId);
  const lastPrunedSequence = lastState?.lastPrunedSequence ?? 0;

  if (
    args.latestPrunableSequence - lastPrunedSequence <
    ACTIVE_THREAD_EVENT_PRUNE_MIN_SEQUENCE_DELTA
  ) {
    return null;
  }

  const eligibilityCheckedAt = Date.now();
  const lastPrunedAt = lastState?.lastPrunedAt ?? 0;

  if (
    eligibilityCheckedAt - lastPrunedAt <
    ACTIVE_THREAD_EVENT_PRUNE_MIN_INTERVAL_MS
  ) {
    return null;
  }

  const thread = getThread(deps.db, args.threadId);

  if (
    !thread ||
    (thread.status !== "active" && thread.status !== "idle") ||
    thread.archivedAt !== null
  ) {
    return null;
  }

  const now = Date.now();

  activeThreadPruneStateByThreadId.set(args.threadId, {
    lastPrunedAt: now,
    lastPrunedSequence: args.latestPrunableSequence,
  });

  return pruneThreadEventHistoryBestEffort(deps, {
    mode: thread.status === "active" ? "active" : "idle",
    threadId: args.threadId,
  });
}

export function resetActiveThreadEventPruningState(threadId: string): void {
  activeThreadPruneStateByThreadId.delete(threadId);
}
