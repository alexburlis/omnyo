import { useCallback, useMemo, useState } from "react";
import { experimental_useInboxSnapshot, useSdk } from "@omnyo/plugin-sdk/app";
import {
  predictRetry,
  predictRetryAll,
  type InboxActRequest,
  type InboxSnapshot,
} from "./inbox.ts";
import { inboxLoad, inboxOutcome, type InboxLoad, type InboxOutcome } from "./inbox-store.ts";

export type { InboxLoad, InboxOutcome } from "./inbox-store.ts";

export function useInboxPrefetch(): void {
  experimental_useInboxSnapshot();
}

export type InboxPrediction = (snapshot: InboxSnapshot) => InboxSnapshot;

export interface InboxSource {
  preview: (predict: InboxPrediction) => () => void;
  load: InboxLoad;
  refresh: () => void;
  act: (request: InboxActRequest) => Promise<InboxOutcome>;
  undo: (moveId: string) => Promise<InboxOutcome>;
  retry: (targetThreadId: string) => Promise<InboxOutcome>;
  retryAll: (targetThreadIds?: readonly string[]) => Promise<InboxOutcome>;
}

const RETRY_ALL_CONCURRENCY = 6;

export function useInbox(): InboxSource {
  const sdk = useSdk();
  const { snapshot, status, stale, refresh } = experimental_useInboxSnapshot();
  const [predictions, setPredictions] = useState<InboxPrediction[]>([]);

  const preview = useCallback((predict: InboxPrediction) => {
    setPredictions((current) => [...current, predict]);

    return () => setPredictions((current) => current.filter((item) => item !== predict));
  }, []);

  const load = useMemo(
    () =>
      inboxLoad({
        snapshot:
          snapshot === null ? null : predictions.reduce((value, item) => item(value), snapshot),
        status,
        stale,
      }),
    [snapshot, status, stale, predictions],
  );

  const act = useCallback(
    (request: InboxActRequest) =>
      inboxOutcome(() => sdk.experimental_inbox.act({ request }), refresh),
    [sdk, refresh],
  );

  const undo = useCallback(
    (moveId: string) => inboxOutcome(() => sdk.experimental_inbox.undo({ moveId }), refresh),
    [sdk, refresh],
  );

  const retry = useCallback(
    async (targetThreadId: string) => {
      const release = preview((current) => predictRetry(current, targetThreadId));

      try {
        return await inboxOutcome(async () => {
          const continueThread: typeof sdk.threads.experimental_continue | undefined =
            sdk.threads.experimental_continue;

          if (continueThread !== undefined) {
            const response = await continueThread({
              threadId: targetThreadId,
              now: true,
            });

            if (response.outcome === "blocked") {
              throw new Error(response.message ?? "Could not continue this chat.");
            }
          } else {
            await sdk.threads.retry({ threadId: targetThreadId });
          }

          return { moveId: null, entry: null };
        }, refresh);
      } finally {
        release();
      }
    },
    [sdk, refresh, preview],
  );

  const retryAll = useCallback(
    async (targetThreadIds?: readonly string[]) => {
      const release = preview((current) => predictRetryAll(current, targetThreadIds));

      try {
        return await inboxOutcome(async () => {
          const continueThread: typeof sdk.threads.experimental_continue | undefined =
            sdk.threads.experimental_continue;

          const continueAllThreads: typeof sdk.threads.experimental_continueAll | undefined =
            sdk.threads.experimental_continueAll;

          if (targetThreadIds === undefined && continueAllThreads !== undefined) {
            const response = await continueAllThreads();

            if (
              response.results.length > 0 &&
              response.results.every((result) => result.outcome === "blocked")
            ) {
              throw new Error(
                response.results.find((result) => result.message)?.message ??
                  "Could not continue failed chats.",
              );
            }
          } else if (targetThreadIds !== undefined && continueThread !== undefined) {
            type ContinueResult = Awaited<ReturnType<typeof sdk.threads.experimental_continue>>;

            const outcomes: Array<PromiseSettledResult<ContinueResult>> = [];

            for (let offset = 0; offset < targetThreadIds.length; offset += RETRY_ALL_CONCURRENCY) {
              const batch = targetThreadIds.slice(offset, offset + RETRY_ALL_CONCURRENCY);

              outcomes.push(
                ...(await Promise.allSettled(
                  batch.map((threadId) => continueThread({ threadId, now: true })),
                )),
              );
            }

            if (
              targetThreadIds.length > 0 &&
              outcomes.every(
                (entry) => entry.status === "rejected" || entry.value.outcome === "blocked",
              )
            ) {
              const rejected = outcomes.find(
                (entry): entry is PromiseRejectedResult => entry.status === "rejected",
              );

              const blocked = outcomes.find(
                (entry): entry is PromiseFulfilledResult<ContinueResult> =>
                  entry.status === "fulfilled" && Boolean(entry.value.message),
              );

              throw new Error(
                blocked?.value.message ??
                  (rejected?.reason instanceof Error
                    ? rejected.reason.message
                    : "Could not continue failed chats."),
              );
            }
          } else if (targetThreadIds !== undefined) {
            await Promise.allSettled(
              targetThreadIds.map((threadId) => sdk.threads.retry({ threadId })),
            );
          }

          return { moveId: null, entry: null };
        }, refresh);
      } finally {
        release();
      }
    },
    [sdk, refresh, preview],
  );

  return useMemo(
    () => ({ load, refresh, act, undo, retry, retryAll, preview }),
    [load, refresh, act, undo, retry, retryAll, preview],
  );
}
