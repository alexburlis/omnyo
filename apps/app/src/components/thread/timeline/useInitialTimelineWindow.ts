import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  readIsAtBottom,
  readIsTouchScrollInFlight,
  useBottomAnchoredScrollActions,
  waitForTimelineScrollIdle,
} from "@/components/ui/bottom-anchored-scroll-body";
import {
  findFirstVisibleRow,
  timelineViewportTop,
} from "@/components/ui/bottom-anchored-scroll-snapshot";

export const INITIAL_TIMELINE_ROWS = 6;

export const BACKGROUND_REVEAL_DELAY_MS = 75;

const BACKGROUND_REVEAL_IDLE_TIMEOUT_MS = 250;

const SCROLL_BUFFER_ROWS = INITIAL_TIMELINE_ROWS * 4;

export const REVEAL_LOCAL_TIMELINE_HISTORY =
  "omnyo:timeline-reveal-local-history";

export const LOCAL_TIMELINE_HISTORY_READY =
  "omnyo:timeline-local-history-ready";

// INVARIANT: A passive wheel cannot recover distance clipped by the browser. Build real scroll range after paint while still following the bottom.
function backgroundBatchSize(
  viewport: HTMLElement | null,
  list: HTMLElement | null,
  mounted: number,
  remaining: number,
) {
  if (remaining <= INITIAL_TIMELINE_ROWS * 2) return remaining;

  if (!viewport || !list || mounted >= SCROLL_BUFFER_ROWS)
    return INITIAL_TIMELINE_ROWS;

  const height = viewport.clientHeight;

  if (height === 0 || viewport.scrollHeight >= height * 2)
    return INITIAL_TIMELINE_ROWS;

  const listHeight = list.offsetHeight;

  if (listHeight === 0) return INITIAL_TIMELINE_ROWS;
  const rowsPerPage = Math.ceil((height * mounted) / listHeight);

  return Math.min(
    SCROLL_BUFFER_ROWS,
    Math.max(INITIAL_TIMELINE_ROWS, 2 * rowsPerPage),
  );
}

/** Mount the latest real bodies first; never guess heights for unseen history. */
export function useInitialTimelineWindow({
  listRef,
  count,
  enabled,
  restoreInTail = false,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  count: number;
  enabled: boolean;
  restoreInTail?: boolean;
}) {
  const anchor = useBottomAnchoredScrollActions();

  const [windowState, setWindowState] = useState({
    count,
    retained: INITIAL_TIMELINE_ROWS,
  });

  const retained =
    windowState.count === count
      ? windowState.retained
      : windowState.count === 0 || count === 0
        ? INITIAL_TIMELINE_ROWS
        : Math.min(
            count,
            windowState.retained + Math.max(0, count - windowState.count),
          );

  const start =
    enabled && anchor && (!anchor.initialRestoreRowId || restoreInTail)
      ? Math.max(0, count - retained)
      : 0;

  const latest = useRef({ anchor, count, start });
  latest.current = { anchor, count, start };

  const pendingIdleRevealRef = useRef<AbortController | null>(null);

  const reveal = useCallback(
    (reason: "interaction" | "background" | "all" = "interaction") => {
      const { anchor: current, count: total, start: first } = latest.current;

      if (first === 0) return;

      const following = current && readIsAtBottom(current);

      if (
        reason !== "all" &&
        current &&
        !following &&
        readIsTouchScrollInFlight(current)
      ) {
        if (pendingIdleRevealRef.current === null) {
          const controller = new AbortController();
          pendingIdleRevealRef.current = controller;
          void waitForTimelineScrollIdle(current, controller.signal).then(
            () => {
              if (controller.signal.aborted) return;
              pendingIdleRevealRef.current = null;
              reveal("interaction");
            },
          );
        }

        return;
      }

      const mounted = total - first;

      const batch =
        reason === "background" && following
          ? backgroundBatchSize(
              current.getScrollElement(),
              listRef.current,
              mounted,
              first,
            )
          : INITIAL_TIMELINE_ROWS;

      const target =
        reason === "all" ? total : Math.min(total, mounted + batch);

      const update = () =>
        setWindowState((value) => {
          const currentRetained =
            value.count === total
              ? value.retained
              : value.count === 0 || total === 0
                ? INITIAL_TIMELINE_ROWS
                : Math.min(
                    total,
                    value.retained + Math.max(0, total - value.count),
                  );

          return value.count === total && currentRetained >= target
            ? value
            : { count: total, retained: Math.max(currentRetained, target) };
        });

      if (current && !following) {
        const list = listRef.current;
        const viewport = current.getScrollElement();

        const firstVisible =
          list && viewport
            ? (findFirstVisibleRow(list.children, timelineViewportTop(viewport))
                ?.element ?? null)
            : null;

        const element =
          firstVisible instanceof HTMLElement &&
          firstVisible.hasAttribute("data-timeline-row-id")
            ? firstVisible
            : list?.querySelector<HTMLElement>("[data-timeline-row-id]");

        if (element) {
          current.holdContentPosition({ edge: "top", element, update });

          return;
        }
      }

      update();
    },
    [listRef],
  );

  useEffect(() => {
    if (start === 0) {
      pendingIdleRevealRef.current?.abort();
      pendingIdleRevealRef.current = null;
    }
  }, [start]);

  useEffect(
    () => () => {
      pendingIdleRevealRef.current?.abort();
      pendingIdleRevealRef.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    if (start === 0 || !anchor || count - start >= SCROLL_BUFFER_ROWS) return;

    const viewport =
      anchor.getScrollElement() ??
      listRef.current?.closest<HTMLElement>("[data-page-scroll-viewport]");

    if (
      viewport &&
      viewport.clientHeight > 0 &&
      viewport.scrollHeight <= viewport.clientHeight &&
      readIsAtBottom(anchor)
    )
      reveal();
  }, [anchor, count, listRef, reveal, start]);

  useLayoutEffect(() => {
    if (
      enabled &&
      anchor &&
      !anchor.initialRestoreRowId &&
      readIsAtBottom(anchor)
    )
      anchor.scrollToBottom();
  }, [anchor, enabled, start]);

  useEffect(() => {
    if (enabled && start === 0)
      anchor
        ?.getScrollElement()
        ?.dispatchEvent(new Event(LOCAL_TIMELINE_HISTORY_READY));
  }, [anchor, enabled, start]);

  useEffect(() => {
    if (start === 0) return;
    let cancelled = false;
    let timer: number | undefined;
    let idleId: number | undefined;

    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        timer = window.setTimeout(() => {
          timer = undefined;

          if (cancelled) return;

          if (typeof window.requestIdleCallback === "function") {
            idleId = window.requestIdleCallback(
              () => {
                idleId = undefined;

                if (!cancelled) reveal("background");
              },
              { timeout: BACKGROUND_REVEAL_IDLE_TIMEOUT_MS },
            );
          } else {
            reveal("background");
          }
        }, BACKGROUND_REVEAL_DELAY_MS);
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);

      if (timer !== undefined) clearTimeout(timer);

      if (
        idleId !== undefined &&
        typeof window.cancelIdleCallback === "function"
      ) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [reveal, start]);

  useEffect(() => {
    const viewport = anchor?.getScrollElement();

    if (!viewport || start === 0) return;

    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && viewport.scrollTop < viewport.clientHeight)
        reveal();
    };

    const scroll = () => {
      if (viewport.scrollTop <= 0) reveal();
    };

    const key = (event: KeyboardEvent) => {
      if (
        (["Home", "PageUp", "ArrowUp"].includes(event.key) &&
          viewport.scrollTop <= viewport.clientHeight &&
          (document.activeElement === document.body ||
            viewport.contains(document.activeElement))) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f")
      )
        reveal("all");
    };

    let touchY: number | null = null;

    const touchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };

    const touchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY;

      if (
        next !== undefined &&
        touchY !== null &&
        next > touchY &&
        viewport.scrollTop < viewport.clientHeight
      )
        reveal();
      touchY = next ?? null;
    };

    viewport.addEventListener("touchstart", touchStart, { passive: true });
    viewport.addEventListener("touchmove", touchMove, { passive: true });
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("scroll", scroll, { passive: true });

    const revealAll = () => reveal("all");
    viewport.addEventListener(REVEAL_LOCAL_TIMELINE_HISTORY, revealAll);

    const hashChange = () => {
      if (window.location.hash) reveal("all");
    };

    window.addEventListener("hashchange", hashChange);
    document.addEventListener("keydown", key, true);

    return () => {
      viewport.removeEventListener(REVEAL_LOCAL_TIMELINE_HISTORY, revealAll);
      viewport.removeEventListener("touchstart", touchStart);
      viewport.removeEventListener("touchmove", touchMove);
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("scroll", scroll);
      window.removeEventListener("hashchange", hashChange);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, reveal, start]);

  return { start, revealAll: () => reveal("all") };
}
