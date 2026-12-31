import { useCallback, useLayoutEffect, useRef } from "react";
import type { ServiceTier } from "@omnyo/domain";
import { useUpdateThread } from "./mutations/thread-state-mutations";

type SpeedListener = (threadId: string, tier: ServiceTier | undefined) => void;

const listeners = new Set<SpeedListener>();

const pending = new Map<string, Promise<ServiceTier | undefined>>();

export function isThreadSpeedPending(threadId: string) {
  return pending.has(threadId);
}

/** Serialize composer and menu writes per chat and publish the last confirmed speed. */
export function queueThreadSpeedChange(
  threadId: string,
  save: () => Promise<ServiceTier | undefined>,
) {
  const previous = pending.get(threadId) ?? Promise.resolve(undefined);
  const change = previous.then(save);

  const settled = change.then(
    (tier) => tier ?? previous,
    () => previous,
  );

  pending.set(threadId, settled);
  void settled.then((tier) => {
    if (pending.get(threadId) !== settled) return;
    pending.delete(threadId);

    for (const listener of listeners) listener(threadId, tier);
  });

  return change;
}

export function useLiveThreadSpeed({
  threadId,
  value,
  onChange,
}: {
  threadId: string | null;
  value: ServiceTier | undefined;
  onChange: (value: ServiceTier | undefined) => void;
}) {
  const { mutateAsync } = useUpdateThread({
    errorMessage: "Failed to change session speed.",
  });

  const optimistic = useRef<{
    threadId: string;
    before: ServiceTier | undefined;
    requested: ServiceTier;
  } | null>(null);

  useLayoutEffect(() => {
    if (optimistic.current?.threadId !== threadId) optimistic.current = null;

    const listener: SpeedListener = (id, tier) => {
      if (id !== threadId) return;
      const local = optimistic.current;
      optimistic.current = null;

      if (tier !== undefined) {
        if (tier !== (local?.requested ?? value)) onChange(tier);
      } else if (local?.threadId === id) onChange(local.before);
    };

    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }, [threadId, value, onChange]);

  return useCallback(
    (serviceTier: ServiceTier | undefined) => {
      onChange(serviceTier);

      if (threadId === null || serviceTier === undefined) return;

      if (optimistic.current?.threadId === threadId)
        optimistic.current.requested = serviceTier;
      else
        optimistic.current = {
          threadId,
          before: value,
          requested: serviceTier,
        };

      void queueThreadSpeedChange(threadId, async () => {
        await mutateAsync({ id: threadId, serviceTier });

        return serviceTier;
      });
    },
    [mutateAsync, onChange, threadId, value],
  );
}
