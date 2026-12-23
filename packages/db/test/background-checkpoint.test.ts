import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { Worker } from "node:worker_threads";
import type { WalCheckpointWarning } from "../src/background-checkpoint.js";
import { createConnection } from "../src/connection.js";
import { createMigratedConnection } from "./helpers/migrated-connection.js";

afterEach(() => {
  workerControl.modulePath = null;
  workerControl.workers.length = 0;
});

const workerControl = vi.hoisted(
  (): { workers: Worker[]; modulePath: string | null } => ({
    workers: [],
    modulePath: null,
  }),
);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();

  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(...args: ConstructorParameters<typeof actual.Worker>) {
        const [filename, options] = args;
        super(
          filename,
          workerControl.modulePath === null
            ? options
            : {
                ...options,
                workerData: {
                  ...options?.workerData,
                  modulePath: workerControl.modulePath,
                },
              },
        );
        workerControl.workers.push(this);
      }
    },
  };
});

async function until(check: () => boolean) {
  const deadline = Date.now() + 10_000;

  while (!check()) {
    if (Date.now() > deadline) throw new Error("Checkpoint did not finish");
    await setTimeout(20);
  }
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-checkpoint-"));
  const path = join(dir, "db.sqlite");
  const template = createMigratedConnection();
  writeFileSync(path, template.$client.serialize());
  template.$client.close();

  return { dir, path };
}

function readWalHeaderState(path: string): {
  mxFrame: number;
  backfill: number;
} {
  const output = execFileSync(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs"); const fd = fs.openSync(process.argv[1], "r"); const buf = Buffer.alloc(100); try { fs.readSync(fd, buf, 0, 100, 0); } finally { fs.closeSync(fd); } console.log(JSON.stringify({ mxFrame: buf.readUInt32LE(16), backfill: buf.readUInt32LE(96) }));`,
      `${path}-shm`,
    ],
    { encoding: "utf8" },
  );

  return JSON.parse(output.trim()) as { mxFrame: number; backfill: number };
}

function readWalBackfillFrames(path: string): number {
  return readWalHeaderState(path).backfill;
}

it("leaves a WAL alone until it holds a thousand frames the database lacks", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec("CREATE TABLE checkpoint_small (value BLOB)");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const insert = db.prepare("INSERT INTO checkpoint_small VALUES (?)");
    insert.run(Buffer.alloc(128, 1));

    const backfillBefore = readWalBackfillFrames(path);
    await setTimeout(1300);
    expect(readWalBackfillFrames(path)).toBe(backfillBefore);

    db.transaction(() => {
      insert.run(Buffer.alloc(5 * 1024 * 1024, 2));
    }).immediate();

    await until(() => readWalBackfillFrames(path) > backfillBefore);
    expect(errors).toEqual([]);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

it("checkpoints off the event loop and catches up after a reader releases its snapshot", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  const reader = createConnection(path).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec("CREATE TABLE checkpoint_test (value BLOB)");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const initialSize = statSync(path).size;
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM checkpoint_test").get();
    db.transaction(() => {
      db.prepare("INSERT INTO checkpoint_test VALUES (?)").run(
        Buffer.alloc(8 * 1024 * 1024, 7),
      );
    }).immediate();
    await setTimeout(1200);
    expect(statSync(path).size).toBe(initialSize);
    reader.exec("ROLLBACK");

    const signal = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 10_000;

    while (statSync(path).size === initialSize && Date.now() < deadline) {
      Atomics.wait(signal, 0, 0, 20);
    }

    expect(statSync(path).size).toBeGreaterThan(initialSize);
    expect(errors).toEqual([]);
    reader.close();
    db.close();
    const reopened = createConnection(path).$client;

    try {
      expect(
        reopened
          .prepare("SELECT length(value) AS size FROM checkpoint_test")
          .get(),
      ).toEqual({ size: 8 * 1024 * 1024 });
    } finally {
      reopened.close();
    }
  } finally {
    if (reader.open) reader.close();

    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

it("keeps automatic checkpoints and reports worker startup failures", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];
  workerControl.modulePath = join(dir, "missing-sqlite-module.cjs");

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  try {
    await until(() => errors.length > 0);
    expect(db.pragma("wal_autocheckpoint", { simple: true })).toBe(1000);
    expect(errors).toHaveLength(1);
  } finally {
    workerControl.modulePath = null;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("restores automatic checkpoints when the running worker exits unexpectedly", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    const worker = workerControl.workers.at(-1);

    if (!worker) throw new Error("Expected checkpoint worker");
    await worker.terminate();
    await until(() => errors.length > 0);
    expect(db.pragma("wal_autocheckpoint", { simple: true })).toBe(1000);
    expect(errors).toHaveLength(1);
    db.exec("CREATE TABLE after_failure (value INTEGER)");
    db.prepare("INSERT INTO after_failure VALUES (?)").run(42);
    expect(db.prepare("SELECT value FROM after_failure").get()).toEqual({
      value: 42,
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reports a failed checkpoint fallback when a real cursor keeps the main connection busy", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  let rows: Iterator<unknown> | null = null;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    rows = db.prepare("SELECT 1 AS value UNION ALL SELECT 2").iterate();
    rows.next();
    const worker = workerControl.workers.at(-1);

    if (!worker) throw new Error("Expected checkpoint worker");
    await worker.terminate();
    await until(() => errors.length > 0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AggregateError);
    expect(errors[0]?.message).toContain("could not be restored");
  } finally {
    rows?.return?.();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("stops checkpoint ownership before attempting a busy main close", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  }).$client;

  let rows: Iterator<unknown> | null = null;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    rows = db.prepare("SELECT 1 AS value UNION ALL SELECT 2").iterate();
    rows.next();
    const worker = workerControl.workers.at(-1);

    if (!worker) throw new Error("Expected checkpoint worker");
    expect(() => db.close()).toThrow("busy executing a query");
    expect(db.open).toBe(true);
    await until(() => worker.threadId === -1);
    expect(errors).toEqual([]);
    rows.return?.();
    db.exec("CREATE TABLE after_busy_close (value INTEGER)");
    db.prepare("INSERT INTO after_busy_close VALUES (?)").run(42);
    db.close();
    const reopened = createConnection(path).$client;

    try {
      expect(
        reopened.prepare("SELECT value FROM after_busy_close").get(),
      ).toEqual({ value: 42 });
    } finally {
      reopened.close();
    }
  } finally {
    rows?.return?.();

    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(["starting", "ready"])(
  "releases files synchronously when closed with a %s worker",
  async (state) => {
    const { dir, path } = fixture();
    const errors: Error[] = [];

    const db = createConnection(path, {
      backgroundCheckpoint: { onError: (error) => errors.push(error) },
    }).$client;

    try {
      if (state === "ready") {
        await until(
          () => db.pragma("wal_autocheckpoint", { simple: true }) === 0,
        );
      }

      db.exec("CREATE TABLE close_test (value INTEGER)");
      db.prepare("INSERT INTO close_test VALUES (?)").run(42);
      db.close();
      expect(existsSync(`${path}-wal`)).toBe(false);
      expect(existsSync(`${path}-shm`)).toBe(false);
      const moved = `${path}.moved`;
      renameSync(path, moved);
      rmSync(moved);
      rmSync(dir, { recursive: true });
      const worker = workerControl.workers.at(-1);

      if (!worker) throw new Error("Expected checkpoint worker");
      await until(() => worker.threadId === -1);
      expect(existsSync(path)).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      if (db.open) db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("leaves readonly and memory connections outside checkpoint ownership", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const options = {
    backgroundCheckpoint: { onError: (error: Error) => errors.push(error) },
  };

  const memory = createConnection(":memory:", options).$client;

  const reader = createConnection(path, {
    ...options,
    readonly: true,
    cacheSizeKiB: 8192,
    mmapSizeBytes: 0,
  }).$client;

  try {
    await setTimeout(100);
    expect(workerControl.workers).toEqual([]);
    expect(reader.pragma("cache_size", { simple: true })).toBe(-8192);
    expect(reader.pragma("mmap_size", { simple: true })).toBe(0);
    expect(() =>
      reader.exec("CREATE TABLE forbidden (value INTEGER)"),
    ).toThrow();
    expect(errors).toEqual([]);
  } finally {
    memory.close();
    reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("terminates the checkpoint worker if disabling wal_autocheckpoint fails on ready", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const connection = createConnection(path, {
    backgroundCheckpoint: { onError: (error) => errors.push(error) },
  });

  const sqlite = connection.$client;
  const originalPragma = sqlite.pragma.bind(sqlite);

  vi.spyOn(sqlite, "pragma").mockImplementation(((
    source: string,
    options?: unknown,
  ) => {
    if (source === "wal_autocheckpoint = 0") {
      throw new Error("simulated pragma failure");
    }

    return originalPragma(
      source,
      options as Parameters<typeof originalPragma>[1],
    );
  }) as typeof sqlite.pragma);

  try {
    await until(() => errors.length > 0);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("simulated pragma failure");
    const worker = workerControl.workers.at(-1);
    expect(worker).toBeDefined();
    await until(() => worker!.threadId === -1);
  } finally {
    vi.restoreAllMocks();

    if (sqlite.open) sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("emits throttled passive WAL stall warnings without truncating while a reader holds a snapshot", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];
  const warnings: WalCheckpointWarning[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: {
      onError: (error) => errors.push(error),
      onWarn: (warning) => warnings.push(warning),
      intervalMs: 40,
      warnThresholdPages: 16,
      warnStallMs: 120,
      warnThrottleMs: 10_000,
    },
  }).$client;

  const reader = createConnection(path).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec("CREATE TABLE stall_warn_test (value BLOB)");
    db.pragma("wal_checkpoint(TRUNCATE)");
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM stall_warn_test").get();
    db.transaction(() => {
      db.prepare("INSERT INTO stall_warn_test VALUES (?)").run(
        Buffer.alloc(1024 * 1024, 3),
      );
    }).immediate();

    await until(() => warnings.length > 0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.uncheckpointedPages).toBeGreaterThan(16);
    expect(warnings[0]?.stalledMs).toBeGreaterThanOrEqual(100);

    await setTimeout(200);
    expect(warnings).toHaveLength(1);

    reader.exec("ROLLBACK");
    await until(() => {
      const rows = db.pragma("wal_checkpoint(PASSIVE)") as Array<{
        log: number;
        checkpointed: number;
      }>;

      const row = rows[0];

      return (
        row !== undefined && (row.log <= 0 || row.log - row.checkpointed <= 16)
      );
    });
    expect(errors).toEqual([]);
  } finally {
    reader.close();

    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves POSIX WAL locks on -shm when an external process reads the database", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: {
      intervalMs: 40,
      onError: (error) => errors.push(error),
    },
  }).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec("CREATE TABLE lock_preservation_test (value INTEGER)");
    db.prepare("INSERT INTO lock_preservation_test VALUES (?)").run(1);

    await setTimeout(200);

    const shmBefore = statSync(`${path}-shm`);

    const sqliteModule = createRequire(import.meta.url).resolve(
      "better-sqlite3",
    );

    const externalCount = execFileSync(
      process.execPath,
      [
        "-e",
        `const Database = require(process.argv[1]); const ext = new Database(process.argv[2], { readonly: true }); try { const row = ext.prepare("SELECT count(*) AS count FROM lock_preservation_test").get(); console.log(row.count); } finally { ext.close(); }`,
        sqliteModule,
        path,
      ],
      { encoding: "utf8" },
    );

    expect(Number.parseInt(externalCount.trim(), 10)).toBe(1);
    expect(existsSync(`${path}-shm`)).toBe(true);

    const shmAfter = statSync(`${path}-shm`);
    expect(shmAfter.ino).toBe(shmBefore.ino);
    expect(shmAfter.mtimeMs).toBe(shmBefore.mtimeMs);

    db.prepare("INSERT INTO lock_preservation_test VALUES (?)").run(2);
    expect(
      db.prepare("SELECT count(*) AS count FROM lock_preservation_test").get(),
    ).toEqual({ count: 2 });
    expect(errors).toEqual([]);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("tracks INSERT ... RETURNING writes even after a prior passive checkpoint leaves -wal allocated", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: {
      intervalMs: 40,
      warnThresholdPages: 16,
      onError: (error) => errors.push(error),
    },
  }).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec(
      "CREATE TABLE checkpoint_returning (id INTEGER PRIMARY KEY, value BLOB)",
    );
    db.pragma("wal_checkpoint(TRUNCATE)");
    const initialSize = statSync(path).size;

    db.prepare("INSERT INTO checkpoint_returning (value) VALUES (?)").run(
      Buffer.alloc(2 * 1024 * 1024, 1),
    );
    await until(() => {
      const state = readWalHeaderState(path);

      return state.mxFrame > 0 && state.backfill === state.mxFrame;
    });

    const sizeAfterFirst = statSync(path).size;
    expect(sizeAfterFirst).toBeGreaterThan(initialSize);
    const walSizeBefore = statSync(`${path}-wal`).size;

    const inserted = db
      .prepare(
        "INSERT INTO checkpoint_returning (value) VALUES (?) RETURNING id",
      )
      .get(Buffer.alloc(512 * 1024, 2)) as { id: number };

    expect(inserted.id).toBe(2);
    expect(statSync(`${path}-wal`).size).toBe(walSizeBefore);

    const deadline = Date.now() + 2_000;

    while (statSync(path).size === sizeAfterFirst && Date.now() < deadline) {
      await setTimeout(20);
    }

    expect(statSync(path).size).toBeGreaterThan(sizeAfterFirst);
    expect(errors).toEqual([]);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("truncates the WAL inside the checkpoint worker after a clean PASSIVE checkpoint exceeds truncateThresholdBytes", async () => {
  const { dir, path } = fixture();
  const errors: Error[] = [];

  const db = createConnection(path, {
    backgroundCheckpoint: {
      onError: (error) => errors.push(error),
      intervalMs: 100,
      truncateThresholdBytes: 1024 * 1024,
    },
  }).$client;

  const reader = createConnection(path).$client;

  try {
    await until(() => db.pragma("wal_autocheckpoint", { simple: true }) === 0);
    db.exec("CREATE TABLE checkpoint_truncate (value BLOB)");
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM checkpoint_truncate").get();
    db.transaction(() => {
      db.prepare("INSERT INTO checkpoint_truncate VALUES (?)").run(
        Buffer.alloc(5 * 1024 * 1024, 9),
      );
    }).immediate();

    expect(statSync(`${path}-wal`).size).toBeGreaterThan(1024 * 1024);
    reader.exec("ROLLBACK");

    await until(() => {
      const walPath = `${path}-wal`;

      return !existsSync(walPath) || statSync(walPath).size === 0;
    });

    expect(errors).toEqual([]);
  } finally {
    if (reader.open) reader.close();

    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
