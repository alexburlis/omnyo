import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { DropPlace } from "../lib/inbox-order.ts";

const ENGAGE_PX = 6;

const EDGE_PX = 32;

const EDGE_STEP = 8;

const CLICK_GUARD_MS = 300;

const NOT_A_HANDLE = "button, input, textarea, select, [contenteditable]";

export interface ShelfDrop {
  id: string;
  place: DropPlace;
}

export type ShelfRowDrag = "dragged" | DropPlace | null;

export type ShelfDragView =
  | { kind: "idle" }
  | { kind: "dragging"; draggedId: string; drop: ShelfDrop | null };

export type ShelfGesture =
  | { kind: "idle" }
  | {
      kind: "pressing";
      list: string;
      id: string;
      pointerId: number;
      startX: number;
      startY: number;
      cleanup: () => void;
    }
  | {
      kind: "dragging";
      list: string;
      id: string;
      pointerId: number;
      x: number;
      y: number;
      drop: ShelfDrop | null;
      frame: number;
      cleanup: () => void;
    };

type ClickSwallowState =
  | { kind: "idle" }
  | { kind: "armed"; timer: ReturnType<typeof setTimeout>; cleanup: () => void };

export interface ShelfDrag {
  begin: (event: ReactPointerEvent<HTMLElement>) => void;
  stateOf: (id: string) => ShelfRowDrag;
}

export type ShelfDropHandler = (
  list: string,
  movedId: string,
  targetId: string,
  place: DropPlace,
) => void;

export interface ShelfDragStart {
  list: string;
  id: string;
  pointerId: number;
  clientX: number;
  clientY: number;
}

export interface ShelfDragEnvironment {
  windowTarget: {
    addEventListener: typeof window.addEventListener;
    removeEventListener: typeof window.removeEventListener;
  };
  requestFrame: (callback: () => void) => number;
  cancelFrame: (frame: number) => void;
  clearSelection: () => void;
  setGrabbingCursor: (active: boolean) => void;
  scrollerBox: () => { left: number; right: number; top: number; bottom: number } | undefined;
  scrollStep: (delta: number) => boolean;
  rowDropAt: (
    x: number,
    y: number,
    list: string,
    draggedId: string,
  ) => ShelfDrop | null | undefined;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function sameDrop(left: ShelfDrop | null, right: ShelfDrop | null): boolean {
  return left?.id === right?.id && left?.place === right?.place;
}

function rowAt(x: number, y: number, list: string): HTMLElement | null {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-shelf-row]") ?? null;

  return row !== null && row.dataset.shelfList === list ? row : null;
}

function defaultEnvironment(scroller: RefObject<HTMLElement | null>): ShelfDragEnvironment {
  return {
    windowTarget: window,
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (frame) => cancelAnimationFrame(frame),
    clearSelection: () => window.getSelection()?.removeAllRanges(),
    setGrabbingCursor: (active) => {
      document.body.style.cursor = active ? "grabbing" : "";
    },
    scrollerBox: () => scroller.current?.getBoundingClientRect(),
    scrollStep: (delta) => {
      const element = scroller.current;

      if (element === null) return false;
      const before = element.scrollTop;
      element.scrollTop += delta;

      return element.scrollTop !== before;
    },
    rowDropAt: (x, y, list, draggedId) => {
      const over = rowAt(x, y, list);

      if (over === null) return undefined;
      const overId = over.dataset.shelfRow;

      if (overId === undefined || overId === draggedId) return null;
      const rect = over.getBoundingClientRect();

      return { id: overId, place: y < rect.top + rect.height / 2 ? "before" : "after" };
    },
  };
}

export function createShelfDragController(
  env: ShelfDragEnvironment,
  setView: (view: ShelfDragView) => void,
  getConfig: () => { enabled: boolean; onDrop: ShelfDropHandler },
) {
  let gesture: ShelfGesture = { kind: "idle" };
  let swallow: ClickSwallowState = { kind: "idle" };

  const clearClickSwallow = () => {
    if (swallow.kind !== "armed") return;
    clearTimeout(swallow.timer);
    swallow.cleanup();
    swallow = { kind: "idle" };
  };

  const armClickSwallow = () => {
    clearClickSwallow();

    const swallowClick = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      clearClickSwallow();
    };

    env.windowTarget.addEventListener("click", swallowClick, true);

    const timer = setTimeout(clearClickSwallow, CLICK_GUARD_MS);

    swallow = {
      kind: "armed",
      timer,
      cleanup: () => env.windowTarget.removeEventListener("click", swallowClick, true),
    };
  };

  const aim = () => {
    if (gesture.kind !== "dragging") return;
    const overDrop = env.rowDropAt(gesture.x, gesture.y, gesture.list, gesture.id);
    const box = env.scrollerBox();

    const inside =
      box !== undefined &&
      gesture.x >= box.left &&
      gesture.x <= box.right &&
      gesture.y >= box.top &&
      gesture.y <= box.bottom;

    let next = gesture.drop;

    if (overDrop !== undefined) next = overDrop;
    else if (!inside) next = null;

    if (sameDrop(next, gesture.drop)) return;
    gesture.drop = next;
    setView({ kind: "dragging", draggedId: gesture.id, drop: next });
  };

  const scroll = () => {
    if (gesture.kind !== "dragging") return;
    gesture.frame = 0;
    const box = env.scrollerBox();

    if (box === undefined) return;

    const step =
      gesture.y < box.top + EDGE_PX ? -EDGE_STEP : gesture.y > box.bottom - EDGE_PX ? EDGE_STEP : 0;

    if (step === 0 || !env.scrollStep(step)) return;
    aim();

    if (gesture.kind === "dragging" && gesture.frame === 0)
      gesture.frame = env.requestFrame(scroll);
  };

  const abort = () => {
    switch (gesture.kind) {
      case "idle":
        return;
      case "pressing":
        gesture.cleanup();
        gesture = { kind: "idle" };

        return;
      case "dragging":
        env.cancelFrame(gesture.frame);
        gesture.cleanup();
        env.setGrabbingCursor(false);
        gesture = { kind: "idle" };
        setView({ kind: "idle" });

        return;
      default:
        return assertNever(gesture);
    }
  };

  const start = (input: ShelfDragStart) => {
    if (!getConfig().enabled || gesture.kind !== "idle") return;

    const move = (moved: PointerEvent) => {
      switch (gesture.kind) {
        case "idle":
          return;
        case "pressing": {
          if (moved.pointerId !== gesture.pointerId) return;
          const dx = Math.abs(moved.clientX - gesture.startX);
          const dy = Math.abs(moved.clientY - gesture.startY);

          if (dy < ENGAGE_PX || dy <= dx) return;
          env.clearSelection();
          env.setGrabbingCursor(true);
          const id = gesture.id;
          gesture = {
            kind: "dragging",
            list: gesture.list,
            id,
            pointerId: gesture.pointerId,
            x: moved.clientX,
            y: moved.clientY,
            drop: null,
            frame: 0,
            cleanup: gesture.cleanup,
          };
          setView({ kind: "dragging", draggedId: id, drop: null });
          aim();

          if (gesture.kind === "dragging" && gesture.frame === 0)
            gesture.frame = env.requestFrame(scroll);

          return;
        }

        case "dragging":
          if (moved.pointerId !== gesture.pointerId) return;
          gesture.x = moved.clientX;
          gesture.y = moved.clientY;
          aim();

          if (gesture.frame === 0) gesture.frame = env.requestFrame(scroll);

          return;
        default:
          return assertNever(gesture);
      }
    };

    const up = (released: PointerEvent) => {
      if (gesture.kind === "idle" || released.pointerId !== gesture.pointerId) return;

      if (gesture.kind === "pressing") {
        abort();

        return;
      }

      const { list, id, drop } = gesture;
      abort();
      armClickSwallow();

      if (drop !== null) getConfig().onDrop(list, id, drop.id, drop.place);
    };

    const cancel = () => abort();

    const key = (pressed: KeyboardEvent) => {
      if (pressed.key !== "Escape") return;

      if (gesture.kind === "dragging") pressed.preventDefault();
      abort();
    };

    const noDrag = (started: DragEvent) => started.preventDefault();

    const noSelect = (started: Event) => {
      if (gesture.kind === "dragging") started.preventDefault();
    };

    env.windowTarget.addEventListener("pointermove", move);
    env.windowTarget.addEventListener("pointerup", up);
    env.windowTarget.addEventListener("pointercancel", cancel);
    env.windowTarget.addEventListener("blur", cancel);
    env.windowTarget.addEventListener("keydown", key, true);
    env.windowTarget.addEventListener("dragstart", noDrag);
    env.windowTarget.addEventListener("selectstart", noSelect);

    const cleanup = () => {
      env.windowTarget.removeEventListener("pointermove", move);
      env.windowTarget.removeEventListener("pointerup", up);
      env.windowTarget.removeEventListener("pointercancel", cancel);
      env.windowTarget.removeEventListener("blur", cancel);
      env.windowTarget.removeEventListener("keydown", key, true);
      env.windowTarget.removeEventListener("dragstart", noDrag);
      env.windowTarget.removeEventListener("selectstart", noSelect);
    };

    gesture = {
      kind: "pressing",
      list: input.list,
      id: input.id,
      pointerId: input.pointerId,
      startX: input.clientX,
      startY: input.clientY,
      cleanup,
    };
  };

  const dispose = () => {
    abort();
    clearClickSwallow();
  };

  const inspect = () => ({ gesture: gesture.kind, swallow: swallow.kind });

  return { start, abort, dispose, inspect };
}

export function shelfRowDragOf(view: ShelfDragView, id: string): ShelfRowDrag {
  switch (view.kind) {
    case "idle":
      return null;
    case "dragging":
      return view.draggedId === id ? "dragged" : view.drop?.id === id ? view.drop.place : null;
    default:
      return assertNever(view);
  }
}

export function useShelfDrag(
  enabled: boolean,
  scroller: RefObject<HTMLElement | null>,
  onDrop: ShelfDropHandler,
): ShelfDrag {
  const [view, setView] = useState<ShelfDragView>({ kind: "idle" });
  const latest = useRef({ enabled, onDrop });

  useLayoutEffect(() => {
    latest.current = { enabled, onDrop };
  });

  const controller = useMemo(
    () => createShelfDragController(defaultEnvironment(scroller), setView, () => latest.current),
    [scroller],
  );

  useEffect(() => {
    if (!enabled) controller.abort();
  }, [enabled, controller]);

  useEffect(() => () => controller.dispose(), [controller]);

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const row = event.currentTarget;
      const { shelfList: list, shelfRow: id } = row.dataset;
      const handle = event.target instanceof Element ? event.target.closest(NOT_A_HANDLE) : null;

      if (
        !latest.current.enabled ||
        list === undefined ||
        id === undefined ||
        event.button !== 0 ||
        event.pointerType === "touch" ||
        (handle !== null && row.contains(handle))
      )
        return;

      controller.start({
        list,
        id,
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
      });
    },
    [controller],
  );

  const stateOf = useCallback((id: string): ShelfRowDrag => shelfRowDragOf(view, id), [view]);

  return { begin, stateOf };
}
