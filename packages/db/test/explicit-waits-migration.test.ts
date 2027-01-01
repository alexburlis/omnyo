import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  createConnection,
  createProject,
  createThread,
  migrate,
  noopNotifier,
  upsertHost,
} from "../src/index.js";
import { rewindExplicitWaits, withDb } from "./helpers/rewind.js";

it.each(["fresh", "upgrade"])(
  "preserves legacy ownership and enforces scoped uniqueness (%s)",
  (mode) => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      const sql = db.$client;
      const host = upsertHost(db, noopNotifier, { name: "waits" });

      const { project } = createProject(db, noopNotifier, {
        name: "waits",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/explicit-waits",
        },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      if (mode === "upgrade") {
        rewindExplicitWaits(db);

        const journal = JSON.parse(
          readFileSync(
            new URL("../drizzle/meta/_journal.json", import.meta.url),
            "utf8",
          ),
        );

        const stamp = journal.entries.find(
          (r: { idx: number }) => r.idx === 195,
        ).when;

        sql
          .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
          .run(stamp);
      }

      const add = (id: string) =>
        sql
          .prepare(`INSERT INTO thread_waits
      (id,thread_id,key,generation,kind,status,readiness,created_by,owner_accepted,for_text,marker,chain_start_at,check_count,covers_receipt_ids,created_at,updated_at)
      VALUES (?,?,?,1,'event','live','all','agent',0,'test',?,1,0,'[]',1,1)`)
          .run(id, thread.id, id, id);

      add("a");
      add("b");
      add("c");
      migrate(db);
      expect(
        sql
          .prepare(
            "SELECT count(*) n FROM thread_waits WHERE explicit_phase IS NULL AND status='live'",
          )
          .get(),
      ).toEqual({ n: 3 });

      const columns = sql
        .prepare("SELECT name FROM pragma_table_info('thread_waits')")
        .all() as Array<{ name: string }>;

      expect(columns.map((c) => c.name)).toContain("explicit_waiting_on");

      const move = sql.prepare(
        "UPDATE thread_waits SET explicit_phase=?, owner_turn_id='t',yield_request_key=?, yield_call_id=? WHERE id=?",
      );

      move.run("yielding", "req", "call", "a");

      for (const phase of ["waiting", "yielding", "claimed"])
        expect(() => move.run(phase, "second", "other", "b")).toThrow(
          /unique/i,
        );
      move.run("accepted", "req", "call", "a");
      expect(() => move.run("waiting", "req", "other", "b")).toThrow(/unique/i);
      expect(() => move.run("waiting", "second", "call", "b")).toThrow(
        /unique/i,
      );
      move.run("waiting", "second", "other", "b");

      const result = sql.prepare(`INSERT INTO thread_wait_results
     (id,thread_id,marker,text,late,received_at,handle_kind,correlation_id,producer_attempt)
     VALUES (?,?,'internal','',0,1,'chat','chat-1',?)`);

      result.run("r1", thread.id, 1);
      expect(() => result.run("r2", thread.id, 1)).toThrow(/unique/i);
      result.run("r2", thread.id, 2);
      expect(sql.pragma("foreign_key_check")).toEqual([]);
    });
  },
);
