import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

const DEFAULT_CHECKPOINT_INTERVAL_MS = 10_000;

const WAL_HEADER_BYTES = 32;

const WAL_CHECKPOINT_BYTES = 2 * 1024 * 1024;

const WAL_TRUNCATE_BYTES = 8 * 1024 * 1024;

const WAL_IDLE_TRUNCATE_BYTES = 4 * 1024 * 1024;

const INCREMENTAL_VACUUM_INTERVAL_MS = 5 * 60_000;

const QUIESCENT_CHECKPOINT_DELAY_MS = 10_000;

const WORKER_MAX_OLD_GEN_MB = 16;

const workerSource = `
const { statSync } = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
const Database = require(workerData.modulePath);
const paths = new Map();
let timer = null;

function statWal(dbPath) {
  try {
    return statSync(dbPath + "-wal");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    return null;
  }
}

function runPass() {
  const now = Date.now();
  for (const [dbPath, state] of paths) {
    const wal = statWal(dbPath);
    if (wal === null || wal.size <= ${WAL_HEADER_BYTES}) {
      state.lastSize = 0;
      state.lastMtimeMs = wal === null ? null : wal.mtimeMs;
      state.lastCheckpointedSize = 0;
      state.lastCheckpointedMtimeMs = wal === null ? null : wal.mtimeMs;
      state.dirtySinceMs = null;
      continue;
    }

    if (
      state.lastCheckpointedMtimeMs === wal.mtimeMs &&
      state.lastCheckpointedSize === wal.size
    ) {
      continue;
    }

    if (state.lastMtimeMs !== wal.mtimeMs || state.lastSize !== wal.size) {
      state.lastMtimeMs = wal.mtimeMs;
      state.lastSize = wal.size;
      if (state.dirtySinceMs === null) {
        state.dirtySinceMs = now;
      }
    }

    const shouldCheckpoint =
      wal.size >= ${WAL_CHECKPOINT_BYTES} ||
      (state.dirtySinceMs !== null &&
        now - state.dirtySinceMs >= workerData.quiescentDelayMs);
    if (!shouldCheckpoint) continue;

    let db;
    try {
      db = new Database(dbPath, { fileMustExist: true, timeout: 0 });
      db.pragma("synchronous = NORMAL");
      db.pragma("wal_autocheckpoint = 0");
      if (wal.size >= ${WAL_TRUNCATE_BYTES}) {
        db.pragma("wal_checkpoint(TRUNCATE)");
      } else {
        const rows = db.pragma("wal_checkpoint(PASSIVE)");
        const row = Array.isArray(rows) ? rows[0] : null;
        if (
          row &&
          row.busy === 0 &&
          row.log === row.checkpointed &&
          wal.size >= ${WAL_IDLE_TRUNCATE_BYTES}
        ) {
          db.pragma("wal_checkpoint(TRUNCATE)");
        }
      }
      if (now - state.lastVacuumMs >= ${INCREMENTAL_VACUUM_INTERVAL_MS}) {
        db.pragma("incremental_vacuum(200)");
        state.lastVacuumMs = now;
      }
      const after = statWal(dbPath);
      const afterSize = after === null ? 0 : after.size;
      const afterMtimeMs = after === null ? null : after.mtimeMs;
      state.lastSize = afterSize;
      state.lastMtimeMs = afterMtimeMs;
      state.lastCheckpointedSize = afterSize;
      state.lastCheckpointedMtimeMs = afterMtimeMs;
      state.dirtySinceMs = null;
    } catch {
      // Skip busy/removed/inaccessible DBs cleanly without pinning handles.
    } finally {
      try {
        if (db && db.open) db.close();
      } catch {}
    }
  }
}

function ensureTimer() {
  if (timer !== null) return;
  timer = setInterval(runPass, workerData.intervalMs);
  if (typeof timer.unref === "function") timer.unref();
}

parentPort.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "add" && typeof msg.path === "string") {
    if (!paths.has(msg.path)) {
      paths.set(msg.path, {
        lastSize: 0,
        lastMtimeMs: null,
        lastCheckpointedSize: 0,
        lastCheckpointedMtimeMs: null,
        lastVacuumMs: 0,
        dirtySinceMs: null,
      });
    }
    ensureTimer();
  } else if (msg.type === "remove" && typeof msg.path === "string") {
    paths.delete(msg.path);
  } else if (msg.type === "flush") {
    runPass();
    parentPort.postMessage({ type: "flushed", id: msg.id });
  } else if (msg.type === "shutdown") {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    paths.clear();
    parentPort.close();
  }
});
`;

const refCounts = new Map<string, number>();

let sharedWorker: Worker | null = null;

function resolveBetterSqlite3Path(): string {
  const require = createRequire(import.meta.url);

  return require.resolve("better-sqlite3");
}

function ensureWorker(): Worker {
  if (sharedWorker !== null) return sharedWorker;

  const worker = new Worker(workerSource, {
    eval: true,
    resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_OLD_GEN_MB },
    workerData: {
      modulePath: resolveBetterSqlite3Path(),
      intervalMs: DEFAULT_CHECKPOINT_INTERVAL_MS,
      quiescentDelayMs: QUIESCENT_CHECKPOINT_DELAY_MS,
    },
  });

  worker.unref();
  worker.on("error", () => {
    if (sharedWorker === worker) {
      sharedWorker = null;
    }
  });
  worker.on("exit", () => {
    if (sharedWorker === worker) {
      sharedWorker = null;
    }
  });
  sharedWorker = worker;

  return worker;
}

export function registerPluginDatabaseForBackgroundCheckpoint(
  databasePath: string,
): () => void {
  if (!databasePath || databasePath === ":memory:") {
    return () => {};
  }

  const nextCount = (refCounts.get(databasePath) ?? 0) + 1;
  refCounts.set(databasePath, nextCount);

  if (nextCount === 1) {
    ensureWorker().postMessage({ type: "add", path: databasePath });
  }

  let unregistered = false;

  return () => {
    if (unregistered) return;
    unregistered = true;

    const current = refCounts.get(databasePath) ?? 0;

    if (current <= 1) {
      refCounts.delete(databasePath);
      sharedWorker?.postMessage({ type: "remove", path: databasePath });
    } else {
      refCounts.set(databasePath, current - 1);
    }

    if (refCounts.size === 0 && sharedWorker !== null) {
      const worker = sharedWorker;
      sharedWorker = null;
      worker.postMessage({ type: "shutdown" });
      void worker.terminate();
    }
  };
}
