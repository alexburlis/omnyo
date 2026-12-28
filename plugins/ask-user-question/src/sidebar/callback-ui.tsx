import { useEffect, useState } from "react";
import { useSdk, useRealtimeConnectionState } from "@omnyo/plugin-sdk/app";
import type { CallbackWaitView } from "./callback-links";

type CallbackSnapshot = {
  waits: readonly CallbackWaitView[];
  status: "loading" | "ready" | "error";
};

const CALLBACK_CHANGE_DEBOUNCE_MS = 1_500;

const CALLBACK_RELEVANT_CHANGES = new Set([
  "interactions-changed",
  "work-changed",
  "status-changed",
]);

export function useCallbackWaits(enabled = true): CallbackSnapshot {
  const [snapshot, setSnapshot] = useState<CallbackSnapshot>({
    waits: [],
    status: "loading",
  });

  const sdk = useSdk();
  const connection = useRealtimeConnectionState();

  useEffect(() => {
    if (!enabled || connection !== "connected") return;

    let alive = true;
    let generation = 0;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const refresh = async () => {
      const current = ++generation;

      try {
        const result = await sdk.experimental_attention.snapshot();

        if (alive && current === generation)
          setSnapshot({ waits: result.callbacks, status: "ready" });
      } catch {
        if (alive && current === generation)
          setSnapshot((previous) => ({
            waits: previous.waits,
            status: "error",
          }));
      }
    };

    const scheduleRefresh = () => {
      if (!alive || debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;

        if (alive) void refresh();
      }, CALLBACK_CHANGE_DEBOUNCE_MS);
    };

    void refresh();

    const stop = sdk.subscribe({
      event: "thread:changed",
      callback: (event) => {
        const hasRelevantChange = event.changes.some((change) =>
          CALLBACK_RELEVANT_CHANGES.has(change),
        );

        const hasTurnCompleted =
          event.metadata?.eventTypes?.includes("turn/completed") === true;

        if (!hasRelevantChange && !hasTurnCompleted) return;
        scheduleRefresh();
      },
    });

    return () => {
      alive = false;

      if (debounceTimer !== null) clearTimeout(debounceTimer);
      stop();
    };
  }, [sdk, connection, enabled]);

  return snapshot;
}
