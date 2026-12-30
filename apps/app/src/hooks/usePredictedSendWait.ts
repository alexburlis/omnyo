import { useCallback, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { QueuedMessageWaitingOn } from "@omnyo/domain";
import type { SendMessageRequest } from "@omnyo/server-contract";
import { predictCachedThreadSendWait } from "@/hooks/cache-owners/thread-runtime-cache-owner";

const NO_SUBSCRIPTION = (): (() => void) => () => {};

function areWaitingOnEqual(
  left: QueuedMessageWaitingOn | null,
  right: QueuedMessageWaitingOn | null,
): boolean {
  if (left === right) return true;

  if (left === null || right === null) return false;

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;

    if (!Object.is(leftRecord[key], rightRecord[key])) return false;
  }

  return true;
}

function isRelevantSendWaitQueryKey(
  queryKey: readonly unknown[],
  threadId: string,
): boolean {
  const prefix = queryKey[0];

  if (
    prefix === "thread" ||
    prefix === "threadPluginBootstrap" ||
    prefix === "threadQueuedMessages"
  ) {
    return queryKey[1] === threadId;
  }

  return (
    prefix === "hosts" ||
    prefix === "systemAppUpdate" ||
    prefix === "environment"
  );
}

export function usePredictedSendWait({
  enabled,
  mode,
  threadId,
}: {
  enabled: boolean;
  mode: SendMessageRequest["mode"];
  threadId: string;
}): QueuedMessageWaitingOn | null {
  const queryClient = useQueryClient();
  const snapshotRef = useRef<QueuedMessageWaitingOn | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "observerAdded" ||
          event.type === "observerRemoved" ||
          event.type === "observerOptionsUpdated" ||
          event.type === "observerResultsUpdated"
        ) {
          return;
        }

        if (isRelevantSendWaitQueryKey(event.query.queryKey, threadId)) {
          onChange();
        }
      }),
    [queryClient, threadId],
  );

  const readSnapshot = useCallback(() => {
    const waitingOn =
      predictCachedThreadSendWait(queryClient, {
        id: threadId,
        mode,
      }) ?? null;

    if (areWaitingOnEqual(snapshotRef.current, waitingOn)) {
      return snapshotRef.current;
    }

    snapshotRef.current = waitingOn;

    return waitingOn;
  }, [mode, queryClient, threadId]);

  return useSyncExternalStore(
    enabled ? subscribe : NO_SUBSCRIPTION,
    enabled ? readSnapshot : () => null,
  );
}
