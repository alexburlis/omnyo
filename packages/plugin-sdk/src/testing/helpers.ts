import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginKvStorage } from "@omnyo/plugin-sdk";

export interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

/** Create an externally resolvable/rejectable Promise tuple for async tests. */
export function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

export interface CleanupStack {
  add(cleanup: () => unknown): void;
  run(): Promise<void>;
}

/** LIFO cleanup registry for per-test teardown hooks. */
export function createCleanupStack(): CleanupStack {
  const cleanups: Array<() => unknown> = [];

  return {
    add(cleanup) {
      cleanups.push(cleanup);
    },
    async run() {
      let firstError: unknown;
      let hasError = false;

      while (cleanups.length > 0) {
        const cleanup = cleanups.pop();

        if (!cleanup) continue;

        try {
          await cleanup();
        } catch (error) {
          if (!hasError) {
            firstError = error;
            hasError = true;
          }
        }
      }

      if (hasError) throw firstError;
    },
  };
}

export interface TempDirTracker {
  create(prefix?: string): string;
  cleanup(): void;
}

/** Create and track temporary directories, cleaning all of them recursively. */
export function createTempDirTracker(
  defaultPrefix = "omnyo-test-",
): TempDirTracker {
  const dirs: string[] = [];

  return {
    create(prefix = defaultPrefix) {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      dirs.push(dir);

      return dir;
    },
    cleanup() {
      while (dirs.length > 0) {
        const dir = dirs.pop();

        if (dir !== undefined) {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  };
}

/** Create an in-memory `PluginKvStorage` clone suitable for unit tests. */
export function createMemoryKv(
  initial: Record<string, unknown> = {},
): PluginKvStorage {
  const map = new Map<string, unknown>();

  for (const [key, value] of Object.entries(initial)) {
    map.set(key, structuredClone(value));
  }

  return {
    async get<T>(key: string) {
      const value = map.get(key);

      return value === undefined ? undefined : (structuredClone(value) as T);
    },
    async set(key: string, value: unknown) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async list(prefix) {
      const keys = [...map.keys()].filter((key) =>
        prefix === undefined ? true : key.startsWith(prefix),
      );

      return keys.sort();
    },
  };
}

/** Run `fn` with a stubbed global `localStorage` & `sessionStorage` map. */
export async function withStubbedStorage<T>(
  fn: (stores: {
    local: Map<string, string>;
    session: Map<string, string>;
  }) => T | Promise<T>,
): Promise<T> {
  const createStorageStub = (backing: Map<string, string>): Storage => ({
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key) {
      return backing.get(key) ?? null;
    },
    key(index) {
      return [...backing.keys()][index] ?? null;
    },
    removeItem(key) {
      backing.delete(key);
    },
    setItem(key, value) {
      backing.set(key, String(value));
    },
  });

  const localMap = new Map<string, string>();
  const sessionMap = new Map<string, string>();

  const previousLocal = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );

  const previousSession = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  );

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: createStorageStub(localMap),
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: createStorageStub(sessionMap),
  });

  try {
    return await fn({ local: localMap, session: sessionMap });
  } finally {
    if (previousLocal) {
      Object.defineProperty(globalThis, "localStorage", previousLocal);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }

    if (previousSession) {
      Object.defineProperty(globalThis, "sessionStorage", previousSession);
    } else {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  }
}
