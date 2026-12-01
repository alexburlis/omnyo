import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSdk } from "@omnyo/plugin-sdk/app";
import type { GroupThread } from "./grouping.ts";
import type { DropPlace } from "./inbox-order.ts";
import { heldShelfOrder, liveShelfOrder, shelfMove, type ShelfSlot } from "./shelf-order.ts";

const NO_IDS: readonly string[] = [];

export type ShelfReorderState =
  | { kind: "idle" }
  | { kind: "saving"; requestId: number; order: readonly string[] }
  | { kind: "holding"; order: readonly string[]; settled: readonly string[] }
  | { kind: "failed" };

export type ShelfReorderEvent =
  | { type: "START"; requestId: number; order: readonly string[] }
  | { type: "SAVED"; requestId: number; settled: readonly string[]; live: readonly string[] }
  | { type: "FAILED"; requestId: number }
  | { type: "RELEASE" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionShelfReorder(
  state: ShelfReorderState,
  event: ShelfReorderEvent,
): ShelfReorderState {
  switch (event.type) {
    case "START":
      if (state.kind === "saving") return state;

      return { kind: "saving", requestId: event.requestId, order: event.order };
    case "SAVED": {
      if (state.kind !== "saving" || state.requestId !== event.requestId) return state;
      const hold = { order: state.order, settled: event.settled };

      return heldShelfOrder(hold, event.live) === null
        ? { kind: "idle" }
        : { kind: "holding", order: state.order, settled: event.settled };
    }

    case "FAILED":
      if (state.kind !== "saving" || state.requestId !== event.requestId) return state;

      return { kind: "failed" };
    case "RELEASE":
      return state.kind === "holding" ? { kind: "idle" } : state;
    default:
      return assertNever(event);
  }
}

export interface ShelfReorder {
  order: readonly string[] | null;
  busy: boolean;
  failed: boolean;
  move: (slots: readonly ShelfSlot[], movedId: string, targetId: string, place: DropPlace) => void;
}

export function useShelfReorder(threads: readonly GroupThread[]): ShelfReorder {
  const sdk = useSdk();
  const [state, setState] = useState<ShelfReorderState>({ kind: "idle" });
  const stateRef = useRef<ShelfReorderState>(state);
  const nextIdRef = useRef(0);
  const mountedRef = useRef(true);

  const dispatch = useCallback((event: ShelfReorderEvent) => {
    const next = transitionShelfReorder(stateRef.current, event);
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const live = useMemo(
    () =>
      state.kind === "saving" || state.kind === "holding"
        ? liveShelfOrder(threads, state.order)
        : NO_IDS,
    [threads, state],
  );

  const order = useMemo(() => {
    switch (state.kind) {
      case "idle":
      case "failed":
        return null;
      case "saving":
        return state.order;
      case "holding":
        return heldShelfOrder({ order: state.order, settled: state.settled }, live);
      default:
        return assertNever(state);
    }
  }, [state, live]);

  const latest = useRef(live);

  useLayoutEffect(() => {
    latest.current = live;
  });

  useEffect(() => {
    if (state.kind === "holding" && order === null) dispatch({ type: "RELEASE" });
  }, [state.kind, order, dispatch]);

  const move = useCallback(
    (slots: readonly ShelfSlot[], movedId: string, targetId: string, place: DropPlace) => {
      if (stateRef.current.kind === "saving") return;
      const request = shelfMove(slots, movedId, targetId, place);

      if (request === null) return;
      const requestId = ++nextIdRef.current;
      dispatch({ type: "START", requestId, order: request.order });

      void sdk.threads
        .experimental_reorderShelved({
          threadId: request.threadId,
          previousThreadId: request.previousThreadId,
          nextThreadId: request.nextThreadId,
        })
        .then(
          () => {
            if (!mountedRef.current) return;
            dispatch({
              type: "SAVED",
              requestId,
              settled: latest.current,
              live: latest.current,
            });
          },
          () => {
            if (!mountedRef.current) return;
            dispatch({ type: "FAILED", requestId });
          },
        );
    },
    [sdk, dispatch],
  );

  return {
    order,
    busy: state.kind === "saving",
    failed: state.kind === "failed",
    move,
  };
}
