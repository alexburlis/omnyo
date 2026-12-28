import type { ExperimentalImageComposerDraft as Draft } from "@omnyo/plugin-sdk/app";
import type { SnapshotPayload } from "./contract";
import { assertNever } from "./defaults-state";

export type Screenshot =
  | { kind: "capturing" }
  | { kind: "ready"; url: string }
  | { kind: "failed" }
  | { kind: "excluded" };

export type DraftImage = Draft["images"][number];

export type Note = {
  id: number;
  element: Element;
  snapshot: SnapshotPayload;
  comment: string;
  screenshot: Screenshot;
  pasted: DraftImage[];
  mentions?: Draft["mentions"];
};

export function editorImages(note: Pick<Note, "id" | "pasted" | "screenshot">): DraftImage[] {
  return note.screenshot.kind === "ready"
    ? [
        {
          type: "localImage",
          path: `capture:${note.id}`,
          source: note.screenshot.url,
          name: "Selected element",
        },
        ...note.pasted,
      ]
    : note.pasted;
}

function updateDraft(note: Note, update: (draft: Draft) => Draft): Note {
  const images = editorImages(note);
  const draft = update({ text: note.comment, mentions: note.mentions ?? [], images });
  const next = { ...note, comment: draft.text, mentions: draft.mentions };

  if (images === draft.images) return next;
  const capture = draft.images.find((item) => item.path === `capture:${note.id}`);

  return {
    ...next,
    pasted: draft.images.filter((image) => image !== capture),
    screenshot:
      capture && !(capture.source instanceof File)
        ? { kind: "ready", url: capture.source }
        : note.screenshot.kind === "ready"
          ? { kind: "excluded" }
          : note.screenshot,
  };
}

export type PickerState =
  | { kind: "idle"; notes: Note[] }
  | { kind: "picking"; notes: Note[]; returnTo?: number }
  | { kind: "editing"; notes: Note[]; active: number }
  | { kind: "sending"; notes: Note[]; active: number };

type Event =
  | { type: "toggle" }
  | { type: "pick"; note: Note }
  | { type: "next" }
  | { type: "cancel-pick" }
  | { type: "clear" }
  | { type: "edit"; id: number }
  | { type: "remove"; id: number }
  | { type: "exclude"; id: number }
  | { type: "draft"; id: number; update: (draft: Draft) => Draft }
  | { type: "capture"; id: number; result: Extract<Screenshot, { kind: "ready" | "failed" }> }
  | { type: "send" }
  | { type: "sent" }
  | { type: "failed" };

export type ReviewAction =
  | { kind: "empty" }
  | { kind: "send" }
  | { kind: "comment" | "capturing"; id: number; number: number };

function noteHasDescription(note: Note): boolean {
  let description = note.comment;

  for (const mention of (note.mentions ?? []).slice().reverse()) {
    if (mention.resource.kind === "attachment") {
      description = description.slice(0, mention.start) + description.slice(mention.end);
    }
  }

  return description.trim().length > 0;
}

export function reviewAction(notes: Note[]): ReviewAction {
  if (!notes.length) return { kind: "empty" };

  for (const [index, { id, screenshot }] of notes.entries()) {
    const number = index + 1;

    switch (screenshot.kind) {
      case "capturing":
        return { kind: "capturing", id, number };
      case "failed":
      case "ready":
      case "excluded":
        break;
      default:
        return assertNever(screenshot);
    }
  }

  if (notes.length === 1) {
    if (!noteHasDescription(notes[0])) {
      return { kind: "comment", id: notes[0].id, number: 1 };
    }
  } else if (!notes.some(noteHasDescription)) {
    return { kind: "comment", id: notes[0].id, number: 1 };
  }

  return { kind: "send" };
}

export function canSend(notes: Note[]) {
  return reviewAction(notes).kind === "send";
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

  if (event.type === "clear") {
    return state.kind === "idle" ? { kind: "idle", notes: [] } : { kind: "picking", notes: [] };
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
      return state.kind === "editing"
        ? { kind: "picking", notes, returnTo: state.active }
        : { kind: "picking", notes };
    case "cancel-pick": {
      if (state.kind !== "picking") return state;

      if (notes.length === 0) return { kind: "idle", notes: [] };

      const target =
        state.returnTo !== undefined && notes.some((note) => note.id === state.returnTo)
          ? state.returnTo
          : notes[notes.length - 1].id;

      return { kind: "editing", notes, active: target };
    }

    case "remove": {
      const remaining = notes.filter((note) => note.id !== event.id);

      return state.kind === "editing" && state.active === event.id
        ? resume(remaining)
        : { ...state, notes: remaining };
    }

    case "exclude":
      return {
        ...state,
        notes: notes.map((note) =>
          note.id === event.id ? { ...note, screenshot: { kind: "excluded" } } : note,
        ),
      };
    case "draft":
      return {
        ...state,
        notes: notes.map((note) => (note.id === event.id ? updateDraft(note, event.update) : note)),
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
