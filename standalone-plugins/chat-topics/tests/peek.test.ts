import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GlanceCard } from "../lib/feed.ts";
import { peekModel, peekable, runningStep, type PeekPlace } from "../lib/peek.ts";
import { OK, card, entry, question, waiting } from "./inbox-fixtures.ts";

const PLACE: PeekPlace = { project: "Omnyo", host: " Mac Pro ", branch: null };

function glance(change: Partial<GlanceCard> = {}): GlanceCard {
  return {
    threadId: "t1",
    status: "working",
    phase: "build",
    headline: "Building the sidebar",
    sidebarSummary: null,
    blocker: null,
    next: "Run the tests",
    stale: false,
    unseen: false,
    updatedAt: 1_000,
    ...change,
  };
}

function running(change: Parameters<typeof entry>[1] = {}) {
  return entry("t1", {
    view: "running",
    card: null,
    title: "Sidebar",
    running: { label: "Editing files", progress: { done: 9, total: 4 } },
    ...change,
  });
}

function commands(model: ReturnType<typeof peekModel>): string[] {
  return model.actions.map((action) => action.command);
}

describe("peek card", () => {
  it("takes the running step from a fresh working glance card, else from the run label", () => {
    assert.equal(runningStep(running(), glance()), "Building the sidebar");
    assert.equal(
      runningStep(running(), glance({ sidebarSummary: "Wiring the header" })),
      "Wiring the header",
    );
    assert.equal(runningStep(running(), glance({ stale: true })), "Editing files");
    assert.equal(runningStep(running(), glance({ status: "done" })), "Editing files");
    assert.equal(runningStep(running(), null), "Editing files");
    assert.equal(runningStep(running({ running: null }), null), null);
  });

  it("shows now, next and capped progress for a running chat", () => {
    const model = peekModel(running(), "running", PLACE, glance(), 2_000);

    assert.equal(model.state, "Running");
    assert.deepEqual(model.meta, ["Omnyo", "Mac Pro"]);
    assert.deepEqual(model.lines, [
      { label: "Now", text: "Building the sidebar" },
      { label: "Next", text: "Run the tests" },
    ]);
    assert.deepEqual(model.progress, { done: 4, total: 4 });
    assert.deepEqual(commands(model), ["open", "reply"]);
  });

  it("shows the result and the card's actions for a finished chat", () => {
    const done = entry("t1", { reason: { kind: "recap", text: "Shipped it.", threadId: "t1" } });
    const model = peekModel(done, "inbox", PLACE, null, 2_000);

    assert.equal(model.state, "Finished");
    assert.deepEqual(model.lines[0], { label: "Result", text: "Shipped it." });
    assert.equal(model.progress, null);
    assert.deepEqual(commands(model), ["open", "reply", "archive", "shelf"]);
    assert.equal(model.actions.at(-1)?.label, "Shelve");
  });

  it("offers It happened for a wait that is on the reader", () => {
    const model = peekModel(
      waiting("t1", { group: "on-you", waitId: "w1", reason: "Approve the build" }),
      "waiting",
      PLACE,
      null,
      2_000,
    );

    assert.equal(model.state, "Waiting");
    assert.equal(model.lines[0]?.label, "Waits");
    assert.deepEqual(commands(model), ["open", "happened", "reply"]);
  });

  it("names the shelf and offers Unshelve there", () => {
    const model = peekModel(
      entry("t1", { shelved: true, card: card(OK) }),
      "shelf",
      PLACE,
      null,
      2_000,
    );

    assert.equal(model.state, "Shelf");
    assert.equal(model.actions.at(-1)?.label, "Unshelve");
  });

  it("leaves question cards and shelf rows without a peek", () => {
    assert.equal(peekable(entry("t1", { card: question("q1") }), "inbox"), false);
    assert.equal(peekable(entry("t1"), "shelf"), false);
    assert.equal(peekable(entry("t1"), "inbox"), true);
    assert.equal(peekable(running(), "running"), true);
  });
});
