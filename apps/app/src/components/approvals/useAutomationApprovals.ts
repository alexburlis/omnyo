import { useContext, useEffect } from "react";
import {
  QueryClientContext,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import {
  approval,
  detail,
  type Approval,
} from "omnyo-plugin-automations/script-approval-schema";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { appQueryClient } from "@/lib/app-query-client";
import { OmnyoHttpError, sdk } from "@/lib/sdk";
import { useTeamMe } from "@/lib/team";
import { wsManager } from "@/lib/ws";

const pluginId = "automations";

const requests = z.strictObject({ requests: z.array(approval) });

const approvalsKey = ["automation-approvals"] as const;

const subscriptions = new WeakMap<
  QueryClient,
  { users: number; stop(): void }
>();

function subscribe(client: QueryClient) {
  let shared = subscriptions.get(client);

  if (!shared) {
    const refresh = () =>
      void client.invalidateQueries({ queryKey: approvalsKey });

    const off = wsManager.onPluginSignal((signal) => {
      if (signal.pluginId === pluginId && signal.channel === "automations")
        refresh();
    });

    const machines = wsManager.onChanged((message) => {
      if (message.entity === "host") refresh();
    });

    const reconnect = wsManager.onConnected(refresh);
    shared = {
      users: 0,
      stop() {
        off();
        machines();
        reconnect();
      },
    };
    subscriptions.set(client, shared);
  }

  shared.users++;

  return () => {
    if (--shared.users === 0) {
      shared.stop();
      subscriptions.delete(client);
    }
  };
}

export function useAutomationApprovals() {
  const client = useContext(QueryClientContext);
  const user = useTeamMe().data;
  const owner = user?.role === "owner";
  const plugins = usePluginList({ enabled: owner });

  const enabled =
    !!client &&
    owner &&
    !!plugins.data?.plugins.some(
      (item) =>
        item.id === pluginId && item.enabled && item.status === "running",
    );

  const query = useQuery(
    {
      queryKey: [...approvalsKey, user?.relayUserId ?? user?.userId],
      queryFn: async ({ signal }) => {
        try {
          return await sdk.plugins.callRpc({
            pluginId,
            method: "automation_approvals",
            input: {},
            outputSchema: requests,
            signal,
          });
        } catch (error) {
          if (error instanceof OmnyoHttpError && error.status === 403) {
            return { requests: [] };
          }

          throw error;
        }
      },
      enabled,
      refetchOnWindowFocus: "always",
      refetchOnReconnect: "always",
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: false,
      meta: { showErrorToast: false },
    },
    client ?? appQueryClient,
  );

  useEffect(
    () => (enabled && client ? subscribe(client) : undefined),
    [enabled, client],
  );

  return {
    requests: enabled ? (query.data?.requests ?? []) : [],
    failed: enabled && query.isError,
    retry: query.refetch,
  };
}

export function useScriptDetail(request: Approval, expanded: boolean) {
  return useQuery({
    queryKey: ["approval-script", request.id],
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId,
        method: "automation_approval_detail",
        input: { id: request.id },
        outputSchema: detail,
        signal,
      }),
    gcTime: 0,
    enabled: expanded,
    retry: false,
    meta: { showErrorToast: false },
  });
}

export type Decision = "approve" | "decline" | "revoke";

export function useScriptDecision(request: Approval) {
  const client = useContext(QueryClientContext) ?? appQueryClient;

  return useMutation(
    {
      mutationFn: (action: Decision) =>
        sdk.plugins.callRpc({
          pluginId,
          method: "automation_approval_decide",
          input: { id: request.id, review: request.review, action },
          outputSchema: z.strictObject({ ok: z.literal(true) }),
        }),
      onMutate: () => {
        void client.cancelQueries({ queryKey: approvalsKey });

        const previous = client.getQueriesData<z.infer<typeof requests>>({
          queryKey: approvalsKey,
        });

        client.setQueriesData<z.infer<typeof requests>>(
          { queryKey: approvalsKey },
          (current) =>
            current
              ? {
                  ...current,
                  requests: current.requests.filter(
                    (item) => item.id !== request.id,
                  ),
                }
              : current,
        );

        return { previous };
      },
      onError: (_error, _action, context) => {
        if (!context) return;

        for (const [key, data] of context.previous) {
          client.setQueryData(key, data);
        }
      },
      retry: false,
      gcTime: 0,
      networkMode: "always",
      meta: { showErrorToast: false },
      onSettled: () => client.invalidateQueries({ queryKey: approvalsKey }),
    },
    client,
  );
}
