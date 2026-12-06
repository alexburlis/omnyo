import { useMemo } from "react";
import type {
  PendingInteraction,
  PendingInteractionUserQuestionQuestion,
  ThreadQuestion,
} from "@omnyo/domain";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import { useThreadAttention } from "@/hooks/queries/thread-attention";
import { orderPendingInteractions } from "@/hooks/queries/thread-queries";
import { blocksTurn } from "@/components/thread/pending-interactions/interaction-request";
import {
  nativeQuestionSetKey,
  nativeQuestionsAskedAt,
  useNativeQuestionAnswering,
  type NativeQuestionAnswering,
} from "@/components/thread/user-questions/native-question-answering";
import {
  useProviderQuestionAnswering,
  type ProviderQuestionAnswering,
} from "@/components/thread/user-questions/provider-question-answering";

export interface DecisionRequest {
  key: string;
  source: "native" | "provider";
  optional: boolean;
  questions: readonly Question[];
  askedAt: number;
  draftKey: string;
  cancelLabel: string;
  interactionId: string | null;
  busy: boolean;
  cancelDisabled: boolean;
  error: string | null;
  submit: (answers: Record<string, QuestionAnswer>) => Promise<void>;
  cancel: () => Promise<void>;
}

const NO_NATIVE_QUESTIONS: readonly ThreadQuestion[] = [];

const NO_PROVIDER_QUESTIONS: readonly PendingInteractionUserQuestionQuestion[] =
  [];

export function providerDecisionKey(interactionId: string): string {
  return `pi:${interactionId}`;
}

export function firstBlockingQuestionInteraction(
  interactions: readonly PendingInteraction[] | undefined,
): { first: PendingInteraction | null; question: PendingInteraction | null } {
  const first =
    orderPendingInteractions(interactions).find((interaction) =>
      blocksTurn(interaction),
    ) ?? null;

  const question =
    first !== null &&
    first.payload.kind === "user_question" &&
    (first.status === "pending" || first.status === "resolving")
      ? first
      : null;

  return { first, question };
}

export interface DecisionSelectionOptions {
  includeOptional: boolean;
  pendingInteractions: readonly PendingInteraction[] | undefined;
  enabled?: boolean;
}

/** The question that owns the Decision view, without any answering state. */
export interface DecisionSummary {
  key: string;
  optional: boolean;
  prompt: string;
  askedAt: number;
  interactionId: string | null;
}

type DecisionTarget =
  | { kind: "provider"; interaction: PendingInteraction }
  | { kind: "native"; questions: readonly ThreadQuestion[] };

interface DecisionSelection {
  nativeQuestions: readonly ThreadQuestion[];
  providerInteraction: PendingInteraction | null;
  target: DecisionTarget | null;
}

/**
 * A provider question wins when it is the first blocking request. Any other
 * blocking request (an approval, a plan review) keeps the Decision view away;
 * otherwise the chat's native question set takes it.
 */
function useDecisionSelection(
  threadId: string,
  {
    includeOptional,
    pendingInteractions,
    enabled = true,
  }: DecisionSelectionOptions,
): DecisionSelection {
  const attention = useThreadAttention();

  const nativeQuestions = useMemo(
    () =>
      attention.data?.questions.filter(
        (question) => question.threadId === threadId,
      ) ?? NO_NATIVE_QUESTIONS,
    [attention.data, threadId],
  );

  const { first, question: providerInteraction } =
    firstBlockingQuestionInteraction(pendingInteractions);

  const target = ((): DecisionTarget | null => {
    if (!enabled) return null;

    if (providerInteraction !== null)
      return { kind: "provider", interaction: providerInteraction };

    if (first !== null || nativeQuestions.length === 0) return null;

    const allOptional = nativeQuestions.every(
      (question) => question.question.mode === "optional",
    );

    if (allOptional && !includeOptional) return null;

    return { kind: "native", questions: nativeQuestions };
  })();

  return { nativeQuestions, providerInteraction, target };
}

export function useThreadDecisionSummary(
  threadId: string,
  options: DecisionSelectionOptions,
): DecisionSummary | null {
  const { target } = useDecisionSelection(threadId, options);

  if (target === null) return null;

  if (target.kind === "provider") {
    const { interaction } = target;

    return {
      key: providerDecisionKey(interaction.id),
      optional: false,
      prompt:
        interaction.payload.kind === "user_question"
          ? (interaction.payload.questions[0]?.prompt ?? "")
          : "",
      askedAt: interaction.createdAt,
      interactionId: interaction.id,
    };
  }

  return {
    key: nativeQuestionSetKey(target.questions),
    optional: target.questions.every(
      (question) => question.question.mode === "optional",
    ),
    prompt: target.questions[0]?.question.prompt ?? "",
    askedAt: nativeQuestionsAskedAt(target.questions),
    interactionId: null,
  };
}

export function useThreadDecisionRequest(
  threadId: string,
  options: DecisionSelectionOptions,
): DecisionRequest | null {
  const { nativeQuestions, providerInteraction, target } = useDecisionSelection(
    threadId,
    options,
  );

  const native = useNativeQuestionAnswering(threadId, nativeQuestions);

  const providerQuestions =
    providerInteraction?.payload.kind === "user_question"
      ? providerInteraction.payload.questions
      : NO_PROVIDER_QUESTIONS;

  const provider = useProviderQuestionAnswering({
    threadId,
    interactionId: providerInteraction?.id ?? "",
    questions: providerQuestions,
    isResolving: providerInteraction?.status === "resolving",
  });

  if (target === null) return null;

  return target.kind === "provider"
    ? providerDecisionRequest(target.interaction, provider)
    : nativeDecisionRequest(native);
}

export function providerDecisionRequest(
  interaction: Pick<PendingInteraction, "id" | "createdAt">,
  provider: ProviderQuestionAnswering,
): DecisionRequest {
  return {
    key: providerDecisionKey(interaction.id),
    source: "provider",
    optional: false,
    questions: provider.questions,
    askedAt: interaction.createdAt,
    draftKey: provider.draftKey,
    cancelLabel: "Cancel",
    interactionId: interaction.id,
    busy: provider.busy,
    cancelDisabled: provider.cancelDisabled,
    error: provider.error,
    submit: provider.submit,
    cancel: provider.cancel,
  };
}

export function nativeDecisionRequest(
  native: NativeQuestionAnswering,
): DecisionRequest {
  return {
    key: native.setKey,
    source: "native",
    optional: native.allOptional,
    questions: native.formQuestions,
    askedAt: native.askedAt,
    draftKey: native.draftKey,
    cancelLabel: native.cancelLabel,
    interactionId: null,
    busy: native.busy,
    cancelDisabled: native.busy,
    error: native.error,
    submit: native.submit,
    cancel: native.cancel,
  };
}
