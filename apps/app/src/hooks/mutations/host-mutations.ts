import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  Host,
  HostAvailability,
  HostSharing,
  HostSharingAudience,
  PermissionMode,
} from "@omnyo/domain";
import { apiClient } from "@/lib/api-server";
import { request } from "@/lib/api";
import { asHttpError } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";
import {
  applyHostSharingResult,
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

interface SetHostExecutionEnabledRequest {
  hostId: string;
  executionEnabled: boolean;
}

export function useSetHostExecutionEnabled() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: ({
      hostId,
      executionEnabled,
    }: SetHostExecutionEnabledRequest) =>
      sdk.hosts.setExecutionEnabled({ hostId, executionEnabled }),
    onMutate: ({ hostId, executionEnabled }) =>
      beginHostUpdateTransaction({
        queryClient,
        hostId,
        patch: { executionEnabled },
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

export interface UpdateHostSharingRequest {
  hostId: string;
  audience: HostSharingAudience;
  allowedUserIds: string[];
  sandboxed: boolean;
}

export type HostSharingSavePhase = "idle" | "saving" | "checking";

export function hostSharingMatches(
  sharing: HostSharing | undefined,
  target: Pick<HostSharing, "audience" | "allowedUserIds">,
): boolean {
  if (sharing === undefined || sharing.audience !== target.audience)
    return false;

  if (target.audience !== "restricted") return true;

  const current = new Set(sharing.allowedUserIds);

  return (
    current.size === new Set(target.allowedUserIds).size &&
    target.allowedUserIds.every((userId) => current.has(userId))
  );
}

/**
 * Saves who may run chats on a machine. The change shows at once and rolls
 * back when the server refuses it. A request that ends without an answer may
 * still have been applied, so the hook reads the machine back ("checking")
 * and only reports a failure when the saved state differs from the request.
 */
export function useUpdateHostSharing() {
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(0);

  const mutation = useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: async ({
      hostId,
      audience,
      allowedUserIds,
    }: UpdateHostSharingRequest): Promise<HostSharing | undefined> => {
      try {
        const host = await request<Host>(
          apiClient.hosts[":id"].sharing.$patch({
            param: { id: hostId },
            json: { audience, allowedUserIds },
          }),
        );

        return host.sharing;
      } catch (error) {
        if (asHttpError(error) !== null) throw error;
        setChecking((count) => count + 1);

        try {
          const saved = await sdk.hosts.get({ hostId }).catch(() => null);

          if (
            saved === null ||
            !hostSharingMatches(saved.sharing, { audience, allowedUserIds })
          )
            throw error;

          return saved.sharing;
        } finally {
          setChecking((count) => count - 1);
        }
      }
    },
    onMutate: ({ hostId, audience, allowedUserIds, sandboxed }) =>
      beginHostUpdateTransaction({
        queryClient,
        hostId,
        patch: {
          sharing: {
            sandboxed,
            audience,
            allowedUserIds: audience === "restricted" ? allowedUserIds : [],
          },
        },
      }),
    onError: (_error, _variables, transaction) => {
      rollbackHostUpdateTransaction({ queryClient, transaction });
      invalidateHostListQueries({ queryClient });
    },
    onSuccess: (sharing, { hostId }) => {
      if (sharing !== undefined)
        applyHostSharingResult({ hostId, sharing, queryClient });
      invalidateHostListQueries({ queryClient });
    },
  });

  const phase: HostSharingSavePhase =
    checking > 0 ? "checking" : mutation.isPending ? "saving" : "idle";

  return { ...mutation, phase };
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
