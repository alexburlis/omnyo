import assert from "node:assert/strict";
import { it } from "node:test";
import { buildTree, subchatStatus } from "../lib/grouping.ts";
import { chat, work } from "./work-fixtures.ts";

function child(id: string, waiting: boolean) {
  return chat(id, "working", {
    parentThreadId: "parent",
    work: work("working", {
      waits: waiting
        ? [
            {
              id: "parent-question:" + id,
              reason: "Waiting for parent",
              actor: { kind: "thread", id: "parent", label: "Parent chat" },
            },
          ]
        : [],
    }),
  });
}

it("tracks replies independently of expansion and selection", () => {
  for (const [pending, text] of [
    [2, "Helping 2 sub-chats"],
    [1, "Helping 1 sub-chat"],
    [0, "Waiting on 2 sub-chats"],
  ] as const) {
    const { nodes } = buildTree([
      chat("parent", "working", { status: pending ? "active" : "idle" }),
      child("usb", pending > 1),
      child("wake", pending > 0),
      chat("done", "ready-to-archive", { parentThreadId: "parent" }),
    ]);

    assert.equal(subchatStatus(nodes.get("parent"))?.text, text);
    assert.equal(
      subchatStatus(nodes.get("usb"))?.text,
      pending > 1 ? "Waiting for parent" : undefined,
    );
    assert.equal(
      subchatStatus(nodes.get("wake"))?.text,
      pending > 0 ? "Waiting for parent" : undefined,
    );
  }
});

it("keeps the parent's own work, questions and failures visible", () => {
  const parent = chat("parent", "working", { status: "active" });

  for (const current of [parent, chat("parent", "needs-you"), chat("parent", "failed")]) {
    const { nodes } = buildTree([current, child("usb", current !== parent)]);
    assert.equal(subchatStatus(nodes.get("parent")), null);
  }
});

it("ignores forks, unrelated waits and shelved children", () => {
  const { nodes } = buildTree([
    chat("parent"),
    { ...child("fork", true), originKind: "fork" },
    { ...child("shelf", true), shelvedAt: 1 },
    chat("join", "waiting", {
      parentThreadId: "parent",
      work: work("waiting", {
        waits: [
          {
            id: "join",
            reason: "Testing",
            actor: { kind: "thread", id: "parent", label: "Parent chat" },
          },
        ],
      }),
    }),
  ]);

  assert.equal(subchatStatus(nodes.get("parent")), null);
  assert.equal(subchatStatus(nodes.get("join")), null);
});
