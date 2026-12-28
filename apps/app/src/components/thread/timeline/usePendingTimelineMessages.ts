import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCachedQueryData } from "@/hooks/queries/useCachedQueryData";
import {
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { invalidateThreadTimelineAfterDelivery } from "@/hooks/cache-owners/outbox-thread-state-cache-owner";
import {
  type PendingSentMessage,
  getPendingSentMessages,
  subscribePendingSentMessages,
} from "@/hooks/cache-owners/pending-sent-messages";
import type { ThreadQueuedMessage } from "@omnyo/domain";
import type {
  ThreadResponse,
  ThreadTimelineResponse,
} from "@omnyo/server-contract";
import {
  pendingTimelineSubmissions,
  queuedSubmissionIds,
} from "@/lib/send-outbox/timeline-submissions";
import { wsManager } from "@/lib/ws";
import {
  readSendOutboxSnapshot,
  subscribeSendOutbox,
} from "@/lib/send-outbox/send-outbox";
import {
  readStagingFollowUps,
  subscribeStagingFollowUps,
} from "@/lib/send-outbox/staging-follow-ups";
import {
  readTurnStartSubmissions,
  subscribeTurnStartSubmissions,
} from "@/lib/send-outbox/turn-start-submissions";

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

  const entries = useSyncExternalStore(
    subscribeSendOutbox,
    readSendOutboxSnapshot,
  );

  const turnStartSubmissionIds = useSyncExternalStore(
    subscribeTurnStartSubmissions,
    readTurnStartSubmissions,
    readTurnStartSubmissions,
  );

  const queue = useCachedQueryData<ThreadQueuedMessage[]>(
    threadQueuedMessagesQueryKey(threadId),
  );

  const thread = useCachedQueryData<ThreadResponse>(threadQueryKey(threadId));

  const status = thread?.runtime.displayStatus;
  const queuePaused = thread?.work?.primary.reason.code === "queue-paused";

  const staging = useSyncExternalStore(
    subscribeStagingFollowUps,
    readStagingFollowUps,
  );

  const stagingRows = useMemo(
    () =>
      pendingTimelineSubmissions(
        threadId,
        status,
        staging,
        [],
        [],
        turnStartSubmissionIds,
      ),
    [threadId, status, staging, turnStartSubmissionIds],
  );

  const submissions = useMemo(
    () =>
      pendingTimelineSubmissions(
        threadId,
        status,
        [],
        entries,
        queue ?? [],
        turnStartSubmissionIds,
        queuePaused,
      ),
    [threadId, status, entries, queue, turnStartSubmissionIds, queuePaused],
  );

  const [retained, setRetained] =
    useState<readonly PendingSentMessage[]>(submissions);

  useEffect(() => {
    let current = true;

    const missingEntries = retained.filter(
      (entry) =>
        entry.row.threadId === threadId &&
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

    if (wsManager.getConnectionState() !== "connected") {
      reconcile();

      return () => {
        current = false;
      };
    }

    const timer = window.setTimeout(() => {
      if (current) reconcile();
    }, 400);

    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [queryClient, retained, submissions, threadId]);

  const inQueue = useMemo(
    () =>
      queuedSubmissionIds(
        threadId,
        status,
        staging,
        entries,
        queue ?? [],
        turnStartSubmissionIds,
        queuePaused,
      ),
    [
      threadId,
      status,
      staging,
      entries,
      queue,
      turnStartSubmissionIds,
      queuePaused,
    ],
  );

  return useMemo(() => {
    if (!retained.length && !submissions.length && !stagingRows.length)
      return pendingSentMessages;
    const rows = new Map<string, PendingSentMessage>();

    for (const item of [
      ...retained,
      ...pendingSentMessages,
      ...stagingRows,
      ...submissions,
    ]) {
      const { submissionId } = item.row.turnRequest;

      if (
        item.row.threadId === threadId &&
        (submissionId == null || !inQueue.has(submissionId)) &&
        !entries.some(
          (entry) =>
            entry.submissionId === item.row.turnRequest.submissionId &&
            entry.state.kind === "paused",
        )
      )
        rows.set(item.row.id, item);
    }

    return [...rows.values()].sort((a, b) => a.row.createdAt - b.row.createdAt);
  }, [
    entries,
    inQueue,
    pendingSentMessages,
    retained,
    stagingRows,
    submissions,
    threadId,
  ]);
}
