import { useMemo, useSyncExternalStore } from "react";
import type {
  ThreadQueuedMessage,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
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
import { pendingQueueFollowUps } from "@/lib/send-outbox/timeline-submissions";

export function usePendingQueueFollowUps(
  threadId: string,
  status: ThreadRuntimeDisplayStatus,
  queue: readonly ThreadQueuedMessage[],
): readonly ThreadQueuedMessage[] {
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

  return useMemo(
    () =>
      pendingQueueFollowUps(
        threadId,
        status,
        staging,
        entries,
        queue,
        turnStartSubmissionIds,
      ),
    [threadId, status, staging, entries, queue, turnStartSubmissionIds],
  );
}
