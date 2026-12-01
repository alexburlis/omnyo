import type { DecisionGroup } from "./server";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export interface OpenIndexThread {
  threadId: string;
  count: number;
}

export type OverviewState =
  | { kind: "loading"; requestId: number }
  | { kind: "load_failed"; error: string; requestId: number }
  | { kind: "ready"; groups: DecisionGroup[]; partialError: string | null; requestId: number };

export type OverviewEvent =
  | { type: "request_started"; requestId: number }
  | {
      type: "request_succeeded";
      requestId: number;
      groups: DecisionGroup[];
      partialError: string | null;
    }
  | { type: "request_failed"; requestId: number; error: string };

export type OverviewView =
  | { kind: "loading" }
  | { kind: "load_failed"; error: string }
  | { kind: "empty"; partialError: string | null }
  | { kind: "groups"; groups: DecisionGroup[]; partialError: string | null };

export type OpenIndexState =
  | { kind: "loading"; requestId: number }
  | { kind: "ready"; requestId: number; threads: OpenIndexThread[] };

export type OpenIndexEvent =
  | { type: "request_started"; requestId: number }
  | { type: "request_succeeded"; requestId: number; threads: OpenIndexThread[] }
  | { type: "request_failed"; requestId: number };

export interface RequestGate {
  start: () => number | null;
  isCurrent: (requestId: number) => boolean;
  mount: () => void;
  unmount: () => void;
}

export function createRequestGate(): RequestGate {
  let mounted = true;
  let latestId = 0;

  return {
    start() {
      if (!mounted) return null;

      latestId += 1;

      return latestId;
    },
    isCurrent(requestId: number) {
      return mounted && requestId === latestId;
    },
    mount() {
      mounted = true;
    },
    unmount() {
      mounted = false;
      latestId += 1;
    },
  };
}

export function initialOverviewState(): OverviewState {
  return { kind: "loading", requestId: 0 };
}

export function transitionOverview(state: OverviewState, event: OverviewEvent): OverviewState {
  switch (event.type) {
    case "request_started": {
      const requestId = Math.max(state.requestId, event.requestId);

      switch (state.kind) {
        case "loading":
        case "load_failed":
          return { kind: "loading", requestId };
        case "ready":
          return {
            kind: "ready",
            groups: state.groups,
            partialError: state.partialError,
            requestId,
          };
        default:
          return assertNever(state);
      }
    }

    case "request_succeeded": {
      if (event.requestId < state.requestId) return state;

      return {
        kind: "ready",
        groups: event.groups,
        partialError: event.partialError,
        requestId: event.requestId,
      };
    }

    case "request_failed": {
      if (event.requestId < state.requestId) return state;

      switch (state.kind) {
        case "loading":
        case "load_failed":
          return { kind: "load_failed", error: event.error, requestId: state.requestId };
        case "ready":
          return {
            kind: "ready",
            groups: state.groups,
            partialError: event.error,
            requestId: state.requestId,
          };
        default:
          return assertNever(state);
      }
    }

    default:
      return assertNever(event);
  }
}

export function deriveOverviewView(state: OverviewState): OverviewView {
  switch (state.kind) {
    case "loading":
      return { kind: "loading" };
    case "load_failed":
      return { kind: "load_failed", error: state.error };
    case "ready":
      return state.groups.length === 0
        ? { kind: "empty", partialError: state.partialError }
        : { kind: "groups", groups: state.groups, partialError: state.partialError };
    default:
      return assertNever(state);
  }
}

export function initialOpenIndexState(): OpenIndexState {
  return { kind: "loading", requestId: 0 };
}

export function transitionOpenIndex(state: OpenIndexState, event: OpenIndexEvent): OpenIndexState {
  switch (event.type) {
    case "request_started": {
      const requestId = Math.max(state.requestId, event.requestId);

      switch (state.kind) {
        case "loading":
          return { kind: "loading", requestId };
        case "ready":
          return { kind: "ready", requestId, threads: state.threads };
        default:
          return assertNever(state);
      }
    }

    case "request_succeeded": {
      if (event.requestId < state.requestId) return state;

      return { kind: "ready", requestId: event.requestId, threads: event.threads };
    }

    case "request_failed":
      return state;
    default:
      return assertNever(event);
  }
}

export function selectOpenIndexThreads(state: OpenIndexState): OpenIndexThread[] {
  switch (state.kind) {
    case "loading":
      return [];
    case "ready":
      return state.threads;
    default:
      return assertNever(state);
  }
}

export function dispatchOverviewFetch(
  fetchOverview: () => Promise<{ groups: DecisionGroup[]; error: string | null }>,
  gate: RequestGate,
  dispatch: (event: OverviewEvent) => void,
  formatError: (cause: unknown) => string,
): void {
  const requestId = gate.start();

  if (requestId === null) return;

  void fetchOverview().then(
    (result) => {
      if (!gate.isCurrent(requestId)) return;
      dispatch({
        type: "request_succeeded",
        requestId,
        groups: result.groups,
        partialError: result.error,
      });
    },
    (cause: unknown) => {
      if (!gate.isCurrent(requestId)) return;
      dispatch({ type: "request_failed", requestId, error: formatError(cause) });
    },
  );
}

export function dispatchOpenIndexFetch(
  fetchOpenIndex: () => Promise<{ threads: OpenIndexThread[] }>,
  gate: RequestGate,
  dispatch: (event: OpenIndexEvent) => void,
): void {
  const requestId = gate.start();

  if (requestId === null) return;

  void fetchOpenIndex().then(
    (result) => {
      if (!gate.isCurrent(requestId)) return;
      dispatch({ type: "request_succeeded", requestId, threads: result.threads });
    },
    () => {
      if (!gate.isCurrent(requestId)) return;
      dispatch({ type: "request_failed", requestId });
    },
  );
}
