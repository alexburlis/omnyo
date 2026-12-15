import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  botInvestigationCompletions,
  botInvestigationEffects,
  migrate,
  submissionReceipts,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "./helpers/migrated-connection.js";
import { dropBotInvestigationReceipts, withDb } from "./helpers/rewind.js";

const journal = JSON.parse(
  readFileSync(
    new URL("../drizzle/meta/_journal.json", import.meta.url),
    "utf8",
  ),
) as { entries: { tag: string; when: number }[] };

const receiptMigration = journal.entries.find((entry) =>
  entry.tag.endsWith("_bot_investigation_receipts"),
)!.when;

function precedingSchema(db: DbConnection) {
  dropBotInvestigationReceipts(db);
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(receiptMigration);
}

describe("Core investigation receipts", () => {
  it("preserves previous submissions and pending effects across upgrades and repeat opens", () => {
    withDb(createMigratedConnection(), (db) => {
      precedingSchema(db);

      const prior = {
        actorKey: "private",
        submissionId: "previous",
        action: "thread-message" as const,
        intentDigest: "original",
        threadId: "thread",
        queuedMessageId: "message",
        acceptedAt: 1,
      };

      db.insert(submissionReceipts).values(prior).run();
      migrate(db);
      expect(db.select().from(botInvestigationCompletions).all()).toEqual([]);
      expect(db.select().from(botInvestigationEffects).all()).toEqual([]);

      const operation = {
        operationId: "operation",
        binding: "intent",
        worker: "worker",
        hostIdentity: "device",
      };

      const effect = {
        effectId: "command",
        operationId: operation.operationId,
      };

      db.insert(botInvestigationCompletions).values(operation).run();
      db.insert(botInvestigationEffects).values(effect).run();
      migrate(db);

      expect(db.select().from(submissionReceipts).all()).toEqual([prior]);
      expect(db.select().from(botInvestigationCompletions).all()).toEqual([
        { ...operation, issued: 0, result: null, settlementId: null },
      ]);
      expect(db.select().from(botInvestigationEffects).all()).toEqual([
        { ...effect, outcome: null },
      ]);
      expect(
        db.$client.pragma("index_info(bot_investigation_pending)"),
      ).toEqual([
        expect.objectContaining({ name: "operation_id" }),
        expect.objectContaining({ name: "outcome" }),
      ]);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    });
  });

  it("keeps workers, effects and settlements unique and disallows partial or orphaned results", () => {
    withDb(createMigratedConnection(), (db) => {
      const sqlite = db.$client;

      const accept = sqlite.prepare(
        "INSERT INTO bot_investigation_completions(operation_id,binding,worker,host_identity) VALUES (?, 'binding', ?, 'host')",
      );

      const finish = sqlite.prepare(
        "UPDATE bot_investigation_completions SET result=?,settlement_id=? WHERE operation_id=?",
      );

      const register = sqlite.prepare(
        "INSERT INTO bot_investigation_effects(effect_id,operation_id,outcome) VALUES (?,?,?)",
      );

      accept.run("one", "worker-a");
      accept.run("two", "worker-b");
      expect(() => accept.run("one", "worker-c")).toThrow(/UNIQUE/);
      expect(() => accept.run("three", "worker-a")).toThrow(/UNIQUE/);
      expect(() => finish.run("report", null, "one")).toThrow(/CHECK/);
      expect(() => finish.run(null, "receipt", "one")).toThrow(/CHECK/);
      finish.run("report", "receipt", "one");
      expect(() => finish.run("other", "receipt", "two")).toThrow(/UNIQUE/);
      expect(() => register.run("orphan", "unknown", null)).toThrow(
        /FOREIGN KEY/,
      );
      expect(() => register.run("invalid", "two", "unknown")).toThrow(/CHECK/);

      for (const outcome of ["completed", "failed", "stopped"])
        register.run(outcome, "two", outcome);
      expect(() => register.run("failed", "one", null)).toThrow(/UNIQUE/);
      expect(() =>
        sqlite.exec(
          "DELETE FROM bot_investigation_completions WHERE operation_id='two'",
        ),
      ).toThrow(/FOREIGN KEY/);
      expect(sqlite.pragma("foreign_key_check")).toEqual([]);
    });
  });

  it("rolls back a conflicting upgrade without claiming success or replacing existing data", () => {
    withDb(createMigratedConnection(), (db) => {
      precedingSchema(db);
      const sqlite = db.$client;
      sqlite.exec(
        "CREATE TABLE bot_investigation_effects (legacy TEXT); INSERT INTO bot_investigation_effects VALUES ('keep')",
      );
      expect(() => migrate(db)).toThrow();
      expect(
        sqlite.prepare("SELECT legacy FROM bot_investigation_effects").get(),
      ).toEqual({ legacy: "keep" });
      expect(
        sqlite
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE name='bot_investigation_completions'",
          )
          .get(),
      ).toBeUndefined();
      expect(
        sqlite
          .prepare("SELECT 1 FROM __drizzle_migrations WHERE created_at=?")
          .get(receiptMigration),
      ).toBeUndefined();
    });
  });
});
