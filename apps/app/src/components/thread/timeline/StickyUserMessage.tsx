import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isHumanThreadInput,
  type ThreadTimelineViewRow,
} from "@omnyo/thread-view";
import { useBottomAnchoredScroll } from "@/components/ui/bottom-anchored-scroll-body.js";
import { OverflowFade } from "@/components/ui/overflow-fade.js";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CompactMessagePreview } from "./CompactMessagePreview.js";
import { useThreadTitleDisplayText } from "../ThreadTitleMentions.js";
import { revealTimelineRow } from "./reveal-timeline-row.js";

const STICKY_USER_MESSAGE_ESTIMATED_HEIGHT_PX = 32;

const STICKY_USER_MESSAGE_USER_SCROLL_MS = 300;

const USER_SCROLL_EVENT_TYPES = [
  "wheel",
  "touchmove",
  "keydown",
  "pointerdown",
] as const;

export interface StickyUserMessageCandidate {
  id: string;
  label: string;
}

export function buildStickyUserMessageIndex(
  rows: readonly ThreadTimelineViewRow[],
): ReadonlyMap<string, StickyUserMessageCandidate | null> {
  const index = new Map<string, StickyUserMessageCandidate | null>();
  let latestUserMessage: StickyUserMessageCandidate | null = null;

  for (const row of rows) {
    if (
      row.kind === "conversation" &&
      row.role === "user" &&
      isHumanThreadInput(row)
    ) {
      latestUserMessage = { id: row.id, label: toStickyLabel(row) };
      index.set(row.id, null);
      continue;
    }

    index.set(row.id, latestUserMessage);
  }

  return index;
}

function toStickyLabel(
  row: Extract<ThreadTimelineViewRow, { kind: "conversation" }>,
): string {
  const label = row.text.replace(/\s+/g, " ").trim();

  return label || "Sent attachments";
}

function findTopLevelRowElements(list: HTMLElement): HTMLElement[] {
  const direct: HTMLElement[] = [];

  for (const child of list.children) {
    if (
      child instanceof HTMLElement &&
      child.hasAttribute("data-timeline-row-id")
    ) {
      direct.push(child);
    }
  }

  if (direct.length > 0) return direct;

  return Array.from(
    list.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
  ).filter((row) => row.closest("[data-timeline-row-list]") === list);
}

export function findRowCrossingTop(
  rows: readonly HTMLElement[],
  viewportTop: number,
): string | null {
  let low = 0;
  let high = rows.length - 1;
  let crossing: HTMLElement | null = null;

  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const row = rows[middle];

    if (!row) break;

    if (row.getBoundingClientRect().bottom <= viewportTop) {
      low = middle + 1;
    } else {
      crossing = row;
      high = middle - 1;
    }
  }

  return crossing?.dataset.timelineRowId ?? null;
}

export function StickyUserMessage({
  rows,
}: {
  rows: readonly ThreadTimelineViewRow[];
}) {
  const bottomAnchor = useBottomAnchoredScroll();
  const getScrollElement = bottomAnchor?.getScrollElement;
  const isAtBottom = bottomAnchor?.isAtBottom === true;
  const anchorRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const stripHeightRef = useRef(STICKY_USER_MESSAGE_ESTIMATED_HEIGHT_PX);
  const index = useMemo(() => buildStickyUserMessageIndex(rows), [rows]);

  const rowOrder = useMemo(
    () => new Map(Array.from(index.keys(), (id, position) => [id, position])),
    [index],
  );

  const indexRef = useRef(index);
  indexRef.current = index;
  const rowOrderRef = useRef(rowOrder);
  rowOrderRef.current = rowOrder;
  const isAtBottomRef = useRef(isAtBottom);
  isAtBottomRef.current = isAtBottom;
  const scheduleRef = useRef<(() => void) | null>(null);

  const [current, setCurrent] = useState<StickyUserMessageCandidate | null>(
    null,
  );

  const currentRef = useRef(current);

  const [lastShown, setLastShown] = useState<StickyUserMessageCandidate | null>(
    null,
  );

  if (current !== null && current !== lastShown) setLastShown(current);

  const userScrolledAtRef = useRef(Number.NEGATIVE_INFINITY);
  const [stripMoves, setStripMoves] = useState(false);

  const [animatedLabel, setAnimatedLabel] = useState<{
    id: string;
    earlier: boolean;
  } | null>(null);

  useLayoutEffect(
    () => () => {
      userScrolledAtRef.current = Number.NEGATIVE_INFINITY;
      setStripMoves(false);
      setAnimatedLabel(null);
    },
    [],
  );

  const getList = useCallback((): HTMLElement | null => {
    const sibling = anchorRef.current?.nextElementSibling;

    return sibling instanceof HTMLElement &&
      sibling.dataset.timelineRowList === "top-level"
      ? sibling
      : null;
  }, []);

  useEffect(() => {
    const scrollElement = getScrollElement?.();

    if (!scrollElement) return;
    let frame: number | null = null;

    let cachedBounds: {
      rowId: string;
      contentTop: number;
      contentBottom: number;
      scrollHeight: number;
      headerOffset: number;
      index: ReadonlyMap<string, StickyUserMessageCandidate | null>;
    } | null = null;

    let cachedScrollPaddingTop: number | null = null;

    const refreshScrollPaddingTop = () => {
      cachedScrollPaddingTop =
        Number.parseFloat(getComputedStyle(scrollElement).scrollPaddingTop) ||
        0;
    };

    const hideSticky = () => {
      cachedBounds = null;

      if (currentRef.current !== null) {
        currentRef.current = null;
        setStripMoves(false);
        setAnimatedLabel(null);
        setCurrent(null);
      }

      setLastShown(null);
    };

    const update = () => {
      frame = null;

      if (isAtBottomRef.current) {
        hideSticky();

        return;
      }

      const list = getList();

      if (
        !list ||
        (typeof scrollElement.checkVisibility === "function" &&
          !scrollElement.checkVisibility({ visibilityProperty: true }))
      ) {
        cachedBounds = null;
        setLastShown(null);

        return;
      }

      const stripHeight = stripRef.current?.offsetHeight;

      if (stripHeight) stripHeightRef.current = stripHeight;

      const inlinePadding = scrollElement.style.scrollPaddingTop;

      if (inlinePadding.length === 0 && cachedScrollPaddingTop === null) {
        refreshScrollPaddingTop();
      }

      const scrollPaddingTop =
        inlinePadding.length > 0
          ? Number.parseFloat(inlinePadding) || 0
          : (cachedScrollPaddingTop ?? 0);

      const headerOffset = scrollPaddingTop + stripHeightRef.current;
      const scrollTop = scrollElement.scrollTop;
      const scrollHeight = scrollElement.scrollHeight;
      const contentViewportTop = scrollTop + headerOffset;

      let topRowId: string | null;

      if (
        cachedBounds !== null &&
        cachedBounds.index === indexRef.current &&
        cachedBounds.scrollHeight === scrollHeight &&
        cachedBounds.headerOffset === headerOffset &&
        contentViewportTop >= cachedBounds.contentTop &&
        contentViewportTop < cachedBounds.contentBottom
      ) {
        topRowId = cachedBounds.rowId;
      } else {
        const scrollElementTop = scrollElement.getBoundingClientRect().top;
        const viewportTop = scrollElementTop + headerOffset;
        const rowElements = findTopLevelRowElements(list);
        topRowId = findRowCrossingTop(rowElements, viewportTop);

        if (topRowId !== null) {
          const crossing = rowElements.find(
            (row) => row.dataset.timelineRowId === topRowId,
          );

          if (crossing !== undefined) {
            const rect = crossing.getBoundingClientRect();

            if (rect.height > 0) {
              cachedBounds = {
                rowId: topRowId,
                contentTop: rect.top - scrollElementTop + scrollTop,
                contentBottom: rect.bottom - scrollElementTop + scrollTop,
                scrollHeight,
                headerOffset,
                index: indexRef.current,
              };
            } else {
              cachedBounds = null;
            }
          } else {
            cachedBounds = null;
          }
        } else {
          cachedBounds = null;
        }
      }

      const next =
        topRowId === null ? null : (indexRef.current.get(topRowId) ?? null);

      const previous = currentRef.current;

      if (previous?.id === next?.id && previous?.label === next?.label) return;

      const userScrolled =
        performance.now() - userScrolledAtRef.current <=
        STICKY_USER_MESSAGE_USER_SCROLL_MS;

      const order = rowOrderRef.current;

      const earlier =
        previous !== null &&
        next !== null &&
        (order.get(next.id) ?? 0) < (order.get(previous.id) ?? 0);

      currentRef.current = next;
      setStripMoves(userScrolled);

      setAnimatedLabel(
        userScrolled && next !== null ? { id: next.id, earlier } : null,
      );
      setCurrent(next);

      if (next === null) setLastShown(null);
    };

    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(update);
    };

    scheduleRef.current = schedule;

    const markUserScroll = () => {
      userScrolledAtRef.current = performance.now();
    };

    const handleScroll = () => {
      if (
        performance.now() - userScrolledAtRef.current <=
        STICKY_USER_MESSAGE_USER_SCROLL_MS
      ) {
        markUserScroll();
      }

      schedule();
    };

    if (!isAtBottomRef.current) schedule();
    scrollElement.addEventListener("scroll", handleScroll, { passive: true });

    for (const type of USER_SCROLL_EVENT_TYPES) {
      scrollElement.addEventListener(type, markUserScroll, { passive: true });
    }

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            cachedBounds = null;
            refreshScrollPaddingTop();
            schedule();
          });

    resizeObserver?.observe(scrollElement);

    return () => {
      if (scheduleRef.current === schedule) scheduleRef.current = null;
      scrollElement.removeEventListener("scroll", handleScroll);

      for (const type of USER_SCROLL_EVENT_TYPES) {
        scrollElement.removeEventListener(type, markUserScroll);
      }

      resizeObserver?.disconnect();

      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [getList, getScrollElement]);

  useEffect(() => {
    if (isAtBottom) {
      if (currentRef.current !== null) {
        currentRef.current = null;
        setStripMoves(false);
        setAnimatedLabel(null);
        setCurrent(null);
      }

      setLastShown(null);

      return;
    }

    scheduleRef.current?.();
  }, [index, isAtBottom]);

  const shown = current ?? lastShown;

  const reveal = useCallback(
    (rowId: string) => {
      const row =
        getList()?.querySelector<HTMLElement>(
          `[data-timeline-row-id="${CSS.escape(rowId)}"]`,
        ) ?? null;

      if (!row) return;
      userScrolledAtRef.current = performance.now();
      revealTimelineRow(row, bottomAnchor);
    },
    [bottomAnchor, getList],
  );

  const accessibleLabel = useThreadTitleDisplayText(shown?.label ?? "");
  const shownRow = shown ? rows.find((row) => row.id === shown.id) : undefined;

  return (
    <div
      ref={anchorRef}
      data-sticky-user-message=""
      data-state={current ? "open" : "closed"}
      className="pointer-events-none sticky top-0 z-20 h-0 max-md:hidden [overflow-anchor:none]"
    >
      {shown ? (
        <div
          ref={stripRef}
          data-sticky-user-strip=""
          aria-hidden={current ? undefined : true}
          inert={current ? undefined : true}
          className={cn(
            'relative -mx-4 max-md:-mx-3 bg-background px-4 max-md:px-3 pt-0 pb-1 [[data-native-platform="ios"]_&]:bg-[color-mix(in_oklab,var(--canvas)_80%,transparent)] [[data-native-platform="ios"]_&]:backdrop-blur-[20px] [[data-native-platform="ios"]_&]:backdrop-saturate-[180%]',
            !stripMoves && "transition-none",
            stripMoves &&
              current &&
              "transition-[opacity,translate] duration-(--motion-duration-base) ease-out motion-reduce:transition-[opacity] motion-reduce:translate-y-0",
            stripMoves &&
              !current &&
              "transition-[opacity,translate] duration-(--motion-duration-fast) ease-(--motion-ease-standard) motion-reduce:transition-[opacity] motion-reduce:translate-y-0",
            current ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0",
          )}
        >
          <button
            type="button"
            aria-label={`Jump to your message: ${accessibleLabel}`}
            onClick={() => reveal(shown.id)}
            className={cn(
              "group/sticky flex w-full cursor-pointer h-7 items-center gap-2 rounded-lg border border-border-seam bg-surface-recessed-solid px-2.5 text-left shadow-[0_8px_20px_-12px_var(--shadow-color)] transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              current && "pointer-events-auto",
            )}
          >
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-background text-muted-foreground">
              <Icon name="UserRound" className="size-3.5" aria-hidden="true" />
            </span>
            <span
              key={shown.id}
              data-sticky-user-text=""
              className={cn(
                "block min-w-0 max-h-[1lh] flex-1 truncate text-xs leading-5 text-foreground",
                animatedLabel?.id === shown.id &&
                  (animatedLabel.earlier
                    ? "animate-in fade-in-0 slide-in-from-top-1 duration-(--motion-duration-base) ease-out"
                    : "animate-in fade-in-0 slide-in-from-bottom-1 duration-(--motion-duration-base) ease-out"),
              )}
            >
              <CompactMessagePreview
                text={
                  shownRow?.kind === "conversation"
                    ? shownRow.text
                    : shown.label
                }
                mentions={
                  shownRow?.kind === "conversation" && shownRow.role === "user"
                    ? shownRow.mentions
                    : undefined
                }
              />
            </span>
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/sticky:opacity-100 group-focus-visible/sticky:opacity-100">
              Jump
              <Icon name="ArrowUp" className="size-3.5" aria-hidden="true" />
            </span>
          </button>
          <OverflowFade placement="below" tone="background" />
        </div>
      ) : null}
    </div>
  );
}
