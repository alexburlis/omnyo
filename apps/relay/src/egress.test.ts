import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openRelayDatabase, type RelayDatabase } from "./db.js";
import { createEgressCounter } from "./egress.js";
import { sourceMigrationDirectories } from "./migrations.js";

let database: RelayDatabase;

beforeEach(() => {
  database = openRelayDatabase(":memory:", sourceMigrationDirectories());
  database.sqlite
    .prepare(
      "INSERT INTO user (id, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("u1", "Owner", "owner@example.com", 1, 1);
});

afterEach(() => {
  database.close();
});

function storedBytes(userId: string, month: string): number | null {
  const row = database.sqlite
    .prepare(
      "SELECT bytes FROM relay_egress_month WHERE user_id = ? AND month = ?",
    )
    .get(userId, month) as { bytes: number } | undefined;

  return row?.bytes ?? null;
}

describe("egress counter", () => {
  it("uses the owner override for enforcement and reporting only for that account", () => {
    const counter = createEgressCounter({
      sqlite: database.sqlite,
      capBytes: 100,
      adminUserId: "u1",
      now: () => Date.UTC(2026, 11, 26),
    });

    counter.add("u1", 1_000_000_000_000);
    counter.add("u2", 101);
    expect(counter.usage("u1").capBytes).toBe(1_000_000_000_000);
    expect(counter.usage("u2").capBytes).toBe(100);
    expect(counter.isOverCap("u1")).toBe(false);
    expect(counter.isOverCap("u2")).toBe(true);
    counter.add("u1", 1);
    expect(counter.isOverCap("u1")).toBe(true);
  });

  it("keeps a running monthly total, flushes it and reloads it at startup", () => {
    let at = Date.UTC(2026, 10, 30, 23, 59);

    const options = { sqlite: database.sqlite, capBytes: 100, now: () => at };
    const counter = createEgressCounter(options);

    counter.add("u1", 60, "machine.up");
    expect(storedBytes("u1", "2026-11")).toBeNull();
    counter.flush();
    expect(storedBytes("u1", "2026-11")).toBe(60);

    const restarted = createEgressCounter(options);
    restarted.add("u1", 40);
    expect(restarted.isOverCap("u1")).toBe(false);
    restarted.flush();
    expect(createEgressCounter(options).isOverCap("u1")).toBe(false);
    restarted.add("u1", 1);
    expect(restarted.isOverCap("u1")).toBe(true);
    expect(restarted.usage("u1")).toEqual({
      userId: "u1",
      month: "2026-11",
      bytes: 101,
      breakdown: { "machine.up": 60, unknown: 41 },
      capBytes: 100,
      resetsAt: new Date(Date.UTC(2026, 11, 1)),
    });

    at = Date.UTC(2026, 11, 1, 0, 1);
    expect(restarted.isOverCap("u1")).toBe(false);
    expect(storedBytes("u1", "2026-11")).toBe(101);
    expect(restarted.usage("u1").bytes).toBe(0);
  });

  it("retries a failed month load without charging the previous month's bytes", () => {
    let at = Date.UTC(2026, 10, 30);

    const counter = createEgressCounter({
      sqlite: database.sqlite,
      capBytes: 100,
      now: () => at,
    });

    counter.add("u1", 90);
    database.sqlite
      .prepare(
        "INSERT INTO relay_egress_month (user_id,month,bytes,breakdown) VALUES ('u1','2026-12',20,'invalid')",
      )
      .run();
    at = Date.UTC(2026, 11, 1);
    expect(() => counter.usage("u1")).toThrow(SyntaxError);
    database.sqlite
      .prepare(
        "UPDATE relay_egress_month SET breakdown='{}' WHERE month='2026-12'",
      )
      .run();
    counter.add("u1", 5);
    counter.flush();
    expect(storedBytes("u1", "2026-11")).toBe(90);
    expect(storedBytes("u1", "2026-12")).toBe(25);
  });

  it("uses the same instant for the billing month and its reset", () => {
    const boundary = Date.UTC(2026, 11, 1);
    let at = boundary - 2;

    const counter = createEgressCounter({
      sqlite: database.sqlite,
      capBytes: 100,
      now: () => at++,
    });

    expect(counter.usage("u1")).toMatchObject({
      month: "2026-11",
      resetsAt: new Date(boundary),
    });
    expect(counter.usage("u1").month).toBe("2026-12");
  });

  it("keeps historical bytes separate from measurements after upgrade", () => {
    database.sqlite
      .prepare(
        "INSERT INTO relay_egress_month (user_id, month, bytes) VALUES ('u1','1970-01',42)",
      )
      .run();
    const options = { sqlite: database.sqlite, capBytes: 50, now: () => 0 };
    const counter = createEgressCounter(options);
    counter.add("u1", 12, "models.down");
    counter.flush();
    const restored = createEgressCounter(options);
    expect(restored.usage("u1")).toMatchObject({
      bytes: 54,
      breakdown: { unknown: 42, "models.down": 12 },
    });
    expect(restored.isOverCap("u1")).toBe(true);
  });

  it("keeps used bytes when a higher monthly allowance restores access", () => {
    const options = {
      sqlite: database.sqlite,
      now: () => Date.UTC(2026, 11, 20),
    };

    const previous = createEgressCounter({
      ...options,
      capBytes: 100_000_000_000,
    });

    previous.add("u1", 100_000_000_001);
    previous.flush();
    expect(previous.isOverCap("u1")).toBe(true);

    const raised = createEgressCounter({
      ...options,
      capBytes: 150_000_000_000,
    });

    expect(raised.usage("u1").bytes).toBe(100_000_000_001);
    expect(raised.isOverCap("u1")).toBe(false);
    raised.add("u1", 50_000_000_000);
    expect(raised.isOverCap("u1")).toBe(true);
  });

  it("skips rows for users that no longer exist", () => {
    const counter = createEgressCounter({
      sqlite: database.sqlite,
      capBytes: 100,
      now: () => 0,
    });

    counter.add("gone", 5);
    counter.flush();
    expect(storedBytes("gone", "1970-01")).toBeNull();
  });
});
