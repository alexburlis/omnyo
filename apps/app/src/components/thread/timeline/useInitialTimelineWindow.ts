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
  useBottomAnchoredScrollActions,
} from "@/components/ui/bottom-anchored-scroll-body";

export const INITIAL_TIMELINE_ROWS = 6;

const SCROLL_BUFFER_ROWS = INITIAL_TIMELINE_ROWS * 4;

export const LOCAL_TIMELINE_HISTORY_READY =
  "omnyo:timeline-local-history-ready";

/** Mount the latest real bodies first; never guess heights for unseen history. */
export function useInitialTimelineWindow({
  listRef,
  count,
  enabled,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  count: number;
  enabled: boolean;
}) {
  const anchor = useBottomAnchoredScrollActions();

  const [windowState, setWindowState] = useState({
    count,
    retained: INITIAL_TIMELINE_ROWS,
  });

  if (windowState.count !== count)
    setWindowState({
      count,
      retained:
        windowState.count === 0 || count === 0
          ? INITIAL_TIMELINE_ROWS
          : Math.min(
              count,
              windowState.retained + Math.max(0, count - windowState.count),
            ),
    });
  const retained = windowState.retained;

  const start =
    enabled && anchor && !anchor.initialRestoreRowId
      ? Math.max(0, count - retained)
      : 0;

  const latest = useRef({ anchor, count, start });
  latest.current = { anchor, count, start };

  const reveal = useCallback(
    (reason: "interaction" | "background" | "all" = "interaction") => {
      const { anchor: current, count: total, start: first } = latest.current;

      if (first === 0) return;

      const following = current && readIsAtBottom(current);

      const viewport =
        reason === "background" && following
          ? current.getScrollElement()
          : null;

      const needsBuffer =
        viewport &&
        viewport.clientHeight > 0 &&
        viewport.scrollHeight < viewport.clientHeight * 2 &&
        total - first < SCROLL_BUFFER_ROWS;

      const batch = needsBuffer ? SCROLL_BUFFER_ROWS : INITIAL_TIMELINE_ROWS;

      const target =
        reason === "all" ? total : Math.min(total, total - first + batch);

      const update = () =>
        setWindowState((value) =>
          value.count !== total || value.retained >= target
            ? value
            : { count: total, retained: target },
        );

      const element = listRef.current?.querySelector<HTMLElement>(
        "[data-timeline-row-id]",
      );

      if (element && current && !following)
        current.holdContentPosition({ edge: "top", element, update });
      else update();
    },
    [listRef],
  );

  useLayoutEffect(() => {
    const viewport = anchor?.getScrollElement();

    if (!viewport || start === 0 || viewport.clientHeight === 0) return;

    if (viewport.scrollHeight <= viewport.clientHeight) reveal();
  }, [anchor, reveal, start]);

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

    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!cancelled)
          timer = window.setTimeout(() => reveal("background"), 16);
      });
    });

    let timer: number | undefined;

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);

      if (timer !== undefined) clearTimeout(timer);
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

    const hashChange = () => {
      if (window.location.hash) reveal("all");
    };

    window.addEventListener("hashchange", hashChange);
    document.addEventListener("keydown", key, true);

    return () => {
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
