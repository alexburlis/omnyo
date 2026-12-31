import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTree } from "../lib/grouping.ts";
import {
  expandedThreads,
  revealedAncestors,
  toggledChoices,
  withoutCollapsed,
} from "../lib/subchat-expansion.ts";
import { chat } from "./work-fixtures.ts";

const tree = buildTree([
  chat("mother", "open", { createdAt: 1 }),
  chat("child", "open", { parentThreadId: "mother", createdAt: 2 }),
  chat("grandchild", "open", { parentThreadId: "child", createdAt: 3 }),
  chat("other", "open", { createdAt: 4 }),
  chat("other-child", "open", { parentThreadId: "other", createdAt: 5 }),
]);

describe("subchat expansion", () => {
  it("respects saved expansion and collapse for nested chats", () => {
    assert.deepEqual([...expandedThreads(tree, new Set(), {})], []);
    const stored = toggledChoices({ child: true }, "mother", true);
    assert.deepEqual(
      [...expandedThreads(tree, revealedAncestors(tree, "grandchild"), stored)],
      ["child"],
    );
  });

  it("reveals the selected child's ancestors without changing unrelated choices", () => {
    const revealed = revealedAncestors(tree, "grandchild");
    assert.deepEqual([...revealed], ["child", "mother"]);
    assert.deepEqual([...expandedThreads(tree, revealed, {})], ["mother", "child"]);
    const stored = { mother: false, child: true, other: false };
    assert.deepEqual(withoutCollapsed(stored, revealed), { child: true, other: false });
    assert.equal(withoutCollapsed(stored, new Set(["child"])), stored);
  });

  it("ignores stored choices for leaves", () => {
    assert.equal(
      expandedThreads(tree, new Set(), { "other-child": true }).has("other-child"),
      false,
    );
  });

  it("keeps the newest choices within its bound", () => {
    let stored: Record<string, boolean> = {};

    for (let index = 0; index < 305; index += 1)
      stored = toggledChoices(stored, `chat-${index}`, false);
    stored = toggledChoices(stored, "chat-10", true);

    const keys = Object.keys(stored);

    assert.equal(keys.length, 300);
    assert.equal(keys.at(-1), "chat-10");
    assert.equal(stored["chat-10"], false);
    assert.equal("chat-4" in stored, false);
  });
});

it("keeps the branch stable when child activity changes", () => {
  for (const label of ["working", "waiting", "open", "failed", "blocked"] as const) {
    const active = buildTree([chat("p", "working"), chat("c", label, { parentThreadId: "p" })]);
    assert.ok(!expandedThreads(active, new Set(), {}).has("p"));
    assert.ok(expandedThreads(active, new Set(), { p: true }).has("p"));
    assert.ok(!expandedThreads(active, new Set(), { p: false }).has("p"));
  }
});
