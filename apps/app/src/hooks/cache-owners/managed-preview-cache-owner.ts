import type { QueryClient } from "@tanstack/react-query";
import type { PreviewStatus } from "@omnyo/server-contract";
import {
  managedPreviewStatusQueryKey,
  managedPreviewsQueryKey,
} from "../queries/query-keys";

interface ManagedPreviewStatusCacheArgs {
  queryClient: QueryClient;
  previewId: string | undefined;
}

interface SetManagedPreviewStatusArgs extends ManagedPreviewStatusCacheArgs {
  status: PreviewStatus;
}

interface InvalidateManagedPreviewsArgs extends ManagedPreviewStatusCacheArgs {
  threadId: string;
}

export interface ManagedPreviewRestartTransaction {
  optimisticStatus: PreviewStatus;
  previewId: string;
  previousStatus: PreviewStatus | undefined;
}

export function setManagedPreviewStatus(
  args: SetManagedPreviewStatusArgs,
): void {
  args.queryClient.setQueryData(
    managedPreviewStatusQueryKey(args.previewId),
    args.status,
  );
}

export function beginManagedPreviewRestartTransaction({
  previewId,
  queryClient,
}: ManagedPreviewStatusCacheArgs):
  | ManagedPreviewRestartTransaction
  | undefined {
  if (previewId === undefined) {
    return undefined;
  }

  const queryKey = managedPreviewStatusQueryKey(previewId);
  void queryClient.cancelQueries({ queryKey });

  const previousStatus = queryClient.getQueryData<PreviewStatus>(queryKey);

  const optimisticStatus: PreviewStatus = {
    state: "starting",
    checkedAt: Date.now(),
    detail: null,
    runId: previousStatus?.runId ?? null,
  };

  queryClient.setQueryData(queryKey, optimisticStatus);

  return {
    optimisticStatus,
    previewId,
    previousStatus,
  };
}

export function rollbackManagedPreviewRestartTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: ManagedPreviewRestartTransaction | undefined;
}): void {
  if (transaction === undefined) {
    return;
  }

  const queryKey = managedPreviewStatusQueryKey(transaction.previewId);
  const current = queryClient.getQueryData<PreviewStatus>(queryKey);

  if (
    current?.state !== transaction.optimisticStatus.state ||
    current?.checkedAt !== transaction.optimisticStatus.checkedAt
  ) {
    return;
  }

  if (transaction.previousStatus !== undefined) {
    queryClient.setQueryData(queryKey, transaction.previousStatus);

    return;
  }

  queryClient.removeQueries({ queryKey, exact: true });
}

export function completeManagedPreviewRestartTransaction(
  args: SetManagedPreviewStatusArgs,
): void {
  setManagedPreviewStatus(args);
}

export function invalidateManagedPreviewStatus(
  args: ManagedPreviewStatusCacheArgs,
): Promise<void> {
  return args.queryClient.invalidateQueries({
    queryKey: managedPreviewStatusQueryKey(args.previewId),
  });
}

export function invalidateManagedPreviews(
  args: InvalidateManagedPreviewsArgs,
): void {
  void args.queryClient.invalidateQueries({
    queryKey: managedPreviewsQueryKey(args.threadId),
  });

  if (args.previewId !== undefined) {
    void invalidateManagedPreviewStatus(args);
  }
}
