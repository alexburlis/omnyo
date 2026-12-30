import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  groupedOrder,
  inboxGroups,
  INBOX_GROUP_LABEL,
  inboxGroupLayout,
  moveInboxGroupOrder,
  stepInboxGroupOrder,
  stepInboxMemberOrder,
} from "../lib/inbox-groups.ts";
import { INBOX_SECTION_KEYS, normalizeOrder } from "../lib/inbox-order.ts";

const keys = (groups: ReturnType<typeof inboxGroups>) => groups.map((group) => group.key);

describe("inbox groups", () => {
  it("reads the default order as what needs you, what failed, what is moving, what is open, what is waiting, what is put away", () => {
    assert.deepEqual(inboxGroups(normalizeOrder([])), [
      { key: "need", members: ["need"] },
      { key: "failed", members: ["failed"] },
      { key: "run", members: ["run"] },
      { key: "open", members: ["finished", "ready"] },
      { key: "waiting", members: ["waiting"] },
      { key: "shelf", members: ["shelf"] },
    ]);
  });

  it("keeps an owner's saved order inside and between groups", () => {
    const groups = inboxGroups(normalizeOrder(["shelf", "waiting", "ready", "run", "need"]));

    assert.deepEqual(keys(groups), ["shelf", "waiting", "open", "run", "need", "failed"]);
    assert.deepEqual(groups[2].members, ["ready", "finished"]);
  });

  it("drops a group only when every section in it is hidden", () => {
    assert.deepEqual(
      keys(
        inboxGroups(normalizeOrder([]), new Set(["failed", "shelf", "waiting", "ready"] as const)),
      ),
      ["need", "run", "open"],
    );
  });

  it("keeps Waiting as its own toggleable group while Results holds Finished and Ready to archive", () => {
    assert.equal(INBOX_GROUP_LABEL.open, "Results");
    const counts = { need: 0, failed: 0, run: 0, finished: 1, waiting: 2, ready: 1, shelf: 0 };

    const layout = (hiddenFinished: boolean, folded: string) => {
      const groups = inboxGroups(normalizeOrder([]), new Set(hiddenFinished ? ["finished"] : []));

      return inboxGroupLayout(groups, counts, (key) => key === folded, false);
    };

    const full = layout(false, "waiting");
    const openGroup = full.find((group) => group.key === "open");
    const waitingGroup = full.find((group) => group.key === "waiting");

    assert.deepEqual(openGroup, {
      key: "open",
      count: 2,
      open: true,
      sections: [
        { section: "finished", heading: null, open: true },
        { section: "ready", heading: "toggle", open: true },
      ],
    });
    assert.deepEqual(waitingGroup, {
      key: "waiting",
      count: 2,
      open: false,
      sections: [{ section: "waiting", heading: null, open: true }],
    });

    const readyOnly = layout(true, "ready").find((group) => group.key === "open");
    assert.deepEqual(readyOnly?.sections, [{ section: "ready", heading: "toggle", open: false }]);
  });

  it("keeps every group on the indicated side of the target after restoring the order", () => {
    const order = normalizeOrder([]);
    const groups = keys(inboxGroups(order));

    for (const moved of groups) {
      for (const target of groups) {
        if (moved === target) continue;

        for (const place of ["before", "after"] as const) {
          const expected = groups.filter((key) => key !== moved);
          expected.splice(expected.indexOf(target) + (place === "after" ? 1 : 0), 0, moved);
          const saved = moveInboxGroupOrder(order, moved, target, place);

          assert.deepEqual(
            keys(inboxGroups(normalizeOrder(saved))),
            expected,
            `${moved} ${place} ${target}`,
          );
        }
      }
    }
  });

  it("moves a whole group without losing a section", () => {
    const moved = moveInboxGroupOrder(normalizeOrder([]), "open", "need", "before");

    assert.deepEqual(keys(inboxGroups(moved)), [
      "open",
      "need",
      "failed",
      "run",
      "waiting",
      "shelf",
    ]);
    assert.deepEqual([...moved].sort(), [...INBOX_SECTION_KEYS].sort());
  });

  it("steps groups and members, stopping at either end", () => {
    const order = groupedOrder(normalizeOrder([]));

    assert.deepEqual(keys(inboxGroups(stepInboxGroupOrder(order, "shelf", -1))), [
      "need",
      "failed",
      "run",
      "open",
      "shelf",
      "waiting",
    ]);
    assert.deepEqual(stepInboxGroupOrder(order, "need", -1), order);
    assert.deepEqual(inboxGroups(stepInboxMemberOrder(order, "ready", -1))[3].members, [
      "ready",
      "finished",
    ]);
    assert.deepEqual(stepInboxMemberOrder(order, "waiting", 1), order);
    assert.deepEqual(stepInboxMemberOrder(order, "run", 1), order);
  });
});
