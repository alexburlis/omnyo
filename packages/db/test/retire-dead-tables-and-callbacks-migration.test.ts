import { describe, expect, it } from "vitest";
import {
  createConnection,
  createProject,
  createThread,
  listThreadCallbacks,
  migrate,
  noopNotifier,
  upsertHost,
} from "../src/index.js";
import { rewindMultiUserTeams } from "./helpers/rewind.js";

const RETIRE_MIGRATION_WHEN = 1795638421768;

function tableExists(
  db: ReturnType<typeof createConnection>,
  tableName: string,
): boolean {
  return (
    db.$client
      .prepare<[string], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(tableName) !== undefined
  );
}

describe("0178_retire_dead_tables_and_callbacks", () => {
  it("drains legacy thread_callbacks into thread_waits and drops the retired tables", () => {
    const db = createConnection(":memory:");

    try {
      migrate(db);
      const host = upsertHost(db, noopNotifier, { name: "retire-migration" });

      const { project } = createProject(db, noopNotifier, {
        name: "retire-migration",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/retire-migration",
        },
      });

      const chatWaiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "Chat waiter",
      });

      const sourceThread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "Source chat",
      });

      const externalWaiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "External waiter",
      });

      const collidingWaiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "Colliding waiter",
      });

      const closedWaiter = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "Closed wait waiter",
      });

      db.$client.exec(`
        CREATE TABLE thread_callbacks (
          thread_id text PRIMARY KEY NOT NULL REFERENCES threads(id) ON DELETE cascade,
          id text NOT NULL,
          source_thread_id text,
          source_title text NOT NULL,
          reason text NOT NULL,
          created_at integer NOT NULL,
          after_seq integer NOT NULL,
          match_text text NOT NULL
        );
        CREATE TABLE thread_timeline_records (
          key text PRIMARY KEY NOT NULL,
          thread_id text NOT NULL
        );
        CREATE TABLE thread_conversation_outlines (
          thread_id text PRIMARY KEY NOT NULL
        );
        CREATE TABLE app_settings (
          id text PRIMARY KEY NOT NULL,
          updated_at integer NOT NULL
        );
      `);

      const insertCallback = db.$client.prepare(`
        INSERT INTO thread_callbacks (
          thread_id, id, source_thread_id, source_title, reason, created_at, after_seq, match_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const longReason = "r".repeat(90);

      insertCallback.run(
        chatWaiter.id,
        "cb_chat",
        sourceThread.id,
        "Source chat",
        longReason,
        1_000,
        7,
        "[omnyo callback cb_chat]",
      );
      insertCallback.run(
        externalWaiter.id,
        "cb_ext",
        null,
        "CI pipeline",
        "Wait for CI",
        2_000,
        0,
        "[omnyo callback cb_ext]",
      );
      insertCallback.run(
        collidingWaiter.id,
        "cb_collide",
        sourceThread.id,
        "Source chat",
        "Should be skipped because an open wait already exists",
        3_000,
        4,
        "[omnyo callback cb_collide]",
      );
      insertCallback.run(
        closedWaiter.id,
        "cb_after_closed",
        sourceThread.id,
        "Source chat",
        "Wait after closed generation",
        4_000,
        9,
        "[omnyo callback cb_after_closed]",
      );

      const insertWait = db.$client.prepare(`
        INSERT INTO thread_waits (
          id, thread_id, key, generation, kind, status, readiness, created_by,
          owner_accepted, for_text, marker, deadline, chain_start_at, check_count,
          covers_receipt_ids, closed_reason, created_at, updated_at, closed_at
        ) VALUES (?, ?, ?, ?, 'chat', ?, 'all', 'agent', 0, ?, ?, ?, ?, 0, '[]', ?, ?, ?, ?)
      `);

      insertWait.run(
        "wait_existing_open",
        collidingWaiter.id,
        `callback:${sourceThread.id}`,
        1,
        "live",
        "Existing live wait",
        "[omnyo wait existing]",
        9_000,
        1_000,
        null,
        1_000,
        1_000,
        null,
      );
      insertWait.run(
        "wait_existing_closed",
        closedWaiter.id,
        `callback:${sourceThread.id}`,
        2,
        "closed",
        "Old closed wait",
        "[omnyo wait old]",
        9_000,
        1_000,
        "satisfied",
        1_000,
        2_000,
        2_000,
      );

      rewindMultiUserTeams(db);
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(RETIRE_MIGRATION_WHEN);

      migrate(db);

      expect(tableExists(db, "thread_callbacks")).toBe(false);
      expect(tableExists(db, "thread_timeline_records")).toBe(false);
      expect(tableExists(db, "thread_conversation_outlines")).toBe(false);
      expect(tableExists(db, "app_settings")).toBe(false);

      expect(listThreadCallbacks(db, chatWaiter.id)).toMatchObject([
        {
          id: `wait_cb_${chatWaiter.id}_cb_chat`,
          threadId: chatWaiter.id,
          sourceThreadId: sourceThread.id,
          sourceTitle: "Source chat",
          reason: longReason.slice(0, 60),
          matchText: "[omnyo callback cb_chat]",
          afterSeq: 7,
          createdAt: 1_000,
        },
      ]);

      expect(listThreadCallbacks(db, externalWaiter.id)).toMatchObject([
        {
          id: `wait_cb_${externalWaiter.id}_cb_ext`,
          threadId: externalWaiter.id,
          sourceThreadId: null,
          sourceTitle: "CI pipeline",
          reason: "Wait for CI",
          matchText: "[omnyo callback cb_ext]",
          afterSeq: 0,
          createdAt: 2_000,
        },
      ]);

      const collidingWaits = db.$client
        .prepare<[string], { id: string; status: string }>(
          "SELECT id, status FROM thread_waits WHERE thread_id = ? ORDER BY id",
        )
        .all(collidingWaiter.id);

      expect(collidingWaits).toEqual([
        { id: "wait_existing_open", status: "live" },
      ]);

      const closedThreadWaits = db.$client
        .prepare<[string], { id: string; generation: number; status: string }>(
          "SELECT id, generation, status FROM thread_waits WHERE thread_id = ? ORDER BY generation",
        )
        .all(closedWaiter.id);

      expect(closedThreadWaits).toEqual([
        { id: "wait_existing_closed", generation: 2, status: "closed" },
        {
          id: `wait_cb_${closedWaiter.id}_cb_after_closed`,
          generation: 3,
          status: "live",
        },
      ]);

      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.$client.close();
    }
  });
});
