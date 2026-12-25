// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { buildDisableZoomScript, VIEWPORT_NO_ZOOM_CONTENT } from "./shell-zoom";

function createTouchEvent(
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  touchCount: number,
): TouchEvent {
  const event = new Event(type, { bubbles: true, cancelable: true });

  Object.defineProperty(event, "touches", {
    value: Array.from({ length: touchCount }, () => ({})),
  });

  return event as TouchEvent;
}

describe("buildDisableZoomScript", () => {
  afterEach(() => {
    delete (window as { __omnyoDisableZoomInstalled?: boolean })
      .__omnyoDisableZoomInstalled;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("creates a locked viewport meta tag when none exists", () => {
    new Function(buildDisableZoomScript())();

    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="viewport"]',
    );

    expect(meta?.getAttribute("content")).toBe(VIEWPORT_NO_ZOOM_CONTENT);
  });

  it("upgrades a zoomable viewport meta tag and preserves an already-locked tag", () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "viewport");
    meta.setAttribute("content", "width=device-width, initial-scale=1");
    document.head.appendChild(meta);

    new Function(buildDisableZoomScript())();
    expect(meta.getAttribute("content")).toBe(VIEWPORT_NO_ZOOM_CONTENT);

    delete (window as { __omnyoDisableZoomInstalled?: boolean })
      .__omnyoDisableZoomInstalled;

    const customLocked =
      "width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no";

    meta.setAttribute("content", customLocked);
    new Function(buildDisableZoomScript())();
    expect(meta.getAttribute("content")).toBe(customLocked);
  });

  it("blocks gestures and multi-touch pinch moves while staying idempotent", () => {
    const script = buildDisableZoomScript();
    new Function(script)();
    new Function(script)();

    const gesture = new Event("gesturestart", {
      bubbles: true,
      cancelable: true,
    });

    const singleMove = createTouchEvent("touchmove", 1);
    const pinchStart = createTouchEvent("touchstart", 2);
    const pinchMove = createTouchEvent("touchmove", 2);

    document.body.dispatchEvent(gesture);
    document.body.dispatchEvent(singleMove);
    document.body.dispatchEvent(pinchStart);
    document.body.dispatchEvent(pinchMove);

    expect(gesture.defaultPrevented).toBe(true);
    expect(singleMove.defaultPrevented).toBe(false);
    expect(pinchStart.defaultPrevented).toBe(false);
    expect(pinchMove.defaultPrevented).toBe(true);
  });
});
