import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  createSplitResizeFlexPair,
  createSplitResizeSnapSession,
} from "@/lib/split-resize-snap";

export type SplitResizeCursor = "col-resize" | "row-resize";

interface SplitResizeDividerProps {
  ariaHidden?: boolean;
  ariaLabel?: string;
  boundaryIndex: number;
  childCount: number;
  className?: string;
  dir: "row" | "col";
  hidden: boolean;
  hitTargetDataAttr?: boolean;
  onBeforeDrag?: (previous: HTMLElement, next: HTMLElement) => () => void;
  onPreviewResize?: (fraction: number | null) => void;
  onResize: (fraction: number) => void;
  onResizeDragChange?: (cursor: SplitResizeCursor | null) => void;
  requirePointerMoveToCommit?: boolean;
}

export function SplitResizeDivider({
  ariaHidden,
  ariaLabel,
  boundaryIndex,
  childCount,
  className,
  dir,
  hidden,
  hitTargetDataAttr = false,
  onBeforeDrag,
  onPreviewResize,
  onResize,
  onResizeDragChange,
  requirePointerMoveToCommit = false,
}: SplitResizeDividerProps) {
  const horizontal = dir === "row";
  const finishResizeRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      finishResizeRef.current?.();
    },
    [],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      finishResizeRef.current?.();
      const hitTarget = event.currentTarget;
      const divider = hitTarget.parentElement;
      const previous = divider?.previousElementSibling;
      const next = divider?.nextElementSibling;

      if (
        !(divider instanceof HTMLElement) ||
        !(previous instanceof HTMLElement) ||
        !(next instanceof HTMLElement)
      ) {
        return;
      }

      const previousRect = previous.getBoundingClientRect();
      const nextRect = next.getBoundingClientRect();
      const start = horizontal ? previousRect.left : previousRect.top;
      const end = horizontal ? nextRect.right : nextRect.bottom;
      const pointerDownPosition = horizontal ? event.clientX : event.clientY;

      if (end - start <= 0) {
        return;
      }

      const pointerId = event.pointerId;
      hitTarget.setPointerCapture(pointerId);
      divider.dataset.dragging = "true";

      const snapSession = createSplitResizeSnapSession(
        divider,
        horizontal ? "x" : "y",
        { boundaryIndex, childCount },
      );

      snapSession.resolve({ end, pointer: pointerDownPosition, start });

      const pair = createSplitResizeFlexPair(previous, next);
      const restoreBeforeDrag = onBeforeDrag?.(previous, next);
      let pendingFraction: number | null = null;
      let receivedPointerMove = false;
      let finished = false;

      const applyPointerPosition = (pointerEvent: PointerEvent) => {
        const pointer = horizontal
          ? pointerEvent.clientX
          : pointerEvent.clientY;

        const { fraction } = snapSession.resolve({
          end,
          pointer,
          start,
        });

        pendingFraction = fraction;
        pair.apply(fraction);
        onPreviewResize?.(fraction);
      };

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        receivedPointerMove = true;
        applyPointerPosition(moveEvent);
      };

      const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        finishResizeRef.current = null;
        delete divider.dataset.dragging;
        hitTarget.removeEventListener("pointermove", onMove);
        hitTarget.removeEventListener("pointerup", onUp);
        hitTarget.removeEventListener("pointercancel", onCancel);
        hitTarget.removeEventListener("lostpointercapture", onLostCapture);

        if (hitTarget.hasPointerCapture?.(pointerId)) {
          hitTarget.releasePointerCapture(pointerId);
        }

        snapSession.clear();
        restoreBeforeDrag?.();
        onResizeDragChange?.(null);
        onPreviewResize?.(null);

        if (commit && pendingFraction !== null) {
          onResize(pendingFraction);

          return;
        }

        pair.restore();
      };

      const onUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;

        if (requirePointerMoveToCommit) {
          const pointerUpPosition = horizontal
            ? upEvent.clientX
            : upEvent.clientY;

          if (
            !receivedPointerMove &&
            pointerUpPosition === pointerDownPosition
          ) {
            finish(false);

            return;
          }

          applyPointerPosition(upEvent);
        }

        finish(true);
      };

      const onCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        finish(false);
      };

      const onLostCapture = (lostEvent: PointerEvent) => {
        if (lostEvent.pointerId !== pointerId) return;
        finish(false);
      };

      hitTarget.addEventListener("pointermove", onMove);
      hitTarget.addEventListener("pointerup", onUp);
      hitTarget.addEventListener("pointercancel", onCancel);
      hitTarget.addEventListener("lostpointercapture", onLostCapture);
      finishResizeRef.current = () => finish(false);
      onResizeDragChange?.(horizontal ? "col-resize" : "row-resize");
    },
    [
      boundaryIndex,
      childCount,
      horizontal,
      onBeforeDrag,
      onPreviewResize,
      onResize,
      onResizeDragChange,
      requirePointerMoveToCommit,
    ],
  );

  return (
    <div
      role="separator"
      data-split-resize-grid-boundary={boundaryIndex}
      data-split-resize-grid-count={childCount}
      aria-hidden={ariaHidden}
      aria-label={ariaLabel}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      className={cn(
        "group relative z-[25] shrink-0 bg-border-seam transition-colors hover:bg-ring/40 data-[dragging]:bg-ring/40",
        hidden && "invisible pointer-events-none",
        horizontal ? "w-px cursor-col-resize" : "h-px cursor-row-resize",
        className,
      )}
    >
      <div
        aria-hidden
        data-split-divider-hit-target={hitTargetDataAttr ? "" : undefined}
        onPointerDown={handlePointerDown}
        className={cn(
          "absolute z-10 touch-none bg-transparent",
          horizontal
            ? "-left-1.5 top-0 h-full w-3 cursor-col-resize"
            : "left-0 -top-1.5 h-3 w-full cursor-row-resize",
        )}
      />
    </div>
  );
}
