export type PointerGesture =
  | { kind: "idle" }
  | {
      kind: "dragging";
      pointerId: number;
      start: string;
      order: readonly string[];
      base: ReadonlySet<string> | null;
      last: string;
      moved: boolean;
    }
  | { kind: "swallow-click" };

export type PointerGestureEvent =
  | {
      type: "START_DRAG";
      pointerId: number;
      start: string;
      order: readonly string[];
      base: ReadonlySet<string> | null;
    }
  | { type: "MOVE"; pointerId: number; id: string }
  | { type: "POINTER_UP"; pointerId: number }
  | { type: "POINTER_CANCEL"; pointerId: number }
  | { type: "RESET" }
  | { type: "SWALLOW_CLICK" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionPointerGesture(
  state: PointerGesture,
  event: PointerGestureEvent,
): PointerGesture {
  switch (event.type) {
    case "START_DRAG":
      return {
        kind: "dragging",
        pointerId: event.pointerId,
        start: event.start,
        order: event.order,
        base: event.base,
        last: event.start,
        moved: false,
      };
    case "MOVE":
      if (
        state.kind !== "dragging" ||
        state.pointerId !== event.pointerId ||
        event.id === state.last
      )
        return state;

      return { ...state, last: event.id, moved: true };
    case "POINTER_UP":
      if (state.kind !== "dragging" || state.pointerId !== event.pointerId) return state;

      return state.moved ? { kind: "swallow-click" } : { kind: "idle" };
    case "POINTER_CANCEL":
      if (state.kind !== "dragging" || state.pointerId !== event.pointerId) return state;

      return { kind: "idle" };
    case "RESET":
      return state.kind === "idle" ? state : { kind: "idle" };
    case "SWALLOW_CLICK":
      return state.kind === "swallow-click" ? { kind: "idle" } : state;
    default:
      return assertNever(event);
  }
}

export function orderedSelection(
  selected: ReadonlySet<string> | null,
  order: readonly string[],
): string[] {
  if (selected === null) return [];
  const shown = order.filter((id) => selected.has(id));
  const listed = new Set(shown);

  return [...shown, ...[...selected].filter((id) => !listed.has(id))];
}

export function sameSelection(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function adoptsHostClear(
  before: readonly string[],
  after: readonly string[],
  published: readonly string[],
): boolean {
  if (after.length > 0 || before.length === 0 || before.length !== published.length) return false;
  const mine = new Set(published);

  return before.every((id) => mine.has(id));
}
