import { useCallback, useMemo, useState } from "react";
import { experimental_useInboxSnapshot, useSdk } from "@omnyo/plugin-sdk/app";
import { predictRetryAll, type InboxActRequest, type InboxSnapshot } from "./inbox.ts";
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
  retryAll: (targetThreadIds: readonly string[]) => Promise<InboxOutcome>;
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

  const continueChat = useCallback(
    async (threadId: string) => {
      if (sdk.threads.experimental_continue === undefined) {
        await sdk.threads.retry({ threadId });

        return;
      }

      const response = await sdk.threads.experimental_continue({ threadId, now: true });

      if (response.outcome === "blocked") {
        throw new Error(response.message ?? "Could not continue this chat.");
      }
    },
    [sdk],
  );

  const retryAll = useCallback(
    async (targetThreadIds: readonly string[]) => {
      const ids = [...new Set(targetThreadIds)];
      const release = preview((current) => predictRetryAll(current, ids));

      try {
        return await inboxOutcome(async () => {
          const failures: PromiseRejectedResult[] = [];

          for (let offset = 0; offset < ids.length; offset += RETRY_ALL_CONCURRENCY) {
            const batch = ids.slice(offset, offset + RETRY_ALL_CONCURRENCY);
            const results = await Promise.allSettled(batch.map(continueChat));

            for (const result of results) {
              if (result.status === "rejected") failures.push(result);
            }
          }

          if (failures.length > 0) {
            if (ids.length === 1) throw failures[0].reason;
            throw new Error(`Could not retry ${failures.length} of ${ids.length} chats.`);
          }

          return { moveId: null, entry: null };
        }, refresh);
      } finally {
        release();
      }
    },
    [continueChat, refresh, preview],
  );

  const retry = useCallback((threadId: string) => retryAll([threadId]), [retryAll]);

  return useMemo(
    () => ({ load, refresh, act, undo, retry, retryAll, preview }),
    [load, refresh, act, undo, retry, retryAll, preview],
  );
}
