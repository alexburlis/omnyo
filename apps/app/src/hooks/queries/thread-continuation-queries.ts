import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { wsManager } from "@/lib/ws";
import { useThreadDetailRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import {
  beginContinueThreadTransaction,
  beginContinueThreadsTransaction,
  collectCachedFailedThreadIds,
  invalidateAllThreadContinuations,
  invalidateThreadContinuation,
  rollbackContinueThreadTransaction,
  rollbackContinueThreadsTransaction,
  settleContinueThreadTransaction,
  settleContinueThreadsTransaction,
  threadContinuationQueryKey,
} from "../cache-owners/thread-continuation-cache-owner";

export function useThreadContinuation(threadId: string, enabled: boolean) {
  useThreadDetailRealtimeSubscription(threadId, { enabled });
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;

    const refresh = () => {
      void queryClient.invalidateQueries({
        queryKey: threadContinuationQueryKey(threadId),
      });
    };

    const unsubConnected = wsManager.onConnected(refresh);
    const unsubResumed = wsManager.onResumed(refresh);

    return () => {
      unsubConnected();
      unsubResumed();
    };
  }, [enabled, queryClient, threadId]);

  return useQuery({
    queryKey: threadContinuationQueryKey(threadId),
    queryFn: ({ signal }) =>
      sdk.threads.experimental_continuationState({ threadId, signal }),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

export function useContinueThread() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (
      input: string | { threadId: string; now?: boolean; model?: string },
    ) =>
      sdk.threads.experimental_continue(
        typeof input === "string" ? { threadId: input } : input,
      ),
    onMutate: (input) =>
      beginContinueThreadTransaction(
        queryClient,
        typeof input === "string" ? input : input.threadId,
      ),
    onError: (_error, _threadId, transaction) =>
      rollbackContinueThreadTransaction(queryClient, transaction),
    onSuccess: (result, _threadId, transaction) =>
      settleContinueThreadTransaction(queryClient, transaction, result.outcome),
    onSettled: async (_data, _error, input) => {
      await invalidateThreadContinuation(
        queryClient,
        typeof input === "string" ? input : input.threadId,
      );
    },
  });
}

/**
 * Optimistically continues a batch of failed threads in parallel (or all errored threads when omitted).
 */
export function useContinueAllThreads() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: async (input?: { threadIds?: readonly string[] } | void) => {
      const ids = input?.threadIds;

      if (ids === undefined) {
        return sdk.threads.experimental_continueAll();
      }

      const settled = await Promise.allSettled(
        ids.map((threadId) =>
          sdk.threads.experimental_continue({ threadId, now: true }),
        ),
      );

      return {
        results: settled.map((entry, index) =>
          entry.status === "fulfilled"
            ? entry.value
            : {
                threadId: ids[index]!,
                outcome: "blocked" as const,
                queuedMessageId: null,
                message:
                  entry.reason instanceof Error
                    ? entry.reason.message
                    : "Failed to continue chat.",
              },
        ),
      };
    },
    onMutate: (input) =>
      beginContinueThreadsTransaction(
        queryClient,
        input?.threadIds ?? collectCachedFailedThreadIds(queryClient),
      ),
    onError: (_error, _input, transaction) =>
      rollbackContinueThreadsTransaction(queryClient, transaction),
    onSuccess: (result, _input, transaction) =>
      settleContinueThreadsTransaction(
        queryClient,
        transaction,
        result.results,
      ),
    onSettled: async (_data, _error, input, transaction) => {
      await invalidateAllThreadContinuations(
        queryClient,
        input?.threadIds ?? transaction?.threadIds ?? [],
      );
    },
  });
}
