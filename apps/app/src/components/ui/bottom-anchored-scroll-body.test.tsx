// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BottomAnchoredScrollBody,
  readIsTouchScrollInFlight,
  syncBottomAnchoredLayout,
  useBottomAnchoredScroll,
  useBottomAnchoredScrollActions,
  waitForTimelineScrollIdle,
  type BottomAnchorContextValue,
} from "@/components/ui/bottom-anchored-scroll-body";
import type {
  TimelineScrollSnapshot,
  TimelineScrollViewState,
} from "@/components/ui/bottom-anchored-scroll-snapshot";
import { PAGE_SCROLL_TO_TOP_EVENT } from "@/lib/page-scroll-to-top";
import {
  installControlledResizeObserver,
  stubMatchMedia,
} from "@/test/mocks/browser-apis";

const VIEWPORT_HEIGHT = 500;

let resizeObserver: ReturnType<typeof installControlledResizeObserver>;

function relayout() {
  act(() => resizeObserver.trigger());
}

interface Layout {
  heights: Map<string, number>;
  order: string[];
  footerHeight: number;
}

function installLayout(viewport: HTMLElement, layout: Layout) {
  let scrollTop = 0;

  const totalHeight = () =>
    layout.order.reduce((sum, id) => sum + (layout.heights.get(id) ?? 0), 0) +
    layout.footerHeight;

  const maxScroll = () => Math.max(0, totalHeight() - VIEWPORT_HEIGHT);

  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    get: () => VIEWPORT_HEIGHT,
  });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    get: () => Math.max(VIEWPORT_HEIGHT, totalHeight()),
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.min(maxScroll(), Math.max(0, value));
    },
  });
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, VIEWPORT_HEIGHT),
  );
  const footer = viewport.querySelector("[data-scroll-footer]");

  if (footer) {
    Object.defineProperty(footer, "offsetHeight", {
      configurable: true,
      get: () => layout.footerHeight,
    });
  }

  const placeRows = () => {
    for (const row of viewport.querySelectorAll<HTMLElement>(
      "[data-timeline-row-id]",
    )) {
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
        const id = row.dataset.timelineRowId ?? "";
        const index = layout.order.indexOf(id);
        let top = 0;

        for (const previous of layout.order.slice(0, index)) {
          top += layout.heights.get(previous) ?? 0;
        }

        return new DOMRect(
          0,
          top - scrollTop,
          100,
          layout.heights.get(id) ?? 0,
        );
      });
    }
  };

  return {
    maxScroll,
    placeRows,
    userScrollTo(top: number) {
      act(() => {
        viewport.dispatchEvent(
          new WheelEvent("wheel", { deltaY: top - viewport.scrollTop }),
        );
        viewport.scrollTop = top;
        viewport.dispatchEvent(new Event("scroll"));
      });
    },
    clampToContent() {
      scrollTop = Math.min(maxScroll(), Math.max(0, scrollTop));
    },
    deliverScrollEvent() {
      act(() => {
        viewport.dispatchEvent(new Event("scroll"));
      });
    },
    rowTop(id: string) {
      const row = viewport.querySelector<HTMLElement>(
        `[data-timeline-row-id="${id}"]`,
      );

      if (!row) throw new Error(`Missing row ${id}`);

      return row.getBoundingClientRect().top;
    },
  };
}

function rowIds(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

let anchorApi: BottomAnchorContextValue | null = null;

let actionsApi: ReturnType<typeof useBottomAnchoredScrollActions> = null;

function Probe() {
  anchorApi = useBottomAnchoredScroll();
  actionsApi = useBottomAnchoredScrollActions();

  return null;
}

function renderTimeline({
  ids,
  heights,
  animateFollowLatest = false,
  footer = null,
  footerHeight = 0,
  viewState = null,
}: {
  ids: string[];
  heights: Map<string, number>;
  animateFollowLatest?: boolean;
  footer?: ReactNode;
  footerHeight?: number;
  viewState?: TimelineScrollViewState | null;
}) {
  const layout: Layout = { heights, order: ids, footerHeight };

  const tree = (order: string[]) => (
    <BottomAnchoredScrollBody
      footer={footer}
      maxWidthClassName="max-w-none"
      animateFollowLatest={animateFollowLatest}
      viewState={viewState}
    >
      <Probe />
      <div data-timeline-row-list="top-level">
        {order.map((id) => (
          <div key={id} data-timeline-row-id={id}>
            {id}
          </div>
        ))}
      </div>
    </BottomAnchoredScrollBody>
  );

  const view = render(tree(ids));

  const viewport = view.container.querySelector<HTMLElement>(
    "[data-page-scroll-viewport]",
  );

  if (!viewport) throw new Error("Missing viewport");
  const geometry = installLayout(viewport, layout);
  geometry.placeRows();
  relayout();

  return {
    ...geometry,
    layout,
    viewport,
    unmount: view.unmount,
    commitRows(order: string[]) {
      layout.order = order;
      view.rerender(tree(order));
      geometry.placeRows();
    },
    setRows(order: string[]) {
      this.commitRows(order);
      relayout();
    },
    resizeRow(id: string, height: number) {
      heights.set(id, height);
      relayout();
    },
  };
}

function resizeViewport(viewport: HTMLElement, width: number) {
  act(() =>
    resizeObserver.trigger([
      {
        target: viewport,
        contentRect: new DOMRect(0, 0, width, VIEWPORT_HEIGHT),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      },
    ]),
  );
}

function uniformHeights(ids: string[], height = 100) {
  return new Map(ids.map((id) => [id, height]));
}

beforeEach(() => {
  resizeObserver = installControlledResizeObserver();
  stubMatchMedia(() => false);
});

afterEach(() => {
  cleanup();
  anchorApi = null;
  actionsApi = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BottomAnchoredScrollBody", () => {
  it.each([60, 120])("follows without a final jump at %i Hz", (hz) => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++id, callback);

      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
    const ids = rowIds("row", 10);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      animateFollowLatest: true,
    });

    const start = timeline.viewport.scrollTop;
    timeline.resizeRow("row-9", 125);

    const tick = (time: number) => {
      const callbacks = Array.from(frames.values());
      frames.clear();
      act(() => callbacks.forEach((callback) => callback(time)));
    };

    tick(0);
    expect(timeline.viewport.scrollTop).toBeGreaterThan(start);
    expect(timeline.viewport.scrollTop).toBeLessThan(timeline.maxScroll());

    for (let frame = 1; frame < hz && frames.size; frame++) {
      const previous = timeline.viewport.scrollTop;
      tick((frame * 1000) / hz);
      expect(timeline.viewport.scrollTop).toBeGreaterThanOrEqual(previous);

      if (timeline.maxScroll() - previous <= 6) {
        expect(timeline.viewport.scrollTop - previous).toBeLessThanOrEqual(1.1);
      }
    }

    expect(frames.size).toBe(0);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("stops a moving follow immediately when the reader scrolls up", () => {
    const ids = rowIds("row", 10);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      animateFollowLatest: true,
    });

    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    timeline.resizeRow("row-9", 160);
    timeline.userScrollTo(300);
    expect(cancel).toHaveBeenCalled();
    timeline.resizeRow("row-9", 200);
    expect(timeline.viewport.scrollTop).toBe(300);
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it("follows without easing when motion is reduced", () => {
    stubMatchMedia((query) => query.includes("prefers-reduced-motion"));
    const ids = rowIds("row", 10);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      animateFollowLatest: true,
    });

    timeline.resizeRow("row-9", 104);
    timeline.resizeRow("row-9", 160);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("tracks reflow without animating behind a drag or pulling a reader to the bottom", () => {
    const ids = rowIds("row", 20);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      animateFollowLatest: true,
    });

    const { viewport, layout } = timeline;
    resizeViewport(viewport, 800);
    layout.heights.set("row-19", 250);
    resizeViewport(viewport, 740);
    expect(viewport.scrollTop).toBe(timeline.maxScroll());
    layout.heights.set("row-19", 395);
    timeline.deliverScrollEvent();
    resizeViewport(viewport, 720);
    expect(viewport.scrollTop).toBe(timeline.maxScroll());
    timeline.userScrollTo(620);
    const anchor = timeline.rowTop("row-6");
    layout.heights.set("row-0", 300);
    resizeViewport(viewport, 700);
    expect(timeline.rowTop("row-6")).toBe(anchor);
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it("finds a message after a visible divider without enumerating the timeline on each scroll", () => {
    const ids = rowIds("row", 128);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids, 100) });

    const row = timeline.viewport.querySelector(
      '[data-timeline-row-id="row-61"]',
    )!;

    const divider = document.createElement("div");
    divider.getBoundingClientRect = () =>
      new DOMRect(0, 6100 - timeline.viewport.scrollTop, 100, 100);
    row.replaceWith(divider);
    const scan = vi.spyOn(timeline.viewport, "querySelectorAll");
    timeline.userScrollTo(6200);
    timeline.userScrollTo(6190);
    expect(
      scan.mock.calls.filter(([selector]) =>
        selector.includes("data-timeline-row-id"),
      ),
    ).toHaveLength(0);
    const top = timeline.rowTop("row-62");
    timeline.resizeRow("row-12", 200);
    expect(timeline.rowTop("row-62")).toBe(top);
  });

  it("measures distant rows once per width change burst and restores on interaction, idle or unmount", () => {
    const ids = rowIds("row", 24);

    const { viewport, unmount } = renderTimeline({
      ids,
      heights: uniformHeights(ids),
    });

    const resize = (width: number) => resizeViewport(viewport, width);

    const rows = viewport.querySelectorAll<HTMLElement>(
      "[data-timeline-row-id]",
    );

    const offscreen = rows[0]!;
    const approaching = rows[1]!;
    const selected = rows[2]!;
    const expanded = rows[3]!;
    const focused = rows[4]!;
    const visible = rows[23]!;
    const near = rows[15]!;
    const measure = vi.mocked(offscreen.getBoundingClientRect);
    offscreen.style.containIntrinsicBlockSize = "125px";
    const button = document.createElement("button");
    focused.append(button);
    button.focus({ preventScroll: true });
    const details = document.createElement("details");
    details.open = true;
    expanded.append(details);
    const selection = document.getSelection();
    selection?.selectAllChildren(selected);

    const revealByViewport = new Map<
      Element | Document,
      (row: HTMLElement) => void
    >();

    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          callback: IntersectionObserverCallback,
          options: IntersectionObserverInit,
        ) {
          if (options.root) {
            revealByViewport.set(options.root, (target) => {
              callback(
                [
                  {
                    target,
                    isIntersecting: true,
                    intersectionRatio: 1,
                    boundingClientRect: target.getBoundingClientRect(),
                    intersectionRect: target.getBoundingClientRect(),
                    rootBounds: null,
                    time: performance.now(),
                  },
                ],
                this as unknown as IntersectionObserver,
              );
            });
          }
        }

        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.useFakeTimers();

    try {
      resize(800);
      resize(800);
      expect(offscreen.style.contentVisibility).toBe("");
      measure.mockClear();
      resize(790);
      expect(offscreen.style.contentVisibility).toBe("hidden");
      expect(offscreen.style.containIntrinsicBlockSize).toBe("100px");

      for (const activeRow of [near, visible, focused, expanded, selected]) {
        expect(activeRow.style.contentVisibility).toBe("");
      }

      vi.advanceTimersByTime(40);
      resize(780);
      expect(measure).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(120);
      expect(offscreen.style.contentVisibility).toBe("hidden");
      vi.advanceTimersByTime(40);
      expect(offscreen.style.contentVisibility).toBe("");
      expect(offscreen.style.containIntrinsicBlockSize).toBe("125px");
      expect(viewport.scrollTop).toBe(1900);
      expect(document.activeElement).toBe(button);
      expect(selection?.toString()).toBe("row-2");
      resize(770);
      expect(approaching.style.contentVisibility).toBe("hidden");
      revealByViewport.get(viewport)?.(approaching);
      expect(approaching.style.contentVisibility).toBe("");
      expect(offscreen.style.contentVisibility).toBe("hidden");
      fireEvent.wheel(viewport);
      resize(760);
      expect(offscreen.style.contentVisibility).toBe("");
      vi.advanceTimersByTime(160);
      resize(750);
      expect(offscreen.style.contentVisibility).toBe("hidden");
      unmount();
      expect(offscreen.style.contentVisibility).toBe("");
    } finally {
      selection?.removeAllRanges();
      vi.useRealTimers();
    }
  });

  it("opens at the latest message and follows new content", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
    timeline.setRows([...ids, "row-new"]);
    timeline.resizeRow("row-new", 300);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
    expect(anchorApi?.isAtBottom).toBe(true);
  });

  it("anchors immediately without rescanning a stationary timeline after scrolling", () => {
    vi.useFakeTimers();

    try {
      const ids = rowIds("row", 20);
      const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

      const anchor = timeline.viewport.querySelector(
        '[data-timeline-row-id="row-12"]',
      )!;

      const measure = vi.mocked(anchor.getBoundingClientRect).mockClear();
      const scans = vi.spyOn(timeline.viewport, "querySelectorAll");

      timeline.userScrollTo(1_230);
      expect(anchorApi?.isAtBottom).toBe(false);
      expect(measure).toHaveBeenCalledOnce();
      expect(scans).not.toHaveBeenCalled();
      measure.mockClear();
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(scans).not.toHaveBeenCalled();
      expect(measure).not.toHaveBeenCalled();
      timeline.resizeRow("row-0", 180);
      expect(timeline.rowTop("row-12")).toBe(-30);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the visible message still while older history is prepended", () => {
    const ids = rowIds("row", 20);
    const heights = uniformHeights(ids);
    const timeline = renderTimeline({ ids, heights });

    timeline.userScrollTo(1_230);
    expect(anchorApi?.isAtBottom).toBe(false);
    const before = timeline.rowTop("row-12");

    const older = rowIds("older", 10);

    for (const id of older) heights.set(id, 37 + older.indexOf(id) * 11);
    timeline.setRows([...older, ...ids]);

    expect(timeline.rowTop("row-12")).toBe(before);
  });

  it("pins a late history page immediately after returning to a streaming tail", () => {
    const ids = rowIds("row", 20);
    const older = rowIds("older", 30);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights([...older, ...ids]),
      animateFollowLatest: true,
    });

    timeline.userScrollTo(100);
    timeline.userScrollTo(timeline.maxScroll());
    const before = timeline.rowTop("row-19");
    timeline.setRows([...older, ...ids]);
    expect(timeline.rowTop("row-19")).toBe(before);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
    expect(anchorApi?.isAtBottom).toBe(true);
  });

  it.each(["scroll", "resize"])(
    "keeps the first upward gesture when a history page and reply land together (%s first)",
    (first) => {
      const ids = rowIds("row", 20);
      const older = rowIds("older", 10);
      const heights = uniformHeights([...older, ...ids]);

      const timeline = renderTimeline({
        ids,
        heights,
        animateFollowLatest: true,
      });

      const { viewport } = timeline;
      const before = timeline.rowTop("row-15");

      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      viewport.scrollTop -= 80;
      heights.set("row-19", 350);
      timeline.commitRows([...older, ...ids]);

      if (first === "scroll") timeline.deliverScrollEvent();
      relayout();
      expect(timeline.rowTop("row-15")).toBe(before + 80);
      timeline.deliverScrollEvent();
      expect(timeline.rowTop("row-15")).toBe(before + 80);
      expect(anchorApi?.isAtBottom).toBe(false);
    },
  );

  it("keeps the visible message still when the reader scrolls before a prepend is observed", () => {
    const ids = rowIds("row", 20);
    const heights = uniformHeights(ids);
    const timeline = renderTimeline({ ids, heights });

    timeline.userScrollTo(1_230);
    const before = timeline.rowTop("row-12");

    const older = rowIds("older", 10);

    for (const id of older) heights.set(id, 37 + older.indexOf(id) * 11);
    timeline.commitRows([...older, ...ids]);
    timeline.userScrollTo(1_190);
    relayout();

    expect(timeline.rowTop("row-12")).toBe(before + 40);
  });

  it("keeps the visible message still when content above it changes size", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.userScrollTo(1_000);
    const before = timeline.rowTop("row-10");
    timeline.resizeRow("row-3", 420);
    expect(timeline.rowTop("row-10")).toBe(before);
    timeline.resizeRow("row-5", 20);
    expect(timeline.rowTop("row-10")).toBe(before);
  });

  it("publishes the first move away from the bottom before the scroll frame paints", () => {
    const ids = rowIds("row", 20);

    const { viewport, maxScroll } = renderTimeline({
      ids,
      heights: uniformHeights(ids),
    });

    act(() => {
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      expect(anchorApi?.isAtBottom).toBe(true);
      viewport.scrollTop = maxScroll() - 120;
      viewport.dispatchEvent(new Event("scroll"));
      expect(anchorApi?.isAtBottom).toBe(false);
    });
  });

  it("does not move a detached reader when new content arrives below", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.userScrollTo(800);
    timeline.setRows([...ids, "row-new"]);
    timeline.resizeRow("row-new", 600);
    expect(timeline.viewport.scrollTop).toBe(800);
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it("resumes following once the reader scrolls back to the bottom", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.userScrollTo(800);
    timeline.userScrollTo(timeline.maxScroll());
    expect(anchorApi?.isAtBottom).toBe(true);
    timeline.setRows([...ids, "row-new"]);
    timeline.resizeRow("row-new", 250);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("stays attached when shrinking content clamps the bottom position", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.layout.heights.set("row-19", 10);
    timeline.userScrollTo(timeline.viewport.scrollTop);
    relayout();
    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it.each(["scroll", "resize"])(
    "preserves the reading gap when shrinking earlier rows clamps the viewport (%s first)",
    (first) => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      heights.set("row-0", 300);
      const timeline = renderTimeline({ ids, heights });
      timeline.userScrollTo(timeline.maxScroll() - 50);
      const before = timeline.rowTop("row-15");

      heights.set("row-0", 100);
      timeline.clampToContent();

      if (first === "scroll") timeline.deliverScrollEvent();
      relayout();
      timeline.deliverScrollEvent();

      expect(timeline.rowTop("row-15")).toBe(before);
      expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll() - 50);
      expect(anchorApi?.isAtBottom).toBe(false);
      timeline.resizeRow("row-19", 350);
      expect(timeline.rowTop("row-15")).toBe(before);
    },
  );

  it("keeps following when the footer shrinks and regrows before the browser reports the clamp", () => {
    const ids = rowIds("row", 20);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      footer: <div>Question form</div>,
      footerHeight: 300,
    });

    timeline.layout.footerHeight = 100;
    timeline.clampToContent();
    timeline.layout.footerHeight = 200;
    timeline.deliverScrollEvent();
    relayout();
    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("keeps following when an answer returns the footer to its original height", () => {
    const ids = rowIds("row", 20);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      footer: <div>Question form</div>,
      footerHeight: 300,
    });

    timeline.layout.footerHeight = 100;
    timeline.clampToContent();
    act(() => anchorApi?.scrollToBottom());
    timeline.layout.footerHeight = 300;
    timeline.deliverScrollEvent();
    relayout();
    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("ignores presses and keys on footer controls when the browser clamps", () => {
    const ids = rowIds("row", 20);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      footer: <button type="button">Submit answer</button>,
      footerHeight: 300,
    });

    const button = timeline.viewport.querySelector("button");

    if (!button) throw new Error("Missing footer button");
    act(() => {
      button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true }),
      );
    });
    timeline.layout.footerHeight = 100;
    timeline.clampToContent();
    timeline.layout.footerHeight = 200;
    timeline.deliverScrollEvent();
    relayout();
    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("lets the reader leave with the wheel while the footer resizes", () => {
    const ids = rowIds("row", 20);

    const timeline = renderTimeline({
      ids,
      heights: uniformHeights(ids),
      footer: <div>Composer</div>,
      footerHeight: 100,
    });

    act(() => {
      timeline.viewport.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -100, bubbles: true }),
      );
    });
    timeline.layout.footerHeight = 160;
    timeline.userScrollTo(1_200);
    relayout();
    expect(anchorApi?.isAtBottom).toBe(false);
    expect(timeline.viewport.scrollTop).toBe(1_200);
  });

  it("keeps the latest image in view when a native scroll arrives after layout was measured", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
    const previousBottom = timeline.viewport.scrollTop;

    timeline.resizeRow("row-19", 300);
    timeline.viewport.scrollTop = previousBottom;
    timeline.deliverScrollEvent();

    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it("honors a native upward scroll after the bottom write has settled", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
    timeline.deliverScrollEvent();

    timeline.viewport.scrollTop -= 250;
    timeline.deliverScrollEvent();

    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it.each(["resize", "animation"])(
    "honors upward movement before its scroll event during %s",
    (source) => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
        frames.push(callback),
      );
      const ids = rowIds("row", 20);

      const timeline = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        animateFollowLatest: source === "animation",
      });

      if (source === "animation") timeline.resizeRow("row-19", 350);
      const { viewport } = timeline;
      const target = viewport.scrollTop - 80;
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      viewport.scrollTop = target;

      if (source === "animation") {
        expect(frames).toHaveLength(1);
        act(() => frames.shift()?.(16));
      } else {
        timeline.resizeRow("row-19", 350);
      }

      timeline.deliverScrollEvent();
      expect(viewport.scrollTop).toBe(target);
      expect(anchorApi?.isAtBottom).toBe(false);
      act(() => anchorApi?.scrollToBottom());
      expect(viewport.scrollTop).toBe(timeline.maxScroll());
    },
  );

  it("keeps following after a layout scroll without reader input", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.layout.heights.set("row-19", 300);
    timeline.viewport.scrollTop = 1_200;
    timeline.deliverScrollEvent();
    relayout();
    expect(anchorApi?.isAtBottom).toBe(true);
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
  });

  it.each(["wheel", "keyboard"])(
    "does not treat nested output %s input as reading the chat history",
    (input) => {
      const ids = rowIds("row", 20);
      const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
      const output = document.createElement("div");
      output.setAttribute("data-detail-scroll-area", "base");
      timeline.viewport
        .querySelector('[data-timeline-row-id="row-19"]')
        ?.append(output);
      act(() =>
        output.dispatchEvent(
          input === "wheel"
            ? new WheelEvent("wheel", { deltaY: -100, bubbles: true })
            : new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }),
        ),
      );

      timeline.layout.heights.set("row-19", 300);
      timeline.viewport.scrollTop = 1_200;
      timeline.deliverScrollEvent();
      relayout();

      expect(anchorApi?.isAtBottom).toBe(true);
      expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
    },
  );

  it("takes one geometry snapshot and one descendant list per reading anchor", () => {
    const timeline = renderTimeline({
      ids: ["answer"],
      heights: new Map([["answer", 2_000]]),
    });

    const row = timeline.viewport.querySelector("[data-timeline-row-id]");

    if (!row) throw new Error("Missing row");
    const quote = document.createElement("blockquote");
    const paragraph = document.createElement("p");
    quote.append(paragraph);
    row.append(quote);
    const leaves = vi.spyOn(row, "querySelectorAll");
    vi.spyOn(paragraph, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, -50, 100, 500),
    );
    vi.mocked(timeline.viewport.getBoundingClientRect).mockClear();

    timeline.userScrollTo(800);
    expect(leaves).toHaveBeenCalledOnce();
    expect(timeline.viewport.getBoundingClientRect).toHaveBeenCalledOnce();
    expect(paragraph.getBoundingClientRect).toHaveBeenCalledOnce();
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it("keeps an interior paragraph still when an earlier paragraph grows", () => {
    const timeline = renderTimeline({
      ids: ["answer"],
      heights: new Map([["answer", 2_000]]),
    });

    const row = timeline.viewport.querySelector("[data-timeline-row-id]");
    const paragraph = document.createElement("p");
    row?.append(paragraph);
    let paragraphOffset = 700;
    vi.spyOn(paragraph, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(0, paragraphOffset - timeline.viewport.scrollTop, 100, 500),
    );

    timeline.userScrollTo(800);
    const readingTop = paragraph.getBoundingClientRect().top;
    paragraphOffset += 220;
    timeline.resizeRow("answer", 2_220);

    expect(paragraph.getBoundingClientRect().top).toBe(readingTop);
    expect(timeline.viewport.scrollTop).toBe(1_020);
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  it("keeps a collapsing message's bottom edge in place", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.userScrollTo(1_050);

    const row = timeline.viewport.querySelector<HTMLElement>(
      '[data-timeline-row-id="row-10"]',
    );

    if (!row) throw new Error("Missing row");
    const bottomBefore = row.getBoundingClientRect().bottom;

    act(() => {
      anchorApi?.holdContentPosition({
        edge: "bottom",
        element: row,
        update: () => timeline.layout.heights.set("row-10", 40),
      });
    });
    relayout();
    expect(row.getBoundingClientRect().bottom).toBe(bottomBefore);
  });

  it("jumps back to the latest message and follows again on request", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    timeline.userScrollTo(300);
    act(() => anchorApi?.scrollToBottom());
    expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
    expect(anchorApi?.isAtBottom).toBe(true);
  });

  it("lands a clamped jump just below the chat title", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
    timeline.viewport.style.paddingTop = "48px";

    const element = timeline.viewport.querySelector<HTMLElement>(
      '[data-timeline-row-id="row-12"]',
    )!;

    act(() => {
      anchorApi?.scrollElementIntoViewClampedToMaxScroll({ element });
    });
    expect(timeline.rowTop("row-12")).toBe(48);
  });

  it("detaches when the page header asks to scroll to the top", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
    const scrollTo = vi.fn();
    timeline.viewport.scrollTo = scrollTo;

    act(() => {
      timeline.viewport.dispatchEvent(
        new Event(PAGE_SCROLL_TO_TOP_EVENT, { cancelable: true }),
      );
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(anchorApi?.isAtBottom).toBe(false);
  });

  describe("with a saved view state", () => {
    function savedViewState(snapshot: TimelineScrollSnapshot | null) {
      return { read: vi.fn(() => snapshot), write: vi.fn() };
    }

    it("returns a reader to the message and offset they left", () => {
      const ids = rowIds("row", 20);

      const viewState = savedViewState({
        kind: "anchor",
        rowId: "row-12",
        descendantIndex: null,
        offset: -30,
      });

      const timeline = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        viewState,
      });

      expect(timeline.rowTop("row-12")).toBe(-30);
      expect(timeline.viewport.scrollTop).toBe(1_230);
      expect(anchorApi?.isAtBottom).toBe(false);

      timeline.setRows([...ids, "row-new"]);
      timeline.resizeRow("row-new", 400);
      expect(timeline.rowTop("row-12")).toBe(-30);
    });

    it("saves the first visible message below the title and restores it without the title", () => {
      const ids = rowIds("row", 20);
      const viewState = savedViewState(null);

      const timeline = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        viewState,
      });

      timeline.viewport.style.paddingTop = "48px";
      timeline.userScrollTo(1_275);
      timeline.unmount();

      const expected = {
        kind: "anchor",
        rowId: "row-13",
        descendantIndex: null,
        offset: -23,
      } as const;

      expect(viewState.write).toHaveBeenCalledExactlyOnceWith(expected);

      const restored = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        viewState: savedViewState(expected),
      });

      expect(restored.rowTop("row-13")).toBe(-23);
    });

    it("saves the reader's message and offset when the view goes away", () => {
      const ids = rowIds("row", 20);
      const viewState = savedViewState(null);

      const timeline = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        viewState,
      });

      timeline.userScrollTo(1_230);
      timeline.unmount();

      expect(viewState.write).toHaveBeenCalledExactlyOnceWith({
        kind: "anchor",
        rowId: "row-12",
        descendantIndex: null,
        offset: -30,
      });
    });

    it("opens a chat with no saved position at the latest message and saves that", () => {
      const ids = rowIds("row", 20);
      const viewState = savedViewState(null);

      const timeline = renderTimeline({
        ids,
        heights: uniformHeights(ids),
        viewState,
      });

      expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
      timeline.unmount();
      expect(viewState.write).toHaveBeenCalledExactlyOnceWith({
        kind: "bottom",
      });
    });

    it("waits for the saved message to render, then restores it", () => {
      const ids = rowIds("row", 20);

      const viewState = savedViewState({
        kind: "anchor",
        rowId: "row-12",
        descendantIndex: null,
        offset: 40,
      });

      const timeline = renderTimeline({
        ids: ids.slice(15),
        heights: uniformHeights(ids),
        viewState,
      });

      expect(anchorApi?.isAtBottom).toBe(true);
      timeline.setRows(ids);
      expect(timeline.rowTop("row-12")).toBe(40);
      expect(anchorApi?.isAtBottom).toBe(false);
    });

    it("drops a pending restore once the reader scrolls", () => {
      const ids = rowIds("row", 20);

      const viewState = savedViewState({
        kind: "anchor",
        rowId: "row-3",
        descendantIndex: null,
        offset: 40,
      });

      const timeline = renderTimeline({
        ids: ids.slice(10),
        heights: uniformHeights(ids),
        viewState,
      });

      timeline.userScrollTo(0);
      timeline.setRows(ids);
      expect(timeline.rowTop("row-10")).toBe(0);
      expect(timeline.rowTop("row-3")).not.toBe(40);
    });

    it("drops a pending restore when another owner moves the timeline", () => {
      const ids = rowIds("row", 20);

      const viewState = savedViewState({
        kind: "anchor",
        rowId: "row-12",
        descendantIndex: null,
        offset: 40,
      });

      const timeline = renderTimeline({
        ids: ids.slice(15),
        heights: uniformHeights(ids),
        viewState,
      });

      act(() => anchorApi?.scrollToBottom());
      timeline.setRows(ids);
      expect(timeline.viewport.scrollTop).toBe(timeline.maxScroll());
      expect(anchorApi?.isAtBottom).toBe(true);
    });

    it("gives up on a saved message that never renders and saves where the reader is", () => {
      const ids = rowIds("row", 20);
      const now = vi.spyOn(window.performance, "now").mockReturnValue(1_000);

      const viewState = savedViewState({
        kind: "anchor",
        rowId: "row-3",
        descendantIndex: null,
        offset: 40,
      });

      const timeline = renderTimeline({
        ids: ids.slice(15),
        heights: uniformHeights(ids),
        viewState,
      });

      now.mockReturnValue(10_000);
      timeline.unmount();
      expect(viewState.write).toHaveBeenCalledExactlyOnceWith({
        kind: "bottom",
      });
    });

    it("keeps the saved position when the view goes away before it could restore", () => {
      const ids = rowIds("row", 20);

      const saved: TimelineScrollSnapshot = {
        kind: "anchor",
        rowId: "row-12",
        descendantIndex: null,
        offset: 40,
      };

      const viewState = savedViewState(saved);

      const timeline = renderTimeline({
        ids: ids.slice(15),
        heights: uniformHeights(ids),
        viewState,
      });

      timeline.unmount();
      expect(viewState.write).toHaveBeenCalledExactlyOnceWith(saved);
    });
  });

  it("never teleports scrollTop when an anchored leaf paragraph unmounts", () => {
    const timeline = renderTimeline({
      ids: ["answer"],
      heights: new Map([["answer", 2_000]]),
    });

    const row = timeline.viewport.querySelector("[data-timeline-row-id]");
    const paragraph = document.createElement("p");
    row?.append(paragraph);
    const paragraphOffset = 1_100;
    vi.spyOn(paragraph, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(0, paragraphOffset - timeline.viewport.scrollTop, 100, 120),
    );

    timeline.userScrollTo(1_150);
    expect(anchorApi?.isAtBottom).toBe(false);

    paragraph.remove();
    timeline.resizeRow("answer", 2_040);

    expect(timeline.viewport.scrollTop).toBe(1_150);
  });

  it("uses the row baseline when its reading paragraph vanishes during prepend", () => {
    const timeline = renderTimeline({
      ids: ["answer"],
      heights: new Map([
        ["answer", 2_000],
        ["older", 1_000],
      ]),
    });

    const row = timeline.viewport.querySelector("[data-timeline-row-id]");
    const paragraph = document.createElement("p");
    row?.append(paragraph);
    vi.spyOn(paragraph, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 700 - timeline.viewport.scrollTop, 100, 200),
    );
    timeline.userScrollTo(800);
    const before = timeline.rowTop("answer");

    paragraph.remove();
    timeline.setRows(["older", "answer"]);
    expect(timeline.rowTop("answer")).toBe(before);
    expect(timeline.viewport.scrollTop).toBe(1_800);
  });

  it("ignores layout-change anchor adjustments when scrollHeight and clientHeight did not change", () => {
    const ids = rowIds("row", 20);
    const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

    const row = timeline.viewport.querySelector<HTMLElement>(
      '[data-timeline-row-id="row-8"]',
    );

    const paragraph = document.createElement("p");
    row?.append(paragraph);
    vi.spyOn(paragraph, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 820 - timeline.viewport.scrollTop, 100, 40),
    );

    timeline.userScrollTo(830);
    paragraph.remove();

    const replacement = document.createElement("p");
    row?.append(replacement);
    vi.spyOn(replacement, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 100 - timeline.viewport.scrollTop, 100, 40),
    );

    relayout();
    expect(timeline.viewport.scrollTop).toBe(830);
  });

  it("keeps the static rim local to the moving timeline until scrolling settles", () => {
    vi.useFakeTimers();

    try {
      const ids = rowIds("row", 10);

      const pane = () =>
        renderTimeline({
          ids,
          heights: uniformHeights(ids),
          footer: <div data-follow-up-composer-anchor="" />,
        });

      const first = pane();
      const second = pane();
      const footer = first.viewport.querySelector("[data-scroll-footer]")!;

      const scrolling = "[data-timeline-scrolling]";

      fireEvent.scroll(footer.firstElementChild!);
      expect(footer.matches(scrolling)).toBe(false);

      first.userScrollTo(300);
      expect(footer.matches(scrolling)).toBe(true);
      expect(second.viewport.querySelector(scrolling)).toBeNull();

      vi.advanceTimersByTime(100);
      first.viewport.scrollTop = 320;
      first.deliverScrollEvent();
      fireEvent(first.viewport, new Event("scrollend"));
      vi.advanceTimersByTime(100);
      expect(footer.matches(scrolling)).toBe(true);
      vi.advanceTimersByTime(50);
      expect(footer.matches(scrolling)).toBe(false);

      first.userScrollTo(260);
      expect(footer.matches(scrolling)).toBe(true);
      first.unmount();
      expect(footer.matches(scrolling)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays detached across long momentum scrolling beyond 350ms", () => {
    vi.useFakeTimers();

    try {
      const ids = rowIds("row", 20);
      const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });

      timeline.userScrollTo(1_300);
      expect(anchorApi?.isAtBottom).toBe(false);

      for (const nextTop of [1_150, 1_000, 850, 700]) {
        vi.advanceTimersByTime(200);
        timeline.viewport.scrollTop = nextTop;
        timeline.deliverScrollEvent();
      }

      timeline.resizeRow("row-19", 300);
      expect(anchorApi?.isAtBottom).toBe(false);
      expect(timeline.viewport.scrollTop).toBe(700);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("resilient prepend anchoring and touch momentum safety", () => {
    it("preserves reading position via backup rows when the top row folds away and handles consecutive prepends", () => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });

      const row12 = timeline.viewport.querySelector<HTMLElement>(
        '[data-timeline-row-id="row-12"]',
      )!;

      const row13 = timeline.viewport.querySelector<HTMLElement>(
        '[data-timeline-row-id="row-13"]',
      )!;

      row12.dataset.timelineRowKind = "work";
      row13.dataset.timelineRowKind = "assistant";

      timeline.userScrollTo(1_230);
      const beforeRow13 = timeline.rowTop("row-13");

      const olderA = rowIds("older-a", 5);

      for (const id of olderA) heights.set(id, 120);
      const nextA = [...olderA, ...ids.filter((id) => id !== "row-12")];
      timeline.setRows(nextA);

      expect(timeline.rowTop("row-13")).toBe(beforeRow13);

      const olderB = rowIds("older-b", 4);

      for (const id of olderB) heights.set(id, 150);
      timeline.setRows([...olderB, ...nextA]);

      expect(timeline.rowTop("row-13")).toBe(beforeRow13);
    });

    it("falls back to the nearest conversation row beyond six folded siblings", () => {
      const ids = rowIds("row", 25);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });

      for (let i = 10; i <= 18; i += 1) {
        const el = timeline.viewport.querySelector<HTMLElement>(
          `[data-timeline-row-id="row-${i}"]`,
        )!;

        el.dataset.timelineRowKind = i === 18 ? "user" : "work";
      }

      timeline.userScrollTo(1_020);
      const beforeRow18 = timeline.rowTop("row-18");

      const older = rowIds("older", 6);

      for (const id of older) heights.set(id, 100);
      const removed = new Set(rowIds("row", 8).map((_, i) => `row-${10 + i}`));
      timeline.setRows([...older, ...ids.filter((id) => !removed.has(id))]);

      expect(timeline.rowTop("row-18")).toBe(beforeRow18);
    });

    it("preserves scroll position in holdContentPosition when the passed boundary element unmounts", () => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });

      timeline.userScrollTo(1_000);
      const beforeRow11 = timeline.rowTop("row-11");

      const row10 = timeline.viewport.querySelector<HTMLElement>(
        '[data-timeline-row-id="row-10"]',
      )!;

      const older = rowIds("older", 4);

      for (const id of older) heights.set(id, 150);

      act(() => {
        anchorApi?.holdContentPosition({
          edge: "top",
          element: row10,
          update: () => {
            timeline.commitRows([
              ...older,
              ...ids.filter((id) => id !== "row-10"),
            ]);
          },
        });
      });

      expect(timeline.rowTop("row-11")).toBe(beforeRow11);
    });

    it("adjusts scrollTop synchronously via syncBottomAnchoredLayout before ResizeObserver fires", () => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });

      timeline.userScrollTo(1_000);
      const before = timeline.rowTop("row-10");

      const older = rowIds("older", 5);

      for (const id of older) heights.set(id, 120);
      timeline.commitRows([...older, ...ids]);
      expect(timeline.rowTop("row-10")).toBe(before + 600);

      act(() => {
        if (actionsApi) syncBottomAnchoredLayout(actionsApi);
      });

      expect(timeline.rowTop("row-10")).toBe(before);
    });

    it("does not swallow a concurrent height change when scrollTop matches expectedScrollTop", () => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });

      timeline.userScrollTo(1_000);
      const before = timeline.rowTop("row-10");

      const olderA = rowIds("older-a", 3);

      for (const id of olderA) heights.set(id, 100);
      timeline.commitRows([...olderA, ...ids]);
      act(() => {
        if (actionsApi) syncBottomAnchoredLayout(actionsApi);
      });
      const expectedTop = timeline.viewport.scrollTop;
      expect(timeline.rowTop("row-10")).toBe(before);

      const olderB = rowIds("older-b", 4);

      for (const id of olderB) heights.set(id, 100);
      timeline.commitRows([...olderB, ...olderA, ...ids]);
      timeline.viewport.scrollTop = expectedTop;
      timeline.deliverScrollEvent();

      expect(timeline.rowTop("row-10")).toBe(before);
    });

    it("tracks touch scroll phases, settles on scrollend or quiet timeout, and honors AbortSignal", async () => {
      vi.useFakeTimers();

      try {
        const ids = rowIds("row", 20);
        const timeline = renderTimeline({ ids, heights: uniformHeights(ids) });
        const { viewport } = timeline;

        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(false);
        await expect(
          actionsApi ? waitForTimelineScrollIdle(actionsApi) : undefined,
        ).resolves.toBeUndefined();

        act(() => {
          viewport.dispatchEvent(new Event("touchstart"));
        });
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(true);
        act(() => {
          viewport.dispatchEvent(new Event("touchend"));
        });
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(false);

        act(() => {
          viewport.dispatchEvent(new Event("touchstart"));
          viewport.scrollTop = 900;
          viewport.dispatchEvent(new Event("scroll"));
          viewport.dispatchEvent(new Event("touchend"));
        });
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(true);
        let settled = false;

        const idlePromise = actionsApi
          ? waitForTimelineScrollIdle(actionsApi).then(() => {
              settled = true;
            })
          : Promise.resolve();

        await act(async () => {
          viewport.dispatchEvent(new Event("scrollend"));
          await idlePromise;
        });
        expect(settled).toBe(true);
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(false);

        act(() => {
          viewport.dispatchEvent(new Event("touchstart"));
          viewport.scrollTop = 800;
          viewport.dispatchEvent(new Event("scroll"));
          viewport.dispatchEvent(new Event("touchend"));
        });
        let timedOut = false;

        const timeoutPromise = actionsApi
          ? waitForTimelineScrollIdle(actionsApi).then(() => {
              timedOut = true;
            })
          : Promise.resolve();

        await act(async () => {
          vi.advanceTimersByTime(150);
          await timeoutPromise;
        });
        expect(timedOut).toBe(true);
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(false);

        act(() => {
          viewport.dispatchEvent(new Event("touchstart"));
        });
        const controller = new AbortController();
        let aborted = false;

        const abortedPromise = actionsApi
          ? waitForTimelineScrollIdle(actionsApi, controller.signal).then(
              () => {
                aborted = true;
              },
            )
          : Promise.resolve();

        await act(async () => {
          controller.abort();
          await abortedPromise;
        });
        expect(aborted).toBe(true);
        expect(actionsApi && readIsTouchScrollInFlight(actionsApi)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("recovers from post-prepend scrollTop clobbers before child listeners run and brakes momentum on repeat", () => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
        frames.push(cb),
      );
      vi.stubGlobal("cancelAnimationFrame", vi.fn());

      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });
      const { viewport } = timeline;

      const observedByChild: number[] = [];
      viewport.addEventListener("scroll", () => {
        observedByChild.push(viewport.scrollTop);
      });

      timeline.userScrollTo(400);
      const before = timeline.rowTop("row-4");
      observedByChild.length = 0;

      const older = rowIds("older", 6);

      for (const id of older) heights.set(id, 100);
      timeline.setRows([...older, ...ids]);
      expect(viewport.scrollTop).toBe(1_000);
      expect(timeline.rowTop("row-4")).toBe(before);

      viewport.scrollTop = 400;
      timeline.deliverScrollEvent();
      expect(viewport.scrollTop).toBe(1_000);
      expect(observedByChild).toEqual([1_000]);
      expect(viewport.style.overflowY).toBe("");

      viewport.scrollTop = 400;
      timeline.deliverScrollEvent();
      expect(viewport.scrollTop).toBe(1_000);
      expect(viewport.style.overflowY).toBe("hidden");
      expect(frames.length).toBe(1);

      act(() => frames.shift()?.(16));
      expect(viewport.style.overflowY).toBe("");
    });

    it("does not fight desktop wheel or Home/PageUp input after a prepend", () => {
      const ids = rowIds("row", 20);
      const heights = uniformHeights(ids);
      const timeline = renderTimeline({ ids, heights });
      const { viewport } = timeline;

      timeline.userScrollTo(400);
      const older = rowIds("older", 6);

      for (const id of older) heights.set(id, 100);
      timeline.setRows([...older, ...ids]);
      expect(viewport.scrollTop).toBe(1_000);

      act(() => {
        viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -600 }));
        viewport.scrollTop = 400;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(viewport.scrollTop).toBe(400);

      timeline.userScrollTo(1_000);
      const moreOlder = rowIds("older-2", 6);

      for (const id of moreOlder) heights.set(id, 100);
      timeline.setRows([...moreOlder, ...older, ...ids]);
      expect(viewport.scrollTop).toBe(1_600);

      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(viewport.scrollTop).toBe(0);
    });
  });
});
