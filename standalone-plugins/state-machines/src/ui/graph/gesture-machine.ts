import { assertNever } from "../../assert-never.js";
import type { Point, Rect } from "./geometry.js";
import type { Viewport } from "./viewport.js";

export type CanvasGesture =
  | { kind: "idle" }
  | { kind: "panning"; pointerId: number; startX: number; startY: number; origin: Viewport }
  | {
      kind: "node-press";
      pointerId: number;
      id: string;
      startX: number;
      startY: number;
      ids: string[];
    }
  | {
      kind: "node-drag";
      pointerId: number;
      ids: string[];
      startX: number;
      startY: number;
      dx: number;
      dy: number;
    }
  | {
      kind: "pointer-connect";
      pointerId: number;
      from: string;
      pointer: Point;
      target: string | null;
    }
  | { kind: "keyboard-connect"; from: string; target: string | null }
  | { kind: "add-chord" };

/**
 * Keyboard focus on the canvas. An edge reached with E / ⇧E remembers the state it
 * was cycled from, so the next E keeps cycling that state's transitions and its
 * exception paths stay revealed while focus is on one of them.
 */
export type FocusTarget =
  | { kind: "node"; id: string }
  | { kind: "edge"; id: string; anchor?: string }
  | null;

export function hitTestRect(rects: ReadonlyMap<string, Rect>, point: Point): string | null {
  for (const [id, rect] of rects)
    if (
      point.x >= rect.x &&
      point.x <= rect.x + rect.width &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.height
    )
      return id;

  return null;
}

export function connectPreview(
  gesture: CanvasGesture,
  rects: ReadonlyMap<string, Rect>,
): Point[] | null {
  if (gesture.kind !== "pointer-connect" && gesture.kind !== "keyboard-connect") return null;

  const source = rects.get(gesture.from);

  if (source === undefined) return null;

  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const targetRect = gesture.target === null ? undefined : rects.get(gesture.target);

  const end =
    targetRect !== undefined
      ? { x: targetRect.x + targetRect.width / 2, y: targetRect.y + targetRect.height / 2 }
      : gesture.kind === "pointer-connect"
        ? gesture.pointer
        : null;

  if (end === null) return null;

  return [start, { x: end.x, y: start.y }, end];
}

export function cancelPointerGesture(gesture: CanvasGesture, pointerId: number): CanvasGesture {
  switch (gesture.kind) {
    case "panning":
    case "node-press":
    case "node-drag":
    case "pointer-connect":
      return gesture.pointerId === pointerId ? { kind: "idle" } : gesture;
    case "idle":
    case "keyboard-connect":
    case "add-chord":
      return gesture;
    default:
      return assertNever(gesture);
  }
}
