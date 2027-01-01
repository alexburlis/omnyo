import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { threadTimelineQueryKey } from "@/hooks/queries/query-keys";
import { invalidateThreadTimelineAfterDelivery } from "@/hooks/cache-owners/outbox-thread-state-cache-owner";
import {
  type PendingSentMessage,
  getPendingSentMessages,
  subscribePendingSentMessages,
} from "@/hooks/cache-owners/pending-sent-messages";
import type { ThreadTimelineResponse } from "@omnyo/server-contract";
import { useThreadDelivery } from "@/hooks/useThreadDelivery";

export function usePendingTimelineMessages(threadId: string) {
  const queryClient = useQueryClient();

  const pendingSentMessages = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        subscribePendingSentMessages(queryClient, listener),
      [queryClient],
    ),
    () => getPendingSentMessages(queryClient, threadId),
  );

  const {
    timeline,
    ephemeral,
    queuedIds: inQueue,
    paused,
  } = useThreadDelivery(threadId);

  const submissions = useMemo(
    () =>
      ephemeral.size
        ? timeline.filter((item) => !ephemeral.has(item.row.id))
        : timeline,
    [timeline, ephemeral],
  );

  const [retained, setRetained] =
    useState<readonly PendingSentMessage[]>(submissions);

  useEffect(() => {
    let current = true;

    const missingEntries = retained.filter(
      (entry) =>
        entry.row.threadId === threadId &&
        !inQueue.has(entry.row.turnRequest.submissionId ?? "") &&
        !paused.has(entry.row.turnRequest.submissionId ?? "") &&
        !submissions.some((item) => item.row.id === entry.row.id),
    );

    if (missingEntries.length === 0) {
      setRetained(submissions);

      return;
    }

    const reconcile = () => {
      const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey(threadId),
      );

      if (
        timeline !== undefined &&
        missingEntries.every((missing) =>
          timeline.rows.some(
            (row) =>
              row.id === missing.row.id ||
              (row.kind === "conversation" &&
                row.role === "user" &&
                missing.row.turnRequest.submissionId != null &&
                row.turnRequest.submissionId ===
                  missing.row.turnRequest.submissionId),
          ),
        )
      ) {
        if (current) setRetained(submissions);

        return;
      }

      void invalidateThreadTimelineAfterDelivery(queryClient, threadId)
        .then(() => {
          if (current) setRetained(submissions);
        })
        .catch((error: unknown) =>
          console.warn(
            "Could not refresh the chat after background delivery",
            error,
          ),
        );
    };

    reconcile();

    return () => {
      current = false;
    };
  }, [queryClient, retained, submissions, threadId, inQueue, paused]);

  return useMemo(() => {
    if (!retained.length && !timeline.length && !inQueue.size && !paused.size)
      return pendingSentMessages;
    const rows = new Map<string, PendingSentMessage>();

    for (const item of [...retained, ...pendingSentMessages, ...timeline]) {
      const { submissionId } = item.row.turnRequest;

      if (
        item.row.threadId === threadId &&
        (submissionId == null || !inQueue.has(submissionId)) &&
        !paused.has(submissionId ?? "")
      )
        rows.set(item.row.id, item);
    }

    return [...rows.values()].sort((a, b) => a.row.createdAt - b.row.createdAt);
  }, [paused, inQueue, pendingSentMessages, retained, timeline, threadId]);
}
