import { secondaryPanelWidthLimits } from "@/lib/split-layout/sizing";
import { CHAT_WITH_PANEL_MIN_WIDTH_PX } from "@/components/secondary-panel/secondaryPanelSizing";
import { clampSplitPairFraction } from "@/lib/split-layout";

export type SplitResizeAxis = "x" | "y";

export const SPLIT_RESIZE_SNAP_CAPTURE_PX = 12;

export const SPLIT_RESIZE_SNAP_RELEASE_PX = 30;

interface ResolveSplitResizePositionArgs {
  end: number;
  pointer: number;
  start: number;
}

export interface ResolvedSplitResizePosition {
  coordinate: number;
  fraction: number;
  snapped: boolean;
}

export interface SplitResizeSnapSession {
  clear: () => void;
  resolve: (
    args: ResolveSplitResizePositionArgs,
  ) => ResolvedSplitResizePosition;
}

export interface SplitResizeGridTarget {
  boundaryIndex: number;
  childCount: number;
}

interface SplitResizeFlexPair {
  apply: (fraction: number) => void;
  restore: () => void;
}

export function createSplitResizeFlexPair(
  previous: HTMLElement,
  next: HTMLElement,
  ownerWindow: Window = window,
): SplitResizeFlexPair {
  const previousGrow = Number.parseFloat(
    ownerWindow.getComputedStyle(previous).flexGrow,
  );

  const nextGrow = Number.parseFloat(
    ownerWindow.getComputedStyle(next).flexGrow,
  );

  const total =
    Number.isFinite(previousGrow) &&
    Number.isFinite(nextGrow) &&
    previousGrow + nextGrow > 0
      ? previousGrow + nextGrow
      : 1;

  const previousFlex = previous.style.flex;
  const nextFlex = next.style.flex;

  return {
    apply: (fraction) => {
      previous.style.flex = `${total * fraction} 1 0px`;
      next.style.flex = `${total * (1 - fraction)} 1 0px`;
    },
    restore: () => {
      previous.style.flex = previousFlex;
      next.style.flex = nextFlex;
    },
  };
}

function createGuide(
  document: Document,
  axis: SplitResizeAxis,
  coordinate: number,
  gridRect: DOMRect,
): HTMLElement {
  const guide = document.createElement("div");
  guide.setAttribute("aria-hidden", "true");
  guide.dataset.splitResizeSnapGuide = axis;
  guide.className =
    axis === "x"
      ? "pointer-events-none fixed z-[100] w-px -translate-x-1/2 bg-ring/50"
      : "pointer-events-none fixed z-[100] h-px -translate-y-1/2 bg-ring/50";

  if (axis === "x") {
    guide.style.height = `${gridRect.height}px`;
    guide.style.left = `${coordinate}px`;
    guide.style.top = `${gridRect.top}px`;
  } else {
    guide.style.left = `${gridRect.left}px`;
    guide.style.top = `${coordinate}px`;
    guide.style.width = `${gridRect.width}px`;
  }

  document.body.appendChild(guide);

  return guide;
}

function axisExtent(rect: DOMRect, axis: SplitResizeAxis): number {
  return axis === "x" ? rect.width : rect.height;
}

function equalGridCoordinate(
  gridRect: DOMRect,
  axis: SplitResizeAxis,
  dividerExtent: number,
  target: SplitResizeGridTarget,
): number | null {
  const { boundaryIndex, childCount } = target;

  if (
    !Number.isInteger(boundaryIndex) ||
    !Number.isInteger(childCount) ||
    childCount < 2 ||
    boundaryIndex < 1 ||
    boundaryIndex >= childCount
  ) {
    return null;
  }

  const span = axisExtent(gridRect, axis);
  const contentSpan = span - dividerExtent * (childCount - 1);

  if (contentSpan <= 0) return null;
  const start = axis === "x" ? gridRect.left : gridRect.top;

  return (
    start +
    (contentSpan * boundaryIndex) / childCount +
    dividerExtent * (boundaryIndex - 0.5)
  );
}

type SplitResizeSnapPhase =
  | { kind: "free"; lastPointer: number | null }
  | {
      kind: "snapped";
      lastPointer: number;
      fastCrossingAnchor: number | null;
    }
  | {
      kind: "releasing";
      lastPointer: number;
      fastCrossingAnchor: number | null;
    };

export function createSplitResizeSnapSession(
  divider: HTMLElement,
  axis: SplitResizeAxis,
  target: SplitResizeGridTarget,
): SplitResizeSnapSession {
  let guide: HTMLElement | null = null;
  let phase: SplitResizeSnapPhase = { kind: "free", lastPointer: null };
  const grid = divider.closest<HTMLElement>("[data-split-resize-grid-root]");
  const gridRect = grid?.getBoundingClientRect() ?? null;
  const extent = axisExtent(divider.getBoundingClientRect(), axis);

  const usesPanelWidthLimits =
    axis === "x" && divider.matches("[data-panel-resize-snap-handle]");

  const gridCoordinate =
    gridRect === null
      ? null
      : equalGridCoordinate(gridRect, axis, extent, target);

  const clear = () => {
    guide?.remove();
    guide = null;
    phase = { kind: "free", lastPointer: null };
  };

  const showGuide = (coordinate: number) => {
    if (gridRect === null) return;
    guide ??= createGuide(divider.ownerDocument, axis, coordinate, gridRect);

    if (axis === "x") guide.style.left = `${coordinate}px`;
    else guide.style.top = `${coordinate}px`;
  };

  const hideGuide = () => {
    guide?.remove();
    guide = null;
  };

  return {
    clear,
    resolve: ({ end, pointer, start }) => {
      const span = end - start;
      const contentSpan = span - extent;

      const panelLimits = usesPanelWidthLimits
        ? secondaryPanelWidthLimits(contentSpan, CHAT_WITH_PANEL_MIN_WIDTH_PX)
        : null;

      const clamp = (fraction: number) =>
        panelLimits === null
          ? clampSplitPairFraction(fraction)
          : Math.min(panelLimits.max, Math.max(panelLimits.min, fraction));

      const unsnappedFraction = clamp(
        contentSpan > 0 ? (pointer - start - extent / 2) / contentSpan : 0.5,
      );

      const previousPointer = phase.lastPointer;

      if (gridCoordinate === null || contentSpan <= 0) {
        if (phase.kind === "free") {
          phase.lastPointer = pointer;
        } else {
          phase = { kind: "free", lastPointer: pointer };
        }

        hideGuide();

        return {
          coordinate:
            start + Math.max(0, contentSpan) * unsnappedFraction + extent / 2,
          fraction: unsnappedFraction,
          snapped: false,
        };
      }

      const fraction = clamp(
        (gridCoordinate - start - extent / 2) / contentSpan,
      );

      const coordinate = start + contentSpan * fraction + extent / 2;
      const reachable = Math.abs(coordinate - gridCoordinate) <= 0.01;
      const distance = Math.abs(pointer - gridCoordinate);

      const previousDelta =
        previousPointer === null ? null : previousPointer - gridCoordinate;

      const pointerDelta = pointer - gridCoordinate;

      const crossedGrid =
        previousDelta !== null &&
        ((previousDelta < 0 && pointerDelta >= 0) ||
          (previousDelta > 0 && pointerDelta <= 0));

      let nextPhase: SplitResizeSnapPhase | null = null;

      if (reachable) {
        if (distance <= SPLIT_RESIZE_SNAP_CAPTURE_PX) {
          if (phase.kind === "snapped") {
            phase.lastPointer = pointer;
            phase.fastCrossingAnchor = null;
            nextPhase = phase;
          } else {
            nextPhase = {
              kind: "snapped",
              lastPointer: pointer,
              fastCrossingAnchor: null,
            };
          }
        } else if (crossedGrid) {
          const anchor =
            distance > SPLIT_RESIZE_SNAP_RELEASE_PX ? pointer : null;

          if (phase.kind === "snapped") {
            phase.lastPointer = pointer;
            phase.fastCrossingAnchor = anchor;
            nextPhase = phase;
          } else {
            nextPhase = {
              kind: "snapped",
              lastPointer: pointer,
              fastCrossingAnchor: anchor,
            };
          }
        } else if (phase.kind !== "free") {
          if (distance <= SPLIT_RESIZE_SNAP_RELEASE_PX) {
            if (phase.kind === "snapped") {
              phase.lastPointer = pointer;
              phase.fastCrossingAnchor = null;
              nextPhase = phase;
            } else {
              nextPhase = {
                kind: "snapped",
                lastPointer: pointer,
                fastCrossingAnchor: null,
              };
            }
          } else if (
            phase.fastCrossingAnchor !== null &&
            Math.abs(pointer - phase.fastCrossingAnchor) <=
              SPLIT_RESIZE_SNAP_RELEASE_PX
          ) {
            if (phase.kind === "snapped") {
              phase.lastPointer = pointer;
              nextPhase = phase;
            } else {
              nextPhase = {
                kind: "snapped",
                lastPointer: pointer,
                fastCrossingAnchor: phase.fastCrossingAnchor,
              };
            }
          } else if (phase.kind === "snapped") {
            nextPhase = {
              kind: "releasing",
              lastPointer: pointer,
              fastCrossingAnchor: phase.fastCrossingAnchor,
            };
          }
        }
      }

      if (nextPhase === null) {
        if (phase.kind === "free") {
          phase.lastPointer = pointer;
        } else {
          phase = { kind: "free", lastPointer: pointer };
        }

        hideGuide();

        return {
          coordinate:
            start + Math.max(0, contentSpan) * unsnappedFraction + extent / 2,
          fraction: unsnappedFraction,
          snapped: false,
        };
      }

      phase = nextPhase;
      showGuide(coordinate);

      return { coordinate, fraction, snapped: true };
    },
  };
}
