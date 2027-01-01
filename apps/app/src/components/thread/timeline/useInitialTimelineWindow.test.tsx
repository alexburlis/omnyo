// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BottomAnchorActionsContext,
  BottomAnchorContext,
  BottomAnchoredScrollBody,
  type BottomAnchorContextValue,
} from "@/components/ui/bottom-anchored-scroll-body";
import {
  BACKGROUND_REVEAL_DELAY_MS,
  LOCAL_TIMELINE_HISTORY_READY,
  REVEAL_LOCAL_TIMELINE_HISTORY,
  useInitialTimelineWindow,
} from "./useInitialTimelineWindow";

let frames: FrameRequestCallback[];

let viewport: HTMLDivElement;

let mounted: number[];

let anchor: BottomAnchorContextValue;

function Body({ id }: { id: number }) {
  useLayoutEffect(() => {
    mounted.push(id);
  }, [id]);

  return <article data-timeline-row-id={id}>Message {id}</article>;
}

function Timeline({
  count = 40,
  targeted = false,
  restoreInTail = false,
  onCommit,
}: {
  count?: number;
  targeted?: boolean;
  restoreInTail?: boolean;
  onCommit?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const window = useInitialTimelineWindow({
    listRef: ref,
    count,
    enabled: !targeted,
    restoreInTail,
  });

  useLayoutEffect(() => {
    onCommit?.();
  });

  return (
    <div ref={ref}>
      {window.start > 0 ? (
        <button onClick={window.revealAll}>Show earlier messages</button>
      ) : null}
      {Array.from({ length: count - window.start }, (_, i) => (
        <Body key={i + window.start} id={i + window.start} />
      ))}
    </div>
  );
}

beforeEach(() => {
  frames = [];
  mounted = [];
  viewport = document.createElement("div");
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, value: 500 },
    scrollHeight: { configurable: true, value: 1200 },
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);

    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  anchor = {
    getScrollElement: () => viewport,
    isAtBottom: true,
    scrollToBottom() {},
    scrollElementIntoView() {},
    scrollElementIntoViewClampedToMaxScroll() {},
    holdContentPosition: vi.fn(({ update }) => update()),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function draw(props = {}) {
  return render(
    <BottomAnchorContext value={anchor}>
      <Timeline {...props} />
    </BottomAnchorContext>,
  );
}

it("mounts six real bodies before first paint and exposes all older messages by keyboard-accessible control", () => {
  draw();
  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
  act(() => {
    frames.splice(0).forEach((frame) => frame(0));
  });
  expect(mounted).toHaveLength(6);
  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier messages" }),
  );
  expect(screen.getByText("Message 0")).toBeTruthy();
  expect(mounted).toHaveLength(40);
});

it("mounts local history for a jump before the background reveal", () => {
  draw();
  expect(screen.queryByText("Message 0")).toBeNull();
  fireEvent(viewport, new Event(REVEAL_LOCAL_TIMELINE_HISTORY));
  expect(screen.getByText("Message 0")).toBeTruthy();
});

function flushBackground() {
  act(() => frames.splice(0).forEach((frame) => frame(0)));
  act(() => frames.splice(0).forEach((frame) => frame(16)));
  act(() => vi.advanceTimersByTime(BACKGROUND_REVEAL_DELAY_MS));
}

it("limits background work for tall messages even when there is less than a page to scroll", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.defineProperty(viewport, "scrollHeight", { value: 950 });
  draw({ count: 200 });
  const list = screen.getByText("Message 199").parentElement;
  Object.defineProperty(list, "offsetHeight", { value: 850 });
  flushBackground();
  expect(mounted.length).toBeGreaterThan(6);
  expect(mounted.length).toBeLessThanOrEqual(14);
});

it("builds scroll range for short rows in the first deferred pass without delaying the initial paint", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.defineProperties(viewport, {
    clientHeight: { value: 934 },
    scrollHeight: { get: () => Math.max(934, mounted.length * 68 + 220) },
  });
  const onCommit = vi.fn();
  const view = draw({ count: 200, onCommit });

  expect(mounted).toHaveLength(12);
  expect(onCommit).toHaveBeenCalledTimes(2);
  const list = screen.getByText("Message 199").parentElement;
  Object.defineProperty(list, "offsetHeight", {
    get: () => mounted.length * 68 + 48,
  });
  onCommit.mockClear();
  flushBackground();

  expect(viewport.scrollHeight - viewport.clientHeight).toBeGreaterThanOrEqual(
    1_200,
  );
  expect(mounted.length).toBeLessThanOrEqual(12 + 24);
  expect(onCommit).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("finishes a short background tail together without batching extra rows into a reader's wheel event", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ready = vi.fn();
  viewport.addEventListener(LOCAL_TIMELINE_HISTORY_READY, ready);
  const view = draw({ count: 17 });
  flushBackground();
  expect(mounted).toHaveLength(17);
  expect(ready).toHaveBeenCalledTimes(1);
  view.unmount();

  mounted = [];
  anchor.isAtBottom = false;
  draw({ count: 17 });
  fireEvent.wheel(viewport, { deltaY: -1200 });
  expect(mounted).toHaveLength(12);
  expect(anchor.holdContentPosition).toHaveBeenCalledTimes(1);
  expect(ready).toHaveBeenCalledTimes(1);
  flushBackground();
  expect(mounted).toHaveLength(17);
  expect(ready).toHaveBeenCalledTimes(2);
});

it("keeps the normal small batch when a reader has already scrolled away", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.defineProperty(viewport, "scrollHeight", { value: 550 });
  anchor.isAtBottom = false;
  draw();
  flushBackground();
  expect(mounted).toHaveLength(12);
  expect(anchor.holdContentPosition).toHaveBeenCalledTimes(1);
});

it("progressively prepends after first paint and preserves a reader's existing anchor", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  anchor.isAtBottom = false;
  draw();
  act(() => {
    frames.splice(0).forEach((frame) => frame(0));
  });
  act(() => {
    frames.splice(0).forEach((frame) => frame(16));
  });
  expect(mounted).toHaveLength(6);
  act(() => vi.advanceTimersByTime(16));
  expect(mounted).toHaveLength(6);
  act(() => vi.advanceTimersByTime(BACKGROUND_REVEAL_DELAY_MS - 16));
  expect(mounted).toHaveLength(12);
  expect(anchor.holdContentPosition).toHaveBeenCalledWith(
    expect.objectContaining({ edge: "top" }),
  );
});

it("schedules background reveal via requestIdleCallback and cancels on unmount", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let idleCallback: (() => void) | null = null;
  const cancelIdleCallback = vi.fn();
  vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
    idleCallback = cb;

    return 42;
  });
  vi.stubGlobal("cancelIdleCallback", cancelIdleCallback);

  const view = draw();
  flushBackground();
  expect(mounted).toHaveLength(6);
  expect(idleCallback).not.toBeNull();

  view.unmount();
  expect(cancelIdleCallback).toHaveBeenCalledWith(42);
});

it("fills a short chat before paint when the scroll body mounts with its list", () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(934);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(934);
  const onCommit = vi.fn();
  render(
    <BottomAnchoredScrollBody footer={null} maxWidthClassName="max-w-none">
      <Timeline count={20} onCommit={onCommit} />
    </BottomAnchoredScrollBody>,
  );
  expect(mounted).toHaveLength(20);
  expect(onCommit).toHaveBeenCalledTimes(4);
  expect(
    screen.queryByRole("button", { name: "Show earlier messages" }),
  ).toBeNull();
});

it("bounds work on oversized viewports and leaves restored history fully mounted", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: 500,
  });
  const view = draw({ count: 400 });
  expect(mounted).toHaveLength(24);
  flushBackground();
  expect(mounted).toHaveLength(30);
  view.unmount();
  mounted = [];
  anchor.initialRestoreRowId = "0";
  draw();
  expect(mounted).toHaveLength(40);
});

it("reveals older local rows immediately on upward scroll and never hides rows on append", () => {
  const view = draw();
  fireEvent.wheel(viewport, { deltaY: -10 });
  expect(screen.getByText("Message 28")).toBeTruthy();
  view.rerender(
    <BottomAnchorContext value={anchor}>
      <Timeline count={41} />
    </BottomAnchorContext>,
  );
  expect(screen.getByText("Message 28")).toBeTruthy();
  expect(screen.getByText("Message 40")).toBeTruthy();
});

it("reveals a single batch for wheel and scroll events from the same gesture", () => {
  draw();
  act(() => {
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1200 }));
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(mounted).toHaveLength(12);
  fireEvent.wheel(viewport, { deltaY: -10 });
  expect(mounted).toHaveLength(18);
});

it("mounts every body for a search target", () => {
  draw({ targeted: true });
  expect(mounted).toHaveLength(40);
});

it("applies the initial budget when an empty timeline receives its first page, including after clearing", () => {
  const view = draw({ count: 0 });
  view.rerender(
    <BottomAnchorContext value={anchor}>
      <Timeline count={40} />
    </BottomAnchorContext>,
  );
  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
  view.rerender(
    <BottomAnchorContext value={anchor}>
      <Timeline count={0} />
    </BottomAnchorContext>,
  );
  mounted = [];
  view.rerender(
    <BottomAnchorContext value={anchor}>
      <Timeline count={40} />
    </BottomAnchorContext>,
  );
  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
});

it("reanchors the newest row after deferred prepends", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  anchor.scrollToBottom = vi.fn();
  draw();
  act(() => frames.splice(0).forEach((frame) => frame(0)));
  act(() => frames.splice(0).forEach((frame) => frame(16)));
  vi.mocked(anchor.scrollToBottom).mockClear();
  act(() => vi.advanceTimersByTime(BACKGROUND_REVEAL_DELAY_MS));
  expect(anchor.scrollToBottom).toHaveBeenCalled();
  expect(screen.getByText("Message 39")).toBeTruthy();
});

it("reads the live scroll edge for a prepend without rerendering the list on edge changes", () => {
  const renders = vi.fn();
  const ready = vi.fn();
  const actions = { ...anchor, getIsAtBottom: () => anchor.isAtBottom };
  const rows = <Timeline onCommit={renders} />;

  const tree = () => (
    <BottomAnchorActionsContext value={actions}>
      <BottomAnchorContext value={anchor}>{rows}</BottomAnchorContext>
    </BottomAnchorActionsContext>
  );

  viewport.addEventListener(LOCAL_TIMELINE_HISTORY_READY, ready);
  const view = render(tree());
  expect(renders).toHaveBeenCalledTimes(1);
  renders.mockClear();
  anchor = { ...anchor, isAtBottom: false };
  view.rerender(tree());
  expect(renders).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier messages" }),
  );
  expect(anchor.holdContentPosition).toHaveBeenCalledTimes(1);
  expect(renders).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Message 0")).toBeTruthy();
  expect(ready).toHaveBeenCalledTimes(1);

  renders.mockClear();
  anchor = { ...anchor, isAtBottom: true };
  view.rerender(tree());
  expect(renders).not.toHaveBeenCalled();
  expect(ready).toHaveBeenCalledTimes(1);
});

it("defers reveal while a touch scroll is in flight and cancels cleanly on unmount", async () => {
  let resolveIdle!: () => void;
  let inFlight = true;

  const touchActions = {
    ...anchor,
    getIsAtBottom: () => false,
    syncLayout: vi.fn(),
    isTouchScrollInFlight: () => inFlight,
    waitUntilScrollIdle: vi.fn(
      (signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          resolveIdle = resolve;
          signal?.addEventListener("abort", () => resolve(), { once: true });
        }),
    ),
  };

  const view = render(
    <BottomAnchorActionsContext value={touchActions}>
      <BottomAnchorContext value={{ ...anchor, isAtBottom: false }}>
        <Timeline />
      </BottomAnchorContext>
    </BottomAnchorActionsContext>,
  );

  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
  fireEvent.touchMove(viewport, { touches: [{ clientY: 100 }] });
  fireEvent.wheel(viewport, { deltaY: -10 });
  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
  expect(touchActions.waitUntilScrollIdle).toHaveBeenCalledTimes(1);
  expect(anchor.holdContentPosition).not.toHaveBeenCalled();

  inFlight = false;
  await act(async () => {
    resolveIdle();
  });

  expect(anchor.holdContentPosition).toHaveBeenCalledTimes(1);
  expect(mounted).toHaveLength(12);
  view.unmount();

  mounted = [];
  inFlight = true;
  let abortSignal: AbortSignal | undefined;
  touchActions.waitUntilScrollIdle.mockImplementationOnce(
    (signal?: AbortSignal) => {
      abortSignal = signal;

      return new Promise<void>(() => {});
    },
  );
  vi.mocked(anchor.holdContentPosition).mockClear();

  const secondView = render(
    <BottomAnchorActionsContext value={touchActions}>
      <BottomAnchorContext value={{ ...anchor, isAtBottom: false }}>
        <Timeline />
      </BottomAnchorContext>
    </BottomAnchorActionsContext>,
  );

  fireEvent.wheel(viewport, { deltaY: -10 });
  expect(abortSignal?.aborted).toBe(false);
  secondView.unmount();
  expect(abortSignal?.aborted).toBe(true);
});

it("appends new rows without a render-phase setState double-render", () => {
  const onCommit = vi.fn();

  const view = render(
    <BottomAnchorContext value={anchor}>
      <Timeline count={20} onCommit={onCommit} />
    </BottomAnchorContext>,
  );

  onCommit.mockClear();

  view.rerender(
    <BottomAnchorContext value={anchor}>
      <Timeline count={21} onCommit={onCommit} />
    </BottomAnchorContext>,
  );

  expect(onCommit).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("keeps the initial mount bounded when the unread response is already in the tail", () => {
  anchor.initialRestoreRowId = "39";
  anchor.scrollToBottom = vi.fn();
  draw({ restoreInTail: true });
  expect(mounted).toEqual([34, 35, 36, 37, 38, 39]);
  expect(anchor.scrollToBottom).not.toHaveBeenCalled();
});
