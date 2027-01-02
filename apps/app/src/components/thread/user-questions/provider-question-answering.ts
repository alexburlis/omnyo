import type { LinkedSource } from "@/hooks/mutations/question-delivery";
import { useMemo } from "react";
import type { PendingInteractionUserQuestionQuestion } from "@omnyo/domain";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import { useResolveThreadPendingInteraction } from "@/hooks/mutations/thread-interaction-mutations";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { shellHaptic } from "@/lib/native-shell/native-shell";

export interface ProviderQuestionAnswering {
  questions: readonly Question[];
  draftKey: string;
  busy: boolean;
  cancelDisabled: boolean;
  error: string | null;
  submit: (answers: Record<string, QuestionAnswer>) => Promise<void>;
}

export function toProviderFormQuestions(
  questions: readonly PendingInteractionUserQuestionQuestion[],
): Question[] {
  return questions.map((question, index) => ({
    ...question,
    shortLabel: question.shortLabel ?? `Question ${index + 1}`,
    options: question.options ?? [],
  }));
}

export function useProviderQuestionAnswering({
  threadId,
  interactionId,
  questions,
  isResolving,
  linked,
}: {
  threadId: string;
  interactionId: string;
  questions: readonly PendingInteractionUserQuestionQuestion[];
  isResolving: boolean;
  linked?: LinkedSource;
}): ProviderQuestionAnswering {
  const normalizedQuestions = useMemo(
    () => toProviderFormQuestions(questions),
    [questions],
  );

  const resolvePendingInteraction = useResolveThreadPendingInteraction(
    threadId,
    interactionId,
  );

  const busy = resolvePendingInteraction.isPending || isResolving;

  const error = resolvePendingInteraction.error
    ? getMutationErrorMessage({
        error: resolvePendingInteraction.error,
        fallbackMessage: "Check the chat for the latest question.",
        lifecycleOperation: "resolve_interaction",
      })
    : null;

  return {
    questions: normalizedQuestions,
    draftKey: `${threadId}:${interactionId}`,
    busy,
    cancelDisabled: busy,
    error,
    submit: (answers) =>
      resolvePendingInteraction
        .mutateAsync({
          threadId,
          interactionId,
          resolution: { kind: "user_answer", answers },
          ...(linked && { linked }),
        })
        .then(
          () => shellHaptic("success"),
          (cause: unknown) => {
            shellHaptic("error");
            throw cause;
          },
        ),
  };
}
