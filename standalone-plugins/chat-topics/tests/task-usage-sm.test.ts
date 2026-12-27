import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTaskUsageStore, type TaskUsageSdk } from "../lib/use-task-usage.ts";
import { gatedResult } from "./gates.ts";

function emptySnapshot(hostId = "h1") {
  return {
    hosts: [{ hostId, coverage: "complete" as const, threads: [] }],
  };
}

describe("UsageRunner state machine (SM-103)", () => {
  it("recovers immediately on disable -> re-enable while an earlier poll is in flight", async () => {
    const store = createTaskUsageStore(20);
    const first = gatedResult(emptySnapshot("stale-host"));
    const second = gatedResult(emptySnapshot("fresh-host"));
    let calls = 0;

    const sdk: TaskUsageSdk = {
      plugins: {
        callRpc: () => (++calls === 1 ? first.run() : second.run()),
      },
      threads: {
        list: async () => [],
      },
    };

    const release1 = store.acquire(sdk);
    await first.paused();

    release1();
    assert.equal(store.inspect().kind, "stopped");
    assert.equal(store.snapshot().kind, "off");

    const release2 = store.acquire(sdk);
    await second.paused();
    assert.equal(calls, 2);

    first.release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.snapshot().kind, "loading");

    second.release();
    await new Promise((resolve) => setImmediate(resolve));
    const ready = store.snapshot();
    assert.equal(ready.kind, "ready");

    if (ready.kind === "ready") assert.equal(ready.snapshot.hosts[0]?.hostId, "fresh-host");

    release2();
  });

  it("uses remaining active consumer sdk when first consumer unmounts", async () => {
    const store = createTaskUsageStore(10);

    function countingSdk(hostId: string) {
      let calls = 0;

      const sdk: TaskUsageSdk = {
        plugins: {
          callRpc: async () => {
            calls++;

            return emptySnapshot(hostId);
          },
        },
        threads: { list: async () => [] },
      };

      return { sdk, calls: () => calls };
    }

    const first = countingSdk("from-1");
    const second = countingSdk("from-2");
    const release1 = store.acquire(first.sdk);
    const release2 = store.acquire(second.sdk);

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(first.calls(), 1);

    release1();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(second.calls() >= 1, true);
    assert.equal(first.calls(), 1);

    release2();
  });

  it("pauses polling when document is hidden and resumes immediately on visibilitychange", async () => {
    const previousDocument = globalThis.document;
    let hidden = true;
    const listeners = new Set<() => void>();

    const mockDocument = {
      addEventListener(type: string, listener: () => void) {
        if (type === "visibilitychange") listeners.add(listener);
      },
      removeEventListener(type: string, listener: () => void) {
        if (type === "visibilitychange") listeners.delete(listener);
      },
    };

    Object.defineProperty(mockDocument, "hidden", {
      configurable: true,
      get: () => hidden,
    });

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: mockDocument,
    });

    const store = createTaskUsageStore(10);
    let calls = 0;

    const sdk: TaskUsageSdk = {
      plugins: {
        callRpc: async () => {
          calls += 1;

          return emptySnapshot("vis-host");
        },
      },
      threads: { list: async () => [] },
    };

    let release: (() => void) | undefined;

    try {
      release = store.acquire(sdk);
      assert.equal(store.inspect().kind, "paused-hidden");
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(calls, 0);

      hidden = false;

      for (const listener of listeners) listener();

      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(calls >= 1, true);

      const afterResume = calls;
      hidden = true;

      for (const listener of listeners) listener();

      assert.equal(store.inspect().kind, "paused-hidden");
      await new Promise((resolve) => setTimeout(resolve, 35));
      assert.equal(calls, afterResume);
    } finally {
      release?.();

      if (previousDocument === undefined) {
        Reflect.deleteProperty(globalThis, "document");
      } else {
        Object.defineProperty(globalThis, "document", {
          configurable: true,
          value: previousDocument,
        });
      }
    }
  });
});
