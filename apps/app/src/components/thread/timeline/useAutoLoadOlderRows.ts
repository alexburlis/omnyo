import { LOCAL_TIMELINE_HISTORY_READY } from "./useInitialTimelineWindow";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDocumentVisible } from "@/lib/document-visibility";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useThreadInitialLoadRevealed } from "@/components/thread/ThreadInitialLoad";
import {
  useBottomAnchoredScrollActions,
  waitForTimelineScrollIdle,
} from "@/components/ui/bottom-anchored-scroll-body.js";
import type { LoadOlderTimelineRowsHandler } from "./useThreadTimelineController";

const LOAD_OLDER_ROWS_DISTANCE_PX = 1_200;

interface UseAutoLoadOlderRowsArgs {
  hasOlderTimelineRows: boolean;
  isLoadingOlderTimelineRows: boolean;
  onLoadOlderRows: LoadOlderTimelineRowsHandler | undefined;
}

interface AutoLoadOlderRows {
  isAutoLoadEnabled: boolean;
  loadOlderRows: () => void;
}

function isNearTop(scrollElement: HTMLElement): boolean {
  return (
    scrollElement.scrollTop <
    Math.max(LOAD_OLDER_ROWS_DISTANCE_PX, scrollElement.clientHeight)
  );
}

export function useAutoLoadOlderRows({
  hasOlderTimelineRows,
  isLoadingOlderTimelineRows,
  onLoadOlderRows,
}: UseAutoLoadOlderRowsArgs): AutoLoadOlderRows {
  const bottomAnchor = useBottomAnchoredScrollActions();
  const bottomAnchorRef = useRef(bottomAnchor);
  bottomAnchorRef.current = bottomAnchor;
  const visible = useDocumentVisible();
  const isInitialLoadRevealed = useThreadInitialLoadRevealed();
  const getScrollElement = bottomAnchor?.getScrollElement;
  const [autoLoadFailed, setAutoLoadFailed] = useState(false);
  const [settledLoads, setSettledLoads] = useState(0);
  const inFlightRef = useRef(false);

  const isAutoLoadEnabled =
    getScrollElement !== undefined &&
    hasOlderTimelineRows &&
    onLoadOlderRows !== undefined &&
    !autoLoadFailed;

  const startLoad = useCallback(() => {
    if (!onLoadOlderRows || inFlightRef.current) return;
    inFlightRef.current = true;
    void (async () => {
      try {
        const anchor = bottomAnchorRef.current;

        if (
          anchor &&
          "waitUntilScrollIdle" in anchor &&
          anchor.waitUntilScrollIdle
        ) {
          await onLoadOlderRows({
            waitBeforeCommit: (signal) =>
              waitForTimelineScrollIdle(anchor, signal),
          });
        } else {
          await onLoadOlderRows();
        }
      } catch {
        setAutoLoadFailed(true);
      } finally {
        inFlightRef.current = false;
        setSettledLoads((count) => count + 1);
      }
    })();
  }, [onLoadOlderRows]);

  const loadOlderRows = useCallback(() => {
    setAutoLoadFailed(false);
    startLoad();
  }, [startLoad]);

  useEffect(() => {
    const scrollElement = getScrollElement?.();

    if (
      !visible ||
      !isInitialLoadRevealed ||
      !isAutoLoadEnabled ||
      isLoadingOlderTimelineRows ||
      !scrollElement
    ) {
      return;
    }

    const hasLocalHistory = () =>
      scrollElement.querySelector("[data-initial-history-pending]") !== null;

    let lastScrollTop: number | null = null;

    const fillViewport = () => {
      if (lastScrollTop === null) {
        lastScrollTop = scrollElement.scrollTop;
      }

      if (
        scrollElement.clientHeight > 0 &&
        scrollElement.scrollHeight <= scrollElement.clientHeight &&
        !hasLocalHistory()
      )
        startLoad();
    };

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(fillViewport);

    observer?.observe(scrollElement);
    const content = scrollElement.firstElementChild;

    if (content) observer?.observe(content);

    const fillFrameId = window.requestAnimationFrame(fillViewport);

    const onScroll = () => {
      const scrollTop = scrollElement.scrollTop;

      if (lastScrollTop === null) {
        lastScrollTop = scrollTop;

        return;
      }

      const movedUp = scrollTop < lastScrollTop;
      lastScrollTop = scrollTop;

      if (
        movedUp &&
        scrollElement.clientHeight > 0 &&
        isNearTop(scrollElement) &&
        !hasLocalHistory()
      )
        startLoad();
    };

    // INVARIANT: At the top, wheel, key and touch inputs might produce no scroll event.
    const requestAtTop = (event: Event) => {
      if (
        scrollElement.clientHeight === 0 ||
        scrollElement.scrollTop > 0 ||
        event.defaultPrevented
      )
        return;

      if (
        event.target instanceof Element &&
        event.target.closest("[data-detail-scroll-area], [data-scroll-footer]")
      )
        return;

      if (!hasLocalHistory()) startLoad();
    };

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && !event.ctrlKey) requestAtTop(event);
    };

    const onKey = (event: KeyboardEvent) => {
      if (
        ["Home", "PageUp", "ArrowUp"].includes(event.key) &&
        !isEditableKeyboardTarget(event.target)
      )
        requestAtTop(event);
    };

    const onBodyKey = (event: KeyboardEvent) => {
      if (event.target === document.body) onKey(event);
    };

    let touchStart: number | undefined;

    const singleTouchY = (event: TouchEvent) =>
      event.touches?.length === 1 ? event.touches[0]?.clientY : undefined;

    const onTouchStart = (event: TouchEvent) => {
      touchStart = singleTouchY(event);
    };

    const resetTouch = () => {
      touchStart = undefined;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (touchStart === undefined) return;
      const y = singleTouchY(event);

      if (y === undefined) return resetTouch();

      if (Math.abs(y - touchStart) < 6) return;

      if (y > touchStart) requestAtTop(event);
      resetTouch();
    };

    scrollElement.addEventListener(LOCAL_TIMELINE_HISTORY_READY, fillViewport);
    scrollElement.addEventListener("touchstart", onTouchStart, {
      passive: true,
    });
    scrollElement.addEventListener("touchmove", onTouchMove, { passive: true });
    scrollElement.addEventListener("touchend", resetTouch);
    scrollElement.addEventListener("touchcancel", resetTouch);
    scrollElement.addEventListener("keydown", onKey);
    document.addEventListener("keydown", onBodyKey);
    scrollElement.addEventListener("scroll", onScroll, { passive: true });
    scrollElement.addEventListener("wheel", onWheel, { passive: true });

    return () => {
      if (fillFrameId !== null) window.cancelAnimationFrame(fillFrameId);
      scrollElement.removeEventListener(
        LOCAL_TIMELINE_HISTORY_READY,
        fillViewport,
      );
      observer?.disconnect();
      scrollElement.removeEventListener("touchstart", onTouchStart);
      scrollElement.removeEventListener("touchmove", onTouchMove);
      scrollElement.removeEventListener("touchend", resetTouch);
      scrollElement.removeEventListener("touchcancel", resetTouch);
      scrollElement.removeEventListener("keydown", onKey);
      document.removeEventListener("keydown", onBodyKey);
      scrollElement.removeEventListener("scroll", onScroll);
      scrollElement.removeEventListener("wheel", onWheel);
    };
  }, [
    getScrollElement,
    isAutoLoadEnabled,
    isInitialLoadRevealed,
    isLoadingOlderTimelineRows,
    settledLoads,
    startLoad,
    visible,
  ]);

  return { isAutoLoadEnabled, loadOlderRows };
}
