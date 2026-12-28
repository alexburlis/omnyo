// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isUserActive, USER_ACTIVITY_WINDOW_MS } from "./user-activity";

let rafCalls = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  rafCalls = 0;
  vi.stubGlobal("requestAnimationFrame", () => {
    rafCalls += 1;

    return rafCalls;
  });
});

afterEach(() => {
  vi.advanceTimersByTime(USER_ACTIVITY_WINDOW_MS);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("tracks active input bursts without toggling data-slow-frames or scheduling rAF", () => {
  window.dispatchEvent(new Event("pointerdown"));
  window.dispatchEvent(new Event("keydown"));
  window.dispatchEvent(new Event("beforeinput"));
  expect(isUserActive()).toBe(true);
  expect(rafCalls).toBe(0);
  expect(document.documentElement.hasAttribute("data-slow-frames")).toBe(false);

  vi.advanceTimersByTime(USER_ACTIVITY_WINDOW_MS - 1);
  expect(isUserActive()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(isUserActive()).toBe(false);
});

it("returns to idle when the document becomes hidden or unfocused", () => {
  window.dispatchEvent(new Event("keydown"));
  expect(isUserActive()).toBe(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(isUserActive()).toBe(false);
  expect(document.documentElement.hasAttribute("data-slow-frames")).toBe(false);

  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  window.dispatchEvent(new Event("pointerdown"));
  expect(isUserActive()).toBe(true);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(0);
  expect(isUserActive()).toBe(false);
});
