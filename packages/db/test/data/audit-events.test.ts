import { describe, expect, it } from "vitest";
import { appendAuditEvent, listAuditEvents } from "../../src/index.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";
import { withDb } from "../helpers/rewind.js";

const event = {
  actorUserId: "member_a",
  actorRole: "member",
  action: "thread.read",
  resourceKind: "thread",
  resourceId: "thread_a",
  outcome: "deny",
} as const;

describe("audit events", () => {
  it("appends immutable events and rejects raw updates, deletes and replacements", () => {
    withDb(createMigratedConnection(), (db) => {
      const row = appendAuditEvent(db, {
        ...event,
        id: "event_a",
        createdAt: 1,
      });

      expect(row.detailJson).toBe("{}");
      expect(() =>
        db.$client
          .prepare("UPDATE audit_events SET outcome = 'allow' WHERE id = ?")
          .run(row.id),
      ).toThrow("append-only");

      expect(() =>
        db.$client.prepare("DELETE FROM audit_events WHERE id = ?").run(row.id),
      ).toThrow("append-only");

      expect(() =>
        db.$client
          .prepare(
            "INSERT OR REPLACE INTO audit_events SELECT * FROM audit_events WHERE id = ?",
          )
          .run(row.id),
      ).toThrow("append-only");

      expect(() =>
        appendAuditEvent(db, { ...event, detailJson: "not-json" }),
      ).toThrow();

      expect(listAuditEvents(db)).toEqual([row]);
    });
  });

  it("filters actor and resource history with bounded chronological reads", () => {
    withDb(createMigratedConnection(), (db) => {
      appendAuditEvent(db, { ...event, createdAt: 1 });

      const latest = appendAuditEvent(db, {
        ...event,
        createdAt: 2,
        outcome: "allow",
      });

      appendAuditEvent(db, {
        ...event,
        actorUserId: "member_b",
        resourceId: "thread_b",
        createdAt: 3,
      });

      expect(
        listAuditEvents(db, {
          actorUserId: "member_a",
          resourceKind: "thread",
          resourceId: "thread_a",
          limit: 1,
        }),
      ).toEqual([latest]);

      expect(listAuditEvents(db, { beforeCreatedAt: 2 })).toHaveLength(1);
      expect(() => listAuditEvents(db, { limit: 0 })).toThrow();
    });
  });
});
