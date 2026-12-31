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

function* permutations<T>(items: readonly T[]): Generator<T[]> {
  if (items.length === 0) yield [];

  for (const [index, item] of items.entries()) {
    const rest = items.filter((_, position) => position !== index);

    for (const tail of permutations(rest)) yield [item, ...tail];
  }
}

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

  it("restores every drop and Settings move across all group and Results orders", () => {
    const defaults = inboxGroups(normalizeOrder([]));

    for (const groups of permutations(defaults)) {
      for (const reverse of [false, true]) {
        const members = (group: (typeof groups)[number]) =>
          reverse ? [...group.members].reverse() : group.members;

        const order = groups.flatMap(members);

        for (const [index, moved] of groups.entries()) {
          for (const step of [-1, 1] as const) {
            const expected = [...groups];
            const target = expected[index + step];

            if (target) {
              expected[index] = target;
              expected[index + step] = moved;
            }

            assert.deepEqual(
              stepInboxGroupOrder(order, moved.key, step),
              expected.flatMap(members),
            );
          }

          for (const target of groups) {
            for (const place of ["before", "after"] as const) {
              const expected = groups.filter((group) => group !== moved);

              const at =
                moved === target ? index : expected.indexOf(target) + (place === "after" ? 1 : 0);

              expected.splice(at, 0, moved);
              const saved = moveInboxGroupOrder(order, moved.key, target.key, place);

              assert.deepEqual(normalizeOrder(saved), expected.flatMap(members));
            }
          }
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
