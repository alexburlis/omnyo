import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Host, HostAvailability, PermissionMode } from "@omnyo/domain";
import { apiClient } from "@/lib/api-server";
import { request } from "@/lib/api";
import { sdk } from "@/lib/sdk";
import {
  applyHostUpdateResult,
  beginHostRemoveTransaction,
  beginHostRenameTransaction,
  beginHostUpdateTransaction,
  rollbackHostRemoveTransaction,
  rollbackHostRenameTransaction,
  rollbackHostUpdateTransaction,
} from "../cache-owners/host-cache-owner";
import { invalidateHostListQueries } from "../cache-owners/mutation-cache-effects";

interface RenameHostRequest {
  hostId: string;
  name: string;
}

export function useRenameHost() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Couldn't rename the machine.",
    },
    mutationFn: ({ hostId, name }: RenameHostRequest) =>
      sdk.hosts.update({ hostId, name }),
    onMutate: ({ hostId, name }) =>
      beginHostRenameTransaction({ queryClient, hostId, name }),
    onError: (_error, _variables, transaction) => {
      rollbackHostRenameTransaction({ queryClient, transaction });
    },
    onSuccess: (host) => {
      applyHostUpdateResult({ host, queryClient });
      invalidateHostListQueries({ queryClient });
    },
  });
}

export function useRemoveHost() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Couldn't remove the machine.",
    },
    mutationFn: async (hostId: string) => {
      await sdk.hosts.delete({ hostId });
    },
    onMutate: (hostId) => beginHostRemoveTransaction({ queryClient, hostId }),
    onError: (_error, _hostId, transaction) => {
      rollbackHostRemoveTransaction({ queryClient, transaction });
    },
    onSuccess: () => {
      invalidateHostListQueries({ queryClient });
    },
  });
}

interface UpdateHostPermissionCeilingRequest {
  hostId: string;
  maxPermissionMode: PermissionMode;
}

export function useUpdateHostPermissionCeiling() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: ({
      hostId,
      maxPermissionMode,
    }: UpdateHostPermissionCeilingRequest) =>
      request<Host>(
        apiClient.hosts[":id"]["permission-ceiling"].$patch({
          param: { id: hostId },
          json: { maxPermissionMode },
        }),
      ),
    onMutate: ({ hostId, maxPermissionMode }) =>
      beginHostUpdateTransaction({
        queryClient,
        hostId,
        patch: { maxPermissionMode },
      }),
    onError: (_error, _variables, transaction) => {
      rollbackHostUpdateTransaction({ queryClient, transaction });
    },
    onSuccess: (host) => {
      applyHostUpdateResult({ host, queryClient });
      invalidateHostListQueries({ queryClient });
    },
  });
}

interface SetHostAvailabilityRequest {
  hostId: string;
  availability: HostAvailability;
}

export function useSetHostAvailability() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: ({ hostId, availability }: SetHostAvailabilityRequest) =>
      sdk.hosts.experimental_setAvailability({ hostId, availability }),
    onMutate: ({ hostId, availability }) =>
      beginHostUpdateTransaction({
        queryClient,
        hostId,
        patch: { availability },
      }),
    onError: (_error, _variables, transaction) => {
      rollbackHostUpdateTransaction({ queryClient, transaction });
    },
    onSuccess: (host) => {
      applyHostUpdateResult({ host, queryClient });
      invalidateHostListQueries({ queryClient });
    },
  });
}

export function useRetryHostUpdate() {
  return useMutation({
    mutationFn: (hostId: string) => sdk.hosts.retryUpdate({ hostId }),
  });
}

function useHostLifecycleMutation<Result>(
  mutationFn: (hostId: string) => Promise<Result>,
  options?: { showErrorToast?: boolean },
) {
  const queryClient = useQueryClient();

  return useMutation({
    ...(options?.showErrorToast === false
      ? { meta: { showErrorToast: false } }
      : {}),
    mutationFn,
    onSuccess: () => {
      invalidateHostListQueries({ queryClient });
    },
  });
}

export function useSuspendHost() {
  return useHostLifecycleMutation((hostId) =>
    sdk.hosts.experimental_suspend({ hostId }),
  );
}

export function useResumeHost(options?: { showErrorToast?: boolean }) {
  return useHostLifecycleMutation(
    (hostId) => sdk.hosts.experimental_resume({ hostId }),
    options,
  );
}

export function useRetryHostCleanup() {
  return useHostLifecycleMutation((hostId) =>
    sdk.hosts.experimental_retryCleanup({ hostId }),
  );
}

export function useReconnectHost() {
  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: (hostId: string) =>
      sdk.hosts.experimental_reconnect({ hostId }),
  });
}
