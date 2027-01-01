import { useMemo, useSyncExternalStore } from "react";
import type {
  ThreadQueuedMessage,
  ThreadWithRuntime,
  ThreadWorkSummary,
} from "@omnyo/domain";
import type {
  SystemAppUpdateStatus,
  ThreadResponse,
} from "@omnyo/server-contract";
import { useCachedQueryData } from "./queries/useCachedQueryData";
import {
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  systemAppUpdateQueryKey,
} from "./queries/query-keys";
import { projectQueuedMessagesForUpdate } from "@/lib/queued-message-wait";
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
import { projectThreadDelivery } from "@/lib/send-outbox/timeline-submissions";

const empty: readonly ThreadQueuedMessage[] = [];

export function useThreadDelivery(
  threadId: string,
  initialThread?: ThreadWithRuntime & { work?: ThreadWorkSummary | null },
  initialQueue?: readonly ThreadQueuedMessage[],
) {
  // INVARIANT: Both surfaces observe the same synchronous cache updates, including pauses.
  const thread =
    useCachedQueryData<ThreadResponse>(threadQueryKey(threadId)) ??
    initialThread;

  const raw =
    useCachedQueryData<ThreadQueuedMessage[]>(
      threadQueuedMessagesQueryKey(threadId),
    ) ?? initialQueue;

  const update = useCachedQueryData<SystemAppUpdateStatus>(
    systemAppUpdateQueryKey(),
  );

  const status = thread?.runtime.displayStatus;
  const queuePaused = thread?.work?.primary.reason.code === "queue-paused";
  const threadStatus = thread?.status;
  const updating = update?.newTurnsPausedForUpdate === true;

  const queue = useMemo(
    () =>
      threadStatus === undefined
        ? (raw ?? empty)
        : projectQueuedMessagesForUpdate({
            queuedMessages: raw ?? empty,
            threadStatus,
            newTurnsPausedForUpdate: updating,
          }),
    [raw, threadStatus, updating],
  );

  const staging = useSyncExternalStore(
    subscribeStagingFollowUps,
    readStagingFollowUps,
    readStagingFollowUps,
  );

  const entries = useSyncExternalStore(
    subscribeSendOutbox,
    readSendOutboxSnapshot,
    readSendOutboxSnapshot,
  );

  const turnStartSubmissionIds = useSyncExternalStore(
    subscribeTurnStartSubmissions,
    readTurnStartSubmissions,
    readTurnStartSubmissions,
  );

  const delivery = useMemo(
    () =>
      projectThreadDelivery(
        threadId,
        status,
        staging,
        entries,
        queue,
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

  return { ...delivery, queue, loaded: raw !== undefined };
}
