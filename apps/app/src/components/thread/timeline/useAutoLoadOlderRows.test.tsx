// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  BottomAnchorContext,
  BottomAnchoredScrollBody,
  type BottomAnchorContextValue,
} from "@/components/ui/bottom-anchored-scroll-body.js";
import type { LoadOlderTimelineRowsOptions } from "./useThreadTimelineController.js";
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

    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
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

    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });

    scroll.scrollTo(200);
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
    view.rerender({ isLoading: true });
    await act(async () => {});
    scroll.state.scrollHeight += 500;
    scroll.scrollTo(700);
    view.rerender({ isLoading: false });
    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);

    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });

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

    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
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

  it("defers older-row commits during touch flicks until scrollend without cascading extra loads", async () => {
    const resize = installControlledResizeObserver();
    const { render } = await import("@testing-library/react");
    const { useState } = await import("react");

    const rowHeights = new Map<string, number>();

    const initialIds = Array.from({ length: 20 }, (_, i) => `row-${i}`);

    for (const id of initialIds) rowHeights.set(id, 100);
    const olderIds = Array.from({ length: 6 }, (_, i) => `older-${i}`);

    for (const id of olderIds) rowHeights.set(id, 100);

    let commitTriggerCount = 0;
    let fetchCount = 0;
    let currentOrder = initialIds;

    function TestTimeline() {
      const [ids, setIds] = useState(initialIds);
      const [loading, setLoading] = useState(false);

      const handleLoadOlder = async (
        options?: LoadOlderTimelineRowsOptions,
      ) => {
        fetchCount += 1;
        setLoading(true);
        await options?.waitBeforeCommit?.(new AbortController().signal);
        commitTriggerCount += 1;
        const nextOrder = [...olderIds, ...ids];
        currentOrder = nextOrder;
        setIds(nextOrder);
        setLoading(false);
      };

      function AutoLoader() {
        useAutoLoadOlderRows({
          hasOlderTimelineRows: true,
          isLoadingOlderTimelineRows: loading,
          onLoadOlderRows: handleLoadOlder,
        });

        return null;
      }

      return (
        <BottomAnchoredScrollBody footer={null} maxWidthClassName="max-w-none">
          <AutoLoader />
          <div data-timeline-row-list="top-level">
            {ids.map((id) => (
              <div key={id} data-timeline-row-id={id}>
                {id}
              </div>
            ))}
          </div>
        </BottomAnchoredScrollBody>
      );
    }

    const view = render(<TestTimeline />);

    const viewport = view.container.querySelector<HTMLElement>(
      "[data-page-scroll-viewport]",
    )!;

    let scrollTop = 0;

    const totalHeight = () =>
      currentOrder.reduce((sum, id) => sum + (rowHeights.get(id) ?? 0), 0);

    const maxScroll = () => Math.max(0, totalHeight() - 500);
    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      get: () => 500,
    });
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => Math.max(500, totalHeight()),
    });
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(maxScroll(), Math.max(0, value));
      },
    });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 320, 500),
    );

    const placeRows = () => {
      for (const row of viewport.querySelectorAll<HTMLElement>(
        "[data-timeline-row-id]",
      )) {
        vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
          const id = row.dataset.timelineRowId ?? "";
          const index = currentOrder.indexOf(id);
          let top = 0;

          for (const prev of currentOrder.slice(0, index)) {
            top += rowHeights.get(prev) ?? 0;
          }

          return new DOMRect(0, top - scrollTop, 320, rowHeights.get(id) ?? 0);
        });
      }
    };

    placeRows();
    act(() => resize.trigger());
    act(() => {
      viewport.dispatchEvent(new Event("scroll"));
    });

    act(() => {
      viewport.dispatchEvent(new Event("touchstart"));
      viewport.dispatchEvent(new Event("touchmove"));
      viewport.scrollTop = 400;
      viewport.dispatchEvent(new Event("scroll"));
      viewport.dispatchEvent(new Event("touchend"));
    });

    await act(async () => {});
    expect(fetchCount).toBe(1);
    expect(commitTriggerCount).toBe(0);

    const row4 = viewport.querySelector<HTMLElement>(
      '[data-timeline-row-id="row-4"]',
    )!;

    const beforeRow4Top = row4.getBoundingClientRect().top;

    await act(async () => {
      viewport.dispatchEvent(new Event("scrollend"));
    });

    placeRows();
    act(() => resize.trigger());

    expect(commitTriggerCount).toBe(1);
    expect(fetchCount).toBe(1);
    expect(row4.getBoundingClientRect().top).toBe(beforeRow4Top);
  });
});
