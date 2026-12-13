import type { SnapshotPayload } from "./contract";
import { assertNever } from "./defaults-state";

export type Screenshot =
  | { kind: "capturing" }
  | { kind: "ready"; url: string }
  | { kind: "failed" }
  | { kind: "excluded" };

export type Note = {
  id: number;
  element: Element;
  snapshot: SnapshotPayload;
  comment: string;
  screenshot: Screenshot;
};

export type PickerState =
  | { kind: "idle"; notes: Note[] }
  | { kind: "picking"; notes: Note[] }
  | { kind: "editing"; notes: Note[]; active: number }
  | { kind: "sending"; notes: Note[]; active: number };

type Event =
  | { type: "toggle" }
  | { type: "pick"; note: Note }
  | { type: "next" }
  | { type: "edit"; id: number }
  | { type: "remove"; id: number }
  | { type: "comment"; id: number; text: string }
  | { type: "exclude"; id: number }
  | { type: "capture"; id: number; result: Extract<Screenshot, { kind: "ready" | "failed" }> }
  | { type: "send" }
  | { type: "sent" }
  | { type: "failed" };

export function canSend(notes: Note[]) {
  return (
    notes.length > 0 &&
    notes.every(
      ({ comment, screenshot }) =>
        comment.trim() && (screenshot.kind === "ready" || screenshot.kind === "excluded"),
    )
  );
}

function resume(notes: Note[]): PickerState {
  const last = notes.at(-1);

  return last ? { kind: "editing", notes, active: last.id } : { kind: "picking", notes };
}

export function transition(state: PickerState, event: Event): PickerState {
  const { notes } = state;

  if (state.kind === "sending") {
    if (event.type === "sent") return { kind: "idle", notes: [] };

    if (event.type === "failed") return { ...state, kind: "editing" };

    return state;
  }

  if (event.type === "toggle")
    return state.kind === "idle" ? resume(notes) : { kind: "idle", notes };

  if (event.type === "capture") {
    // Capture can finish while paused, after removal or after the user opted out.
    return {
      ...state,
      notes: notes.map((note) =>
        note.id === event.id && note.screenshot.kind === "capturing"
          ? { ...note, screenshot: event.result }
          : note,
      ),
    };
  }

  if (state.kind === "idle") return state;

  switch (event.type) {
    case "pick":
      return { kind: "editing", active: event.note.id, notes: [...notes, event.note] };
    case "edit":
      return notes.some((note) => note.id === event.id)
        ? { kind: "editing", active: event.id, notes }
        : state;
    case "next":
      return { kind: "picking", notes };
    case "remove": {
      const remaining = notes.filter((note) => note.id !== event.id);

      return state.kind === "editing" && state.active === event.id
        ? resume(remaining)
        : { ...state, notes: remaining };
    }

    case "comment":
      return {
        ...state,
        notes: notes.map((note) =>
          note.id === event.id ? { ...note, comment: event.text } : note,
        ),
      };
    case "exclude":
      return {
        ...state,
        notes: notes.map((note) =>
          note.id === event.id ? { ...note, screenshot: { kind: "excluded" } } : note,
        ),
      };
    case "send":
      return state.kind === "editing" && canSend(notes) ? { ...state, kind: "sending" } : state;
    case "failed":
    case "sent":
      return state;
    default:
      return assertNever(event);
  }
}
