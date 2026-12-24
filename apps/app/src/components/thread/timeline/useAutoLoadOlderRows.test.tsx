// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { BottomAnchorContext } from "@/components/ui/bottom-anchored-scroll-body.js";
import type { BottomAnchorContextValue } from "@/components/ui/bottom-anchored-scroll-body.js";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { useAutoLoadOlderRows } from "./useAutoLoadOlderRows.js";

interface ScrollGeometry {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
}

function createScrollElement(geometry: ScrollGeometry) {
  const element = document.createElement("div");
  const state = { ...geometry };
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: () => state.clientHeight,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => state.scrollHeight,
  });
  element.scrollTop = state.scrollTop;

  const scrollTo = (top: number) => {
    act(() => {
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
    });
  };

  return { element, state, scrollTo };
}

function createBottomAnchor(element: HTMLElement): BottomAnchorContextValue {
  return {
    getScrollElement: () => element,
    isAtBottom: false,
    scrollToBottom: vi.fn(),
    scrollElementIntoView: vi.fn(),
    scrollElementIntoViewClampedToMaxScroll: vi.fn(),
    holdContentPosition: vi.fn(),
  };
}

function renderAutoLoad(args: {
  anchor: BottomAnchorContextValue | null;
  onLoadOlderRows: () => Promise<void> | void;
}) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    args.anchor === null ? (
      <>{children}</>
    ) : (
      <BottomAnchorContext.Provider value={args.anchor}>
        {children}
      </BottomAnchorContext.Provider>
    );

  return renderHook(
    ({ isLoading }: { isLoading: boolean }) =>
      useAutoLoadOlderRows({
        hasOlderTimelineRows: true,
        isLoadingOlderTimelineRows: isLoading,
        onLoadOlderRows: args.onLoadOlderRows,
      }),
    { initialProps: { isLoading: false }, wrapper },
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useAutoLoadOlderRows", () => {
  it("checks pending history only for an eligible older-page request", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 5000,
      scrollTop: 3000,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });
    const query = vi.spyOn(scroll.element, "querySelector");

    act(() => {
      scroll.element.dispatchEvent(new WheelEvent("wheel", { deltaY: -1200 }));
    });
    scroll.scrollTo(1800);
    scroll.scrollTo(2000);
    expect(query).not.toHaveBeenCalledWith("[data-initial-history-pending]");
    scroll.scrollTo(500);
    expect(query).toHaveBeenCalledWith("[data-initial-history-pending]");
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("reveals local history before requesting an older server page", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 1200,
      scrollTop: 400,
    });

    const localHistory = document.createElement("div");
    localHistory.setAttribute("data-initial-history-pending", "");
    scroll.element.append(localHistory);
    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });
    scroll.scrollTo(0);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    localHistory.remove();
    act(() =>
      scroll.element.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 })),
    );
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("continues filling from the server once the local initial window is fully revealed", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 400,
      scrollTop: 0,
    });

    const localHistory = document.createElement("div");
    localHistory.setAttribute("data-initial-history-pending", "");
    scroll.element.append(localHistory);
    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    localHistory.remove();
    act(() =>
      scroll.element.dispatchEvent(
        new Event("omnyo:timeline-local-history-ready"),
      ),
    );
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("fills an unfilled viewport and stops once the content overflows", async () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 400,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn(async () => {
      scroll.state.scrollHeight += 600;
    });

    const view = renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
    await act(async () => {});
    view.rerender({ isLoading: true });
    view.rerender({ isLoading: false });
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
  });

  it("loads only when the reader scrolls upward near the top", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 20_000,
      scrollTop: 10_000,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    scroll.scrollTo(5_000);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    scroll.scrollTo(600);
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
  });

  it("never loads while scrolling down, even close to the top", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 20_000,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    scroll.scrollTo(300);
    scroll.scrollTo(700);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
  });

  it("does not chain another page after a load settles without new upward scrolling", async () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 20_000,
      scrollTop: 2_000,
    });

    const onLoadOlderRows = vi.fn(async () => {});

    const view = renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    scroll.scrollTo(200);
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
    view.rerender({ isLoading: true });
    await act(async () => {});
    scroll.state.scrollHeight += 500;
    scroll.scrollTo(700);
    view.rerender({ isLoading: false });
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);

    scroll.scrollTo(400);
    expect(onLoadOlderRows).toHaveBeenCalledTimes(2);
  });

  it("loads when the reader wheels up while already at the very top", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 20_000,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    act(() => {
      scroll.element.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
  });

  it("fills a previously hidden or enlarged viewport only when visible and underfilled", () => {
    const resize = installControlledResizeObserver();

    const scroll = createScrollElement({
      clientHeight: 0,
      scrollHeight: 0,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });
    act(resize.triggerObserved);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    scroll.state.clientHeight = 500;
    scroll.state.scrollHeight = 700;
    act(resize.triggerObserved);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    scroll.state.clientHeight = 800;
    act(resize.triggerObserved);
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("refills when a long reply collapses in a fixed viewport", () => {
    const resize = installControlledResizeObserver();

    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 1500,
      scrollTop: 0,
    });

    const content = document.createElement("div");
    scroll.element.append(content);
    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    scroll.state.scrollHeight = 800;
    expect(resize.observed.has(content)).toBe(true);
    act(resize.triggerObserved);
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("accepts PageUp from body focus and ignores other panels", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 2000,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    const pageUp = () =>
      new KeyboardEvent("keydown", { key: "PageUp", bubbles: true });

    const panel = document.createElement("div");
    document.body.append(panel);
    panel.dispatchEvent(pageUp());
    panel.remove();
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    act(() => {
      document.body.dispatchEvent(pageUp());
    });
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it.each(["touchend", "touchcancel", "touchmove"])(
    "discards the pull after a %s event without touch data",
    (type) => {
      const { element } = createScrollElement({
        clientHeight: 800,
        scrollHeight: 2000,
        scrollTop: 0,
      });

      const onLoadOlderRows = vi.fn();
      renderAutoLoad({ anchor: createBottomAnchor(element), onLoadOlderRows });
      const frame = document.createElement("iframe");
      element.append(frame);

      fireEvent.touchStart(element, { touches: [{ clientY: 120 }] });

      fireEvent(
        type === "touchmove" ? frame : element,
        new Event(type, { bubbles: true }),
      );
      fireEvent.touchMove(element, { touches: [{ clientY: 140 }] });
      expect(onLoadOlderRows).not.toHaveBeenCalled();
    },
  );

  it("accepts a pull at the top even if the browser cannot scroll any farther", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 2000,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    const touch = (type: string, y: number) =>
      act(() => {
        scroll.element.dispatchEvent(
          Object.assign(new Event(type), { touches: [{ clientY: y }] }),
        );
      });

    touch("touchstart", 120);
    touch("touchmove", 118);
    touch("touchmove", 122);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
    touch("touchmove", 140);
    touch("touchmove", 180);
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("leaves nested output and footer gestures alone and respects PageUp at the top", () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 2000,
      scrollTop: 0,
    });

    const onLoadOlderRows = vi.fn();
    renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    for (const attr of ["data-detail-scroll-area", "data-scroll-footer"]) {
      const child = document.createElement("div");
      child.setAttribute(attr, "");
      scroll.element.append(child);
      child.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: -10 }),
      );
      child.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "PageUp" }),
      );
    }

    expect(onLoadOlderRows).not.toHaveBeenCalled();
    act(() => {
      scroll.element.dispatchEvent(
        new KeyboardEvent("keydown", { key: "PageUp" }),
      );
    });
    expect(onLoadOlderRows).toHaveBeenCalledOnce();
  });

  it("stays manual with no bottom anchor to keep the reading position", () => {
    const onLoadOlderRows = vi.fn();
    const view = renderAutoLoad({ anchor: null, onLoadOlderRows });

    expect(view.result.current.isAutoLoadEnabled).toBe(false);
    expect(onLoadOlderRows).not.toHaveBeenCalled();
  });

  it("stops auto-loading after a failure until the reader retries", async () => {
    const scroll = createScrollElement({
      clientHeight: 800,
      scrollHeight: 20_000,
      scrollTop: 2_000,
    });

    const onLoadOlderRows = vi.fn(async () => {
      throw new Error("offline");
    });

    const view = renderAutoLoad({
      anchor: createBottomAnchor(scroll.element),
      onLoadOlderRows,
    });

    scroll.scrollTo(200);
    await act(async () => {});
    expect(view.result.current.isAutoLoadEnabled).toBe(false);
    scroll.scrollTo(2_000);
    scroll.scrollTo(100);
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);

    act(() => view.result.current.loadOlderRows());
    expect(onLoadOlderRows).toHaveBeenCalledTimes(2);
  });
});
