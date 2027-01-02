import {
  hashKey,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import {
  isUserQuestionPendingInteraction,
  isUserQuestionPendingInteractionResolution,
  type PendingInteraction,
} from "@omnyo/domain";
import type { ResolvePendingInteractionRequest } from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import {
  reconcileAnswer,
  UNCONFIRMED_LINKED_ANSWER,
  type LinkedSource,
} from "./question-delivery";
import { appToast } from "@/components/ui/app-toast";
import { refreshThreadAttentionCache } from "../cache-owners/thread-attention-cache-owner";
import { isHostDisconnectedError } from "@/lib/lifecycle-errors";
import { useEnvironment } from "../queries/environment-queries";
import { useHosts } from "../queries/host-queries";
import { useThread } from "../queries/thread-queries";
import {
  applyResolvedThreadPendingInteraction,
  invalidateThreadPendingInteractionResolutionQueries,
} from "../cache-owners/mutation-cache-effects";
import { beginResolvedThreadInteractionTransaction } from "../cache-owners/thread-answer-cache-owner";

interface ResolveThreadPendingInteractionMutationRequest {
  threadId: string;
  interactionId: string;
  resolution: ResolvePendingInteractionRequest;
  linked?: LinkedSource;
}

async function resolveInteraction({
  threadId,
  interactionId,
  resolution,
  linked,
}: ResolveThreadPendingInteractionMutationRequest): Promise<PendingInteraction> {
  const target = { threadId, interactionId };

  if (!isUserQuestionPendingInteractionResolution(resolution)) {
    if (linked) throw new Error("This question is no longer available.");

    return sdk.threads.interactions.resolve({ ...target, resolution });
  }

  const matches = (entry: PendingInteraction) =>
    entry.threadId === threadId &&
    entry.id === interactionId &&
    isUserQuestionPendingInteraction(entry) &&
    (entry.status === "resolved" || entry.status === "resolving") &&
    hashKey([entry.resolution]) === hashKey([resolution]);

  try {
    if (linked) {
      const reply = await sdk.experimental_attention.answerLinked({
        threadId,
        command: {
          kind: "provider",
          sourceThreadId: linked.sourceThreadId,
          requestId: linked.requestId,
          interactionId,
          resolution,
        },
      });

      if (reply.kind === "provider" && matches(reply.interaction))
        return reply.interaction;
    } else {
      const interaction = await sdk.threads.interactions.resolve({
        ...target,
        resolution,
      });

      if (matches(interaction)) return interaction;
    }

    throw new Error("This answer could not be confirmed.");
  } catch (error) {
    return reconcileAnswer(error, linked, async () => {
      const saved = await sdk.threads.interactions.get(target);

      return matches(saved) ? saved : undefined;
    });
  }
}

function useIsThreadHostConnected(threadId: string): boolean {
  const environmentId = useThread(threadId).data?.environmentId;
  const hostId = useEnvironment(environmentId).data?.hostId;
  const hosts = useHosts({ enabled: hostId !== undefined }).data;

  return (
    hosts?.some((host) => host.id === hostId && host.status === "connected") ??
    false
  );
}

const IDLE_SUBMISSION = { isPending: false, error: null };

export function useResolveThreadPendingInteraction(
  threadId: string,
  interactionId?: string,
) {
  const queryClient = useQueryClient();
  const isHostConnected = useIsThreadHostConnected(threadId);

  const mutationKey = [
    "resolve-thread-pending-interaction",
    threadId,
    interactionId,
  ];

  const submissions = useMutationState({
    filters: { mutationKey, exact: true },
    select: (entry) => ({
      isPending: entry.state.status === "pending",
      error: entry.state.error,
    }),
  });

  const mutation = useMutation({
    mutationKey,
    meta: {
      errorMessage: "Failed to resolve pending interaction.",
      showErrorToast: false,
    },
    mutationFn: resolveInteraction,
    retry: false,
    onMutate: ({ threadId, interactionId, resolution }) =>
      isUserQuestionPendingInteractionResolution(resolution)
        ? undefined
        : beginResolvedThreadInteractionTransaction(queryClient, {
            threadId,
            interactionId,
          }),
    onError: (_error, variables, transaction) => {
      transaction?.rollback();

      if (variables.linked) appToast.error(UNCONFIRMED_LINKED_ANSWER);
      invalidateThreadPendingInteractionResolutionQueries({
        queryClient,
        threadId: variables.threadId,
      });
    },
    onSettled: (_result, _error, variables) => {
      if (isUserQuestionPendingInteractionResolution(variables.resolution))
        refreshThreadAttentionCache(queryClient);
    },
    onSuccess: (interaction, variables, transaction) => {
      applyResolvedThreadPendingInteraction({ interaction, queryClient });
      transaction?.settle(interaction.status);
      invalidateThreadPendingInteractionResolutionQueries({
        queryClient,
        threadId: variables.threadId,
      });

      return interaction;
    },
  });

  const observed =
    mutation.variables === undefined ||
    mutation.variables.interactionId === interactionId
      ? mutation
      : IDLE_SUBMISSION;

  const latestSubmission =
    interactionId === undefined ? mutation : (submissions.at(-1) ?? observed);

  const isStaleHostError =
    isHostConnected && isHostDisconnectedError(latestSubmission.error);

  return {
    ...mutation,
    isPending: latestSubmission.isPending,
    error: isStaleHostError ? null : latestSubmission.error,
  };
}
