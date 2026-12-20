// @vitest-environment jsdom

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { useStickyBottomScroll } from "./useStickyBottomScroll";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function StickyScrollProbe({ contentKey }: { contentKey: string }) {
  const sticky = useStickyBottomScroll<HTMLDivElement>({
    contentKey,
    streaming: true,
  });

  return (
    <div
      ref={sticky.ref}
      data-testid="scroll"
      onScroll={sticky.onScroll}
      onWheel={sticky.onWheel}
    >
      <div ref={sticky.contentRef} data-testid="content" />
    </div>
  );
}

describe("useStickyBottomScroll", () => {
  it("uses a cached maximum offset in the scroll handler", () => {
    vi.stubGlobal("ResizeObserver", undefined);

    const { getByTestId, rerender } = render(
      <StickyScrollProbe contentKey="first" />,
    );

    const scroll = getByTestId("scroll");
    let layoutReads = 0;
    let scrollTop = 0;
    Object.defineProperties(scroll, {
      scrollHeight: {
        configurable: true,
        get: () => {
          layoutReads += 1;

          return 120;
        },
      },
      clientHeight: {
        configurable: true,
        get: () => {
          layoutReads += 1;

          return 20;
        },
      },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
    });

    rerender(<StickyScrollProbe contentKey="second" />);
    expect(scrollTop).toBe(100);
    layoutReads = 0;

    scrollTop = 20;
    fireEvent.wheel(scroll);
    fireEvent.scroll(scroll);

    expect(layoutReads).toBe(0);
    rerender(<StickyScrollProbe contentKey="third" />);
    expect(scrollTop).toBe(20);
  });

  it("eases growing output, follows the latest target, and releases it on scroll", () => {
    vi.useFakeTimers();

    const { getByTestId, rerender } = render(
      <StickyScrollProbe contentKey="first" />,
    );

    const scroll = getByTestId("scroll");
    let height = 120;
    Object.defineProperties(scroll, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => 20 },
    });

    const grow = (value: number) => {
      height = value;
      rerender(<StickyScrollProbe contentKey={String(value)} />);
    };

    grow(120);
    expect(scroll.scrollTop).toBe(100);
    grow(144);
    grow(168);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersToNextFrame();
    expect(scroll.scrollTop).toBeGreaterThan(100);
    expect(scroll.scrollTop).toBeLessThan(148);
    vi.advanceTimersByTime(800);
    expect(scroll.scrollTop).toBe(148);
    grow(190);
    fireEvent.wheel(scroll, { deltaY: -10 });
    scroll.scrollTop = 130;
    fireEvent.scroll(scroll);
    expect(vi.getTimerCount()).toBe(0);
    grow(215);
    expect(scroll.scrollTop).toBe(130);
  });

  it("refreshes the cached maximum when only the content grows", () => {
    vi.useFakeTimers();
    const resizeObserver = installControlledResizeObserver();

    const { getByTestId, rerender } = render(
      <StickyScrollProbe contentKey="first" />,
    );

    const scroll = getByTestId("scroll");
    expect(resizeObserver.observed).toContain(scroll);
    expect(resizeObserver.observed).toContain(getByTestId("content"));

    let scrollHeight = 120;
    let scrollTop = 0;
    Object.defineProperties(scroll, {
      scrollHeight: {
        configurable: true,
        get: () => scrollHeight,
      },
      clientHeight: {
        configurable: true,
        get: () => 20,
      },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value;
        },
      },
      scrollTo: {
        configurable: true,
        value: (options: ScrollToOptions) => {
          scrollTop = options.top ?? 0;
        },
      },
    });

    rerender(<StickyScrollProbe contentKey="second" />);
    expect(scrollTop).toBe(100);

    scrollTop = 40;
    fireEvent.wheel(scroll);
    fireEvent.scroll(scroll);

    scrollHeight = 220;
    resizeObserver.trigger();
    scrollTop = 100;
    fireEvent.wheel(scroll);
    fireEvent.scroll(scroll);
    rerender(<StickyScrollProbe contentKey="third" />);
    expect(scrollTop).toBe(100);

    scrollTop = 200;
    fireEvent.scroll(scroll);
    scrollHeight = 260;
    rerender(<StickyScrollProbe contentKey="fourth" />);
    vi.advanceTimersByTime(800);
    expect(scrollTop).toBe(240);
  });
});
