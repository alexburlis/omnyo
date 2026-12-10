import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dragScrollTop,
  thumbGeometry,
  transitionScrollbar,
  type ScrollbarPhase,
} from "../lib/overlay-scrollbar.ts";

test("no thumb when the list does not overflow", () => {
  assert.equal(thumbGeometry({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 }, 380), null);
  assert.equal(thumbGeometry({ scrollTop: 0, scrollHeight: 401, clientHeight: 400 }, 380), null);
});

test("thumb size follows the visible share and travels the whole track", () => {
  const metrics = { scrollHeight: 2000, clientHeight: 500 };
  assert.deepEqual(thumbGeometry({ ...metrics, scrollTop: 0 }, 400), { size: 100, offset: 0 });
  assert.deepEqual(thumbGeometry({ ...metrics, scrollTop: 1500 }, 400), { size: 100, offset: 300 });
  assert.deepEqual(thumbGeometry({ ...metrics, scrollTop: 750 }, 400), { size: 100, offset: 150 });
});

test("thumb keeps a minimum size and clamps elastic overscroll", () => {
  const metrics = { scrollHeight: 100_000, clientHeight: 500 };
  assert.deepEqual(thumbGeometry({ ...metrics, scrollTop: -40 }, 400), { size: 24, offset: 0 });
  assert.deepEqual(thumbGeometry({ ...metrics, scrollTop: 200_000 }, 400), {
    size: 24,
    offset: 376,
  });
});

test("dragging the thumb maps track travel onto scroll range", () => {
  const metrics = { scrollHeight: 2000, clientHeight: 500 };
  assert.equal(dragScrollTop(0, 150, metrics, 400, 100), 750);
  assert.equal(dragScrollTop(750, -1000, metrics, 400, 100), 0);
  assert.equal(dragScrollTop(750, 1000, metrics, 400, 100), 1500);
});

test("the thumb hides after idle unless hovered or dragged", () => {
  let phase: ScrollbarPhase = { kind: "hidden" };
  phase = transitionScrollbar(phase, { type: "SCROLL" });
  assert.equal(phase.kind, "shown");
  assert.equal(transitionScrollbar(phase, { type: "IDLE", hovered: true }).kind, "shown");
  assert.equal(transitionScrollbar(phase, { type: "IDLE", hovered: false }).kind, "hidden");

  phase = transitionScrollbar(phase, {
    type: "DRAG_START",
    pointerId: 1,
    startY: 10,
    startScrollTop: 0,
  });
  assert.equal(transitionScrollbar(phase, { type: "SCROLL" }).kind, "dragging");
  assert.equal(transitionScrollbar(phase, { type: "IDLE", hovered: false }).kind, "dragging");
  assert.equal(transitionScrollbar(phase, { type: "DRAG_END", pointerId: 2 }).kind, "dragging");
  assert.equal(transitionScrollbar(phase, { type: "DRAG_END", pointerId: 1 }).kind, "shown");
});
