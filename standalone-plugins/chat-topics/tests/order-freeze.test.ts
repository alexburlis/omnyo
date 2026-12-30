import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isFreezePointerType,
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
});

describe("order pinning", () => {
  it("keeps surviving order, drops removed items immediately, and appends new items", () => {
    assert.deepEqual(pinOrderedIds(null, ["b", "a"]), ["b", "a"]);
    assert.deepEqual(pinOrderedIds(["a", "b", "c"], ["d", "c", "a"]), ["a", "c", "d"]);
  });

  it("pins section membership and order while exposing live visual state at Frame 0", () => {
    type Row = { id: string; section: string; unread: boolean; spinner: boolean };

    const initial: Row[] = [
      { id: "t1", section: "need", unread: true, spinner: false },
      { id: "t2", section: "run", unread: false, spinner: true },
      { id: "t3", section: "finished", unread: true, spinner: false },
    ];

    const snapshot = pinSectionedEntries(
      null,
      initial,
      (row) => row.id,
      (row) => row.section,
    );

    const live: Row[] = [
      { id: "t4", section: "need", unread: true, spinner: false },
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
        liveSection: entry.item.section,
        unread: entry.item.unread,
        spinner: entry.item.spinner,
      })),
      [
        { id: "t1", section: "need", liveSection: "finished", unread: false, spinner: false },
        { id: "t2", section: "run", liveSection: "ready", unread: false, spinner: false },
        { id: "t4", section: "need", liveSection: "need", unread: true, spinner: false },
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
        { id: "t1", section: "finished" },
        { id: "t2", section: "ready" },
      ],
    );
  });
});
