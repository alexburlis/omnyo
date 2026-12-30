import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  ThreadAttentionSnapshot,
  ThreadQuestion,
  ThreadQuestionAnswer,
} from "@omnyo/domain";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import {
  nativeQuestionSubmissionKey,
  useNativeQuestionSubmission,
} from "@/hooks/queries/native-question-submissions";
import {
  applyThreadQuestionCommandResult,
  threadAttentionQueryKey,
} from "@/hooks/cache-owners/thread-attention-cache-owner";
import {
  isCachedThreadRunning,
  beginResolvedThreadQuestionTransaction,
} from "@/hooks/cache-owners/thread-answer-cache-owner";
import { answerInboxQuestions } from "@/lib/inbox-predictions";
import { predictInboxSnapshot } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { invalidateThreadListQueries } from "@/hooks/cache-owners/mutation-cache-effects";

interface NativeQuestionResolution {
  id: string;
  revision: number;
  answer: ThreadQuestionAnswer | null;
}

export interface NativeQuestionAnswering {
  formQuestions: readonly Question[];
  setKey: string;
  allOptional: boolean;
  askedAt: number;
  draftKey: string;
  cancelLabel: string;
  busy: boolean;
  error: string | null;
  submit: (answers: Record<string, QuestionAnswer>) => Promise<void>;
  cancel: () => Promise<void>;
}

export function toNativeFormQuestions(
  questions: readonly ThreadQuestion[],
): Question[] {
  return questions.map((question) => ({
    id: `${question.id}:${question.revision}`,
    prompt: question.question.prompt,
    shortLabel:
      question.question.shortLabel === "Question"
        ? question.question.prompt
        : question.question.shortLabel,
    multiSelect: question.question.multiSelect,
    allowFreeText: question.question.allowFreeText,
    additiveNotes: question.question.additiveNotes,
    optional: question.question.mode === "optional",
    ...(question.question.context === null
      ? {}
      : { context: question.question.context }),
    options: question.question.options.map((option) => ({
      value: option.value,
      label: option.label,
      recommended: option.recommended,
      ...(option.description === null
        ? {}
        : { description: option.description }),
      ...(option.preview === null ? {} : { preview: option.preview }),
    })),
  }));
}

export function nativeQuestionSetKey(
  questions: readonly Pick<ThreadQuestion, "id" | "revision">[],
): string {
  return questions
    .map((question) => `${question.id}:${question.revision}`)
    .join(",");
}

export function nativeQuestionsAskedAt(
  questions: readonly Pick<ThreadQuestion, "createdAt">[],
): number {
  return questions.length === 0
    ? 0
    : Math.min(...questions.map((question) => question.createdAt));
}

export function useNativeQuestionAnswering(
  threadId: string,
  questions: readonly ThreadQuestion[],
): NativeQuestionAnswering {
  const client = useQueryClient();
  const mutationKey = nativeQuestionSubmissionKey(threadId, questions);

  const formQuestions = useMemo(
    () => toNativeFormQuestions(questions),
    [questions],
  );

  const mutation = useMutation({
    mutationKey,
    meta: { showErrorToast: false },
    mutationFn: (answers: NativeQuestionResolution[]) =>
      sdk.experimental_attention.command({
        threadId,
        command: { action: "answers", answers },
      }),
    onMutate: (answers) => {
      const questionIds = answers.map((entry) => entry.id);
      const questionIdSet = new Set(questionIds);
      const answered = answers.some((entry) => entry.answer !== null);

      void client.cancelQueries({ queryKey: threadAttentionQueryKey });

      const previousAttention = client.getQueryData<ThreadAttentionSnapshot>(
        threadAttentionQueryKey,
      );

      if (previousAttention) {
        client.setQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey, {
          ...previousAttention,
          questions: previousAttention.questions.filter(
            (entry) => !questionIdSet.has(entry.id),
          ),
        });
      }

      const inbox = predictInboxSnapshot(client, (snapshot) =>
        answerInboxQuestions(
          snapshot,
          threadId,
          questionIds,
          answered || isCachedThreadRunning(client, threadId),
        ),
      );

      const lists = beginResolvedThreadQuestionTransaction(client, {
        threadId,
        questionIds,
        resolution: answered ? "answered" : "skipped",
      });

      return { inbox, lists, previousAttention };
    },
    onError: (error, _answers, context) => {
      if (context?.previousAttention !== undefined) {
        client.setQueryData<ThreadAttentionSnapshot>(
          threadAttentionQueryKey,
          context.previousAttention,
        );
      }

      context?.inbox.discard();
      context?.lists.rollback();
      invalidateThreadListQueries({ queryClient: client });
      appToast.error(
        "Couldn’t send answer",
        error instanceof Error ? { description: error.message } : undefined,
      );
    },
    onSuccess: (result, _answers, context) => {
      context?.inbox.settle();
      applyThreadQuestionCommandResult(client, result);
    },
    onSettled: (_result, _error, _answers, context) => context?.lists.release(),
  });

  const submission = useNativeQuestionSubmission(mutationKey);
  const busy = submission?.status === "pending";
  const cause = busy ? null : submission?.error;

  const error = cause
    ? cause instanceof Error
      ? cause.message
      : "Answer could not be sent"
    : null;

  const resolve = (
    answers: Record<string, QuestionAnswer>,
    confirmation: "success" | "impact-light",
  ) =>
    mutation
      .mutateAsync(
        questions.map((question) => {
          const answer = answers[`${question.id}:${question.revision}`];

          return {
            id: question.id,
            revision: question.revision,
            answer:
              answer &&
              (answer.selected.length > 0 || answer.freeText !== undefined)
                ? answer
                : null,
          };
        }),
      )
      .then(
        () => shellHaptic(confirmation),
        (cause: unknown) => {
          shellHaptic("error");
          throw cause;
        },
      );

  return {
    formQuestions,
    setKey: nativeQuestionSetKey(questions),
    allOptional:
      formQuestions.length > 0 &&
      formQuestions.every((question) => question.optional),
    askedAt: nativeQuestionsAskedAt(questions),
    draftKey: `${threadId}:native-questions`,
    cancelLabel: questions.length > 1 ? "Skip all" : "Skip",
    busy,
    error,
    submit: (answers) => resolve(answers, "success"),
    cancel: () => resolve({}, "impact-light"),
  };
}
