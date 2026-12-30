function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type InlineEditState =
  | { kind: "idle"; attempt: number }
  | { kind: "editing"; attempt: number; original: string; value: string; error: string | null }
  | { kind: "saving"; attempt: number; value: string }
  | { kind: "failed"; attempt: number; error: string | null };

export type InlineEditEvent =
  | { type: "START"; original: string }
  | { type: "CHANGE"; value: string }
  | { type: "CANCEL" }
  | { type: "SUBMIT"; emptyError: string }
  | { type: "COMMIT_OK"; attempt: number }
  | { type: "COMMIT_ERR"; attempt: number; error: string | null };

export function transitionInlineEdit(
  state: InlineEditState,
  event: InlineEditEvent,
): InlineEditState {
  switch (event.type) {
    case "START":
      if (state.kind === "editing") return state;

      return {
        kind: "editing",
        attempt: state.attempt + 1,
        original: event.original,
        value: event.original,
        error: null,
      };
    case "CHANGE":
      if (state.kind !== "editing") return state;

      return { ...state, value: event.value, error: null };
    case "CANCEL":
      if (state.kind !== "editing") return state;

      return { kind: "idle", attempt: state.attempt + 1 };
    case "SUBMIT": {
      if (state.kind !== "editing") return state;
      const trimmed = state.value.trim();

      if (trimmed === "") return { ...state, error: event.emptyError };

      if (trimmed === state.original.trim()) return { kind: "idle", attempt: state.attempt };

      return { kind: "saving", attempt: state.attempt + 1, value: trimmed };
    }

    case "COMMIT_OK":
      if (state.kind !== "saving" || state.attempt !== event.attempt) return state;

      return { kind: "idle", attempt: state.attempt };
    case "COMMIT_ERR":
      if (state.kind !== "saving" || state.attempt !== event.attempt) return state;

      return { kind: "failed", attempt: state.attempt, error: event.error };
    default:
      return assertNever(event);
  }
}

export type SaveState =
  | { kind: "idle" }
  | { kind: "saving"; requestId: number }
  | { kind: "error"; message: string };

export type SaveEvent =
  | { type: "START"; requestId: number }
  | { type: "SUCCEEDED"; requestId: number }
  | { type: "FAILED"; requestId: number; message: string }
  | { type: "VALIDATION_ERROR"; message: string };

export function transitionSaveState(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case "START":
      return state.kind === "saving" ? state : { kind: "saving", requestId: event.requestId };
    case "SUCCEEDED":
      if (state.kind !== "saving" || state.requestId !== event.requestId) return state;

      return { kind: "idle" };
    case "FAILED":
      if (state.kind !== "saving" || state.requestId !== event.requestId) return state;

      return { kind: "error", message: event.message };
    case "VALIDATION_ERROR":
      return state.kind === "saving" ? state : { kind: "error", message: event.message };
    default:
      return assertNever(event);
  }
}
