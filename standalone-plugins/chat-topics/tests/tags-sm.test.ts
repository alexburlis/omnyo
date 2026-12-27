import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tag, TagRecord } from "../lib/tags.ts";
import { createTagListController, createThreadTagsController } from "../lib/use-tags.ts";
import { gatedResult } from "./gates.ts";

const TAG_A: Tag = { id: "fix", icon: "Bug", label: "Fix", description: "defects" };

function userRecord(tagId: string | null): TagRecord {
  return { v: 1, tagId, source: "user", updatedAt: 100 };
}

describe("TagListLoad state machine (SM-105)", () => {
  it("retries once per failure, cancels retry on reconnect, and guards unmount", async () => {
    const pending = gatedResult([TAG_A]);
    let calls = 0;

    const controller = createTagListController(
      {
        listTags: () => {
          calls += 1;

          if (calls === 1) return Promise.reject(new Error("unavailable"));

          return pending.run();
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
    await pending.paused();

    controller.dispose();
    pending.release();
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(calls, 2);
    assert.deepEqual(controller.getSnapshot().tags, []);
  });
});

describe("ThreadTagEntry state machine (SM-105)", () => {
  it("prevents out-of-order setTag overwrite and unguarded realtime overwrite", async () => {
    const firstSet = gatedResult(userRecord("first"));
    const realtime = gatedResult(new Map([["t1", userRecord("stale-rt")]]));

    let loadCalls = 0;

    const controller = createThreadTagsController(
      {
        loadMetadata: (ids) => {
          loadCalls += 1;

          if (loadCalls === 2 && ids.includes("t1")) return realtime.run();

          return Promise.resolve(new Map([["t1", userRecord("initial")]]));
        },
        setThreadTag: (_threadId, tagId) => {
          if (tagId === "first") return firstSet.run();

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
    await realtime.paused();

    const p1 = controller.setTag("t1", "first");
    await firstSet.paused();

    await controller.setTag("t1", "second");
    assert.equal(controller.getSnapshot().entries.get("t1")?.kind, "synced");

    firstSet.release();
    await p1;

    realtime.release();
    await new Promise((resolve) => setImmediate(resolve));

    const entry = controller.getSnapshot().entries.get("t1");
    assert.equal(entry?.kind, "synced");

    if (entry?.kind === "synced") assert.equal(entry.record?.tagId, "second");

    controller.dispose();
  });

  it("ignores stale metadata load after dispose", async () => {
    const pending = gatedResult(new Map([["t1", userRecord("fix")]]));

    const controller = createThreadTagsController({
      loadMetadata: pending.run,
      setThreadTag: async () => userRecord("fix"),
    });

    controller.mount();
    controller.setKeys("t1");
    await pending.paused();

    controller.dispose();
    pending.release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(controller.getSnapshot().entries.size, 0);
  });
});
