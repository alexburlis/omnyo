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
import { useScrollFollow } from "./use-scroll-follow";
import { PAGE_SHELL_CONTENT_STYLE } from "./page-shell-content-style.js";
import { PAGE_SCROLL_TO_TOP_EVENT } from "@/lib/page-scroll-to-top";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { layoutAnimationInFlightCountAtom } from "./layoutAnimationAtoms.js";
import {
  anchorScrollSnapshot,
  findFirstVisibleRow,
  invalidateTimelineViewportTopInset,
  BOTTOM_SCROLL_SNAPSHOT,
  READING_ANCHOR_SELECTOR,
  resolveAnchorElement,
  scrollTopForSnapshotOffset,
  TIMELINE_ROW_ID_SELECTOR,
  timelineViewportTop,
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
  syncLayout?: () => void;
  isTouchScrollInFlight?: () => boolean;
  waitUntilScrollIdle?: (signal?: AbortSignal) => Promise<void>;
};

interface BottomAnchoredScrollBodyProps {
  children: ReactNode;
  footer: ReactNode;
  topOverlay?: ReactNode;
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

interface FallbackRowAnchor {
  rowElement: HTMLElement;
  rowId: string;
  rowContentOffset: number;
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
  backups: FallbackRowAnchor[];
}

interface PendingAnchorGuard {
  beforeTop: number;
  targetTop: number;
  drift: number;
  expiresAt: number;
  corrections: number;
}

type TouchScrollPhase =
  | { kind: "idle" }
  | { kind: "touching"; moved: boolean; lastScrollAt: number }
  | { kind: "decelerating"; timerId: number };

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

const BACKUP_ROW_ANCHOR_LIMIT = 6;

const BACKUP_CONVERSATION_SCAN_LIMIT = 40;

const FIRST_ROW_TRACK_LIMIT = 4;

const TOUCH_DECELERATION_QUIET_MS = 140;

const TOUCH_STATIONARY_RELEASE_QUIET_MS = 60;

const TOUCH_STATIONARY_THRESHOLD_MS = 80;

const ANCHOR_GUARD_MIN_DRIFT_PX = 120;

const ANCHOR_GUARD_WINDOW_MS = 250;

const ANCHOR_GUARD_CORRECTION_WINDOW_MS = 200;

const ANCHOR_GUARD_MAX_CORRECTIONS = 6;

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

export function readIsTouchScrollInFlight(
  anchor: LiveBottomAnchorActions | BottomAnchorContextValue,
): boolean {
  return "isTouchScrollInFlight" in anchor && anchor.isTouchScrollInFlight
    ? anchor.isTouchScrollInFlight()
    : false;
}

export function waitForTimelineScrollIdle(
  anchor: LiveBottomAnchorActions | BottomAnchorContextValue,
  signal?: AbortSignal,
): Promise<void> {
  return "waitUntilScrollIdle" in anchor && anchor.waitUntilScrollIdle
    ? anchor.waitUntilScrollIdle(signal)
    : Promise.resolve();
}

export function syncBottomAnchoredLayout(
  anchor: LiveBottomAnchorActions | BottomAnchorContextValue,
): void {
  if ("syncLayout" in anchor && anchor.syncLayout) anchor.syncLayout();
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

function isConversationRowElement(element: HTMLElement): boolean {
  const kind = element.dataset.timelineRowKind;

  return kind === "user" || kind === "assistant";
}

function captureBackupRowAnchors(
  firstRow: HTMLElement,
  viewportTop: number,
  scrollTop: number,
): FallbackRowAnchor[] {
  const backups: FallbackRowAnchor[] = [];
  let hasConversationAnchor = isConversationRowElement(firstRow);
  let sibling = firstRow.nextElementSibling;
  let extraScanned = 0;

  while (sibling !== null) {
    if (
      sibling instanceof HTMLElement &&
      sibling.hasAttribute("data-timeline-row-id")
    ) {
      const rowId = sibling.dataset.timelineRowId;

      if (rowId) {
        const isConversation = isConversationRowElement(sibling);

        if (backups.length < BACKUP_ROW_ANCHOR_LIMIT) {
          backups.push({
            rowElement: sibling,
            rowId,
            rowContentOffset:
              sibling.getBoundingClientRect().top - viewportTop + scrollTop,
          });

          if (isConversation) hasConversationAnchor = true;
        } else if (isConversation) {
          backups.push({
            rowElement: sibling,
            rowId,
            rowContentOffset:
              sibling.getBoundingClientRect().top - viewportTop + scrollTop,
          });
          break;
        }
      }
    }

    if (backups.length >= BACKUP_ROW_ANCHOR_LIMIT) {
      if (
        hasConversationAnchor ||
        extraScanned >= BACKUP_CONVERSATION_SCAN_LIMIT
      ) {
        break;
      }

      extraScanned += 1;
    }

    sibling = sibling.nextElementSibling;
  }

  return backups;
}

function contentOffsetOf(
  viewportTop: number,
  scrollTop: number,
  element: HTMLElement,
  edge: "top" | "bottom",
): number {
  return element.getBoundingClientRect()[edge] - viewportTop + scrollTop;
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
  topOverlay,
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

  const containerRef = useRef<HTMLDivElement>(null);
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
  const touchScrollPhaseRef = useRef<TouchScrollPhase>({ kind: "idle" });
  const scrollIdleWaitersRef = useRef<Set<() => void>>(new Set());
  const pendingAnchorGuardRef = useRef<PendingAnchorGuard | null>(null);
  const wheelDeltaSinceGuardRef = useRef(0);
  const momentumBrakeFrameRef = useRef<number | null>(null);
  const readingAnchorTimerRef = useRef<number | null>(null);
  const readingAnchorDirtyRef = useRef(false);
  const syncLayoutCallbackRef = useRef<(() => void) | null>(null);
  const { startFollow, cancelFollow, isFollowing } = useScrollFollow();
  const activeHoldsRef = useRef(0);
  const isAtBottomRef = useRef(true);
  const [isAtBottom, setIsAtBottomState] = useState(true);

  const clearAnchorGuard = useCallback(() => {
    pendingAnchorGuardRef.current = null;
    wheelDeltaSinceGuardRef.current = 0;
  }, []);

  const armAnchorGuard = useCallback(
    (beforeTop: number, targetTop: number, drift: number) => {
      const now = window.performance.now();
      const existing = pendingAnchorGuardRef.current;

      if (existing && now <= existing.expiresAt) {
        existing.targetTop = targetTop;
        existing.drift += drift;
        existing.expiresAt = now + ANCHOR_GUARD_WINDOW_MS;
      } else {
        pendingAnchorGuardRef.current = {
          beforeTop,
          targetTop,
          drift,
          expiresAt: now + ANCHOR_GUARD_WINDOW_MS,
          corrections: 0,
        };
      }

      wheelDeltaSinceGuardRef.current = 0;
    },
    [],
  );

  const settleTouchScrollToIdle = useCallback(() => {
    const phase = touchScrollPhaseRef.current;

    if (phase.kind === "decelerating") {
      window.clearTimeout(phase.timerId);
    }

    touchScrollPhaseRef.current = { kind: "idle" };

    if (scrollIdleWaitersRef.current.size === 0) return;
    const waiters = Array.from(scrollIdleWaitersRef.current);
    scrollIdleWaitersRef.current.clear();

    for (const waiter of waiters) waiter();
  }, []);

  const scheduleDecelerationQuiet = useCallback(
    (delayMs: number) => {
      const phase = touchScrollPhaseRef.current;

      if (phase.kind === "decelerating") {
        window.clearTimeout(phase.timerId);
      }

      const timerId = window.setTimeout(settleTouchScrollToIdle, delayMs);
      touchScrollPhaseRef.current = { kind: "decelerating", timerId };
    },
    [settleTouchScrollToIdle],
  );

  const isTouchScrollInFlight = useCallback(
    () => touchScrollPhaseRef.current.kind !== "idle",
    [],
  );

  const waitUntilScrollIdle = useCallback((signal?: AbortSignal) => {
    if (signal?.aborted || touchScrollPhaseRef.current.kind === "idle") {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const finish = () => {
        scrollIdleWaitersRef.current.delete(finish);
        signal?.removeEventListener("abort", finish);
        resolve();
      };

      scrollIdleWaitersRef.current.add(finish);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }, []);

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

      const maxScroll = Math.max(0, scrollHeight - clientHeight);
      const clampedTarget = Math.min(Math.max(0, top), maxScroll);
      scrollArea.scrollTop = clampedTarget;
      lastScrollTopRef.current = clampedTarget;
      expectedScrollTopRef.current =
        Math.abs(clampedTarget - previous) >= 0.5 ? clampedTarget : null;

      if (Math.abs(clampedTarget - previous) < 0.5) return false;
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

  const firstRowsRef = useRef<{ element: HTMLElement; top: number }[]>([]);

  const measurePrepend = useCallback((area: HTMLElement) => {
    const previous = firstRowsRef.current;

    const element = area.querySelector<HTMLElement>(
      TOP_LEVEL_TIMELINE_ROW_SELECTOR,
    );

    if (previous[0]?.element === element) return 0;

    const viewportTop = timelineViewportTop(area);
    const scrollTop = area.scrollTop;

    const survivor = previous.find((entry) => entry.element.isConnected);

    // INVARIANT: Total height can include simultaneous growth below the reader.
    const inserted = survivor
      ? survivor.element.getBoundingClientRect().top -
        viewportTop +
        scrollTop -
        survivor.top
      : 0;

    const nextRows: { element: HTMLElement; top: number }[] = [];
    let current: Element | null = element;

    while (current !== null && nextRows.length < FIRST_ROW_TRACK_LIMIT) {
      if (
        current instanceof HTMLElement &&
        current.hasAttribute("data-timeline-row-id")
      ) {
        nextRows.push({
          element: current,
          top: current.getBoundingClientRect().top - viewportTop + scrollTop,
        });
      }

      current = current.nextElementSibling;
    }

    firstRowsRef.current = nextRows;

    return inserted;
  }, []);

  const captureReadingAnchor = useCallback(
    (scrollArea: HTMLElement): ReadingAnchor | null => {
      const viewportTop = timelineViewportTop(scrollArea);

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
        backups: captureBackupRowAnchors(row.element, viewportTop, scrollTop),
      };
    },
    [],
  );

  const clearReadingAnchorRefresh = useCallback(() => {
    readingAnchorDirtyRef.current = false;

    if (readingAnchorTimerRef.current !== null) {
      window.clearTimeout(readingAnchorTimerRef.current);
      readingAnchorTimerRef.current = null;
    }
  }, []);

  const refreshReadingAnchor = useCallback(
    (scrollArea: HTMLElement) => {
      clearReadingAnchorRefresh();

      if (modeRef.current.kind === "reading") {
        modeRef.current.anchor = captureReadingAnchor(scrollArea);
      }
    },
    [captureReadingAnchor, clearReadingAnchorRefresh],
  );

  const scheduleReadingAnchorRefresh = useCallback(
    (scrollArea: HTMLElement) => {
      readingAnchorDirtyRef.current = true;

      if (readingAnchorTimerRef.current !== null) {
        window.clearTimeout(readingAnchorTimerRef.current);
      }

      readingAnchorTimerRef.current = window.setTimeout(() => {
        readingAnchorTimerRef.current = null;

        if (!readingAnchorDirtyRef.current) return;
        readingAnchorDirtyRef.current = false;

        if (modeRef.current.kind === "reading") {
          modeRef.current.anchor = captureReadingAnchor(scrollArea);
        }
      }, 100);
    },
    [captureReadingAnchor],
  );

  const attach = useCallback(() => {
    clearAnchorGuard();
    clearReadingAnchorRefresh();

    if (modeRef.current.kind !== "following-bottom") {
      userMomentumUntilRef.current = 0;
      userScrollIntentUntilRef.current = 0;
    }

    modeRef.current = { kind: "following-bottom" };
    setIsAtBottom(true);
  }, [clearAnchorGuard, clearReadingAnchorRefresh, setIsAtBottom]);

  const enterReadingMode = useCallback(
    (anchor: ReadingAnchor | null) => {
      clearReadingAnchorRefresh();
      modeRef.current = { kind: "reading", anchor };
      cancelFollow();
      setIsAtBottom(false);
    },
    [cancelFollow, clearReadingAnchorRefresh, setIsAtBottom],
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
        (animateFollowLatest || isFollowing()) &&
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

      const metrics = { scrollHeight, clientHeight };
      startFollow(
        scrollArea,
        () => {
          const currentMode = modeRef.current;

          if (
            (currentMode.kind !== "following-bottom" &&
              currentMode.kind !== "restoring") ||
            hasPendingUpwardScroll()
          ) {
            return null;
          }

          metrics.scrollHeight = scrollArea.scrollHeight;
          metrics.clientHeight = scrollArea.clientHeight;

          return Math.max(0, metrics.scrollHeight - metrics.clientHeight);
        },
        (top) => writeScrollTop(top, metrics),
      );
    },
    [
      animateFollowLatest,
      cancelFollow,
      isFollowing,
      hasPendingUpwardScroll,
      startFollow,
      writeScrollTop,
    ],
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
      let usedBackup = false;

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

      if (targetElement === null && anchor.backups.length > 0) {
        for (const backup of anchor.backups) {
          const candidate = backup.rowElement.isConnected
            ? backup.rowElement
            : resolveAnchorElement(scrollArea, backup.rowId, null);

          if (!candidate) continue;
          targetElement = candidate;
          targetBaseline = backup.rowContentOffset;
          targetEdge = "top";
          targetReplaced = !backup.rowElement.isConnected;
          usedBackup = true;
          break;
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

      const viewportTop = timelineViewportTop(scrollArea);
      const scrollTop = scrollArea.scrollTop;

      const drift =
        contentOffsetOf(viewportTop, scrollTop, targetElement, targetEdge) -
        targetBaseline;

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

      if (Math.abs(drift) < 0.5 && !targetReplaced && !usedBackup) {
        syncScrollMetrics(scrollArea);

        return;
      }

      let currentScrollTop = scrollTop;

      if (Math.abs(drift) >= 0.5 && (heightChanged || !targetReplaced)) {
        // INVARIANT: A shrinking range can already have moved the viewport partway.
        const previousTop = lastScrollTopRef.current;

        const top =
          heightChanged && clampedToEnd(scrollArea, previousTop)
            ? previousTop
            : scrollTop;

        if (
          writeScrollTop(top + drift) &&
          drift >= ANCHOR_GUARD_MIN_DRIFT_PX &&
          lastScrollTopRef.current > top + 0.5
        ) {
          armAnchorGuard(
            top,
            lastScrollTopRef.current,
            lastScrollTopRef.current - top,
          );
        }

        currentScrollTop = lastScrollTopRef.current;
      } else {
        syncScrollMetrics(scrollArea);
      }

      if (usedBackup && mode.kind === "reading") {
        mode.anchor = captureReadingAnchor(scrollArea);

        return;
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
          viewportTop,
          currentScrollTop,
          anchor.rowElement,
          "top",
        );
      } else {
        anchor.rowElement = null;
        anchor.rowContentOffset = null;
      }

      if (anchor.leafElement?.isConnected) {
        const nextLeafOffset = contentOffsetOf(
          viewportTop,
          currentScrollTop,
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

      if (anchor.backups.length > 0) {
        const nextBackups: FallbackRowAnchor[] = [];

        for (const backup of anchor.backups) {
          const el = backup.rowElement.isConnected
            ? backup.rowElement
            : resolveAnchorElement(scrollArea, backup.rowId, null);

          if (!el) continue;
          nextBackups.push({
            rowElement: el,
            rowId: backup.rowId,
            rowContentOffset: contentOffsetOf(
              viewportTop,
              currentScrollTop,
              el,
              "top",
            ),
          });
        }

        anchor.backups = nextBackups;
      }
    },
    [armAnchorGuard, captureReadingAnchor, syncScrollMetrics, writeScrollTop],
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
        viewportTop: timelineViewportTop(scrollArea),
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
    const viewportTop = timelineViewportTop(scrollArea);
    const scrollTop = scrollArea.scrollTop;

    const rowContentOffset = rowElement
      ? contentOffsetOf(viewportTop, scrollTop, rowElement, "top")
      : null;

    const leafContentOffset = leafElement
      ? contentOffsetOf(viewportTop, scrollTop, leafElement, "top")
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
      backups: rowElement
        ? captureBackupRowAnchors(rowElement, viewportTop, scrollTop)
        : [],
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
          viewportTop: timelineViewportTop(scrollArea),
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

    const heightChanged =
      Math.abs(scrollArea.scrollHeight - lastScrollHeightRef.current) >= 0.5 ||
      Math.abs(scrollArea.clientHeight - lastClientHeightRef.current) >= 0.5;

    if (expected !== null && Math.abs(scrollTop - expected) < 1) {
      lastScrollTopRef.current = scrollTop;

      if (heightChanged) {
        const mode = modeRef.current;

        if (mode.kind === "reading" || mode.kind === "holding-layout") {
          keepAnchorInPlace("scroll");
        } else if (
          mode.kind === "following-bottom" ||
          mode.kind === "restoring"
        ) {
          followToBottom();
        }
      } else {
        syncScrollMetrics(scrollArea);
      }

      return;
    }

    const touchPhase = touchScrollPhaseRef.current;

    if (touchPhase.kind === "touching") {
      touchPhase.moved = true;
      touchPhase.lastScrollAt = window.performance.now();
    } else if (touchPhase.kind === "decelerating") {
      scheduleDecelerationQuiet(TOUCH_DECELERATION_QUIET_MS);
    }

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

    const guard = pendingAnchorGuardRef.current;

    if (
      guard !== null &&
      (modeRef.current.kind === "reading" ||
        modeRef.current.kind === "holding-layout")
    ) {
      const now = window.performance.now();

      if (now > guard.expiresAt) {
        clearAnchorGuard();
      } else if (
        scrollTop <= guard.beforeTop + 4 &&
        guard.targetTop - scrollTop - wheelDeltaSinceGuardRef.current >=
          guard.drift * 0.75 &&
        guard.corrections < ANCHOR_GUARD_MAX_CORRECTIONS
      ) {
        const restoredTop = Math.min(
          maxScrollOffset(scrollArea),
          Math.max(0, scrollTop + guard.drift),
        );

        writeScrollTop(restoredTop);
        guard.beforeTop = scrollTop;
        guard.targetTop = scrollArea.scrollTop;
        guard.corrections += 1;
        guard.expiresAt = now + ANCHOR_GUARD_CORRECTION_WINDOW_MS;

        if (guard.corrections >= 2) {
          scrollArea.style.overflowY = "hidden";
          scrollArea.scrollTop = guard.targetTop;

          if (momentumBrakeFrameRef.current !== null) {
            window.cancelAnimationFrame(momentumBrakeFrameRef.current);
          }

          momentumBrakeFrameRef.current = window.requestAnimationFrame(() => {
            momentumBrakeFrameRef.current = null;
            scrollArea.style.overflowY = "";
          });
        }

        return;
      } else if (Math.abs(scrollTop - guard.targetTop) < guard.drift * 0.5) {
        clearAnchorGuard();
      }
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
        refreshReadingAnchor(scrollArea);
      } else {
        syncScrollMetrics(scrollArea);

        if (modeRef.current.kind === "reading") {
          scheduleReadingAnchorRefresh(scrollArea);
        }
      }

      return;
    }

    const unclaimedScroll =
      expected === null && !heightChanged && !footerResized;

    if (movedUp && (activeIntent || unclaimedScroll)) {
      userMomentumUntilRef.current =
        window.performance.now() + USER_SCROLL_MOMENTUM_MS;
      const anchor = captureReadingAnchor(scrollArea);

      enterReadingMode(anchor);
      syncScrollMetrics(scrollArea);

      return;
    }

    if (movedUp || footerResized || heightChanged) {
      followToBottom();
    }
  }, [
    attach,
    captureReadingAnchor,
    clearAnchorGuard,
    enterReadingMode,
    followToBottom,
    hasUserScrollIntent,
    keepAnchorInPlace,
    measurePrepend,
    refreshReadingAnchor,
    scheduleDecelerationQuiet,
    scheduleReadingAnchorRefresh,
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

      if (scrollHeight > clientHeight) hasOpenedAtBottomRef.current = true;
      writeScrollTop(Math.max(0, scrollHeight - clientHeight), {
        scrollHeight,
        clientHeight,
      });
    }
  }, [attach, cancelFollow, measurePrepend, writeScrollTop]);

  const scrollElementIntoView = useCallback(
    ({ element, options }: ScrollElementIntoViewArgs) => {
      clearAnchorGuard();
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
    [
      captureReadingAnchor,
      clearAnchorGuard,
      enterReadingMode,
      syncScrollMetrics,
    ],
  );

  const scrollElementIntoViewClampedToMaxScroll = useCallback(
    ({ element }: ScrollElementIntoViewClampedToMaxScrollArgs) => {
      clearAnchorGuard();
      const scrollArea = scrollAreaRef.current;

      if (!scrollArea) {
        enterReadingMode(null);
        element.scrollIntoView({ block: "start", inline: "nearest" });

        return;
      }

      writeScrollTop(
        Math.min(
          maxScrollOffset(scrollArea),
          Math.max(
            0,
            contentOffsetOf(
              timelineViewportTop(scrollArea),
              scrollArea.scrollTop,
              element,
              "top",
            ),
          ),
        ),
      );

      if (isNearBottom(scrollArea)) {
        attach();

        return;
      }

      enterReadingMode(captureReadingAnchor(scrollArea));
    },
    [
      attach,
      captureReadingAnchor,
      clearAnchorGuard,
      enterReadingMode,
      writeScrollTop,
    ],
  );

  const holdContentPosition = useCallback(
    ({ edge, element, update }: HoldContentPositionArgs) => {
      const scrollArea = scrollAreaRef.current;

      if (!scrollArea) {
        update();

        return;
      }

      const edgeBefore = element.getBoundingClientRect()[edge];
      const fallbackAnchor = captureReadingAnchor(scrollArea);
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
        let resolved: { element: HTMLElement; baseline: number } | null = null;

        if (fallbackAnchor) {
          const primary =
            fallbackAnchor.rowElement &&
            fallbackAnchor.rowContentOffset !== null
              ? fallbackAnchor.rowElement.isConnected
                ? fallbackAnchor.rowElement
                : fallbackAnchor.rowId
                  ? resolveAnchorElement(scrollArea, fallbackAnchor.rowId, null)
                  : null
              : null;

          if (primary && fallbackAnchor.rowContentOffset !== null) {
            resolved = {
              element: primary,
              baseline: fallbackAnchor.rowContentOffset,
            };
          } else {
            for (const backup of fallbackAnchor.backups) {
              const candidate = backup.rowElement.isConnected
                ? backup.rowElement
                : resolveAnchorElement(scrollArea, backup.rowId, null);

              if (!candidate) continue;
              resolved = {
                element: candidate,
                baseline: backup.rowContentOffset,
              };
              break;
            }
          }
        }

        if (resolved) {
          const beforeTop = scrollArea.scrollTop;

          const drift =
            contentOffsetOf(
              timelineViewportTop(scrollArea),
              beforeTop,
              resolved.element,
              "top",
            ) - resolved.baseline;

          if (Math.abs(drift) >= 0.5) {
            if (
              writeScrollTop(beforeTop + drift) &&
              drift >= ANCHOR_GUARD_MIN_DRIFT_PX &&
              scrollArea.scrollTop > beforeTop + 0.5
            ) {
              armAnchorGuard(
                beforeTop,
                scrollArea.scrollTop,
                scrollArea.scrollTop - beforeTop,
              );
            }
          } else {
            syncScrollMetrics(scrollArea);
          }
        } else {
          syncScrollMetrics(scrollArea);
        }

        modeRef.current = {
          kind: "holding-layout",
          anchor: captureReadingAnchor(scrollArea),
        };

        return;
      }

      const beforeTop = scrollArea.scrollTop;
      const drift = element.getBoundingClientRect()[edge] - edgeBefore;

      if (Math.abs(drift) >= 0.5) {
        if (
          writeScrollTop(beforeTop + drift) &&
          drift >= ANCHOR_GUARD_MIN_DRIFT_PX &&
          scrollArea.scrollTop > beforeTop + 0.5
        ) {
          armAnchorGuard(
            beforeTop,
            scrollArea.scrollTop,
            scrollArea.scrollTop - beforeTop,
          );
        }
      } else {
        syncScrollMetrics(scrollArea);
      }

      const viewportTop = timelineViewportTop(scrollArea);
      const scrollTop = scrollArea.scrollTop;

      const offset =
        element.getBoundingClientRect()[edge] - viewportTop + scrollTop;

      const isRowElement =
        edge === "top" && element.hasAttribute("data-timeline-row-id");

      modeRef.current = {
        kind: "holding-layout",
        anchor: {
          rowElement: isRowElement ? element : null,
          rowId: isRowElement ? (element.dataset.timelineRowId ?? null) : null,
          rowContentOffset: isRowElement
            ? element.getBoundingClientRect().top - viewportTop + scrollTop
            : null,
          leafElement: element,
          leafIndex: null,
          leafContentOffset: null,
          edge,
          fallbackContentOffset: offset,
          backups:
            edge === "top"
              ? captureBackupRowAnchors(element, viewportTop, scrollTop)
              : [],
        },
      };
    },
    [
      armAnchorGuard,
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
    const container = containerRef.current;
    const scrollArea = scrollAreaRef.current;
    const scrollContent = scrollContentRef.current;

    if (!container || !scrollArea || !scrollContent) return;

    const onScroll = (event: Event) => {
      if (event.target !== scrollArea) return;
      latestRef.current.handleScroll();
    };

    const onScrollToTop = (event: Event) => {
      event.preventDefault();
      clearAnchorGuard();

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

      if (event.deltaY < 0) {
        markUserScrollIntent();

        if (pendingAnchorGuardRef.current !== null) {
          wheelDeltaSinceGuardRef.current += Math.max(
            120,
            Math.abs(event.deltaY) * 1.5,
          );
        }
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      if (isInScrollFooter(event.target) || isInNestedOutput(event.target)) {
        return;
      }

      const phase = touchScrollPhaseRef.current;

      if (phase.kind === "decelerating") {
        window.clearTimeout(phase.timerId);
      }

      touchScrollPhaseRef.current = {
        kind: "touching",
        moved: false,
        lastScrollAt: 0,
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!isInScrollFooter(event.target) && !isInNestedOutput(event.target))
        markUserScrollIntent();
    };

    const onTouchEnd = (event: TouchEvent) => {
      const phase = touchScrollPhaseRef.current;

      if (phase.kind !== "touching") return;

      if ((event.touches?.length ?? 0) > 0) return;

      if (!phase.moved) {
        settleTouchScrollToIdle();

        return;
      }

      const quietMs =
        window.performance.now() - phase.lastScrollAt >
        TOUCH_STATIONARY_THRESHOLD_MS
          ? TOUCH_STATIONARY_RELEASE_QUIET_MS
          : TOUCH_DECELERATION_QUIET_MS;

      scheduleDecelerationQuiet(quietMs);
    };

    const onScrollEnd = () => {
      if (touchScrollPhaseRef.current.kind === "decelerating") {
        settleTouchScrollToIdle();
      }

      if (readingAnchorDirtyRef.current) {
        refreshReadingAnchor(scrollArea);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (
        event.button === 0 &&
        !isInScrollFooter(event.target) &&
        !isInNestedOutput(event.target)
      ) {
        pointerScrollIntentRef.current = true;

        if (
          pendingAnchorGuardRef.current !== null &&
          scrollArea.clientWidth > 0 &&
          event.clientX >=
            scrollArea.getBoundingClientRect().left + scrollArea.clientWidth
        ) {
          clearAnchorGuard();
        }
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

      clearAnchorGuard();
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

    syncLayoutCallbackRef.current = () => {
      if (scrollArea.clientHeight === 0) return;
      onLayoutChange();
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
                invalidateTimelineViewportTopInset(scrollArea);
                timelineWidth.resize(entry.contentRect.width);
              }

              if (entry.target === footerElement) {
                const observedHeight =
                  entry.borderBoxSize?.[0]?.blockSize ??
                  entry.contentRect?.height;

                footerHeightRef.current =
                  observedHeight !== undefined && observedHeight > 0
                    ? observedHeight
                    : footerElement.offsetHeight;
              }
            }

            if (scrollArea.clientHeight === 0) return;

            const dimensionsUnchanged =
              scrollArea.scrollHeight === lastScrollHeightRef.current &&
              scrollArea.clientHeight === lastClientHeightRef.current &&
              footerHeightRef.current === lastFooterHeightRef.current;

            if (
              dimensionsUnchanged &&
              (modeRef.current.kind === "reading" ||
                (modeRef.current.kind === "following-bottom" &&
                  isNearBottom(scrollArea)))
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
    container.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    scrollArea.addEventListener("scrollend", onScrollEnd, { passive: true });
    scrollArea.addEventListener("wheel", onWheel, { passive: true });
    scrollArea.addEventListener("touchstart", onTouchStart, { passive: true });
    scrollArea.addEventListener("touchmove", onTouchMove, { passive: true });
    scrollArea.addEventListener("touchend", onTouchEnd, { passive: true });
    scrollArea.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    scrollArea.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("blur", onPointerEnd);
    scrollArea.addEventListener("contextmenu", onPointerEnd);
    document.addEventListener("keydown", onKeyDown);
    scrollArea.addEventListener(PAGE_SCROLL_TO_TOP_EVENT, onScrollToTop);
    onLayoutChange();

    return () => {
      syncLayoutCallbackRef.current = null;
      resizeObserver?.disconnect();
      timelineWidth.finish();
      container.removeEventListener("scroll", onScroll, true);
      scrollArea.removeEventListener("scrollend", onScrollEnd);
      scrollArea.removeEventListener("wheel", onWheel);
      scrollArea.removeEventListener("touchstart", onTouchStart);
      scrollArea.removeEventListener("touchmove", onTouchMove);
      scrollArea.removeEventListener("touchend", onTouchEnd);
      scrollArea.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      scrollArea.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("blur", onPointerEnd);
      scrollArea.removeEventListener("contextmenu", onPointerEnd);
      document.removeEventListener("keydown", onKeyDown);
      scrollArea.removeEventListener(PAGE_SCROLL_TO_TOP_EVENT, onScrollToTop);

      if (momentumBrakeFrameRef.current !== null) {
        window.cancelAnimationFrame(momentumBrakeFrameRef.current);
        momentumBrakeFrameRef.current = null;
        scrollArea.style.overflowY = "";
      }

      clearAnchorGuard();
      clearReadingAnchorRefresh();
      settleTouchScrollToIdle();
    };
  }, [
    clearAnchorGuard,
    clearReadingAnchorRefresh,
    hasPendingUpwardScroll,
    measurePrepend,
    refreshReadingAnchor,
    scheduleDecelerationQuiet,
    settleTouchScrollToIdle,
    syncScrollMetrics,
  ]);

  const bottomAnchorActionsValue = useMemo<LiveBottomAnchorActions>(
    () => ({
      getIsAtBottom: () => isAtBottomRef.current && !hasPendingUpwardScroll(),
      syncLayout: () => syncLayoutCallbackRef.current?.(),
      isTouchScrollInFlight,
      waitUntilScrollIdle,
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
      isTouchScrollInFlight,
      waitUntilScrollIdle,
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
        <div
          ref={containerRef}
          data-bottom-anchored-scroll=""
          className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(auto,1fr)] overflow-hidden"
        >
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
          {topOverlay}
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
