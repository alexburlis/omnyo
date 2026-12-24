// @vitest-environment jsdom
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isUserActive, USER_ACTIVITY_WINDOW_MS } from "./user-activity";

const callbacks = new Map<number, FrameRequestCallback>();

const slow = () => document.documentElement.hasAttribute("data-slow-frames");

function frame(time: number) {
  const next = [...callbacks.values()];
  callbacks.clear();

  for (const callback of next) callback(time);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++id, callback);

    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) =>
    callbacks.delete(handle),
  );
});

afterEach(() => {
  vi.advanceTimersByTime(USER_ACTIVITY_WINDOW_MS);
  callbacks.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("samples one frame interval per interaction burst and recovers on fast frames", () => {
  window.dispatchEvent(new Event("pointerdown"));
  window.dispatchEvent(new Event("keydown"));
  expect(isUserActive()).toBe(true);
  expect(callbacks.size).toBe(1);
  frame(10);
  frame(110);
  expect(callbacks.size).toBe(0);
  expect(slow()).toBe(true);
  const closingMenu = document.createElement("div");
  closingMenu.setAttribute("role", "menu");
  closingMenu.dataset.state = "closed";
  document.body.append(closingMenu);
  window.dispatchEvent(new Event("keydown"));
  frame(110);
  frame(127);
  expect(slow()).toBe(true);
  closingMenu.remove();
  window.dispatchEvent(new Event("keydown"));
  frame(130);
  frame(147);
  expect(slow()).toBe(false);
  expect(callbacks.size).toBe(0);
});

it("skips exits when fewer than two frames fit the dismissal duration", () => {
  const threshold = MOTION_DURATION_MS.dismiss / 2;
  window.dispatchEvent(new Event("pointerdown"));
  frame(0);
  frame(threshold - 1);
  expect(slow()).toBe(false);

  window.dispatchEvent(new Event("pointerdown"));
  frame(threshold);
  frame(threshold * 2);
  expect(slow()).toBe(true);
});

it("detects a late first frame before the next key and recovers after a fast sample", () => {
  window.dispatchEvent(new Event("beforeinput"));
  vi.advanceTimersByTime(80);
  frame(80);
  expect(slow()).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  frame(96);
  expect(slow()).toBe(true);
  window.dispatchEvent(new Event("pointerdown"));
  frame(110);
  frame(126);
  expect(slow()).toBe(false);
});

it("clears the motion hint and cancels any in-flight sample while hidden or idle", () => {
  window.dispatchEvent(new Event("keydown"));
  frame(20);
  frame(100);
  expect(slow()).toBe(true);
  window.dispatchEvent(new Event("pointerdown"));
  frame(110);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(isUserActive()).toBe(false);
  expect(callbacks.size).toBe(0);
  expect(slow()).toBe(false);

  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  window.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(USER_ACTIVITY_WINDOW_MS);
  expect(isUserActive()).toBe(false);
  expect(callbacks.size).toBe(0);
});

it.each(["first", "second"])(
  "detects an overdue %s frame before Escape starts an overlay exit",
  (pending) => {
    window.dispatchEvent(new Event("beforeinput"));

    if (pending === "second") frame(0);

    vi.advanceTimersByTime(60);
    expect(slow()).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(slow()).toBe(true);
    expect(callbacks.size).toBe(1);
  },
);

it("keeps the slow hint if a timely frame timestamp reaches the second callback late", () => {
  window.dispatchEvent(new Event("pointerdown"));
  frame(0);
  vi.advanceTimersByTime(65);
  frame(16);
  expect(slow()).toBe(true);
  window.dispatchEvent(new Event("keydown"));
  frame(70);
  vi.advanceTimersByTime(16);
  frame(86);
  expect(slow()).toBe(false);
});
