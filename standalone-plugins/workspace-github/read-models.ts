import { z } from "zod";
import { assertNever } from "./assert-never.js";

const failureMessage = z
  .unknown()
  .transform((error) => (error instanceof Error ? error.message : String(error))).parse;

type Snapshot<Value> = {
  value: Value | null;
  error: string | null;
  refreshing: boolean;
};

type CachedPhase<Value> =
  | { kind: "ready"; value: Value; valueBytes: number; freshUntil: number; dirty: boolean }
  | {
      kind: "refresh_failed";
      value: Value;
      valueBytes: number;
      error: string;
      errorBytes: number;
      dirty: boolean;
    };

type EntryPhase<Value> =
  | { kind: "idle"; dirty: boolean }
  | { kind: "loading"; pending: Promise<void> | null; dirty: boolean }
  | { kind: "failed"; error: string; errorBytes: number; dirty: boolean }
  | {
      kind: "refreshing";
      previous: CachedPhase<Value>;
      pending: Promise<void> | null;
      dirty: boolean;
    }
  | CachedPhase<Value>;

type Entry<Value> = {
  phase: EntryPhase<Value>;
  snapshot: Snapshot<Value>;
  listeners: Set<() => void>;
  load: (() => Promise<Value>) | null;
  revision: number;
  scheduled: boolean;
  gcTimer: ReturnType<typeof setTimeout> | null;
};

const IDLE_ENTRY_GC_MS = 60_000;

function projectSnapshot<Value>(phase: EntryPhase<Value>): Snapshot<Value> {
  switch (phase.kind) {
    case "idle":
      return { value: null, error: null, refreshing: false };
    case "loading":
      return { value: null, error: null, refreshing: true };
    case "ready":
      return { value: phase.value, error: null, refreshing: false };
    case "failed":
      return { value: null, error: phase.error, refreshing: false };
    case "refreshing":
      return { ...projectSnapshot(phase.previous), refreshing: true };
    case "refresh_failed":
      return { value: phase.value, error: phase.error, refreshing: false };
    default:
      return assertNever(phase);
  }
}

function entryBytes<Value>(phase: EntryPhase<Value>): number {
  switch (phase.kind) {
    case "idle":
    case "loading":
      return 0;
    case "ready":
      return phase.valueBytes;
    case "refreshing":
      return entryBytes(phase.previous);
    case "failed":
      return phase.errorBytes;
    case "refresh_failed":
      return phase.valueBytes + phase.errorBytes;
    default:
      return assertNever(phase);
  }
}

function isPending<Value>(phase: EntryPhase<Value>): boolean {
  return (phase.kind === "loading" || phase.kind === "refreshing") && phase.pending !== null;
}

function isDirty<Value>(phase: EntryPhase<Value>): boolean {
  return phase.dirty;
}

function markDirty<Value>(phase: EntryPhase<Value>): EntryPhase<Value> {
  switch (phase.kind) {
    case "idle":
    case "loading":
    case "ready":
    case "failed":
    case "refreshing":
    case "refresh_failed":
      return { ...phase, dirty: true };
    default:
      return assertNever(phase);
  }
}

function settledFallback<Value>(
  phase: Extract<EntryPhase<Value>, { kind: "loading" | "refreshing" }>,
): EntryPhase<Value> {
  switch (phase.kind) {
    case "loading":
      return { kind: "idle", dirty: phase.dirty };
    case "refreshing": {
      const { previous, dirty } = phase;

      return previous.kind === "ready"
        ? { ...previous, freshUntil: 0, dirty }
        : { ...previous, dirty };
    }

    default:
      return assertNever(phase);
  }
}

export class ReadModels<Value> {
  private entries = new Map<string, Entry<Value>>();
  private idleSnapshot: Snapshot<Value> = { value: null, error: null, refreshing: false };

  constructor(
    private maxEntries = 32,
    private maxBytes = 4 * 1024 * 1024,
    private freshForMs = 0,
  ) {}

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.revision++;
      entry.load = null;

      if (entry.gcTimer !== null) {
        clearTimeout(entry.gcTimer);
        entry.gcTimer = null;
      }
    }

    this.entries.clear();
  }

  private ensureEntry(key: string): Entry<Value> {
    let entry = this.entries.get(key);

    if (!entry) {
      entry = {
        phase: { kind: "idle", dirty: false },
        snapshot: this.idleSnapshot,
        listeners: new Set(),
        load: null,
        revision: 0,
        scheduled: false,
        gcTimer: null,
      };
      this.entries.set(key, entry);
    }

    return entry;
  }

  private commit(entry: Entry<Value>, nextPhase: EntryPhase<Value>): void {
    entry.phase = nextPhase;
    entry.snapshot = projectSnapshot(nextPhase);
  }

  private notify(entry: Entry<Value>): void {
    for (const listener of entry.listeners) listener();
  }

  getSnapshot(key: string): Snapshot<Value> {
    return this.entries.get(key)?.snapshot ?? this.idleSnapshot;
  }

  subscribe(key: string, listener: () => void): () => void {
    const entry = this.ensureEntry(key);

    if (entry.gcTimer !== null) {
      clearTimeout(entry.gcTimer);
      entry.gcTimer = null;
    }

    entry.listeners.add(listener);
    this.entries.delete(key);
    this.entries.set(key, entry);

    return () => {
      entry.listeners.delete(listener);

      if (entry.listeners.size === 0) {
        entry.load = null;

        if (
          (entry.phase.kind === "loading" || entry.phase.kind === "refreshing") &&
          entry.phase.pending === null
        ) {
          this.commit(entry, settledFallback(entry.phase));
        }

        if (entry.gcTimer !== null) clearTimeout(entry.gcTimer);
        entry.gcTimer = setTimeout(() => {
          entry.gcTimer = null;

          if (
            entry.listeners.size === 0 &&
            !isPending(entry.phase) &&
            this.entries.get(key) === entry
          ) {
            entry.revision++;
            this.entries.delete(key);
          }
        }, IDLE_ENTRY_GC_MS);
        entry.gcTimer.unref?.();
      }

      this.trim();
    };
  }

  refresh(key: string, load: () => Promise<Value>): Promise<void> {
    const entry = this.ensureEntry(key);
    entry.load = load;
    const current = entry.phase;

    switch (current.kind) {
      case "loading":
      case "refreshing":
        if (current.pending !== null) return current.pending;
        break;
      case "ready":
        if (!current.dirty && Date.now() < current.freshUntil) return Promise.resolve();
        break;
      case "idle":
      case "failed":
      case "refresh_failed":
        break;
      default:
        return assertNever(current);
    }

    const revision = entry.revision;

    const pending = Promise.resolve()
      .then(load)
      .then(
        (value) => {
          if (revision !== entry.revision) return;
          const valueBytes = JSON.stringify(value).length * 2;
          const freshUntil = Date.now() + this.freshForMs;
          this.commit(entry, { kind: "ready", value, valueBytes, freshUntil, dirty: false });
          this.notify(entry);
        },
        (error) => {
          if (revision !== entry.revision) return;
          const message = failureMessage(error);
          const errorBytes = message.length * 2;

          if (entry.phase.kind === "refreshing") {
            this.commit(entry, {
              kind: "refresh_failed",
              value: entry.phase.previous.value,
              valueBytes: entry.phase.previous.valueBytes,
              error: message,
              errorBytes,
              dirty: false,
            });
          } else {
            this.commit(entry, {
              kind: "failed",
              error: message,
              errorBytes,
              dirty: false,
            });
          }

          this.notify(entry);
        },
      )
      .finally(() => {
        if (
          (entry.phase.kind === "loading" || entry.phase.kind === "refreshing") &&
          entry.phase.pending === pending
        ) {
          if (entry.phase.dirty && entry.listeners.size > 0 && entry.load !== null) {
            this.commit(entry, { ...entry.phase, pending: null });
            this.schedule(key, entry);
          } else {
            this.commit(entry, settledFallback(entry.phase));
            this.notify(entry);
          }
        }

        this.trim();
      });

    const nextPhase: EntryPhase<Value> =
      current.kind === "ready" || current.kind === "refreshing" || current.kind === "refresh_failed"
        ? {
            kind: "refreshing",
            previous: current.kind === "refreshing" ? current.previous : current,
            pending,
            dirty: false,
          }
        : { kind: "loading", pending, dirty: false };

    this.commit(entry, nextPhase);
    this.notify(entry);

    return pending;
  }

  invalidate(key?: string): void {
    if (key !== undefined) {
      const existing = this.entries.get(key);

      if (existing === undefined) return;
      this.invalidateEntry(key, existing);

      return;
    }

    for (const [id, entry] of this.entries) {
      this.invalidateEntry(id, entry);
    }
  }

  private invalidateEntry(key: string, entry: Entry<Value>): void {
    entry.revision++;
    this.commit(entry, markDirty(entry.phase));
    this.schedule(key, entry);
  }

  private schedule(key: string, entry: Entry<Value>): void {
    if (entry.scheduled) return;
    entry.scheduled = true;
    queueMicrotask(() => {
      entry.scheduled = false;

      if (
        isDirty(entry.phase) &&
        !isPending(entry.phase) &&
        entry.listeners.size > 0 &&
        entry.load !== null
      ) {
        void this.refresh(key, entry.load);
      } else if (
        (entry.phase.kind === "loading" || entry.phase.kind === "refreshing") &&
        entry.phase.pending === null &&
        (entry.listeners.size === 0 || entry.load === null)
      ) {
        this.commit(entry, settledFallback(entry.phase));
        this.trim();
      }
    });
  }

  private trim(): void {
    let bytes = [...this.entries.values()].reduce(
      (total, entry) => total + entryBytes(entry.phase),
      0,
    );

    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && bytes <= this.maxBytes) break;

      if (entry.listeners.size > 0 || isPending(entry.phase)) continue;

      if (entry.gcTimer !== null) {
        clearTimeout(entry.gcTimer);
        entry.gcTimer = null;
      }

      bytes -= entryBytes(entry.phase);
      this.entries.delete(key);
    }
  }
}
