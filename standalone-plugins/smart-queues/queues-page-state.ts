import type { JobView } from "./contracts";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type BusyAction = { kind: "classify" } | { kind: "restore"; jobId: string };

export type QueuesPageState =
  | { kind: "loading"; requestId: number }
  | { kind: "load_failed"; error: string }
  | {
      kind: "ready";
      jobs: JobView[];
      enabled: boolean;
      requestId: number;
      busyAction: BusyAction | null;
      actionError: string | null;
    };

export type QueuesPageEvent =
  | { type: "REFRESH_STARTED"; requestId: number }
  | { type: "REFRESH_SUCCEEDED"; requestId: number; jobs: JobView[]; enabled: boolean }
  | { type: "REFRESH_FAILED"; requestId: number; error: string }
  | { type: "ACTION_STARTED"; action: BusyAction }
  | { type: "ACTION_SUCCEEDED" }
  | { type: "ACTION_FAILED"; error: string };

export function createInitialQueuesPageState(): QueuesPageState {
  return { kind: "loading", requestId: 0 };
}

export function reduceQueuesPageState(
  state: QueuesPageState,
  event: QueuesPageEvent,
): QueuesPageState {
  switch (event.type) {
    case "REFRESH_STARTED":
      switch (state.kind) {
        case "loading":
        case "load_failed":
          return { kind: "loading", requestId: event.requestId };
        case "ready":
          return { ...state, requestId: event.requestId };
        default:
          return assertNever(state);
      }

    case "REFRESH_SUCCEEDED":
      switch (state.kind) {
        case "loading":
          if (state.requestId !== event.requestId) return state;

          return {
            kind: "ready",
            jobs: event.jobs,
            enabled: event.enabled,
            requestId: event.requestId,
            busyAction: null,
            actionError: null,
          };
        case "load_failed":
          return state;
        case "ready":
          if (state.requestId !== event.requestId) return state;

          return {
            ...state,
            jobs: event.jobs,
            enabled: event.enabled,
            actionError: null,
          };
        default:
          return assertNever(state);
      }

    case "REFRESH_FAILED":
      switch (state.kind) {
        case "loading":
          if (state.requestId !== event.requestId) return state;

          return { kind: "load_failed", error: event.error };
        case "load_failed":
          return state;
        case "ready":
          if (state.requestId !== event.requestId) return state;

          return { ...state, actionError: event.error };
        default:
          return assertNever(state);
      }

    case "ACTION_STARTED":
      if (state.kind !== "ready" || state.busyAction !== null) return state;

      return { ...state, busyAction: event.action, actionError: null };

    case "ACTION_SUCCEEDED":
      if (state.kind !== "ready") return state;

      return { ...state, busyAction: null, actionError: null };

    case "ACTION_FAILED":
      if (state.kind !== "ready") return state;

      return { ...state, busyAction: null, actionError: event.error };

    default:
      return assertNever(event);
  }
}

export type QueuesPageRpc = {
  status: () => Promise<{ enabled: boolean; jobs: JobView[] }>;
  classify: (threadId: string) => Promise<{ started: boolean }>;
  restore: (id: string) => Promise<JobView>;
};

export type QueuesPageRuntime = {
  rpc: QueuesPageRpc;
  dispatch: (event: QueuesPageEvent) => void;
  isMounted: () => boolean;
  nextRequestId: () => number;
  isActionLocked: () => boolean;
  setActionLocked: (locked: boolean) => void;
};

export function createQueuesPageActions(runtime: QueuesPageRuntime) {
  const refresh = () => {
    const requestId = runtime.nextRequestId();
    runtime.dispatch({ type: "REFRESH_STARTED", requestId });

    void runtime.rpc.status().then(
      (value) => {
        if (!runtime.isMounted()) return;
        runtime.dispatch({
          type: "REFRESH_SUCCEEDED",
          requestId,
          jobs: value.jobs,
          enabled: value.enabled,
        });
      },
      () => {
        if (!runtime.isMounted()) return;
        runtime.dispatch({
          type: "REFRESH_FAILED",
          requestId,
          error: "Could not load queue routes.",
        });
      },
    );
  };

  const classify = (stateKind: QueuesPageState["kind"], threadId: string | null | undefined) => {
    if (stateKind !== "ready" || runtime.isActionLocked() || !threadId) return;
    runtime.setActionLocked(true);
    runtime.dispatch({ type: "ACTION_STARTED", action: { kind: "classify" } });

    void runtime.rpc.classify(threadId).then(
      () => {
        runtime.setActionLocked(false);

        if (!runtime.isMounted()) return;
        runtime.dispatch({ type: "ACTION_SUCCEEDED" });
        refresh();
      },
      () => {
        runtime.setActionLocked(false);

        if (!runtime.isMounted()) return;
        runtime.dispatch({
          type: "ACTION_FAILED",
          error: "Could not route this queue. Messages remain queued.",
        });
      },
    );
  };

  const restore = (stateKind: QueuesPageState["kind"], jobId: string) => {
    if (stateKind !== "ready" || runtime.isActionLocked()) return;
    runtime.setActionLocked(true);
    runtime.dispatch({ type: "ACTION_STARTED", action: { kind: "restore", jobId } });

    void runtime.rpc.restore(jobId).then(
      () => {
        runtime.setActionLocked(false);

        if (!runtime.isMounted()) return;
        runtime.dispatch({ type: "ACTION_SUCCEEDED" });
        refresh();
      },
      () => {
        runtime.setActionLocked(false);

        if (!runtime.isMounted()) return;
        runtime.dispatch({
          type: "ACTION_FAILED",
          error: "Some receipts changed or were consumed. Inspect the retained destination.",
        });
      },
    );
  };

  return { refresh, classify, restore };
}
