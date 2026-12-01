import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import type { HistoryEntry, ListResult, rpcContract, WorkloadRow } from "../contract";
import { CHANGED_CHANNEL } from "../lib/names";

const HISTORY_SHOWN = 20;

type Options = { refreshOnOpen: boolean; withHistory: boolean };

export type ViewState =
  | { kind: "loading"; history: HistoryEntry[] }
  | { kind: "ready"; list: ListResult; history: HistoryEntry[] }
  | { kind: "error"; message: string; list: ListResult | null; history: HistoryEntry[] };

export type FetchMode = "read" | "refresh";

export type FetchQueue =
  | { kind: "none" }
  | { kind: "single"; mode: FetchMode }
  | { kind: "open-sequence" };

export type FetchState =
  | { kind: "unmounted" }
  | { kind: "hidden"; deferred: FetchQueue }
  | { kind: "idle" }
  | { kind: "pending"; requestId: number; mode: FetchMode; queued: FetchQueue }
  | { kind: "pending-hidden"; requestId: number; mode: FetchMode; deferred: FetchQueue };

export type LeftRunningState = {
  view: ViewState;
  fetch: FetchState;
  threadId: string | null;
  nextId: number;
};

type SettleResult =
  | { ok: true; list: ListResult; history: HistoryEntry[] | null }
  | { ok: false; message: string };

export type LeftRunningEvent =
  | { type: "mounted"; visible: boolean }
  | { type: "unmounted" }
  | { type: "open"; threadId: string | null; refreshOnOpen: boolean; visible: boolean }
  | { type: "visibility-changed"; visible: boolean }
  | { type: "requested"; mode: FetchMode }
  | { type: "settled"; requestId: number; result: SettleResult };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function mergeQueue(current: FetchQueue, incoming: FetchQueue): FetchQueue {
  switch (incoming.kind) {
    case "none":
      return current;

    case "open-sequence":
      return incoming;

    case "single":
      switch (current.kind) {
        case "none":
          return incoming;

        case "open-sequence":
          return current;

        case "single":
          return incoming.mode === "refresh" || current.mode === "refresh"
            ? { kind: "single", mode: "refresh" }
            : { kind: "single", mode: "read" };

        default:
          return assertNever(current);
      }

    default:
      return assertNever(incoming);
  }
}

function dequeue(queue: FetchQueue): { mode: FetchMode; rest: FetchQueue } | null {
  switch (queue.kind) {
    case "none":
      return null;

    case "single":
      return { mode: queue.mode, rest: { kind: "none" } };

    case "open-sequence":
      return { mode: "read", rest: { kind: "single", mode: "refresh" } };

    default:
      return assertNever(queue);
  }
}

function viewList(view: ViewState): ListResult | null {
  switch (view.kind) {
    case "loading":
      return null;

    case "ready":
      return view.list;

    case "error":
      return view.list;

    default:
      return assertNever(view);
  }
}

function viewError(view: ViewState): string | null {
  switch (view.kind) {
    case "loading":
    case "ready":
      return null;

    case "error":
      return view.message;

    default:
      return assertNever(view);
  }
}

function settleView(view: ViewState, result: SettleResult): ViewState {
  if (result.ok)
    return {
      kind: "ready",
      list: result.list,
      history: result.history ?? view.history,
    };

  return {
    kind: "error",
    message: result.message,
    list: viewList(view),
    history: view.history,
  };
}

export function transitionLeftRunning(
  state: LeftRunningState,
  event: LeftRunningEvent,
): LeftRunningState {
  switch (event.type) {
    case "mounted":
      if (state.fetch.kind !== "unmounted") return state;

      return {
        ...state,
        fetch: event.visible ? { kind: "idle" } : { kind: "hidden", deferred: { kind: "none" } },
      };

    case "unmounted":
      if (state.fetch.kind === "unmounted") return state;

      return {
        ...state,
        fetch: { kind: "unmounted" },
      };

    case "open": {
      if (state.fetch.kind === "unmounted") return state;

      const openQueue: FetchQueue = event.refreshOnOpen
        ? { kind: "open-sequence" }
        : { kind: "single", mode: "read" };

      const nextView: ViewState =
        event.threadId === state.threadId
          ? state.view
          : { kind: "loading", history: state.view.history };

      if (!event.visible)
        return {
          ...state,
          view: nextView,
          threadId: event.threadId,
          fetch: { kind: "hidden", deferred: openQueue },
        };

      const next = dequeue(openQueue);

      if (next === null) return state;

      return {
        view: nextView,
        threadId: event.threadId,
        fetch: { kind: "pending", requestId: state.nextId, mode: next.mode, queued: next.rest },
        nextId: state.nextId + 1,
      };
    }

    case "visibility-changed":
      switch (state.fetch.kind) {
        case "unmounted":
          return state;

        case "hidden": {
          if (!event.visible) return state;

          const next = dequeue(mergeQueue(state.fetch.deferred, { kind: "single", mode: "read" }));

          if (next === null) return state;

          return {
            ...state,
            fetch: {
              kind: "pending",
              requestId: state.nextId,
              mode: next.mode,
              queued: next.rest,
            },
            nextId: state.nextId + 1,
          };
        }

        case "idle":
          return event.visible
            ? state
            : { ...state, fetch: { kind: "hidden", deferred: { kind: "none" } } };

        case "pending":
          return event.visible
            ? state
            : {
                ...state,
                fetch: {
                  kind: "pending-hidden",
                  requestId: state.fetch.requestId,
                  mode: state.fetch.mode,
                  deferred: state.fetch.queued,
                },
              };

        case "pending-hidden":
          return event.visible
            ? {
                ...state,
                fetch: {
                  kind: "pending",
                  requestId: state.fetch.requestId,
                  mode: state.fetch.mode,
                  queued: state.fetch.deferred,
                },
              }
            : state;

        default:
          return assertNever(state.fetch);
      }

    case "requested":
      switch (state.fetch.kind) {
        case "unmounted":
          return state;

        case "hidden":
          return {
            ...state,
            fetch: {
              kind: "hidden",
              deferred: mergeQueue(state.fetch.deferred, { kind: "single", mode: event.mode }),
            },
          };

        case "idle":
          return {
            ...state,
            fetch: {
              kind: "pending",
              requestId: state.nextId,
              mode: event.mode,
              queued: { kind: "none" },
            },
            nextId: state.nextId + 1,
          };

        case "pending":
          return {
            ...state,
            fetch: {
              ...state.fetch,
              queued: mergeQueue(state.fetch.queued, { kind: "single", mode: event.mode }),
            },
          };

        case "pending-hidden":
          return {
            ...state,
            fetch: {
              ...state.fetch,
              deferred: mergeQueue(state.fetch.deferred, { kind: "single", mode: event.mode }),
            },
          };

        default:
          return assertNever(state.fetch);
      }

    case "settled":
      switch (state.fetch.kind) {
        case "unmounted":
        case "hidden":
        case "idle":
          return state;

        case "pending": {
          if (event.requestId !== state.fetch.requestId) return state;

          const nextView = settleView(state.view, event.result);
          const next = dequeue(state.fetch.queued);

          if (next === null)
            return {
              ...state,
              view: nextView,
              fetch: { kind: "idle" },
            };

          return {
            ...state,
            view: nextView,
            fetch: {
              kind: "pending",
              requestId: state.nextId,
              mode: next.mode,
              queued: next.rest,
            },
            nextId: state.nextId + 1,
          };
        }

        case "pending-hidden":
          if (event.requestId !== state.fetch.requestId) return state;

          return {
            ...state,
            view: settleView(state.view, event.result),
            fetch: { kind: "hidden", deferred: state.fetch.deferred },
          };

        default:
          return assertNever(state.fetch);
      }

    default:
      return assertNever(event);
  }
}

export function workloadRows(list: ListResult | null): WorkloadRow[] {
  return (list?.hosts ?? []).flatMap((host) => host.threads.flatMap((thread) => thread.processes));
}

export function useLeftRunning(threadId: string | null, { refreshOnOpen, withHistory }: Options) {
  const rpc = useRpc<typeof rpcContract>();

  const [state, setState] = useState<LeftRunningState>(() => ({
    view: { kind: "loading", history: [] },
    fetch: { kind: "unmounted" },
    threadId,
    nextId: 1,
  }));

  const stateRef = useRef(state);
  const waitersRef = useRef<Array<() => void>>([]);

  const flushWaiters = useCallback(() => {
    const waiters = waitersRef.current.splice(0);

    for (const resolve of waiters) resolve();
  }, []);

  const dispatch = useCallback(
    (event: LeftRunningEvent): LeftRunningState => {
      const prev = stateRef.current;
      const next = transitionLeftRunning(prev, event);

      if (next === prev) return prev;

      stateRef.current = next;

      if (event.type !== "unmounted") setState(next);

      if (
        next.fetch.kind === "idle" ||
        next.fetch.kind === "hidden" ||
        next.fetch.kind === "unmounted"
      )
        flushWaiters();

      if (next.fetch.kind === "pending" && next.nextId > prev.nextId) {
        const { requestId, mode } = next.fetch;
        const targetThreadId = next.threadId;
        const refresh = mode === "refresh";

        void (async () => {
          let result: SettleResult;

          try {
            const [nextList, nextHistory] = await Promise.all([
              rpc.call(
                "list",
                targetThreadId === null ? { refresh } : { threadId: targetThreadId, refresh },
              ),
              withHistory ? rpc.call("history", { limit: HISTORY_SHOWN }) : null,
            ]);

            result = {
              ok: true,
              list: nextList,
              history: nextHistory === null ? null : nextHistory.entries,
            };
          } catch (failure) {
            result = {
              ok: false,
              message:
                failure instanceof Error ? failure.message : "This list could not be loaded.",
            };
          }

          dispatch({ type: "settled", requestId, result });
        })();
      }

      return next;
    },
    [flushWaiters, rpc, withHistory],
  );

  const load = useCallback(
    (refresh: boolean): Promise<void> => {
      const visible = document.visibilityState === "visible";

      if (!visible) dispatch({ type: "visibility-changed", visible: false });

      const next = dispatch({ type: "requested", mode: refresh ? "refresh" : "read" });

      if (next.fetch.kind !== "pending") return Promise.resolve();

      return new Promise<void>((resolve) => {
        waitersRef.current.push(resolve);
      });
    },
    [dispatch],
  );

  useEffect(() => {
    dispatch({ type: "mounted", visible: document.visibilityState === "visible" });

    const onVisibilityChange = () => {
      dispatch({ type: "visibility-changed", visible: document.visibilityState === "visible" });
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      dispatch({ type: "unmounted" });
    };
  }, [dispatch]);

  useEffect(() => {
    dispatch({
      type: "open",
      threadId,
      refreshOnOpen,
      visible: document.visibilityState === "visible",
    });
  }, [dispatch, refreshOnOpen, threadId]);

  useRealtime(CHANGED_CHANNEL, () => {
    void load(false);
  });

  return {
    rpc,
    list: viewList(state.view),
    history: state.view.history,
    error: viewError(state.view),
    load,
  };
}
