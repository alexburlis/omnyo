import { useCallback, useLayoutEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Thread } from "@omnyo/domain";
import { sdk } from "@/lib/sdk";
import {
  isThreadForkable,
  type AppCreateThreadRequest,
} from "@omnyo/client-core";
import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import { threadDefaultExecutionOptionsQueryKey } from "@/hooks/queries/query-keys";
import { findCachedProviderInfo } from "@/hooks/queries/system-queries";
import {
  applyCreateThreadResult,
  beginCreateThreadTransaction,
} from "@/hooks/cache-owners/thread-runtime-cache-owner";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { appToast } from "@/components/ui/app-toast";

interface UseForkThreadFromMessageArgs {
  isFocused?: boolean;
  navigateInPane: (thread: ThreadRoutePathArgs) => void;
  sourceThread: Thread | null;
}

interface ForkThreadFromMessageTarget {
  sourceSeqEnd: number;
}

export function useForkThreadFromMessage({
  isFocused = true,
  navigateInPane,
  sourceThread,
}: UseForkThreadFromMessageArgs): (
  target: ForkThreadFromMessageTarget,
) => Promise<void> {
  const queryClient = useQueryClient();

  const forkThread = useMutation({
    meta: {
      errorMessage: "Failed to fork thread.",
      lifecycleOperation: "create_thread",
    },
    mutationFn: (request: AppCreateThreadRequest) =>
      sdk.threads.spawn({
        ...request,
        origin: "app",
        originKind: "fork",
        startedOnBehalfOf: null,
      }),
    onMutate: () => beginCreateThreadTransaction({ queryClient }),
    onSuccess: (thread, request) => {
      applyCreateThreadResult({ queryClient, request, thread });
    },
  });

  const forkThreadRef = useRef(forkThread.mutateAsync);
  const forkInFlightRef = useRef(false);
  const sourceThreadRef = useRef(sourceThread);
  const focusedSource = useRef<string | null>(null);
  useLayoutEffect(() => {
    focusedSource.current = isFocused ? (sourceThread?.id ?? null) : null;

    return () => {
      focusedSource.current = null;
    };
  }, [isFocused, sourceThread?.id]);
  const navigateInPaneRef = useRef(navigateInPane);
  useLayoutEffect(() => {
    forkThreadRef.current = forkThread.mutateAsync;
    sourceThreadRef.current = sourceThread;
    navigateInPaneRef.current = navigateInPane;
  }, [forkThread.mutateAsync, navigateInPane, sourceThread]);

  return useCallback(
    async (target: ForkThreadFromMessageTarget) => {
      const source = sourceThreadRef.current;

      if (
        source === null ||
        !isThreadForkable(
          source,
          findCachedProviderInfo(queryClient, source.providerId)?.capabilities
            .supportsFork ?? false,
        ) ||
        forkInFlightRef.current
      ) {
        return;
      }

      forkInFlightRef.current = true;
      const progressId = appToast.loading("Forking chat…");

      let spawnStarted = false;

      try {
        const queryKey = threadDefaultExecutionOptionsQueryKey(source.id);

        const cachedExecutionOptions =
          queryClient.getQueryData<
            Awaited<ReturnType<typeof sdk.threads.defaultExecutionOptions>>
          >(queryKey);

        const executionOptions =
          cachedExecutionOptions ??
          (await queryClient.fetchQuery({
            queryKey,
            /** A cached null means the server could not resolve the chat settings. */
            staleTime: 0,
            queryFn: ({ signal }) =>
              sdk.threads.defaultExecutionOptions({
                signal,
                threadId: source.id,
              }),
          }));

        if (executionOptions == null || source.environmentId === null) {
          throw new Error("Chat settings are unavailable. Try again.");
        }

        spawnStarted = true;

        const fork = await forkThreadRef.current({
          environment: { type: "reuse", environmentId: source.environmentId },
          input: [],
          model: executionOptions.model,
          originKind: "fork",
          permissionMode: executionOptions.permissionMode,
          pinned: source.pinnedAt !== null,
          projectId: source.projectId,
          providerId: source.providerId,
          reasoningLevel: executionOptions.reasoningLevel,
          sectionId: source.sectionId,
          ...(executionOptions.serviceTier
            ? { serviceTier: executionOptions.serviceTier }
            : {}),
          sourceSeqEnd: target.sourceSeqEnd,
          sourceThreadId: source.id,
          startedOnBehalfOf: null,
        });

        if (focusedSource.current !== source.id) {
          appToast.success("Fork created");

          return;
        }

        navigateInPaneRef.current({
          projectId: fork.projectId,
          threadId: fork.id,
        });
      } catch (error) {
        if (!spawnStarted) {
          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to fork thread.",
            lifecycleOperation: "create_thread",
          });
        }

        return;
      } finally {
        forkInFlightRef.current = false;
        appToast.dismiss(progressId);
      }
    },
    [queryClient],
  );
}
