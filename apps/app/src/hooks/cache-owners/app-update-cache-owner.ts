import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import type { QueryClientArg } from "../cache-effect-types";
import { systemAppUpdateQueryKey } from "../queries/query-keys";
import {
  patchCachedQueryData,
  setQueryDataOverInFlightFetch,
} from "./cache-effect-utils";

interface HydrateAppUpdateStatusArgs extends QueryClientArg {
  status: SystemAppUpdateStatus;
}

export function hydrateAppUpdateStatus({
  queryClient,
  status,
}: HydrateAppUpdateStatusArgs): void {
  setQueryDataOverInFlightFetch<SystemAppUpdateStatus>(
    queryClient,
    systemAppUpdateQueryKey(),
    status,
  );
}

export function invalidateAppUpdateStatus({
  queryClient,
}: QueryClientArg): void {
  void queryClient.invalidateQueries({ queryKey: systemAppUpdateQueryKey() });
}

export function beginAppUpdateAcknowledgement({
  queryClient,
  id,
}: QueryClientArg & { id: string }) {
  const key = systemAppUpdateQueryKey();
  const status = queryClient.getQueryData<SystemAppUpdateStatus>(key);
  const lastResult = status?.lastResult;

  if (!lastResult || lastResult.id !== id || lastResult.acknowledged) return;

  void queryClient.cancelQueries(
    { queryKey: key, exact: true },
    { revert: false },
  );
  patchCachedQueryData<SystemAppUpdateStatus>(queryClient, key, {
    ...status,
    lastResult: { ...lastResult, acknowledged: true },
  });

  const predicted =
    queryClient.getQueryData<SystemAppUpdateStatus>(key)?.lastResult;

  return () => {
    const current = queryClient.getQueryData<SystemAppUpdateStatus>(key);

    if (!current || current.lastResult !== predicted) return;
    patchCachedQueryData(queryClient, key, { ...current, lastResult });
  };
}

export function settleAppUpdateAcknowledgement({
  queryClient,
  status,
  id,
}: HydrateAppUpdateStatusArgs & { id: string }) {
  const key = systemAppUpdateQueryKey();
  const current = queryClient.getQueryData<SystemAppUpdateStatus>(key);

  if (!current) {
    hydrateAppUpdateStatus({ queryClient, status });

    return;
  }

  if (current.lastResult?.id !== id) return;
  patchCachedQueryData(queryClient, key, {
    ...current,
    lastResult: status.lastResult,
  });
}
