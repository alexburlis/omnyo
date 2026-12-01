import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tag, TagRecord } from "../lib/tags.ts";
import { createTagListController, createThreadTagsController } from "../lib/use-tags.ts";
import { gate, paused } from "./gates.ts";

const TAG_A: Tag = { id: "fix", icon: "Bug", label: "Fix", description: "defects" };

function userRecord(tagId: string | null): TagRecord {
  return { v: 1, tagId, source: "user", updatedAt: 100 };
}

describe("TagListLoad state machine (SM-105)", () => {
  it("retries once per failure, cancels retry on reconnect, and guards unmount", async () => {
    const entered = gate();
    const release = gate();
    let calls = 0;
    let pausedCall: Promise<void> | null = null;

    const controller = createTagListController(
      {
        listTags: () => {
          calls += 1;

          if (calls === 1) return Promise.reject(new Error("unavailable"));

          const run = (async () => {
            entered.release();
            await release.promise;

            return [TAG_A];
          })();

          pausedCall = run.then(() => undefined);

          return run;
        },
      },
      20,
    );

    controller.mount();
    controller.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controller.inspect(), "retry-wait");
    assert.equal(controller.getSnapshot().failed, true);

    controller.start();
    assert.equal(controller.inspect(), "loading");
    assert.ok(pausedCall !== null);
    await paused(entered.promise, pausedCall);

    controller.dispose();
    release.release();
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(calls, 2);
    assert.deepEqual(controller.getSnapshot().tags, []);
  });
});

describe("ThreadTagEntry state machine (SM-105)", () => {
  it("prevents out-of-order setTag overwrite and unguarded realtime overwrite", async () => {
    const firstSetEntered = gate();
    const firstSetRelease = gate();
    const realtimeEntered = gate();
    const realtimeRelease = gate();
    let firstSetOp: Promise<void> | null = null;
    let realtimeOp: Promise<void> | null = null;

    let loadCalls = 0;

    const controller = createThreadTagsController(
      {
        loadMetadata: (ids) => {
          loadCalls += 1;

          if (loadCalls === 2 && ids.includes("t1")) {
            const run = (async () => {
              realtimeEntered.release();
              await realtimeRelease.promise;

              return new Map([["t1", userRecord("stale-rt")]]);
            })();

            realtimeOp = run.then(() => undefined);

            return run;
          }

          return Promise.resolve(new Map([["t1", userRecord("initial")]]));
        },
        setThreadTag: (_threadId, tagId) => {
          if (tagId === "first") {
            const run = (async () => {
              firstSetEntered.release();
              await firstSetRelease.promise;

              return userRecord("first");
            })();

            firstSetOp = run.then(() => undefined);

            return run;
          }

          return Promise.resolve(userRecord(tagId));
        },
      },
      20,
    );

    controller.mount();
    controller.setKeys("t1");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controller.inspect().load, "ready");

    controller.refreshThreads(["t1"]);
    assert.ok(realtimeOp !== null);
    await paused(realtimeEntered.promise, realtimeOp);

    const p1 = controller.setTag("t1", "first");
    assert.ok(firstSetOp !== null);
    await paused(firstSetEntered.promise, firstSetOp);

    await controller.setTag("t1", "second");
    assert.equal(controller.getSnapshot().entries.get("t1")?.kind, "synced");

    firstSetRelease.release();
    await p1;

    realtimeRelease.release();
    await new Promise((resolve) => setImmediate(resolve));

    const entry = controller.getSnapshot().entries.get("t1");
    assert.equal(entry?.kind, "synced");

    if (entry?.kind === "synced") assert.equal(entry.record?.tagId, "second");

    controller.dispose();
  });

  it("ignores stale metadata load after dispose", async () => {
    const entered = gate();
    const release = gate();
    let loadOp: Promise<void> | null = null;

    const controller = createThreadTagsController({
      loadMetadata: () => {
        const run = (async () => {
          entered.release();
          await release.promise;

          return new Map([["t1", userRecord("fix")]]);
        })();

        loadOp = run.then(() => undefined);

        return run;
      },
      setThreadTag: async () => userRecord("fix"),
    });

    controller.mount();
    controller.setKeys("t1");
    assert.ok(loadOp !== null);
    await paused(entered.promise, loadOp);

    controller.dispose();
    release.release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controller.getSnapshot().entries.size, 0);
  });
});
