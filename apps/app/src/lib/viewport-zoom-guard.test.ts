// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { installViewportZoomGuard } from "./viewport-zoom-guard";

function createTouchEvent(
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  touchCount: number,
  options: { cancelable?: boolean } = {},
): TouchEvent {
  const event = new Event(type, {
    bubbles: true,
    cancelable: options.cancelable ?? true,
  });

  Object.defineProperty(event, "touches", {
    value: Array.from({ length: touchCount }, () => ({})),
  });

  return event as TouchEvent;
}

describe("installViewportZoomGuard", () => {
  afterEach(() => {
    delete window.omnyoDesktop;
    vi.restoreAllMocks();
  });

  it("cancels gesturestart, gesturechange, and gestureend when unhandled", () => {
    const dispose = installViewportZoomGuard(document);

    try {
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      }
    } finally {
      dispose();
    }
  });

  it("cancels multi-touch pinch moves while leaving single-finger touches uncanceled", () => {
    const dispose = installViewportZoomGuard(document);

    try {
      const singleStart = createTouchEvent("touchstart", 1);
      const singleMove = createTouchEvent("touchmove", 1);
      document.body.dispatchEvent(singleStart);
      document.body.dispatchEvent(singleMove);
      expect(singleStart.defaultPrevented).toBe(false);
      expect(singleMove.defaultPrevented).toBe(false);

      const pinchStart = createTouchEvent("touchstart", 2);
      const pinchMove = createTouchEvent("touchmove", 2);
      const oneFingerAfterPinch = createTouchEvent("touchmove", 1);
      document.body.dispatchEvent(pinchStart);
      document.body.dispatchEvent(pinchMove);
      document.body.dispatchEvent(oneFingerAfterPinch);
      expect(pinchStart.defaultPrevented).toBe(false);
      expect(pinchMove.defaultPrevented).toBe(true);
      expect(oneFingerAfterPinch.defaultPrevented).toBe(false);

      const pinchEnd = createTouchEvent("touchend", 1);
      document.body.dispatchEvent(pinchEnd);
      expect(pinchEnd.defaultPrevented).toBe(false);

      const moveAfterLift = createTouchEvent("touchmove", 2);
      document.body.dispatchEvent(moveAfterLift);
      expect(moveAfterLift.defaultPrevented).toBe(false);
    } finally {
      dispose();
    }
  });

  it("cancels ctrl+wheel on web browsers while allowing normal wheel events", () => {
    const dispose = installViewportZoomGuard(document);

    try {
      const normalWheel = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 40,
      });

      const pinchWheel = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -10,
      });

      document.body.dispatchEvent(normalWheel);
      document.body.dispatchEvent(pinchWheel);
      expect(normalWheel.defaultPrevented).toBe(false);
      expect(pinchWheel.defaultPrevented).toBe(true);
    } finally {
      dispose();
    }
  });

  it("skips ctrl+wheel blocking in Electron desktop or when disabled", () => {
    window.omnyoDesktop = {} as NonNullable<typeof window.omnyoDesktop>;
    const disposeDesktop = installViewportZoomGuard(document);

    try {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -10,
      });

      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      disposeDesktop();
    }

    delete window.omnyoDesktop;

    const disposeExplicit = installViewportZoomGuard(document, {
      blockCtrlWheel: false,
    });

    try {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -10,
      });

      document.body.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      disposeExplicit();
    }
  });

  it("runs in bubble phase so descendant handlers handle events first", () => {
    const dispose = installViewportZoomGuard(document);
    const child = document.createElement("div");
    document.body.append(child);
    let sawUncanceledAtChild = false;

    const handleChildGesture = (event: Event) => {
      sawUncanceledAtChild = !event.defaultPrevented;
      event.preventDefault();
    };

    child.addEventListener("gesturestart", handleChildGesture);

    try {
      const event = new Event("gesturestart", {
        bubbles: true,
        cancelable: true,
      });

      child.dispatchEvent(event);
      expect(sawUncanceledAtChild).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    } finally {
      child.removeEventListener("gesturestart", handleChildGesture);
      child.remove();
      dispose();
    }
  });

  it("removes all listeners on dispose", () => {
    const dispose = installViewportZoomGuard(document);
    document.body.dispatchEvent(createTouchEvent("touchstart", 2));
    dispose();

    const gesture = new Event("gesturestart", {
      bubbles: true,
      cancelable: true,
    });

    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -10,
    });

    const touchMove = createTouchEvent("touchmove", 2);

    document.body.dispatchEvent(gesture);
    document.body.dispatchEvent(wheel);
    document.body.dispatchEvent(touchMove);
    expect(gesture.defaultPrevented).toBe(false);
    expect(wheel.defaultPrevented).toBe(false);
    expect(touchMove.defaultPrevented).toBe(false);
  });
});
