import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEventHandler,
  type PointerEventHandler,
} from "react";
import {
  dragSettleTransition,
  getDragSettleMs,
  usePrefersReducedMotion,
} from "@/components/ui/motion";
import { useNativePresentation } from "@/components/ui/native-presentation-context";

export const ROW_SWIPE_ACTION_WIDTH = 72;

const INTENT_DISTANCE = 12;

const FLING_SPEED = 450;

type Press = {
  pointerId: number;
  x: number;
  y: number;
  at: number;
  width: number;
};

type Gesture =
  | { kind: "idle" }
  | ({ kind: "pending" } & Press)
  | ({
      kind: "swiping";
      dx: number;
      lastX: number;
      lastAt: number;
      velocity: number;
      armed: boolean;
    } & Press);

interface RowSwipeActionsOptions {
  enabled: boolean;
  preserveDrawerEdge: boolean;
  onArchive(): void;
  onPin(): void;
}

export function useRowSwipeActions({
  enabled,
  preserveDrawerEdge,
  onArchive,
  onPin,
}: RowSwipeActionsOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>({ kind: "idle" });
  const suppressClickUntil = useRef(0);
  const [offset, setOffset] = useState(0);
  const [settleMs, setSettleMs] = useState(0);
  const reducedMotion = usePrefersReducedMotion();
  const { haptic } = useNativePresentation();

  const close = useCallback(() => {
    gesture.current = { kind: "idle" };
    setOffset(0);
    setSettleMs(
      getDragSettleMs(
        Math.abs(offset) /
          Math.max(
            1,
            ref.current?.getBoundingClientRect().width ??
              ROW_SWIPE_ACTION_WIDTH,
          ),
        reducedMotion,
      ),
    );
  }, [offset, reducedMotion]);

  useEffect(() => {
    if (!enabled) close();
  }, [close, enabled]);

  useEffect(() => {
    if (offset === 0) return;

    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target))
        close();
    };

    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };

    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", close, true);
    document.addEventListener("keydown", escape);

    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", close, true);
      document.removeEventListener("keydown", escape);
    };
  }, [close, offset]);

  const onPointerDown: PointerEventHandler<HTMLDivElement> = (event) => {
    suppressClickUntil.current = 0;

    if (
      !enabled ||
      event.pointerType !== "touch" ||
      !event.isPrimary ||
      event.button !== 0
    )
      return;

    if (
      event.target instanceof Element &&
      event.target.closest(
        "button, input, textarea, select, [contenteditable=true], [data-sidebar-row-controls]",
      )
    )
      return;

    if (offset !== 0) close();

    if (
      preserveDrawerEdge &&
      event.clientX < 72 &&
      !event.currentTarget.closest(
        '[data-sidebar="panel"][data-state="open"][data-vaul-drawer-direction="left"]',
      )
    )
      return;
    gesture.current = {
      kind: "pending",
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at: performance.now(),
      width: event.currentTarget.getBoundingClientRect().width,
    };
    setSettleMs(0);
  };

  const onPointerMove: PointerEventHandler<HTMLDivElement> = (event) => {
    const current = gesture.current;

    if (current.kind === "idle" || current.pointerId !== event.pointerId)
      return;

    if (
      !enabled ||
      event.currentTarget.hasAttribute("data-sidebar-touch-armed") ||
      event.currentTarget.hasAttribute("data-long-press-lifted") ||
      document.body.dataset.sidebarDragging === "true"
    ) {
      close();

      return;
    }

    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    const now = performance.now();

    if (current.kind === "pending") {
      if (
        Math.abs(dy) >= INTENT_DISTANCE &&
        Math.abs(dx) <= 1.5 * Math.abs(dy)
      ) {
        gesture.current = { kind: "idle" };

        return;
      }

      if (
        Math.abs(dx) < INTENT_DISTANCE ||
        Math.abs(dx) <= 1.5 * Math.abs(dy) ||
        current.width <= 0
      )
        return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }

    event.preventDefault();
    const lastX = current.kind === "swiping" ? current.lastX : current.x;
    const lastAt = current.kind === "swiping" ? current.lastAt : current.at;
    const armed = Math.abs(dx) > current.width / 2;

    if (armed && (current.kind === "pending" || !current.armed))
      haptic("selection");
    gesture.current = {
      ...current,
      kind: "swiping",
      dx,
      lastX: event.clientX,
      lastAt: now,
      velocity: ((event.clientX - lastX) * 1000) / Math.max(1, now - lastAt),
      armed,
    };
    suppressClickUntil.current = now + 500;
    setOffset(dx);
  };

  const invoke = (direction: "archive" | "pin") => {
    gesture.current = { kind: "idle" };
    setSettleMs(0);
    setOffset(0);

    if (direction === "archive") onArchive();
    else onPin();
  };

  const onPointerUp: PointerEventHandler<HTMLDivElement> = (event) => {
    const current = gesture.current;

    if (current.kind === "idle" || current.pointerId !== event.pointerId)
      return;
    gesture.current = { kind: "idle" };

    if (current.kind === "pending") return;
    event.preventDefault();

    const velocity =
      performance.now() - current.lastAt > 80 ? 0 : current.velocity;

    const fling =
      Math.abs(velocity) >= FLING_SPEED &&
      Math.sign(velocity) === Math.sign(current.dx);

    if (current.armed || fling) {
      if (!current.armed) haptic("selection");
      invoke(current.dx < 0 ? "archive" : "pin");
    } else {
      const target = Math.sign(current.dx) * ROW_SWIPE_ACTION_WIDTH;
      setSettleMs(
        getDragSettleMs(
          Math.abs(target - current.dx) / current.width,
          reducedMotion,
        ),
      );
      setOffset(target);
    }
  };

  const onClickCapture: MouseEventHandler<HTMLDivElement> = (event) => {
    if (event.detail > 0 && performance.now() < suppressClickUntil.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const style: CSSProperties = {
    transform: `translateX(${offset}px)`,
    transition: dragSettleTransition(["transform"], settleMs),
  };

  return {
    ref,
    offset,
    style,
    close,
    invoke,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: close,
    onClickCapture,
  };
}
