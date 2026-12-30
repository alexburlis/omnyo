import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { registerPluginDatabaseForBackgroundCheckpoint } from "./plugin-db-checkpoint-worker.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("registerPluginDatabaseForBackgroundCheckpoint", () => {
  it("returns a no-op unregister for in-memory or empty paths", () => {
    const u1 = registerPluginDatabaseForBackgroundCheckpoint(":memory:");
    const u2 = registerPluginDatabaseForBackgroundCheckpoint("");
    expect(() => u1()).not.toThrow();
    expect(() => u2()).not.toThrow();
  });

  it("checkpoints a WAL plugin database off the main thread and tears down cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-plugin-ckpt-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "data.db");

    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("wal_autocheckpoint = 0");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT)");
    const insert = db.prepare("INSERT INTO items (body) VALUES (?)");
    const chunk = "x".repeat(4096);

    const insertMany = db.transaction(() => {
      for (let i = 0; i < 600; i += 1) {
        insert.run(chunk);
      }
    });

    insertMany();

    const walPath = `${dbPath}-wal`;
    expect(statSync(walPath).size).toBeGreaterThan(2 * 1024 * 1024);

    const unregister = registerPluginDatabaseForBackgroundCheckpoint(dbPath);

    try {
      const deadline = Date.now() + 15_000;
      let checkpointed = false;

      while (Date.now() < deadline) {
        if (statSync(dbPath).size > 1024 * 1024) {
          checkpointed = true;
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      expect(checkpointed).toBe(true);

      const count = db.prepare("SELECT COUNT(*) AS n FROM items").get() as {
        n: number;
      };

      expect(count.n).toBe(600);
    } finally {
      unregister();
      db.close();
    }
  }, 20_000);

  it("truncates a WAL exceeding 8 MB", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-plugin-ckpt-trunc-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "data.db");

    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("wal_autocheckpoint = 0");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT)");
    const insert = db.prepare("INSERT INTO items (body) VALUES (?)");
    const chunk = "y".repeat(4096);

    const insertMany = db.transaction(() => {
      for (let i = 0; i < 2400; i += 1) {
        insert.run(chunk);
      }
    });

    insertMany();

    const walPath = `${dbPath}-wal`;
    expect(statSync(walPath).size).toBeGreaterThan(8 * 1024 * 1024);

    const unregister = registerPluginDatabaseForBackgroundCheckpoint(dbPath);

    try {
      const deadline = Date.now() + 15_000;
      let truncated = false;

      while (Date.now() < deadline) {
        try {
          if (statSync(walPath).size < 1024 * 1024) {
            truncated = true;
            break;
          }
        } catch {
          truncated = true;
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      expect(truncated).toBe(true);
    } finally {
      unregister();
      db.close();
    }
  }, 20_000);

  it("upgrades and compacts a bloated legacy auto_vacuum=0 database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-plugin-ckpt-legacy-"));
    tempDirs.push(dir);
    const dbPath = join(dir, "data.db");

    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("auto_vacuum = NONE");
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, body TEXT)");
    const insert = db.prepare("INSERT INTO items (body) VALUES (?)");
    const chunk = "z".repeat(4096);

    db.transaction(() => {
      for (let i = 0; i < 4500; i += 1) {
        insert.run(chunk);
      }
    })();
    db.exec("DELETE FROM items WHERE id > 10");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const beforeSize = statSync(dbPath).size;
    expect(db.pragma("auto_vacuum", { simple: true })).toBe(0);
    expect(beforeSize).toBeGreaterThan(16 * 1024 * 1024);

    const unregister = registerPluginDatabaseForBackgroundCheckpoint(dbPath);

    try {
      const deadline = Date.now() + 15_000;
      let upgraded = false;

      while (Date.now() < deadline) {
        if (statSync(dbPath).size < beforeSize / 2) {
          upgraded = true;
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      expect(upgraded).toBe(true);
      const reopened = new Database(dbPath, { readonly: true });

      try {
        expect(reopened.pragma("auto_vacuum", { simple: true })).toBe(2);
      } finally {
        reopened.close();
      }
    } finally {
      unregister();
      db.close();
    }
  }, 20_000);
});
