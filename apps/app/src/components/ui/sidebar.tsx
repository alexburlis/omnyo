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
  type SpringMotion,
} from "@omnyo/shared-ui/motion";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { APP_OVERLAY_LAYER } from "./app-overlay-layers.js";
import { setCompactSidebarDrawerShowing } from "./sidebar-mobile-drawer-visibility.js";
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

/** Hysteresis band so a finger hovering near the threshold does not chatter. */
const SIDEBAR_MOBILE_HAPTIC_HYSTERESIS = 0.08;

/** Suppresses a redundant commit thud right after a threshold detent tick. */
const SIDEBAR_MOBILE_HAPTIC_COMMIT_COOLDOWN_MS = 160;

/** A release after this long without movement carries no momentum. */
const SIDEBAR_MOBILE_SWIPE_MAX_IDLE_MS = 100;

export const SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS = 250;

/** Crisp, responsive iOS spring for the compact drawer (0.22 s response, 0.92 damping). */
export const SIDEBAR_MOBILE_SPRING: SpringMotion = {
  response: 0.22,
  dampingRatio: 0.92,
  durationMs: 220,
};

/** The panel drifts in this far while it sharpens and fades in. */
export const SIDEBAR_MOBILE_PANEL_SLIDE_PX = 64;

/** Subtle focus-pull scale at closed progress so the drawer racks into focus. */
const SIDEBAR_MOBILE_PANEL_FOCUS_SCALE = 0.975;

/** Peak focus-pull blur on the sidebar content at closed progress (0). */
const SIDEBAR_MOBILE_PANEL_CONTENT_BLUR_PX = 5;

/** Focus clears completely by 45% drag, dropping the offscreen filter pass early. */
const SIDEBAR_MOBILE_PANEL_BLUR_CLEAR_PROGRESS = 0.45;

/** The panel reaches full opacity ahead of rest so text is legible mid-swipe. */
const SIDEBAR_MOBILE_PANEL_OPACITY_LEAD = 0.72;

/** Total horizontal sweep (100vw viewport + 52vw feathered tail) of the frosted veil. */
const SIDEBAR_MOBILE_BACKDROP_SWEEP_VW = 152;

/** How far the page behind the open drawer zooms out. */
const SIDEBAR_MOBILE_INSET_SCALE = 0.96;

/** The full-screen frosted glass layer leads slightly so the page softens into calm glass. */
const SIDEBAR_MOBILE_BACKDROP_LEAD = 0.62;

/** The feathered gradient veil finishes its full-screen sweep slightly ahead of rest. */
const SIDEBAR_MOBILE_VEIL_LEAD = 0.8;

/** Fast initial veil fade-in during drag so the spatial feather carries the reveal. */
const SIDEBAR_MOBILE_VEIL_OPACITY_LEAD = 0.12;

const SIDEBAR_MOBILE_PANEL_SETTLE_PROPERTIES = [
  "translate",
  "scale",
  "opacity",
];

const SIDEBAR_MOBILE_CONTENT_SETTLE_PROPERTIES = ["filter"];

const SIDEBAR_MOBILE_BACKDROP_SETTLE_PROPERTIES = ["opacity"];

const SIDEBAR_MOBILE_VEIL_SETTLE_PROPERTIES = ["translate", "opacity"];

const SIDEBAR_MOBILE_INSET_SETTLE_PROPERTIES = ["scale"];

const SIDEBAR_MOBILE_WHEEL_SWIPE_OPEN_DISTANCE_PX = 90;

const SIDEBAR_MOBILE_WHEEL_SWIPE_RESET_MS = 250;

const SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS =
  "max-md:[transition:translate_var(--motion-duration-drawer)_var(--motion-ease-sheet)] motion-reduce:transition-none!";

const SIDEBAR_FRAME_CLASS =
  "bg-(--window-backdrop) pt-(--omnyo-window-frame-top) pr-[calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-right))] pb-(--omnyo-window-frame-bottom) [--omnyo-window-frame-top:calc(var(--omnyo-window-title-bar-height)_+_env(safe-area-inset-top))] [--omnyo-window-frame-lip:0.5rem] [--omnyo-window-frame-bottom:calc(max(var(--omnyo-window-frame-lip),var(--omnyo-app-footer-height))_+_env(safe-area-inset-bottom))]";

const SIDEBAR_FRAMED_PANEL_CLASS =
  "group-data-[framed]/sidebar-wrapper:top-(--omnyo-window-frame-top) group-data-[framed]/sidebar-wrapper:h-[calc(var(--omnyo-shell-height)_-_var(--omnyo-window-frame-top)_-_var(--omnyo-window-frame-bottom))] group-data-[framed]/sidebar-wrapper:border-r-0! group-data-[framed]/sidebar-wrapper:bg-transparent";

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

type SidebarMobileSettle = { durationMs: number; easing: string };

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * The spring that carries the drawer from `from` to `to` progress. A
 * gesture's release velocity (px/s) becomes the spring's initial velocity,
 * so the drawer keeps the finger's speed instead of restarting from rest.
 */
function getSidebarMobileSettle(
  from: number,
  to: number,
  velocityX = 0,
): SidebarMobileSettle {
  if (prefersReducedMotion()) {
    return { durationMs: 0, easing: "" };
  }

  const distance = to - from;

  const rawVelocity =
    Math.abs(distance) < 0.05
      ? 0
      : velocityX / getSidebarMobilePanelWidth() / distance;

  const initialVelocity = Math.min(12, Math.max(-4, rawVelocity));

  return {
    durationMs: SIDEBAR_MOBILE_SPRING.durationMs,
    easing: springEasing(SIDEBAR_MOBILE_SPRING, initialVelocity),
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
  content: HTMLElement | null;
  backdrop: HTMLElement | null;
  veil: HTMLElement | null;
  inset: HTMLElement | null;
};

let cachedSidebarMobileNodes: SidebarMobileMotionNodes = {
  panel: null,
  content: null,
  backdrop: null,
  veil: null,
  inset: null,
};

type SidebarMobileDragLayerState = {
  active: boolean;
  layersPrepared: boolean;
  lastContentFilter: string | null;
  contentWillChangeActive: boolean;
};

let dragLayerState: SidebarMobileDragLayerState = {
  active: false,
  layersPrepared: false,
  lastContentFilter: null,
  contentWillChangeActive: false,
};

type ActiveSidebarMobilePrime = {
  frame1Id: number | null;
  frame2Id: number | null;
  nodes: SidebarMobileMotionNodes;
};

let activeSidebarMobilePrime: ActiveSidebarMobilePrime | null = null;

function restoreSidebarMobilePrimeStyles(nodes: SidebarMobileMotionNodes) {
  const { panel, content, backdrop, veil, inset } = nodes;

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

  if (content !== null) {
    content.style.filter = "";
    content.style.willChange = "";
    content.style.transition = "";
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
 * Warms WebKit/CoreAnimation shaders (`CABackdropLayer`, `CAFilter`) and
 * sidebar display-list rasterization in one invisible paint cycle after lazy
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
  const { panel, content, backdrop, veil, inset } = nodes;

  if (panel === null || backdrop === null || veil === null) {
    return;
  }

  backdrop.setAttribute("data-vaul-animate", "false");
  backdrop.style.transition = "none";
  backdrop.style.opacity = "0.001";
  backdrop.style.pointerEvents = "none";

  veil.setAttribute("data-vaul-animate", "false");
  veil.style.transition = "none";
  veil.style.translate = "-140vw";
  veil.style.opacity = "0.001";

  panel.setAttribute("data-vaul-animate", "false");
  panel.style.transition = "none";
  panel.style.translate = `-${SIDEBAR_MOBILE_PANEL_SLIDE_PX}px`;
  panel.style.scale = String(SIDEBAR_MOBILE_PANEL_FOCUS_SCALE);
  panel.style.opacity = "0.001";
  panel.style.pointerEvents = "none";

  if (
    content !== null &&
    !document.documentElement.hasAttribute("data-native-tab-bar")
  ) {
    content.style.transition = "none";
    content.style.willChange = "filter";
    content.style.filter = `blur(${SIDEBAR_MOBILE_PANEL_CONTENT_BLUR_PX}px)`;
  }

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

function scheduleSidebarMobileDragProgress(progress: number) {
  if (pendingDragFrameId === null) {
    applySidebarMobileDragStyles({ progress, settle: null });

    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      pendingDragFrameId = window.requestAnimationFrame(() => {
        pendingDragFrameId = null;
        const next = pendingDragProgress;
        pendingDragProgress = null;

        if (next !== null) {
          applySidebarMobileDragStyles({ progress: next, settle: null });
        }
      });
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
      content: null,
      backdrop: null,
      veil: null,
      inset: null,
    };
  }

  const prevPanel = cachedSidebarMobileNodes.panel;

  const panel = resolveCachedMotionNode(
    prevPanel,
    '[data-sidebar="panel"][data-vaul-drawer-direction]',
    document,
    document,
  );

  let content = cachedSidebarMobileNodes.content;

  if (panel === null) {
    content = null;
  } else if (
    panel !== prevPanel ||
    !isCachedMotionElementValid(content, document) ||
    !panel.contains(content)
  ) {
    const foundContent = panel.querySelector('[data-sidebar="sidebar"]');
    content = foundContent instanceof HTMLElement ? foundContent : null;
  }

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

  cachedSidebarMobileNodes = { panel, content, backdrop, veil, inset };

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
  panelPointerEvents: string;
  contentFilter: string | null;
  insetScale: string | null;
};

function shouldPreserveNoneContentFilter(
  toProgress: number,
  blurPanelContent: boolean,
): boolean {
  const clampedTo = clamp01(toProgress);

  return (
    blurPanelContent &&
    dragLayerState.lastContentFilter === "none" &&
    (clampedTo === 0 || clampedTo >= SIDEBAR_MOBILE_PANEL_BLUR_CLEAR_PROGRESS)
  );
}

function computeSidebarMobileLayerValues({
  progress,
  reducedMotion,
  blurPanelContent,
  isLiveDrag,
  useDragVeilOpacity,
  preserveNoneFilter,
}: {
  progress: number;
  reducedMotion: boolean;
  blurPanelContent: boolean;
  isLiveDrag: boolean;
  useDragVeilOpacity: boolean;
  preserveNoneFilter: boolean;
}): SidebarMobileLayerValues {
  const clamped = clamp01(progress);
  const backdropLead = clamp01(clamped / SIDEBAR_MOBILE_BACKDROP_LEAD);
  const veilProgress = clamp01(clamped / SIDEBAR_MOBILE_VEIL_LEAD);
  const panelOpacity = clamp01(clamped / SIDEBAR_MOBILE_PANEL_OPACITY_LEAD);

  const panelScale = reducedMotion
    ? 1
    : SIDEBAR_MOBILE_PANEL_FOCUS_SCALE +
      (1 - SIDEBAR_MOBILE_PANEL_FOCUS_SCALE) * clamped;

  let contentFilter: string | null = null;

  if (blurPanelContent) {
    const rawBlurPx =
      SIDEBAR_MOBILE_PANEL_CONTENT_BLUR_PX *
      (1 - clamp01(clamped / SIDEBAR_MOBILE_PANEL_BLUR_CLEAR_PROGRESS));

    const contentBlurPx = isLiveDrag
      ? Math.round(rawBlurPx * 2) / 2
      : rawBlurPx;

    if (isLiveDrag) {
      contentFilter = contentBlurPx <= 0 ? "none" : `blur(${contentBlurPx}px)`;
    } else if (preserveNoneFilter) {
      contentFilter = "none";
    } else {
      contentFilter =
        contentBlurPx <= 0.05
          ? "blur(0px)"
          : `blur(${contentBlurPx.toFixed(2)}px)`;
    }
  }

  const veilOpacity = reducedMotion
    ? clamped
    : useDragVeilOpacity
      ? clamp01(clamped / SIDEBAR_MOBILE_VEIL_OPACITY_LEAD)
      : clamped;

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
    panelPointerEvents: clamped === 0 ? "none" : "",
    contentFilter,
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
 * drifts in from soft focus into crisp clarity. `settle` null tracks a finger
 * 1:1; otherwise each layer springs to the target.
 */
function applySidebarMobileDragStyles({
  progress,
  settle,
  pinForSettle = false,
  preserveNoneFilter,
  nodes = getSidebarMobileMotionNodes(),
}: {
  progress: number;
  settle: SidebarMobileSettle | null;
  pinForSettle?: boolean;
  preserveNoneFilter?: boolean;
  nodes?: ReturnType<typeof getSidebarMobileMotionNodes>;
}) {
  cancelSidebarMobilePrime();

  if (!pinForSettle || settle !== null) {
    cancelSidebarMobileSpringAnimations();
  }

  if (settle !== null || pinForSettle) {
    cancelSidebarMobileDragFrame();
  }

  const { panel, content, backdrop, veil, inset } = nodes;

  const isLiveDrag = settle === null && !pinForSettle;
  const needsStaticSetup = !dragLayerState.layersPrepared || !isLiveDrag;

  const reducedMotion = prefersReducedMotion();

  const blurPanelContent =
    !reducedMotion &&
    !document.documentElement.hasAttribute("data-native-tab-bar");

  const resolvedPreserveNoneFilter =
    preserveNoneFilter ??
    (settle !== null &&
      shouldPreserveNoneContentFilter(progress, blurPanelContent));

  dragLayerState.active = true;
  dragLayerState.layersPrepared = isLiveDrag;

  const values = computeSidebarMobileLayerValues({
    progress,
    reducedMotion,
    blurPanelContent,
    isLiveDrag,
    useDragVeilOpacity: settle === null,
    preserveNoneFilter: resolvedPreserveNoneFilter,
  });

  if (panel !== null) {
    if (needsStaticSetup) {
      panel.setAttribute("data-vaul-animate", "false");
      panel.style.transition = sidebarMobileTransition(
        SIDEBAR_MOBILE_PANEL_SETTLE_PROPERTIES,
        settle,
      );
    }

    panel.style.translate = values.panelTranslate;
    panel.style.scale = values.panelScale;
    panel.style.opacity = values.panelOpacity;
    panel.style.pointerEvents = values.panelPointerEvents;

    if (values.clamped === 0) {
      panel.setAttribute("data-sidebar-mobile-closing", "true");
    } else {
      panel.removeAttribute("data-sidebar-mobile-closing");
    }
  }

  if (content !== null) {
    if (!blurPanelContent || values.contentFilter === null) {
      if (needsStaticSetup) {
        content.style.filter = "";
        content.style.transition = "";
        dragLayerState.lastContentFilter = null;
      }

      if (dragLayerState.contentWillChangeActive) {
        content.style.willChange = "";
        dragLayerState.contentWillChangeActive = false;
      }
    } else {
      const needsFilterWillChange = values.contentFilter !== "none";

      if (needsFilterWillChange !== dragLayerState.contentWillChangeActive) {
        content.style.willChange = needsFilterWillChange ? "filter" : "";
        dragLayerState.contentWillChangeActive = needsFilterWillChange;
      }

      if (needsStaticSetup) {
        content.style.transition = sidebarMobileTransition(
          SIDEBAR_MOBILE_CONTENT_SETTLE_PROPERTIES,
          settle,
        );
      }

      if (values.contentFilter !== dragLayerState.lastContentFilter) {
        content.style.filter = values.contentFilter;
        dragLayerState.lastContentFilter = values.contentFilter;
      }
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

    backdrop.style.opacity = values.backdropOpacity;
    backdrop.style.pointerEvents = values.backdropPointerEvents;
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

    veil.style.translate = values.veilTranslate;
    veil.style.opacity = values.veilOpacity;
  }

  if (inset !== null && values.insetScale !== null) {
    if (needsStaticSetup) {
      inset.style.transition = sidebarMobileTransition(
        SIDEBAR_MOBILE_INSET_SETTLE_PROPERTIES,
        settle,
      );
    }

    inset.style.scale = values.insetScale;
  }
}

function clearSidebarMobileDragStyles({
  cancelPanelAnimations = true,
}: {
  cancelPanelAnimations?: boolean;
} = {}) {
  cancelSidebarMobileDragFrame();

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

  const hadContentWillChange = dragLayerState.contentWillChangeActive;

  dragLayerState = {
    active: false,
    layersPrepared: false,
    lastContentFilter: null,
    contentWillChangeActive: false,
  };

  const { panel, content, backdrop, veil, inset } =
    getSidebarMobileMotionNodes();

  if (panel !== null) {
    panel.removeAttribute("data-vaul-animate");
    panel.removeAttribute("data-sidebar-mobile-closing");
    panel.style.translate = "";
    panel.style.scale = "";
    panel.style.opacity = "";
    panel.style.transition = "";
    panel.style.pointerEvents = "";
  }

  if (content !== null) {
    content.style.filter = "";
    content.style.transition = "";

    if (hadContentWillChange || content.style.willChange !== "") {
      content.style.willChange = "";
    }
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

/**
 * Springs the drawer between rest states for taps or swipe settles. Uses WAAPI
 * animations over settled target inline styles when available to avoid a
 * synchronous style/layout flush (`getComputedStyle`) before Frame 1, falling
 * back to CSS transitions when WAAPI is unavailable.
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
      preserveNoneFilter: false,
      nodes,
    });

    return 0;
  }

  const reducedMotion = prefersReducedMotion();

  const blurPanelContent =
    !reducedMotion &&
    !document.documentElement.hasAttribute("data-native-tab-bar");

  const preserveNoneFilter = shouldPreserveNoneContentFilter(
    to,
    blurPanelContent,
  );

  if (nodes.panel !== null && typeof nodes.panel.animate === "function") {
    const fromValues = computeSidebarMobileLayerValues({
      progress: from,
      reducedMotion,
      blurPanelContent,
      isLiveDrag: false,
      useDragVeilOpacity: true,
      preserveNoneFilter: false,
    });

    const toValues = computeSidebarMobileLayerValues({
      progress: to,
      reducedMotion,
      blurPanelContent,
      isLiveDrag: false,
      useDragVeilOpacity: false,
      preserveNoneFilter,
    });

    const started: Animation[] = [];

    const timing: KeyframeAnimationOptions = {
      duration: settle.durationMs,
      easing: settle.easing,
    };

    const startAnimation = (
      element: HTMLElement | null,
      keyframes: Keyframe[],
      options: KeyframeAnimationOptions = timing,
    ) => {
      if (element === null || typeof element.animate !== "function") {
        return;
      }

      const animation = element.animate(keyframes, options);
      started.push(animation);
    };

    try {
      applySidebarMobileDragStyles({
        progress: to,
        settle: null,
        pinForSettle: true,
        preserveNoneFilter,
        nodes,
      });

      startAnimation(nodes.panel, [
        {
          translate: fromValues.panelTranslate,
          ...(reducedMotion ? {} : { scale: fromValues.panelScale }),
          opacity:
            fromValues.clamped <= 0 && toValues.clamped > 0
              ? "0.02"
              : fromValues.panelOpacity,
        },
        {
          translate: toValues.panelTranslate,
          ...(reducedMotion ? {} : { scale: toValues.panelScale }),
          opacity: toValues.panelOpacity,
        },
      ]);

      if (
        blurPanelContent &&
        !preserveNoneFilter &&
        fromValues.contentFilter !== null &&
        toValues.contentFilter !== null &&
        fromValues.contentFilter !== toValues.contentFilter
      ) {
        startAnimation(nodes.content, [
          { filter: fromValues.contentFilter },
          { filter: toValues.contentFilter },
        ]);
      }

      startAnimation(nodes.backdrop, [
        { opacity: fromValues.backdropOpacity },
        { opacity: toValues.backdropOpacity },
      ]);

      if (!reducedMotion && toValues.clamped >= 1) {
        startAnimation(nodes.veil, [
          { translate: fromValues.veilTranslate },
          { translate: toValues.veilTranslate },
        ]);
        startAnimation(
          nodes.veil,
          [
            { opacity: fromValues.veilOpacity },
            { opacity: toValues.veilOpacity },
          ],
          {
            duration: Math.min(75, settle.durationMs),
            easing: "ease-out",
          },
        );
      } else {
        startAnimation(nodes.veil, [
          {
            translate: fromValues.veilTranslate,
            opacity: fromValues.veilOpacity,
          },
          {
            translate: toValues.veilTranslate,
            opacity: toValues.veilOpacity,
          },
        ]);
      }

      if (
        !reducedMotion &&
        fromValues.insetScale !== null &&
        toValues.insetScale !== null
      ) {
        startAnimation(nodes.inset, [
          { scale: fromValues.insetScale },
          { scale: toValues.insetScale },
        ]);
      }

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
    preserveNoneFilter: false,
    nodes,
  });

  if (nodes.panel !== null) {
    void window.getComputedStyle(nodes.panel).opacity;
  }

  applySidebarMobileDragStyles({
    progress: to,
    settle,
    preserveNoneFilter,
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

type SidebarContext = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  openMobileSidebar: () => void;
  closeMobileSidebar: () => void;
  isMobileSidebarClosing: boolean;
  isMobileSidebarRealized: boolean;
  suppressMobileOpenAnimation: boolean;
  setSuppressMobileOpenAnimation: (suppress: boolean) => void;
  suppressMobileCloseAnimation: boolean;
  setSuppressMobileCloseAnimation: (suppress: boolean) => void;
  getMobileMotionDirection: () => MobileSidebarMotionDirection;
  registerMobileMotion: (
    direction: MobileSidebarMotionDirection,
    cancel: (() => void) | null,
  ) => void;
  cancelMobileMotion: () => void;
  isCompactViewport: boolean;
  toggleSidebar: () => void;
};

type SidebarActionsContext = {
  setOpen: (open: boolean | ((value: boolean) => boolean)) => void;
  setOpenMobile: React.Dispatch<React.SetStateAction<boolean>>;
  openMobileSidebar: () => void;
  closeMobileSidebar: () => void;
  settleMobileSwipe: (
    shouldOpen: boolean,
    fromProgress: number,
    velocityX: number,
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

const SidebarContext = React.createContext<SidebarContext | null>(null);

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

const SidebarCollapsedRailWidthContext = React.createContext<string | null>(
  null,
);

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

function useOptionalSidebar() {
  return React.useContext(SidebarContext);
}

function useSidebar() {
  return useRequiredSidebarSlice(SidebarContext, "useSidebar");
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

function useSidebarKeepsCollapsedRail(): boolean {
  return React.useContext(SidebarCollapsedRailWidthContext) !== null;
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
    collapsedRailWidth?: string;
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
      collapsedRailWidth,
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

    const desktopCollapsedRailWidth = isCompactViewport
      ? null
      : (collapsedRailWidth ?? null);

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
    const pendingCloseSpringRef = React.useRef(false);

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

    const mobileSettleTimeoutRef = React.useRef<number | null>(null);
    const mobileOpenCommitFrameRef = React.useRef<number | null>(null);
    const mobileOpenCommitTimeoutRef = React.useRef<number | null>(null);

    const mobileMotionRef = React.useRef<{
      direction: MobileSidebarMotionDirection;
      cancel: (() => void) | null;
    }>({ direction: null, cancel: null });

    const clearMobileOpenCommit = React.useCallback(() => {
      if (
        mobileOpenCommitFrameRef.current !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(mobileOpenCommitFrameRef.current);
      }

      mobileOpenCommitFrameRef.current = null;

      if (mobileOpenCommitTimeoutRef.current !== null) {
        window.clearTimeout(mobileOpenCommitTimeoutRef.current);
        mobileOpenCommitTimeoutRef.current = null;
      }
    }, []);

    const clearMobileSettleTimeout = React.useCallback(() => {
      clearMobileOpenCommit();

      if (mobileSettleTimeoutRef.current !== null) {
        window.clearTimeout(mobileSettleTimeoutRef.current);
        mobileSettleTimeoutRef.current = null;
      }
    }, [clearMobileOpenCommit]);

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
      pendingCloseSpringRef.current = false;
      clearMobileSettleTimeout();
      cancelSidebarMobileSpringAnimations();
      active.cancel?.();
      setMobileCloseState({ phase: "idle" });
    }, [clearMobileSettleTimeout]);

    const openMobileRef = React.useRef(openMobile);
    const pendingClearDragAttributesRef = React.useRef(false);
    React.useLayoutEffect(() => {
      openMobileRef.current = openMobile;
    }, [openMobile]);

    React.useLayoutEffect(() => {
      if (!pendingClearDragAttributesRef.current) return;
      pendingClearDragAttributesRef.current = false;
      clearSidebarMobileDragStyles();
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

    const closeMobileSidebar = React.useCallback(() => {
      if (
        !openMobileRef.current ||
        getMobileMotionDirection() === "closing" ||
        pendingCloseSpringRef.current
      ) {
        return;
      }

      cancelMobileMotion();
      closeRequestIdRef.current += 1;
      const requestId = closeRequestIdRef.current;
      pendingCloseSpringRef.current = true;
      registerMobileMotion("closing", () => {
        pendingCloseSpringRef.current = false;
        clearMobileSettleTimeout();
      });
      setMobileCloseState({ phase: "closing", requestId });
      shellHaptic("impact-light");
    }, [
      cancelMobileMotion,
      clearMobileSettleTimeout,
      getMobileMotionDirection,
      registerMobileMotion,
    ]);

    React.useLayoutEffect(() => {
      if (
        mobileCloseState.phase !== "closing" ||
        !pendingCloseSpringRef.current
      ) {
        return;
      }

      pendingCloseSpringRef.current = false;

      if (!openMobileRef.current) {
        registerMobileMotion(null, null);
        setMobileCloseState({ phase: "idle" });

        return;
      }

      const finishClose = () => {
        mobileSettleTimeoutRef.current = null;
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

      const settleMs = springSidebarMobileProgress(1, 0);

      if (settleMs <= 0) {
        finishClose();

        return;
      }

      registerMobileMotion("closing", clearMobileSettleTimeout);
      mobileSettleTimeoutRef.current = window.setTimeout(finishClose, settleMs);
    }, [clearMobileSettleTimeout, mobileCloseState, registerMobileMotion]);

    const scheduleDeferredMobileOpenCommit = React.useCallback(
      (commitOpenState: () => void) => {
        if (typeof window.requestAnimationFrame !== "function") {
          commitOpenState();

          return;
        }

        let framesSeen = 0;

        const scheduleCommit = () => {
          mobileOpenCommitFrameRef.current = window.requestAnimationFrame(
            () => {
              mobileOpenCommitFrameRef.current = null;
              framesSeen += 1;

              if (framesSeen < 2) {
                scheduleCommit();

                return;
              }

              mobileOpenCommitTimeoutRef.current = window.setTimeout(() => {
                mobileOpenCommitTimeoutRef.current = null;
                commitOpenState();
              }, 0);
            },
          );
        };

        scheduleCommit();
      },
      [],
    );

    const completeDeferredMobileOpen = React.useCallback(
      (settleMs: number) => {
        if (settleMs <= 0) {
          registerMobileMotion(null, null);
          pendingClearDragAttributesRef.current = true;
          setSuppressMobileOpenAnimation(false);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);

          return;
        }

        const commitOpenState = () => {
          setSuppressMobileOpenAnimation(true);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);
        };

        pendingClearDragAttributesRef.current = false;
        registerMobileMotion("opening", clearMobileSettleTimeout);
        scheduleDeferredMobileOpenCommit(commitOpenState);

        mobileSettleTimeoutRef.current = window.setTimeout(() => {
          mobileSettleTimeoutRef.current = null;
          clearMobileOpenCommit();
          registerMobileMotion(null, null);

          if (!openMobileRef.current) {
            pendingClearDragAttributesRef.current = true;
            commitOpenState();
          } else {
            clearSidebarMobileDragStyles({ cancelPanelAnimations: false });
          }
        }, settleMs);
      },
      [
        clearMobileOpenCommit,
        clearMobileSettleTimeout,
        registerMobileMotion,
        scheduleDeferredMobileOpenCommit,
      ],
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

        shellHaptic("impact-light");
        const settleMs = springSidebarMobileProgress(0, 1);
        registerMobileMotion("opening", clearMobileSettleTimeout);
        mobileSettleTimeoutRef.current = window.setTimeout(() => {
          mobileSettleTimeoutRef.current = null;
          registerMobileMotion(null, null);
          pendingClearDragAttributesRef.current = true;
          setSuppressMobileOpenAnimation(true);
          setSuppressMobileCloseAnimation(false);
          setOpenMobile(true);
        }, settleMs);

        return;
      }

      shellHaptic("impact-light");
      completeDeferredMobileOpen(springSidebarMobileProgress(0, 1));
    }, [
      cancelMobileMotion,
      clearMobileSettleTimeout,
      completeDeferredMobileOpen,
      realizeMobileSidebar,
      registerMobileMotion,
    ]);

    const settleMobileSwipe = React.useCallback(
      (shouldOpen: boolean, fromProgress: number, velocityX: number) => {
        clearMobileSettleTimeout();

        const target = shouldOpen ? 1 : 0;

        const settleMs = springSidebarMobileProgress(
          fromProgress,
          target,
          velocityX,
        );

        if (shouldOpen) {
          completeDeferredMobileOpen(settleMs);

          return;
        }

        const finishClose = () => {
          registerMobileMotion(null, null);

          if (openMobileRef.current) {
            flushSync(() => {
              setSuppressMobileCloseAnimation(true);
              setOpenMobile(false);
            });
          }

          clearSidebarMobileDragStyles();
        };

        if (settleMs <= 0) {
          finishClose();

          return;
        }

        registerMobileMotion("closing", clearMobileSettleTimeout);
        mobileSettleTimeoutRef.current = window.setTimeout(() => {
          mobileSettleTimeoutRef.current = null;
          finishClose();
        }, settleMs);
      },
      [
        clearMobileSettleTimeout,
        completeDeferredMobileOpen,
        registerMobileMotion,
      ],
    );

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

      if (openMobileRef.current) {
        closeMobileSidebar();

        return;
      }

      openMobileSidebar();
    }, [closeMobileSidebar, openMobileSidebar, setOpen]);

    const state = open ? "expanded" : "collapsed";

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

    const contextValue = React.useMemo<SidebarContext>(
      () => ({
        state,
        open,
        setOpen,
        isCompactViewport,
        openMobile,
        setOpenMobile,
        openMobileSidebar,
        closeMobileSidebar,
        isMobileSidebarClosing,
        isMobileSidebarRealized,
        suppressMobileOpenAnimation,
        setSuppressMobileOpenAnimation,
        suppressMobileCloseAnimation,
        setSuppressMobileCloseAnimation,
        getMobileMotionDirection,
        registerMobileMotion,
        cancelMobileMotion,
        toggleSidebar,
      }),
      [
        state,
        open,
        setOpen,
        isCompactViewport,
        openMobile,
        setOpenMobile,
        openMobileSidebar,
        closeMobileSidebar,
        isMobileSidebarClosing,
        isMobileSidebarRealized,
        suppressMobileOpenAnimation,
        setSuppressMobileOpenAnimation,
        suppressMobileCloseAnimation,
        setSuppressMobileCloseAnimation,
        getMobileMotionDirection,
        registerMobileMotion,
        cancelMobileMotion,
        toggleSidebar,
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
                  <SidebarContext.Provider value={contextValue}>
                    <SidebarShowingContext.Provider value={isSidebarShowing}>
                      <SidebarWidthContext.Provider value={width}>
                        <SidebarCollapsedRailWidthContext.Provider
                          value={desktopCollapsedRailWidth}
                        >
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
                                isFramed
                                  ? SIDEBAR_FRAME_CLASS
                                  : "pb-(--omnyo-app-footer-height)",
                                className,
                              )}
                              ref={ref}
                              {...props}
                            >
                              {children}
                            </div>
                          </SidebarFramedContext.Provider>
                        </SidebarCollapsedRailWidthContext.Provider>
                      </SidebarWidthContext.Provider>
                    </SidebarShowingContext.Provider>
                  </SidebarContext.Provider>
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

    const collapsedRailWidth = React.useContext(
      SidebarCollapsedRailWidthContext,
    );

    const widthStyle = {
      "--sidebar-width": width,
      ...(collapsedRailWidth === null
        ? {}
        : { "--sidebar-rail-width": collapsedRailWidth }),
    } as React.CSSProperties;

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
        data-collapsible={
          state === "collapsed"
            ? collapsedRailWidth === null
              ? "offcanvas"
              : "rail"
            : ""
        }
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
            "group-data-[collapsible=rail]:w-(--sidebar-rail-width)",
          )}
        />
        <div
          data-sidebar="panel"
          className={cn(
            "fixed inset-y-0 left-0 z-10 flex h-[calc(var(--omnyo-shell-height)_-_var(--omnyo-app-footer-height))] w-(--sidebar-width) translate-x-0 select-none flex-col bg-(--material-chrome) text-sidebar-foreground [transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth),width_0s_linear_0s,visibility_0s_linear_0s] motion-reduce:transition-none! group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
            "group-data-[collapsible=offcanvas]:invisible group-data-[collapsible=offcanvas]:-translate-x-full group-data-[collapsible=offcanvas]:[transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth),width_0s_linear_0s,visibility_0s_linear_var(--motion-duration-sidebar)]",
            "group-data-[collapsible=rail]:w-(--sidebar-rail-width) group-data-[collapsible=rail]:[transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth),width_0s_linear_var(--motion-duration-sidebar),visibility_0s_linear_0s]",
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

const SidebarCollapsibleBody = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & { contentInFlow?: boolean }
>(({ className, children, contentInFlow = false, ...props }, ref) => {
  const open = useSidebarDesktopOpen();
  const width = React.useContext(SidebarWidthContext);
  const collapsedRailWidth = React.useContext(SidebarCollapsedRailWidthContext);
  const isFramed = useIsSidebarFramed();

  return (
    <div
      ref={ref}
      data-sidebar="collapsible-body"
      inert={collapsedRailWidth !== null && !open ? true : undefined}
      className={cn(
        "relative min-w-0 flex-1 [transition:visibility_0s_linear_0s] group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
        "group-data-[collapsible=rail]:invisible group-data-[collapsible=rail]:[transition:visibility_0s_linear_var(--motion-duration-sidebar)]",
        isFramed
          ? [
              "bg-background border-r border-r-(--card-edge) rounded-tl-2xl rounded-bl-2xl [clip-path:inset(0_-6px_0_0_round_1rem_0_0_1rem)]",
              SIDEBAR_FRAMED_CARD_EDGE_CLASS,
            ]
          : "[clip-path:inset(0_-6px_0_0)]",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex translate-x-0 [transition:translate_var(--motion-duration-sidebar)_var(--motion-ease-smooth)] motion-reduce:transition-none! group-data-[sidebar-instant]/sidebar-wrapper:transition-none! group-data-[collapsible=rail]:-translate-x-full group-data-[collapsible=rail]:bg-(--omnyo-sidebar-shield)",
          contentInFlow ? "relative h-full" : "absolute inset-y-0 right-0",
        )}
        style={{
          width:
            collapsedRailWidth === null
              ? "100%"
              : `calc(${width} - ${collapsedRailWidth})`,
        }}
      >
        {children}
      </div>
    </div>
  );
});

SidebarCollapsibleBody.displayName = "SidebarCollapsibleBody";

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
    const closeDetentArmedRef = React.useRef(false);
    const lastCloseDetentTimeRef = React.useRef(-Infinity);

    const { beginPointerDrag, beginTouchDrag } = useHorizontalDismissDrag({
      direction: "left",
      allowBrowserEdgeStart: true,
      dismissTiming: "settled",
      enabled: open,
      intentPx: SIDEBAR_MOBILE_SWIPE_OPEN_INTENT_PX,
      getWidth: getSidebarMobilePanelWidth,
      onDragStart: () => {
        cancelMobileMotion();
        closeDetentArmedRef.current = false;
        lastCloseDetentTimeRef.current = -Infinity;
      },
      onClear: () => {
        registerMobileMotion(null, null);
        closeDetentArmedRef.current = false;
        lastCloseDetentTimeRef.current = -Infinity;
        clearSidebarMobileDragStyles();
      },
      onDismiss: () => {
        registerMobileMotion(null, null);
        closeDetentArmedRef.current = false;
        lastCloseDetentTimeRef.current = -Infinity;
        onOpenChange(false);
      },
      getSettleMs: () => getSidebarMobileSettle(0, 1).durationMs,
      shouldDismiss: shouldCloseSidebarMobileSwipe,
      onProgress: ({ progress, fromProgress, velocityX, settling }) => {
        const now = performance.now();

        if (!settling) {
          if (
            !closeDetentArmedRef.current &&
            progress <= SIDEBAR_MOBILE_SWIPE_CLOSE_RATIO
          ) {
            closeDetentArmedRef.current = true;
            lastCloseDetentTimeRef.current = now;
            shellHaptic("selection");
          } else if (
            closeDetentArmedRef.current &&
            progress >
              SIDEBAR_MOBILE_SWIPE_CLOSE_RATIO +
                SIDEBAR_MOBILE_HAPTIC_HYSTERESIS
          ) {
            closeDetentArmedRef.current = false;
            lastCloseDetentTimeRef.current = now;
            shellHaptic("selection");
          }

          scheduleSidebarMobileDragProgress(progress);

          return;
        }

        if (progress === 0) {
          registerMobileMotion("closing", null);

          if (
            now - lastCloseDetentTimeRef.current >=
            SIDEBAR_MOBILE_HAPTIC_COMMIT_COOLDOWN_MS
          ) {
            shellHaptic("impact-light");
          }
        } else {
          registerMobileMotion("opening", null);
        }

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

      if (isSidebarRowSwipeTarget(event.target)) return;
      beginTouchDrag(event);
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
          onClick={onDismiss}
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
            "-translate-x-full opacity-0 motion-safe:will-change-[translate,scale,opacity] data-[state=closed]:pointer-events-none data-[state=open]:translate-x-0 data-[state=open]:opacity-100",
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
          onPointerDown={beginPanelPointerDrag}
          onTouchStart={beginPanelTouchDrag}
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
  React.ComponentProps<"main">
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
  const openDetentArmedRef = React.useRef(false);
  const lastOpenDetentTimeRef = React.useRef(-Infinity);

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
      openDetentArmedRef.current = false;
      lastOpenDetentTimeRef.current = -Infinity;
      ensureMobileSidebarRealized();
    },
    onDragMove: (session) => {
      scheduleSidebarMobileDragProgress(session.progress);

      const now = performance.now();

      if (
        !openDetentArmedRef.current &&
        session.progress >= sidebarOpenThreshold(session)
      ) {
        openDetentArmedRef.current = true;
        lastOpenDetentTimeRef.current = now;
        shellHaptic("selection");
      } else if (
        openDetentArmedRef.current &&
        session.progress <
          Math.max(
            0,
            sidebarOpenThreshold(session) - SIDEBAR_MOBILE_HAPTIC_HYSTERESIS,
          )
      ) {
        openDetentArmedRef.current = false;
        lastOpenDetentTimeRef.current = now;
        shellHaptic("selection");
      }
    },
    onDragEnd: (session, event) => {
      openDetentArmedRef.current = false;

      const velocityX = getSidebarMobileReleaseVelocity(
        session,
        event.timeStamp,
      );

      const shouldOpen = shouldOpenSidebarMobileSwipe(session, velocityX);
      settleMobileSwipe(shouldOpen, session.progress, velocityX);

      if (
        shouldOpen &&
        (event.type === "pointerup" || event.type === "touchend") &&
        performance.now() - lastOpenDetentTimeRef.current >=
          SIDEBAR_MOBILE_HAPTIC_COMMIT_COOLDOWN_MS
      ) {
        shellHaptic("impact-light");
      }

      lastOpenDetentTimeRef.current = -Infinity;
    },
    onDragCancel: (session, event) => {
      openDetentArmedRef.current = false;
      lastOpenDetentTimeRef.current = -Infinity;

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
    <main
      ref={ref}
      data-sidebar="inset"
      data-sidebar-shelf={shelfState}
      data-panel-shelf={panelShelfState}
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background max-md:z-30 group-data-[sidebar-instant]/sidebar-wrapper:transition-none!",
        SIDEBAR_MOBILE_SHELF_INSET_TRANSITION_CLASS,
        "max-md:motion-safe:data-[sidebar-shelf=open]:scale-96",
        "data-[panel-shelf=full]:-translate-x-full",
        "max-md:motion-safe:data-[sidebar-shelf]:will-change-[translate,scale]",
        isFramed && [
          "overflow-clip rounded-tr-2xl rounded-br-2xl border-r",
          SIDEBAR_FRAMED_CARD_EDGE_CLASS,
        ],
        isFramed &&
          !open &&
          "rounded-tl-2xl rounded-bl-2xl [transition:border-top-left-radius_0s_linear_var(--motion-duration-sidebar),border-bottom-left-radius_0s_linear_var(--motion-duration-sidebar)]",
        className,
      )}
      {...props}
    />
  );
});

SidebarInset.displayName = "SidebarInset";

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
  SidebarCollapsibleBody,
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
  useOptionalSidebar,
  useSidebar,
  useSidebarActions,
  useSidebarDesktopOpen,
  useSidebarKeepsCollapsedRail,
  useSidebarWidth,
};
