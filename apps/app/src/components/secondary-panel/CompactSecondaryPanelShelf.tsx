import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  dragSettleTransition,
  getDragSettleMs,
  MOTION_DURATION_MS,
  prefersReducedMotion,
  projectGestureMomentum,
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
  const [isShelfInteractive, setIsShelfInteractive] = useState(false);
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

  const clearDragDomStyles = useCallback(() => {
    setCompactSecondaryPanelDragging(false);

    const panel = panelRef.current;

    if (panel !== null) {
      panel.style.translate = "";
      panel.style.transition = "";
    }

    const inset = draggedInsetRef.current;

    if (inset !== null) {
      inset.style.translate = "";
      inset.style.transition = "";
      draggedInsetRef.current = null;
    }
  }, []);

  const clearDragStyles = useCallback(() => {
    clearDragDomStyles();
    setIsShelfInteractive(false);
  }, [clearDragDomStyles]);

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
      const panel = panelRef.current;

      if (panel === null) {
        return;
      }

      panel.style.translate = `${width * (1 - progress)}px`;
      panel.style.transition = settling
        ? getShelfSettleTransition(settleMs)
        : "none";

      const inset = panel.ownerDocument.querySelector('[data-sidebar="inset"]');

      if (inset instanceof HTMLElement) {
        draggedInsetRef.current = inset;
        inset.style.translate = `${-width * progress}px`;
        inset.style.transition = settling
          ? dragSettleTransition(["translate"], settleMs)
          : "none";
      }
    },
    [],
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
      const target = shouldOpen ? 1 : 0;

      const settleMs = getDragSettleMs(
        Math.abs(target - session.progress),
        prefersReducedMotion(),
        MOTION_DURATION_MS.drawer,
      );

      applyDragProgress({
        progress: target,
        width: session.width,
        settling: true,
        settleMs,
      });

      if (shouldOpen) {
        if (event.type === "pointerup" || event.type === "touchend") {
          shellHaptic("impact-light");
        }

        onOpenRef.current?.();
      }

      scheduleSettle(settleMs, clearDragStyles);
    },
    [applyDragProgress, clearDragStyles],
  );

  const settleOpenSwipeRef = useRef<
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
      const view =
        panelRef.current?.ownerDocument.defaultView ??
        (typeof window === "undefined" ? null : window);

      session.width = Math.max(
        panelRef.current?.clientWidth || view?.innerWidth || 1,
        1,
      );
      setCompactSecondaryPanelDragging(true);
      setIsShelfInteractive(true);
      onDragOpenStartRef.current?.();
    },
    onDragMove: (session) => {
      applyDragProgress({
        progress: session.progress,
        width: session.width,
        settling: false,
        settleMs: 0,
      });
    },
    onDragEnd: (session, event) => {
      settleOpenSwipeRef.current?.(session, event);
    },
    onDragCancel: (session, event) => {
      settleOpenSwipeRef.current?.(session, event);
    },
    onAbortedBeforeDrag: () => {
      setCompactSecondaryPanelDragging(false);
    },
    onUnmount: clearDragDomStyles,
  });

  useLayoutEffect(() => {
    settleOpenSwipeRef.current = (session, event) =>
      settleOpenSwipe(session, event, scheduleOpenSwipeSettle);
  }, [scheduleOpenSwipeSettle, settleOpenSwipe]);

  useEffect(() => {
    if (!canSwipeOpen || open) {
      clearOpenSwipeSession();

      return;
    }

    const canStart = (target: EventTarget | null) =>
      canSwipeOpenRef.current &&
      !openRef.current &&
      !isCompactSidebarDrawerShowing() &&
      !isCompactSidebarDragging() &&
      !hasOpenModal() &&
      isOpenSwipeTarget(target);

    const getWidth = () =>
      Math.max(panelRef.current?.clientWidth || window.innerWidth || 1, 1);

    const handleTouchStart = (event: TouchEvent) => {
      if (
        event.defaultPrevented ||
        event.touches.length !== 1 ||
        !canStart(event.target)
      ) {
        return;
      }

      const touch = event.touches.item(0);

      if (touch === null) return;
      clearOpenSwipeSettle();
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
        !canStart(event.target)
      ) {
        return;
      }

      clearOpenSwipeSettle();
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
      setCompactSecondaryPanelDragging(true);
      setIsShelfInteractive(true);
    },
    onClear: clearDragStyles,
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
          state === "full" || isShelfInteractive
            ? APP_OVERLAY_LAYER.secondaryPanelFullPage
            : APP_OVERLAY_LAYER.secondaryPanel,
      }}
      className={cn(
        "fixed inset-y-0 right-0 flex h-(--omnyo-shell-height) touch-pan-y flex-col overflow-hidden bg-sidebar pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)] outline-none",
        "w-full translate-x-full data-[state=full]:translate-x-0",
        !isShelfInteractive && "data-[state=closed]:invisible",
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
