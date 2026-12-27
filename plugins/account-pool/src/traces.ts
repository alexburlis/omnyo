import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";

export const TRACE_MIGRATION = `CREATE TABLE pool_interruptions (
  id TEXT PRIMARY KEY, started INTEGER NOT NULL, trace TEXT NOT NULL
);
CREATE INDEX pool_interruptions_started ON pool_interruptions(started);`;

const retention = 24 * 60 * 60 * 1000;

const maxFailures = 200;

const maxRecent = 64;

const maxEvents = 64;

const eventSchema = z.strictObject({
  elapsedMs: z.number().int().nonnegative(),
  attempt: z.number().int().nonnegative(),
  kind: z.enum([
    "attempt",
    "headers",
    "first-byte",
    "last-byte",
    "client-abort",
    "client-cancel",
    "pool-discard",
    "pool-retry",
    "pool-stop",
    "upstream-error",
    "stream-end",
    "cancel-unknown",
    "review-start",
    "approved",
    "denied",
    "timed-out",
    "aborted",
  ]),
  httpStatus: z.number().int().min(100).max(599).optional(),
});

const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);

const traceSchema = z.strictObject({
  id: z.uuidv4(),
  kind: z.enum(["request", "review"]),
  startedAt: timestamp,
  events: z.array(eventSchema).max(maxEvents),
});

export type RequestTrace = z.infer<typeof traceSchema>;

export const traceListSchema = z.strictObject({
  traces: z.array(traceSchema).max(maxFailures + maxRecent),
  storageErrors: z.number().int().nonnegative(),
});

const reviewFields = { reviewKey: z.uuidv4(), startedAtMs: timestamp };

export const reviewEventSchema = z
  .discriminatedUnion("phase", [
    z.strictObject({
      ...reviewFields,
      phase: z.literal("started"),
      status: z.literal("inProgress"),
    }),
    z.strictObject({
      ...reviewFields,
      phase: z.literal("completed"),
      completedAtMs: timestamp,
      status: z.enum(["approved", "denied", "timedOut", "aborted"]),
    }),
  ])
  .refine(
    (event) =>
      event.phase === "started" || event.completedAtMs >= event.startedAtMs,
  );

type TraceEvent = z.infer<typeof eventSchema>;

type End =
  | "client-abort"
  | "client-cancel"
  | "pool-discard"
  | "pool-stop"
  | "upstream-error"
  | "stream-end"
  | "cancel-unknown";

// INVARIANT: Retries share a timeline. Late callbacks can only end their original attempt.
export class TraceAttempt {
  private phase: "open" | "streaming" | "ended" = "open";
  private lastByte: number | null = null;
  constructor(
    private readonly trace: RequestTrace,
    private readonly attempt: number,
    private readonly elapsed: () => number,
    private readonly retain: () => void,
  ) {
    this.add(attempt === 1 ? "attempt" : "pool-retry");
  }
  private add(
    kind: TraceEvent["kind"],
    elapsedMs = this.elapsed(),
    httpStatus?: number,
  ) {
    const events = this.trace.events;

    if (events.length === maxEvents) events.splice(1, 1);
    events.push({
      kind,
      elapsedMs,
      attempt: this.attempt,
      ...(httpStatus === undefined ? {} : { httpStatus }),
    });
  }
  headers(status: number) {
    if (this.phase === "open") this.add("headers", this.elapsed(), status);
  }
  byte() {
    if (this.phase === "ended") return;

    if (this.phase === "open") {
      this.phase = "streaming";
      this.add("first-byte");
    } else this.lastByte = this.elapsed();
  }
  end(kind: End) {
    if (this.phase === "ended") return;
    this.phase = "ended";

    if (this.lastByte !== null) this.add("last-byte", this.lastByte);
    this.add(kind);

    if (
      kind !== "stream-end" ||
      this.attempt > 1 ||
      this.trace.events.some((e) => (e.httpStatus ?? 0) >= 400)
    )
      this.retain();
  }
}

export class RequestTraces {
  private readonly recent = new Map<string, RequestTrace>();
  private readonly reviews = new Map<string, RequestTrace>();
  private storageErrors = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number,
  ) {
    this.expire();
    this.timer = setInterval(() => this.expire(), 60_000);
    this.timer.unref?.();
  }
  dispose() {
    clearInterval(this.timer);
    this.reviews.clear();
    this.recent.clear();
  }
  private expire() {
    const cutoff = this.now() - retention;

    for (const entries of [this.reviews, this.recent]) {
      for (const [id, t] of entries)
        if (t.startedAt <= cutoff) entries.delete(id);
    }

    try {
      this.db
        .prepare("DELETE FROM pool_interruptions WHERE started<=?")
        .run(cutoff);
    } catch {
      this.storageErrors++;
    }
  }
  private remember(trace: RequestTrace) {
    this.recent.delete(trace.id);
    this.recent.set(trace.id, trace);
    const first = this.recent.keys().next();

    if (this.recent.size > maxRecent && !first.done)
      this.recent.delete(first.value);
  }
  private retain(trace: RequestTrace) {
    try {
      const data = JSON.stringify(traceSchema.parse(trace));
      this.db
        .prepare("INSERT OR REPLACE INTO pool_interruptions VALUES(?,?,?)")
        .run(trace.id, trace.startedAt, data);
      this.db
        .prepare(
          "DELETE FROM pool_interruptions WHERE id IN (SELECT id FROM pool_interruptions ORDER BY started DESC, rowid DESC LIMIT -1 OFFSET ?)",
        )
        .run(maxFailures);
    } catch {
      this.storageErrors++;
    }
  }
  request(id: string) {
    const trace: RequestTrace = {
      id,
      kind: "request",
      startedAt: this.now(),
      events: [],
    };

    const start = performance.now();
    const elapsed = () => Math.max(0, Math.round(performance.now() - start));

    return (attempt: number) => {
      this.remember(trace);

      return new TraceAttempt(trace, attempt, elapsed, () =>
        this.retain(trace),
      );
    };
  }
  review(event: z.infer<typeof reviewEventSchema>) {
    const now = this.now();

    if (
      event.startedAtMs <= now - retention ||
      event.startedAtMs > now + 60_000 ||
      (event.phase === "completed" && event.completedAtMs > now + 60_000)
    )
      return false;
    let trace = this.reviews.get(event.reviewKey);

    if (!trace) {
      trace = {
        id: randomUUID(),
        kind: "review",
        startedAt: event.startedAtMs,
        events: [],
      };
      this.reviews.set(event.reviewKey, trace);
      const first = this.reviews.keys().next();

      if (this.reviews.size > maxRecent && !first.done)
        this.reviews.delete(first.value);
    }

    if (trace.startedAt !== event.startedAtMs) return false;

    if (trace.events.length === 0)
      trace.events.push({ kind: "review-start", attempt: 0, elapsedMs: 0 });

    if (event.phase === "completed" && trace.events.length === 1) {
      trace.events.push({
        kind: event.status === "timedOut" ? "timed-out" : event.status,
        attempt: 0,
        elapsedMs: event.completedAtMs - event.startedAtMs,
      });

      if (event.status !== "approved") this.retain(trace);
    }

    this.remember(trace);

    return true;
  }
  list() {
    const rows = new Map(this.recent);
    const cutoff = this.now() - retention;

    const saved = this.db
      .prepare(
        "SELECT trace FROM pool_interruptions WHERE started>? ORDER BY started DESC LIMIT ?",
      )
      .pluck()
      .all(cutoff, maxFailures);

    let invalid = 0;

    for (const row of saved) {
      try {
        const trace = traceSchema.parse(JSON.parse(String(row)));

        if (!rows.has(trace.id)) rows.set(trace.id, trace);
      } catch {
        invalid++;
      }
    }

    return {
      traces: [...rows.values()]
        .filter((t) => t.startedAt > cutoff)
        .sort((a, b) => b.startedAt - a.startedAt),
      storageErrors: this.storageErrors + invalid,
    };
  }
}
