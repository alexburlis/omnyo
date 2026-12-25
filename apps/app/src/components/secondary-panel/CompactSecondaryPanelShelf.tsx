import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  dragSettleTransition,
  prefersReducedMotion,
  projectGestureMomentum,
  springPositionAt,
  type SpringMotion,
} from "@omnyo/shared-ui/motion";
import { usePersistentOverlayFocus } from "@omnyo/shared-ui/responsive-overlay";
import { hasOpenModal } from "@/components/commands/AppCommandProvider";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import {
  hasTextSelectionWithin,
  isHorizontallyScrollableElement,
} from "@/components/ui/gesture-dom";
import { useHorizontalDismissDrag } from "@/components/ui/use-horizontal-dismiss-drag";
import {
  HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX,
  isBottomSystemGestureStart,
  useHorizontalSwipeGesture,
  type HorizontalSwipeSession,
} from "@/components/ui/use-horizontal-swipe-gesture";
import {
  isCompactSidebarDragging,
  isCompactSidebarDrawerShowing,
} from "@/components/ui/sidebar-mobile-drawer-visibility";
import {
  setCompactSecondaryPanelDragging,
  setCompactSecondaryPanelPresentation,
} from "@/components/ui/secondary-panel-shelf-visibility";

const OPEN_SWIPE_INTENT_PX = 6;

const OPEN_SWIPE_THRESHOLD_RATIO = 0.24;

const OPEN_SWIPE_MAX_IDLE_MS = 100;

const SHELF_MOBILE_SPRING: SpringMotion = {
  response: 0.14,
  dampingRatio: 0.92,
  durationMs: 100,
};

const SHELF_FLICK_MIN_MS = 50;

const SHELF_MAX_RELEASE_VELOCITY = 30;

const SHELF_SPRING_KEYFRAMES = 16;

const SHELF_SETTLE_FALLBACK_BUFFER_MS = 64;

type ShelfMotionState =
  | { kind: "idle" }
  | { kind: "dragging"; mode: "open" | "close" }
  | {
      kind: "settling";
      mode: "open" | "close";
      target: 0 | 1;
      cancel: () => void;
    };

type ShelfSettle = {
  durationMs: number;
  positions: readonly number[];
};

function formatPx(value: number): string {
  const rounded = Number(value.toFixed(2));

  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function setShelfLayerElevation(panel: HTMLElement, elevated: boolean): void {
  panel.style.zIndex = String(
    elevated
      ? APP_OVERLAY_LAYER.secondaryPanelFullPage
      : APP_OVERLAY_LAYER.secondaryPanel,
  );
}

function getShelfSettle(
  from: number,
  to: number,
  width: number,
  velocityX = 0,
): ShelfSettle {
  const distance = to - from;

  if (prefersReducedMotion() || Math.abs(distance) <= 0.01) {
    return { durationMs: 0, positions: [] };
  }

  const rawVelocity = -velocityX / Math.max(width, 1) / distance;

  const initialVelocity = Math.min(
    SHELF_MAX_RELEASE_VELOCITY,
    Math.max(-4, rawVelocity),
  );

  const durationMs =
    initialVelocity <= 0
      ? SHELF_MOBILE_SPRING.durationMs
      : Math.round(
          Math.min(
            SHELF_MOBILE_SPRING.durationMs,
            Math.max(SHELF_FLICK_MIN_MS, 1000 / initialVelocity),
          ),
        );

  const spring: SpringMotion = {
    ...SHELF_MOBILE_SPRING,
    response:
      (SHELF_MOBILE_SPRING.response * durationMs) /
      SHELF_MOBILE_SPRING.durationMs,
    durationMs,
  };

  const landed = springPositionAt(spring, durationMs / 1000, initialVelocity);

  return {
    durationMs,
    positions: Array.from({ length: SHELF_SPRING_KEYFRAMES + 1 }, (_, index) =>
      index === SHELF_SPRING_KEYFRAMES
        ? 1
        : springPositionAt(
            spring,
            (durationMs * index) / SHELF_SPRING_KEYFRAMES / 1000,
            initialVelocity,
          ) / landed,
    ),
  };
}

function hasAnimationFinishedPromise(animation: Animation): boolean {
  return (
    typeof (animation as { finished?: Promise<unknown> }).finished?.then ===
    "function"
  );
}

function hasAnimatedChange(keyframes: Keyframe[]): boolean {
  const first = keyframes[0];

  if (!first) return false;

  const keys = Object.keys(first);

  for (let index = 1; index < keyframes.length; index += 1) {
    const frame = keyframes[index];

    if (!frame) continue;

    for (const key of keys) {
      if (frame[key] !== first[key]) return true;
    }
  }

  return false;
}

const OPEN_SWIPE_IGNORED_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[role="slider"]',
  '[data-sidebar="panel"]',
  '[data-sidebar="trigger"]',
  "[data-vaul-drawer]",
  "[data-vaul-no-drag]",
  "[data-no-secondary-panel-swipe]",
  "[data-no-sidebar-swipe]",
  "[data-omnyo-portaled-overlay]",
].join(", ");

function getShelfSettleTransition(settleMs: number): string {
  const translate = dragSettleTransition(["translate"], settleMs);

  return translate === "none"
    ? translate
    : `${translate}, visibility 0s linear ${settleMs}ms`;
}

function getShelfOpenReleaseVelocity(
  session: HorizontalSwipeSession,
  releaseTimeMs: number,
): number {
  return releaseTimeMs - session.lastTime <= OPEN_SWIPE_MAX_IDLE_MS
    ? session.velocityX
    : 0;
}

function isInsideHorizontalScrollRegion(target: Element): boolean {
  let element: Element | null = target;

  while (element !== null) {
    if (isHorizontallyScrollableElement(element)) {
      return true;
    }

    if (element.matches('[data-sidebar="inset"]')) {
      return false;
    }

    element = element.parentElement;
  }

  return false;
}

function isOpenSwipeTarget(target: EventTarget | null): target is Element {
  if (!(target instanceof Element)) {
    return false;
  }

  if (target.closest(OPEN_SWIPE_IGNORED_SELECTOR) !== null) {
    return false;
  }

  const ownerDocument = target.ownerDocument;

  if (
    ownerDocument.querySelector(
      '[data-persistent-drawer-content][data-state="open"]',
    ) !== null ||
    ownerDocument.querySelector("[data-pane-takeover] [data-decision-view]") !==
      null
  ) {
    return false;
  }

  const isDocumentRootTarget =
    target === ownerDocument.body || target === ownerDocument.documentElement;

  const inset = isDocumentRootTarget
    ? ownerDocument.querySelector('[data-sidebar="inset"]')
    : target.closest('[data-sidebar="inset"]');

  if (inset === null) {
    return false;
  }

  return !hasTextSelectionWithin(inset);
}

interface CompactSecondaryPanelShelfProps {
  canSwipeOpen?: boolean;
  children: ReactNode;
  onClose: () => void;
  onDragOpenStart?: () => void;
  onOpen?: () => void;
  open: boolean;
  srLabel: string;
}

export function CompactSecondaryPanelShelf({
  canSwipeOpen = false,
  children,
  onClose,
  onDragOpenStart,
  onOpen,
  open,
  srLabel,
}: CompactSecondaryPanelShelfProps) {
  const labelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const draggedInsetRef = useRef<HTMLElement | null>(null);
  const motionRef = useRef<ShelfMotionState>({ kind: "idle" });
  const layersPreparedRef = useRef(false);
  const lastPanelTranslateRef = useRef<string | null>(null);
  const lastInsetTranslateRef = useRef<string | null>(null);
  const pendingDragFrameIdRef = useRef<number | null>(null);

  const pendingDragProgressRef = useRef<{
    progress: number;
    width: number;
  } | null>(null);

  const activeAnimationsRef = useRef<Animation[]>([]);
  const pendingClearOnOpenRef = useRef(false);
  const openFallbackFrameRef = useRef<number | null>(null);
  const state = open ? "full" : "closed";
  const onCloseRef = useRef(onClose);
  const onOpenRef = useRef(onOpen);
  const onDragOpenStartRef = useRef(onDragOpenStart);
  const canSwipeOpenRef = useRef(canSwipeOpen);
  const openRef = useRef(open);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    onOpenRef.current = onOpen;
    onDragOpenStartRef.current = onDragOpenStart;
    canSwipeOpenRef.current = canSwipeOpen;
    openRef.current = open;
  }, [canSwipeOpen, onClose, onDragOpenStart, onOpen, open]);
  const requestClose = useCallback(() => onCloseRef.current(), []);

  const cancelPendingDragFrame = useCallback(() => {
    const frameId = pendingDragFrameIdRef.current;
    pendingDragFrameIdRef.current = null;
    pendingDragProgressRef.current = null;

    if (
      frameId !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(frameId);
    }
  }, []);

  const cancelOpenFallbackFrame = useCallback(() => {
    const frameId = openFallbackFrameRef.current;
    openFallbackFrameRef.current = null;

    if (
      frameId !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(frameId);
    }
  }, []);

  const cancelActiveAnimations = useCallback(() => {
    const animations = activeAnimationsRef.current;

    if (animations.length === 0) return;
    activeAnimationsRef.current = [];

    for (const animation of animations) {
      animation.cancel();
    }
  }, []);

  const cancelActiveSettle = useCallback(() => {
    const current = motionRef.current;

    if (current.kind === "settling") {
      motionRef.current = { kind: "idle" };
      current.cancel();
    }
  }, []);

  const resolveInset = useCallback((panel: HTMLElement): HTMLElement | null => {
    const cached = draggedInsetRef.current;

    if (
      cached !== null &&
      cached.isConnected &&
      cached.ownerDocument === panel.ownerDocument
    ) {
      return cached;
    }

    const found = panel.ownerDocument.querySelector('[data-sidebar="inset"]');
    const inset = found instanceof HTMLElement ? found : null;
    draggedInsetRef.current = inset;

    return inset;
  }, []);

  const prepareDragLayers = useCallback(
    (panel: HTMLElement): HTMLElement | null => {
      const inset = resolveInset(panel);
      panel.setAttribute("data-secondary-panel-dragging", "true");
      panel.style.visibility = "visible";
      setShelfLayerElevation(panel, true);
      panel.style.transition = "none";

      if (inset !== null) {
        inset.style.transition = "none";
      }

      if (!layersPreparedRef.current) {
        layersPreparedRef.current = true;
        lastPanelTranslateRef.current = null;
        lastInsetTranslateRef.current = null;
      }

      return inset;
    },
    [resolveInset],
  );

  const writeDragTranslate = useCallback(
    (progress: number, width: number) => {
      const panel = panelRef.current;

      if (panel === null) {
        return;
      }

      const inset = layersPreparedRef.current
        ? resolveInset(panel)
        : prepareDragLayers(panel);

      const panelTranslate =
        progress >= 1 ? "0px" : formatPx(width * (1 - progress));

      if (lastPanelTranslateRef.current !== panelTranslate) {
        panel.style.translate = panelTranslate;
        lastPanelTranslateRef.current = panelTranslate;
      }

      if (inset !== null) {
        const insetTranslate =
          progress <= 0 ? "0px" : formatPx(-width * progress);

        if (lastInsetTranslateRef.current !== insetTranslate) {
          inset.style.translate = insetTranslate;
          lastInsetTranslateRef.current = insetTranslate;
        }
      }
    },
    [prepareDragLayers, resolveInset],
  );

  const flushDragFrame = useCallback(() => {
    const next = pendingDragProgressRef.current;
    pendingDragProgressRef.current = null;

    if (
      next !== null &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      writeDragTranslate(next.progress, next.width);
      pendingDragFrameIdRef.current =
        window.requestAnimationFrame(flushDragFrame);

      return;
    }

    pendingDragFrameIdRef.current = null;

    if (next !== null) {
      writeDragTranslate(next.progress, next.width);
    }
  }, [writeDragTranslate]);

  const scheduleDragProgress = useCallback(
    (progress: number, width: number) => {
      if (pendingDragFrameIdRef.current === null) {
        writeDragTranslate(progress, width);

        if (
          typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ) {
          pendingDragFrameIdRef.current =
            window.requestAnimationFrame(flushDragFrame);
        }

        return;
      }

      pendingDragProgressRef.current = { progress, width };
    },
    [flushDragFrame, writeDragTranslate],
  );

  const clearDragDomStyles = useCallback(() => {
    cancelPendingDragFrame();
    cancelOpenFallbackFrame();
    cancelActiveSettle();
    cancelActiveAnimations();
    motionRef.current = { kind: "idle" };
    layersPreparedRef.current = false;
    lastPanelTranslateRef.current = null;
    lastInsetTranslateRef.current = null;
    setCompactSecondaryPanelDragging(false);

    const panel = panelRef.current;

    if (panel !== null) {
      panel.removeAttribute("data-secondary-panel-dragging");
      panel.style.visibility = "";
      panel.style.translate = "";
      panel.style.transition = "";
      setShelfLayerElevation(panel, openRef.current);
    }

    const inset = draggedInsetRef.current;

    if (inset !== null) {
      inset.style.translate = "";
      inset.style.transition = "";
      draggedInsetRef.current = null;
    }
  }, [
    cancelActiveAnimations,
    cancelActiveSettle,
    cancelOpenFallbackFrame,
    cancelPendingDragFrame,
  ]);

  const applyCloseSettleStyles = useCallback(
    ({
      progress,
      width,
      settleMs,
    }: {
      progress: number;
      width: number;
      settleMs: number;
    }) => {
      cancelPendingDragFrame();
      cancelActiveAnimations();

      const panel = panelRef.current;

      if (panel === null) {
        return;
      }

      const inset = prepareDragLayers(panel);
      layersPreparedRef.current = false;
      lastPanelTranslateRef.current = null;
      lastInsetTranslateRef.current = null;

      const panelTranslate =
        progress >= 1 ? "0px" : formatPx(width * (1 - progress));

      const insetTranslate =
        progress <= 0 ? "0px" : formatPx(-width * progress);

      panel.style.translate = panelTranslate;
      panel.style.transition = getShelfSettleTransition(settleMs);

      if (inset !== null) {
        inset.style.translate = insetTranslate;
        inset.style.transition = dragSettleTransition(["translate"], settleMs);
      }

      motionRef.current = {
        kind: "settling",
        mode: "close",
        target: progress === 0 ? 0 : 1,
        cancel: () => undefined,
      };
    },
    [cancelActiveAnimations, cancelPendingDragFrame, prepareDragLayers],
  );

  const applyDragProgress = useCallback(
    ({
      progress,
      width,
      settling,
      settleMs,
    }: {
      progress: number;
      width: number;
      settling: boolean;
      settleMs: number;
    }) => {
      if (!settling) {
        scheduleDragProgress(progress, width);

        return;
      }

      applyCloseSettleStyles({ progress, width, settleMs });
    },
    [applyCloseSettleStyles, scheduleDragProgress],
  );

  const runOpenSwipeSettle = useCallback(
    (
      {
        from,
        target,
        width,
        velocityX,
        shouldOpen,
        hapticOnSettle,
      }: {
        from: number;
        target: 0 | 1;
        width: number;
        velocityX: number;
        shouldOpen: boolean;
        hapticOnSettle: boolean;
      },
      scheduleSettle: (settleMs: number, onSettled: () => void) => void,
    ) => {
      cancelPendingDragFrame();
      cancelOpenFallbackFrame();
      cancelActiveSettle();
      cancelActiveAnimations();

      const panel = panelRef.current;

      if (panel === null) {
        if (shouldOpen) {
          if (hapticOnSettle) {
            shellHaptic("impact-light");
          }

          onOpenRef.current?.();
        } else {
          clearDragDomStyles();
        }

        return;
      }

      const inset = prepareDragLayers(panel);
      layersPreparedRef.current = false;
      lastPanelTranslateRef.current = null;
      lastInsetTranslateRef.current = null;

      const settle = getShelfSettle(from, target, width, velocityX);

      panel.style.translate = target === 1 ? "0px" : formatPx(width);

      if (inset !== null) {
        inset.style.translate = target === 1 ? formatPx(-width) : "0px";
      }

      let done = false;
      let timeoutId: number | null = null;

      const clearSettleTimer = () => {
        if (timeoutId !== null && typeof window !== "undefined") {
          window.clearTimeout(timeoutId);
          timeoutId = null;
        }
      };

      const finishSettle = () => {
        if (done) return;
        done = true;
        clearSettleTimer();
        activeAnimationsRef.current = [];
        motionRef.current = { kind: "idle" };

        if (shouldOpen) {
          if (hapticOnSettle) {
            shellHaptic("impact-light");
          }

          pendingClearOnOpenRef.current = true;
          onOpenRef.current?.();

          const view =
            panel.ownerDocument.defaultView ??
            (typeof window === "undefined" ? null : window);

          if (
            view !== null &&
            typeof view.requestAnimationFrame === "function"
          ) {
            openFallbackFrameRef.current = view.requestAnimationFrame(() => {
              openFallbackFrameRef.current = null;

              if (pendingClearOnOpenRef.current && !openRef.current) {
                pendingClearOnOpenRef.current = false;
                clearDragDomStyles();
              }
            });
          }

          return;
        }

        clearDragDomStyles();
      };

      if (settle.durationMs <= 0) {
        panel.style.transition = "none";

        if (inset !== null) {
          inset.style.transition = "none";
        }

        finishSettle();

        return;
      }

      if (typeof panel.animate === "function") {
        panel.style.transition = "none";

        if (inset !== null) {
          inset.style.transition = "none";
        }

        const panelKeyframes = settle.positions.map((position) => {
          const progress = from + (target - from) * position;

          return { translate: formatPx(width * (1 - progress)) };
        });

        const insetKeyframes = settle.positions.map((position) => {
          const progress = from + (target - from) * position;

          return { translate: formatPx(-width * progress) };
        });

        const started: Animation[] = [];

        try {
          if (hasAnimatedChange(panelKeyframes)) {
            started.push(
              panel.animate(panelKeyframes, { duration: settle.durationMs }),
            );
          }

          if (
            inset !== null &&
            typeof inset.animate === "function" &&
            hasAnimatedChange(insetKeyframes)
          ) {
            started.push(
              inset.animate(insetKeyframes, { duration: settle.durationMs }),
            );
          }

          activeAnimationsRef.current = started;

          const cancelWaapi = () => {
            done = true;
            clearSettleTimer();
            cancelActiveAnimations();
          };

          motionRef.current = {
            kind: "settling",
            mode: "open",
            target,
            cancel: cancelWaapi,
          };

          if (
            started.length > 0 &&
            started.every(hasAnimationFinishedPromise)
          ) {
            if (typeof window !== "undefined") {
              timeoutId = window.setTimeout(
                finishSettle,
                settle.durationMs + SHELF_SETTLE_FALLBACK_BUFFER_MS,
              );
            }

            void Promise.allSettled(
              started.map((animation) => animation.finished),
            ).then(() => {
              finishSettle();
            });

            return;
          }

          scheduleSettle(settle.durationMs, finishSettle);

          return;
        } catch {
          for (const animation of started) {
            animation.cancel();
          }

          activeAnimationsRef.current = [];
        }
      }

      panel.style.transition = getShelfSettleTransition(settle.durationMs);

      if (inset !== null) {
        inset.style.transition = dragSettleTransition(
          ["translate"],
          settle.durationMs,
        );
      }

      motionRef.current = {
        kind: "settling",
        mode: "open",
        target,
        cancel: () => {
          done = true;
        },
      };

      scheduleSettle(settle.durationMs, finishSettle);
    },
    [
      cancelActiveAnimations,
      cancelActiveSettle,
      cancelOpenFallbackFrame,
      cancelPendingDragFrame,
      clearDragDomStyles,
      prepareDragLayers,
    ],
  );

  const settleOpenSwipe = useCallback(
    (
      session: HorizontalSwipeSession,
      event: Event,
      scheduleSettle: (settleMs: number, onSettled: () => void) => void,
    ) => {
      const velocityX = getShelfOpenReleaseVelocity(session, event.timeStamp);

      const projected =
        session.progress + projectGestureMomentum(-velocityX) / session.width;

      const shouldOpen = projected >= OPEN_SWIPE_THRESHOLD_RATIO;

      runOpenSwipeSettle(
        {
          from: session.progress,
          target: shouldOpen ? 1 : 0,
          width: session.width,
          velocityX,
          shouldOpen,
          hapticOnSettle:
            shouldOpen &&
            (event.type === "pointerup" || event.type === "touchend"),
        },
        scheduleSettle,
      );
    },
    [runOpenSwipeSettle],
  );

  const settleOpenSwipeRef = useRef<
    ((session: HorizontalSwipeSession, event: Event) => void) | null
  >(null);

  const cancelOpenSwipeRef = useRef<
    ((session: HorizontalSwipeSession, event: Event) => void) | null
  >(null);

  const {
    clearSession: clearOpenSwipeSession,
    clearSettle: clearOpenSwipeSettle,
    startSession: startOpenSwipeSession,
    scheduleSettle: scheduleOpenSwipeSettle,
  } = useHorizontalSwipeGesture({
    abortOnOppositeDirection: true,
    direction: "left",
    intentPx: OPEN_SWIPE_INTENT_PX,
    suppressClick: true,
    useEventTimeStamp: true,
    computeProgress: (deltaX, width, directionSign) =>
      Math.min(1, Math.max(0, (deltaX * directionSign) / width)),
    shouldAbortBeforeDrag: () =>
      !canSwipeOpenRef.current ||
      openRef.current ||
      isCompactSidebarDrawerShowing() ||
      isCompactSidebarDragging() ||
      hasOpenModal(),
    isInsideHorizontalScroller: (session) =>
      session.target !== null && isInsideHorizontalScrollRegion(session.target),
    onDragStart: (session) => {
      const panel = panelRef.current;

      const view =
        panel?.ownerDocument.defaultView ??
        (typeof window === "undefined" ? null : window);

      session.width = Math.max(panel?.clientWidth || view?.innerWidth || 1, 1);
      motionRef.current = { kind: "dragging", mode: "open" };
      setCompactSecondaryPanelDragging(true);

      if (panel !== null) {
        prepareDragLayers(panel);
      }

      onDragOpenStartRef.current?.();
    },
    onDragMove: (session) => {
      scheduleDragProgress(session.progress, session.width);
    },
    onDragEnd: (session, event) => {
      settleOpenSwipeRef.current?.(session, event);
    },
    onDragCancel: (session, event) => {
      cancelOpenSwipeRef.current?.(session, event);
    },
    onAbortedBeforeDrag: () => {
      if (motionRef.current.kind === "idle") {
        setCompactSecondaryPanelDragging(false);
      }
    },
    onUnmount: clearDragDomStyles,
  });

  useLayoutEffect(() => {
    settleOpenSwipeRef.current = (session, event) =>
      settleOpenSwipe(session, event, scheduleOpenSwipeSettle);
    cancelOpenSwipeRef.current = (session, event) => {
      if (
        document.hidden ||
        event.type === "blur" ||
        event.type === "pagehide"
      ) {
        clearOpenSwipeSettle();
        clearDragDomStyles();

        return;
      }

      runOpenSwipeSettle(
        {
          from: session.progress,
          target: 0,
          width: session.width,
          velocityX: 0,
          shouldOpen: false,
          hapticOnSettle: false,
        },
        scheduleOpenSwipeSettle,
      );
    };
  }, [
    clearDragDomStyles,
    clearOpenSwipeSettle,
    runOpenSwipeSettle,
    scheduleOpenSwipeSettle,
    settleOpenSwipe,
  ]);

  useLayoutEffect(() => {
    if (open) {
      if (pendingClearOnOpenRef.current) {
        pendingClearOnOpenRef.current = false;
        cancelOpenFallbackFrame();
        clearDragDomStyles();

        return;
      }

      if (motionRef.current.kind !== "idle") {
        clearOpenSwipeSession();
        clearOpenSwipeSettle();
        clearDragDomStyles();
      }

      return;
    }

    pendingClearOnOpenRef.current = false;
    cancelOpenFallbackFrame();

    if (
      motionRef.current.kind === "settling" &&
      motionRef.current.mode === "close"
    ) {
      const panel = panelRef.current;

      if (panel !== null) {
        panel.style.visibility = "visible";
        setShelfLayerElevation(panel, true);
      }
    }
  }, [
    cancelOpenFallbackFrame,
    clearDragDomStyles,
    clearOpenSwipeSession,
    clearOpenSwipeSettle,
    open,
  ]);

  useEffect(() => {
    if (!canSwipeOpen || open) {
      clearOpenSwipeSession();

      return;
    }

    const canStart = (x: number, y: number, target: EventTarget | null) => {
      if (
        !canSwipeOpenRef.current ||
        openRef.current ||
        isCompactSidebarDrawerShowing() ||
        isCompactSidebarDragging() ||
        hasOpenModal() ||
        !isOpenSwipeTarget(target)
      ) {
        return false;
      }

      const view =
        panelRef.current?.ownerDocument.defaultView ??
        (typeof window === "undefined" ? null : window);

      if (isBottomSystemGestureStart(y, view)) {
        return false;
      }

      if (
        view !== null &&
        view.document.documentElement.hasAttribute("data-native-tab-bar") &&
        x > view.innerWidth - HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX
      ) {
        return false;
      }

      const motion = motionRef.current;

      if (
        motion.kind === "settling" &&
        motion.mode === "open" &&
        motion.target === 1
      ) {
        return false;
      }

      return true;
    };

    const prepareNewStart = () => {
      clearOpenSwipeSettle();

      if (
        motionRef.current.kind === "settling" &&
        motionRef.current.target === 0
      ) {
        clearDragDomStyles();
      }
    };

    const getWidth = () =>
      Math.max(panelRef.current?.clientWidth || window.innerWidth || 1, 1);

    const handleTouchStart = (event: TouchEvent) => {
      if (event.defaultPrevented || event.touches.length !== 1) {
        return;
      }

      const touch = event.touches.item(0);

      if (
        touch === null ||
        !canStart(touch.clientX, touch.clientY, event.target)
      ) {
        return;
      }

      prepareNewStart();
      startOpenSwipeSession({
        input: "touch",
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        timeStamp: event.timeStamp,
        width: getWidth(),
        initialProgress: 0,
        target: event.target,
      });
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.defaultPrevented ||
        event.pointerType !== "touch" ||
        !event.isPrimary ||
        event.button !== 0 ||
        !canStart(event.clientX, event.clientY, event.target)
      ) {
        return;
      }

      prepareNewStart();
      startOpenSwipeSession({
        input: "pointer",
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        timeStamp: event.timeStamp,
        width: getWidth(),
        initialProgress: 0,
        target: event.target,
      });
    };

    document.addEventListener("touchstart", handleTouchStart, {
      capture: true,
      passive: true,
    });
    document.addEventListener("pointerdown", handlePointerDown, {
      capture: true,
      passive: true,
    });

    return () => {
      document.removeEventListener("touchstart", handleTouchStart, {
        capture: true,
      });
      document.removeEventListener("pointerdown", handlePointerDown, {
        capture: true,
      });
      clearOpenSwipeSession();
    };
  }, [
    canSwipeOpen,
    clearDragDomStyles,
    clearOpenSwipeSession,
    clearOpenSwipeSettle,
    open,
    startOpenSwipeSession,
  ]);

  const { beginPointerDrag, beginTouchDrag } = useHorizontalDismissDrag({
    direction: "right",
    dismissTiming: "immediate",
    enabled: open,
    getWidth: () => panelRef.current?.clientWidth ?? 0,
    onDragStart: () => {
      clearOpenSwipeSettle();
      cancelActiveSettle();
      cancelActiveAnimations();
      motionRef.current = { kind: "dragging", mode: "close" };
      setCompactSecondaryPanelDragging(true);

      const panel = panelRef.current;

      if (panel !== null) {
        prepareDragLayers(panel);
      }
    },
    onClear: clearDragDomStyles,
    onDismiss: () => {
      shellHaptic("impact-light");
      requestClose();
    },
    onProgress: applyDragProgress,
    resetKey: state,
    suppressClick: false,
  });

  const portalTarget = typeof document === "undefined" ? null : document.body;

  usePersistentOverlayFocus({
    open: open && portalTarget !== null,
    panelRef,
    requestClose,
  });

  useLayoutEffect(() => {
    if (open) return;
    const panel = panelRef.current;

    if (panel === null) return;

    if (hasTextSelectionWithin(panel)) {
      panel.ownerDocument.getSelection()?.removeAllRanges();
    }
  }, [open]);

  useLayoutEffect(() => {
    setCompactSecondaryPanelPresentation(state);

    return () => setCompactSecondaryPanelPresentation("closed");
  }, [state]);

  if (portalTarget === null) {
    return null;
  }

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      data-omnyo-portaled-overlay=""
      tabIndex={-1}
      inert={!open}
      data-testid="secondary-panel-shelf"
      data-state={state}
      style={{
        zIndex:
          state === "full"
            ? APP_OVERLAY_LAYER.secondaryPanelFullPage
            : APP_OVERLAY_LAYER.secondaryPanel,
      }}
      className={cn(
        "fixed inset-y-0 right-0 flex h-(--omnyo-shell-height) touch-pan-y flex-col overflow-hidden bg-sidebar pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)] outline-none [contain:layout_style] motion-safe:will-change-[translate]",
        "w-full translate-x-full data-[state=full]:translate-x-0",
        "data-[state=closed]:invisible",
      )}
      onPointerDown={beginPointerDrag}
      onTouchStart={beginTouchDrag}
    >
      <span id={labelId} className="sr-only">
        {srLabel}
      </span>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    </div>,
    portalTarget,
  );
}
