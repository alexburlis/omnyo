import { runEventSourcePoll } from "../inbox/event-source-runner.js";
import { runInboxSweep } from "../inbox/sweep.js";
import { performance } from "node:perf_hooks";
import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import {
  runThreadPruningSweep,
  THREAD_PRUNING_SWEEP_LIMITS,
  type ThreadPruningSweepLimits,
} from "./thread-pruning-sweep.js";
import {
  PROJECT_ATTACHMENT_BACKFILL_LIMITS,
  runProjectAttachmentBackfill,
  runProjectAttachmentPrune,
} from "../projects/attachment-maintenance.js";
import { sweepProviderLifecycles } from "../environments/environment-engine.js";
import {
  runThreadStorageOrphanSweep,
  THREAD_STORAGE_ORPHAN_SWEEP_CADENCE_MS,
} from "../threads/thread-storage-orphans.js";
import { and, eq, isNull, inArray, sql } from "drizzle-orm";
import { sweepMachineLifecycles } from "../machines/provider-orchestration.js";
import {
  DATA_DIR_RETENTION_SWEEP_CADENCE_MS,
  runDataDirRetentionSweep,
} from "./data-dir-retention.js";
import {
  ARCHIVED_EVENT_OUTPUT_RETENTION_MS,
  backfillRetainedEventOutputStatsBatch,
  CLOSED_SESSION_ROW_RETENTION_MS,
  DATABASE_INCREMENTAL_VACUUM_MAX_PAGES,
  DATABASE_INCREMENTAL_VACUUM_MIN_FREELIST_PAGES,
  DEFAULT_CLOSED_SESSION_PRUNE_BATCH_SIZE,
  DEFAULT_RETAINED_EVENT_OUTPUTS_MAX_BYTES,
  deleteArchivedRetainedEventOutputs,
  deleteExpiredRetainedEventOutputs,
  deleteRetainedEventOutputsOverByteCap,
  dropDeferredLegacyTables,
  getDatabaseAutoVacuumMode,
  getDatabaseFreelistStats,
  getDatabaseMaintenanceActivity,
  getEnvironment,
  isDatabaseMaintenanceIdle,
  listArchivedThreadsPendingTeardown,
  listDeferredLegacyTables,
  migrateNextCompletedEventItemOutput,
  migrateNextLegacyImageGenerationOutput,
  environments,
  pruneClosedSessions,
  readRetainedEventOutputsStats,
  RETAINED_EVENT_OUTPUT_STATS_BACKFILL_BATCH_SIZE,
  RETAINED_EVENT_OUTPUT_TARGETS,
  runIncrementalVacuum,
  shouldRunIncrementalVacuum,
  threads,
  DEFAULT_COMPLETED_EVENT_OUTPUT_MIGRATION_SCAN_LIMIT,
  DEFAULT_LEGACY_IMAGE_GENERATION_MIGRATION_SCAN_LIMIT,
  type DbConnection,
} from "@omnyo/db";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { advanceEnvironmentProvisioning } from "../environments/environment-engine.js";
import {
  advanceProjectDeletion,
  listProjectsPendingDeletion,
} from "../projects/project-deletion.js";
import {
  finalizeStoppedThread,
  hasLiveThreadStartInFlight,
  requestThreadStopForCurrentState,
  requestThreadStorageDeletion,
  prunePendingDeletedContent,
  stopRunsWhoseTurnNeverStarted,
} from "../threads/thread-lifecycle.js";
import {
  archiveUndoGraceKeepsTerminals,
  archiveUndoGraceKeepsTurnRunning,
} from "../threads/archive-undo-grace.js";
import { advanceThreadProvisioning } from "../threads/thread-provisioning.js";
import {
  runQueuedMessageDispatch,
  type QueueWaitPluginDirectory,
} from "../threads/queued-message-dispatch.js";
import { releaseOrphanedQueuedMessageDispatchClaims } from "../threads/queued-messages.js";
import { recoverServerStartupThreads } from "../threads/auto-recovery.js";
import { runAutoReturnOverflowCopiesSweep } from "../threads/temporary-copy-return.js";
import { runEventLoopWork, runEventLoopWorkSync } from "./event-loop-work.js";
import { purgeCompactedThreadHistories } from "../threads/history-compaction.js";
import { createAutoCompactionSweep } from "../threads/auto-compaction.js";

type DatabaseMaintenanceSweepDeps = Pick<AppDeps, "db" | "logger">;

interface PluginScheduleSweeper {
  sweepDueSchedules(now: number): Promise<void>;
}

type PeriodicSweepDeps = LoggedPendingInteractionWorkSessionDeps & {
  pluginSchedules: PluginScheduleSweeper;

  plugins: QueueWaitPluginDirectory;
};

const DATABASE_MAINTENANCE_CHECK_INTERVAL_MS = 60 * 60_000;

const DATABASE_INCREMENTAL_VACUUM_CHUNK_PAGES = 64;

const DELETED_THREAD_HISTORY_PURGE_BUDGET_MS = 200;

const DELETED_THREAD_MAX_ATTEMPTS = 64;

const SWEEP_TURN_BUDGET_MS = 10;

function createSweepCheckpoint() {
  let startedAt = performance.now();

  return () => {
    if (performance.now() - startedAt < SWEEP_TURN_BUDGET_MS) return;

    return nextEventLoopTurn().then(() => {
      startedAt = performance.now();
    });
  };
}

interface DeletedThreadKey {
  deletedAt: number;
  rowId: number;
}

interface DeletedThreadCandidate extends DeletedThreadKey {
  id: string;
  environmentId: string | null;
  storageDeletedAt: number | null;
}

const deletedThreadCursors = new WeakMap<
  DbConnection,
  { after: DeletedThreadKey; through: DeletedThreadKey }
>();

const COMPLETED_EVENT_OUTPUT_MIGRATION_MAX_ADVANCES_PER_SWEEP = 64;

const RETAINED_EVENT_OUTPUT_EXPIRY_MAX_ADVANCES_PER_SWEEP = 256;

const RETAINED_EVENT_OUTPUT_EXPIRY_ELAPSED_BUDGET_MS = 250;

const RETAINED_EVENT_OUTPUT_EXPIRY_BATCH_SIZE = 1;

const RETENTION_TRANSACTION_MAX_ADVANCES = 8;

const RETENTION_TRANSACTION_MAX_BYTES = 256 * 1024;

const RETENTION_TRANSACTION_BUDGET_MS = 5;

interface RetentionAdvance {
  bytes: number;
  complete: boolean;
  threadIds: readonly string[];
  yield?: boolean;
}

function runRetentionBatch(
  db: DbConnection,
  maxAdvances: number,
  advance: () => RetentionAdvance,
) {
  const startedAt = performance.now();

  return db.transaction(
    () => {
      const threadIds = new Set<string>();
      let advances = 0;
      let bytes = 0;
      let complete = false;

      while (
        advances < Math.min(maxAdvances, RETENTION_TRANSACTION_MAX_ADVANCES)
      ) {
        const result = advance();
        advances += 1;
        bytes += result.bytes;
        complete = result.complete;

        for (const threadId of result.threadIds) threadIds.add(threadId);

        if (
          complete ||
          result.yield === true ||
          bytes >= RETENTION_TRANSACTION_MAX_BYTES ||
          performance.now() - startedAt >= RETENTION_TRANSACTION_BUDGET_MS
        )
          break;
      }

      return { advances, complete, threadIds };
    },
    { behavior: "immediate" },
  );
}

const INBOX_EVENT_SOURCE_SWEEP_CADENCE_MS = 10_000;

const AUTO_COMPACTION_SWEEP_CADENCE_MS = 60_000;

const autoCompactionSweep = createAutoCompactionSweep();

type PeriodicSweepJobCategory =
  | "retention"
  | "durable-intent-retry"
  | "orphan-cleanup"
  | "maintenance"
  | "scheduler";

export interface PeriodicSweepJob {
  cadenceMs: number;
  category: PeriodicSweepJobCategory;
  isolation?: "local" | "remote";
  name: string;
  run(deps: PeriodicSweepDeps, now: number): Promise<void> | void;
}

interface PeriodicSweepJobState {
  lastStartedAt: number;
  running: boolean;
}

type PeriodicSweepJobList = readonly PeriodicSweepJob[];

const periodicSweepJobStatesByDb = new WeakMap<
  DbConnection,
  Map<string, PeriodicSweepJobState>
>();

function getPeriodicSweepJobState(
  db: DbConnection,
  job: PeriodicSweepJob,
): PeriodicSweepJobState {
  let states = periodicSweepJobStatesByDb.get(db);

  if (!states) {
    states = new Map();
    periodicSweepJobStatesByDb.set(db, states);
  }

  const existing = states.get(job.name);

  if (existing) {
    return existing;
  }

  const created: PeriodicSweepJobState = {
    lastStartedAt: 0,
    running: false,
  };

  states.set(job.name, created);

  return created;
}

async function runPeriodicSweepJob(
  deps: PeriodicSweepDeps,
  job: PeriodicSweepJob,
  now: number,
): Promise<void> {
  const state = getPeriodicSweepJobState(deps.db, job);

  if (state.running) {
    deps.logger.debug(
      { sweepJob: job.name, sweepJobCategory: job.category },
      "Periodic sweep job skipped while already running",
    );

    return;
  }

  if (job.cadenceMs > 0 && now - state.lastStartedAt < job.cadenceMs) {
    return;
  }

  state.lastStartedAt = now;
  state.running = true;

  try {
    await runEventLoopWork(`sweep:${job.name}`, () => job.run(deps, now));
  } catch (error) {
    deps.logger.error(
      {
        err: error,
        sweepJob: job.name,
        sweepJobCategory: job.category,
      },
      "Periodic sweep job failed",
    );
  } finally {
    state.running = false;
  }
}

export async function runPeriodicSweepJobs(
  deps: PeriodicSweepDeps,
  jobs: PeriodicSweepJobList,
  now: number,
): Promise<void> {
  const localJobs: PeriodicSweepJob[] = [];
  const remoteJobs: PeriodicSweepJob[] = [];

  for (const job of jobs) {
    if (job.isolation === "remote") {
      remoteJobs.push(job);
    } else {
      localJobs.push(job);
    }
  }

  const checkpoint = createSweepCheckpoint();

  const runLane = async (lane: PeriodicSweepJobList): Promise<void> => {
    const pending: Promise<void>[] = [];

    for (const job of lane) {
      const pause = checkpoint();

      if (pause) await pause;

      if (isServerMoveFrozen(deps.db)) break;

      const task = runPeriodicSweepJob(deps, job, now);

      if (job.isolation === "remote") pending.push(task);
      else await task;
    }

    await Promise.all(pending);
  };

  await Promise.all([runLane(localJobs), runLane(remoteJobs)]);
}

async function runChunkedIncrementalVacuum(
  db: DatabaseMaintenanceSweepDeps["db"],
): Promise<ReturnType<typeof runIncrementalVacuum>> {
  let first: ReturnType<typeof runIncrementalVacuum> | null = null;
  let last: ReturnType<typeof runIncrementalVacuum> | null = null;

  for (
    let vacuumedPages = 0;
    vacuumedPages < DATABASE_INCREMENTAL_VACUUM_MAX_PAGES;
    vacuumedPages += DATABASE_INCREMENTAL_VACUUM_CHUNK_PAGES
  ) {
    if (last !== null) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    last = runIncrementalVacuum(db, {
      maxPages: Math.min(
        DATABASE_INCREMENTAL_VACUUM_CHUNK_PAGES,
        DATABASE_INCREMENTAL_VACUUM_MAX_PAGES - vacuumedPages,
      ),
    });
    first ??= last;

    if (last.after.freelistCount === 0) {
      break;
    }
  }

  if (first === null || last === null) {
    throw new Error("Incremental vacuum ran no chunks");
  }

  return { before: first.before, after: last.after };
}

export async function runDatabaseMaintenanceSweep(
  deps: DatabaseMaintenanceSweepDeps,
): Promise<void> {
  const deferredLegacyTables = listDeferredLegacyTables(deps.db);

  if (deferredLegacyTables.length > 0) {
    const activity = getDatabaseMaintenanceActivity(deps.db);

    if (!isDatabaseMaintenanceIdle(activity)) {
      deps.logger.debug(
        { activity, deferredLegacyTables },
        "Deferred legacy database table cleanup skipped while app work is active",
      );

      return;
    }

    try {
      const result = dropDeferredLegacyTables(deps.db);
      deps.logger.info(
        { result },
        "Deferred legacy database table cleanup completed",
      );
    } catch (error) {
      deps.logger.warn(
        { err: error },
        "Deferred legacy database table cleanup failed",
      );
    }

    return;
  }

  if (getDatabaseAutoVacuumMode(deps.db) !== "incremental") {
    return;
  }

  const freelistStats = getDatabaseFreelistStats(deps.db);

  if (
    !shouldRunIncrementalVacuum({
      minFreelistPages: DATABASE_INCREMENTAL_VACUUM_MIN_FREELIST_PAGES,
      stats: freelistStats,
    })
  ) {
    deps.logger.debug(
      { freelistStats },
      "Incremental database vacuum skipped below freelist threshold",
    );

    return;
  }

  try {
    const result = await runChunkedIncrementalVacuum(deps.db);
    deps.logger.info({ result }, "Incremental database vacuum completed");
  } catch (error) {
    deps.logger.warn({ err: error }, "Incremental database vacuum failed");
  }
}

async function runProjectDeletionSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  for (const projectId of listProjectsPendingDeletion(deps)) {
    try {
      await advanceProjectDeletion(deps, { projectId });
    } catch (error) {
      deps.logger.warn(
        {
          err: error,
          projectId,
        },
        "Project deletion sweep failed",
      );
    }
  }
}

export async function runEnvironmentProvisioningSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  const provisioningEnvironments = deps.db
    .select({ id: environments.id })
    .from(environments)
    .where(inArray(environments.status, ["creating", "provisioning"]))
    .all();

  for (const environment of provisioningEnvironments) {
    try {
      await advanceEnvironmentProvisioning(deps, {
        environmentId: environment.id,
      });
    } catch (error) {
      deps.logger.warn(
        {
          err: error,
          environmentId: environment.id,
        },
        "Environment provisioning sweep failed",
      );
    }
  }
}

async function runThreadProvisioningSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  const provisioningThreads = deps.db
    .select({
      id: threads.id,
      status: threads.status,
    })
    .from(threads)
    .where(and(eq(threads.status, "starting"), isNull(threads.deletedAt)))
    .all();

  for (const thread of provisioningThreads) {
    try {
      if (hasLiveThreadStartInFlight(thread.id)) {
        continue;
      }

      await advanceThreadProvisioning(deps, {
        threadId: thread.id,
      });
    } catch (error) {
      deps.logger.warn(
        {
          err: error,
          threadId: thread.id,
        },
        "Thread provisioning sweep failed",
      );
    }
  }
}

async function runThreadTeardownSweeps(
  deps: LoggedPendingInteractionWorkSessionDeps,
  now: number,
): Promise<void> {
  for (const thread of listArchivedThreadsPendingTeardown(deps.db)) {
    if (!archiveUndoGraceKeepsTerminals(thread, now)) {
      deps.terminalSessions.closeArchivedThreadTerminals({
        threadId: thread.id,
      });
    }

    if (archiveUndoGraceKeepsTurnRunning(thread, now)) {
      continue;
    }

    requestThreadStopForCurrentState(
      deps,
      thread,
      thread.environmentId
        ? getEnvironment(deps.db, thread.environmentId)
        : null,
    );
  }

  const startedAt = performance.now();
  const cursor = deletedThreadCursors.get(deps.db);

  const through =
    cursor?.through ??
    deps.db.get<DeletedThreadKey>(sql`
    SELECT deleted_at AS deletedAt, rowid AS rowId
    FROM threads INDEXED BY threads_deleted_cleanup_idx
    WHERE deleted_at IS NOT NULL
    ORDER BY deleted_at DESC, rowid DESC LIMIT 1
  `);

  if (!through) return;
  const after = cursor?.after;

  const page = deps.db.all<DeletedThreadCandidate>(sql`
    SELECT id, environment_id AS environmentId, storage_deleted_at AS storageDeletedAt,
      deleted_at AS deletedAt, rowid AS rowId
    FROM threads INDEXED BY threads_deleted_cleanup_idx
    WHERE deleted_at IS NOT NULL
      ${after ? sql`AND (deleted_at, rowid) > (${after.deletedAt}, ${after.rowId})` : sql.empty()}
      AND (deleted_at, rowid) <= (${through.deletedAt}, ${through.rowId})
    ORDER BY deleted_at, rowid
    LIMIT ${DELETED_THREAD_MAX_ATTEMPTS + 1}
  `);

  const checkpoint = createSweepCheckpoint();
  let attempts = 0;

  for (const thread of page) {
    if (attempts >= DELETED_THREAD_MAX_ATTEMPTS) return;
    const pause = checkpoint();

    if (pause) await pause;

    if (
      isServerMoveFrozen(deps.db) ||
      (attempts > 0 &&
        performance.now() - startedAt >= DELETED_THREAD_HISTORY_PURGE_BUDGET_MS)
    )
      return;

    attempts++;
    deletedThreadCursors.set(deps.db, {
      after: { deletedAt: thread.deletedAt, rowId: thread.rowId },
      through,
    });
    deps.terminalSessions.closeDeletedThreadTerminals({ threadId: thread.id });

    if (thread.storageDeletedAt !== null) {
      finalizeStoppedThread(deps, { threadId: thread.id });
      continue;
    }

    const environment = thread.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : null;

    requestThreadStorageDeletion(deps, thread, environment);
    await prunePendingDeletedContent(deps.db, thread.id);
  }

  deletedThreadCursors.delete(deps.db);
}

async function runThreadProvisioningOrphanCleanupSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
  now: number,
): Promise<void> {
  await runThreadProvisioningSweep(deps);
  await runThreadTeardownSweeps(deps, now);
}

export async function runThreadLifecycleSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  await runThreadProvisioningOrphanCleanupSweep(deps, Date.now());
  await sweepProviderLifecycles(deps);
  await sweepMachineLifecycles(deps);
}

async function runMachineAuthPruneSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  await deps.machineAuth.pruneExpiredKeys();
}

export async function runCompletedEventOutputMigrationSweep(
  deps: Pick<AppDeps, "db" | "hub">,
  now: number,
): Promise<void> {
  const migrationTargetCount = RETAINED_EVENT_OUTPUT_TARGETS.length + 1;
  const exhaustedTargets = new Set<number>();
  const changedThreadIds = new Set<string>();
  let targetIndex = 0;

  try {
    for (
      let advance = 0;
      advance < COMPLETED_EVENT_OUTPUT_MIGRATION_MAX_ADVANCES_PER_SWEEP &&
      exhaustedTargets.size < migrationTargetCount;
    ) {
      const batch = runRetentionBatch(
        deps.db,
        COMPLETED_EVENT_OUTPUT_MIGRATION_MAX_ADVANCES_PER_SWEEP - advance,
        () => {
          while (exhaustedTargets.has(targetIndex)) {
            targetIndex = (targetIndex + 1) % migrationTargetCount;
          }

          const result = runEventLoopWorkSync(
            "sweep:completed-event-output-migration:advance",
            () => {
              const target = RETAINED_EVENT_OUTPUT_TARGETS[targetIndex];

              return target
                ? migrateNextCompletedEventItemOutput(deps.db, {
                    ...target,
                    limit: DEFAULT_COMPLETED_EVENT_OUTPUT_MIGRATION_SCAN_LIMIT,
                    migratedAt: now,
                  })
                : migrateNextLegacyImageGenerationOutput(deps.db, {
                    limit: DEFAULT_LEGACY_IMAGE_GENERATION_MIGRATION_SCAN_LIMIT,
                    migratedAt: now,
                  });
            },
          );

          const threadIds: string[] = [];

          if (result.action === "migrated") {
            if (!result.threadId) {
              throw new Error("Migrated completed output has no thread");
            }

            threadIds.push(result.threadId);
          } else if (result.action === "complete" || result.action === "idle") {
            exhaustedTargets.add(targetIndex);
          }

          targetIndex = (targetIndex + 1) % migrationTargetCount;

          return {
            bytes: result.migratedBytes,
            complete: exhaustedTargets.size === migrationTargetCount,
            threadIds,
          };
        },
      );

      advance += batch.advances;

      for (const threadId of batch.threadIds) changedThreadIds.add(threadId);

      if (batch.complete) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    await purgeCompactedThreadHistories(deps, changedThreadIds);
  }
}

type RetainedEventOutputSweepPhase = "expired" | "archived" | "over-cap";

export interface RetainedEventOutputExpirySweepOptions {
  maxTotalBytes?: number;
}

export async function runRetainedEventOutputExpirySweep(
  deps: Pick<AppDeps, "db" | "hub">,
  now: number,
  options?: RetainedEventOutputExpirySweepOptions,
): Promise<void> {
  const maxTotalBytes =
    options?.maxTotalBytes ?? DEFAULT_RETAINED_EVENT_OUTPUTS_MAX_BYTES;

  const changedThreadIds = new Set<string>();
  const sweepStartedAt = performance.now();
  let phase: RetainedEventOutputSweepPhase = "expired";

  try {
    for (
      let advance = 0;
      advance < RETAINED_EVENT_OUTPUT_EXPIRY_MAX_ADVANCES_PER_SWEEP;
    ) {
      const batch = runRetentionBatch(
        deps.db,
        RETAINED_EVENT_OUTPUT_EXPIRY_MAX_ADVANCES_PER_SWEEP - advance,
        () => {
          switch (phase) {
            case "expired": {
              const result = runEventLoopWorkSync(
                "sweep:retained-event-output-expiry:delete",
                () =>
                  deleteExpiredRetainedEventOutputs(deps.db, {
                    expiredAtOrBefore: now,
                    limit: RETAINED_EVENT_OUTPUT_EXPIRY_BATCH_SIZE,
                  }),
              );

              if (result.deleted > 0) {
                return {
                  bytes: result.deletedBytes,
                  complete: false,
                  threadIds: result.threadIds,
                };
              }

              phase = "archived";

              return { bytes: 0, complete: false, threadIds: [] };
            }

            case "archived": {
              const archived = runEventLoopWorkSync(
                "sweep:retained-event-output-expiry:delete-archived",
                () =>
                  deleteArchivedRetainedEventOutputs(deps.db, {
                    archivedBefore: now - ARCHIVED_EVENT_OUTPUT_RETENTION_MS,
                    limit: RETAINED_EVENT_OUTPUT_EXPIRY_BATCH_SIZE,
                  }),
              );

              if (archived.deleted > 0) {
                return {
                  bytes: archived.deletedBytes,
                  complete: false,
                  threadIds: archived.threadIds,
                };
              }

              phase = "over-cap";

              return { bytes: 0, complete: false, threadIds: [] };
            }

            case "over-cap": {
              let stats = readRetainedEventOutputsStats(deps.db);

              if (!stats.initialized) {
                stats = runEventLoopWorkSync(
                  "sweep:retained-event-output-expiry:backfill-stats",
                  () =>
                    backfillRetainedEventOutputStatsBatch(deps.db, {
                      limit: RETAINED_EVENT_OUTPUT_STATS_BACKFILL_BATCH_SIZE,
                    }),
                );

                if (!stats.initialized) {
                  return {
                    bytes: 0,
                    complete: false,
                    threadIds: [],
                    yield: true,
                  };
                }
              }

              if (stats.totalBytes <= maxTotalBytes) {
                return { bytes: 0, complete: true, threadIds: [] };
              }

              const evicted = runEventLoopWorkSync(
                "sweep:retained-event-output-expiry:evict-over-cap",
                () =>
                  deleteRetainedEventOutputsOverByteCap(deps.db, {
                    maxBytes: maxTotalBytes,
                    limit: RETAINED_EVENT_OUTPUT_EXPIRY_BATCH_SIZE,
                  }),
              );

              return {
                bytes: evicted.deletedBytes,
                complete: evicted.deleted === 0,
                threadIds: evicted.threadIds,
              };
            }
          }
        },
      );

      advance += batch.advances;

      for (const threadId of batch.threadIds) changedThreadIds.add(threadId);

      if (
        batch.complete ||
        performance.now() - sweepStartedAt >=
          RETAINED_EVENT_OUTPUT_EXPIRY_ELAPSED_BUDGET_MS
      )
        break;

      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    await purgeCompactedThreadHistories(deps, changedThreadIds);
  }
}

function runClosedSessionPruneSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
  now: number,
): void {
  pruneClosedSessions(deps.db, {
    closedBefore: now - CLOSED_SESSION_ROW_RETENTION_MS,
    limit: DEFAULT_CLOSED_SESSION_PRUNE_BATCH_SIZE,
  });
}

export function createThreadEventPruningJob(
  limits: ThreadPruningSweepLimits,
): PeriodicSweepJob {
  return {
    cadenceMs: 0,
    category: "retention",
    name: "thread-event-pruning",
    run: (deps) => runThreadPruningSweep(deps, limits),
  };
}

const PERIODIC_SWEEP_JOBS: PeriodicSweepJob[] = [
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    isolation: "remote",
    name: "environment-provider-lifecycle",
    run: (deps) => sweepProviderLifecycles(deps, { background: true }),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    isolation: "remote",
    name: "machine-provider-lifecycle",
    run: (deps) => sweepMachineLifecycles(deps, { background: true }),
  },
  {
    cadenceMs: 60_000,
    category: "retention",
    name: "machine-auth-prune",
    run: runMachineAuthPruneSweep,
  },
  {
    cadenceMs: 60_000,
    category: "retention",
    name: "completed-event-output-migration",
    run: runCompletedEventOutputMigrationSweep,
  },
  {
    cadenceMs: 60_000,
    category: "retention",
    name: "retained-event-output-expiry",
    run: runRetainedEventOutputExpirySweep,
  },
  {
    cadenceMs: 60_000,
    category: "retention",
    name: "closed-session-prune",
    run: runClosedSessionPruneSweep,
  },
  {
    cadenceMs: 0,
    category: "orphan-cleanup",
    isolation: "remote",
    name: "environment-provisioning-orphan-cleanup",
    run: runEnvironmentProvisioningSweep,
  },
  {
    cadenceMs: 0,
    category: "orphan-cleanup",
    isolation: "remote",
    name: "thread-provisioning-orphan-cleanup",
    run: runThreadProvisioningOrphanCleanupSweep,
  },
  {
    cadenceMs: 0,
    category: "orphan-cleanup",
    name: "turn-start-deadline",
    run: stopRunsWhoseTurnNeverStarted,
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    name: "queued-message-auto-send",
    run: (deps, now) =>
      runQueuedMessageDispatch(deps, {
        kind: "idle-recovery",
        now,
      }),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    name: "due-scheduled-queue-dispatch",
    run: (deps, now) =>
      runQueuedMessageDispatch(deps, { kind: "time-reached", now }),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    name: "inbox-due-sweep",
    run: (deps, now) => runInboxSweep(deps, now),
  },
  {
    cadenceMs: INBOX_EVENT_SOURCE_SWEEP_CADENCE_MS,
    category: "scheduler",
    isolation: "remote",
    name: "inbox-event-sources",
    run: (deps, now) => runEventSourcePoll(deps, now),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    name: "failed-queue-message-retry",
    run: (deps, now) =>
      runQueuedMessageDispatch(deps, { kind: "failed-retry", now }),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    name: "orphaned-queue-wait-clear",
    run: (deps) =>
      runQueuedMessageDispatch(deps, {
        kind: "orphaned-plugin-recovery",
        plugins: deps.plugins,
      }),
  },
  {
    cadenceMs: 0,
    category: "durable-intent-retry",
    isolation: "remote",
    name: "project-deletion",
    run: runProjectDeletionSweep,
  },
  {
    cadenceMs: 30_000,
    category: "durable-intent-retry",
    isolation: "remote",
    name: "temporary-copy-auto-return",
    run: (deps) => runAutoReturnOverflowCopiesSweep(deps),
  },
  {
    cadenceMs: 0,
    category: "scheduler",
    isolation: "remote",
    name: "plugin-schedule",
    run: (deps, now) => deps.pluginSchedules.sweepDueSchedules(now),
  },
  createThreadEventPruningJob(THREAD_PRUNING_SWEEP_LIMITS),
  {
    cadenceMs: DATABASE_MAINTENANCE_CHECK_INTERVAL_MS,
    category: "maintenance",
    name: "database-maintenance",
    run: runDatabaseMaintenanceSweep,
  },
  {
    cadenceMs: DATA_DIR_RETENTION_SWEEP_CADENCE_MS,
    category: "retention",
    name: "data-dir-retention",
    run: async (deps, now) => {
      const activity = getDatabaseMaintenanceActivity(deps.db);

      if (!isDatabaseMaintenanceIdle(activity)) {
        deps.logger.debug(
          { activity },
          "Data dir retention sweep skipped while app work is active",
        );

        return;
      }

      const report = await runDataDirRetentionSweep({
        dataDir: deps.config.dataDir,
        db: deps.db,
        now,
      });

      const totalPruned =
        report.localBuilds.pruned +
        report.automationWorkflows.pruned +
        report.cowWorkspaceBases.pruned;

      if (totalPruned > 0) {
        deps.logger.info(
          {
            localBuilds: {
              pruned: report.localBuilds.pruned,
              reclaimedBytes: report.localBuilds.reclaimedBytes,
            },
            automationWorkflows: {
              pruned: report.automationWorkflows.pruned,
              reclaimedBytes: report.automationWorkflows.reclaimedBytes,
            },
            cowWorkspaceBases: {
              pruned: report.cowWorkspaceBases.pruned,
              reclaimedBytes: report.cowWorkspaceBases.reclaimedBytes,
            },
          },
          "Data dir retention sweep completed",
        );
      }
    },
  },
  {
    cadenceMs: 60_000,
    category: "maintenance",
    name: "project-attachment-backfill",
    run: (deps, now) =>
      runProjectAttachmentBackfill(
        deps,
        PROJECT_ATTACHMENT_BACKFILL_LIMITS,
        now,
      ),
  },
  {
    cadenceMs: 60_000,
    category: "retention",
    name: "project-attachment-orphan-prune",
    run: runProjectAttachmentPrune,
  },
  {
    cadenceMs: THREAD_STORAGE_ORPHAN_SWEEP_CADENCE_MS,
    category: "orphan-cleanup",
    isolation: "remote",
    name: "thread-storage-orphan-cleanup",
    run: runThreadStorageOrphanSweep,
  },
  {
    cadenceMs: AUTO_COMPACTION_SWEEP_CADENCE_MS,
    category: "scheduler",
    isolation: "remote",
    name: "auto-compact-before-cache-expiry",
    run: (deps, now) => autoCompactionSweep.run(deps, now),
  },
];

async function runStartupRecoveryStep(
  deps: LoggedPendingInteractionWorkSessionDeps,
  step: string,
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    deps.logger.warn({ err: error, step }, "Startup recovery step failed");
  }
}

export async function runStartupRecoverySweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<void> {
  const releasedClaims = releaseOrphanedQueuedMessageDispatchClaims(
    deps,
    Date.now(),
  );

  if (releasedClaims > 0) {
    deps.logger.info(
      { releasedClaims },
      "Released queued message claims left by the previous server process",
    );
  }

  await runStartupRecoveryStep(deps, "environment-provisioning", () =>
    runEnvironmentProvisioningSweep(deps),
  );
  void runStartupRecoveryStep(deps, "thread-provisioning", () =>
    runThreadProvisioningSweep(deps),
  );
  await runStartupRecoveryStep(deps, "thread-teardown", () =>
    runThreadTeardownSweeps(deps, Date.now()),
  );
  await runStartupRecoveryStep(deps, "environment-provider-lifecycle", () =>
    sweepProviderLifecycles(deps, { background: true }),
  );
  void runStartupRecoveryStep(deps, "machine-provider-lifecycle", () =>
    sweepMachineLifecycles(deps),
  );
  await runStartupRecoveryStep(deps, "thread-auto-recovery", () =>
    recoverServerStartupThreads(deps),
  );
}

export async function runPeriodicSweeps(
  deps: PeriodicSweepDeps,
): Promise<void> {
  const now = Date.now();
  await runPeriodicSweepJobs(deps, PERIODIC_SWEEP_JOBS, now);
}
