import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { threadStartMachinesQueryKey } from "./query-keys";
import {
  beginMoveThreadStartTransaction,
  invalidateThreadStartMachinesQuery,
  rollbackMoveThreadStartTransaction,
} from "../cache-owners/thread-state-cache-owner";

export interface ThreadStartMoveRequest {
  threadId: string;
  hostId: string;
  expectedHostId: string;
}

export function useThreadStartMachines(threadId: string, enabled: boolean) {
  return useQuery({
    queryKey: threadStartMachinesQueryKey(threadId),
    queryFn: () => sdk.threads.experimental_listStartMachines({ threadId }),
    enabled,
    staleTime: 30_000,
  });
}

export function useMoveThreadStart() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (request: ThreadStartMoveRequest) =>
      sdk.threads.experimental_moveStart(request),
    onMutate: (request) =>
      beginMoveThreadStartTransaction({
        hostId: request.hostId,
        queryClient,
        threadId: request.threadId,
      }),
    onError: (_error, _request, transaction) =>
      rollbackMoveThreadStartTransaction({ queryClient, transaction }),
    onSuccess: (result, _request, transaction) => {
      if (result.kind === "refused") {
        rollbackMoveThreadStartTransaction({ queryClient, transaction });
      }
    },
    onSettled: (_result, _error, request) => {
      invalidateThreadStartMachinesQuery({
        queryClient,
        threadId: request.threadId,
      });
    },
  });
}
