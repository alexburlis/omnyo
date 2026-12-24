import * as React from "react";
import {
  getDragSettleMs,
  MOTION_DURATION_MS,
  prefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX,
  useHorizontalSwipeGesture,
  type HorizontalSwipeSession,
} from "./use-horizontal-swipe-gesture";

const IGNORED_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-vaul-no-drag], [data-no-sidebar-swipe], [data-no-secondary-panel-swipe]';

export type DragProgress = {
  progress: number;
  /** Progress when the finger lifted; equals `progress` while tracking. */
  fromProgress: number;
  /** Release velocity in px/s, 0 while tracking or after a resting lift. */
  velocityX: number;
  settling: boolean;
  settleMs: number;
  width: number;
};

/** A lift after this long without movement carries no momentum. */
const RELEASE_MAX_IDLE_MS = 100;

function getReleaseVelocity(
  session: HorizontalSwipeSession,
  event: Event,
): number {
  return event.timeStamp - session.lastTime <= RELEASE_MAX_IDLE_MS
    ? session.velocityX
    : 0;
}

type Options = {
  allowBrowserEdgeStart?: boolean;
  direction: "left" | "right";
  dismissTiming: "immediate" | "settled";
  enabled: boolean;
  intentPx?: number;
  getWidth: () => number;
  /** Overrides the distance-scaled settle, e.g. for a spring. */
  getSettleMs?: (
    release: Pick<DragProgress, "progress" | "fromProgress" | "velocityX">,
  ) => number;
  shouldDismiss?: (
    session: HorizontalSwipeSession,
    velocityX: number,
  ) => boolean;
  onDragStart?: () => void;
  onClear: () => void;
  onDismiss: () => void;
  onProgress: (progress: DragProgress) => void;
  resetKey: string;
  suppressClick: boolean;
};

export function useHorizontalDismissDrag(options: Options) {
  const optionsRef = useLatestRef(options);
  const wasEnabledRef = React.useRef(options.enabled);
  const prevResetKeyRef = React.useRef(options.resetKey);
  const dismissSettlingRef = React.useRef(false);

  const scheduleSettleRef = React.useRef<
    ((settleMs: number, onSettled: () => void) => void) | null
  >(null);

  const settle = React.useCallback(
    (
      progress: number,
      session: HorizontalSwipeSession,
      velocityX: number,
      dismiss: boolean,
    ) => {
      const current = optionsRef.current;

      const settleMs =
        current.getSettleMs?.({
          progress,
          fromProgress: session.progress,
          velocityX,
        }) ??
        getDragSettleMs(
          Math.abs(progress - session.progress),
          prefersReducedMotion(),
          MOTION_DURATION_MS.drawer,
        );

      if (dismiss && current.dismissTiming === "immediate") {
        dismissSettlingRef.current = settleMs > 0;
        current.onProgress({
          progress,
          fromProgress: session.progress,
          velocityX,
          settling: true,
          settleMs,
          width: session.width,
        });
        current.onDismiss();
      } else {
        current.onProgress({
          progress,
          fromProgress: session.progress,
          velocityX,
          settling: true,
          settleMs,
          width: session.width,
        });
      }

      scheduleSettleRef.current?.(settleMs, () => {
        dismissSettlingRef.current = false;

        if (dismiss && current.dismissTiming === "settled") {
          optionsRef.current.onDismiss();
        } else {
          optionsRef.current.onClear();
        }
      });
    },
    [optionsRef],
  );

  const settleRef = useLatestRef(settle);

  const {
    clearSession,
    clearSettle,
    scheduleSettle,
    sessionRef,
    startSession,
  } = useHorizontalSwipeGesture({
    direction: options.direction,
    intentPx: options.intentPx,
    suppressClick: options.suppressClick,
    useEventTimeStamp: true,
    computeProgress: (deltaX, width, directionSign) =>
      Math.min(1, Math.max(0, 1 - (deltaX * directionSign) / width)),
    onDragStart: (session) => {
      session.width = Math.max(optionsRef.current.getWidth(), 1);
      optionsRef.current.onDragStart?.();
    },
    onDragMove: (session) => {
      optionsRef.current.onProgress({
        progress: session.progress,
        fromProgress: session.progress,
        velocityX: 0,
        settling: false,
        settleMs: 0,
        width: session.width,
      });
    },
    onDragEnd: (session, event) => {
      const current = optionsRef.current;
      const directionSign = current.direction === "left" ? -1 : 1;
      const velocityX = getReleaseVelocity(session, event);

      const dismiss = current.shouldDismiss
        ? current.shouldDismiss(session, velocityX)
        : session.progress <= 0.75 ||
          (session.progress <= 0.88 && velocityX * directionSign >= 450);

      settleRef.current(dismiss ? 0 : 1, session, velocityX, dismiss);
    },
    onDragCancel: (session, event) => {
      settleRef.current(1, session, getReleaseVelocity(session, event), false);
    },
    onUnmount: () => {
      dismissSettlingRef.current = false;
      optionsRef.current.onClear();
    },
  });

  React.useLayoutEffect(() => {
    scheduleSettleRef.current = scheduleSettle;
  }, [scheduleSettle]);

  const canStartAt = React.useCallback(
    (x: number, target: EventTarget | null, boundary: Element): boolean => {
      if (
        !optionsRef.current.enabled ||
        (target instanceof Element &&
          target.closest(IGNORED_TARGET_SELECTOR) !== null)
      ) {
        return false;
      }

      if (optionsRef.current.allowBrowserEdgeStart) return true;

      const view = boundary.ownerDocument.defaultView;

      if (
        (optionsRef.current.direction === "left" &&
          view !== null &&
          x > view.innerWidth - HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX) ||
        (optionsRef.current.direction === "right" &&
          x < HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX)
      ) {
        return false;
      }

      return true;
    },
    [optionsRef],
  );

  const beginPointerDrag = React.useCallback<
    React.PointerEventHandler<HTMLDivElement>
  >(
    (event) => {
      if (
        event.defaultPrevented ||
        event.pointerType !== "touch" ||
        event.button !== 0 ||
        sessionRef.current !== null ||
        !canStartAt(event.clientX, event.target, event.currentTarget)
      ) {
        return;
      }

      startSession({
        input: "pointer",
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        timeStamp: event.timeStamp,
        width: 1,
        initialProgress: 1,
        target: event.target,
        boundary: event.currentTarget,
      });
    },
    [canStartAt, sessionRef, startSession],
  );

  const beginTouchDrag = React.useCallback<
    React.TouchEventHandler<HTMLDivElement>
  >(
    (event) => {
      if (
        event.defaultPrevented ||
        event.touches.length !== 1 ||
        !canStartAt(
          event.touches.item(0)?.clientX ?? 0,
          event.target,
          event.currentTarget,
        )
      ) {
        return;
      }

      if (sessionRef.current !== null) {
        if (sessionRef.current.input !== "pointer") return;
        clearSession();
      }

      const touch = event.touches.item(0);

      if (touch === null) return;

      startSession({
        input: "touch",
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        timeStamp: event.timeStamp,
        width: 1,
        initialProgress: 1,
        target: event.target,
        boundary: event.currentTarget,
      });
    },
    [canStartAt, clearSession, sessionRef, startSession],
  );

  React.useLayoutEffect(() => {
    const wasEnabled = wasEnabledRef.current;
    const resetChanged = prevResetKeyRef.current !== options.resetKey;
    wasEnabledRef.current = options.enabled;
    prevResetKeyRef.current = options.resetKey;

    if (!wasEnabled && options.enabled) {
      dismissSettlingRef.current = false;
      clearSession();
      clearSettle();

      return;
    }

    if (dismissSettlingRef.current && options.dismissTiming === "immediate") {
      clearSession();

      return;
    }

    if (wasEnabled || (resetChanged && options.dismissTiming === "settled")) {
      dismissSettlingRef.current = false;
      clearSession();
      clearSettle();
      optionsRef.current.onClear();
    }
  }, [
    clearSession,
    clearSettle,
    options.dismissTiming,
    options.enabled,
    options.resetKey,
    optionsRef,
  ]);

  return { beginPointerDrag, beginTouchDrag };
}
