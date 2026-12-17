import * as React from "react";
import { flushSync } from "react-dom";
import { Slot } from "@radix-ui/react-slot";

import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Button } from "@omnyo/shared-ui/button";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  LIST_HOVER_TRANSITION,
  prefersReducedMotion,
  projectGestureMomentum,
  springEasing,
  springPositionAt,
  type SpringMotion,
} from "@omnyo/shared-ui/motion";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import {
  clearPendingTouchTapHaptic,
  playInstantTouchTapHaptic,
  playSidebarTapHaptic,
} from "@/lib/visible-chat-haptics";
import { APP_OVERLAY_LAYER } from "./app-overlay-layers.js";
import {
  clearCompactSidebarClosePaintPending,
  markCompactSidebarClosePaintPending,
  setCompactSidebarDrawerShowing,
} from "./sidebar-mobile-drawer-visibility.js";
import { usePanelShelfState } from "./secondary-panel-shelf-visibility.js";
import {
  hasTextSelectionWithin,
  isHorizontallyScrollableElement,
} from "./gesture-dom.js";
import { useHorizontalDismissDrag } from "./use-horizontal-dismiss-drag.js";
import {
  HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX,
  useHorizontalSwipeGesture,
  type HorizontalSwipeSession,
} from "./use-horizontal-swipe-gesture.js";

const SIDEBAR_WIDTH = "16rem";

const SIDEBAR_MOBILE_VIEWPORT_FRACTION = 0.86;

const SIDEBAR_MOBILE_MAX_WIDTH_PX = 360;

const SIDEBAR_WIDTH_MOBILE = `min(${SIDEBAR_MOBILE_VIEWPORT_FRACTION * 100}vw, ${SIDEBAR_MOBILE_MAX_WIDTH_PX}px)`;

const SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX = 6;

/** Where the projected release point must land for the swipe to open. */
const SIDEBAR_MOBILE_SWIPE_OPEN_RATIO = 0.24;

/** Where the projected release point must land for a left swipe to close. */
const SIDEBAR_MOBILE_SWIPE_CLOSE_RATIO = 0.72;

/** Maximum pointer movement for a touch to count as a row tap. */
const SIDEBAR_MOBILE_TAP_SLOP_PX = 10;

/** Upper touch duration bound below long-press activation (`TOUCH_LONG_PRESS_MS`). */
const SIDEBAR_MOBILE_TAP_MAX_DURATION_MS = 450;

/** Safety timer cushion when waiting for compositor WAAPI settle promises. */
const SIDEBAR_MOBILE_SETTLE_FALLBACK_BUFFER_MS = 64;

const SIDEBAR_THREAD_TAP_OPT_IN_SELECTOR = "[data-sidebar-thread-tap]";

const SIDEBAR_THREAD_TAP_TARGET_SELECTOR =
  "[data-sidebar-thread-id], .ctf-row-surface, .ct-deck-head";

const SIDEBAR_THREAD_TAP_EXCLUDED_SELECTOR =
  'button, input, textarea, select, [contenteditable="true"], [data-row-action], .ctf-card-body';

/** A release after this long without movement carries no momentum. */
const SIDEBAR_MOBILE_SWIPE_MAX_IDLE_MS = 100;

export const SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS = 250;

/** The slowest the drawer ever moves by itself: after a tap or a gentle release. */
export const SIDEBAR_MOBILE_SPRING: SpringMotion = {
  response: 0.14,
  dampingRatio: 0.92,
  durationMs: 100,
};

/** The fastest flick still shows a few frames of travel. */
export const SIDEBAR_MOBILE_FLICK_MIN_MS = 50;

const SIDEBAR_MOBILE_MAX_RELEASE_VELOCITY = 30;

const SIDEBAR_MOBILE_SPRING_KEYFRAMES = 16;

/**
 * The panel drifts in this far while it sharpens and fades in. It also rests
 * here while closed (`-translate-x-16`): WebKit discards the painted layers of
 * a fully offscreen panel, and repainting them made rows pop in after opening.
 */
export const SIDEBAR_MOBILE_PANEL_SLIDE_PX = 64;

/** Subtle focus-pull scale at closed progress so the drawer racks into focus. */
const SIDEBAR_MOBILE_PANEL_FOCUS_SCALE = 0.975;

/**
 * Invisible, yet not zero: WebKit restyles every element in the panel when its
 * opacity leaves or reaches exactly 0, which held back the first frame.
 */
const SIDEBAR_MOBILE_PANEL_REST_OPACITY = 0.001;

/** The panel reaches full opacity ahead of rest so text is legible mid-swipe. */
const SIDEBAR_MOBILE_PANEL_OPACITY_LEAD = 0.72;

/** Total horizontal sweep (100vw viewport + 42vw feathered tail) of the frosted veil. */
const SIDEBAR_MOBILE_BACKDROP_SWEEP_VW = 142;

/** How far the page behind the open drawer zooms out. */
const SIDEBAR_MOBILE_INSET_SCALE = 0.96;

/** Fully frosted this early, so sharp page text never ghosts through half-faded glass. */
const SIDEBAR_MOBILE_BACKDROP_LEAD = 0.35;

/** The feathered gradient veil finishes its full-screen sweep slightly ahead of rest. */
const SIDEBAR_MOBILE_VEIL_LEAD = 0.8;

/** Fast initial veil fade-in during drag so the spatial feather carries the reveal. */
const SIDEBAR_MOBILE_VEIL_OPACITY_LEAD = 0.12;

const SIDEBAR_MOBILE_PANEL_SETTLE_PROPERTIES = [
  "translate",
  "scale",
  "opacity",
];

const SIDEBAR_MOBILE_BACKDROP_SETTLE_PROPERTIES = ["opacity"];

const SIDEBAR_MOBILE_VEIL_SETTLE_PROPERTIES = ["translate", "opacity"];

const SIDEBAR_MOBILE_INSET_SETTLE_PROPERTIES = ["scale"];

const SIDEBAR_MOBILE_WHEEL_SWIPE_OPEN_DISTANCE_PX = 90;

const SIDEBAR_MOBILE_WHEEL_SWIPE_RESET_MS = 250;

const SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS =
  "max-md:[transition:translate_var(--motion-duration-drawer)_var(--motion-ease-sheet)] motion-reduce:transition-none!";

const SIDEBAR_FRAME_CLASS =
  "bg-(--window-backdrop) pt-(--omnyo-window-frame-top) pr-[calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-right))] pb-(--omnyo-window-frame-bottom) [--omnyo-window-frame-top:calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-top))] [--omnyo-window-frame-lip:0.5rem] [--omnyo-window-frame-bottom:calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-bottom))]";

const SIDEBAR_FRAMED_PANEL_CLASS =
  "group-data-[framed]/sidebar-wrapper:top-[env(safe-area-inset-top)] group-data-[framed]/sidebar-wrapper:h-[calc(var(--omnyo-shell-height)_-_env(safe-area-inset-top)_-_var(--omnyo-window-frame-bottom))] group-data-[framed]/sidebar-wrapper:border-r-0! group-data-[framed]/sidebar-wrapper:bg-transparent";

const SIDEBAR_FRAMED_CARD_EDGE_CLASS =
  "border-y border-l border-(--card-edge) dark:shadow-[inset_0_1px_0_color-mix(in_oklab,var(--ink)_4%,transparent)]";

type SidebarMobileWidthStyle = React.CSSProperties & {
  "--sidebar-width-mobile": string;
};

const sidebarMobileWidthStyle: SidebarMobileWidthStyle = {
  "--sidebar-width-mobile": SIDEBAR_WIDTH_MOBILE,
};

function getSidebarMobilePanelWidth(): number {
  if (typeof window === "undefined") {
    return SIDEBAR_MOBILE_MAX_WIDTH_PX;
  }

  return Math.min(
    window.innerWidth * SIDEBAR_MOBILE_VIEWPORT_FRACTION,
    SIDEBAR_MOBILE_MAX_WIDTH_PX,
  );
}

type SidebarMobileSettle = {
  durationMs: number;
  easing: string;
  /** Spring positions at even steps, from 0 at release to 1 at rest. */
  positions: readonly number[];
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * The spring that carries the drawer from `from` to `to` progress. A
 * gesture's release velocity (px/s) becomes the spring's initial velocity,
 * so the drawer keeps the finger's speed instead of restarting from rest. A
 * flick fast enough to cover the rest sooner than the spring shortens it.
 */
function getSidebarMobileSettle(
  from: number,
  to: number,
  velocityX = 0,
): SidebarMobileSettle {
  if (prefersReducedMotion()) {
    return { durationMs: 0, easing: "", positions: [] };
  }

  const distance = to - from;

  const rawVelocity =
    Math.abs(distance) < 0.05
      ? 0
      : velocityX / getSidebarMobilePanelWidth() / distance;

  const initialVelocity = Math.min(
    SIDEBAR_MOBILE_MAX_RELEASE_VELOCITY,
    Math.max(-4, rawVelocity),
  );

  const durationMs =
    initialVelocity <= 0
      ? SIDEBAR_MOBILE_SPRING.durationMs
      : Math.round(
          Math.min(
            SIDEBAR_MOBILE_SPRING.durationMs,
            Math.max(SIDEBAR_MOBILE_FLICK_MIN_MS, 1000 / initialVelocity),
          ),
        );

  const spring: SpringMotion = {
    ...SIDEBAR_MOBILE_SPRING,
    response:
      (SIDEBAR_MOBILE_SPRING.response * durationMs) /
      SIDEBAR_MOBILE_SPRING.durationMs,
    durationMs,
  };

  /**
   * The spring is a touch short of rest when time is up. Stretching it to land
   * exactly spreads the travel over every frame instead of ending in a snap.
   */
  const landed = springPositionAt(spring, durationMs / 1000, initialVelocity);

  return {
    durationMs,
    easing: springEasing(spring, initialVelocity),
    positions: Array.from(
      { length: SIDEBAR_MOBILE_SPRING_KEYFRAMES + 1 },
      (_, index) =>
        index === SIDEBAR_MOBILE_SPRING_KEYFRAMES
          ? 1
          : springPositionAt(
              spring,
              (durationMs * index) / SIDEBAR_MOBILE_SPRING_KEYFRAMES / 1000,
              initialVelocity,
            ) / landed,
    ),
  };
}

function sidebarMobileTransition(
  properties: readonly string[],
  settle: SidebarMobileSettle | null,
): string {
  if (settle === null || settle.durationMs <= 0) return "none";

  return properties
    .map((property) => `${property} ${settle.durationMs}ms ${settle.easing}`)
    .join(", ");
}

type SidebarMobileMotionNodes = {
  panel: HTMLElement | null;
  backdrop: HTMLElement | null;
  veil: HTMLElement | null;
  inset: HTMLElement | null;
};

let cachedSidebarMobileNodes: SidebarMobileMotionNodes = {
  panel: null,
  backdrop: null,
  veil: null,
  inset: null,
};

type SidebarMobileDragLayerState = {
  active: boolean;
  layersPrepared: boolean;
  panelNode: HTMLElement | null;
  backdropNode: HTMLElement | null;
  veilNode: HTMLElement | null;
  insetNode: HTMLElement | null;
  panelTranslate: string | null;
  panelScale: string | null;
  panelOpacity: string | null;
  panelClosing: boolean | null;
  backdropOpacity: string | null;
  backdropPointerEvents: string | null;
  veilTranslate: string | null;
  veilOpacity: string | null;
  insetScale: string | null;
};

function createIdleDragLayerState(): SidebarMobileDragLayerState {
  return {
    active: false,
    layersPrepared: false,
    panelNode: null,
    backdropNode: null,
    veilNode: null,
    insetNode: null,
    panelTranslate: null,
    panelScale: null,
    panelOpacity: null,
    panelClosing: null,
    backdropOpacity: null,
    backdropPointerEvents: null,
    veilTranslate: null,
    veilOpacity: null,
    insetScale: null,
  };
}

let dragLayerState: SidebarMobileDragLayerState = createIdleDragLayerState();

type ActiveSidebarMobilePrime = {
  frame1Id: number | null;
  frame2Id: number | null;
  nodes: SidebarMobileMotionNodes;
};

let activeSidebarMobilePrime: ActiveSidebarMobilePrime | null = null;

function restoreSidebarMobilePrimeStyles(nodes: SidebarMobileMotionNodes) {
  const { panel, backdrop, veil, inset } = nodes;

  if (backdrop !== null) {
    backdrop.removeAttribute("data-vaul-animate");
    backdrop.style.opacity = "";
    backdrop.style.pointerEvents = "";
    backdrop.style.transition = "";
  }

  if (veil !== null) {
    veil.removeAttribute("data-vaul-animate");
    veil.style.translate = "";
    veil.style.opacity = "";
    veil.style.transition = "";
  }

  if (panel !== null) {
    panel.removeAttribute("data-vaul-animate");
    panel.style.translate = "";
    panel.style.scale = "";
    panel.style.opacity = "";
    panel.style.pointerEvents = "";
    panel.style.transition = "";
  }

  if (inset !== null) {
    inset.style.scale = "";
    inset.style.transition = "";
  }
}

function cancelSidebarMobilePrime() {
  const prime = activeSidebarMobilePrime;

  if (prime === null) {
    return;
  }

  activeSidebarMobilePrime = null;

  if (
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
  ) {
    if (prime.frame1Id !== null) {
      window.cancelAnimationFrame(prime.frame1Id);
    }

    if (prime.frame2Id !== null) {
      window.cancelAnimationFrame(prime.frame2Id);
    }
  }

  restoreSidebarMobilePrimeStyles(prime.nodes);
}

/**
 * Warms WebKit/CoreAnimation `CABackdropLayer` shader compilation and sidebar
 * display-list rasterization in one invisible paint cycle after lazy
 * realization, then restores completely clean zero-idle-cost DOM state.
 */
function primeSidebarMobileLayersOnce() {
  if (
    typeof window === "undefined" ||
    typeof window.requestAnimationFrame !== "function" ||
    prefersReducedMotion() ||
    dragLayerState.active
  ) {
    return;
  }

  cancelSidebarMobilePrime();

  const nodes = getSidebarMobileMotionNodes();
  const { panel, backdrop, veil, inset } = nodes;

  if (panel === null || backdrop === null || veil === null) {
    return;
  }

  backdrop.setAttribute("data-vaul-animate", "false");
  backdrop.style.transition = "none";
  backdrop.style.opacity = "0.001";
  backdrop.style.pointerEvents = "none";

  veil.setAttribute("data-vaul-animate", "false");
  veil.style.transition = "none";
  veil.style.translate = `-${SIDEBAR_MOBILE_BACKDROP_SWEEP_VW}vw`;
  veil.style.opacity = "0.001";

  panel.setAttribute("data-vaul-animate", "false");
  panel.style.transition = "none";
  panel.style.translate = `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`;
  panel.style.scale = String(SIDEBAR_MOBILE_PANEL_FOCUS_SCALE);
  panel.style.opacity = "0.001";
  panel.style.pointerEvents = "none";

  if (inset !== null) {
    inset.style.transition = "none";
    inset.style.scale = "0.9999";
  }

  const prime: ActiveSidebarMobilePrime = {
    frame1Id: null,
    frame2Id: null,
    nodes,
  };

  activeSidebarMobilePrime = prime;

  prime.frame1Id = window.requestAnimationFrame(() => {
    if (activeSidebarMobilePrime !== prime) {
      return;
    }

    prime.frame1Id = null;
    prime.frame2Id = window.requestAnimationFrame(() => {
      if (activeSidebarMobilePrime !== prime) {
        return;
      }

      activeSidebarMobilePrime = null;
      restoreSidebarMobilePrimeStyles(prime.nodes);
    });
  });
}

let activeSpringAnimations: Animation[] = [];

function cancelSidebarMobileSpringAnimations() {
  if (activeSpringAnimations.length === 0) {
    return;
  }

  const animations = activeSpringAnimations;
  activeSpringAnimations = [];

  for (const animation of animations) {
    animation.cancel();
  }
}

let pendingDragFrameId: number | null = null;

let pendingDragProgress: number | null = null;

function cancelSidebarMobileDragFrame() {
  if (
    pendingDragFrameId !== null &&
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
  ) {
    window.cancelAnimationFrame(pendingDragFrameId);
  }

  pendingDragFrameId = null;
  pendingDragProgress = null;
}

function flushSidebarMobileDragFrame() {
  const next = pendingDragProgress;
  pendingDragProgress = null;

  if (
    next !== null &&
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function"
  ) {
    applySidebarMobileDragStyles({ progress: next, settle: null });
    pendingDragFrameId = window.requestAnimationFrame(
      flushSidebarMobileDragFrame,
    );

    return;
  }

  pendingDragFrameId = null;

  if (next !== null) {
    applySidebarMobileDragStyles({ progress: next, settle: null });
  }
}

function scheduleSidebarMobileDragProgress(progress: number) {
  if (pendingDragFrameId === null) {
    applySidebarMobileDragStyles({ progress, settle: null });

    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      pendingDragFrameId = window.requestAnimationFrame(
        flushSidebarMobileDragFrame,
      );
    }

    return;
  }

  pendingDragProgress = progress;
}

function isCachedMotionElementValid(
  element: HTMLElement | null,
  doc: Document,
): element is HTMLElement {
  return (
    element !== null && element.isConnected && element.ownerDocument === doc
  );
}

function resolveCachedMotionNode(
  cached: HTMLElement | null,
  selector: string,
  root: ParentNode,
  doc: Document,
): HTMLElement | null {
  if (isCachedMotionElementValid(cached, doc)) {
    return cached;
  }

  const found = root.querySelector(selector);

  return found instanceof HTMLElement ? found : null;
}

function getSidebarMobileMotionNodes(): SidebarMobileMotionNodes {
  if (typeof document === "undefined") {
    return {
      panel: null,
      backdrop: null,
      veil: null,
      inset: null,
    };
  }

  const panel = resolveCachedMotionNode(
    cachedSidebarMobileNodes.panel,
    '[data-sidebar="panel"][data-vaul-drawer-direction]',
    document,
    document,
  );

  const backdrop = resolveCachedMotionNode(
    cachedSidebarMobileNodes.backdrop,
    "[data-sidebar-mobile-backdrop]",
    document,
    document,
  );

  const veil = resolveCachedMotionNode(
    cachedSidebarMobileNodes.veil,
    "[data-sidebar-mobile-veil]",
    document,
    document,
  );

  const inset = resolveCachedMotionNode(
    cachedSidebarMobileNodes.inset,
    '[data-sidebar="inset"]',
    document,
    document,
  );

  cachedSidebarMobileNodes = { panel, backdrop, veil, inset };

  return cachedSidebarMobileNodes;
}

type SidebarMobileLayerValues = {
  clamped: number;
  backdropOpacity: string;
  backdropPointerEvents: string;
  veilTranslate: string;
  veilOpacity: string;
  panelTranslate: string;
  panelScale: string;
  panelOpacity: string;
  insetScale: string | null;
};

function computeSidebarMobileLayerValues({
  progress,
  reducedMotion,
  useDragVeilOpacity,
}: {
  progress: number;
  reducedMotion: boolean;
  useDragVeilOpacity: boolean;
}): SidebarMobileLayerValues {
  const clamped = clamp01(progress);
  const backdropLead = clamp01(clamped / SIDEBAR_MOBILE_BACKDROP_LEAD);
  const veilProgress = clamp01(clamped / SIDEBAR_MOBILE_VEIL_LEAD);

  const veilOpacity = reducedMotion
    ? clamped
    : useDragVeilOpacity
      ? clamp01(clamped / SIDEBAR_MOBILE_VEIL_OPACITY_LEAD)
      : clamped;

  const panelOpacity = Math.max(
    SIDEBAR_MOBILE_PANEL_REST_OPACITY,
    clamp01(clamped / SIDEBAR_MOBILE_PANEL_OPACITY_LEAD),
  );

  const panelScale = reducedMotion
    ? 1
    : SIDEBAR_MOBILE_PANEL_FOCUS_SCALE +
      (1 - SIDEBAR_MOBILE_PANEL_FOCUS_SCALE) * clamped;

  return {
    clamped,
    backdropOpacity: String(backdropLead),
    backdropPointerEvents: clamped > 0 ? "auto" : "none",
    veilTranslate: reducedMotion
      ? "0px"
      : veilProgress <= 0
        ? `-${SIDEBAR_MOBILE_BACKDROP_SWEEP_VW}vw`
        : veilProgress >= 1
          ? "0vw"
          : `${(-SIDEBAR_MOBILE_BACKDROP_SWEEP_VW * (1 - veilProgress)).toFixed(2)}vw`,
    veilOpacity: String(veilOpacity),
    panelTranslate: reducedMotion
      ? "0px"
      : clamped <= 0
        ? `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`
        : clamped >= 1
          ? "0px"
          : `${(-SIDEBAR_MOBILE_PANEL_SLIDE_PX * (1 - clamped)).toFixed(2)}px`,
    panelScale: reducedMotion ? "" : clamped >= 1 ? "1" : panelScale.toFixed(4),
    panelOpacity: String(panelOpacity),
    insetScale: reducedMotion
      ? null
      : String(1 - (1 - SIDEBAR_MOBILE_INSET_SCALE) * clamped),
  };
}

/**
 * Drives every layer of the compact drawer from one progress value: a
 * full-viewport frosted blur layer softens the zooming chat while a separate
 * feathered gradient veil sweeps smoothly from left to right (zero hard edge
 * mid-swipe, uniform edge-to-edge glass once open) and the borderless menu
 * scales into place cleanly on the GPU compositor. `settle` null tracks a
 * finger 1:1; otherwise each layer springs to the target.
 */
function applySidebarMobileDragStyles({
  progress,
  settle,
  pinForSettle = false,
  nodes = getSidebarMobileMotionNodes(),
}: {
  progress: number;
  settle: SidebarMobileSettle | null;
  pinForSettle?: boolean;
  nodes?: ReturnType<typeof getSidebarMobileMotionNodes>;
}) {
  cancelSidebarMobilePrime();

  if (!pinForSettle || settle !== null) {
    cancelSidebarMobileSpringAnimations();
  }

  if (settle !== null || pinForSettle) {
    cancelSidebarMobileDragFrame();
  }

  const { panel, backdrop, veil, inset } = nodes;

  const isLiveDrag = settle === null && !pinForSettle;

  const nodesChanged =
    dragLayerState.panelNode !== panel ||
    dragLayerState.backdropNode !== backdrop ||
    dragLayerState.veilNode !== veil ||
    dragLayerState.insetNode !== inset;

  const needsStaticSetup =
    !dragLayerState.layersPrepared || !isLiveDrag || nodesChanged;

  const reducedMotion = prefersReducedMotion();

  dragLayerState.active = true;
  dragLayerState.layersPrepared = isLiveDrag;

  if (needsStaticSetup) {
    dragLayerState.panelNode = panel;
    dragLayerState.backdropNode = backdrop;
    dragLayerState.veilNode = veil;
    dragLayerState.insetNode = inset;
    dragLayerState.panelTranslate = null;
    dragLayerState.panelScale = null;
    dragLayerState.panelOpacity = null;
    dragLayerState.panelClosing = null;
    dragLayerState.backdropOpacity = null;
    dragLayerState.backdropPointerEvents = null;
    dragLayerState.veilTranslate = null;
    dragLayerState.veilOpacity = null;
    dragLayerState.insetScale = null;
  }

  const values = computeSidebarMobileLayerValues({
    progress,
    reducedMotion,
    useDragVeilOpacity: settle === null,
  });

  if (panel !== null) {
    if (needsStaticSetup) {
      panel.setAttribute("data-vaul-animate", "false");
      panel.style.transition = sidebarMobileTransition(
        SIDEBAR_MOBILE_PANEL_SETTLE_PROPERTIES,
        settle,
      );
    }

    if (dragLayerState.panelTranslate !== values.panelTranslate) {
      panel.style.translate = values.panelTranslate;
      dragLayerState.panelTranslate = values.panelTranslate;
    }

    if (dragLayerState.panelScale !== values.panelScale) {
      panel.style.scale = values.panelScale;
      dragLayerState.panelScale = values.panelScale;
    }

    if (dragLayerState.panelOpacity !== values.panelOpacity) {
      panel.style.opacity = values.panelOpacity;
      dragLayerState.panelOpacity = values.panelOpacity;
    }

    const isClosing = values.clamped === 0;

    if (dragLayerState.panelClosing !== isClosing) {
      if (isClosing) {
        panel.setAttribute("data-sidebar-mobile-closing", "true");
      } else {
        panel.removeAttribute("data-sidebar-mobile-closing");
      }

      dragLayerState.panelClosing = isClosing;
    }
  }

  if (backdrop !== null) {
    if (needsStaticSetup) {
      backdrop.setAttribute("data-vaul-animate", "false");
      backdrop.style.transition = sidebarMobileTransition(
        SIDEBAR_MOBILE_BACKDROP_SETTLE_PROPERTIES,
        settle,
      );
    }

    if (dragLayerState.backdropOpacity !== values.backdropOpacity) {
      backdrop.style.opacity = values.backdropOpacity;
      dragLayerState.backdropOpacity = values.backdropOpacity;
    }

    if (dragLayerState.backdropPointerEvents !== values.backdropPointerEvents) {
      backdrop.style.pointerEvents = values.backdropPointerEvents;
      dragLayerState.backdropPointerEvents = values.backdropPointerEvents;
    }
  }

  if (veil !== null) {
    if (needsStaticSetup) {
      veil.setAttribute("data-vaul-animate", "false");

      if (settle === null || settle.durationMs <= 0) {
        veil.style.transition = "none";
      } else if (!reducedMotion && values.clamped >= 1) {
        veil.style.transition = `translate ${settle.durationMs}ms ${settle.easing}, opacity ${Math.min(75, settle.durationMs)}ms ease-out`;
      } else {
        veil.style.transition = sidebarMobileTransition(
          SIDEBAR_MOBILE_VEIL_SETTLE_PROPERTIES,
          settle,
        );
      }
    }

    if (dragLayerState.veilTranslate !== values.veilTranslate) {
      veil.style.translate = values.veilTranslate;
      dragLayerState.veilTranslate = values.veilTranslate;
    }

    if (dragLayerState.veilOpacity !== values.veilOpacity) {
      veil.style.opacity = values.veilOpacity;
      dragLayerState.veilOpacity = values.veilOpacity;
    }
  }

  if (inset !== null && values.insetScale !== null) {
    if (needsStaticSetup) {
      inset.style.transition = sidebarMobileTransition(
        SIDEBAR_MOBILE_INSET_SETTLE_PROPERTIES,
        settle,
      );
    }

    if (dragLayerState.insetScale !== values.insetScale) {
      inset.style.scale = values.insetScale;
      dragLayerState.insetScale = values.insetScale;
    }
  }
}

function clearSidebarMobileDragStyles({
  cancelPanelAnimations = true,
}: {
  cancelPanelAnimations?: boolean;
} = {}) {
  cancelSidebarMobileDragFrame();
  clearCompactSidebarClosePaintPending();

  if (cancelPanelAnimations) {
    cancelSidebarMobileSpringAnimations();
  } else if (activeSpringAnimations.length > 0) {
    activeSpringAnimations = activeSpringAnimations.filter(
      (animation) => animation.playState !== "finished",
    );
  }

  if (!dragLayerState.active) {
    return;
  }

  dragLayerState = createIdleDragLayerState();

  const { panel, backdrop, veil, inset } = getSidebarMobileMotionNodes();

  if (panel !== null) {
    panel.removeAttribute("data-vaul-animate");
    panel.removeAttribute("data-sidebar-mobile-closing");
    panel.style.translate = "";
    panel.style.scale = "";
    panel.style.opacity = "";
    panel.style.transition = "";
  }

  if (backdrop !== null) {
    backdrop.removeAttribute("data-vaul-animate");
    backdrop.style.opacity = "";
    backdrop.style.transition = "";
    backdrop.style.pointerEvents = "";
  }

  if (veil !== null) {
    veil.removeAttribute("data-vaul-animate");
    veil.style.translate = "";
    veil.style.opacity = "";
    veil.style.transition = "";
  }

  if (inset !== null) {
    inset.style.scale = "";
    inset.style.transition = "";
  }

  if (
    cancelPanelAnimations &&
    panel !== null &&
    typeof panel.getAnimations === "function"
  ) {
    for (const animation of panel.getAnimations()) {
      animation.cancel();
    }
  }
}

function hasAnimationFinishedPromise(animation: Animation): boolean {
  return (
    typeof (animation as { finished?: Promise<unknown> }).finished?.then ===
    "function"
  );
}

/**
 * Waits for active WAAPI compositor spring animations when `.finished` promises
 * are supported, bounded by a fallback timer, or falls back to `setTimeout`.
 */
function scheduleMobileSettle(
  settleMs: number,
  onComplete: () => void,
): () => void {
  let done = false;
  let timeoutId: number | null = null;

  const cancel = () => {
    done = true;

    if (timeoutId !== null && typeof window !== "undefined") {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  const finish = () => {
    if (done) {
      return;
    }

    cancel();
    onComplete();
  };

  const animations = activeSpringAnimations;

  const hasFinishedPromises =
    animations.length > 0 && animations.every(hasAnimationFinishedPromise);

  if (hasFinishedPromises) {
    if (typeof window !== "undefined") {
      timeoutId = window.setTimeout(
        finish,
        settleMs + SIDEBAR_MOBILE_SETTLE_FALLBACK_BUFFER_MS,
      );
    }

    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      finish();
    });

    return cancel;
  }

  if (typeof window !== "undefined") {
    timeoutId = window.setTimeout(finish, settleMs);
  }

  return cancel;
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

/**
 * Springs the drawer between rest states for taps or swipe settles. Uses WAAPI
 * animations over settled target inline styles when available to avoid a
 * synchronous style/layout flush (`getComputedStyle`) before Frame 1, falling
 * back to CSS transitions when WAAPI is unavailable.
 *
 * The spring is sampled into keyframes instead of a `linear()` easing: WebKit
 * runs any effect eased by `linear()` stops on the main thread, so a React
 * commit during the slide would freeze it.
 */
function springSidebarMobileProgress(
  from: number,
  to: number,
  velocityX = 0,
): number {
  cancelSidebarMobilePrime();
  cancelSidebarMobileSpringAnimations();
  const nodes = getSidebarMobileMotionNodes();
  const settle = getSidebarMobileSettle(from, to, velocityX);

  if (settle.durationMs <= 0) {
    applySidebarMobileDragStyles({
      progress: to,
      settle: null,
      pinForSettle: true,
      nodes,
    });

    return 0;
  }

  if (nodes.panel !== null && typeof nodes.panel.animate === "function") {
    const frames = settle.positions.map((position) =>
      computeSidebarMobileLayerValues({
        progress: from + (to - from) * position,
        reducedMotion: false,
        useDragVeilOpacity: true,
      }),
    );

    const started: Animation[] = [];

    const startAnimation = (
      element: HTMLElement | null,
      toKeyframe: (frame: SidebarMobileLayerValues) => Keyframe,
    ) => {
      if (element === null || typeof element.animate !== "function") {
        return;
      }

      const keyframes = frames.map(toKeyframe);

      if (!hasAnimatedChange(keyframes)) {
        return;
      }

      started.push(
        element.animate(keyframes, {
          duration: settle.durationMs,
        }),
      );
    };

    try {
      applySidebarMobileDragStyles({
        progress: to,
        settle: null,
        pinForSettle: true,
        nodes,
      });

      startAnimation(nodes.panel, (frame) => ({
        translate: frame.panelTranslate,
        scale: frame.panelScale,
        opacity: frame.panelOpacity,
      }));

      startAnimation(nodes.backdrop, (frame) => ({
        opacity: frame.backdropOpacity,
      }));

      startAnimation(nodes.veil, (frame) => ({
        translate: frame.veilTranslate,
        opacity: frame.veilOpacity,
      }));

      startAnimation(nodes.inset, (frame) => ({ scale: frame.insetScale }));

      activeSpringAnimations = started;

      return settle.durationMs;
    } catch {
      for (const animation of started) {
        animation.cancel();
      }

      activeSpringAnimations = [];
    }
  }

  applySidebarMobileDragStyles({
    progress: from,
    settle: null,
    pinForSettle: true,
    nodes,
  });

  if (nodes.panel !== null) {
    void window.getComputedStyle(nodes.panel).opacity;
  }

  applySidebarMobileDragStyles({
    progress: to,
    settle,
    nodes,
  });

  return settle.durationMs;
}

function isNativeTabBackSwipeStart(clientX: number): boolean {
  return (
    document.documentElement.hasAttribute("data-native-tab-bar") &&
    clientX < HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX
  );
}

function sidebarOpenThreshold(session: HorizontalSwipeSession): number {
  const travel = Math.min(session.width, window.innerWidth - session.startX);

  return (
    Math.max(
      SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX,
      travel * SIDEBAR_MOBILE_SWIPE_OPEN_RATIO,
    ) / session.width
  );
}

/** The release velocity, or none when the finger rested before lifting. */
function getSidebarMobileReleaseVelocity(
  session: HorizontalSwipeSession,
  releaseTimeMs: number,
): number {
  return releaseTimeMs - session.lastTime <= SIDEBAR_MOBILE_SWIPE_MAX_IDLE_MS
    ? session.velocityX
    : 0;
}

/**
 * Opens when the point the drawer would coast to under scroll-view
 * deceleration passes the threshold, as UIKit projects a flick's momentum
 * to pick the nearest resting state.
 */
function shouldOpenSidebarMobileSwipe(
  session: HorizontalSwipeSession,
  releaseVelocityX: number,
): boolean {
  const projected =
    session.progress + projectGestureMomentum(releaseVelocityX) / session.width;

  return projected >= sidebarOpenThreshold(session);
}

function shouldCloseSidebarMobileSwipe(
  session: HorizontalSwipeSession,
  releaseVelocityX: number,
): boolean {
  const projected =
    session.progress + projectGestureMomentum(releaseVelocityX) / session.width;

  return projected <= SIDEBAR_MOBILE_SWIPE_CLOSE_RATIO;
}

function isInsideHorizontalScrollRegion(target: Element): boolean {
  let element: Element | null = target;

  while (element !== null) {
    if (isHorizontallyScrollableElement(element)) {
      return true;
    }

    if (
      element.matches('[data-sidebar="inset"], [data-sidebar-mobile-backdrop]')
    ) {
      return false;
    }

    element = element.parentElement;
  }

  return false;
}

function getSidebarSwipeSelectionRoot(
  target: EventTarget | null,
): Element | null {
  return target instanceof Element
    ? target.closest("[data-sidebar-swipe-selectable]")
    : null;
}

function shouldIgnoreSidebarSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  if (
    target.closest(
      [
        "input",
        "textarea",
        "select",
        '[contenteditable="true"]',
        '[role="slider"]',
        '[data-sidebar="panel"]',
        '[data-sidebar="trigger"]',
        "[data-vaul-drawer]",
        "[data-vaul-no-drag]",
        "[data-no-sidebar-swipe]",
      ].join(", "),
    ) !== null
  ) {
    return true;
  }

  const selectionRoot = getSidebarSwipeSelectionRoot(target);

  return selectionRoot !== null && hasTextSelectionWithin(selectionRoot);
}

function isSidebarInsetSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  const ownerDocument = target.ownerDocument;

  const isDocumentRootTarget =
    target === ownerDocument.body || target === ownerDocument.documentElement;

  if (
    isDocumentRootTarget &&
    ownerDocument.querySelector(
      '[data-sidebar="panel"][data-state="closed"]',
    ) !== null
  ) {
    return true;
  }

  return (
    target.closest(
      '[data-sidebar="inset"], [data-sidebar-mobile-backdrop][data-state="closed"]',
    ) !== null
  );
}

function scheduleSidebarMobileRealization(realize: () => void): () => void {
  let settled = false;
  let idleHandle: number | null = null;
  let firstFrame: number | null = null;
  let secondFrame: number | null = null;

  const cancel = () => {
    if (idleHandle !== null) {
      window.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }

    if (firstFrame !== null) {
      window.cancelAnimationFrame(firstFrame);
      firstFrame = null;
    }

    if (secondFrame !== null) {
      window.cancelAnimationFrame(secondFrame);
      secondFrame = null;
    }

    window.clearTimeout(timeout);
  };

  const run = () => {
    if (settled) {
      return;
    }

    settled = true;
    cancel();
    realize();
  };

  const timeout = window.setTimeout(run, SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS);

  if (typeof window.requestIdleCallback === "function") {
    idleHandle = window.requestIdleCallback(
      () => {
        idleHandle = null;
        run();
      },
      { timeout: SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS },
    );
  } else {
    firstFrame = window.requestAnimationFrame(() => {
      firstFrame = null;
      secondFrame = window.requestAnimationFrame(() => {
        secondFrame = null;
        run();
      });
    });
  }

  return () => {
    settled = true;
    cancel();
  };
}

type MobileSidebarMotionDirection = "opening" | "closing" | null;

type MobileCloseSpringState =
  | { phase: "idle" }
  | { phase: "closing"; requestId: number };

type SidebarActionsContext = {
  setOpen: (open: boolean | ((value: boolean) => boolean)) => void;
  setOpenMobile: React.Dispatch<React.SetStateAction<boolean>>;
  openMobileSidebar: () => void;
  closeMobileSidebar: () => void;
  settleMobileSwipe: (
    shouldOpen: boolean,
    fromProgress: number,
    velocityX: number,
    options?: { hapticOnSettle?: boolean },
  ) => void;
  ensureMobileSidebarRealized: () => void;
  setSuppressMobileOpenAnimation: React.Dispatch<React.SetStateAction<boolean>>;
  setSuppressMobileCloseAnimation: React.Dispatch<
    React.SetStateAction<boolean>
  >;
  getMobileMotionDirection: () => MobileSidebarMotionDirection;
  toggleSidebar: () => void;
  cancelMobileMotion: () => void;
  registerMobileMotion: (
    direction: MobileSidebarMotionDirection,
    cancel: (() => void) | null,
  ) => void;
};

type SidebarMobileRenderStateContext = {
  isMobileSidebarRealized: boolean;
  suppressMobileOpenAnimation: boolean;
  suppressMobileCloseAnimation: boolean;
};

const SidebarCompactViewportContext = React.createContext<boolean | null>(null);

const SidebarDesktopOpenContext = React.createContext<boolean | null>(null);

const SidebarMobileOpenContext = React.createContext<boolean | null>(null);

const SidebarMobileClosingContext = React.createContext<boolean | null>(null);

const SidebarMobileRenderStateContext =
  React.createContext<SidebarMobileRenderStateContext | null>(null);

const SidebarActionsContext = React.createContext<SidebarActionsContext | null>(
  null,
);

const SidebarWidthContext = React.createContext<string>(SIDEBAR_WIDTH);

const SidebarShowingContext = React.createContext<boolean | null>(null);

function useRequiredSidebarSlice<T>(
  context: React.Context<T | null>,
  hookName: string,
): T {
  const value = React.useContext(context);

  if (value === null) {
    throw new Error(`${hookName} must be used within a SidebarProvider.`);
  }

  return value;
}

function useIsSidebarCompactViewport(): boolean {
  return useRequiredSidebarSlice(
    SidebarCompactViewportContext,
    "useIsSidebarCompactViewport",
  );
}

function useSidebarDesktopOpen(): boolean {
  return useRequiredSidebarSlice(
    SidebarDesktopOpenContext,
    "useSidebarDesktopOpen",
  );
}

function useIsMobileSidebarOpen(): boolean {
  return useRequiredSidebarSlice(
    SidebarMobileOpenContext,
    "useIsMobileSidebarOpen",
  );
}

function useIsMobileSidebarClosing(): boolean {
  return useRequiredSidebarSlice(
    SidebarMobileClosingContext,
    "useIsMobileSidebarClosing",
  );
}

function useSidebarActions(): SidebarActionsContext {
  return useRequiredSidebarSlice(SidebarActionsContext, "useSidebarActions");
}

function useOptionalSidebarActions(): SidebarActionsContext | null {
  return React.useContext(SidebarActionsContext);
}

function useSidebarMobileRenderState(): SidebarMobileRenderStateContext {
  return useRequiredSidebarSlice(
    SidebarMobileRenderStateContext,
    "useSidebarMobileRenderState",
  );
}

function useIsSidebarShowing(): boolean {
  const isShowing = React.useContext(SidebarShowingContext);

  if (isShowing === null) {
    throw new Error(
      "useIsSidebarShowing must be used within a SidebarProvider.",
    );
  }

  return isShowing;
}

function useOptionalIsSidebarShowing(): boolean | null {
  return React.useContext(SidebarShowingContext);
}

function useSidebarWidth(): string {
  return React.useContext(SidebarWidthContext);
}

const SidebarFramedContext = React.createContext(false);

function useIsSidebarFramed(): boolean {
  return React.useContext(SidebarFramedContext);
}

function useCloseMobileSidebar() {
  return useSidebarActions().closeMobileSidebar;
}

const SidebarProvider = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    defaultOpen?: boolean;
    defaultOpenMobile?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    width?: string;
    framed?: boolean;
    instantTransition?: boolean;
  }
>(
  (
    {
      defaultOpen = true,
      defaultOpenMobile = false,
      open: openProp,
      onOpenChange: setOpenProp,
      width = SIDEBAR_WIDTH,
      framed = false,
      instantTransition = false,
      className,
      style,
      children,
      ...props
    },
    ref,
  ) => {
    const isCompactViewport = useIsCompactViewport();

    const isFramed = framed && !isCompactViewport;
    const [openMobile, setOpenMobile] = React.useState(defaultOpenMobile);

    const [suppressMobileOpenAnimation, setSuppressMobileOpenAnimation] =
      React.useState(false);

    const [suppressMobileCloseAnimation, setSuppressMobileCloseAnimation] =
      React.useState(false);

    const [mobileCloseState, setMobileCloseState] =
      React.useState<MobileCloseSpringState>({ phase: "idle" });

    const isMobileSidebarClosing = mobileCloseState.phase === "closing";
    const closeRequestIdRef = React.useRef(0);
    const pendingCloseSettleMsRef = React.useRef<number | null>(null);

    const [hasRealizedMobileSidebar, setHasRealizedMobileSidebar] =
      React.useState(false);

    const hasRealizedMobileSidebarRef = React.useRef(hasRealizedMobileSidebar);

    const realizeMobileSidebar = React.useCallback(() => {
      hasRealizedMobileSidebarRef.current = true;
      setHasRealizedMobileSidebar(true);
    }, []);

    const ensureMobileSidebarRealized = React.useCallback(() => {
      if (hasRealizedMobileSidebarRef.current) {
        return;
      }

      React.startTransition(() => {
        realizeMobileSidebar();
      });
    }, [realizeMobileSidebar]);

    const cancelMobileSettleRef = React.useRef<(() => void) | null>(null);

    const mobileMotionRef = React.useRef<{
      direction: MobileSidebarMotionDirection;
      cancel: (() => void) | null;
    }>({ direction: null, cancel: null });

    const clearMobileSettleTimeout = React.useCallback(() => {
      cancelMobileSettleRef.current?.();
      cancelMobileSettleRef.current = null;
    }, []);

    const getMobileMotionDirection = React.useCallback(
      () => mobileMotionRef.current.direction,
      [],
    );

    const registerMobileMotion = React.useCallback(
      (
        direction: MobileSidebarMotionDirection,
        cancel: (() => void) | null,
      ) => {
        mobileMotionRef.current = { direction, cancel };
      },
      [],
    );

    const cancelMobileMotion = React.useCallback(() => {
      const active = mobileMotionRef.current;
      mobileMotionRef.current = { direction: null, cancel: null };
      pendingCloseSettleMsRef.current = null;
      clearCompactSidebarClosePaintPending();
      clearMobileSettleTimeout();
      cancelSidebarMobileSpringAnimations();
      active.cancel?.();
      setMobileCloseState((current) =>
        current.phase === "idle" ? current : { phase: "idle" },
      );
    }, [clearMobileSettleTimeout]);

    const openMobileRef = React.useRef(openMobile);
    const pendingClearDragAttributesRef = React.useRef(false);
    React.useLayoutEffect(() => {
      openMobileRef.current = openMobile;
    }, [openMobile]);

    React.useLayoutEffect(() => {
      if (!pendingClearDragAttributesRef.current) return;
      pendingClearDragAttributesRef.current = false;
      clearSidebarMobileDragStyles({ cancelPanelAnimations: !openMobile });
    }, [openMobile]);

    React.useEffect(() => {
      if (!(isCompactViewport && openMobile)) {
        setCompactSidebarDrawerShowing(false);

        return;
      }

      let frameId: number | null = null;
      let timeoutId: number | null = null;

      if (typeof window.requestAnimationFrame === "function") {
        frameId = window.requestAnimationFrame(() => {
          frameId = null;
          timeoutId = window.setTimeout(() => {
            timeoutId = null;
            setCompactSidebarDrawerShowing(true);
          }, 0);
        });
      } else {
        setCompactSidebarDrawerShowing(true);
      }

      return () => {
        if (frameId !== null) {
          window.cancelAnimationFrame(frameId);
        }

        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }

        setCompactSidebarDrawerShowing(false);
      };
    }, [isCompactViewport, openMobile]);

    React.useLayoutEffect(() => {
      const settleMs = pendingCloseSettleMsRef.current;

      if (mobileCloseState.phase !== "closing" || settleMs === null) {
        return;
      }

      pendingCloseSettleMsRef.current = null;

      if (!openMobileRef.current) {
        registerMobileMotion(null, null);
        clearSidebarMobileDragStyles();
        setMobileCloseState({ phase: "idle" });

        return;
      }

      const finishClose = () => {
        cancelMobileSettleRef.current = null;
        registerMobileMotion(null, null);

        if (openMobileRef.current) {
          pendingClearDragAttributesRef.current = true;
        } else {
          clearSidebarMobileDragStyles();
        }

        setSuppressMobileOpenAnimation(false);
        setSuppressMobileCloseAnimation(true);
        setMobileCloseState({ phase: "idle" });
        setOpenMobile(false);
      };

      if (settleMs <= 0) {
        finishClose();

        return;
      }

      cancelMobileSettleRef.current = scheduleMobileSettle(
        settleMs,
        finishClose,
      );
      registerMobileMotion("closing", clearMobileSettleTimeout);
    }, [clearMobileSettleTimeout, mobileCloseState, registerMobileMotion]);

    const completeDeferredMobileOpen = React.useCallback(
      (
        settleMs: number,
        { hapticOnSettle = false }: { hapticOnSettle?: boolean } = {},
      ) => {
        if (settleMs <= 0) {
          if (hapticOnSettle) {
            shellHaptic("impact-light");
          }

          registerMobileMotion(null, null);
          pendingClearDragAttributesRef.current = true;
          setSuppressMobileOpenAnimation(false);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);

          return;
        }

        pendingClearDragAttributesRef.current = false;

        /** Committing restyles the whole panel, so it waits for the slide. */
        cancelMobileSettleRef.current = scheduleMobileSettle(settleMs, () => {
          cancelMobileSettleRef.current = null;
          registerMobileMotion(null, null);

          if (hapticOnSettle) {
            shellHaptic("impact-light");
          }

          if (openMobileRef.current) {
            clearSidebarMobileDragStyles({ cancelPanelAnimations: false });
          } else {
            pendingClearDragAttributesRef.current = true;
            setSuppressMobileOpenAnimation(true);
            setSuppressMobileCloseAnimation(false);
            setOpenMobile(true);
          }
        });
        registerMobileMotion("opening", clearMobileSettleTimeout);
      },
      [clearMobileSettleTimeout, registerMobileMotion],
    );

    const openMobileSidebar = React.useCallback(() => {
      if (
        openMobileRef.current ||
        mobileMotionRef.current.direction === "opening"
      ) {
        return;
      }

      cancelMobileMotion();

      if (!hasRealizedMobileSidebarRef.current) {
        React.startTransition(() => {
          realizeMobileSidebar();
        });

        const settleMs = springSidebarMobileProgress(0, 1);
        playSidebarTapHaptic();
        cancelMobileSettleRef.current = scheduleMobileSettle(settleMs, () => {
          cancelMobileSettleRef.current = null;
          registerMobileMotion(null, null);
          pendingClearDragAttributesRef.current = true;
          setSuppressMobileOpenAnimation(true);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);
        });
        registerMobileMotion("opening", clearMobileSettleTimeout);

        return;
      }

      completeDeferredMobileOpen(springSidebarMobileProgress(0, 1));
      playSidebarTapHaptic();
    }, [
      cancelMobileMotion,
      clearMobileSettleTimeout,
      completeDeferredMobileOpen,
      realizeMobileSidebar,
      registerMobileMotion,
    ]);

    const settleMobileSwipe = React.useCallback(
      (
        shouldOpen: boolean,
        fromProgress: number,
        velocityX: number,
        { hapticOnSettle = false }: { hapticOnSettle?: boolean } = {},
      ) => {
        clearMobileSettleTimeout();

        const target = shouldOpen ? 1 : 0;

        const settleMs = springSidebarMobileProgress(
          fromProgress,
          target,
          velocityX,
        );

        if (shouldOpen) {
          completeDeferredMobileOpen(settleMs, { hapticOnSettle });

          return;
        }

        const finishClose = () => {
          cancelMobileSettleRef.current = null;
          registerMobileMotion(null, null);

          if (openMobileRef.current) {
            pendingClearDragAttributesRef.current = true;
            setSuppressMobileCloseAnimation(true);
            setOpenMobile(false);
          } else {
            clearSidebarMobileDragStyles();
          }
        };

        if (settleMs <= 0) {
          finishClose();

          return;
        }

        cancelMobileSettleRef.current = scheduleMobileSettle(
          settleMs,
          finishClose,
        );
        registerMobileMotion("closing", clearMobileSettleTimeout);
      },
      [
        clearMobileSettleTimeout,
        completeDeferredMobileOpen,
        registerMobileMotion,
      ],
    );

    const closeMobileSidebar = React.useCallback(() => {
      if (!openMobileRef.current && getMobileMotionDirection() === "opening") {
        cancelMobileMotion();
        settleMobileSwipe(false, 1, 0);
        playSidebarTapHaptic();

        return;
      }

      if (
        !openMobileRef.current ||
        getMobileMotionDirection() === "closing" ||
        pendingCloseSettleMsRef.current !== null
      ) {
        return;
      }

      cancelMobileMotion();
      closeRequestIdRef.current += 1;
      const requestId = closeRequestIdRef.current;
      const closeSettleMs = springSidebarMobileProgress(1, 0);
      pendingCloseSettleMsRef.current = closeSettleMs;

      if (closeSettleMs > 0) {
        markCompactSidebarClosePaintPending();
      }

      registerMobileMotion("closing", () => {
        pendingCloseSettleMsRef.current = null;
        clearCompactSidebarClosePaintPending();
        clearMobileSettleTimeout();
      });
      setMobileCloseState({ phase: "closing", requestId });
      playSidebarTapHaptic();
    }, [
      cancelMobileMotion,
      clearMobileSettleTimeout,
      getMobileMotionDirection,
      registerMobileMotion,
      settleMobileSwipe,
    ]);

    React.useEffect(
      () => () => {
        clearMobileSettleTimeout();
      },
      [clearMobileSettleTimeout],
    );

    if (isCompactViewport && openMobile && !hasRealizedMobileSidebar) {
      hasRealizedMobileSidebarRef.current = true;
      setHasRealizedMobileSidebar(true);
    }

    const isMobileSidebarRealized =
      isCompactViewport && hasRealizedMobileSidebar;

    const hasPrimedMobileSidebarRef = React.useRef(false);

    React.useEffect(() => {
      if (!isCompactViewport || hasRealizedMobileSidebar) {
        return;
      }

      return scheduleSidebarMobileRealization(ensureMobileSidebarRealized);
    }, [
      ensureMobileSidebarRealized,
      hasRealizedMobileSidebar,
      isCompactViewport,
    ]);

    React.useEffect(() => {
      if (!isCompactViewport) {
        hasPrimedMobileSidebarRef.current = false;
        cancelSidebarMobilePrime();

        return;
      }

      if (!isMobileSidebarRealized || hasPrimedMobileSidebarRef.current) {
        return;
      }

      hasPrimedMobileSidebarRef.current = true;

      if (
        openMobileRef.current ||
        dragLayerState.active ||
        mobileMotionRef.current.direction !== null
      ) {
        return;
      }

      primeSidebarMobileLayersOnce();

      return () => {
        cancelSidebarMobilePrime();
      };
    }, [isCompactViewport, isMobileSidebarRealized]);

    React.useEffect(() => {
      if (openMobile) {
        setSuppressMobileCloseAnimation(false);
      } else {
        setSuppressMobileOpenAnimation(false);
      }
    }, [openMobile]);

    const [_open, _setOpen] = React.useState(defaultOpen);
    const open = openProp ?? _open;
    const openRef = React.useRef(open);
    const isCompactViewportRef = React.useRef(isCompactViewport);

    React.useLayoutEffect(() => {
      openRef.current = open;
    }, [open]);

    React.useLayoutEffect(() => {
      isCompactViewportRef.current = isCompactViewport;
    }, [isCompactViewport]);

    const setOpen = React.useCallback(
      (value: boolean | ((value: boolean) => boolean)) => {
        const openState =
          typeof value === "function" ? value(openRef.current) : value;

        if (setOpenProp) {
          setOpenProp(openState);
        } else {
          _setOpen(openState);
        }
      },
      [setOpenProp],
    );

    const toggleSidebar = React.useCallback(() => {
      if (!isCompactViewportRef.current) {
        setOpen((currentOpen) => !currentOpen);

        return;
      }

      if (openMobileRef.current || getMobileMotionDirection() === "opening") {
        closeMobileSidebar();

        return;
      }

      openMobileSidebar();
    }, [
      closeMobileSidebar,
      getMobileMotionDirection,
      openMobileSidebar,
      setOpen,
    ]);

    const actionsValue = React.useMemo<SidebarActionsContext>(
      () => ({
        setOpen,
        setOpenMobile,
        openMobileSidebar,
        closeMobileSidebar,
        settleMobileSwipe,
        ensureMobileSidebarRealized,
        setSuppressMobileOpenAnimation,
        setSuppressMobileCloseAnimation,
        getMobileMotionDirection,
        toggleSidebar,
        cancelMobileMotion,
        registerMobileMotion,
      }),
      [
        setOpen,
        openMobileSidebar,
        closeMobileSidebar,
        settleMobileSwipe,
        ensureMobileSidebarRealized,
        getMobileMotionDirection,
        toggleSidebar,
        cancelMobileMotion,
        registerMobileMotion,
      ],
    );

    const mobileRenderStateValue =
      React.useMemo<SidebarMobileRenderStateContext>(
        () => ({
          isMobileSidebarRealized,
          suppressMobileOpenAnimation,
          suppressMobileCloseAnimation,
        }),
        [
          isMobileSidebarRealized,
          suppressMobileCloseAnimation,
          suppressMobileOpenAnimation,
        ],
      );

    const isSidebarShowing = isCompactViewport ? openMobile : open;

    return (
      <SidebarActionsContext.Provider value={actionsValue}>
        <SidebarCompactViewportContext.Provider value={isCompactViewport}>
          <SidebarDesktopOpenContext.Provider value={open}>
            <SidebarMobileOpenContext.Provider value={openMobile}>
              <SidebarMobileClosingContext.Provider
                value={isMobileSidebarClosing}
              >
                <SidebarMobileRenderStateContext.Provider
                  value={mobileRenderStateValue}
                >
                  <SidebarShowingContext.Provider value={isSidebarShowing}>
                    <SidebarWidthContext.Provider value={width}>
                      <SidebarFramedContext.Provider value={isFramed}>
                        {}
                        <div
                          data-framed={isFramed ? "" : undefined}
                          data-sidebar-instant={
                            instantTransition ? "" : undefined
                          }
                          style={
                            {
                              ...sidebarMobileWidthStyle,
                              ...style,
                            } as React.CSSProperties
                          }
                          className={cn(
                            "group/sidebar-wrapper flex h-full min-h-0 w-full max-md:overflow-clip",
                            isFramed ? SIDEBAR_FRAME_CLASS : undefined,
                            className,
                          )}
                          ref={ref}
                          {...props}
                        >
                          {children}
                        </div>
                      </SidebarFramedContext.Provider>
                    </SidebarWidthContext.Provider>
                  </SidebarShowingContext.Provider>
                </SidebarMobileRenderStateContext.Provider>
              </SidebarMobileClosingContext.Provider>
            </SidebarMobileOpenContext.Provider>
          </SidebarDesktopOpenContext.Provider>
        </SidebarCompactViewportContext.Provider>
      </SidebarActionsContext.Provider>
    );
  },
);

SidebarProvider.displayName = "SidebarProvider";

const Sidebar = React.forwardRef<HTMLDivElement, React.ComponentProps<"div">>(
  ({ className, style, children, ...props }, ref) => {
    const isCompactViewport = useIsSidebarCompactViewport();
    const open = useSidebarDesktopOpen();

    const state = open ? "expanded" : "collapsed";
    const openMobile = useIsMobileSidebarOpen();

    const {
      setOpenMobile,
      closeMobileSidebar,
      setSuppressMobileOpenAnimation,
      setSuppressMobileCloseAnimation,
    } = useSidebarActions();

    const {
      isMobileSidebarRealized,
      suppressMobileOpenAnimation,
      suppressMobileCloseAnimation,
    } = useSidebarMobileRenderState();

    const width = React.useContext(SidebarWidthContext);

    const widthStyle = { "--sidebar-width": width } as React.CSSProperties;

    const handleOpenMobileChange = React.useCallback(
      (nextOpen: boolean) => {
        if (nextOpen) {
          setSuppressMobileCloseAnimation(false);
        } else {
          setSuppressMobileOpenAnimation(false);
          setSuppressMobileCloseAnimation(true);
        }

        setOpenMobile(nextOpen);
      },
      [
        setOpenMobile,
        setSuppressMobileCloseAnimation,
        setSuppressMobileOpenAnimation,
      ],
    );

    const shouldSuppressMobileCloseAnimation =
      !openMobile && suppressMobileCloseAnimation;

    const mobileBackdropStyle = React.useMemo<
      React.CSSProperties | undefined
    >(() => {
      if (shouldSuppressMobileCloseAnimation) {
        return {
          opacity: 0,
          pointerEvents: "none",
          transition: "none",
        };
      }

      return undefined;
    }, [shouldSuppressMobileCloseAnimation]);

    if (isCompactViewport) {
      return (
        <SidebarMobilePanel
          ref={ref}
          open={openMobile}
          onOpenChange={handleOpenMobileChange}
          onDismiss={closeMobileSidebar}
          suppressOpenAnimation={suppressMobileOpenAnimation}
          suppressCloseAnimation={shouldSuppressMobileCloseAnimation}
          backdropStyle={mobileBackdropStyle}
          className={className}
          style={style}
          {...props}
        >
          {isMobileSidebarRealized ? children : null}
        </SidebarMobilePanel>
      );
    }

    return (
      <div
        ref={ref}
        className="group peer text-sidebar-foreground"
        data-state={state}
        data-collapsible={state === "collapsed" ? "offcanvas" : ""}
        data-variant="sidebar"
        data-side="left"
      >
        {}
        <div
          data-sidebar="gap"
          style={widthStyle}
          className={cn(
            "relative hidden h-full w-(--sidebar-width) bg-transparent md:block",
            "group-data-[collapsible=offcanvas]:w-0",
          )}
        />
        <div
          data-sidebar="panel"
          className={cn(
            "fixed inset-y-0 left-0 z-10 flex h-(--omnyo-shell-height) w-(--sidebar-width) translate-x-0 select-none flex-col bg-(--material-chrome) text-sidebar-foreground [transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth),width_0s_linear_0s,visibility_0s_linear_0s] motion-reduce:transition-none! group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
            "group-data-[collapsible=offcanvas]:invisible group-data-[collapsible=offcanvas]:-translate-x-full group-data-[collapsible=offcanvas]:[transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth),width_0s_linear_0s,visibility_0s_linear_var(--motion-duration-sidebar)]",
            "border-(--material-line) group-data-[side=left]:border-r-[0.5px]",
            SIDEBAR_FRAMED_PANEL_CLASS,
            className,
          )}
          style={{ ...widthStyle, ...style }}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            className="flex h-full w-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] group-data-[framed]/sidebar-wrapper:pt-0 group-data-[framed]/sidebar-wrapper:pb-0"
          >
            {children}
          </div>
        </div>
      </div>
    );
  },
);

Sidebar.displayName = "Sidebar";

interface SidebarMobilePanelProps extends React.ComponentProps<"div"> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDismiss: () => void;
  suppressOpenAnimation: boolean;
  suppressCloseAnimation: boolean;
  backdropStyle?: React.CSSProperties;
}

const SIDEBAR_MOBILE_TAB_STOP_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getSidebarMobileTabStops(panel: HTMLElement): HTMLElement[] {
  const doc = panel.ownerDocument;

  const triggerStops = Array.from(
    doc.querySelectorAll('[data-sidebar="trigger"]'),
  ).filter((element) => !panel.contains(element));

  const panelStops = Array.from(
    panel.querySelectorAll(SIDEBAR_MOBILE_TAB_STOP_SELECTOR),
  );

  return [...triggerStops, ...panelStops].filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      !element.matches(":disabled") &&
      !element.hasAttribute("hidden") &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.closest("[inert]") === null,
  );
}

function isSidebarRowSwipeTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-sidebar-row-swipe]") !== null
  );
}

/** A tap that lands on the drawer as it slides away must not pick a row. */
function ignoreClickWhileClosing(event: React.MouseEvent<HTMLDivElement>) {
  if (event.currentTarget.hasAttribute("data-sidebar-mobile-closing")) {
    event.preventDefault();
    event.stopPropagation();
  }
}

type CapturedScrollPosition = {
  element: HTMLElement;
  top: number;
  left: number;
};

function findSidebarThreadTapTarget(
  target: EventTarget | null,
  panel: HTMLElement,
): HTMLElement | null {
  if (!(target instanceof Element) || !panel.contains(target)) {
    return null;
  }

  const explicitTarget = target.closest(SIDEBAR_THREAD_TAP_OPT_IN_SELECTOR);

  if (explicitTarget instanceof HTMLElement && panel.contains(explicitTarget)) {
    if (
      explicitTarget.matches(":disabled") ||
      explicitTarget.getAttribute("aria-disabled") === "true"
    ) {
      return null;
    }

    return explicitTarget;
  }

  const row = target.closest(SIDEBAR_THREAD_TAP_TARGET_SELECTOR);

  if (!(row instanceof HTMLElement) || !panel.contains(row)) {
    return null;
  }

  const excluded = target.closest(SIDEBAR_THREAD_TAP_EXCLUDED_SELECTOR);

  if (excluded !== null && row.contains(excluded)) {
    return null;
  }

  if (
    row.hasAttribute("data-sidebar-thread-id") &&
    row.tagName === "A" &&
    !row.hasAttribute("href")
  ) {
    return null;
  }

  if (row.querySelector("input, textarea") !== null) {
    return null;
  }

  return row;
}

function captureAncestorScrollPositions(
  node: HTMLElement,
  stopAt: HTMLElement,
): CapturedScrollPosition[] {
  const entries: CapturedScrollPosition[] = [];
  let current: HTMLElement | null = node;

  while (current !== null) {
    entries.push({
      element: current,
      top: current.scrollTop,
      left: current.scrollLeft,
    });

    if (current === stopAt) {
      break;
    }

    current = current.parentElement;
  }

  return entries;
}

function hasAncestorScrollMoved(
  entries: readonly CapturedScrollPosition[],
): boolean {
  return entries.some(
    (entry) =>
      Math.abs(entry.element.scrollTop - entry.top) > 1 ||
      Math.abs(entry.element.scrollLeft - entry.left) > 1,
  );
}

function findTouchById(
  touches: React.TouchList,
  identifier: number,
): React.Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    const touch = touches.item(index) ?? touches[index] ?? null;

    if (touch !== null && touch.identifier === identifier) {
      return touch;
    }
  }

  return null;
}

const SidebarMobilePanel = React.forwardRef<
  HTMLDivElement,
  SidebarMobilePanelProps
>(
  (
    {
      open,
      onOpenChange,
      onDismiss,
      suppressOpenAnimation,
      suppressCloseAnimation,
      backdropStyle,
      className,
      style,
      children,
      onPointerDown,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
      ...props
    },
    ref,
  ) => {
    const panelRef = React.useRef<HTMLDivElement | null>(null);
    const backdropRef = React.useRef<HTMLDivElement | null>(null);

    const setPanelRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        panelRef.current = node;

        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      },
      [ref],
    );

    React.useEffect(() => {
      if (!open) {
        return;
      }

      const previouslyFocused =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

      const shouldMoveFocus =
        previouslyFocused?.matches('[data-sidebar="trigger"]:focus-visible') ??
        false;

      if (shouldMoveFocus) {
        panelRef.current?.focus({ preventScroll: true });
      }

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented) {
          return;
        }

        if (event.key === "Escape") {
          onDismiss();

          return;
        }

        if (event.key !== "Tab") {
          return;
        }

        const panel = panelRef.current;
        const shell = panel?.parentElement ?? null;

        if (panel === null || shell === null) {
          return;
        }

        const doc = panel.ownerDocument;
        const active = doc.activeElement;

        if (active !== null && active !== doc.body && !shell.contains(active)) {
          return;
        }

        const stops = getSidebarMobileTabStops(panel);

        if (stops.length === 0) {
          return;
        }

        event.preventDefault();
        const direction = event.shiftKey ? -1 : 1;

        const activeIndex =
          active instanceof HTMLElement ? stops.indexOf(active) : -1;

        for (let step = 1; step <= stops.length; step += 1) {
          const nextIndex =
            activeIndex === -1
              ? event.shiftKey
                ? stops.length - step
                : step - 1
              : (((activeIndex + direction * step) % stops.length) +
                  stops.length) %
                stops.length;

          const candidate = stops[nextIndex];
          candidate?.focus({ preventScroll: true });

          if (doc.activeElement === candidate) {
            return;
          }
        }
      };

      window.addEventListener("keydown", handleKeyDown);

      return () => {
        window.removeEventListener("keydown", handleKeyDown);
        const active = document.activeElement;

        if (
          active instanceof HTMLElement &&
          panelRef.current?.contains(active)
        ) {
          active.blur();

          if (shouldMoveFocus) {
            previouslyFocused?.focus({ preventScroll: true });
          }
        }
      };
    }, [open, onDismiss]);

    const { cancelMobileMotion, registerMobileMotion } = useSidebarActions();

    const cancelCloseDismissSettleRef = React.useRef<(() => void) | null>(null);

    const pendingThreadTapRef = React.useRef<{
      id: number;
      startX: number;
      startY: number;
      startTime: number;
      moved: boolean;
      scrolls: CapturedScrollPosition[];
    } | null>(null);

    const clearCloseDismissSettle = React.useCallback(() => {
      cancelCloseDismissSettleRef.current?.();
      cancelCloseDismissSettleRef.current = null;
    }, []);

    React.useEffect(() => {
      if (!open) {
        pendingThreadTapRef.current = null;
      }
    }, [open]);

    React.useEffect(() => clearCloseDismissSettle, [clearCloseDismissSettle]);

    const { beginPointerDrag, beginTouchDrag } = useHorizontalDismissDrag({
      direction: "left",
      allowBrowserEdgeStart: true,
      dismissTiming: "settled",
      enabled: open,
      intentPx: SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX,
      getWidth: getSidebarMobilePanelWidth,
      onDragStart: () => {
        pendingThreadTapRef.current = null;
        clearCloseDismissSettle();
        cancelMobileMotion();
      },
      onClear: () => {
        clearCloseDismissSettle();
        registerMobileMotion(null, null);
        clearSidebarMobileDragStyles();
      },
      onDismiss: () => {
        clearCloseDismissSettle();

        const finishDismiss = () => {
          cancelCloseDismissSettleRef.current = null;
          registerMobileMotion(null, null);
          shellHaptic("impact-light");
          onOpenChange(false);
        };

        const hasRunningSpringWithFinished = activeSpringAnimations.some(
          (animation) =>
            animation.playState !== "finished" &&
            hasAnimationFinishedPromise(animation),
        );

        if (hasRunningSpringWithFinished) {
          cancelCloseDismissSettleRef.current = scheduleMobileSettle(
            0,
            finishDismiss,
          );
          registerMobileMotion("closing", clearCloseDismissSettle);

          return;
        }

        finishDismiss();
      },
      getSettleMs: ({ progress, fromProgress, velocityX }) =>
        getSidebarMobileSettle(fromProgress, progress, velocityX).durationMs,
      shouldDismiss: shouldCloseSidebarMobileSwipe,
      onProgress: ({ progress, fromProgress, velocityX, settling }) => {
        if (!settling) {
          scheduleSidebarMobileDragProgress(progress);

          return;
        }

        registerMobileMotion(progress === 0 ? "closing" : "opening", null);
        springSidebarMobileProgress(fromProgress, progress, velocityX);
      },
      resetKey: open ? "open" : "closed",
      suppressClick: true,
    });

    const beginPanelPointerDrag = (
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      onPointerDown?.(event);

      if (isSidebarRowSwipeTarget(event.target)) return;
      beginPointerDrag(event);
    };

    const beginPanelTouchDrag = (event: React.TouchEvent<HTMLDivElement>) => {
      onTouchStart?.(event);
      clearPendingTouchTapHaptic();

      const panel = panelRef.current;

      if (
        open &&
        panel !== null &&
        !event.defaultPrevented &&
        !panel.hasAttribute("data-sidebar-mobile-closing") &&
        event.touches.length === 1
      ) {
        const touch = event.touches.item(0) ?? event.touches[0] ?? null;

        const targetRow =
          touch === null
            ? null
            : findSidebarThreadTapTarget(event.target, panel);

        if (touch !== null && targetRow !== null) {
          pendingThreadTapRef.current = {
            id: touch.identifier,
            startX: touch.clientX,
            startY: touch.clientY,
            startTime: performance.now(),
            moved: false,
            scrolls: captureAncestorScrollPositions(targetRow, panel),
          };
        } else {
          pendingThreadTapRef.current = null;
        }
      } else {
        pendingThreadTapRef.current = null;
      }

      if (isSidebarRowSwipeTarget(event.target)) return;
      beginTouchDrag(event);
    };

    const handlePanelTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
      onTouchMove?.(event);

      const pending = pendingThreadTapRef.current;

      if (pending === null || pending.moved) {
        return;
      }

      const touch = findTouchById(event.touches, pending.id);

      if (
        touch === null ||
        Math.hypot(
          touch.clientX - pending.startX,
          touch.clientY - pending.startY,
        ) > SIDEBAR_MOBILE_TAP_SLOP_PX
      ) {
        pending.moved = true;
      }
    };

    const handlePanelTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
      onTouchEnd?.(event);

      const pending = pendingThreadTapRef.current;
      pendingThreadTapRef.current = null;

      if (pending === null || event.defaultPrevented) {
        return;
      }

      const panel = panelRef.current;

      if (
        !open ||
        panel === null ||
        panel.hasAttribute("data-sidebar-mobile-closing") ||
        pending.moved
      ) {
        return;
      }

      const touch = findTouchById(event.changedTouches, pending.id);

      if (touch === null) {
        return;
      }

      const distance = Math.hypot(
        touch.clientX - pending.startX,
        touch.clientY - pending.startY,
      );

      if (
        distance <= SIDEBAR_MOBILE_TAP_SLOP_PX &&
        performance.now() - pending.startTime <
          SIDEBAR_MOBILE_TAP_MAX_DURATION_MS &&
        !hasAncestorScrollMoved(pending.scrolls)
      ) {
        playInstantTouchTapHaptic();
      }
    };

    const handlePanelTouchCancel = (
      event: React.TouchEvent<HTMLDivElement>,
    ) => {
      onTouchCancel?.(event);
      pendingThreadTapRef.current = null;
    };

    const suppressedTransitionStyle =
      (open && suppressOpenAnimation) || (!open && suppressCloseAnimation)
        ? ({ transition: "none" } satisfies React.CSSProperties)
        : undefined;

    return (
      <>
        <div
          ref={backdropRef}
          data-sidebar-mobile-backdrop=""
          data-testid="sidebar-mobile-backdrop"
          data-state={open ? "open" : "closed"}
          className={cn(
            "fixed inset-0 touch-pan-y bg-(--material-drawer-scrim) motion-safe:will-change-[opacity] data-[state=open]:opacity-100",
            "data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0",
          )}
          style={{
            zIndex: APP_OVERLAY_LAYER.mobileSidebarBackdrop,
            ...suppressedTransitionStyle,
            ...backdropStyle,
          }}
          onClick={open ? onDismiss : undefined}
          onPointerDown={beginPointerDrag}
          onTouchStart={beginTouchDrag}
        />
        <div
          aria-hidden="true"
          data-sidebar-mobile-veil=""
          data-state={open ? "open" : "closed"}
          className={cn(
            "pointer-events-none fixed inset-y-0 motion-safe:will-change-[translate,opacity] data-[state=open]:opacity-100",
            "data-[state=closed]:opacity-0",
          )}
          style={{
            zIndex: APP_OVERLAY_LAYER.mobileSidebarBackdrop,
            ...suppressedTransitionStyle,
            ...backdropStyle,
          }}
        />
        <div
          ref={setPanelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Sidebar"
          tabIndex={-1}
          inert={!open}
          data-sidebar="panel"
          data-sidebar-state={open ? "expanded" : "collapsed"}
          data-state={open ? "open" : "closed"}
          data-collapsible=""
          data-variant="sidebar"
          data-side="left"
          data-vaul-drawer-direction="left"
          className={cn(
            "fixed inset-y-0 left-0 flex h-(--omnyo-shell-height) w-(--sidebar-width-mobile) touch-pan-y select-none flex-col bg-sidebar text-sidebar-foreground outline-none",
            "-translate-x-16 opacity-[0.001] motion-safe:will-change-[translate,scale,opacity] data-[state=closed]:pointer-events-none data-[state=open]:translate-x-0 data-[state=open]:opacity-100",
            className,
          )}
          style={
            {
              zIndex: APP_OVERLAY_LAYER.mobileSidebarPanel,
              ...sidebarMobileWidthStyle,
              ...suppressedTransitionStyle,
              ...style,
            } as SidebarMobileWidthStyle
          }
          onClickCapture={ignoreClickWhileClosing}
          onPointerDown={beginPanelPointerDrag}
          onTouchStart={beginPanelTouchDrag}
          onTouchMove={handlePanelTouchMove}
          onTouchEnd={handlePanelTouchEnd}
          onTouchCancel={handlePanelTouchCancel}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            className="relative z-10 flex h-full w-full flex-col overflow-hidden pt-[env(safe-area-inset-top)] pr-[max(0px,calc(env(safe-area-inset-right)_-_100vw_+_var(--sidebar-width-mobile)))] pb-[var(--omnyo-effective-safe-bottom,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)]"
          >
            {children}
          </div>
        </div>
      </>
    );
  },
);

SidebarMobilePanel.displayName = "SidebarMobilePanel";

const SidebarTrigger = React.forwardRef<
  React.ComponentRef<typeof Button>,
  React.ComponentProps<typeof Button>
>(({ className, onClick, "aria-expanded": ariaExpanded, ...props }, ref) => {
  const isExpanded = useIsSidebarShowing();
  const { toggleSidebar } = useSidebarActions();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          ref={ref}
          data-sidebar="trigger"
          variant="ghost"
          size="icon"
          className={cn(
            COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
            "touch-manipulation select-none",
            className,
          )}
          aria-expanded={ariaExpanded ?? isExpanded}
          onClick={(event) => {
            onClick?.(event);
            toggleSidebar();
          }}
          {...props}
        >
          <Icon name="PanelLeft" />
          <span className="sr-only">Toggle Sidebar</span>
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Sidebar options">
        <ContextMenuItem onSelect={toggleSidebar}>
          <Icon name="PanelLeft" aria-hidden="true" />
          {isExpanded ? "Hide sidebar" : "Show sidebar"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

SidebarTrigger.displayName = "SidebarTrigger";

const SidebarInset = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  const isCompactViewport = useIsSidebarCompactViewport();
  const open = useSidebarDesktopOpen();
  const openMobile = useIsMobileSidebarOpen();

  const {
    setOpenMobile,
    openMobileSidebar,
    settleMobileSwipe,
    ensureMobileSidebarRealized,
    setSuppressMobileCloseAnimation,
    getMobileMotionDirection,
    cancelMobileMotion,
  } = useSidebarActions();

  const openMobileRef = React.useRef(openMobile);

  React.useLayoutEffect(() => {
    openMobileRef.current = openMobile;
  }, [openMobile]);

  const isFramed = useIsSidebarFramed();
  const wheelSwipeDeltaRef = React.useRef(0);
  const wheelSwipeResetTimeoutRef = React.useRef<number | null>(null);

  const clearWheelSwipe = React.useCallback(() => {
    wheelSwipeDeltaRef.current = 0;

    if (wheelSwipeResetTimeoutRef.current !== null) {
      window.clearTimeout(wheelSwipeResetTimeoutRef.current);
      wheelSwipeResetTimeoutRef.current = null;
    }
  }, []);

  const {
    clearSession: clearSwipeSession,
    clearSettle: clearMobileDragSettleTimeout,
    sessionRef: swipeSessionRef,
    startSession: startSwipeSession,
  } = useHorizontalSwipeGesture({
    direction: "right",
    intentPx: SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX,
    suppressClick: true,
    useEventTimeStamp: true,
    computeProgress: (deltaX, width) =>
      Math.min(1, Math.max(0, deltaX / width)),
    shouldAbortBeforeDrag: () => false,
    isInsideHorizontalScroller: (session) =>
      session.target !== null && isInsideHorizontalScrollRegion(session.target),
    onDragStart: () => {
      cancelMobileMotion();
      ensureMobileSidebarRealized();
    },
    onDragMove: (session) => {
      scheduleSidebarMobileDragProgress(session.progress);
    },
    onDragEnd: (session, event) => {
      const velocityX = getSidebarMobileReleaseVelocity(
        session,
        event.timeStamp,
      );

      const shouldOpen = shouldOpenSidebarMobileSwipe(session, velocityX);

      settleMobileSwipe(shouldOpen, session.progress, velocityX, {
        hapticOnSettle:
          shouldOpen &&
          (event.type === "pointerup" || event.type === "touchend"),
      });
    },
    onDragCancel: (session, event) => {
      const velocityX = getSidebarMobileReleaseVelocity(
        session,
        event.timeStamp,
      );

      const shouldOpen = shouldOpenSidebarMobileSwipe(session, velocityX);
      settleMobileSwipe(shouldOpen, session.progress, velocityX);
    },
    onAbortedBeforeDrag: clearSidebarMobileDragStyles,
    onUnmount: () => {
      clearWheelSwipe();
      clearSidebarMobileDragStyles();
    },
  });

  const recoverInterruptedMobileSwipe = React.useCallback(() => {
    cancelSidebarMobileDragFrame();
    clearSwipeSession();
    clearMobileDragSettleTimeout();
    cancelMobileMotion();

    if (openMobileRef.current) {
      flushSync(() => {
        setSuppressMobileCloseAnimation(true);
        setOpenMobile(false);
      });
    }

    clearSidebarMobileDragStyles();
  }, [
    cancelMobileMotion,
    clearMobileDragSettleTimeout,
    clearSwipeSession,
    setOpenMobile,
    setSuppressMobileCloseAnimation,
  ]);

  const beginSwipe = React.useCallback(
    (args: {
      input: "pointer" | "touch";
      id: number;
      x: number;
      y: number;
      timeStamp: number;
      target: EventTarget | null;
      canPreventDefault: boolean;
    }) => {
      if (isNativeTabBackSwipeStart(args.x)) return;

      if (openMobileRef.current) {
        if (
          !swipeSessionRef.current?.dragging &&
          getMobileMotionDirection() !== "closing"
        ) {
          return;
        }

        recoverInterruptedMobileSwipe();
      } else if (
        swipeSessionRef.current?.dragging ||
        getMobileMotionDirection() !== null
      ) {
        recoverInterruptedMobileSwipe();
      } else {
        clearSwipeSession();
      }

      startSwipeSession({
        ...args,
        width: getSidebarMobilePanelWidth(),
        initialProgress: 0,
        selectionRoot: getSidebarSwipeSelectionRoot(args.target),
      });
    },
    [
      clearSwipeSession,
      getMobileMotionDirection,
      recoverInterruptedMobileSwipe,
      startSwipeSession,
      swipeSessionRef,
    ],
  );

  const startTouchSwipe = React.useCallback(
    (event: TouchEvent) => {
      if (
        event.defaultPrevented ||
        !isCompactViewport ||
        event.touches.length !== 1 ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      const touch = event.touches.item(0);

      if (touch == null) {
        return;
      }

      beginSwipe({
        input: "touch",
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        timeStamp: event.timeStamp,
        target: event.target,
        canPreventDefault: true,
      });
    },
    [beginSwipe, isCompactViewport],
  );

  const startPointerSwipe = React.useCallback(
    (event: PointerEvent) => {
      if (
        event.defaultPrevented ||
        !isCompactViewport ||
        event.pointerType !== "touch" ||
        !event.isPrimary ||
        event.button !== 0 ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      beginSwipe({
        input: "pointer",
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        timeStamp: event.timeStamp,
        target: event.target,
        canPreventDefault: true,
      });
    },
    [beginSwipe, isCompactViewport],
  );

  React.useEffect(() => {
    const cancelSwipeForTextSelection = () => {
      const session = swipeSessionRef.current;
      const selectionRoot = session?.selectionRoot;

      if (
        session !== null &&
        selectionRoot !== null &&
        selectionRoot !== undefined &&
        hasTextSelectionWithin(selectionRoot)
      ) {
        if (session.dragging) {
          recoverInterruptedMobileSwipe();
        } else {
          clearSwipeSession();
        }
      }
    };

    document.addEventListener("pointerdown", startPointerSwipe, {
      capture: true,
      passive: true,
    });
    document.addEventListener("touchstart", startTouchSwipe, {
      capture: true,
      passive: true,
    });
    document.addEventListener("selectionchange", cancelSwipeForTextSelection);

    return () => {
      document.removeEventListener("pointerdown", startPointerSwipe, {
        capture: true,
      });
      document.removeEventListener("touchstart", startTouchSwipe, {
        capture: true,
      });
      document.removeEventListener(
        "selectionchange",
        cancelSwipeForTextSelection,
      );
    };
  }, [
    clearSwipeSession,
    recoverInterruptedMobileSwipe,
    startPointerSwipe,
    startTouchSwipe,
    swipeSessionRef,
  ]);

  const handleWheelSwipe = React.useCallback(
    (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        !isCompactViewport ||
        openMobileRef.current ||
        !isSidebarInsetSwipeTarget(event.target) ||
        shouldIgnoreSidebarSwipeTarget(event.target)
      ) {
        return;
      }

      const absDeltaX = Math.abs(event.deltaX);
      const absDeltaY = Math.abs(event.deltaY);

      if (
        absDeltaX < SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX ||
        absDeltaX <= absDeltaY * 1.25
      ) {
        return;
      }

      if (
        event.target instanceof Element &&
        isInsideHorizontalScrollRegion(event.target)
      ) {
        return;
      }

      if (event.cancelable) {
        event.preventDefault();
      }

      wheelSwipeDeltaRef.current += event.deltaX;

      if (wheelSwipeResetTimeoutRef.current !== null) {
        window.clearTimeout(wheelSwipeResetTimeoutRef.current);
      }

      wheelSwipeResetTimeoutRef.current = window.setTimeout(() => {
        wheelSwipeDeltaRef.current = 0;
        wheelSwipeResetTimeoutRef.current = null;
      }, SIDEBAR_MOBILE_WHEEL_SWIPE_RESET_MS);

      if (
        Math.abs(wheelSwipeDeltaRef.current) <
        SIDEBAR_MOBILE_WHEEL_SWIPE_OPEN_DISTANCE_PX
      ) {
        return;
      }

      clearWheelSwipe();
      openMobileSidebar();
    },
    [clearWheelSwipe, isCompactViewport, openMobileSidebar],
  );

  React.useEffect(() => {
    if (!isCompactViewport) {
      clearWheelSwipe();

      return;
    }

    document.addEventListener("wheel", handleWheelSwipe, {
      capture: true,
      passive: false,
    });

    return () => {
      document.removeEventListener("wheel", handleWheelSwipe, {
        capture: true,
      });
      clearWheelSwipe();
    };
  }, [clearWheelSwipe, handleWheelSwipe, isCompactViewport]);

  React.useEffect(() => {
    if (!isCompactViewport) {
      clearSwipeSession();
      clearSidebarMobileDragStyles();

      return;
    }

    if (openMobile && swipeSessionRef.current === null) {
      clearSwipeSession();
    }
  }, [clearSwipeSession, isCompactViewport, openMobile, swipeSessionRef]);

  const shelfState = isCompactViewport
    ? openMobile
      ? "open"
      : "closed"
    : undefined;

  const panelShelfState = usePanelShelfState({
    isCompactViewport,
    isSidebarDrawerOpen: openMobile,
  });

  return (
    <div
      ref={ref}
      data-sidebar="inset"
      data-sidebar-shelf={shelfState}
      data-panel-shelf={panelShelfState}
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background max-md:z-30 max-md:touch-pan-y group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
        SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS,
        "max-md:motion-safe:data-[sidebar-shelf=open]:scale-96",
        "data-[panel-shelf=full]:-translate-x-full",
        "max-md:motion-safe:data-[sidebar-shelf]:will-change-[translate,scale]",
        isFramed && [
          "overflow-clip rounded-2xl border-r",
          SIDEBAR_FRAMED_CARD_EDGE_CLASS,
        ],
        isFramed && !open && "ml-(--omnyo-window-frame-lip)",
        className,
      )}
      {...props}
    />
  );
});

const SidebarContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div">
>(({ className, ...props }, ref) => {
  return (
    <div
      ref={ref}
      data-sidebar="content"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto",
        className,
      )}
      {...props}
    />
  );
});

SidebarContent.displayName = "SidebarContent";

const SidebarMenu = React.forwardRef<
  HTMLUListElement,
  React.ComponentProps<"ul">
>(({ className, ...props }, ref) => (
  <ul
    ref={ref}
    data-sidebar="menu"
    className={cn("flex w-full min-w-0 flex-col gap-1", className)}
    {...props}
  />
));

SidebarMenu.displayName = "SidebarMenu";

const SidebarMenuItem = React.forwardRef<
  HTMLLIElement,
  React.ComponentProps<"li">
>(({ className, ...props }, ref) => (
  <li
    ref={ref}
    data-sidebar="menu-item"
    className={cn("group/menu-item relative", className)}
    {...props}
  />
));

SidebarMenuItem.displayName = "SidebarMenuItem";

const SIDEBAR_MENU_BUTTON_CLASS =
  "flex h-8 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-[10px] p-2 text-left text-sm outline-none ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[state=open]:hover:bg-sidebar-accent data-[state=open]:hover:text-sidebar-accent-foreground [&>span:last-child]:truncate [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0";

const SidebarMenuButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & {
    asChild?: boolean;
    tooltip?: React.ComponentProps<typeof TooltipContent>;
  }
>(({ asChild = false, tooltip, className, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  const isCompactViewport = useIsSidebarCompactViewport();
  const open = useSidebarDesktopOpen();
  const state = open ? "expanded" : "collapsed";

  const button = (
    <Comp
      ref={ref}
      data-sidebar="menu-button"
      className={cn(
        SIDEBAR_MENU_BUTTON_CLASS,
        LIST_HOVER_TRANSITION,
        className,
      )}
      {...props}
    />
  );

  if (!tooltip) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isCompactViewport}
        {...tooltip}
      />
    </Tooltip>
  );
});

SidebarMenuButton.displayName = "SidebarMenuButton";

export {
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useCloseMobileSidebar,
  useIsMobileSidebarClosing,
  useIsMobileSidebarOpen,
  useIsSidebarCompactViewport,
  useIsSidebarFramed,
  useIsSidebarShowing,
  useOptionalIsSidebarShowing,
  useOptionalSidebarActions,
  useSidebarActions,
  useSidebarDesktopOpen,
  useSidebarWidth,
};
