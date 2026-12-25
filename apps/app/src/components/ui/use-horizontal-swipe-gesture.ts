import * as React from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { getNativeShell } from "@/lib/native-shell/native-shell";
import {
  findTouchById,
  hasTextSelectionWithin,
  isHorizontallyScrollableElement,
  listenToGesture,
} from "./gesture-dom";

const DEFAULT_DRAG_INTENT_PX = 12;

const DEFAULT_CLICK_SUPPRESSION_MS = 120;

const VELOCITY_WINDOW_MS = 80;

const VELOCITY_MAX_SAMPLES = 8;

const TERMINAL_JITTER_MAX_MS = 10;

const TERMINAL_JITTER_MAX_PX = 6;

export const HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX = 24;

export const HORIZONTAL_SWIPE_BOTTOM_SYSTEM_GUARD_MIN_PX = 44;

const HORIZONTAL_SWIPE_BOTTOM_SAFE_AREA_BUFFER_PX = 20;

export function getBottomSystemGestureGuardPx(view: Window | null): number {
  const nativeBottom = getNativeShell()?.safeArea().bottom ?? 0;

  const inlineBottomRaw =
    view?.document.documentElement.style.getPropertyValue(
      "--omnyo-safe-area-bottom",
    ) ?? "";

  const inlineBottom = Number.parseFloat(inlineBottomRaw);

  const safeBottom = Math.max(
    Number.isFinite(nativeBottom) ? nativeBottom : 0,
    Number.isFinite(inlineBottom) ? inlineBottom : 0,
  );

  return Math.max(
    HORIZONTAL_SWIPE_BOTTOM_SYSTEM_GUARD_MIN_PX,
    safeBottom + HORIZONTAL_SWIPE_BOTTOM_SAFE_AREA_BUFFER_PX,
  );
}

export function isBottomSystemGestureStart(
  clientY: number,
  view: Window | null,
): boolean {
  return (
    view !== null &&
    view.innerHeight > 0 &&
    clientY >= view.innerHeight - getBottomSystemGestureGuardPx(view)
  );
}

export type SwipeInput = "pointer" | "touch";

interface SwipeVelocitySample {
  x: number;
  time: number;
}

export interface HorizontalSwipeSession {
  input: SwipeInput;
  id: number;
  startX: number;
  startY: number;
  width: number;
  progress: number;
  lastX: number;
  lastTime: number;
  velocityX: number;
  samples: SwipeVelocitySample[];
  dragging: boolean;
  target: Element | null;
  boundary: Element | null;
  selectionRoot: Element | null;
  canPreventDefault: boolean;
}

interface UseHorizontalSwipeGestureOptions {
  abortOnOppositeDirection?: boolean;
  direction: "left" | "right";
  intentPx?: number;
  suppressClick?: boolean;
  computeProgress: (
    deltaX: number,
    width: number,
    directionSign: -1 | 1,
  ) => number;
  shouldAbortBeforeDrag?: (
    session: HorizontalSwipeSession,
    event: Event,
  ) => boolean;
  isInsideHorizontalScroller?: (session: HorizontalSwipeSession) => boolean;
  onDragStart?: (session: HorizontalSwipeSession) => void;
  onDragMove: (session: HorizontalSwipeSession) => void;
  onDragEnd: (session: HorizontalSwipeSession, event: Event) => void;
  onDragCancel?: (session: HorizontalSwipeSession, event: Event) => void;
  onAbortedBeforeDrag?: () => void;
  onUnmount?: () => void;
  useEventTimeStamp?: boolean;
}

interface StartSwipeSessionArgs {
  input: SwipeInput;
  id: number;
  x: number;
  y: number;
  timeStamp: number;
  width: number;
  initialProgress: number;
  target: EventTarget | null;
  boundary?: Element | null;
  selectionRoot?: Element | null;
  canPreventDefault?: boolean;
}

function isTouchEvent(event: Event): event is TouchEvent {
  return "touches" in event && "changedTouches" in event;
}

function trackedPoint(
  event: Event,
  session: HorizontalSwipeSession,
): { x: number; y: number } | null {
  if (session.input === "touch") {
    if (!isTouchEvent(event)) return null;

    const isEnd = event.type === "touchend" || event.type === "touchcancel";

    const touch = isEnd
      ? findTouchById(event.changedTouches, session.id)
      : (findTouchById(event.touches, session.id) ??
        findTouchById(event.changedTouches, session.id));

    return touch === null ? null : { x: touch.clientX, y: touch.clientY };
  }

  if (
    !("pointerId" in event) ||
    event.pointerId !== session.id ||
    !("clientX" in event) ||
    typeof event.clientX !== "number" ||
    !("clientY" in event) ||
    typeof event.clientY !== "number"
  ) {
    return null;
  }

  return { x: event.clientX, y: event.clientY };
}

function defaultStartsInHorizontalScroller(
  session: HorizontalSwipeSession,
): boolean {
  let element = session.target;

  while (element !== null) {
    if (isHorizontallyScrollableElement(element)) return true;

    if (session.boundary !== null && element === session.boundary) return false;
    element = element.parentElement;
  }

  return false;
}

export function useHorizontalSwipeGesture(
  options: UseHorizontalSwipeGestureOptions,
) {
  const optionsRef = useLatestRef(options);
  const sessionRef = React.useRef<HorizontalSwipeSession | null>(null);
  const removeListenersRef = React.useRef<(() => void) | null>(null);
  const settleTimeoutRef = React.useRef<number | null>(null);
  const removeClickSuppressorRef = React.useRef<(() => void) | null>(null);

  const clearSession = React.useCallback(() => {
    removeListenersRef.current?.();
    removeListenersRef.current = null;
    sessionRef.current = null;
  }, []);

  const clearSettle = React.useCallback(() => {
    if (settleTimeoutRef.current === null) return;
    window.clearTimeout(settleTimeoutRef.current);
    settleTimeoutRef.current = null;
  }, []);

  const scheduleSettle = React.useCallback(
    (settleMs: number, onSettled: () => void) => {
      clearSettle();
      settleTimeoutRef.current = window.setTimeout(() => {
        settleTimeoutRef.current = null;
        onSettled();
      }, settleMs);
    },
    [clearSettle],
  );

  const suppressNextClick = React.useCallback(() => {
    removeClickSuppressorRef.current?.();

    let timeout = 0;

    const cleanup = () => {
      window.removeEventListener("click", suppress, { capture: true });
      window.clearTimeout(timeout);
      removeClickSuppressorRef.current = null;
    };

    const suppress = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    };

    timeout = window.setTimeout(cleanup, DEFAULT_CLICK_SUPPRESSION_MS);
    window.addEventListener("click", suppress, { capture: true, once: true });
    removeClickSuppressorRef.current = cleanup;
  }, []);

  const applyMove = React.useCallback(
    (x: number, y: number, event: Event) => {
      const session = sessionRef.current;

      if (session === null) return false;

      const current = optionsRef.current;

      if (
        !session.dragging &&
        (current.shouldAbortBeforeDrag?.(session, event) ??
          (event.defaultPrevented ||
            (session.boundary !== null &&
              hasTextSelectionWithin(session.boundary))))
      ) {
        current.onAbortedBeforeDrag?.();
        clearSession();

        return false;
      }

      const directionSign: -1 | 1 = current.direction === "left" ? -1 : 1;
      const intentPx = current.intentPx ?? DEFAULT_DRAG_INTENT_PX;
      const deltaX = x - session.startX;
      const deltaY = y - session.startY;
      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);

      if (!session.dragging) {
        if (absY > intentPx && absY > absX * 1.15) {
          current.onAbortedBeforeDrag?.();
          clearSession();

          return false;
        }

        if (
          current.abortOnOppositeDirection &&
          deltaX * directionSign <= -intentPx &&
          absX > absY * 1.1
        ) {
          current.onAbortedBeforeDrag?.();
          clearSession();

          return false;
        }

        if (deltaX * directionSign < intentPx || absX <= absY * 1.1) {
          return false;
        }

        const inHorizontalScroller =
          current.isInsideHorizontalScroller?.(session) ??
          defaultStartsInHorizontalScroller(session);

        if (
          session.target !== null &&
          (!session.target.isConnected || inHorizontalScroller)
        ) {
          current.onAbortedBeforeDrag?.();
          clearSession();

          return false;
        }

        session.dragging = true;
        clearSettle();
        current.onDragStart?.(session);
      }

      if (session.canPreventDefault && event.cancelable) {
        event.preventDefault();
      }

      const now = current.useEventTimeStamp ? event.timeStamp : Date.now();
      const elapsed = now - session.lastTime;
      const dxFromLast = x - session.lastX;

      const isTerminalEvent =
        event.type === "pointerup" || event.type === "touchend";

      const isLiftOffJitter =
        isTerminalEvent &&
        elapsed >= 0 &&
        elapsed <= TERMINAL_JITTER_MAX_MS &&
        Math.abs(dxFromLast) <= TERMINAL_JITTER_MAX_PX &&
        session.velocityX !== 0 &&
        Math.sign(dxFromLast) === -Math.sign(session.velocityX);

      if (
        !isLiftOffJitter &&
        elapsed > 0 &&
        (!current.useEventTimeStamp || x !== session.lastX)
      ) {
        session.samples.push({ x, time: now });

        while (
          session.samples.length > 2 &&
          (session.samples.length > VELOCITY_MAX_SAMPLES ||
            now - (session.samples[0]?.time ?? now) > VELOCITY_WINDOW_MS)
        ) {
          session.samples.shift();
        }

        const oldest = session.samples[0];
        const span = oldest ? now - oldest.time : elapsed;

        session.velocityX =
          oldest && span > 0
            ? ((x - oldest.x) / span) * 1000
            : (dxFromLast / elapsed) * 1000;
        session.lastX = x;
        session.lastTime = now;
      }

      session.progress = current.computeProgress(
        deltaX,
        session.width,
        directionSign,
      );

      if (!isTerminalEvent) {
        current.onDragMove(session);
      }

      return true;
    },
    [clearSession, clearSettle, optionsRef],
  );

  const move = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;

      if (session === null) return;
      const point = trackedPoint(event, session);

      if (point === null) return;
      applyMove(point.x, point.y, event);
    },
    [applyMove],
  );

  const finish = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;

      if (session === null) return;
      const point = trackedPoint(event, session);

      if (point === null) return;

      if (
        (event.type === "pointerup" || event.type === "touchend") &&
        optionsRef.current.useEventTimeStamp
      ) {
        applyMove(point.x, point.y, event);
      }

      clearSession();

      if (!session.dragging) {
        optionsRef.current.onAbortedBeforeDrag?.();

        return;
      }

      if (event.cancelable) event.preventDefault();

      if (optionsRef.current.suppressClick) suppressNextClick();
      optionsRef.current.onDragEnd(session, event);
    },
    [applyMove, clearSession, optionsRef, suppressNextClick],
  );

  const cancelSession = React.useCallback(
    (session: HorizontalSwipeSession, event: Event) => {
      clearSession();

      if (session.dragging) {
        optionsRef.current.onDragCancel?.(session, event);

        return;
      }

      optionsRef.current.onAbortedBeforeDrag?.();
    },
    [clearSession, optionsRef],
  );

  const cancel = React.useCallback(
    (event: Event) => {
      const session = sessionRef.current;

      if (session === null || trackedPoint(event, session) === null) return;
      cancelSession(session, event);
    },
    [cancelSession],
  );

  const startSession = React.useCallback(
    ({
      input,
      id,
      x,
      y,
      timeStamp,
      width,
      initialProgress,
      target,
      boundary = null,
      selectionRoot = null,
      canPreventDefault = true,
    }: StartSwipeSessionArgs) => {
      clearSession();

      const targetElement = target instanceof Element ? target : null;

      const session: HorizontalSwipeSession = {
        input,
        id,
        startX: x,
        startY: y,
        width: Math.max(width, 1),
        progress: initialProgress,
        lastX: x,
        lastTime: timeStamp,
        velocityX: 0,
        samples: [{ x, time: timeStamp }],
        dragging: false,
        target: targetElement,
        boundary,
        selectionRoot,
        canPreventDefault,
      };

      sessionRef.current = session;

      const handleWindowBlur = (event: FocusEvent) => {
        if (
          event.bubbles ||
          event.target instanceof Node ||
          sessionRef.current === null
        ) {
          return;
        }

        cancelSession(sessionRef.current, event);
      };

      const handlePageHide = (event: PageTransitionEvent) => {
        if (sessionRef.current === null) return;
        cancelSession(sessionRef.current, event);
      };

      const handleVisibilityChange = (event: Event) => {
        if (
          (!document.hidden && document.visibilityState !== "hidden") ||
          sessionRef.current === null
        ) {
          return;
        }

        cancelSession(sessionRef.current, event);
      };

      const removers =
        input === "pointer"
          ? [
              listenToGesture(targetElement, "pointermove", move, {
                passive: false,
              }),
              listenToGesture(targetElement, "pointerup", finish),
              listenToGesture(targetElement, "pointercancel", cancel),
            ]
          : [
              listenToGesture(targetElement, "touchmove", move, {
                passive: !canPreventDefault,
              }),
              listenToGesture(targetElement, "touchend", finish),
              listenToGesture(targetElement, "touchcancel", cancel),
            ];

      window.addEventListener("blur", handleWindowBlur);
      window.addEventListener("pagehide", handlePageHide);
      document.addEventListener("visibilitychange", handleVisibilityChange);

      removeListenersRef.current = () => {
        for (const remove of removers) remove();
        window.removeEventListener("blur", handleWindowBlur);
        window.removeEventListener("pagehide", handlePageHide);
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange,
        );
      };

      return session;
    },
    [cancel, cancelSession, clearSession, finish, move],
  );

  React.useEffect(
    () => () => {
      clearSession();
      removeClickSuppressorRef.current?.();
      clearSettle();
      optionsRef.current.onUnmount?.();
    },
    [clearSession, clearSettle, optionsRef],
  );

  return {
    clearSession,
    clearSettle,
    scheduleSettle,
    sessionRef,
    startSession,
  };
}
