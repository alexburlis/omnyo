import { useMemo } from "react";
import { hashKey, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  ThreadAttentionSnapshot,
  ThreadQuestion,
  ThreadQuestionAnswer,
} from "@omnyo/domain";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import {
  reconcileAnswer,
  type LinkedSource,
} from "@/hooks/mutations/question-delivery";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import {
  nativeQuestionSubmissionKey,
  useNativeQuestionSubmission,
  useNativeQuestionSubmissions,
} from "@/hooks/queries/native-question-submissions";
import {
  applyThreadQuestionCommandResult,
  refreshThreadAttentionCache,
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

async function sendAnswers({
  threadId,
  answers,
  linked,
}: {
  threadId: string;
  answers: NativeQuestionResolution[];
  linked?: LinkedSource;
}): Promise<Pick<ThreadAttentionSnapshot, "questions">> {
  const confirmed = (questions: readonly ThreadQuestion[]) =>
    answers.every(({ id, revision, answer }) =>
      questions.some(
        (question) =>
          question.threadId === threadId &&
          question.id === id &&
          question.revision === revision &&
          question.state === (answer === null ? "skipped" : "answered") &&
          hashKey([question.answer]) === hashKey([answer]),
      ),
    );

  try {
    if (!linked)
      return await sdk.experimental_attention.command({
        threadId,
        command: { action: "answers", answers },
      });

    const reply = await sdk.experimental_attention.answerLinked({
      threadId,
      command: {
        kind: "native",
        sourceThreadId: linked.sourceThreadId,
        requestId: linked.requestId,
        answers,
      },
    });

    if (reply.kind === "native" && confirmed(reply.result.questions))
      return reply.result;
    throw new Error("This answer could not be confirmed.");
  } catch (error) {
    return reconcileAnswer(error, linked, async () => {
      const history = await sdk.experimental_attention.history({ threadId });

      const questions = history.questions.filter(
        (question) =>
          question.threadId === threadId &&
          answers.some(
            (entry) =>
              entry.id === question.id && entry.revision === question.revision,
          ),
      );

      return confirmed(questions) ? { questions } : undefined;
    });
  }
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
  linked?: LinkedSource,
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
    retry: false,
    mutationFn: sendAnswers,
    onMutate: ({ threadId, answers, linked }) => {
      const previous = client.getQueryData<ThreadAttentionSnapshot>(
        threadAttentionQueryKey,
      );

      if (
        linked ||
        previous?.linkedQuestions?.some(
          (link) =>
            link.threadId === threadId &&
            link.kind === "native" &&
            answers.some(
              (entry) =>
                entry.id === link.questionId &&
                entry.revision === link.revision,
            ),
        )
      )
        return;
      const questionIds = answers.map((entry) => entry.id);
      const answered = answers.some((entry) => entry.answer !== null);

      void client.cancelQueries({ queryKey: threadAttentionQueryKey });

      if (previous) {
        client.setQueryData<ThreadAttentionSnapshot>(threadAttentionQueryKey, {
          ...previous,
          questions: previous.questions.filter(
            (question) =>
              question.threadId !== threadId ||
              !answers.some(
                (entry) =>
                  entry.id === question.id &&
                  entry.revision === question.revision,
              ),
          ),
        });
      }

      const optimisticVersion = client.getQueryState(
        threadAttentionQueryKey,
      )?.dataUpdateCount;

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

      return { inbox, lists, previous, optimisticVersion };
    },
    onError: (error, _answers, context) => {
      if (
        context?.previous &&
        client.getQueryState(threadAttentionQueryKey)?.dataUpdateCount ===
          context.optimisticVersion
      ) {
        client.setQueryData(threadAttentionQueryKey, context.previous);
      }

      context?.inbox.discard();
      context?.lists.rollback();
      invalidateThreadListQueries({ queryClient: client });
      refreshThreadAttentionCache(client);
      appToast.error(
        "Answer unconfirmed",
        error instanceof Error ? { description: error.message } : undefined,
      );
    },
    onSuccess: (result, _answers, context) => {
      context?.inbox.settle();

      if (!context) invalidateThreadListQueries({ queryClient: client });
      applyThreadQuestionCommandResult(client, result);
    },
    onSettled: (_result, _error, _answers, context) => context?.lists.release(),
  });

  const submission = useNativeQuestionSubmission(mutationKey);
  const submissions = useNativeQuestionSubmissions();

  const busy =
    submission?.status === "pending" ||
    submissions.some(
      (entry) =>
        entry.pending &&
        entry.threadId === threadId &&
        questions.some(
          (question) =>
            question.id === entry.id && question.revision === entry.revision,
        ),
    );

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
      .mutateAsync({
        threadId,
        linked,
        answers: questions.map((question) => {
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
      })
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
