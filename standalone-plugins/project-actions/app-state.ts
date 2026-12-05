import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { Run } from "./contract";

export const DONE_FLASH_MS = 2500;

export const CONFIRM_TIMEOUT_MS = 6000;

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function isRunBusy(run: Run | undefined): boolean {
  return run?.status === "running" || run?.status === "stopping";
}

export type FlashEntryState =
  | { kind: "idle" }
  | { kind: "flashing"; expiresAt: number; timer: ReturnType<typeof setTimeout> };

export type FlashEntryEvent =
  | { type: "START_FLASH"; expiresAt: number; timer: ReturnType<typeof setTimeout> }
  | { type: "CLEAR_FLASH" }
  | { type: "EXPIRE_FLASH"; timer: ReturnType<typeof setTimeout> };

export type FlashTransition = {
  state: FlashEntryState;
  cancelTimer: ReturnType<typeof setTimeout> | null;
};

export function transitionFlashEntry(
  state: FlashEntryState,
  event: FlashEntryEvent,
): FlashTransition {
  switch (state.kind) {
    case "idle":
      switch (event.type) {
        case "START_FLASH":
          return {
            state: { kind: "flashing", expiresAt: event.expiresAt, timer: event.timer },
            cancelTimer: null,
          };
        case "CLEAR_FLASH":
        case "EXPIRE_FLASH":
          return { state, cancelTimer: null };
        default:
          return assertNever(event);
      }

    case "flashing":
      switch (event.type) {
        case "START_FLASH":
          return {
            state: { kind: "flashing", expiresAt: event.expiresAt, timer: event.timer },
            cancelTimer: state.timer,
          };
        case "CLEAR_FLASH":
          return { state: { kind: "idle" }, cancelTimer: state.timer };
        case "EXPIRE_FLASH":
          return state.timer === event.timer
            ? { state: { kind: "idle" }, cancelTimer: null }
            : { state, cancelTimer: null };
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

function activeFlashIds(entries: ReadonlyMap<string, FlashEntryState>): ReadonlySet<string> {
  const next = new Set<string>();

  for (const [id, entry] of entries) {
    if (entry.kind === "flashing") next.add(id);
  }

  return next;
}

export function useDoneFlash(projectId: string, runs: Run[]): ReadonlySet<string> {
  const previousRef = useRef<{ projectId: string; statuses: Map<string, Run["status"]> }>({
    projectId,
    statuses: new Map(),
  });

  const flashMapRef = useRef(new Map<string, FlashEntryState>());
  const [flashing, setFlashing] = useState<ReadonlySet<string>>(() => new Set());

  const applyEntryEvent = useCallback((id: string, event: FlashEntryEvent) => {
    const current = flashMapRef.current.get(id) ?? { kind: "idle" };
    const { state, cancelTimer } = transitionFlashEntry(current, event);

    if (cancelTimer !== null) clearTimeout(cancelTimer);

    if (state.kind === "idle") flashMapRef.current.delete(id);
    else flashMapRef.current.set(id, state);
  }, []);

  useEffect(() => {
    let changed = false;

    if (previousRef.current.projectId !== projectId) {
      if (flashMapRef.current.size > 0) {
        for (const entry of flashMapRef.current.values()) {
          if (entry.kind === "flashing") clearTimeout(entry.timer);
        }

        flashMapRef.current.clear();
        changed = true;
      }

      previousRef.current = { projectId, statuses: new Map() };
    }

    const previous = previousRef.current.statuses;

    for (const run of runs) {
      if (run.status === "running" || run.status === "stopping" || run.status === "failed") {
        if (flashMapRef.current.get(run.id)?.kind === "flashing") {
          applyEntryEvent(run.id, { type: "CLEAR_FLASH" });
          changed = true;
        }
      }

      if (run.status === "succeeded" && previous.get(run.id) === "running") {
        const expiresAt = Date.now() + DONE_FLASH_MS;

        const timer = setTimeout(() => {
          applyEntryEvent(run.id, { type: "EXPIRE_FLASH", timer });
          setFlashing(activeFlashIds(flashMapRef.current));
        }, DONE_FLASH_MS);

        applyEntryEvent(run.id, { type: "START_FLASH", expiresAt, timer });
        changed = true;
      }
    }

    previousRef.current = {
      projectId,
      statuses: new Map(runs.map((run) => [run.id, run.status])),
    };

    if (changed) setFlashing(activeFlashIds(flashMapRef.current));
  }, [projectId, runs, applyEntryEvent]);

  useEffect(() => {
    const map = flashMapRef.current;

    return () => {
      for (const entry of map.values()) {
        if (entry.kind === "flashing") clearTimeout(entry.timer);
      }

      map.clear();
    };
  }, []);

  return flashing;
}

export type ConfirmState =
  | { kind: "idle" }
  | { kind: "armed"; projectId: string; actionId: string };

export type ConfirmEvent =
  | { type: "ARM"; projectId: string; actionId: string }
  | { type: "DISMISS" }
  | { type: "SYNC"; projectId: string | null; runningIds: ReadonlySet<string> };

export function transitionConfirm(state: ConfirmState, event: ConfirmEvent): ConfirmState {
  switch (state.kind) {
    case "idle":
      switch (event.type) {
        case "ARM":
          return { kind: "armed", projectId: event.projectId, actionId: event.actionId };
        case "DISMISS":
        case "SYNC":
          return state;
        default:
          return assertNever(event);
      }

    case "armed":
      switch (event.type) {
        case "ARM":
          return { kind: "armed", projectId: event.projectId, actionId: event.actionId };
        case "DISMISS":
          return { kind: "idle" };
        case "SYNC":
          if (event.projectId !== state.projectId || !event.runningIds.has(state.actionId))
            return { kind: "idle" };

          return state;
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

export function useStopConfirmation(projectId: string | null, runningIds: ReadonlySet<string>) {
  const [state, dispatch] = useReducer(transitionConfirm, { kind: "idle" });

  useEffect(() => {
    dispatch({ type: "SYNC", projectId, runningIds });
  }, [projectId, runningIds]);

  useEffect(() => {
    if (state.kind !== "armed") return;
    const timer = setTimeout(() => dispatch({ type: "DISMISS" }), CONFIRM_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [state]);

  const confirmingId =
    state.kind === "armed" &&
    projectId !== null &&
    state.projectId === projectId &&
    runningIds.has(state.actionId)
      ? state.actionId
      : null;

  const arm = useCallback(
    (actionId: string) => {
      if (projectId === null || !runningIds.has(actionId)) return;
      dispatch({ type: "ARM", projectId, actionId });
    },
    [projectId, runningIds],
  );

  const dismiss = useCallback(() => {
    dispatch({ type: "DISMISS" });
  }, []);

  return { confirmingId, arm, dismiss };
}

export type ProjectExecutionState = {
  projectId: string;
  starting: ReadonlyMap<string, string>;
  actionErrors: ReadonlyMap<string, string>;
  dismissedRunFailures: ReadonlyMap<string, string>;
  openErrorActionId: string | null;
  seenStatuses: ReadonlyMap<string, Run["status"]>;
};

export type ProjectExecutionEvent =
  | { type: "SYNC"; projectId: string; runs: readonly Run[] }
  | { type: "RUN_START"; projectId: string; actionId: string; requestId: string }
  | {
      type: "RUN_SETTLED";
      projectId: string;
      actionId: string;
      requestId: string;
      error: string | null;
      startedStatus?: Run["status"];
    }
  | { type: "STOP_START"; projectId: string; actionId: string }
  | { type: "STOP_ERROR"; projectId: string; actionId: string; message: string }
  | { type: "OPEN_ERROR"; projectId: string; actionId: string }
  | { type: "CLOSE_ERROR_POPOVER"; projectId: string }
  | { type: "DISMISS_ERROR"; projectId: string; actionId: string; runFailureDetail: string | null };

function sameStatuses(previous: ReadonlyMap<string, Run["status"]>, runs: readonly Run[]): boolean {
  if (previous.size !== runs.length) return false;

  for (const run of runs) {
    if (previous.get(run.id) !== run.status) return false;
  }

  return true;
}

export function transitionProjectExecution(
  state: ProjectExecutionState,
  event: ProjectExecutionEvent,
): ProjectExecutionState {
  switch (event.type) {
    case "SYNC": {
      if (state.projectId !== event.projectId) {
        return {
          projectId: event.projectId,
          starting: new Map(),
          actionErrors: new Map(),
          dismissedRunFailures: new Map(),
          openErrorActionId: null,
          seenStatuses: new Map(event.runs.map((run) => [run.id, run.status])),
        };
      }

      let nextStarting: Map<string, string> | null = null;
      let nextErrors: Map<string, string> | null = null;
      let nextDismissed: Map<string, string> | null = null;
      let nextOpenError = state.openErrorActionId;

      const editStarting = () => (nextStarting ??= new Map(state.starting));
      const editErrors = () => (nextErrors ??= new Map(state.actionErrors));
      const editDismissed = () => (nextDismissed ??= new Map(state.dismissedRunFailures));

      const clearErrorForRun = (runId: string) => {
        if (state.actionErrors.has(runId)) editErrors().delete(runId);

        if (state.dismissedRunFailures.has(runId)) editDismissed().delete(runId);

        if (nextOpenError === runId) nextOpenError = null;
      };

      for (const run of event.runs) {
        const previousStatus = state.seenStatuses.get(run.id);
        const wasStarting = state.starting.has(run.id);

        if (isRunBusy(run)) {
          if (wasStarting) editStarting().delete(run.id);
          clearErrorForRun(run.id);
          continue;
        }

        if (run.status === "succeeded" || run.status === "stopped") {
          clearErrorForRun(run.id);
          continue;
        }

        if (run.status === "failed") {
          const freshFailure =
            previousStatus === "running" || previousStatus === "stopping" || wasStarting;

          if (freshFailure) {
            if (wasStarting) editStarting().delete(run.id);
            clearErrorForRun(run.id);
            nextOpenError = run.id;
          }
        }
      }

      const statusesChanged = !sameStatuses(state.seenStatuses, event.runs);

      const changed =
        nextStarting !== null ||
        nextErrors !== null ||
        nextDismissed !== null ||
        nextOpenError !== state.openErrorActionId ||
        statusesChanged;

      if (!changed) return state;

      return {
        projectId: state.projectId,
        starting: nextStarting ?? state.starting,
        actionErrors: nextErrors ?? state.actionErrors,
        dismissedRunFailures: nextDismissed ?? state.dismissedRunFailures,
        openErrorActionId: nextOpenError,
        seenStatuses: statusesChanged
          ? new Map(event.runs.map((run) => [run.id, run.status]))
          : state.seenStatuses,
      };
    }

    case "RUN_START": {
      if (state.projectId !== event.projectId) return state;
      const nextStarting = new Map(state.starting);
      nextStarting.set(event.actionId, event.requestId);

      const nextErrors = state.actionErrors.has(event.actionId)
        ? new Map(state.actionErrors)
        : state.actionErrors;

      if (nextErrors instanceof Map && state.actionErrors !== nextErrors) {
        nextErrors.delete(event.actionId);
      }

      const nextDismissed = state.dismissedRunFailures.has(event.actionId)
        ? new Map(state.dismissedRunFailures)
        : state.dismissedRunFailures;

      if (nextDismissed instanceof Map && state.dismissedRunFailures !== nextDismissed) {
        nextDismissed.delete(event.actionId);
      }

      return {
        projectId: state.projectId,
        starting: nextStarting,
        actionErrors: nextErrors,
        dismissedRunFailures: nextDismissed,
        openErrorActionId:
          state.openErrorActionId === event.actionId ? null : state.openErrorActionId,
        seenStatuses: state.seenStatuses,
      };
    }

    case "RUN_SETTLED": {
      if (state.projectId !== event.projectId) return state;
      const nextStarting = new Map(state.starting);

      if (nextStarting.get(event.actionId) === event.requestId) {
        nextStarting.delete(event.actionId);
      }

      const nextErrors = new Map(state.actionErrors);
      let nextOpenError = state.openErrorActionId;

      if (event.error !== null) {
        nextErrors.set(event.actionId, event.error);
        nextOpenError = event.actionId;
      } else if (nextErrors.has(event.actionId)) {
        nextErrors.delete(event.actionId);
      }

      let nextStatuses = state.seenStatuses;

      if (
        event.startedStatus &&
        (event.startedStatus === "running" || event.startedStatus === "stopping")
      ) {
        const updated = new Map(state.seenStatuses);
        updated.set(event.actionId, event.startedStatus);
        nextStatuses = updated;
      }

      return {
        projectId: state.projectId,
        starting: nextStarting,
        actionErrors: nextErrors,
        dismissedRunFailures: state.dismissedRunFailures,
        openErrorActionId: nextOpenError,
        seenStatuses: nextStatuses,
      };
    }

    case "STOP_START": {
      if (state.projectId !== event.projectId) return state;

      if (!state.actionErrors.has(event.actionId) && state.openErrorActionId !== event.actionId) {
        return state;
      }

      const nextErrors = new Map(state.actionErrors);
      nextErrors.delete(event.actionId);

      return {
        ...state,
        actionErrors: nextErrors,
        openErrorActionId:
          state.openErrorActionId === event.actionId ? null : state.openErrorActionId,
      };
    }

    case "STOP_ERROR": {
      if (state.projectId !== event.projectId) return state;
      const nextErrors = new Map(state.actionErrors);
      nextErrors.set(event.actionId, event.message);

      return {
        ...state,
        actionErrors: nextErrors,
        openErrorActionId: event.actionId,
      };
    }

    case "OPEN_ERROR":
      if (state.projectId !== event.projectId) return state;

      return state.openErrorActionId === event.actionId
        ? state
        : { ...state, openErrorActionId: event.actionId };

    case "CLOSE_ERROR_POPOVER":
      if (state.projectId !== event.projectId || state.openErrorActionId === null) return state;

      return { ...state, openErrorActionId: null };

    case "DISMISS_ERROR": {
      if (state.projectId !== event.projectId) return state;
      const nextErrors = new Map(state.actionErrors);
      nextErrors.delete(event.actionId);

      const nextDismissed = new Map(state.dismissedRunFailures);

      if (event.runFailureDetail !== null)
        nextDismissed.set(event.actionId, event.runFailureDetail);
      else nextDismissed.delete(event.actionId);

      return {
        ...state,
        actionErrors: nextErrors,
        dismissedRunFailures: nextDismissed,
        openErrorActionId:
          state.openErrorActionId === event.actionId ? null : state.openErrorActionId,
      };
    }

    default:
      return assertNever(event);
  }
}

const EMPTY_STARTING: ReadonlyMap<string, string> = new Map();

const EMPTY_ERRORS: ReadonlyMap<string, string> = new Map();

export function useProjectExecutionState(projectId: string, runs: readonly Run[]) {
  const [state, dispatch] = useReducer(
    transitionProjectExecution,
    projectId,
    (initialProjectId) => ({
      projectId: initialProjectId,
      starting: new Map(),
      actionErrors: new Map(),
      dismissedRunFailures: new Map(),
      openErrorActionId: null,
      seenStatuses: new Map(),
    }),
  );

  useEffect(() => {
    dispatch({ type: "SYNC", projectId, runs });
  }, [projectId, runs]);

  const active = state.projectId === projectId;

  return {
    starting: active ? state.starting : EMPTY_STARTING,
    actionErrors: active ? state.actionErrors : EMPTY_ERRORS,
    dismissedRunFailures: active ? state.dismissedRunFailures : EMPTY_ERRORS,
    openErrorActionId: active ? state.openErrorActionId : null,
    dispatch,
  };
}
