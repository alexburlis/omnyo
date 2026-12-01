import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGlanceStore, type GlanceClient } from "../lib/glance.ts";
import { CARD_CHANGED_EVENT } from "../lib/glance-changes.ts";
import { gate, paused } from "./gates.ts";

describe("GlanceLoop state machine (SM-101)", () => {
  it("attaches shared listeners once across 3 consumers and detaches on last unmount", async (t) => {
    const target = new EventTarget();
    const store = createGlanceStore(() => target);
    let subscriptions = 0;
    let activeSubscriptions = 0;
    let threadCallback: (() => void) | null = null;
    let rpcCalls = 0;

    const sdk: GlanceClient = {
      plugins: {
        callRpc: async () => {
          rpcCalls += 1;

          return { cards: [] };
        },
      },
      subscribe: (options) => {
        subscriptions += 1;
        activeSubscriptions += 1;

        if (options.event === "thread:changed") threadCallback = options.callback;

        return () => {
          activeSubscriptions -= 1;
        };
      },
    };

    const release1 = store.acquire(sdk);
    t.after(release1);
    const release2 = store.acquire(sdk);
    t.after(release2);
    const release3 = store.acquire(sdk);
    t.after(release3);

    assert.equal(subscriptions, 2);
    assert.equal(activeSubscriptions, 2);
    assert.equal(rpcCalls, 1);
    assert.equal(store.inspect().kind, "active");

    let cardUpdates = 0;

    const stopSub = store.subscribe(() => {
      cardUpdates += 1;
    });

    t.after(stopSub);

    await new Promise((resolve) => setImmediate(resolve));
    const updatesAfterInitial = cardUpdates;

    target.dispatchEvent(
      new CustomEvent(CARD_CHANGED_EVENT, {
        detail: {
          threadId: "t1",
          entry: {
            threadId: "t1",
            status: "working",
            phase: "investigate",
            headline: "Working",
            sidebarSummary: null,
            blocker: null,
            next: null,
            stale: false,
            unseen: false,
            updatedAt: Date.now(),
          },
        },
      }),
    );

    assert.equal(cardUpdates - updatesAfterInitial, 1);
    assert.equal(threadCallback !== null, true);

    release1();
    release2();
    assert.equal(activeSubscriptions, 2);
    assert.equal(store.inspect().kind, "active");

    release3();
    assert.equal(activeSubscriptions, 0);
    assert.equal(store.inspect().kind, "stopped");
    stopSub();
  });

  it("ignores stale RPC resolution and queued timer after active -> stopped unmount", async () => {
    const target = new EventTarget();
    const store = createGlanceStore(() => target);
    const entered = gate();
    const releaseRpc = gate();
    let rpcCalls = 0;
    let inFlight: Promise<void> | null = null;

    const sdk: GlanceClient = {
      plugins: {
        callRpc: () => {
          rpcCalls += 1;

          const run = (async () => {
            entered.release();
            await releaseRpc.promise;

            return {
              cards: [
                {
                  threadId: "t1",
                  status: "done" as const,
                  phase: "done" as const,
                  headline: "Done",
                  sidebarSummary: "Done",
                  blocker: null,
                  next: null,
                  stale: false,
                  unseen: false,
                  updatedAt: Date.now(),
                },
              ],
            };
          })();

          inFlight = run.then(() => undefined);

          return run;
        },
      },
      subscribe: () => () => {},
    };

    let emissions = 0;

    const stopSub = store.subscribe(() => {
      emissions += 1;
    });

    const release = store.acquire(sdk);
    const firstGen = store.inspect().generation;
    assert.ok(inFlight !== null);

    await paused(entered.promise, inFlight);

    target.dispatchEvent(new CustomEvent(CARD_CHANGED_EVENT, { detail: null }));
    release();
    assert.equal(store.inspect().kind, "stopped");
    assert.equal(store.inspect().generation > firstGen, true);

    releaseRpc.release();
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(emissions, 0);
    assert.equal(rpcCalls, 1);
    assert.equal(store.snapshot().status, "loading");
    stopSub();
  });
});
