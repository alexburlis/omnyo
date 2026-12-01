import { assertNever } from "../../assert-never.js";
import type { SmError } from "../data/client.js";
import type { DraftView, EditorDraft } from "../data/contract.js";

export type SaveStatus = "saved" | "saving" | "retrying" | "failed" | "rejected" | "conflict";

export interface DraftSaveRequest {
  id: string;
  count: number;
  document: EditorDraft;
  expectedRevision: number;
}

export type DraftSyncState =
  | { kind: "saved"; epoch: number; serverView: DraftView }
  | { kind: "debouncing"; epoch: number; serverView: DraftView }
  | {
      kind: "saving";
      epoch: number;
      serverView: DraftView;
      request: DraftSaveRequest;
      failures: number;
      error: SmError | null;
    }
  | {
      kind: "retrying";
      epoch: number;
      serverView: DraftView;
      request: DraftSaveRequest;
      failures: number;
      delayMs: number;
      error: SmError;
    }
  | { kind: "rejected"; epoch: number; serverView: DraftView; error: SmError }
  | { kind: "conflict"; epoch: number; serverView: DraftView; error: SmError }
  | { kind: "reloading"; epoch: number; serverView: DraftView }
  | { kind: "disposed"; epoch: number; serverView: DraftView };

export type DraftSyncEvent =
  | { kind: "edit-changed"; hasPending: boolean }
  | { kind: "debounce-fired"; epoch: number; request: DraftSaveRequest | null }
  | { kind: "flush-requested"; request: DraftSaveRequest | null }
  | { kind: "retry-fired"; epoch: number }
  | { kind: "save-succeeded"; epoch: number; view: DraftView; hasRemainingPending: boolean }
  | { kind: "save-failed"; epoch: number; error: SmError; isTransport: boolean }
  | { kind: "reload-started" }
  | { kind: "reload-succeeded"; epoch: number; view: DraftView; request: DraftSaveRequest | null }
  | { kind: "reload-failed"; epoch: number; error: SmError }
  | { kind: "dispose" };

export type DraftSyncEffect =
  | { kind: "clear-timers" }
  | { kind: "schedule-debounce"; epoch: number }
  | { kind: "schedule-retry"; delayMs: number; epoch: number }
  | { kind: "start-save"; request: DraftSaveRequest; epoch: number };

export function createDraftSyncState(initial: DraftView): DraftSyncState {
  return { kind: "saved", epoch: 0, serverView: initial };
}

export function syncSaveStatus(state: DraftSyncState): SaveStatus {
  switch (state.kind) {
    case "saved":
    case "debouncing":
    case "disposed":
      return "saved";
    case "saving":
      return state.failures >= 3 ? "failed" : "saving";
    case "retrying":
      return state.failures >= 3 ? "failed" : "retrying";
    case "rejected":
      return "rejected";
    case "conflict":
      return "conflict";
    case "reloading":
      return "saving";
    default:
      return assertNever(state);
  }
}

export function syncSaveError(state: DraftSyncState): SmError | null {
  switch (state.kind) {
    case "saved":
    case "debouncing":
    case "reloading":
    case "disposed":
      return null;
    case "saving":
    case "retrying":
    case "rejected":
    case "conflict":
      return state.error;
    default:
      return assertNever(state);
  }
}

export interface DraftSyncTransition {
  state: DraftSyncState;
  effects: DraftSyncEffect[];
}

export function transitionDraftSync(
  state: DraftSyncState,
  event: DraftSyncEvent,
): DraftSyncTransition {
  if (state.kind === "disposed") return { state, effects: [] };

  switch (event.kind) {
    case "dispose":
      return {
        state: { kind: "disposed", epoch: state.epoch + 1, serverView: state.serverView },
        effects: [{ kind: "clear-timers" }],
      };

    case "reload-started":
      return {
        state: { kind: "reloading", epoch: state.epoch + 1, serverView: state.serverView },
        effects: [{ kind: "clear-timers" }],
      };

    case "edit-changed":
      switch (state.kind) {
        case "saved":
        case "debouncing":
        case "rejected":
          return event.hasPending
            ? {
                state: { kind: "debouncing", epoch: state.epoch, serverView: state.serverView },
                effects: [
                  { kind: "clear-timers" },
                  { kind: "schedule-debounce", epoch: state.epoch },
                ],
              }
            : {
                state: { kind: "saved", epoch: state.epoch, serverView: state.serverView },
                effects: [{ kind: "clear-timers" }],
              };
        case "saving":
        case "retrying":
        case "conflict":
        case "reloading":
          return { state, effects: [] };
        default:
          return assertNever(state);
      }

    case "debounce-fired":
      if (state.kind !== "debouncing" || event.epoch !== state.epoch) return { state, effects: [] };

      if (event.request === null)
        return {
          state: { kind: "saved", epoch: state.epoch, serverView: state.serverView },
          effects: [{ kind: "clear-timers" }],
        };

      return {
        state: {
          kind: "saving",
          epoch: state.epoch,
          serverView: state.serverView,
          request: event.request,
          failures: 0,
          error: null,
        },
        effects: [
          { kind: "clear-timers" },
          { kind: "start-save", request: event.request, epoch: state.epoch },
        ],
      };

    case "flush-requested":
      switch (state.kind) {
        case "saved":
        case "debouncing":
        case "rejected":
          if (event.request === null)
            return {
              state: { kind: "saved", epoch: state.epoch, serverView: state.serverView },
              effects: [{ kind: "clear-timers" }],
            };

          return {
            state: {
              kind: "saving",
              epoch: state.epoch,
              serverView: state.serverView,
              request: event.request,
              failures: 0,
              error: null,
            },
            effects: [
              { kind: "clear-timers" },
              { kind: "start-save", request: event.request, epoch: state.epoch },
            ],
          };

        case "retrying":
          return {
            state: {
              kind: "saving",
              epoch: state.epoch,
              serverView: state.serverView,
              request: state.request,
              failures: state.failures,
              error: state.error,
            },
            effects: [
              { kind: "clear-timers" },
              { kind: "start-save", request: state.request, epoch: state.epoch },
            ],
          };

        case "saving":
        case "conflict":
        case "reloading":
          return { state, effects: [] };

        default:
          return assertNever(state);
      }

    case "retry-fired":
      if (state.kind !== "retrying" || event.epoch !== state.epoch) return { state, effects: [] };

      return {
        state: {
          kind: "saving",
          epoch: state.epoch,
          serverView: state.serverView,
          request: state.request,
          failures: state.failures,
          error: state.error,
        },
        effects: [
          { kind: "clear-timers" },
          { kind: "start-save", request: state.request, epoch: state.epoch },
        ],
      };

    case "save-succeeded":
      if (state.kind !== "saving" || event.epoch !== state.epoch) return { state, effects: [] };

      return event.hasRemainingPending
        ? {
            state: { kind: "debouncing", epoch: state.epoch, serverView: event.view },
            effects: [{ kind: "clear-timers" }, { kind: "schedule-debounce", epoch: state.epoch }],
          }
        : {
            state: { kind: "saved", epoch: state.epoch, serverView: event.view },
            effects: [{ kind: "clear-timers" }],
          };

    case "save-failed": {
      if (state.kind !== "saving" || event.epoch !== state.epoch) return { state, effects: [] };

      if (event.isTransport) {
        const failures = state.failures + 1;
        const delayMs = Math.min(30_000, 1000 * 2 ** (failures - 1));

        return {
          state: {
            kind: "retrying",
            epoch: state.epoch,
            serverView: state.serverView,
            request: state.request,
            failures,
            delayMs,
            error: event.error,
          },
          effects: [
            { kind: "clear-timers" },
            { kind: "schedule-retry", delayMs, epoch: state.epoch },
          ],
        };
      }

      if (event.error.code === "REVISION_CONFLICT")
        return {
          state: {
            kind: "conflict",
            epoch: state.epoch,
            serverView: state.serverView,
            error: event.error,
          },
          effects: [{ kind: "clear-timers" }],
        };

      return {
        state: {
          kind: "rejected",
          epoch: state.epoch,
          serverView: state.serverView,
          error: event.error,
        },
        effects: [{ kind: "clear-timers" }],
      };
    }

    case "reload-succeeded":
      if (state.kind !== "reloading" || event.epoch !== state.epoch) return { state, effects: [] };

      if (event.request !== null)
        return {
          state: {
            kind: "saving",
            epoch: state.epoch,
            serverView: event.view,
            request: event.request,
            failures: 0,
            error: null,
          },
          effects: [
            { kind: "clear-timers" },
            { kind: "start-save", request: event.request, epoch: state.epoch },
          ],
        };

      return {
        state: { kind: "saved", epoch: state.epoch, serverView: event.view },
        effects: [{ kind: "clear-timers" }],
      };

    case "reload-failed":
      if (state.kind !== "reloading" || event.epoch !== state.epoch) return { state, effects: [] };

      return {
        state: {
          kind: "rejected",
          epoch: state.epoch,
          serverView: state.serverView,
          error: event.error,
        },
        effects: [{ kind: "clear-timers" }],
      };

    default:
      return assertNever(event);
  }
}
