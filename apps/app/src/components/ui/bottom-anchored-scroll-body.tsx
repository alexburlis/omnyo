import {
  createContext,
  use,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useStore } from "jotai";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MOTION_DURATION_MS,
  prefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import { notifyToolbarScrollEdge } from "@/components/layout/useToolbarScrollEdge";
import { trackTimelineWidth } from "./timeline-resize";
import { PAGE_SHELL_CONTENT_STYLE } from "./page-shell-content-style.js";
import { PAGE_SCROLL_TO_TOP_EVENT } from "@/lib/page-scroll-to-top";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { layoutAnimationInFlightCountAtom } from "./layoutAnimationAtoms.js";
import {
  anchorScrollSnapshot,
  findFirstVisibleRow,
  BOTTOM_SCROLL_SNAPSHOT,
  READING_ANCHOR_SELECTOR,
  resolveAnchorElement,
  scrollTopForSnapshotOffset,
  TIMELINE_ROW_ID_SELECTOR,
  type TimelineScrollSnapshot,
  type TimelineScrollViewState,
} from "./bottom-anchored-scroll-snapshot.js";

export interface BottomAnchorContextValue {
  initialRestoreRowId?: string | null;
  getScrollElement: () => HTMLElement | null;
  isAtBottom: boolean;
  scrollToBottom: () => void;
  scrollElementIntoView: (args: ScrollElementIntoViewArgs) => void;
  scrollElementIntoViewClampedToMaxScroll: (
    args: ScrollElementIntoViewClampedToMaxScrollArgs,
  ) => void;
  holdContentPosition: (args: HoldContentPositionArgs) => void;
}

export type BottomAnchorActionsContextValue = Omit<
  BottomAnchorContextValue,
  "isAtBottom"
>;

type LiveBottomAnchorActions = BottomAnchorActionsContextValue & {
  getIsAtBottom: () => boolean;
};

interface BottomAnchoredScrollBodyProps {
  children: ReactNode;
  footer: ReactNode;
  scrollOverlay?: ReactNode;
  takeover?: ReactNode;
  scrollAreaClassName?: string;
  contentClassName?: string;
  maxWidthClassName: string;
  animateFollowLatest?: boolean;
  /**
   * Saves where the reader is when this view goes away or its history entry
   * changes, and restores the entry's saved position when it is shown.
   */
  viewState?: TimelineScrollViewState | null;
}

interface ScrollElementIntoViewArgs {
  element: HTMLElement;
  options?: ScrollIntoViewOptions;
}

interface ScrollElementIntoViewClampedToMaxScrollArgs {
  element: HTMLElement;
}

interface HoldContentPositionArgs {
  edge: "top" | "bottom";
  element: HTMLElement;
  update: () => void;
}

interface ReadingAnchor {
  rowElement: HTMLElement | null;
  rowId: string | null;
  rowContentOffset: number | null;
  leafElement: HTMLElement | null;
  leafIndex: number | null;
  leafContentOffset: number | null;
  edge: "top" | "bottom";
  /** Baseline offset when `holdContentPosition` tracks a standalone node. */
  fallbackContentOffset: number;
}

interface PendingRestore {
  snapshot: Extract<TimelineScrollSnapshot, { kind: "anchor" }>;
  deadline: number;
}

type ScrollMode =
  | { kind: "following-bottom" }
  | { kind: "reading"; anchor: ReadingAnchor | null }
  | { kind: "holding-layout"; anchor: ReadingAnchor | null }
  | { kind: "restoring"; pending: PendingRestore };

const BOTTOM_THRESHOLD_PX = 4;

const RESTORE_WAIT_MS = 2_000;

const USER_SCROLL_INTENT_MS = 350;

const USER_SCROLL_MOMENTUM_MS = 500;

const SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
]);

const SCROLL_FOOTER_SELECTOR = "[data-scroll-footer]";

const CONTENT_POSITION_HOLD_MS = MOTION_DURATION_MS.slow;

const FOLLOW_LATEST_TIME_CONSTANT_MS = 80;

const TOP_LEVEL_TIMELINE_LIST = '[data-timeline-row-list="top-level"]';

const TOP_LEVEL_TIMELINE_ROW_SELECTOR = `${TOP_LEVEL_TIMELINE_LIST} > ${TIMELINE_ROW_ID_SELECTOR}`;

export const BottomAnchorContext =
  createContext<BottomAnchorContextValue | null>(null);

export const BottomAnchorActionsContext =
  createContext<LiveBottomAnchorActions | null>(null);

export function useBottomAnchoredScroll(): BottomAnchorContextValue | null {
  return useContext(BottomAnchorContext);
}

export function useBottomAnchoredScrollActions():
  | LiveBottomAnchorActions
  | BottomAnchorContextValue
  | null {
  const actions = useContext(BottomAnchorActionsContext);

  if (actions !== null) return actions;

  return use(BottomAnchorContext);
}

/** Read inside an event or layout effect without subscribing the row list to every edge change. */
export function readIsAtBottom(
  anchor: LiveBottomAnchorActions | BottomAnchorContextValue,
): boolean {
  return "getIsAtBottom" in anchor ? anchor.getIsAtBottom() : anchor.isAtBottom;
}

function maxScrollOffset(scrollArea: HTMLElement): number {
  return Math.max(0, scrollArea.scrollHeight - scrollArea.clientHeight);
}

function isNearBottom(scrollArea: HTMLElement): boolean {
  return (
    maxScrollOffset(scrollArea) - scrollArea.scrollTop <= BOTTOM_THRESHOLD_PX
  );
}

function clampedToEnd(scrollArea: HTMLElement, previousTop: number): boolean {
  return (
    previousTop > scrollArea.scrollTop + 0.5 &&
    Math.abs(maxScrollOffset(scrollArea) - scrollArea.scrollTop) < 1
  );
}

function firstVisibleTimelineRow(scrollArea: HTMLElement, viewportTop: number) {
  const list = scrollArea.querySelector(TOP_LEVEL_TIMELINE_LIST);

  if (!list) {
    return findFirstVisibleRow(
      scrollArea.querySelectorAll<HTMLElement>(TIMELINE_ROW_ID_SELECTOR),
      viewportTop,
    );
  }

  // INVARIANT: Search direct children in place so every scroll tick avoids

  const first = findFirstVisibleRow(list.children, viewportTop);
  let row = first?.element ?? null;

  while (row && !row.hasAttribute("data-timeline-row-id"))
    row = row.nextElementSibling;

  if (!(row instanceof HTMLElement)) return null;

  return {
    element: row,
    top: row === first?.element ? first.top : row.getBoundingClientRect().top,
  };
}

function isInScrollFooter(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(SCROLL_FOOTER_SELECTOR) !== null
  );
}

function isInNestedOutput(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-detail-scroll-area]") !== null
  );
}

function contentOffsetOf(
  scrollArea: HTMLElement,
  element: HTMLElement,
  edge: "top" | "bottom",
): number {
  return (
    element.getBoundingClientRect()[edge] -
    scrollArea.getBoundingClientRect().top +
    scrollArea.scrollTop
  );
}

function selectLeafReadingAnchors(row: HTMLElement) {
  const candidates = Array.from(
    row.querySelectorAll<HTMLElement>(READING_ANCHOR_SELECTOR),
  );

  if (candidates.length <= 1) {
    return { candidates, leaves: candidates };
  }

  const candidateSet = new Set<HTMLElement>(candidates);
  const hasNestedAnchor = new Set<HTMLElement>();

  for (const candidate of candidates) {
    let parent = candidate.parentElement;

    while (parent !== null && parent !== row) {
      if (candidateSet.has(parent)) {
        hasNestedAnchor.add(parent);
      }

      parent = parent.parentElement;
    }
  }

  const leaves: HTMLElement[] = [];

  for (const candidate of candidates) {
    if (!hasNestedAnchor.has(candidate)) {
      leaves.push(candidate);
    }
  }

  return { candidates, leaves };
}

function readAnchorBaselineOffset(anchor: ReadingAnchor): number | null {
  return anchor.leafContentOffset ?? anchor.rowContentOffset;
}

export function BottomAnchoredScrollBody({
  scrollAreaClassName,
  contentClassName,
  maxWidthClassName,
  footer,
  scrollOverlay,
  takeover,
  children,
  animateFollowLatest = false,
  viewState = null,
}: BottomAnchoredScrollBodyProps) {
  const store = useStore();
  const savedPosition = viewState?.read();

  const initialRestoreRowId =
    savedPosition?.kind === "anchor" ? savedPosition.rowId : null;

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<ScrollMode>({ kind: "following-bottom" });
  const expectedScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const lastClientHeightRef = useRef(0);
  const lastFooterHeightRef = useRef(0);
  const footerHeightRef = useRef(0);
  const userScrollIntentUntilRef = useRef(0);
  const userMomentumUntilRef = useRef(0);
  const pointerScrollIntentRef = useRef(false);
  const hasOpenedAtBottomRef = useRef(false);
  const followFrameRef = useRef<number | null>(null);
  const activeHoldsRef = useRef(0);
  const isAtBottomRef = useRef(true);
  const [isAtBottom, setIsAtBottomState] = useState(true);

  const setIsAtBottom = useCallback((next: boolean) => {
    if (isAtBottomRef.current === next) return;
    isAtBottomRef.current = next;
    setIsAtBottomState(next);
  }, []);

  const getScrollElement = useCallback(() => scrollAreaRef.current, []);

  const syncScrollMetrics = useCallback((scrollArea: HTMLElement) => {
    lastScrollHeightRef.current = scrollArea.scrollHeight;
    lastClientHeightRef.current = scrollArea.clientHeight;
  }, []);

  const writeScrollTop = useCallback(
    (
      top: number,
      knownMetrics?: { scrollHeight: number; clientHeight: number },
    ) => {
      const scrollArea = scrollAreaRef.current;

      if (!scrollArea) return false;
      const previous = scrollArea.scrollTop;

      const scrollHeight =
        knownMetrics?.scrollHeight ?? scrollArea.scrollHeight;

      const clientHeight =
        knownMetrics?.clientHeight ?? scrollArea.clientHeight;

      lastScrollHeightRef.current = scrollHeight;
      lastClientHeightRef.current = clientHeight;
      lastFooterHeightRef.current = footerHeightRef.current;

      if (Math.abs(top - previous) < 0.5) {
        expectedScrollTopRef.current = null;
        lastScrollTopRef.current = previous;

        return false;
      }

      scrollArea.scrollTop = top;
      const applied = scrollArea.scrollTop;
      lastScrollTopRef.current = applied;
      expectedScrollTopRef.current =
        Math.abs(applied - previous) >= 0.5 ? applied : null;

      if (applied === previous) return false;
      notifyToolbarScrollEdge(scrollArea);

      return true;
    },
    [],
  );

  const hasUserScrollIntent = useCallback(() => {
    const now = window.performance.now();

    return (
      pointerScrollIntentRef.current ||
      now <= userScrollIntentUntilRef.current ||
      now <= userMomentumUntilRef.current
    );
  }, []);

  // INVARIANT: Native movement can precede its scroll event and must win over follow writes.
  const hasPendingUpwardScroll = useCallback(() => {
    const area = scrollAreaRef.current;

    return (
      area !== null &&
      area.scrollTop < lastScrollTopRef.current - 0.5 &&
      hasUserScrollIntent() &&
      !isNearBottom(area)
    );
  }, [hasUserScrollIntent]);

  const firstRowRef = useRef<{ element: HTMLElement; top: number } | null>(
    null,
  );

  const measurePrepend = useCallback((area: HTMLElement) => {
    const previous = firstRowRef.current;

    const element = area.querySelector<HTMLElement>(
      TOP_LEVEL_TIMELINE_ROW_SELECTOR,
    );

    if (previous?.element === element) return 0;
    firstRowRef.current = element
      ? { element, top: contentOffsetOf(area, element, "top") }
      : null;

    // INVARIANT: Total height can include simultaneous growth below the reader.
    return previous?.element.isConnected
      ? contentOffsetOf(area, previous.element, "top") - previous.top
      : 0;
  }, []);

  const cancelFollow = useCallback(() => {
    if (followFrameRef.current === null) return;
    window.cancelAnimationFrame(followFrameRef.current);
    followFrameRef.current = null;
  }, []);

  const captureReadingAnchor = useCallback(
    (scrollArea: HTMLElement): ReadingAnchor | null => {
      const viewportTop = scrollArea.getBoundingClientRect().top;

      const row = firstVisibleTimelineRow(scrollArea, viewportTop);

      if (!row) return null;

      const { candidates, leaves } = selectLeafReadingAnchors(row.element);
      const leaf = findFirstVisibleRow(leaves, viewportTop);
      const scrollTop = scrollArea.scrollTop;
      const rowContentOffset = row.top - viewportTop + scrollTop;

      const leafContentOffset = leaf
        ? leaf.top - viewportTop + scrollTop
        : null;

      return {
        rowElement: row.element,
        rowId: row.element.dataset.timelineRowId ?? null,
        rowContentOffset,
        leafElement: leaf?.element ?? null,
        leafIndex: leaf ? candidates.indexOf(leaf.element) : null,
        leafContentOffset,
        edge: "top",
        fallbackContentOffset: leafContentOffset ?? rowContentOffset,
      };
    },
    [],
  );

  const attach = useCallback(() => {
    if (modeRef.current.kind !== "following-bottom") {
      userMomentumUntilRef.current = 0;
      userScrollIntentUntilRef.current = 0;
    }

    modeRef.current = { kind: "following-bottom" };
    setIsAtBottom(true);
  }, [setIsAtBottom]);

  const enterReadingMode = useCallback(
    (anchor: ReadingAnchor | null) => {
      modeRef.current = { kind: "reading", anchor };
      cancelFollow();
      setIsAtBottom(false);
    },
    [cancelFollow, setIsAtBottom],
  );

  const followToBottom = useCallback(
    (immediate = false) => {
      const scrollArea = scrollAreaRef.current;
      const mode = modeRef.current;

      if (
        !scrollArea ||
        (mode.kind !== "following-bottom" && mode.kind !== "restoring")
      ) {
        return;
      }

      const animate =
        !immediate &&
        animateFollowLatest &&
        hasOpenedAtBottomRef.current &&
        !prefersReducedMotion();

      const scrollHeight = scrollArea.scrollHeight;
      const clientHeight = scrollArea.clientHeight;
      const target = Math.max(0, scrollHeight - clientHeight);

      if (target > 0) hasOpenedAtBottomRef.current = true;

      if (!animate) {
        cancelFollow();
        writeScrollTop(target, { scrollHeight, clientHeight });

        return;
      }

      if (followFrameRef.current !== null) return;
      let previousTime: number | null = null;

      const step = (time: number) => {
        followFrameRef.current = null;
        const currentMode = modeRef.current;

        if (
          (currentMode.kind !== "following-bottom" &&
            currentMode.kind !== "restoring") ||
          hasPendingUpwardScroll()
        ) {
          return;
        }

        const current = scrollArea.scrollTop;

        const metrics = {
          scrollHeight: scrollArea.scrollHeight,
          clientHeight: scrollArea.clientHeight,
        };

        const stepTarget = Math.max(
          0,
          metrics.scrollHeight - metrics.clientHeight,
        );

        const distance = stepTarget - current;

        const elapsed =
          previousTime === null ? 16 : Math.min(64, time - previousTime);

        const delta =
          distance * (1 - Math.exp(-elapsed / FOLLOW_LATEST_TIME_CONSTANT_MS));

        if (
          Math.abs(distance) <= 1 ||
          !writeScrollTop(current + delta, metrics)
        ) {
          writeScrollTop(stepTarget, metrics);

          return;
        }

        previousTime = time;
        followFrameRef.current = window.requestAnimationFrame(step);
      };

      followFrameRef.current = window.requestAnimationFrame(step);
    },
    [animateFollowLatest, cancelFollow, hasPendingUpwardScroll, writeScrollTop],
  );

  const keepAnchorInPlace = useCallback(
    (source: "layout" | "scroll" = "layout") => {
      const scrollArea = scrollAreaRef.current;
      const mode = modeRef.current;

      if (
        !scrollArea ||
        (mode.kind !== "reading" && mode.kind !== "holding-layout")
      ) {
        return;
      }

      const scrollHeightDelta =
        scrollArea.scrollHeight - lastScrollHeightRef.current;

      const clientHeightDelta =
        scrollArea.clientHeight - lastClientHeightRef.current;

      const heightChanged =
        Math.abs(scrollHeightDelta) >= 0.5 ||
        Math.abs(clientHeightDelta) >= 0.5;

      const anchor = mode.anchor;

      if (!anchor) {
        syncScrollMetrics(scrollArea);

        if (mode.kind === "reading") {
          mode.anchor = captureReadingAnchor(scrollArea);
        }

        return;
      }

      /** INVARIANT: a scroll event with identical dimensions cannot produce layout drift. */
      if (source === "scroll" && !heightChanged) {
        return;
      }

      let targetElement: HTMLElement | null = null;
      let targetBaseline: number | null = null;
      let targetEdge: "top" | "bottom" = anchor.edge;
      let targetReplaced = false;

      if (anchor.leafElement && anchor.leafContentOffset !== null) {
        if (anchor.leafElement.isConnected) {
          targetElement = anchor.leafElement;
          targetBaseline = anchor.leafContentOffset;
        } else if (anchor.rowId !== null && anchor.leafIndex !== null) {
          const replacementLeaf = resolveAnchorElement(
            scrollArea,
            anchor.rowId,
            anchor.leafIndex,
            "none",
          );

          if (replacementLeaf) {
            anchor.leafElement = replacementLeaf;
            targetElement = replacementLeaf;
            targetBaseline = anchor.leafContentOffset;
            targetReplaced = true;
          }
        }
      }

      /** INVARIANT: fallback rows compare strictly against rowContentOffset, never leafContentOffset. */
      if (
        targetElement === null &&
        anchor.rowElement &&
        anchor.rowContentOffset !== null
      ) {
        if (anchor.rowElement.isConnected) {
          targetElement = anchor.rowElement;
          targetBaseline = anchor.rowContentOffset;
          targetEdge = "top";
        } else if (anchor.rowId !== null) {
          const replacementRow = resolveAnchorElement(
            scrollArea,
            anchor.rowId,
            null,
          );

          if (replacementRow) {
            anchor.rowElement = replacementRow;
            targetElement = replacementRow;
            targetBaseline = anchor.rowContentOffset;
            targetEdge = "top";
            targetReplaced = true;
          }
        }
      }

      if (
        targetElement === null &&
        anchor.rowId === null &&
        anchor.leafElement?.isConnected
      ) {
        targetElement = anchor.leafElement;
        targetBaseline = anchor.fallbackContentOffset;
      }

      if (targetElement === null || targetBaseline === null) {
        syncScrollMetrics(scrollArea);

        if (mode.kind === "reading") {
          mode.anchor = captureReadingAnchor(scrollArea);
        }

        return;
      }

      const drift =
        contentOffsetOf(scrollArea, targetElement, targetEdge) - targetBaseline;

      const maxPlausibleDrift =
        Math.abs(scrollHeightDelta) + Math.abs(clientHeightDelta) + 4;

      if (
        targetReplaced &&
        (!heightChanged || Math.abs(drift) > maxPlausibleDrift)
      ) {
        syncScrollMetrics(scrollArea);

        if (mode.kind === "reading") {
          mode.anchor = captureReadingAnchor(scrollArea);
        }

        return;
      }

      if (Math.abs(drift) >= 0.5 && (heightChanged || !targetReplaced)) {
        // INVARIANT: A shrinking range can already have moved the viewport partway.
        const previousTop = lastScrollTopRef.current;

        const top =
          heightChanged && clampedToEnd(scrollArea, previousTop)
            ? previousTop
            : scrollArea.scrollTop;

        writeScrollTop(top + drift);
      } else {
        syncScrollMetrics(scrollArea);
      }

      if (anchor.rowElement && !anchor.rowElement.isConnected && anchor.rowId) {
        anchor.rowElement = resolveAnchorElement(
          scrollArea,
          anchor.rowId,
          null,
        );
      }

      if (anchor.rowElement?.isConnected) {
        anchor.rowContentOffset = contentOffsetOf(
          scrollArea,
          anchor.rowElement,
          "top",
        );
      } else {
        anchor.rowElement = null;
        anchor.rowContentOffset = null;
      }

      if (anchor.leafElement?.isConnected) {
        const nextLeafOffset = contentOffsetOf(
          scrollArea,
          anchor.leafElement,
          anchor.edge,
        );

        anchor.leafContentOffset = nextLeafOffset;
        anchor.fallbackContentOffset = nextLeafOffset;
      } else {
        anchor.leafElement = null;
        anchor.leafIndex = null;
        anchor.leafContentOffset = null;
        anchor.fallbackContentOffset = anchor.rowContentOffset ?? 0;
      }
    },
    [captureReadingAnchor, syncScrollMetrics, writeScrollTop],
  );

  const applyPendingRestore = useCallback(() => {
    const scrollArea = scrollAreaRef.current;
    const mode = modeRef.current;

    if (!scrollArea || mode.kind !== "restoring") return;
    const { pending } = mode;

    if (window.performance.now() > pending.deadline) {
      attach();

      return;
    }

    if (scrollArea.clientHeight === 0) return;
    const { rowId, descendantIndex, offset } = pending.snapshot;
    const element = resolveAnchorElement(scrollArea, rowId, descendantIndex);

    if (!element) return;
    writeScrollTop(
      scrollTopForSnapshotOffset({
        scrollTop: scrollArea.scrollTop,
        elementTop: element.getBoundingClientRect().top,
        viewportTop: scrollArea.getBoundingClientRect().top,
        offset,
        maxScrollTop: maxScrollOffset(scrollArea),
      }),
    );

    if (isNearBottom(scrollArea)) {
      attach();

      return;
    }

    const rowElement = resolveAnchorElement(scrollArea, rowId, null);
    const leafElement = element === rowElement ? null : element;

    const rowContentOffset = rowElement
      ? contentOffsetOf(scrollArea, rowElement, "top")
      : null;

    const leafContentOffset = leafElement
      ? contentOffsetOf(scrollArea, leafElement, "top")
      : null;

    enterReadingMode({
      rowElement,
      rowId,
      rowContentOffset,
      leafElement,
      leafIndex: leafElement ? descendantIndex : null,
      leafContentOffset,
      edge: "top",
      fallbackContentOffset: leafContentOffset ?? rowContentOffset ?? 0,
    });
  }, [attach, enterReadingMode, writeScrollTop]);

  const handleLayoutChange = useCallback(
    (immediate = false) => {
      applyPendingRestore();
      const mode = modeRef.current;

      if (mode.kind === "following-bottom" || mode.kind === "restoring") {
        followToBottom(immediate);

        return;
      }

      keepAnchorInPlace("layout");
    },
    [applyPendingRestore, followToBottom, keepAnchorInPlace],
  );

  const readScrollSnapshot = useCallback((): TimelineScrollSnapshot | null => {
    const scrollArea = scrollAreaRef.current;
    const mode = modeRef.current;

    if (mode.kind === "restoring") {
      if (window.performance.now() <= mode.pending.deadline) {
        return mode.pending.snapshot;
      }

      modeRef.current = { kind: "following-bottom" };

      return BOTTOM_SCROLL_SNAPSHOT;
    }

    if (mode.kind === "following-bottom") return BOTTOM_SCROLL_SNAPSHOT;

    if (!scrollArea || scrollArea.clientHeight === 0) {
      const anchor = mode.anchor;
      const baseline = anchor ? readAnchorBaselineOffset(anchor) : null;

      return anchor?.rowId != null && anchor.edge === "top" && baseline !== null
        ? {
            kind: "anchor",
            rowId: anchor.rowId,
            descendantIndex: anchor.leafIndex,
            offset: Math.round(baseline - lastScrollTopRef.current),
          }
        : null;
    }

    const anchor = captureReadingAnchor(scrollArea);

    if (mode.kind === "reading") {
      mode.anchor = anchor;
    }

    const targetElement = anchor?.leafElement ?? anchor?.rowElement ?? null;

    return anchor?.rowId != null && targetElement
      ? anchorScrollSnapshot({
          rowId: anchor.rowId,
          descendantIndex: anchor.leafIndex,
          elementTop: targetElement.getBoundingClientRect().top,
          viewportTop: scrollArea.getBoundingClientRect().top,
        })
      : null;
  }, [captureReadingAnchor]);

  const handleScroll = useCallback(() => {
    const scrollArea = scrollAreaRef.current;

    if (!scrollArea) return;
    const scrollTop = scrollArea.scrollTop;
    const expected = expectedScrollTopRef.current;
    expectedScrollTopRef.current = null;
    const footerHeight = footerHeightRef.current;
    const footerResized = footerHeight !== lastFooterHeightRef.current;
    lastFooterHeightRef.current = footerHeight;

    if (expected !== null && Math.abs(scrollTop - expected) < 1) {
      lastScrollTopRef.current = scrollTop;
      syncScrollMetrics(scrollArea);

      return;
    }

    const heightChanged =
      Math.abs(scrollArea.scrollHeight - lastScrollHeightRef.current) >= 0.5 ||
      Math.abs(scrollArea.clientHeight - lastClientHeightRef.current) >= 0.5;

    if (
      heightChanged &&
      modeRef.current.kind === "reading" &&
      clampedToEnd(scrollArea, lastScrollTopRef.current)
    ) {
      // INVARIANT: A clamp before ResizeObserver must preserve the reading gap.
      keepAnchorInPlace("scroll");
      lastScrollTopRef.current = scrollArea.scrollTop;

      if (isNearBottom(scrollArea)) attach();

      return;
    }

    const movedUp = scrollTop < lastScrollTopRef.current - 0.5;
    lastScrollTopRef.current = scrollTop;
    const activeIntent = hasUserScrollIntent();

    if (modeRef.current.kind === "restoring" && activeIntent) {
      modeRef.current = { kind: "following-bottom" };
    }

    if (
      movedUp &&
      activeIntent &&
      heightChanged &&
      modeRef.current.kind === "following-bottom"
    ) {
      const inserted = measurePrepend(scrollArea);

      if (inserted > 0) writeScrollTop(scrollTop + inserted);
    }

    if (isNearBottom(scrollArea)) {
      attach();
      syncScrollMetrics(scrollArea);

      return;
    }

    const mode = modeRef.current;

    if (mode.kind === "reading" || mode.kind === "holding-layout") {
      if (activeIntent) {
        userMomentumUntilRef.current =
          window.performance.now() + USER_SCROLL_MOMENTUM_MS;
      }

      if (heightChanged) {
        keepAnchorInPlace("scroll");
      } else {
        syncScrollMetrics(scrollArea);
      }

      if (modeRef.current.kind === "reading") {
        modeRef.current.anchor = captureReadingAnchor(scrollArea);
      }

      return;
    }

    const unclaimedScroll =
      expected === null && !heightChanged && !footerResized;

    if (movedUp && (activeIntent || unclaimedScroll)) {
      userMomentumUntilRef.current =
        window.performance.now() + USER_SCROLL_MOMENTUM_MS;
      const anchor = captureReadingAnchor(scrollArea);

      // INVARIANT: Show Jump to latest in the first scrolled frame. Subsequent scrolls stay in reading mode.
      flushSync(() => enterReadingMode(anchor));
      syncScrollMetrics(scrollArea);

      return;
    }

    if (movedUp || footerResized || heightChanged) {
      followToBottom();
    }
  }, [
    attach,
    captureReadingAnchor,
    enterReadingMode,
    followToBottom,
    hasUserScrollIntent,
    keepAnchorInPlace,
    measurePrepend,
    syncScrollMetrics,
    writeScrollTop,
  ]);

  const scrollToBottom = useCallback(() => {
    const scrollArea = scrollAreaRef.current;
    attach();
    cancelFollow();

    if (scrollArea) {
      measurePrepend(scrollArea);
      const scrollHeight = scrollArea.scrollHeight;
      const clientHeight = scrollArea.clientHeight;
      writeScrollTop(Math.max(0, scrollHeight - clientHeight), {
        scrollHeight,
        clientHeight,
      });
    }
  }, [attach, cancelFollow, measurePrepend, writeScrollTop]);

  const scrollElementIntoView = useCallback(
    ({ element, options }: ScrollElementIntoViewArgs) => {
      const scrollArea = scrollAreaRef.current;
      enterReadingMode(null);
      element.scrollIntoView(options);

      if (scrollArea) {
        modeRef.current = {
          kind: "reading",
          anchor: captureReadingAnchor(scrollArea),
        };
        syncScrollMetrics(scrollArea);
        notifyToolbarScrollEdge(scrollArea);
      }
    },
    [captureReadingAnchor, enterReadingMode, syncScrollMetrics],
  );

  const scrollElementIntoViewClampedToMaxScroll = useCallback(
    ({ element }: ScrollElementIntoViewClampedToMaxScrollArgs) => {
      const scrollArea = scrollAreaRef.current;

      if (!scrollArea) {
        enterReadingMode(null);
        element.scrollIntoView({ block: "start", inline: "nearest" });

        return;
      }

      writeScrollTop(
        Math.min(
          maxScrollOffset(scrollArea),
          Math.max(0, contentOffsetOf(scrollArea, element, "top")),
        ),
      );

      if (isNearBottom(scrollArea)) {
        attach();

        return;
      }

      enterReadingMode(captureReadingAnchor(scrollArea));
    },
    [attach, captureReadingAnchor, enterReadingMode, writeScrollTop],
  );

  const holdContentPosition = useCallback(
    ({ edge, element, update }: HoldContentPositionArgs) => {
      const scrollArea = scrollAreaRef.current;

      if (!scrollArea) {
        update();

        return;
      }

      const edgeBefore = element.getBoundingClientRect()[edge];
      modeRef.current = { kind: "holding-layout", anchor: null };
      cancelFollow();
      setIsAtBottom(false);
      activeHoldsRef.current += 1;
      store.set(layoutAnimationInFlightCountAtom, (count) => count + 1);

      window.setTimeout(() => {
        store.set(layoutAnimationInFlightCountAtom, (count) =>
          Math.max(0, count - 1),
        );
        activeHoldsRef.current -= 1;

        if (
          activeHoldsRef.current > 0 ||
          modeRef.current.kind === "following-bottom"
        ) {
          return;
        }

        if (isNearBottom(scrollArea)) {
          attach();
          followToBottom();

          return;
        }

        enterReadingMode(captureReadingAnchor(scrollArea));
      }, CONTENT_POSITION_HOLD_MS);

      flushSync(update);

      if (!element.isConnected) {
        modeRef.current = {
          kind: "holding-layout",
          anchor: captureReadingAnchor(scrollArea),
        };
        syncScrollMetrics(scrollArea);

        return;
      }

      const drift = element.getBoundingClientRect()[edge] - edgeBefore;

      if (Math.abs(drift) >= 0.5) {
        writeScrollTop(scrollArea.scrollTop + drift);
      } else {
        syncScrollMetrics(scrollArea);
      }

      const offset = contentOffsetOf(scrollArea, element, edge);

      modeRef.current = {
        kind: "holding-layout",
        anchor: {
          rowElement: null,
          rowId: null,
          rowContentOffset: null,
          leafElement: element,
          leafIndex: null,
          leafContentOffset: null,
          edge,
          fallbackContentOffset: offset,
        },
      };
    },
    [
      attach,
      cancelFollow,
      captureReadingAnchor,
      enterReadingMode,
      followToBottom,
      setIsAtBottom,
      store,
      syncScrollMetrics,
      writeScrollTop,
    ],
  );

  const latestRef = useRef({
    applyPendingRestore,
    detach: () => enterReadingMode(null),
    handleLayoutChange,
    handleScroll,
    readScrollSnapshot,
    scrollToBottom,
  });

  useLayoutEffect(() => {
    latestRef.current = {
      applyPendingRestore,
      detach: () => enterReadingMode(null),
      handleLayoutChange,
      handleScroll,
      readScrollSnapshot,
      scrollToBottom,
    };
  });

  useLayoutEffect(() => {
    if (!viewState) {
      if (modeRef.current.kind === "following-bottom") {
        latestRef.current.scrollToBottom();
      }

      const scrollArea = scrollAreaRef.current;

      if (scrollArea && scrollArea.scrollTop > 0) {
        notifyToolbarScrollEdge(scrollArea);
      }

      return;
    }

    const snapshot = viewState.read();

    if (snapshot?.kind === "bottom") {
      latestRef.current.scrollToBottom();
    } else if (snapshot?.kind === "anchor") {
      modeRef.current = {
        kind: "restoring",
        pending: {
          snapshot,
          deadline: window.performance.now() + RESTORE_WAIT_MS,
        },
      };
      latestRef.current.applyPendingRestore();
    } else if (modeRef.current.kind === "following-bottom") {
      latestRef.current.scrollToBottom();
    }

    const scrollArea = scrollAreaRef.current;

    if (scrollArea && scrollArea.scrollTop > 0) {
      notifyToolbarScrollEdge(scrollArea);
    }

    return () => {
      const leaving = latestRef.current.readScrollSnapshot();

      if (modeRef.current.kind === "restoring") {
        modeRef.current = { kind: "following-bottom" };
      }

      if (leaving) viewState.write(leaving);
    };
  }, [viewState]);

  useEffect(() => {
    const scrollArea = scrollAreaRef.current;
    const scrollContent = scrollContentRef.current;

    if (!scrollArea || !scrollContent) return;

    const onScroll = () => latestRef.current.handleScroll();

    const onScrollToTop = (event: Event) => {
      event.preventDefault();

      if (maxScrollOffset(scrollArea) === 0) return;
      latestRef.current.detach();
      scrollArea.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? "instant" : "smooth",
      });
    };

    const markUserScrollIntent = () => {
      userScrollIntentUntilRef.current =
        window.performance.now() + USER_SCROLL_INTENT_MS;
    };

    const onWheel = (event: WheelEvent) => {
      if (isInNestedOutput(event.target)) return;

      if (event.deltaY < 0) markUserScrollIntent();
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!isInScrollFooter(event.target) && !isInNestedOutput(event.target))
        markUserScrollIntent();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.button === 0 &&
        !isInScrollFooter(event.target) &&
        !isInNestedOutput(event.target)
      ) {
        pointerScrollIntentRef.current = true;
      }
    };

    const onPointerEnd = () => {
      pointerScrollIntentRef.current = false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;

      if (
        !SCROLL_KEYS.has(event.key) ||
        isEditableKeyboardTarget(target) ||
        isInScrollFooter(target) ||
        isInNestedOutput(target) ||
        (target !== document.body &&
          !(target instanceof Node && scrollArea.contains(target)))
      ) {
        return;
      }

      markUserScrollIntent();
    };

    const onLayoutChange = (immediate = false) => {
      if (isAtBottomRef.current && hasPendingUpwardScroll()) {
        latestRef.current.handleScroll();

        return;
      }

      const inserted = measurePrepend(scrollArea);
      latestRef.current.handleLayoutChange(immediate || inserted > 0);
    };

    const footerElement = footerRef.current;

    if (footerElement) {
      footerHeightRef.current = footerElement.offsetHeight;
    }

    const timelineWidth = trackTimelineWidth(scrollArea, () => {
      if (modeRef.current.kind === "following-bottom") {
        onLayoutChange(true);
      }
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            for (const entry of entries) {
              if (entry.target === scrollArea) {
                timelineWidth.resize(entry.contentRect.width);
              }

              if (entry.target === footerElement) {
                footerHeightRef.current = footerElement.offsetHeight;
              }
            }

            if (scrollArea.clientHeight === 0) return;

            if (
              modeRef.current.kind === "following-bottom" &&
              scrollArea.scrollHeight === lastScrollHeightRef.current &&
              scrollArea.clientHeight === lastClientHeightRef.current &&
              footerHeightRef.current === lastFooterHeightRef.current &&
              isNearBottom(scrollArea)
            ) {
              return;
            }

            if (
              modeRef.current.kind === "following-bottom" &&
              (timelineWidth.active ||
                scrollArea.clientHeight !== lastClientHeightRef.current)
            ) {
              onLayoutChange(true);

              return;
            }

            onLayoutChange();
          });

    resizeObserver?.observe(scrollArea);
    resizeObserver?.observe(scrollContent);

    if (footerElement) resizeObserver?.observe(footerElement);
    lastScrollTopRef.current = scrollArea.scrollTop;
    syncScrollMetrics(scrollArea);
    scrollArea.addEventListener("scroll", onScroll, { passive: true });
    scrollArea.addEventListener("wheel", onWheel, { passive: true });
    scrollArea.addEventListener("touchmove", onTouchMove, { passive: true });
    scrollArea.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("blur", onPointerEnd);
    scrollArea.addEventListener("contextmenu", onPointerEnd);
    document.addEventListener("keydown", onKeyDown);
    scrollArea.addEventListener(PAGE_SCROLL_TO_TOP_EVENT, onScrollToTop);
    onLayoutChange();

    return () => {
      resizeObserver?.disconnect();
      timelineWidth.finish();
      scrollArea.removeEventListener("scroll", onScroll);
      scrollArea.removeEventListener("wheel", onWheel);
      scrollArea.removeEventListener("touchmove", onTouchMove);
      scrollArea.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("blur", onPointerEnd);
      scrollArea.removeEventListener("contextmenu", onPointerEnd);
      document.removeEventListener("keydown", onKeyDown);
      scrollArea.removeEventListener(PAGE_SCROLL_TO_TOP_EVENT, onScrollToTop);

      if (followFrameRef.current !== null) {
        window.cancelAnimationFrame(followFrameRef.current);
        followFrameRef.current = null;
      }
    };
  }, [hasPendingUpwardScroll, measurePrepend, syncScrollMetrics]);

  const bottomAnchorActionsValue = useMemo<LiveBottomAnchorActions>(
    () => ({
      getIsAtBottom: () => isAtBottomRef.current && !hasPendingUpwardScroll(),
      getScrollElement,
      initialRestoreRowId,
      scrollToBottom,
      scrollElementIntoView,
      scrollElementIntoViewClampedToMaxScroll,
      holdContentPosition,
    }),
    [
      getScrollElement,
      hasPendingUpwardScroll,
      initialRestoreRowId,
      scrollToBottom,
      scrollElementIntoView,
      scrollElementIntoViewClampedToMaxScroll,
      holdContentPosition,
    ],
  );

  const bottomAnchorContextValue = useMemo<BottomAnchorContextValue>(
    () => ({
      ...bottomAnchorActionsValue,
      isAtBottom,
    }),
    [bottomAnchorActionsValue, isAtBottom],
  );

  return (
    <BottomAnchorActionsContext.Provider value={bottomAnchorActionsValue}>
      <BottomAnchorContext.Provider value={bottomAnchorContextValue}>
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(auto,1fr)] overflow-hidden">
          <div
            ref={scrollAreaRef}
            data-page-scroll-viewport=""
            data-toolbar-scroll-edge=""
            style={{ overflowAnchor: "none" }}
            className={cn(
              "thread-scrollbar @container/page col-start-1 row-start-1 min-h-0 overflow-x-hidden overflow-y-auto",
              scrollAreaClassName,
            )}
          >
            <div
              ref={scrollContentRef}
              className="flex min-h-full min-w-0 flex-col"
            >
              <div
                data-page-content-column=""
                className={cn(
                  "mx-auto flex w-full min-w-0 flex-1 flex-col px-4 max-md:px-3 pb-4 pt-2",
                  maxWidthClassName,
                  contentClassName,
                )}
                style={PAGE_SHELL_CONTENT_STYLE}
              >
                {children}
              </div>
              {footer ? (
                <div
                  ref={footerRef}
                  data-scroll-footer=""
                  className="sticky bottom-0 z-20 shrink-0"
                >
                  {footer}
                </div>
              ) : null}
            </div>
          </div>
          {scrollOverlay ? (
            <div
              data-scroll-overlay=""
              className="pointer-events-none z-30 col-start-1 row-start-1 flex min-h-0 min-w-0 items-center justify-end px-3 py-3"
            >
              <div className="pointer-events-auto">{scrollOverlay}</div>
            </div>
          ) : null}
          {takeover ? (
            <div
              data-scroll-takeover=""
              className="relative z-40 col-start-1 row-start-1 min-h-0 min-w-0 empty:hidden"
            >
              {takeover}
            </div>
          ) : null}
        </div>
      </BottomAnchorContext.Provider>
    </BottomAnchorActionsContext.Provider>
  );
}
