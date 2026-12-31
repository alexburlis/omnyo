import type { IdleMoveRequest } from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sdk, OmnyoHttpError } from "@/lib/sdk";
import { threadStartMachinesQueryKey } from "./query-keys";
import {
  beginMoveThreadStartTransaction,
  invalidateThreadMetadataBatch,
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

export function useMachineMoves(threadId: string) {
  return useQuery({
    queryKey: [...threadStartMachinesQueryKey(threadId), "history"] as const,
    queryFn: ({ signal }) =>
      sdk.threads.experimental_listMachineMoves({ threadId, signal }),
    retry: false,
    staleTime: 0,
  });
}

export function useIdleMachines(threadId: string) {
  return useQuery({
    queryKey: [...threadStartMachinesQueryKey(threadId), "idle"] as const,
    queryFn: ({ signal }) =>
      sdk.threads.experimental_listIdleMachines({ threadId, signal }),
    refetchInterval: (query) => (query.state.data?.activeMoveId ? 2000 : false),
    retry: false,
    staleTime: 0,
  });
}

export function useIdleMove(threadId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: async (request: IdleMoveRequest) => {
      try {
        return await sdk.threads.experimental_moveIdle({
          threadId,
          ...request,
        });
      } catch (error) {
        if (
          request.kind !== "move" ||
          (error instanceof OmnyoHttpError &&
            error.status < 500 &&
            error.status !== 408)
        )
          throw error;

        return sdk.threads.experimental_moveIdle({
          threadId,
          kind: "status",
          moveId: request.moveId,
        });
      }
    },
    onError: (error) =>
      appToast.error(
        error instanceof OmnyoHttpError && error.status === 409
          ? error.message.replace(/^HTTP 409: /, "")
          : "Couldn’t confirm the move. Check the current machine before retrying.",
      ),
    onSuccess: (result) => {
      if (result.kind === "moved")
        appToast.success(
          "Chat moved. It will stay idle until your next message.",
        );

      if (result.kind === "failed")
        appToast.error(result.message ?? "Move failed.");
    },
    onSettled: () => {
      invalidateThreadStartMachinesQuery({ queryClient, threadId });
      invalidateThreadMetadataBatch({ queryClient, threadIds: [threadId] });
    },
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
    onError: (_error, _request, transaction) => {
      rollbackMoveThreadStartTransaction({ queryClient, transaction });
      appToast.error("Couldn't move this chat. Try again.");
    },
    onSuccess: (result, _request, transaction) => {
      if (result.kind === "refused") {
        appToast.error(result.message);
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
