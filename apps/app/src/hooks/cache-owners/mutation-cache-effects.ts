import {
  hostsQueryKey,
  projectPathsQueryKeyPrefix,
  sidebarNavigationQueryKey,
  threadQueuedMessagesQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadSearchQueryKeyPrefix,
  threadsQueryKey,
  threadStorageFilePreviewQueryKeyPrefix,
  threadStorageFilesForThreadQueryKeyPrefix,
  threadStorageLocationQueryKey,
  threadStoragePathsForThreadQueryKeyPrefix,
  threadTimelineQueryKeyPrefix,
  threadTimelineTurnSummaryDetailsQueryKeyPrefix,
  threadPendingInteractionsQueryKey,
} from "../queries/query-keys";
import { threadDefaultExecutionOptionsQueryKey } from "../queries/thread-default-execution-options-query";
import type { PendingInteraction } from "@omnyo/domain";
import type { ThreadPendingInteractionsResponse } from "@omnyo/server-contract";
import type {
  ProjectArg,
  QueryClientArg,
  ThreadArg,
} from "../cache-effect-types";
import { invalidateQueryKeys } from "./cache-effect-utils";
import { isPagedThreadListQueryKey } from "./query-cache";
import {
  getProjectListInvalidationQueryKeys,
  getProjectPromptHistoryInvalidationQueryKeys,
  getProjectSourceDependentInvalidationQueryKeys,
  resetProjectCommandCatalogQueries,
  getThreadDetailInvalidationQueryKeys,
  getThreadListInvalidationQueryKeys,
  getThreadPendingInteractionInvalidationQueryKeys,
  getThreadPromptHistoryInvalidationQueryKeys,
  getThreadQueueContentInvalidationQueryKeys,
  getThreadTimelineInvalidationQueryKeys,
} from "./cache-invalidation-groups";
import { forgetThreadOpenCache } from "./thread-open-cache-owner";

interface ProjectSourceInvalidationArg extends QueryClientArg {
  projectId: string | undefined;
}

export function invalidateHostListQueries({
  queryClient,
}: QueryClientArg): void {
  queryClient.invalidateQueries({ queryKey: hostsQueryKey() });
}

export function invalidateProjectListQueries({
  queryClient,
}: QueryClientArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: getProjectListInvalidationQueryKeys(),
  });
}

function invalidateNonPagedThreadListQueries(
  queryClient: QueryClientArg["queryClient"],
): void {
  queryClient.invalidateQueries({
    queryKey: threadsQueryKey(),
    predicate: (query) => !isPagedThreadListQueryKey(query.queryKey),
  });
  queryClient.invalidateQueries({ queryKey: sidebarNavigationQueryKey() });
  queryClient.invalidateQueries({ queryKey: threadSearchQueryKeyPrefix() });
}

export function invalidateProjectUpdateQueries({
  projectId,
  queryClient,
}: ProjectArg): void {
  invalidateProjectListQueries({ queryClient });
  queryClient.invalidateQueries({
    queryKey: projectPathsQueryKeyPrefix(projectId),
  });
  queryClient.invalidateQueries({
    queryKey: threadsQueryKey(),
    predicate: (query) => !isPagedThreadListQueryKey(query.queryKey),
  });
}

export function invalidateProjectDeleteQueries({
  queryClient,
}: QueryClientArg): void {
  invalidateProjectListQueries({ queryClient });
  queryClient.invalidateQueries({ queryKey: threadsQueryKey() });
}

export function invalidateProjectSourceQueries({
  projectId,
  queryClient,
}: ProjectSourceInvalidationArg): void {
  resetProjectCommandCatalogQueries({ projectId, queryClient });
  invalidateQueryKeys({
    queryClient,
    queryKeys: getProjectSourceDependentInvalidationQueryKeys({ projectId }),
  });
}

export function refetchThreadListsAfterComposerThreadCreate({
  queryClient,
}: QueryClientArg): void {
  void queryClient.refetchQueries({
    queryKey: threadsQueryKey(),
    predicate: (query) => !isPagedThreadListQueryKey(query.queryKey),
    type: "active",
  });
  void queryClient.refetchQueries({
    queryKey: sidebarNavigationQueryKey(),
    type: "active",
  });
  void queryClient.refetchQueries({
    queryKey: threadSearchQueryKeyPrefix(),
    type: "active",
  });
}

export function invalidateThreadListQueries({
  queryClient,
}: QueryClientArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: getThreadListInvalidationQueryKeys({
      projectId: undefined,
      queryClient,
    }),
  });
}

export function invalidateThreadListMembershipQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadDetailInvalidationQueryKeys({ threadId }),
      ...getThreadListInvalidationQueryKeys({
        projectId: undefined,
        queryClient,
      }),
    ],
  });
}

export function invalidateProjectPromptHistoryQueries({
  projectId,
  queryClient,
}: ProjectArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: getProjectPromptHistoryInvalidationQueryKeys({ projectId }),
  });
}

export function invalidateThreadDeleteQueries({
  queryClient,
}: QueryClientArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getProjectListInvalidationQueryKeys(),
      ...getProjectPromptHistoryInvalidationQueryKeys({
        projectId: undefined,
      }),
      threadsQueryKey(),
    ],
  });
}

export function invalidateThreadQueueQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadDetailInvalidationQueryKeys({ threadId }),
      ...getThreadQueueContentInvalidationQueryKeys({ threadId }),
    ],
  });
}

export function invalidateThreadQueuedMessageSendQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateThreadQueueQueries({ queryClient, threadId });
  invalidateQueryKeys({
    queryClient,
    queryKeys: [...getThreadTimelineInvalidationQueryKeys({ threadId })],
  });
  invalidateNonPagedThreadListQueries(queryClient);
}

export function markThreadAcceptedMessageQueriesStale({
  queryClient,
  threadId,
}: ThreadArg): void {
  queryClient.invalidateQueries({
    queryKey: threadDefaultExecutionOptionsQueryKey(threadId),
    refetchType: "none",
  });
}

export function invalidateThreadAcceptedMessageQueriesWithoutRealtime({
  queryClient,
  threadId,
}: ThreadArg): void {
  markThreadAcceptedMessageQueriesStale({ queryClient, threadId });
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadDetailInvalidationQueryKeys({ threadId }),
      ...getThreadTimelineInvalidationQueryKeys({ threadId }),
    ],
  });
  invalidateNonPagedThreadListQueries(queryClient);
}

export function invalidateThreadQueuedMessageListQuery({
  queryClient,
  threadId,
}: ThreadArg): void {
  queryClient.invalidateQueries({
    queryKey: threadQueuedMessagesQueryKey(threadId),
  });
}

export function invalidateThreadHistoryRewriteQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateThreadAcceptedMessageQueriesWithoutRealtime({
    queryClient,
    threadId,
  });
  queryClient.invalidateQueries({ queryKey: threadSearchQueryKeyPrefix() });
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadPromptHistoryInvalidationQueryKeys({ threadId }),
      ...getProjectPromptHistoryInvalidationQueryKeys({
        projectId: undefined,
      }),
    ],
  });
}

export function invalidateThreadBannerQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadDetailInvalidationQueryKeys({ threadId }),
      ...getThreadTimelineInvalidationQueryKeys({ threadId }),
    ],
  });
  invalidateNonPagedThreadListQueries(queryClient);
}

export function applyResolvedThreadPendingInteraction({
  interaction,
  queryClient,
}: QueryClientArg & { interaction: PendingInteraction }): void {
  queryClient.setQueryData<ThreadPendingInteractionsResponse>(
    threadPendingInteractionsQueryKey(interaction.threadId),
    (current) =>
      current?.flatMap((entry) => {
        if (entry.id !== interaction.id) return [entry];

        return interaction.status === "pending" ||
          interaction.status === "resolving"
          ? [interaction]
          : [];
      }),
  );
}

export function invalidateThreadPendingInteractionResolutionQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...getThreadPendingInteractionInvalidationQueryKeys({ threadId }),
      ...getThreadTimelineInvalidationQueryKeys({ threadId }),
      ...getThreadDetailInvalidationQueryKeys({ threadId }),
    ],
  });
  invalidateNonPagedThreadListQueries(queryClient);
}

export function removeThreadScopedQueries({
  queryClient,
  threadId,
}: ThreadArg): void {
  forgetThreadOpenCache(queryClient, threadId);
  queryClient.removeQueries({ queryKey: threadQueryKey(threadId) });
  queryClient.removeQueries({
    queryKey: threadTimelineQueryKeyPrefix(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadTimelineTurnSummaryDetailsQueryKeyPrefix(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadDefaultExecutionOptionsQueryKey(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadQueuedMessagesQueryKey(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadPromptHistoryQueryKey(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadStorageFilesForThreadQueryKeyPrefix(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadStorageLocationQueryKey(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadStoragePathsForThreadQueryKeyPrefix(threadId),
  });
  queryClient.removeQueries({
    queryKey: threadStorageFilePreviewQueryKeyPrefix(threadId),
  });
}
