import type Database from "better-sqlite3";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

const PENDING = 0;

const RUNNING = 1;

const CLOSED = 2;

const LIFECYCLE_INDEX = 0;

const PENDING_FRAMES_INDEX = 1;

const MAX_RECORDED_PENDING_FRAMES = 0x3fffffff;

const CLOSE_TIMEOUT_MS = 30_000;

const WAL_CHECKPOINT_PENDING_FRAMES = 1_000;

const EXTERNAL_WRITE_CHECKPOINT_DELAY_MS = 10_000;

const WAL_HEADER_BYTES = 32;

const WAL_FRAME_HEADER_BYTES = 24;

const DEFAULT_CHECKPOINT_INTERVAL_MS = 1_000;

const DEFAULT_WARN_THRESHOLD_PAGES = 8_192;

const DEFAULT_WARN_STALL_MS = 60_000;

const DEFAULT_WARN_THROTTLE_MS = 300_000;

export const DEFAULT_TRUNCATE_THRESHOLD_BYTES = 64 * 1024 * 1024;

const CHECKPOINT_WORKER_MAX_OLD_GEN_MB = 128;

export interface WalCheckpointWarning {
  busy: number;
  log: number;
  checkpointed: number;
  uncheckpointedPages: number;
  stalledMs: number;
}

export interface BackgroundCheckpointOptions {
  onWarn?: (warning: WalCheckpointWarning) => void;
  intervalMs?: number;
  warnThresholdPages?: number;
  warnStallMs?: number;
  warnThrottleMs?: number;
  truncateThresholdBytes?: number;
}

export interface BackgroundCheckpointController {
  stop: () => void;
  recordWrite: (estimatedFrames: number) => void;
}

function isWalCheckpointWarningMessage(
  value: unknown,
): value is WalCheckpointWarning & { type: "wal-warning" } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;

  return (
    candidate.type === "wal-warning" &&
    typeof candidate.busy === "number" &&
    typeof candidate.log === "number" &&
    typeof candidate.checkpointed === "number" &&
    typeof candidate.uncheckpointedPages === "number" &&
    typeof candidate.stalledMs === "number"
  );
}

const workerSource = `
const { statSync } = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
const shared = new Int32Array(workerData.lifecycle);
const walPath = workerData.databasePath + "-wal";
function statWal() {
  try {
    return statSync(walPath);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}
function consumePendingEstimate(consumed) {
  if (consumed <= 0) return;
  while (true) {
    const current = Atomics.load(shared, ${PENDING_FRAMES_INDEX});
    if (current <= 0) return;
    const next = Math.max(0, current - consumed);
    if (Atomics.compareExchange(shared, ${PENDING_FRAMES_INDEX}, current, next) === current) {
      return;
    }
  }
}
if (Atomics.compareExchange(shared, ${LIFECYCLE_INDEX}, ${PENDING}, ${RUNNING}) === ${PENDING}) {
  let db;
  let timer;
  const close = () => {
    clearInterval(timer);
    if (db?.open) db.close();
    Atomics.store(shared, ${LIFECYCLE_INDEX}, ${CLOSED});
    Atomics.notify(shared, ${LIFECYCLE_INDEX});
    parentPort.close();
  };
  try {
    const Database = require(workerData.modulePath);
    db = new Database(workerData.databasePath, { fileMustExist: true, timeout: 0 });
    db.pragma("synchronous = NORMAL");
    db.pragma("wal_autocheckpoint = 0");
    const pageSize = Number(db.pragma("page_size", { simple: true })) || 4096;
    const walFrameBytes = ${WAL_FRAME_HEADER_BYTES} + pageSize;
    let lastUncheckpointed = 0;
    let lastWalIno = null;
    let lastWalSize = 0;
    let lastWalMtimeMs = null;
    let lastSeenEstimate = 0;
    let fileGrownFrames = 0;
    let externalWriteDeadlineMs = null;
    let stalledSince = null;
    let lastWarnAt = null;
    timer = setInterval(() => {
      try {
        const minPendingFrames = Math.min(
          ${WAL_CHECKPOINT_PENDING_FRAMES},
          workerData.warnThresholdPages,
        );
        const walStat = statWal();
        if (walStat === null || walStat.size <= ${WAL_HEADER_BYTES}) {
          Atomics.store(shared, ${PENDING_FRAMES_INDEX}, 0);
          lastUncheckpointed = 0;
          fileGrownFrames = 0;
          lastWalIno = walStat === null ? null : walStat.ino;
          lastWalSize = walStat === null ? 0 : walStat.size;
          lastWalMtimeMs = walStat === null ? null : walStat.mtimeMs;
          lastSeenEstimate = 0;
          externalWriteDeadlineMs = null;
          stalledSince = null;
          return;
        }
        if (lastWalIno === null) {
          fileGrownFrames = Math.floor((walStat.size - ${WAL_HEADER_BYTES}) / walFrameBytes);
          lastWalIno = walStat.ino;
          lastWalSize = walStat.size;
          lastWalMtimeMs = walStat.mtimeMs;
        } else if (walStat.ino !== lastWalIno || walStat.size < lastWalSize) {
          fileGrownFrames += Math.floor((walStat.size - ${WAL_HEADER_BYTES}) / walFrameBytes);
          lastWalIno = walStat.ino;
          lastWalSize = walStat.size;
        } else if (walStat.size > lastWalSize) {
          fileGrownFrames += Math.floor((walStat.size - lastWalSize) / walFrameBytes);
          lastWalSize = walStat.size;
        }
        const estimatedFrames = Math.max(0, Atomics.load(shared, ${PENDING_FRAMES_INDEX}));
        if (estimatedFrames !== lastSeenEstimate) {
          lastSeenEstimate = estimatedFrames;
          lastWalMtimeMs = walStat.mtimeMs;
        }
        const mtimeChangedWithoutGrowth =
          lastWalMtimeMs !== null &&
          walStat.mtimeMs !== lastWalMtimeMs &&
          estimatedFrames === lastSeenEstimate;
        if (mtimeChangedWithoutGrowth) {
          lastWalMtimeMs = walStat.mtimeMs;
          if (externalWriteDeadlineMs === null) {
            externalWriteDeadlineMs = Date.now() + ${EXTERNAL_WRITE_CHECKPOINT_DELAY_MS};
          }
        }
        const shouldCheckpoint =
          lastUncheckpointed >= minPendingFrames ||
          fileGrownFrames >= minPendingFrames ||
          estimatedFrames >= minPendingFrames ||
          (externalWriteDeadlineMs !== null && Date.now() >= externalWriteDeadlineMs);
        if (!shouldCheckpoint) {
          stalledSince = null;
          return;
        }
        const beforeEstimate = Math.max(0, Atomics.load(shared, ${PENDING_FRAMES_INDEX}));
        const rows = db.pragma("wal_checkpoint(PASSIVE)");
        const row = Array.isArray(rows) ? rows[0] : undefined;
        let postStat = statWal();
        if (row && typeof row.log === "number" && typeof row.checkpointed === "number") {
          const busy = typeof row.busy === "number" ? row.busy : 0;
          let uncheckpointedPages =
            row.log >= 0 && row.checkpointed >= 0
              ? Math.max(0, row.log - row.checkpointed)
              : 0;
          if (
            busy === 0 &&
            uncheckpointedPages === 0 &&
            postStat !== null &&
            postStat.size >= workerData.truncateThresholdBytes
          ) {
            const truncateRows = db.pragma("wal_checkpoint(TRUNCATE)");
            const truncateRow = Array.isArray(truncateRows) ? truncateRows[0] : undefined;
            if (
              truncateRow &&
              typeof truncateRow.busy === "number" &&
              truncateRow.busy === 0 &&
              typeof truncateRow.log === "number" &&
              typeof truncateRow.checkpointed === "number" &&
              truncateRow.log >= 0 &&
              truncateRow.checkpointed >= 0
            ) {
              uncheckpointedPages = Math.max(0, truncateRow.log - truncateRow.checkpointed);
            }
            postStat = statWal();
          }
          lastUncheckpointed = uncheckpointedPages;
          if (
            uncheckpointedPages === 0 &&
            !(row.log === 0 && postStat !== null && postStat.size > ${WAL_HEADER_BYTES})
          ) {
            fileGrownFrames = 0;
            consumePendingEstimate(beforeEstimate);
            lastSeenEstimate = Math.max(0, Atomics.load(shared, ${PENDING_FRAMES_INDEX}));
          }
          if (uncheckpointedPages > workerData.warnThresholdPages) {
            const now = Date.now();
            if (stalledSince === null) {
              stalledSince = now;
            }
            const stalledMs = now - stalledSince;
            if (
              stalledMs >= workerData.warnStallMs &&
              (lastWarnAt === null || now - lastWarnAt >= workerData.warnThrottleMs)
            ) {
              lastWarnAt = now;
              parentPort.postMessage({
                type: "wal-warning",
                busy,
                log: row.log,
                checkpointed: row.checkpointed,
                uncheckpointedPages,
                stalledMs,
              });
            }
          } else {
            stalledSince = null;
          }
        }
        lastWalIno = postStat === null ? null : postStat.ino;
        lastWalSize = postStat === null ? 0 : postStat.size;
        lastWalMtimeMs = postStat === null ? null : postStat.mtimeMs;
        externalWriteDeadlineMs = null;
      } catch (error) {
        close();
        throw error;
      }
    }, workerData.intervalMs);
    parentPort.once("message", close);
    parentPort.postMessage("ready");
  } catch (error) {
    close();
    throw error;
  }
} else {
  parentPort.close();
}
`;

export function startBackgroundCheckpoint(
  sqlite: Database.Database,
  onError: (error: Error) => void,
  options?: BackgroundCheckpointOptions,
): BackgroundCheckpointController {
  if (sqlite.memory || sqlite.name === "") {
    return { stop: () => {}, recordWrite: () => {} };
  }

  const autoCheckpoint: unknown = sqlite.pragma("wal_autocheckpoint", {
    simple: true,
  });

  if (typeof autoCheckpoint !== "number") {
    throw new Error("Invalid SQLite auto-checkpoint threshold");
  }

  type CheckpointControllerState =
    | { kind: "starting" }
    | { kind: "running" }
    | { kind: "failed" }
    | { kind: "stopped" };

  let state: CheckpointControllerState = { kind: "starting" };

  const restoreAutoCheckpoint = () => {
    if (sqlite.open) sqlite.pragma(`wal_autocheckpoint = ${autoCheckpoint}`);
  };

  const shared = new Int32Array(new SharedArrayBuffer(8));
  let worker: Worker;

  const recordWrite = (estimatedFrames: number) => {
    const increment = Math.max(1, Math.trunc(estimatedFrames));

    while (true) {
      const current = Atomics.load(shared, PENDING_FRAMES_INDEX);
      const next = Math.min(MAX_RECORDED_PENDING_FRAMES, current + increment);

      if (next === current) return;

      if (
        Atomics.compareExchange(shared, PENDING_FRAMES_INDEX, current, next) ===
        current
      )
        return;
    }
  };

  const requestWorkerClose = () => {
    if (
      Atomics.compareExchange(shared, LIFECYCLE_INDEX, PENDING, CLOSED) ===
      RUNNING
    ) {
      worker.postMessage("close");
    }
  };

  const fail = (error: Error) => {
    if (state.kind !== "starting" && state.kind !== "running") return;
    state = { kind: "failed" };
    let failure = error;

    try {
      restoreAutoCheckpoint();
    } catch (restoreError) {
      failure = new AggregateError(
        [error, restoreError],
        "SQLite checkpoint worker failed; automatic checkpointing could not be restored",
      );
    }

    onError(failure);
  };

  try {
    worker = new Worker(workerSource, {
      eval: true,
      env: {},
      resourceLimits: {
        maxOldGenerationSizeMb: CHECKPOINT_WORKER_MAX_OLD_GEN_MB,
      },
      workerData: {
        lifecycle: shared.buffer,
        modulePath: createRequire(import.meta.url).resolve("better-sqlite3"),
        databasePath: resolve(sqlite.name),
        intervalMs: options?.intervalMs ?? DEFAULT_CHECKPOINT_INTERVAL_MS,
        warnThresholdPages:
          options?.warnThresholdPages ?? DEFAULT_WARN_THRESHOLD_PAGES,
        warnStallMs: options?.warnStallMs ?? DEFAULT_WARN_STALL_MS,
        warnThrottleMs: options?.warnThrottleMs ?? DEFAULT_WARN_THROTTLE_MS,
        truncateThresholdBytes:
          options?.truncateThresholdBytes ?? DEFAULT_TRUNCATE_THRESHOLD_BYTES,
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)));

    return { stop: () => {}, recordWrite: () => {} };
  }

  worker.on("message", (message: unknown) => {
    if (message === "ready") {
      if (state.kind !== "starting" || !sqlite.open) {
        return;
      }

      try {
        sqlite.pragma("wal_autocheckpoint = 0");
        state = { kind: "running" };
      } catch (error) {
        requestWorkerClose();
        fail(error instanceof Error ? error : new Error(String(error)));
      }

      return;
    }

    if (state.kind === "running" && isWalCheckpointWarningMessage(message)) {
      options?.onWarn?.({
        busy: message.busy,
        log: message.log,
        checkpointed: message.checkpointed,
        uncheckpointedPages: message.uncheckpointedPages,
        stalledMs: message.stalledMs,
      });
    }
  });
  worker.once("error", fail);
  worker.once("exit", (code) => {
    Atomics.store(shared, LIFECYCLE_INDEX, CLOSED);
    Atomics.notify(shared, LIFECYCLE_INDEX);
    fail(new Error(`SQLite checkpoint worker exited (${code})`));
  });
  worker.unref();

  return {
    recordWrite,
    stop: () => {
      if (state.kind === "stopped") return;
      state = { kind: "stopped" };

      try {
        requestWorkerClose();

        if (Atomics.load(shared, LIFECYCLE_INDEX) === RUNNING) {
          Atomics.wait(shared, LIFECYCLE_INDEX, RUNNING, CLOSE_TIMEOUT_MS);

          if (Atomics.load(shared, LIFECYCLE_INDEX) !== CLOSED) {
            throw new Error(
              "Timed out waiting for SQLite checkpoint worker to close",
            );
          }
        }
      } finally {
        restoreAutoCheckpoint();
      }
    },
  };
}
