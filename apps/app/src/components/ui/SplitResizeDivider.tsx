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

      const ownerWindow = divider.ownerDocument.defaultView ?? window;
      const pointerId = event.pointerId;
      hitTarget.setPointerCapture(pointerId);
      divider.dataset.dragging = "true";

      const snapSession = createSplitResizeSnapSession(
        divider,
        horizontal ? "x" : "y",
        { boundaryIndex, childCount },
      );

      snapSession.resolve({ end, pointer: pointerDownPosition, start });

      const pair = createSplitResizeFlexPair(previous, next, ownerWindow);
      const restoreBeforeDrag = onBeforeDrag?.(previous, next);
      let pendingFraction: number | null = null;
      let pendingPointer: number | null = null;
      let frame: number | null = null;
      let receivedPointerMove = false;
      let finished = false;

      const applyPointer = (pointer: number) => {
        const { fraction } = snapSession.resolve({
          end,
          pointer,
          start,
        });

        pendingFraction = fraction;
        pair.apply(fraction);
        onPreviewResize?.(fraction);
      };

      const flushPendingPointer = () => {
        if (frame !== null) {
          ownerWindow.cancelAnimationFrame(frame);
          frame = null;
        }

        if (pendingPointer !== null) {
          const pointer = pendingPointer;
          pendingPointer = null;
          applyPointer(pointer);
        }
      };

      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        receivedPointerMove = true;
        pendingPointer = horizontal ? moveEvent.clientX : moveEvent.clientY;

        if (frame === null) {
          frame = ownerWindow.requestAnimationFrame(() => {
            frame = null;
            const pointer = pendingPointer;
            pendingPointer = null;

            if (pointer !== null) {
              applyPointer(pointer);
            }
          });
        }
      };

      const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        finishResizeRef.current = null;

        if (frame !== null) {
          ownerWindow.cancelAnimationFrame(frame);
          frame = null;
        }

        pendingPointer = null;
        delete divider.dataset.dragging;
        ownerWindow.removeEventListener("pointermove", onMove, true);
        ownerWindow.removeEventListener("pointerup", onUp, true);
        ownerWindow.removeEventListener("pointercancel", onCancel, true);
        hitTarget.removeEventListener("lostpointercapture", onLostCapture);
        ownerWindow.removeEventListener("keydown", onKeyDown);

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

        const pointerUpPosition = horizontal
          ? upEvent.clientX
          : upEvent.clientY;

        if (requirePointerMoveToCommit) {
          if (
            !receivedPointerMove &&
            pointerUpPosition === pointerDownPosition
          ) {
            finish(false);

            return;
          }

          pendingPointer = pointerUpPosition;
          flushPendingPointer();
        } else if (receivedPointerMove || pendingPointer !== null) {
          pendingPointer = pointerUpPosition;
          flushPendingPointer();
        }

        finish(true);
      };

      const onCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        finish(false);
      };

      const onLostCapture = (lostEvent: PointerEvent) => {
        if (lostEvent.pointerId !== pointerId) return;

        if ((lostEvent.buttons & 1) !== 0) {
          return;
        }

        finish(false);
      };

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          keyEvent.preventDefault();
          finish(false);
        }
      };

      ownerWindow.addEventListener("pointermove", onMove, true);
      ownerWindow.addEventListener("pointerup", onUp, true);
      ownerWindow.addEventListener("pointercancel", onCancel, true);
      hitTarget.addEventListener("lostpointercapture", onLostCapture);
      ownerWindow.addEventListener("keydown", onKeyDown);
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

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (hidden || ariaHidden) return;
      const divider = event.currentTarget;
      const previous = divider.previousElementSibling;
      const next = divider.nextElementSibling;

      if (
        !(previous instanceof HTMLElement) ||
        !(next instanceof HTMLElement)
      ) {
        return;
      }

      const prevSize = horizontal
        ? previous.getBoundingClientRect().width
        : previous.getBoundingClientRect().height;

      const nextSize = horizontal
        ? next.getBoundingClientRect().width
        : next.getBoundingClientRect().height;

      const total = prevSize + nextSize;

      const currentFraction =
        total > 0 ? Math.min(0.85, Math.max(0.15, prevSize / total)) : 0.5;

      const step = event.shiftKey ? 0.1 : 0.03;

      if (
        (horizontal && event.key === "ArrowLeft") ||
        (!horizontal && event.key === "ArrowUp")
      ) {
        event.preventDefault();
        onResize(Math.max(0.15, currentFraction - step));
      } else if (
        (horizontal && event.key === "ArrowRight") ||
        (!horizontal && event.key === "ArrowDown")
      ) {
        event.preventDefault();
        onResize(Math.min(0.85, currentFraction + step));
      } else if (event.key === "Home" || event.key === "Enter") {
        event.preventDefault();
        onResize(0.5);
      }
    },
    [ariaHidden, hidden, horizontal, onResize],
  );

  return (
    <div
      role="separator"
      tabIndex={hidden || ariaHidden ? -1 : 0}
      data-split-resize-grid-boundary={boundaryIndex}
      data-split-resize-grid-count={childCount}
      aria-hidden={ariaHidden}
      aria-label={
        ariaLabel ??
        (horizontal ? "Resize split panes" : "Resize stacked panes")
      }
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-valuemin={15}
      aria-valuemax={85}
      aria-valuenow={50}
      onKeyDown={handleKeyDown}
      className={cn(
        "group relative z-[25] shrink-0 bg-border-seam transition-colors data-[dragging]:bg-ring/40 focus-visible:bg-ring focus-visible:outline-2 focus-visible:outline-ring",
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
