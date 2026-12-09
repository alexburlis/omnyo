import { experimental_errorMessage } from "@omnyo/plugin-sdk";

export interface Model<Value> {
  value: Value | null;
  error: string | null;
}

type CacheData<Value> =
  | { kind: "empty" }
  | { kind: "ready"; value: Value | null; bytes: number }
  | { kind: "failed"; lastValue: Value | null; bytes: number; error: string };

type CacheFetch<Value> =
  | { kind: "clean" }
  | { kind: "dirty" }
  | { kind: "loading"; version: number; queued: (() => Promise<Value | null>) | null };

interface Entry<Value> {
  data: CacheData<Value>;
  model: Model<Value>;
  fetch: CacheFetch<Value>;
  version: number;
  listeners: Set<() => void>;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled cache state: ${JSON.stringify(value)}`);
}

function toModel<Value>(data: CacheData<Value>): Model<Value> {
  switch (data.kind) {
    case "empty":
      return { value: null, error: null };
    case "ready":
      return { value: data.value, error: null };
    case "failed":
      return { value: data.lastValue, error: data.error };
    default:
      return assertNever(data);
  }
}

function dataBytes<Value>(data: CacheData<Value>): number {
  switch (data.kind) {
    case "empty":
      return 0;
    case "ready":
    case "failed":
      return data.bytes;
    default:
      return assertNever(data);
  }
}

function sameData<Value>(left: CacheData<Value>, right: CacheData<Value>): boolean {
  if (left.kind !== right.kind) return false;

  switch (left.kind) {
    case "empty":
      return true;
    case "ready":
      return right.kind === "ready" && left.value === right.value;
    case "failed":
      return (
        right.kind === "failed" && left.lastValue === right.lastValue && left.error === right.error
      );
    default:
      return assertNever(left);
  }
}

export class ModelCache<Value> {
  private readonly entries = new Map<string, Entry<Value>>();
  private readonly limit = 16;
  private readonly byteLimit = 4 * 1024 * 1024;

  constructor(
    private readonly error: string,
    private readonly retention: "inactive" | "subscribed" = "inactive",
  ) {}

  private entry(key: string): Entry<Value> {
    let entry = this.entries.get(key);

    if (entry === undefined) {
      entry = {
        data: { kind: "empty" },
        model: { value: null, error: null },
        fetch: { kind: "dirty" },
        version: 0,
        listeners: new Set(),
      };
    }

    this.entries.delete(key);
    this.entries.set(key, entry);

    return entry;
  }

  private prune(): void {
    let bytes = [...this.entries.values()].reduce(
      (total, entry) => total + dataBytes(entry.data),
      0,
    );

    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.limit && bytes <= this.byteLimit) break;

      if (entry.listeners.size > 0) continue;
      this.entries.delete(key);
      bytes -= dataBytes(entry.data);
    }
  }

  private write(entry: Entry<Value>, next: CacheData<Value>): void {
    if (sameData(entry.data, next)) {
      this.prune();

      return;
    }

    entry.data = next;
    entry.model = toModel(next);

    for (const listener of entry.listeners) listener();
    this.prune();
  }

  read(key: string): Model<Value> {
    return this.entry(key).model;
  }

  hasLoaded(key: string): boolean {
    const entry = this.entries.get(key);

    return entry !== undefined && entry.data.kind === "ready";
  }

  subscribe(key: string, listener: () => void): () => void {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    this.prune();

    return () => {
      entry.listeners.delete(listener);

      if (entry.listeners.size === 0) {
        if (this.retention === "subscribed") this.entries.delete(key);
        else if (entry.fetch.kind === "clean") entry.fetch = { kind: "dirty" };
      }

      this.prune();
    };
  }

  accept(key: string, value: Value | null): void {
    const entry = this.entry(key);
    entry.version += 1;

    if (value === null) {
      entry.fetch = { kind: "dirty" };
      this.write(entry, { kind: "empty" });

      return;
    }

    entry.fetch = entry.listeners.size === 0 ? { kind: "dirty" } : { kind: "clean" };
    this.write(entry, {
      kind: "ready",
      value,
      bytes: JSON.stringify(value).length * 2,
    });
  }

  private runLoad(key: string, entry: Entry<Value>, read: () => Promise<Value | null>): void {
    const version = entry.version;
    entry.fetch = { kind: "loading", version, queued: null };

    void Promise.resolve()
      .then(() => read())
      .then(
        (value) => {
          if (this.entries.get(key) !== entry) return;

          if (entry.version === version)
            this.write(entry, {
              kind: "ready",
              value,
              bytes: value === null ? 0 : JSON.stringify(value).length * 2,
            });

          this.finishLoad(key, entry);
        },
        (reason) => {
          if (this.entries.get(key) !== entry) return;

          if (entry.version === version) {
            const lastValue =
              entry.data.kind === "ready"
                ? entry.data.value
                : entry.data.kind === "failed"
                  ? entry.data.lastValue
                  : null;

            this.write(entry, {
              kind: "failed",
              lastValue,
              bytes: dataBytes(entry.data),
              error: reason == null ? this.error : experimental_errorMessage(reason),
            });
          }

          this.finishLoad(key, entry);
        },
      );
  }

  private finishLoad(key: string, entry: Entry<Value>): void {
    if (this.entries.get(key) !== entry) {
      this.prune();

      return;
    }

    if (entry.fetch.kind !== "loading") {
      this.prune();

      return;
    }

    const queued = entry.fetch.queued;

    if (queued !== null && entry.listeners.size > 0) {
      this.runLoad(key, entry, queued);

      return;
    }

    entry.fetch =
      queued !== null || entry.listeners.size === 0 || entry.data.kind === "failed"
        ? { kind: "dirty" }
        : { kind: "clean" };
    this.prune();
  }

  load(key: string, read: () => Promise<Value | null>, force = false): void {
    const entry = this.entry(key);

    if (force) entry.version += 1;

    switch (entry.fetch.kind) {
      case "clean":
        if (!force) return;
        this.runLoad(key, entry, read);

        return;

      case "dirty":
        this.runLoad(key, entry, read);

        return;

      case "loading":
        if (force || entry.fetch.queued !== null)
          entry.fetch = { kind: "loading", version: entry.version, queued: read };

        return;

      default:
        return assertNever(entry.fetch);
    }
  }
}
