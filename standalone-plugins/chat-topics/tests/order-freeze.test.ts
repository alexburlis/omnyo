import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hasShelfSectionTransition,
  isFreezePointerType,
  isShelfSectionKey,
  pinOrderedIds,
  pinSectionedEntries,
  transitionOrderFreeze,
  type OrderFreezeState,
} from "../lib/use-order-freeze.ts";

describe("order freeze state machine", () => {
  it("freezes on mouse and pen pointer entry and ignores touch", () => {
    assert.equal(isFreezePointerType("mouse"), true);
    assert.equal(isFreezePointerType("pen"), true);
    assert.equal(isFreezePointerType("touch"), false);

    const live: OrderFreezeState = { kind: "live" };
    assert.deepEqual(transitionOrderFreeze(live, { type: "POINTER_ENTER" }), {
      kind: "frozen",
      reason: "pointer-inside",
    });
    assert.deepEqual(transitionOrderFreeze(live, { type: "POINTER_MOVE" }), {
      kind: "frozen",
      reason: "pointer-inside",
    });
  });

  it("holds recent-click grace across brief pointer exits and drains once grace expires", () => {
    const clicked = transitionOrderFreeze(
      { kind: "frozen", reason: "pointer-inside" },
      { type: "CLICK" },
    );

    assert.deepEqual(clicked, { kind: "frozen", reason: "recent-click" });

    assert.deepEqual(transitionOrderFreeze(clicked, { type: "POINTER_ENTER" }), {
      kind: "frozen",
      reason: "recent-click",
    });

    const leftDuringGrace = transitionOrderFreeze(clicked, {
      type: "POINTER_LEAVE",
      graceActive: true,
    });

    assert.deepEqual(leftDuringGrace, { kind: "frozen", reason: "recent-click" });

    const graceExpiredOutside = transitionOrderFreeze(leftDuringGrace, {
      type: "GRACE_EXPIRED",
      pointerInside: false,
    });

    assert.deepEqual(graceExpiredOutside, { kind: "draining" });

    assert.deepEqual(
      transitionOrderFreeze(graceExpiredOutside, {
        type: "SETTLE_EXPIRED",
        pointerInside: false,
      }),
      { kind: "live" },
    );
  });

  it("returns to pointer-inside if grace expires while pointer is still inside", () => {
    const clicked: OrderFreezeState = { kind: "frozen", reason: "recent-click" };

    assert.deepEqual(
      transitionOrderFreeze(clicked, { type: "GRACE_EXPIRED", pointerInside: true }),
      {
        kind: "frozen",
        reason: "pointer-inside",
      },
    );
  });

  it("cancels draining if pointer re-enters before settle expires", () => {
    const draining = transitionOrderFreeze(
      { kind: "frozen", reason: "pointer-inside" },
      { type: "POINTER_LEAVE", graceActive: false },
    );

    assert.deepEqual(draining, { kind: "draining" });
    assert.deepEqual(transitionOrderFreeze(draining, { type: "POINTER_ENTER" }), {
      kind: "frozen",
      reason: "pointer-inside",
    });
    assert.deepEqual(
      transitionOrderFreeze(draining, { type: "SETTLE_EXPIRED", pointerInside: true }),
      {
        kind: "frozen",
        reason: "pointer-inside",
      },
    );
  });

  it("flushes to live outside and re-bases to pointer-inside when pointer is inside", () => {
    const frozen: OrderFreezeState = { kind: "frozen", reason: "recent-click" };

    assert.deepEqual(transitionOrderFreeze(frozen, { type: "FLUSH", pointerInside: false }), {
      kind: "live",
    });
    assert.deepEqual(transitionOrderFreeze(frozen, { type: "FLUSH", pointerInside: true }), {
      kind: "frozen",
      reason: "pointer-inside",
    });
  });

  it("resets to live from frozen, draining, and live states", () => {
    assert.deepEqual(
      transitionOrderFreeze({ kind: "frozen", reason: "pointer-inside" }, { type: "RESET" }),
      { kind: "live" },
    );
    assert.deepEqual(
      transitionOrderFreeze({ kind: "frozen", reason: "recent-click" }, { type: "RESET" }),
      { kind: "live" },
    );
    assert.deepEqual(transitionOrderFreeze({ kind: "draining" }, { type: "RESET" }), {
      kind: "live",
    });
    assert.deepEqual(transitionOrderFreeze({ kind: "live" }, { type: "RESET" }), { kind: "live" });
  });
});

describe("order pinning", () => {
  it("keeps surviving order, drops removed items immediately, and appends new items", () => {
    assert.deepEqual(pinOrderedIds(null, ["b", "a"]), ["b", "a"]);
    assert.deepEqual(pinOrderedIds(["a", "b", "c"], ["d", "c", "a"]), ["a", "c", "d"]);
  });

  it("moves cross-section transitions immediately while keeping same-section order pinned", () => {
    type Row = { id: string; section: string; unread: boolean; spinner: boolean };

    const initial: Row[] = [
      { id: "t1", section: "need", unread: true, spinner: false },
      { id: "t2", section: "run", unread: false, spinner: true },
      { id: "t3", section: "finished", unread: true, spinner: false },
      { id: "t5", section: "finished", unread: false, spinner: false },
    ];

    const snapshot = pinSectionedEntries(
      null,
      initial,
      (row) => row.id,
      (row) => row.section,
    );

    const live: Row[] = [
      { id: "t4", section: "need", unread: true, spinner: false },
      { id: "t5", section: "finished", unread: true, spinner: false },
      { id: "t3", section: "finished", unread: false, spinner: false },
      { id: "t1", section: "finished", unread: false, spinner: false },
      { id: "t2", section: "ready", unread: false, spinner: false },
    ];

    const pinned = pinSectionedEntries(
      snapshot.slots,
      live,
      (row) => row.id,
      (row) => row.section,
    );

    assert.deepEqual(
      pinned.entries.map((entry) => ({
        id: entry.item.id,
        section: entry.section,
        unread: entry.item.unread,
        spinner: entry.item.spinner,
      })),
      [
        { id: "t3", section: "finished", unread: false, spinner: false },
        { id: "t5", section: "finished", unread: true, spinner: false },
        { id: "t4", section: "need", unread: true, spinner: false },
        { id: "t1", section: "finished", unread: false, spinner: false },
        { id: "t2", section: "ready", unread: false, spinner: false },
      ],
    );

    const committed = pinSectionedEntries(
      null,
      live,
      (row) => row.id,
      (row) => row.section,
    );

    assert.deepEqual(
      committed.entries.map((entry) => ({ id: entry.item.id, section: entry.section })),
      [
        { id: "t4", section: "need" },
        { id: "t5", section: "finished" },
        { id: "t3", section: "finished" },
        { id: "t1", section: "finished" },
        { id: "t2", section: "ready" },
      ],
    );
  });

  it("removes the last finished working chat from Inbox run and moves it to finished or ready", () => {
    for (const targetSection of ["finished", "ready"] as const) {
      const initial = [
        { id: "w1", section: "run", state: "working" },
        { id: "d1", section: targetSection, state: "finished" },
      ];

      const snapshot = pinSectionedEntries(
        null,
        initial,
        (row) => row.id,
        (row) => row.section,
      );

      const live = [
        { id: "w1", section: targetSection, state: "finished" },
        { id: "d1", section: targetSection, state: "finished" },
      ];

      const pinned = pinSectionedEntries(
        snapshot.slots,
        live,
        (row) => row.id,
        (row) => row.section,
      );

      assert.deepEqual(
        pinned.entries.filter((entry) => entry.section === "run"),
        [],
      );
      assert.deepEqual(
        pinned.entries.map((entry) => [entry.item.id, entry.section]),
        [
          ["d1", targetSection],
          ["w1", targetSection],
        ],
      );
    }
  });

  it("moves a finished Projects working chat to open immediately while keeping existing open order pinned", () => {
    const initial = [
      { id: "w1", section: "proj_1:run" },
      { id: "o1", section: "proj_1:open" },
      { id: "o2", section: "proj_1:open" },
    ];

    const snapshot = pinSectionedEntries(
      null,
      initial,
      (row) => row.id,
      (row) => row.section,
    );

    const live = [
      { id: "o2", section: "proj_1:open" },
      { id: "w1", section: "proj_1:open" },
      { id: "o1", section: "proj_1:open" },
    ];

    const pinned = pinSectionedEntries(
      snapshot.slots,
      live,
      (row) => row.id,
      (row) => row.section,
    );

    assert.deepEqual(
      pinned.entries.map((entry) => [entry.item.id, entry.section]),
      [
        ["o1", "proj_1:open"],
        ["o2", "proj_1:open"],
        ["w1", "proj_1:open"],
      ],
    );
  });

  it("recognizes shelf section keys and transitions without flushing on pagination", () => {
    assert.equal(isShelfSectionKey("shelf"), true);
    assert.equal(isShelfSectionKey("proj_1:shelf"), true);
    assert.equal(isShelfSectionKey("finished"), false);
    assert.equal(isShelfSectionKey("proj_1:open"), false);
    assert.equal(isShelfSectionKey("proj_1:shelf:extra"), false);

    const idOf = (row: { id: string; section: string }) => row.id;
    const sectionOf = (row: { id: string; section: string }) => row.section;

    const initial = [
      { id: "r1", section: "finished" },
      { id: "s1", section: "shelf" },
      { id: "s2", section: "shelf" },
    ];

    assert.equal(hasShelfSectionTransition(null, initial, idOf, sectionOf), false);

    const pinned = pinSectionedEntries(null, initial, idOf, sectionOf);

    assert.equal(
      hasShelfSectionTransition(
        pinned.slots,
        [
          { id: "r1", section: "finished" },
          { id: "s2", section: "shelf" },
          { id: "s1", section: "shelf" },
          { id: "s3", section: "shelf" },
        ],
        idOf,
        sectionOf,
      ),
      false,
    );

    const paginated = pinSectionedEntries(
      pinned.slots,
      [
        { id: "r1", section: "finished" },
        { id: "s2", section: "shelf" },
        { id: "s1", section: "shelf" },
        { id: "s3", section: "shelf" },
      ],
      idOf,
      sectionOf,
    );

    assert.deepEqual(
      paginated.entries.map((entry) => [entry.item.id, entry.section]),
      [
        ["r1", "finished"],
        ["s1", "shelf"],
        ["s2", "shelf"],
        ["s3", "shelf"],
      ],
    );

    assert.equal(
      hasShelfSectionTransition(
        pinned.slots,
        [
          { id: "r1", section: "shelf" },
          { id: "s1", section: "shelf" },
          { id: "s2", section: "shelf" },
        ],
        idOf,
        sectionOf,
      ),
      true,
    );

    assert.equal(
      hasShelfSectionTransition(
        pinned.slots,
        [
          { id: "r1", section: "ready" },
          { id: "s1", section: "shelf" },
          { id: "s2", section: "shelf" },
        ],
        idOf,
        sectionOf,
      ),
      false,
    );
  });

  it("flushes pinned order to live order when shelving or unshelving in Inbox and Projects", () => {
    const idOf = (row: { id: string; section: string }) => row.id;
    const sectionOf = (row: { id: string; section: string }) => row.section;

    for (const [activeSection, shelfSection] of [
      ["finished", "shelf"],
      ["proj_1:open", "proj_1:shelf"],
    ] as const) {
      const beforeShelve = pinSectionedEntries(
        null,
        [
          { id: "a1", section: activeSection },
          { id: "a2", section: activeSection },
          { id: "s1", section: shelfSection },
          { id: "s2", section: shelfSection },
        ],
        idOf,
        sectionOf,
      );

      const afterShelve = pinSectionedEntries(
        beforeShelve.slots,
        [
          { id: "a2", section: activeSection },
          { id: "a1", section: shelfSection },
          { id: "s1", section: shelfSection },
          { id: "s2", section: shelfSection },
        ],
        idOf,
        sectionOf,
      );

      assert.deepEqual(
        afterShelve.entries.map((entry) => [entry.item.id, entry.section]),
        [
          ["a2", activeSection],
          ["a1", shelfSection],
          ["s1", shelfSection],
          ["s2", shelfSection],
        ],
      );

      const afterUnshelve = pinSectionedEntries(
        afterShelve.slots,
        [
          { id: "a1", section: activeSection },
          { id: "a2", section: activeSection },
          { id: "s1", section: shelfSection },
          { id: "s2", section: shelfSection },
        ],
        idOf,
        sectionOf,
      );

      assert.deepEqual(
        afterUnshelve.entries.map((entry) => [entry.item.id, entry.section]),
        [
          ["a1", activeSection],
          ["a2", activeSection],
          ["s1", shelfSection],
          ["s2", shelfSection],
        ],
      );
    }
  });
});
