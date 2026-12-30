import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { machineAccessStateSchema } from "@omnyo/server-contract";
import { request, requestOptions } from "@/lib/api";
import { apiClient } from "@/lib/api-server";
import { useDocumentVisible } from "@/lib/document-visibility";

import { machineAccessQueryKeyPrefix } from "@/hooks/queries/query-keys";

const accessKey = machineAccessQueryKeyPrefix();

export function useMachineAccess(
  ownerId: string | null,
  view: "pending" | "settings" | "recent",
) {
  const visible = useDocumentVisible();

  return useQuery({
    queryKey: [...accessKey, ownerId, view === "recent" ? "settings" : view],
    enabled: visible && ownerId !== null,
    staleTime: 15_000,
    gcTime: 5 * 60_000,
    retry: false,

    refetchInterval: view === "recent" ? false : 15_000,
    queryFn: async ({ signal }) =>
      machineAccessStateSchema.parse(
        await request<unknown>(
          apiClient["machine-access"].$get(
            { query: view === "pending" ? { pending: "true" } : {} },
            requestOptions(
              AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            ),
          ),
        ),
      ),
  });
}

type AccessApi = (typeof apiClient)["machine-access"];

type ActionKind =
  | "decide"
  | "authorize"
  | "automatic"
  | "cross-project"
  | "revoke";

type Action = {
  [K in ActionKind]: {
    kind: K;
    json: Parameters<AccessApi[K]["$post"]>[0]["json"];
  };
}[ActionKind];

function submitAction(action: Action) {
  const api = apiClient["machine-access"];
  const options = requestOptions(AbortSignal.timeout(15_000));

  switch (action.kind) {
    case "decide":
      return request(api.decide.$post({ json: action.json }, options));
    case "automatic":
      return request(api.automatic.$post({ json: action.json }, options));
    case "cross-project":
      return request(
        api["cross-project"].$post({ json: action.json }, options),
      );
    case "authorize":
      return request(api.authorize.$post({ json: action.json }, options));
    case "revoke":
      return request(api.revoke.$post({ json: action.json }, options));
  }
}

export function useMachineAccessAction(id: string) {
  const client = useQueryClient();
  const mutationKey = [...accessKey, id];
  const pending = useIsMutating({ mutationKey }) > 0;

  const action = useMutation({
    mutationKey,
    mutationFn: submitAction,
    retry: false,
    networkMode: "always",
    meta: { showErrorToast: false },
    onSettled: () => client.invalidateQueries({ queryKey: accessKey }),
  });

  return { pending, submit: action.mutate, failed: action.isError };
}
