import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTaskUsageStore, type TaskUsageSdk } from "../lib/use-task-usage.ts";
import { gate, paused } from "./gates.ts";

function emptySnapshot(hostId = "h1") {
  return {
    hosts: [{ hostId, coverage: "complete" as const, threads: [] }],
  };
}

describe("UsageRunner state machine (SM-103)", () => {
  it("recovers immediately on disable -> re-enable while an earlier poll is in flight", async () => {
    const store = createTaskUsageStore(20);
    const firstEntered = gate();
    const firstRelease = gate();
    const secondEntered = gate();
    const secondRelease = gate();
    let calls = 0;
    let firstOp: Promise<void> | null = null;
    let secondOp: Promise<void> | null = null;

    const sdk: TaskUsageSdk = {
      plugins: {
        callRpc: () => {
          calls += 1;

          if (calls === 1) {
            const run = (async () => {
              firstEntered.release();
              await firstRelease.promise;

              return emptySnapshot("stale-host");
            })();

            firstOp = run.then(() => undefined);

            return run;
          }

          const run = (async () => {
            secondEntered.release();
            await secondRelease.promise;

            return emptySnapshot("fresh-host");
          })();

          secondOp = run.then(() => undefined);

          return run;
        },
      },
      threads: {
        list: async () => [],
      },
    };

    const release1 = store.acquire(sdk);
    assert.ok(firstOp !== null);
    await paused(firstEntered.promise, firstOp);

    release1();
    assert.equal(store.inspect().kind, "stopped");
    assert.equal(store.snapshot().kind, "off");

    const release2 = store.acquire(sdk);
    assert.ok(secondOp !== null);
    await paused(secondEntered.promise, secondOp);
    assert.equal(calls, 2);

    firstRelease.release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.snapshot().kind, "loading");

    secondRelease.release();
    await new Promise((resolve) => setImmediate(resolve));
    const ready = store.snapshot();
    assert.equal(ready.kind, "ready");

    if (ready.kind === "ready") assert.equal(ready.snapshot.hosts[0]?.hostId, "fresh-host");

    release2();
  });

  it("uses remaining active consumer sdk when first consumer unmounts", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const store = createTaskUsageStore(10);
    let sdk1Calls = 0;
    let sdk2Calls = 0;

    const sdk1: TaskUsageSdk = {
      plugins: {
        callRpc: async () => {
          sdk1Calls += 1;

          return emptySnapshot("from-1");
        },
      },
      threads: { list: async () => [] },
    };

    const sdk2: TaskUsageSdk = {
      plugins: {
        callRpc: async () => {
          sdk2Calls += 1;

          return emptySnapshot("from-2");
        },
      },
      threads: { list: async () => [] },
    };

    const release1 = store.acquire(sdk1);
    const release2 = store.acquire(sdk2);

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sdk1Calls, 1);

    release1();
    t.mock.timers.tick(10);
    assert.equal(sdk2Calls, 1);
    assert.equal(sdk1Calls, 1);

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

  it("tightens polling while a faster consumer is active and slows back down on release", async () => {
    const store = createTaskUsageStore(200);
    let calls = 0;

    const sdk: TaskUsageSdk = {
      plugins: {
        callRpc: async () => {
          calls += 1;

          return emptySnapshot("adaptive-host");
        },
      },
      threads: { list: async () => [] },
    };

    const releaseSlow = store.acquire(sdk, 200);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);

    const releaseFast = store.acquire(sdk, 15);
    await new Promise((resolve) => setTimeout(resolve, 55));
    const afterFast = calls;
    assert.equal(afterFast >= 2, true);

    releaseFast();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(calls, afterFast);

    releaseSlow();
  });
});
