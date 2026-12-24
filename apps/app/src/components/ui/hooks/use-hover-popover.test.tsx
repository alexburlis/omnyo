// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useHoverPopover } from "./use-hover-popover";

vi.mock("@omnyo/shared-ui/responsive-overlay", () => ({
  useResponsiveOverlayBehavior: () => ({ supportsHover: true }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useHoverPopover", () => {
  it.each(["focus", "click"])(
    "opens on %s without waiting for a pending hover",
    (input) => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useHoverPopover());
      act(() => result.current.triggerHoverProps.onPointerEnter());
      expect(result.current.open).toBe(false);

      act(() => {
        if (input === "focus") result.current.triggerHoverProps.onFocus();
        else result.current.handleOpenChange(true);
      });
      expect(result.current.open).toBe(true);

      act(() => result.current.handleOpenChange(false));
      act(() => vi.advanceTimersByTime(HOVER_DELAY_MS.preview));
      expect(result.current.open).toBe(false);
    },
  );

  it("opens after openDelayMs, closes after closeDelayMs, and cancels close on re-enter", () => {
    vi.useFakeTimers();
    let renderCount = 0;

    const { result, unmount } = renderHook(() => {
      renderCount += 1;

      return useHoverPopover({ openDelayMs: 50, closeDelayMs: 120 });
    });

    expect(result.current.open).toBe(false);
    expect(renderCount).toBe(1);

    act(() => {
      result.current.triggerHoverProps.onPointerEnter();
    });
    expect(result.current.open).toBe(false);
    const countAfterFirstEnter = renderCount;

    act(() => {
      result.current.triggerHoverProps.onPointerEnter();
      result.current.triggerHoverProps.onPointerEnter();
      result.current.triggerHoverProps.onPointerEnter();
    });
    expect(renderCount - countAfterFirstEnter).toBeLessThanOrEqual(1);

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.open).toBe(true);

    act(() => {
      result.current.triggerHoverProps.onPointerLeave();
    });
    expect(result.current.open).toBe(true);

    act(() => {
      vi.advanceTimersByTime(80);
      result.current.contentHoverProps.onPointerEnter();
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.open).toBe(true);

    act(() => {
      result.current.contentHoverProps.onPointerLeave();
    });
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(result.current.open).toBe(false);
    unmount();
  });

  it("opens in a single transition when openDelayMs is 0 and cleans up timers on unmount", () => {
    vi.useFakeTimers();
    let renderCount = 0;

    const { result, unmount } = renderHook(() => {
      renderCount += 1;

      return useHoverPopover({ openDelayMs: 0, closeDelayMs: 160 });
    });

    act(() => {
      result.current.triggerHoverProps.onPointerEnter();
    });
    expect(result.current.open).toBe(true);
    expect(renderCount).toBe(2);

    act(() => {
      result.current.triggerHoverProps.onPointerLeave();
    });
    unmount();

    expect(() => vi.advanceTimersByTime(500)).not.toThrow();
  });
});
