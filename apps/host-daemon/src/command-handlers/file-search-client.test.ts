import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

class FakeWorker extends EventEmitter {
  terminated = false;
  readonly posted: Array<{ id: number; query?: string }> = [];

  ref(): void {}

  unref(): void {}

  postMessage(message: { id: number; query?: string }): void {
    this.posted.push(message);
    queueMicrotask(() => {
      this.emit("message", {
        id: message.id,
        ok: true,
        result: [{ path: `${message.query ?? "all"}.ts` }],
      });
    });
  }

  async terminate(): Promise<number> {
    this.terminated = true;
    this.emit("exit", 0);

    return 0;
  }
}

const { workers } = vi.hoisted(() => ({
  workers: [] as FakeWorker[],
}));

vi.mock("node:worker_threads", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:worker_threads")>();

  return {
    ...original,
    Worker: function MockWorker() {
      const instance = new FakeWorker();
      workers.push(instance);

      return instance;
    },
  };
});

import {
  FILE_SEARCH_WORKER_IDLE_MS,
  searchInFileSearchWorker,
} from "./file-search-client.js";

describe("searchInFileSearchWorker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("terminates idle worker cleanly and respawns transparently on next search", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const initialCount = workers.length;

    const first = await searchInFileSearchWorker({
      kind: "files",
      root: "/tmp/repo",
      includeFiles: true,
      includeDirectories: false,
      includeHidden: false,
      excludeNames: [],
      respectGitIgnore: true,
      limit: 10,
      query: "one",
    });

    expect(first).toEqual([{ path: "one.ts" }]);
    expect(workers).toHaveLength(initialCount + 1);
    const firstWorker = workers[initialCount]!;
    expect(firstWorker.terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(FILE_SEARCH_WORKER_IDLE_MS - 1);
    expect(firstWorker.terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(firstWorker.terminated).toBe(true);

    const second = await searchInFileSearchWorker({
      kind: "files",
      root: "/tmp/repo",
      includeFiles: true,
      includeDirectories: false,
      includeHidden: false,
      excludeNames: [],
      respectGitIgnore: true,
      limit: 10,
      query: "two",
    });

    expect(second).toEqual([{ path: "two.ts" }]);
    expect(workers).toHaveLength(initialCount + 2);
  });
});
