import { readFileSync } from "node:fs";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { expect, it } from "vitest";
import {
  botInvestigationCompletions,
  botInvestigationEffects,
  createConnection,
  createThread,
  environmentRepoMembers,
  migrate,
  noopNotifier,
  projectRepoMembers,
} from "../src/index.js";
import { rewindRepositoryMembers, withDb } from "./helpers/rewind.js";

const journal = JSON.parse(
  readFileSync(
    new URL("../drizzle/meta/_journal.json", import.meta.url),
    "utf8",
  ),
) as { entries: { tag: string; when: number }[] };

const membersMigration = journal.entries.find((entry) =>
  entry.tag.endsWith("_repository_members"),
)!.when;

it("adds repository members without changing existing conversations, exclusions or pending work", () => {
  withDb(createConnection(":memory:"), (db) => {
    migrate(db);
    rewindRepositoryMembers(db);
    const sql = db.$client;
    sql
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(membersMigration);

    const make = () =>
      createThread(db, noopNotifier, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "test-provider",
        status: "pending",
      });

    const ordinary = make();
    const privateThread = make();
    sql
      .prepare("UPDATE threads SET protection_digest = 'reserved' WHERE id=?")
      .run(privateThread.id);
    sql.exec(
      "INSERT INTO protected_native_sessions(provider_id,session_id) VALUES('test-provider','excluded')",
    );

    sql
      .prepare(
        "INSERT INTO work_handoffs(request_id,thread_id,state) VALUES('request',?,'pending')",
      )
      .run(privateThread.id);

    const read = () =>
      sql
        .prepare(
          "SELECT id, status, protection_digest FROM threads WHERE id IN (?,?) ORDER BY id",
        )
        .all(ordinary.id, privateThread.id);

    const investigation = {
      operationId: "op",
      binding: "bound",
      worker: privateThread.id,
      hostIdentity: "host",
      issued: 1,
    };

    const effect = {
      effectId: "effect",
      operationId: investigation.operationId,
    };

    db.insert(botInvestigationCompletions).values(investigation).run();
    db.insert(botInvestigationEffects).values(effect).run();
    const before = read();
    expect(before).toHaveLength(2);

    migrate(db);
    expect(db.select().from(projectRepoMembers).all()).toEqual([]);
    expect(db.select().from(environmentRepoMembers).all()).toEqual([]);

    const member = {
      id: "client",
      projectId: PERSONAL_PROJECT_ID,
      hostId: "host-a",
      environmentId: "env-a",
      path: "/workspace/client",
      branch: "review",
      pin: "a".repeat(40),
      sourceIdentity: "source-a",
      ownership: "create",
      state: "uncertain",
      revision: 1,
      updatedAt: 1,
    } as const;

    db.insert(environmentRepoMembers).values(member).run();

    migrate(db);
    expect(read()).toEqual(before);
    expect(db.select().from(botInvestigationCompletions).all()).toEqual([
      { ...investigation, result: null, settlementId: null },
    ]);
    expect(db.select().from(botInvestigationEffects).all()).toEqual([
      { ...effect, outcome: null },
    ]);
    expect(
      sql
        .prepare(
          "SELECT thread_id,state FROM work_handoffs WHERE request_id='request'",
        )
        .get(),
    ).toEqual({ thread_id: privateThread.id, state: "pending" });
    expect(
      sql
        .prepare(
          "SELECT provider_id, session_id FROM protected_native_sessions",
        )
        .all(),
    ).toEqual([{ provider_id: "test-provider", session_id: "excluded" }]);
    expect(() =>
      sql
        .prepare("UPDATE threads SET protection_digest=NULL WHERE id=?")
        .run(privateThread.id),
    ).toThrow("Protected thread scope is immutable");
    const second = { ...member, id: "other", environmentId: "env-b" };
    expect(() =>
      db.insert(environmentRepoMembers).values(second).run(),
    ).toThrow(/UNIQUE/);
    db.update(environmentRepoMembers).set({ state: "retired" }).run();
    db.insert(environmentRepoMembers).values(second).run();
    expect(db.select().from(environmentRepoMembers).all()).toHaveLength(2);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
  });
});
