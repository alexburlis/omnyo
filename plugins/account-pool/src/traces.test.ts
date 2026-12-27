import { randomUUID } from "node:crypto";
import { PoolTelemetry, TELEMETRY_MIGRATION } from "./telemetry.js";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RequestTraces,
  TRACE_MIGRATION,
  reviewEventSchema,
  traceListSchema,
} from "./traces.js";

describe("local cancellation traces", () => {
  let now: number;
  let db: Database.Database;
  let traces: RequestTraces;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 1_800_000_000_000;
    db = new Database(":memory:");
    db.exec(TRACE_MIGRATION);
    traces = new RequestTraces(db, () => now);
  });
  afterEach(() => {
    traces.dispose();
    db.close();
    vi.useRealTimers();
  });

  it("keeps the first cancellation and the next attempt in order across a restart", () => {
    const request = traces.request(randomUUID());
    const first = request(1);
    first.headers(503);
    first.end("pool-discard");
    const second = request(2);
    second.headers(200);
    vi.advanceTimersByTime(23);
    second.byte();
    vi.advanceTimersByTime(14);
    second.byte();
    first.end("client-abort");
    second.end("client-cancel");
    second.end("upstream-error");
    second.byte();
    traces.dispose();
    traces = new RequestTraces(db, () => now);
    const report = traceListSchema.parse(traces.list());
    expect(report.traces).toHaveLength(1);
    expect(
      report.traces[0]?.events.map((e) => [e.attempt, e.kind, e.elapsedMs]),
    ).toEqual([
      [1, "attempt", 0],
      [1, "headers", 0],
      [1, "pool-discard", 0],
      [2, "pool-retry", 0],
      [2, "headers", 0],
      [2, "first-byte", 23],
      [2, "last-byte", 37],
      [2, "client-cancel", 37],
    ]);
  });

  it("forgets successful traces on restart, expires failures without new traffic and stops the timer", () => {
    const success = traces.request(randomUUID())(1);
    success.end("stream-end");
    traces.review({
      reviewKey: randomUUID(),
      phase: "completed",
      status: "approved",
      startedAtMs: now,
      completedAtMs: now,
    });
    traces.request(randomUUID())(1).end("pool-stop");
    expect(traces.list().traces).toHaveLength(3);
    traces.dispose();
    expect(vi.getTimerCount()).toBe(0);
    traces = new RequestTraces(db, () => now);
    expect(traces.list().traces).toHaveLength(1);
    now += 86_400_000;
    vi.advanceTimersByTime(60_000);
    expect(traces.list().traces).toEqual([]);
    expect(
      db.prepare("SELECT count(*) FROM pool_interruptions").pluck().get(),
    ).toBe(0);
  });

  it("keeps completion terminal across out-of-order notifications without retaining wire keys", () => {
    const fields = { reviewKey: randomUUID(), startedAtMs: now - 90_000 };

    const end = {
      ...fields,
      phase: "completed",
      status: "timedOut",
      completedAtMs: now,
    } as const;

    expect(traces.review(end)).toBe(true);
    traces.review({ ...fields, phase: "started", status: "inProgress" });
    traces.review({ ...end, status: "approved" });
    const rows = traces.list().traces;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.events.map((e) => e.kind)).toEqual([
      "review-start",
      "timed-out",
    ]);
    expect(rows[0]?.events[1]?.elapsedMs).toBe(90_000);
    expect(
      JSON.stringify(db.prepare("SELECT * FROM pool_interruptions").all()),
    ).not.toContain(fields.reviewKey);
    expect(
      reviewEventSchema.safeParse({ ...end, rationale: "private message" })
        .success,
    ).toBe(false);
    expect(
      reviewEventSchema.safeParse({ ...end, status: "private message" })
        .success,
    ).toBe(false);
    expect(
      reviewEventSchema.safeParse({ ...end, completedAtMs: now - 90_001 })
        .success,
    ).toBe(false);
  });

  it("bounds disk, recent memory and timeline size even during repeated interruptions", () => {
    for (let i = 0; i < 220; i++) {
      now++;
      traces.request(randomUUID())(1).end("upstream-error");
    }

    expect(traces.list().traces).toHaveLength(200);
    now++;
    const request = traces.request(randomUUID());

    for (let i = 1; i <= 100; i++) request(i).end("pool-discard");
    const last = traces.list().traces[0]!;
    expect(last.events.length).toBeLessThanOrEqual(64);
    expect(last.events.at(-1)).toMatchObject({
      attempt: 100,
      kind: "pool-discard",
    });

    for (let i = 0; i < 80; i++) {
      now++;
      traces.request(randomUUID())(1).end("stream-end");
    }

    expect(traceListSchema.parse(traces.list()).traces).toHaveLength(264);
  });

  it("labels a reader cancellation with no known initiator and keeps the reason private", async () => {
    db.exec(TELEMETRY_MIGRATION);
    const telemetry = new PoolTelemetry(db, () => now);
    const attempt = traces.request(randomUUID())(1);

    const observer = telemetry.start(
      "private-account",
      new Uint8Array(),
      new Headers(),
      { model: "test" },
    );

    if (!observer) throw new Error("Missing observation");

    const response = observer.wrap(
      new Response(new ReadableStream({ cancel() {} })),
      attempt,
    );

    await response.body?.cancel("private-reason");
    expect(traces.list().traces[0]?.events.at(-1)?.kind).toBe("cancel-unknown");
    expect(JSON.stringify(traces.list())).not.toContain("private");
  });
  it("withholds invalid saved records and isolates storage failures from cancellation", () => {
    db.prepare("INSERT INTO pool_interruptions VALUES(?,?,?)").run(
      randomUUID(),
      now,
      '{"prompt":"private message"}',
    );
    expect(traces.list()).toEqual({ traces: [], storageErrors: 1 });
    db.exec(
      "CREATE TRIGGER fail_write BEFORE INSERT ON pool_interruptions BEGIN SELECT RAISE(FAIL,'private error'); END",
    );
    const attempt = traces.request(randomUUID())(1);
    expect(() => attempt.end("client-abort")).not.toThrow();
    expect(traces.list().storageErrors).toBe(2);
    expect(JSON.stringify(traces.list())).not.toContain("private");
  });
});
