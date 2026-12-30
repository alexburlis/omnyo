import { useStore } from "jotai";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  getDisclosureDurationMs,
  MOTION_EASE,
  usePrefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  observedBorderBoxBlockSize,
  observeSharedResize,
} from "@/lib/shared-resize-observer";
import { layoutAnimationInFlightCountAtom } from "./layoutAnimationAtoms.js";

const PAUSE_COLLAPSED_DESCENDANT_ANIMATIONS_CLASS =
  "[&_*]:![animation-play-state:paused]";

interface SnapState {
  restoreFrame: number | null;
}

const SNAP_TRANSITION_CLASS = "data-snap:transition-none!";

function enterSnapMode(target: HTMLElement): void {
  target.dataset.snap = "";
}

function exitSnapMode(target: HTMLElement): void {
  delete target.dataset.snap;
}

function scheduleRestore(target: HTMLElement, state: SnapState): void {
  if (state.restoreFrame !== null) {
    cancelAnimationFrame(state.restoreFrame);
  }

  state.restoreFrame = requestAnimationFrame(() => {
    state.restoreFrame = null;
    exitSnapMode(target);
  });
}

function applyHeight(
  target: HTMLElement,
  nextHeight: string,
  snap: boolean,
  state: SnapState,
): void {
  const currentHeightPx = parseFloat(target.style.height);
  const nextHeightPx = parseFloat(nextHeight);

  const heightDecreasing =
    Number.isFinite(currentHeightPx) &&
    Number.isFinite(nextHeightPx) &&
    nextHeightPx < currentHeightPx;

  if (snap || heightDecreasing) {
    enterSnapMode(target);
    scheduleRestore(target, state);
  }

  target.style.height = nextHeight;
}

function cleanupSnapState(target: HTMLElement | null, state: SnapState): void {
  if (state.restoreFrame !== null) {
    cancelAnimationFrame(state.restoreFrame);
    state.restoreFrame = null;
  }

  if (target) exitSnapMode(target);
}

function getObservedInnerHeight(
  entry: ResizeObserverEntry | undefined,
  inner: HTMLElement,
): number {
  const observed =
    entry === undefined ? undefined : observedBorderBoxBlockSize(entry);

  return observed ?? inner.offsetHeight;
}

interface HeightTransitionProps {
  visible: boolean;
  children: ReactNode;
}

export function HeightTransition({ visible, children }: HeightTransitionProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const store = useStore();
  const reducedMotion = usePrefersReducedMotion();
  const durationMs = getDisclosureDurationMs(visible);

  const transition = reducedMotion
    ? `opacity ${durationMs}ms ${MOTION_EASE.standard}`
    : `height ${durationMs}ms ${MOTION_EASE.smooth}, opacity ${durationMs}ms ${MOTION_EASE.smooth}`;

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const inner = innerRef.current;

    if (!wrapper || !inner) return;

    if (!visible) {
      wrapper.style.height = "0px";
    }

    if (typeof ResizeObserver === "undefined") {
      if (visible) wrapper.style.height = `${inner.offsetHeight}px`;

      return;
    }

    let lastWidth: number | null = null;
    let pendingVisibilitySnap = false;
    const snapState: SnapState = { restoreFrame: null };

    const unobserveInner = observeSharedResize(inner, {
      read: (entry) => {
        const width = entry?.contentRect?.width;

        const widthChanged =
          lastWidth !== null && width !== undefined && width !== lastWidth;

        const layoutAnimationActive =
          store.get(layoutAnimationInFlightCountAtom) > 0;

        const snap =
          widthChanged || pendingVisibilitySnap || layoutAnimationActive;

        pendingVisibilitySnap = false;

        if (width !== undefined) {
          lastWidth = width;
        }

        return {
          nextHeight: visible
            ? `${getObservedInnerHeight(entry, inner)}px`
            : "0px",
          snap,
        };
      },
      write: ({ nextHeight, snap }) => {
        applyHeight(wrapper, nextHeight, snap, snapState);
      },
    });

    const onVisibility = () => {
      if (!isDocumentVisible()) return;
      pendingVisibilitySnap = true;
      const nextHeight = visible ? `${inner.offsetHeight}px` : "0px";
      applyHeight(wrapper, nextHeight, true, snapState);
    };

    const unsubscribeFromDocumentVisibility =
      subscribeToDocumentVisibility(onVisibility);

    return () => {
      unobserveInner();
      unsubscribeFromDocumentVisibility();
      cleanupSnapState(wrapper, snapState);
    };
  }, [visible, store]);

  return (
    <div
      ref={wrapperRef}
      className={cn(
        SNAP_TRANSITION_CLASS,
        !visible && PAUSE_COLLAPSED_DESCENDANT_ANIMATIONS_CLASS,
      )}
      style={{
        overflowX: "visible",
        overflowY: "clip",
        opacity: visible ? 1 : 0,
        transition,
      }}
    >
      <div ref={innerRef} style={{ display: "flow-root" }}>
        {children}
      </div>
    </div>
  );
}
