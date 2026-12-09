import type { ChatState } from "./grouping.ts";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export interface CapsuleAlertData {
  id: string;
  projectId: string;
  title: string;
  line: string | null;
  state: ChatState;
  label: string;
  duration: number;
  raisedAt: number;
}

export interface PanelPosition {
  left: number;
  bottom: number;
  originX: number;
}

export type CapsulePanel =
  | { kind: "closed" }
  | { kind: "open"; position: PanelPosition }
  | { kind: "closing"; position: PanelPosition };

export type CapsulePanelEvent =
  | { type: "OPEN"; position: PanelPosition | null }
  | { type: "DISMISS" }
  | { type: "EXIT_DONE" }
  | { type: "FORCE_CLOSE" };

export function transitionCapsulePanel(
  state: CapsulePanel,
  event: CapsulePanelEvent,
): CapsulePanel {
  switch (event.type) {
    case "OPEN":
      return event.position === null ? state : { kind: "open", position: event.position };
    case "DISMISS":
      return state.kind === "open" ? { kind: "closing", position: state.position } : state;
    case "EXIT_DONE":
      return state.kind === "closing" ? { kind: "closed" } : state;
    case "FORCE_CLOSE":
      return state.kind === "closed" ? state : { kind: "closed" };
    default:
      return assertNever(event);
  }
}

export type CapsuleAlert =
  | { kind: "none" }
  | { kind: "running"; alert: CapsuleAlertData; remainingMs: number; startedAt: number }
  | { kind: "paused"; alert: CapsuleAlertData; remainingMs: number };

export type CapsuleAlertEvent =
  | { type: "RAISE"; alert: CapsuleAlertData; now: number }
  | { type: "PAUSE"; now: number }
  | { type: "RESUME"; now: number }
  | { type: "CLEAR" };

export function transitionCapsuleAlert(
  state: CapsuleAlert,
  event: CapsuleAlertEvent,
): CapsuleAlert {
  switch (event.type) {
    case "RAISE":
      return {
        kind: "running",
        alert: event.alert,
        remainingMs: event.alert.duration,
        startedAt: event.now,
      };
    case "PAUSE":
      if (state.kind !== "running") return state;

      return {
        kind: "paused",
        alert: state.alert,
        remainingMs: Math.max(0, state.remainingMs - (event.now - state.startedAt)),
      };
    case "RESUME":
      if (state.kind !== "paused") return state;

      return {
        kind: "running",
        alert: state.alert,
        remainingMs: state.remainingMs,
        startedAt: event.now,
      };
    case "CLEAR":
      return state.kind === "none" ? state : { kind: "none" };
    default:
      return assertNever(event);
  }
}

export type InlineEditState =
  | { kind: "idle"; attempt: number }
  | { kind: "editing"; attempt: number; original: string; value: string; error: string | null }
  | { kind: "saving"; attempt: number }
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

      return { kind: "saving", attempt: state.attempt + 1 };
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

export type HintState = "closed" | "pending" | "open";

export type HintEvent =
  | { type: "POINTER_ENTER" }
  | { type: "FOCUS"; focusVisible: boolean }
  | { type: "TIMER_FIRED" }
  | { type: "HIDE" };

export function transitionHint(state: HintState, event: HintEvent): HintState {
  switch (event.type) {
    case "POINTER_ENTER":
      return state === "open" ? "open" : "pending";
    case "FOCUS":
      if (event.focusVisible) return "open";

      return state === "pending" ? "closed" : state;
    case "TIMER_FIRED":
      return state === "pending" ? "open" : state;
    case "HIDE":
      return "closed";
    default:
      return assertNever(event);
  }
}

export type PeekState =
  | { kind: "closed" }
  | { kind: "pending"; key: string }
  | { kind: "open"; key: string }
  | { kind: "leaving"; key: string };

export type PeekEvent =
  | { type: "ROW_ENTER"; key: string }
  | { type: "ROW_LEAVE" }
  | { type: "CARD_ENTER" }
  | { type: "CARD_LEAVE" }
  | { type: "OPEN_TIMER" }
  | { type: "CLOSE_TIMER" }
  | { type: "SHOW"; key: string }
  | { type: "DISMISS" };

export function transitionPeek(state: PeekState, event: PeekEvent): PeekState {
  switch (event.type) {
    case "ROW_ENTER":
      if (state.kind === "closed") return { kind: "pending", key: event.key };

      if (state.kind === "pending")
        return state.key === event.key ? state : { kind: "pending", key: event.key };

      return state.kind === "open" && state.key === event.key
        ? state
        : { kind: "open", key: event.key };
    case "ROW_LEAVE":
      if (state.kind === "pending") return { kind: "closed" };

      return state.kind === "open" ? { kind: "leaving", key: state.key } : state;
    case "CARD_ENTER":
      return state.kind === "leaving" ? { kind: "open", key: state.key } : state;
    case "CARD_LEAVE":
      return state.kind === "open" ? { kind: "leaving", key: state.key } : state;
    case "OPEN_TIMER":
      return state.kind === "pending" ? { kind: "open", key: state.key } : state;
    case "CLOSE_TIMER":
      return state.kind === "leaving" ? { kind: "closed" } : state;
    case "SHOW":
      return state.kind === "open" && state.key === event.key
        ? state
        : { kind: "open", key: event.key };
    case "DISMISS":
      return state.kind === "closed" ? state : { kind: "closed" };
    default:
      return assertNever(event);
  }
}

export type AnswerFlight =
  | { kind: "sending" }
  | { kind: "sent" }
  | { kind: "failed"; message: string };

export type AnswerFlights = ReadonlyMap<string, AnswerFlight>;

export type AnswerEvent =
  | { type: "SEND"; id: string }
  | { type: "SENT"; id: string }
  | { type: "FAILED"; id: string; message: string }
  | { type: "REOPENED"; ids: readonly string[] };

export function transitionAnswers(state: AnswerFlights, event: AnswerEvent): AnswerFlights {
  switch (event.type) {
    case "SEND": {
      if (state.get(event.id)?.kind === "sending") return state;
      const next = new Map(state);

      next.set(event.id, { kind: "sending" });

      return next;
    }

    case "SENT": {
      if (state.get(event.id)?.kind !== "sending") return state;
      const next = new Map(state);

      next.set(event.id, { kind: "sent" });

      return next;
    }

    case "FAILED": {
      if (state.get(event.id)?.kind !== "sending") return state;
      const next = new Map(state);

      next.set(event.id, { kind: "failed", message: event.message });

      return next;
    }

    case "REOPENED": {
      const reopened = event.ids.filter((id) => state.get(id)?.kind === "sent");

      if (reopened.length === 0) return state;
      const next = new Map(state);

      for (const id of reopened) next.delete(id);

      return next;
    }

    default:
      return assertNever(event);
  }
}
