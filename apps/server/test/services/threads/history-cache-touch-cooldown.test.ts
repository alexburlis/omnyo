import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  createConnection,
  createProject,
  createThread,
  getThreadHistoryState,
  historyCachePath,
  historySourceIdentity,
  migrate,
  noopNotifier,
  openHistoryCache,
  upsertHost,
} from "@omnyo/db";
import {
  HISTORY_CACHE_TOUCH_COOLDOWN_MS,
  closeHistoryCacheWriter,
  purgeHistoryCacheThread,
  selectUncooledHistoryCacheTouchKeys,
  touchHistoryCache,
} from "../../../src/services/threads/history-cache-writer.js";

describe("selectUncooledHistoryCacheTouchKeys", () => {
  it("deduplicates repeated keys within the cooldown window and allows re-touch after expiry", () => {
    const tracked = new Map<string, number>();

    expect(
      selectUncooledHistoryCacheTouchKeys(tracked, ["a", "b", "a"], 1_000),
    ).toEqual(["a", "b"]);

    expect(
      selectUncooledHistoryCacheTouchKeys(
        tracked,
        ["a", "b", "c"],
        1_000 + HISTORY_CACHE_TOUCH_COOLDOWN_MS - 1,
      ),
    ).toEqual(["c"]);

    expect(
      selectUncooledHistoryCacheTouchKeys(
        tracked,
        ["a", "b"],
        1_000 + HISTORY_CACHE_TOUCH_COOLDOWN_MS,
      ),
    ).toEqual(["a", "b"]);
  });

  it("bounds tracked keys at maxTrackedKeys using LRU eviction order", () => {
    const tracked = new Map<string, number>();
    selectUncooledHistoryCacheTouchKeys(
      tracked,
      ["k1", "k2", "k3"],
      100,
      60_000,
      3,
    );
    selectUncooledHistoryCacheTouchKeys(tracked, ["k4"], 200, 60_000, 3);

    expect(tracked.size).toBe(3);
    expect(tracked.has("k1")).toBe(false);
    expect(tracked.has("k2")).toBe(true);
    expect(tracked.has("k3")).toBe(true);
    expect(tracked.has("k4")).toBe(true);
  });

  it("resets touch cooldown only for the purged thread and untagged keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnyo-hc-cooldown-"));
    const primaryPath = join(dir, "app.db");
    const db = createConnection(primaryPath);
    migrate(db);
    const cachePath = historyCachePath(primaryPath);
    const sourceIdentity = historySourceIdentity(primaryPath);
    const cache = openHistoryCache(cachePath);

    const seedRecord = (key: string, threadId: string) => {
      cache.put({
        key,
        threadId,
        sourceIdentity,
        rewriteEpoch: getThreadHistoryState(db, threadId).rewriteEpoch,
        kind: "root",
        body: "{}",
        createdAt: 1,
        expiresAt: null,
        sequence: 1,
      });
    };

    const readAccessedAt = (key: string): number | undefined => {
      const reader = new Database(cachePath, { readonly: true });

      try {
        const row = reader
          .prepare<[string], { lastAccessedAt: number }>(
            "SELECT last_accessed_at AS lastAccessedAt FROM history_cache_records WHERE key = ?",
          )
          .get(key);

        return row?.lastAccessedAt;
      } finally {
        reader.close();
      }
    };

    const setAccessedAt = (key: string, value: number): void => {
      const writer = new Database(cachePath);

      try {
        writer
          .prepare(
            "UPDATE history_cache_records SET last_accessed_at = ? WHERE key = ?",
          )
          .run(value, key);
      } finally {
        writer.close();
      }
    };

    try {
      const host = upsertHost(db, noopNotifier, { name: "cooldown-host" });

      const { project } = createProject(db, noopNotifier, {
        name: "cooldown-project",
        source: { type: "local_path", hostId: host.id, path: "/inert/root" },
      });

      const threadA = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const threadB = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const threadU = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      seedRecord("k-a", threadA.id);
      seedRecord("k-b", threadB.id);
      seedRecord("k-u", threadU.id);

      await touchHistoryCache(db, ["k-a"], threadA.id);
      await touchHistoryCache(db, ["k-b"], threadB.id);
      await touchHistoryCache(db, ["k-u"]);

      setAccessedAt("k-a", 2);
      setAccessedAt("k-b", 2);
      setAccessedAt("k-u", 2);

      await purgeHistoryCacheThread(db, threadA.id);
      seedRecord("k-a", threadA.id);
      setAccessedAt("k-a", 2);

      await touchHistoryCache(db, ["k-a"], threadA.id);
      await touchHistoryCache(db, ["k-b"], threadB.id);
      await touchHistoryCache(db, ["k-u"]);

      expect(readAccessedAt("k-a")).toBeGreaterThan(2);
      expect(readAccessedAt("k-u")).toBeGreaterThan(2);
      expect(readAccessedAt("k-b")).toBe(2);
    } finally {
      cache.close();
      await closeHistoryCacheWriter(db);
      db.$client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
