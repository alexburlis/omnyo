import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  groupedOrder,
  inboxGroups,
  inboxGroupLayout,
  moveInboxGroupOrder,
  stepInboxGroupOrder,
  stepInboxMemberOrder,
} from "../lib/inbox-groups.ts";
import { INBOX_SECTION_KEYS, normalizeOrder } from "../lib/inbox-order.ts";

const keys = (groups: ReturnType<typeof inboxGroups>) => groups.map((group) => group.key);

describe("inbox groups", () => {
  it("reads the default order as what needs you, what is moving, what is open, what is put away", () => {
    assert.deepEqual(inboxGroups(INBOX_SECTION_KEYS), [
      { key: "need", members: ["need", "failed"] },
      { key: "run", members: ["run"] },
      { key: "open", members: ["finished", "ready", "waiting"] },
      { key: "shelf", members: ["shelf"] },
    ]);
  });

  it("keeps an owner's saved order inside and between groups", () => {
    const groups = inboxGroups(normalizeOrder(["shelf", "waiting", "ready", "run", "need"]));

    assert.deepEqual(keys(groups), ["shelf", "open", "run", "need"]);
    assert.deepEqual(groups[1].members, ["waiting", "ready", "finished"]);
  });

  it("drops a group only when every section in it is hidden", () => {
    assert.deepEqual(
      keys(inboxGroups(INBOX_SECTION_KEYS, new Set(["failed", "shelf", "ready"] as const))),
      ["need", "run", "open"],
    );
  });

  it("uses the Open fold for a lone Waiting section and restores separate folds when other chats return", () => {
    const counts = { need: 0, failed: 0, run: 0, finished: 1, waiting: 2, ready: 0, shelf: 0 };

    const layout = (hidden: boolean, folded: string) => {
      const groups = inboxGroups(
        ["waiting", "finished", "ready"],
        new Set(hidden ? ["finished"] : []),
      );

      return inboxGroupLayout(groups, counts, (key) => key === folded, false)[0];
    };

    assert.deepEqual(layout(true, "waiting"), {
      key: "open",
      count: 2,
      waitingOnly: true,
      open: true,
      sections: [{ section: "waiting", heading: null, open: true }],
    });
    assert.equal(layout(true, "open").open, false);
    assert.deepEqual(layout(false, "waiting").sections, [
      { section: "waiting", heading: "toggle", open: false },
      { section: "finished", heading: "label", open: true },
    ]);
  });

  it("moves a whole group without losing a section", () => {
    const moved = moveInboxGroupOrder(INBOX_SECTION_KEYS, "open", "need", "before");

    assert.deepEqual(keys(inboxGroups(moved)), ["open", "need", "run", "shelf"]);
    assert.deepEqual([...moved].sort(), [...INBOX_SECTION_KEYS].sort());
  });

  it("steps groups and members, stopping at either end", () => {
    const order = groupedOrder(INBOX_SECTION_KEYS);

    assert.deepEqual(keys(inboxGroups(stepInboxGroupOrder(order, "shelf", -1))), [
      "need",
      "run",
      "shelf",
      "open",
    ]);
    assert.deepEqual(stepInboxGroupOrder(order, "need", -1), order);
    assert.deepEqual(inboxGroups(stepInboxMemberOrder(order, "ready", -1))[2].members, [
      "ready",
      "finished",
      "waiting",
    ]);
    assert.deepEqual(stepInboxMemberOrder(order, "run", 1), order);
  });
});
