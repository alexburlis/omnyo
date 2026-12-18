import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  SystemAppUpdateAcknowledgeRequest,
  SystemAppUpdateApplyRequest,
} from "@omnyo/server-contract";
import { runningThreadCountFromError } from "@/components/app-update/app-update-presentation";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { sdk } from "@/lib/sdk";
import {
  beginAppUpdateAcknowledgement,
  hydrateAppUpdateStatus,
  settleAppUpdateAcknowledgement,
} from "../cache-owners/app-update-cache-owner";

const APPLY_APP_UPDATE_ERROR_MESSAGE = "Couldn't start the Omnyo update.";

export function useApplyAppUpdate() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (args: SystemAppUpdateApplyRequest) =>
      sdk.system.applyAppUpdate(args),
    onError: (error) => {
      if (runningThreadCountFromError(error) === null) {
        showMutationErrorToast({
          error,
          fallbackMessage: APPLY_APP_UPDATE_ERROR_MESSAGE,
        });
      }
    },
    onSuccess: (status) => {
      hydrateAppUpdateStatus({ queryClient, status });
    },
  });
}

export function useCancelAppUpdate() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { errorMessage: "Couldn't cancel the Omnyo update." },
    mutationFn: () => sdk.system.cancelAppUpdate(),
    onSuccess: (status) => {
      hydrateAppUpdateStatus({ queryClient, status });
    },
  });
}

export function useAcknowledgeAppUpdate() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (args: SystemAppUpdateAcknowledgeRequest) =>
      sdk.system.acknowledgeAppUpdate(args),
    onMutate: ({ id }) => beginAppUpdateAcknowledgement({ queryClient, id }),
    onError: (_error, _request, rollback) => {
      rollback?.();
    },
    onSuccess: (status, { id }) => {
      settleAppUpdateAcknowledgement({ queryClient, status, id });
    },
  });
}
