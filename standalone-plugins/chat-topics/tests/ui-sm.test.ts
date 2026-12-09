import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createShelfDragController,
  shelfRowDragOf,
  type ShelfDragEnvironment,
  type ShelfDragView,
} from "../components/shelf-drag.ts";
import { transitionSectionDrag, type SectionDragState } from "../components/section-drag.ts";
import { transitionPointerGesture, type PointerGesture } from "../lib/selection-sync.ts";
import { transitionPopover, type PopoverState } from "../lib/task-manager.ts";
import {
  transitionAnswers,
  transitionCapsuleAlert,
  transitionCapsulePanel,
  transitionHint,
  transitionInlineEdit,
  transitionPeek,
  transitionSaveState,
  type AnswerFlights,
  type CapsuleAlert,
  type CapsulePanel,
  type HintState,
  type InlineEditState,
  type PeekState,
  type SaveState,
} from "../lib/ui-machines.ts";
import { transitionShelfReorder, type ShelfReorderState } from "../lib/use-shelf-reorder.ts";
import type { TaskUsage } from "../lib/use-task-usage.ts";

function fakeEventTarget() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (listener === null) return;
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (listener === null) return;
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, payload: Event) {
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        if ("handleEvent" in listener) listener.handleEvent(payload);
        else listener(payload);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe("PopoverState (SM-102)", () => {
  it("freezes usage on exit and cancels pending-close on re-enter", () => {
    const off: TaskUsage = { kind: "off" };
    const loading: TaskUsage = { kind: "loading" };

    let state: PopoverState = { kind: "closed" };
    state = transitionPopover(state, { type: "HOVER_ENTER" });
    assert.deepEqual(state, { kind: "pending-open", trigger: "hover" });

    state = transitionPopover(state, { type: "OPEN_TIMER_FIRED" });
    assert.deepEqual(state, { kind: "open" });

    state = transitionPopover(state, { type: "HOVER_LEAVE", compact: false });
    assert.deepEqual(state, { kind: "pending-close" });

    state = transitionPopover(state, { type: "HOVER_ENTER" });
    assert.deepEqual(state, { kind: "open" });

    state = transitionPopover(state, { type: "HOVER_LEAVE", compact: false });
    state = transitionPopover(state, {
      type: "CLOSE_TIMER_FIRED",
      keepOpen: false,
      frozenUsage: loading,
    });
    assert.deepEqual(state, { kind: "exiting", frozenUsage: loading });

    state = transitionPopover(state, { type: "CLOSE_IMMEDIATE", compact: true, frozenUsage: off });
    assert.deepEqual(state, { kind: "closed" });
  });
});

describe("CapsulePanel and CapsuleAlert (SM-106)", () => {
  it("refuses unpositioned open and resets pause state in one RAISE transition", () => {
    let panel: CapsulePanel = { kind: "closed" };
    panel = transitionCapsulePanel(panel, { type: "OPEN", position: null });
    assert.deepEqual(panel, { kind: "closed" });

    const position = { left: 10, bottom: 20, originX: 30 };
    panel = transitionCapsulePanel(panel, { type: "OPEN", position });
    assert.deepEqual(panel, { kind: "open", position });

    panel = transitionCapsulePanel(panel, { type: "DISMISS" });
    assert.deepEqual(panel, { kind: "closing", position });

    panel = transitionCapsulePanel(panel, { type: "EXIT_DONE" });
    assert.deepEqual(panel, { kind: "closed" });

    const alert1 = {
      id: "t1",
      projectId: "p1",
      title: "One",
      line: null,
      state: "done" as const,
      label: "Finished",
      duration: 4500,
      raisedAt: 1000,
    };

    const alert2 = { ...alert1, id: "t2", title: "Two", raisedAt: 2000 };

    let alertState: CapsuleAlert = { kind: "none" };
    alertState = transitionCapsuleAlert(alertState, { type: "RAISE", alert: alert1, now: 1000 });
    alertState = transitionCapsuleAlert(alertState, { type: "PAUSE", now: 1500 });
    assert.equal(alertState.kind, "paused");

    if (alertState.kind === "paused") assert.equal(alertState.remainingMs, 4000);

    alertState = transitionCapsuleAlert(alertState, { type: "RAISE", alert: alert2, now: 2000 });
    assert.equal(alertState.kind, "running");
  });
});

describe("ShelfDrag controller (SM-107)", () => {
  it("emits zero setView calls on plain click, aborts on disable, and cleans up swallow timer", async () => {
    const win = fakeEventTarget();
    const views: ShelfDragView[] = [];
    const drops: string[] = [];
    let enabled = true;
    let cursorGrabbing = false;

    const env: ShelfDragEnvironment = {
      windowTarget: {
        addEventListener: win.addEventListener,
        removeEventListener: win.removeEventListener,
      },
      requestFrame: () => 1,
      cancelFrame: () => {},
      clearSelection: () => {},
      setGrabbingCursor: (active) => {
        cursorGrabbing = active;
      },
      scrollerBox: () => ({ left: 0, right: 200, top: 0, bottom: 200 }),
      scrollStep: () => false,
      rowDropAt: () => ({ id: "b", place: "after" }),
    };

    const controller = createShelfDragController(
      env,
      (view) => views.push(view),
      () => ({
        enabled,
        onDrop: (list, moved, target, place) => drops.push(`${list}:${moved}:${target}:${place}`),
      }),
    );

    controller.start({ list: "shelf", id: "a", pointerId: 1, clientX: 10, clientY: 10 });
    assert.equal(controller.inspect().gesture, "pressing");
    win.dispatch("pointerup", Object.assign(new Event("pointerup"), { pointerId: 1 }));
    assert.equal(views.length, 0);
    assert.equal(controller.inspect().gesture, "idle");

    controller.start({ list: "shelf", id: "a", pointerId: 2, clientX: 10, clientY: 10 });
    win.dispatch(
      "pointermove",
      Object.assign(new Event("pointermove"), { pointerId: 2, clientX: 10, clientY: 25 }),
    );
    assert.equal(controller.inspect().gesture, "dragging");
    assert.equal(cursorGrabbing, true);
    assert.equal(shelfRowDragOf(views[views.length - 1], "a"), "dragged");

    enabled = false;
    controller.abort();
    assert.equal(controller.inspect().gesture, "idle");
    assert.equal(cursorGrabbing, false);

    enabled = true;
    controller.start({ list: "shelf", id: "a", pointerId: 3, clientX: 10, clientY: 10 });
    win.dispatch(
      "pointermove",
      Object.assign(new Event("pointermove"), { pointerId: 3, clientX: 10, clientY: 25 }),
    );
    win.dispatch("pointerup", Object.assign(new Event("pointerup"), { pointerId: 3 }));
    assert.deepEqual(drops, ["shelf:a:b:after"]);
    assert.equal(controller.inspect().swallow, "armed");
    assert.equal(win.listenerCount("click"), 1);

    controller.dispose();
    assert.equal(controller.inspect().swallow, "idle");
    assert.equal(win.listenerCount("click"), 0);
  });
});

describe("ShelfReorderState (SM-109)", () => {
  it("guards concurrent move while saving and gates rejection by requestId", () => {
    let state: ShelfReorderState = { kind: "idle" };
    state = transitionShelfReorder(state, { type: "START", requestId: 1, order: ["b", "a"] });
    assert.equal(state.kind, "saving");

    const blocked = transitionShelfReorder(state, {
      type: "START",
      requestId: 2,
      order: ["a", "b"],
    });

    assert.equal(blocked, state);

    const staleFail = transitionShelfReorder(state, { type: "FAILED", requestId: 99 });
    assert.equal(staleFail, state);

    state = transitionShelfReorder(state, {
      type: "SAVED",
      requestId: 1,
      settled: ["a", "b"],
      live: ["a", "b"],
    });
    assert.equal(state.kind, "holding");

    state = transitionShelfReorder(state, { type: "RELEASE" });
    assert.deepEqual(state, { kind: "idle" });
  });
});

describe("InlineEditState (SM-110)", () => {
  it("bumps attempt on START so stale Edit #1 failure never leaks into Edit #2", () => {
    let state: InlineEditState = { kind: "idle", attempt: 0 };
    state = transitionInlineEdit(state, { type: "START", original: "Old" });
    state = transitionInlineEdit(state, { type: "CHANGE", value: "First" });
    state = transitionInlineEdit(state, { type: "SUBMIT", emptyError: "Required" });
    assert.equal(state.kind, "saving");
    const firstAttempt = state.attempt;

    state = transitionInlineEdit(state, { type: "START", original: "Old" });
    assert.equal(state.kind, "editing");
    assert.equal(state.attempt > firstAttempt, true);

    const afterStaleError = transitionInlineEdit(state, {
      type: "COMMIT_ERR",
      attempt: firstAttempt,
      error: "Failed",
    });

    assert.equal(afterStaleError, state);
    assert.equal(afterStaleError.kind, "editing");
  });
});

describe("SaveState (SM-111)", () => {
  it("enforces single-flight guard and ignores stale requestId completion", () => {
    let state: SaveState = { kind: "idle" };
    state = transitionSaveState(state, { type: "START", requestId: 1 });
    assert.equal(transitionSaveState(state, { type: "START", requestId: 2 }), state);
    assert.equal(transitionSaveState(state, { type: "SUCCEEDED", requestId: 99 }), state);
    state = transitionSaveState(state, { type: "FAILED", requestId: 1, message: "Oops" });
    assert.deepEqual(state, { kind: "error", message: "Oops" });
  });
});

describe("SectionDragState (SM-112)", () => {
  it("tracks dragging and resets cleanly on END", () => {
    let state: SectionDragState = { kind: "idle" };
    state = transitionSectionDrag(state, { type: "START", key: "need" });
    state = transitionSectionDrag(state, { type: "OVER", key: "ready", place: "before" });
    assert.deepEqual(state, {
      kind: "dragging",
      key: "need",
      drop: { key: "ready", place: "before" },
    });
    state = transitionSectionDrag(state, { type: "END" });
    assert.deepEqual(state, { kind: "idle" });
  });
});

describe("PointerGesture (SM-113)", () => {
  it("clears gesture to idle on pointercancel instead of leaving swallow-click", () => {
    let state: PointerGesture = { kind: "idle" };

    state = transitionPointerGesture(state, {
      type: "START_DRAG",
      pointerId: 7,
      start: "a",
      order: ["a", "b"],
      base: null,
    });
    state = transitionPointerGesture(state, { type: "MOVE", pointerId: 7, id: "b" });
    state = transitionPointerGesture(state, { type: "POINTER_CANCEL", pointerId: 7 });
    assert.deepEqual(state, { kind: "idle" });

    state = transitionPointerGesture(state, {
      type: "START_DRAG",
      pointerId: 8,
      start: "a",
      order: ["a", "b"],
      base: null,
    });
    state = transitionPointerGesture(state, { type: "MOVE", pointerId: 8, id: "b" });
    state = transitionPointerGesture(state, { type: "POINTER_UP", pointerId: 8 });
    assert.deepEqual(state, { kind: "swallow-click" });
  });
});

describe("HintState (SM-114)", () => {
  it("cancels pending hover on focus and skips re-arming timer when already open", () => {
    let state: HintState = "closed";
    state = transitionHint(state, { type: "POINTER_ENTER" });
    assert.equal(state, "pending");

    state = transitionHint(state, { type: "FOCUS", focusVisible: false });
    assert.equal(state, "closed");

    state = transitionHint(state, { type: "POINTER_ENTER" });
    state = transitionHint(state, { type: "FOCUS", focusVisible: true });
    assert.equal(state, "open");

    state = transitionHint(state, { type: "POINTER_ENTER" });
    assert.equal(state, "open");
  });
});

describe("PeekState (SM-115)", () => {
  it("opens after the hover delay and closes when the pointer leaves row and card", () => {
    let state: PeekState = { kind: "closed" };
    state = transitionPeek(state, { type: "ROW_ENTER", key: "a" });
    assert.deepEqual(state, { kind: "pending", key: "a" });

    state = transitionPeek(state, { type: "OPEN_TIMER" });
    assert.deepEqual(state, { kind: "open", key: "a" });

    state = transitionPeek(state, { type: "ROW_LEAVE" });
    assert.deepEqual(state, { kind: "leaving", key: "a" });

    state = transitionPeek(state, { type: "CARD_ENTER" });
    assert.deepEqual(state, { kind: "open", key: "a" });

    state = transitionPeek(state, { type: "CARD_LEAVE" });
    state = transitionPeek(state, { type: "CLOSE_TIMER" });
    assert.deepEqual(state, { kind: "closed" });
  });

  it("cancels a pending hover, ignores stale timers and swaps rows without a new delay", () => {
    let state: PeekState = { kind: "closed" };
    state = transitionPeek(state, { type: "ROW_ENTER", key: "a" });
    state = transitionPeek(state, { type: "ROW_LEAVE" });
    assert.deepEqual(state, { kind: "closed" });
    assert.equal(transitionPeek(state, { type: "OPEN_TIMER" }), state);
    assert.equal(transitionPeek(state, { type: "CLOSE_TIMER" }), state);

    state = transitionPeek(state, { type: "SHOW", key: "a" });
    assert.deepEqual(state, { kind: "open", key: "a" });
    assert.equal(transitionPeek(state, { type: "SHOW", key: "a" }), state);

    state = transitionPeek(state, { type: "ROW_LEAVE" });
    state = transitionPeek(state, { type: "ROW_ENTER", key: "b" });
    assert.deepEqual(state, { kind: "open", key: "b" });

    state = transitionPeek(state, { type: "DISMISS" });
    assert.deepEqual(state, { kind: "closed" });
    assert.equal(transitionPeek(state, { type: "DISMISS" }), state);
  });
});

describe("AnswerFlights (SM-116)", () => {
  it("tracks one answer from sending to sent and forgets it when the question reopens", () => {
    let state: AnswerFlights = new Map();
    state = transitionAnswers(state, { type: "SEND", id: "q1" });
    assert.deepEqual(state.get("q1"), { kind: "sending" });
    assert.equal(transitionAnswers(state, { type: "SEND", id: "q1" }), state);
    assert.equal(transitionAnswers(state, { type: "REOPENED", ids: ["q1"] }), state);

    state = transitionAnswers(state, { type: "SENT", id: "q1" });
    assert.deepEqual(state.get("q1"), { kind: "sent" });
    assert.equal(transitionAnswers(state, { type: "REOPENED", ids: ["q2"] }), state);

    state = transitionAnswers(state, { type: "REOPENED", ids: ["q1"] });
    assert.equal(state.has("q1"), false);
  });

  it("keeps a failure until the answer is sent again and ignores results nobody awaits", () => {
    let state: AnswerFlights = new Map();
    assert.equal(transitionAnswers(state, { type: "SENT", id: "q1" }), state);
    assert.equal(transitionAnswers(state, { type: "FAILED", id: "q1", message: "No" }), state);

    state = transitionAnswers(state, { type: "SEND", id: "q1" });
    state = transitionAnswers(state, { type: "FAILED", id: "q1", message: "Offline" });
    assert.deepEqual(state.get("q1"), { kind: "failed", message: "Offline" });

    state = transitionAnswers(state, { type: "SEND", id: "q1" });
    assert.deepEqual(state.get("q1"), { kind: "sending" });
  });
});
