import type Database from "better-sqlite3";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

const PENDING = 0;

const RUNNING = 1;

const CLOSED = 2;

const CLOSE_TIMEOUT_MS = 30_000;

const WAL_CHECKPOINT_PENDING_FRAMES = 1_000;

const WAL_INDEX_VERSION = 3007000;

const WAL_INDEX_BYTES_THROUGH_BACKFILL = 100;

const workerSource = `
const { closeSync, openSync, readSync } = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
const lifecycle = new Int32Array(workerData.lifecycle);
const walIndexPath = workerData.databasePath + "-shm";
function pendingFrames() {
  let fd;
  try {
    fd = openSync(walIndexPath, "r");
    const header = new Uint32Array(${WAL_INDEX_BYTES_THROUGH_BACKFILL / 4});
    if (
      readSync(fd, header, 0, ${WAL_INDEX_BYTES_THROUGH_BACKFILL}, 0) <
      ${WAL_INDEX_BYTES_THROUGH_BACKFILL}
    ) {
      return null;
    }
    if (header[0] !== ${WAL_INDEX_VERSION}) return null;
    return header[4] - header[24];
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}
if (Atomics.compareExchange(lifecycle, 0, ${PENDING}, ${RUNNING}) === ${PENDING}) {
  let db;
  let timer;
  const close = () => {
    clearInterval(timer);
    if (db?.open) db.close();
    Atomics.store(lifecycle, 0, ${CLOSED});
    Atomics.notify(lifecycle, 0);
    parentPort.close();
  };
  try {
    const Database = require(workerData.modulePath);
    db = new Database(workerData.databasePath, { fileMustExist: true, timeout: 0 });
    db.pragma("synchronous = NORMAL");
    db.pragma("wal_autocheckpoint = 0");
    timer = setInterval(() => {
      try {
        const pending = pendingFrames();
        if (pending !== null && pending < ${WAL_CHECKPOINT_PENDING_FRAMES}) {
          return;
        }
        db.pragma("wal_checkpoint(PASSIVE)");
      } catch (error) {
        close();
        throw error;
      }
    }, 1000);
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
): () => void {
  if (sqlite.memory || sqlite.name === "") return () => {};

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

  const lifecycle = new Int32Array(new SharedArrayBuffer(4));
  let worker: Worker;

  const requestWorkerClose = () => {
    if (Atomics.compareExchange(lifecycle, 0, PENDING, CLOSED) === RUNNING) {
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
      workerData: {
        lifecycle: lifecycle.buffer,
        modulePath: createRequire(import.meta.url).resolve("better-sqlite3"),
        databasePath: resolve(sqlite.name),
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)));

    return () => {};
  }

  worker.once("message", (message: unknown) => {
    if (message !== "ready" || state.kind !== "starting" || !sqlite.open) {
      return;
    }

    try {
      sqlite.pragma("wal_autocheckpoint = 0");
      state = { kind: "running" };
    } catch (error) {
      requestWorkerClose();
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
  worker.once("error", fail);
  worker.once("exit", (code) => {
    Atomics.store(lifecycle, 0, CLOSED);
    Atomics.notify(lifecycle, 0);
    fail(new Error(`SQLite checkpoint worker exited (${code})`));
  });
  worker.unref();

  return () => {
    if (state.kind === "stopped") return;
    state = { kind: "stopped" };

    try {
      requestWorkerClose();

      if (Atomics.load(lifecycle, 0) === RUNNING) {
        Atomics.wait(lifecycle, 0, RUNNING, CLOSE_TIMEOUT_MS);

        if (Atomics.load(lifecycle, 0) !== CLOSED) {
          throw new Error(
            "Timed out waiting for SQLite checkpoint worker to close",
          );
        }
      }
    } finally {
      restoreAutoCheckpoint();
    }
  };
}
