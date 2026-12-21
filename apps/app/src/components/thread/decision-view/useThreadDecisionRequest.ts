import { promptDraftToInput, type PromptDraftState } from "@omnyo/client-core";
import { isPromptDraftInputEmpty } from "@/hooks/usePromptDraftStorage";
import { useQueryClient } from "@tanstack/react-query";
import { runInboxAct } from "@/lib/plugin-bound-sdk";
import { sdk } from "@/lib/sdk";
import { useCallback, useMemo, useState } from "react";
import type {
  ApprovalPendingInteractionPayload,
  PendingInteraction,
  PendingInteractionApprovalDecision,
  PendingInteractionApprovalSubject,
  PendingInteractionResolution,
  PendingInteractionUserQuestionQuestion,
  ThreadQuestion,
} from "@omnyo/domain";
import { buildPendingInteractionApprovalResolution } from "@omnyo/domain/core-ui";
import type {
  Question,
  QuestionAnswer,
} from "@omnyo/shared-ui/question-form-state";
import { useThreadAttention } from "@/hooks/queries/thread-attention";
import { orderPendingInteractions } from "@/hooks/queries/thread-queries";
import { useResolveThreadPendingInteraction } from "@/hooks/mutations/thread-interaction-mutations";
import { useSendThreadMessage } from "@/hooks/mutations/thread-runtime-mutations";
import {
  blocksTurn,
  classifyInteractionRequest,
  type InteractionRequestView,
} from "@/components/thread/pending-interactions/interaction-request";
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
import type { ThreadInboxNeedsYou } from "@/components/thread/ThreadInboxReason";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { shellHaptic } from "@/lib/native-shell/native-shell";
import { appToast } from "@/components/ui/app-toast";

export interface QuestionDecisionRequest {
  kind: "question";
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

export interface PlanReviewDecisionRequest {
  kind: "plan_review";
  key: string;
  optional: false;
  interaction: PendingInteraction;
  interactionId: string;
  askedAt: number;
  title: string;
  plan: string;
  planFilePath: string | null;
  availableDecisions: readonly PendingInteractionApprovalDecision[];
  busy: boolean;
  loadingDecision: PendingInteractionApprovalDecision | null;
  error: string | null;
  decide: (
    decision: PendingInteractionApprovalDecision,
    note?: PromptDraftState,
  ) => Promise<void>;
}

export type NonPlanApprovalSubject = Exclude<
  PendingInteractionApprovalSubject,
  { kind: "plan" }
>;

export interface ApprovalDecisionRequest {
  kind: "approval";
  key: string;
  optional: false;
  interaction: PendingInteraction;
  interactionId: string;
  askedAt: number;
  payload: ApprovalPendingInteractionPayload;
  subject: NonPlanApprovalSubject;
  availableDecisions: readonly PendingInteractionApprovalDecision[];
  busy: boolean;
  loadingDecision: PendingInteractionApprovalDecision | null;
  error: string | null;
  decide: (
    decision: PendingInteractionApprovalDecision,
    note?: PromptDraftState,
  ) => Promise<void>;
}

export interface ProseAskDecisionRequest {
  kind: "prose_ask";
  key: string;
  optional: true;
  interactionId: null;
  askedAt: number;
  needsYou: ThreadInboxNeedsYou;
  busy: boolean;
  error: string | null;
  sendReply: (draft: PromptDraftState) => Promise<void>;
  dismiss: () => void;
}

type Proposal = Extract<
  ThreadInboxNeedsYou["action"],
  { kind: "proposal" }
>["proposal"];

interface ProposalDecisionRequest {
  kind: "proposal";
  key: string;
  optional: false;
  interactionId: null;
  askedAt: number;
  proposal: Proposal;
  busy: boolean;
  error: string | null;
  decide: (choice: "approve" | "deny") => Promise<void>;
}

export type DecisionRequest =
  | ProposalDecisionRequest
  | QuestionDecisionRequest
  | PlanReviewDecisionRequest
  | ApprovalDecisionRequest
  | ProseAskDecisionRequest;

const NO_NATIVE_QUESTIONS: readonly ThreadQuestion[] = [];

const NO_PROVIDER_QUESTIONS: readonly PendingInteractionUserQuestionQuestion[] =
  [];

export function providerDecisionKey(interactionId: string): string {
  return `pi:${interactionId}`;
}

export function proseAskDecisionKey(threadId: string, latch: string): string {
  return `prose:${threadId}:${latch}`;
}

function approvalResolutionDecision(
  resolution: PendingInteractionResolution | null,
): PendingInteractionApprovalDecision | null {
  if (!resolution || "kind" in resolution) {
    return null;
  }

  return resolution.decision;
}

export function firstBlockingDecisionInteraction(
  interactions: readonly PendingInteraction[] | undefined,
): {
  first: PendingInteraction | null;
  handled: {
    interaction: PendingInteraction;
    view:
      | Extract<InteractionRequestView, { family: "approval" }>
      | Extract<InteractionRequestView, { kind: "user_question" }>
      | Extract<InteractionRequestView, { kind: "plan_review" }>;
  } | null;
} {
  const first =
    orderPendingInteractions(interactions).find((interaction) =>
      blocksTurn(interaction),
    ) ?? null;

  if (
    first === null ||
    (first.status !== "pending" && first.status !== "resolving")
  ) {
    return { first, handled: null };
  }

  const view = classifyInteractionRequest(first);

  if (
    view.family === "approval" ||
    view.kind === "user_question" ||
    view.kind === "plan_review"
  ) {
    return { first, handled: { interaction: first, view } };
  }

  return { first, handled: null };
}

export interface DecisionSelectionOptions {
  includeOptional: boolean;
  pendingInteractions: readonly PendingInteraction[] | undefined;
  proseAsk?: {
    needsYou: ThreadInboxNeedsYou;
    askedAt: number;
    onDismiss?: () => void;
  } | null;
  enabled?: boolean;
}

/** The request that owns the Decision screen, without any answering state. */
export interface DecisionSummary {
  key: string;
  kind: DecisionRequest["kind"];
  label: string;
  optional: boolean;
  prompt: string;
  askedAt: number;
  interactionId: string | null;
}

type DecisionTarget =
  | { kind: "proposal"; key: string; askedAt: number; proposal: Proposal }
  | { kind: "provider_question"; interaction: PendingInteraction }
  | {
      kind: "plan_review";
      interaction: PendingInteraction;
      review: Extract<InteractionRequestView, { kind: "plan_review" }>;
    }
  | {
      kind: "approval";
      interaction: PendingInteraction;
      approval: Extract<InteractionRequestView, { family: "approval" }>;
    }
  | { kind: "native_question"; questions: readonly ThreadQuestion[] }
  | {
      kind: "prose_ask";
      needsYou: ThreadInboxNeedsYou;
      askedAt: number;
      onDismiss?: () => void;
    };

interface DecisionSelection {
  nativeQuestions: readonly ThreadQuestion[];
  providerQuestionInteraction: PendingInteraction | null;
  approvalInteraction: PendingInteraction | null;
  target: DecisionTarget | null;
}

/**
 * Hard blockers auto-open in priority order:
 * 1. First blocking pending interaction (user_question, plan_review, or approval).
 *    A blocking plugin interaction keeps its own composer card instead.
 * 2. Required native thread questions.
 *
 * Non-blocking / soft items stay 1-click away (`optional: true`):
 * 3. Optional native thread questions (when `includeOptional` is true).
 * 4. Prose asks from inbox assessment (when `proseAsk` is supplied).
 */
function useDecisionSelection(
  threadId: string,
  {
    includeOptional,
    pendingInteractions,
    proseAsk = null,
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

  const { first, handled } =
    firstBlockingDecisionInteraction(pendingInteractions);

  const providerQuestionInteraction =
    handled !== null &&
    handled.view.family === "request" &&
    handled.view.kind === "user_question"
      ? handled.interaction
      : null;

  const approvalInteraction =
    handled !== null &&
    (handled.view.family === "approval" ||
      (handled.view.family === "request" &&
        handled.view.kind === "plan_review"))
      ? handled.interaction
      : null;

  const target = ((): DecisionTarget | null => {
    if (!enabled) return null;

    if (handled !== null) {
      if (handled.view.family === "approval") {
        return {
          kind: "approval",
          interaction: handled.interaction,
          approval: handled.view,
        };
      }

      if (handled.view.kind === "user_question") {
        return { kind: "provider_question", interaction: handled.interaction };
      }

      return {
        kind: "plan_review",
        interaction: handled.interaction,
        review: handled.view,
      };
    }

    if (first !== null) return null;

    if (
      proseAsk?.needsYou.action.kind === "proposal" &&
      !nativeQuestions.some((q) => q.question.mode === "required")
    ) {
      return {
        kind: "proposal",
        key: proseAskDecisionKey(threadId, proseAsk.needsYou.latch),
        askedAt: proseAsk.askedAt,
        proposal: proseAsk.needsYou.action.proposal,
      };
    }

    if (nativeQuestions.length > 0) {
      const allOptional = nativeQuestions.every(
        (question) => question.question.mode === "optional",
      );

      if (!allOptional || includeOptional) {
        return { kind: "native_question", questions: nativeQuestions };
      }
    }

    if (
      includeOptional &&
      proseAsk !== null &&
      proseAsk.needsYou.action.kind !== "open-chat"
    ) {
      return {
        kind: "prose_ask",
        needsYou: proseAsk.needsYou,
        askedAt: proseAsk.askedAt,
        onDismiss: proseAsk.onDismiss,
      };
    }

    return null;
  })();

  return {
    nativeQuestions,
    providerQuestionInteraction,
    approvalInteraction,
    target,
  };
}

function approvalSummaryTitle(
  approval: Extract<InteractionRequestView, { family: "approval" }>,
): string {
  const { payload, subject } = approval;

  if (payload.reason) return payload.reason;

  switch (subject.kind) {
    case "command":
      return subject.command;
    case "file_change":
      return subject.writeScope
        ? `Edit ${subject.writeScope}`
        : "Review file changes";
    case "permission_grant":
      return subject.toolName
        ? `Grant permission to ${subject.toolName}`
        : "Grant permission";
    case "tool_use":
      return subject.tool;
  }
}

export function useThreadDecisionSummary(
  threadId: string,
  options: DecisionSelectionOptions,
): DecisionSummary | null {
  const { target } = useDecisionSelection(threadId, options);

  if (target === null) return null;

  switch (target.kind) {
    case "provider_question": {
      const { interaction } = target;

      return {
        key: providerDecisionKey(interaction.id),
        kind: "question",
        label: "Needs your answer",
        optional: false,
        prompt:
          interaction.payload.kind === "user_question"
            ? (interaction.payload.questions[0]?.prompt ?? "")
            : "",
        askedAt: interaction.createdAt,
        interactionId: interaction.id,
      };
    }

    case "plan_review":
      return {
        key: providerDecisionKey(target.interaction.id),
        kind: "plan_review",
        label: "Plan review",
        optional: false,
        prompt: target.review.approval.reason ?? "Ready to code?",
        askedAt: target.interaction.createdAt,
        interactionId: target.interaction.id,
      };
    case "approval":
      return {
        key: providerDecisionKey(target.interaction.id),
        kind: "approval",
        label: "Approval needed",
        optional: false,
        prompt: approvalSummaryTitle(target.approval),
        askedAt: target.interaction.createdAt,
        interactionId: target.interaction.id,
      };
    case "native_question":
      return {
        key: nativeQuestionSetKey(target.questions),
        kind: "question",
        label: "Needs your answer",
        optional: target.questions.every(
          (question) => question.question.mode === "optional",
        ),
        prompt: target.questions[0]?.question.prompt ?? "",
        askedAt: nativeQuestionsAskedAt(target.questions),
        interactionId: null,
      };
    case "proposal":
      return {
        kind: target.kind,
        key: target.key,
        label: "Approval",
        optional: false,
        prompt: target.proposal.label,
        askedAt: target.askedAt,
        interactionId: null,
      };
    case "prose_ask":
      return {
        key: proseAskDecisionKey(threadId, target.needsYou.latch),
        kind: "prose_ask",
        label: "Reply",
        optional: true,
        prompt: target.needsYou.text,
        askedAt: target.askedAt,
        interactionId: null,
      };
  }
}

export function useThreadDecisionRequest(
  threadId: string,
  options: DecisionSelectionOptions & {
    onResolved?: (kind: DecisionRequest["kind"]) => void;
  },
): DecisionRequest | null {
  const { onResolved, ...selectionOptions } = options;

  const {
    nativeQuestions,
    providerQuestionInteraction,
    approvalInteraction,
    target,
  } = useDecisionSelection(threadId, selectionOptions);

  const queryClient = useQueryClient();

  const [proposalState, setProposalState] = useState<
    | { key: string; phase: "sending" }
    | { key: string; phase: "error"; message: string }
    | null
  >(null);

  const native = useNativeQuestionAnswering(threadId, nativeQuestions);

  const providerQuestions =
    providerQuestionInteraction?.payload.kind === "user_question"
      ? providerQuestionInteraction.payload.questions
      : NO_PROVIDER_QUESTIONS;

  const provider = useProviderQuestionAnswering({
    threadId,
    interactionId: providerQuestionInteraction?.id ?? "",
    questions: providerQuestions,
    isResolving: providerQuestionInteraction?.status === "resolving",
  });

  const resolveApprovalMutation = useResolveThreadPendingInteraction(
    threadId,
    approvalInteraction?.id ?? "",
  );

  const sendMessageMutation = useSendThreadMessage();
  const [proseError, setProseError] = useState<string | null>(null);
  const [proseBusy, setProseBusy] = useState(false);

  const decideApproval = useCallback(
    async (
      interaction: PendingInteraction,
      kind: "approval" | "plan_review",
      decision: PendingInteractionApprovalDecision,
      note?: PromptDraftState,
    ) => {
      const resolution = buildPendingInteractionApprovalResolution(
        interaction,
        decision,
      );

      shellHaptic("impact-medium");

      try {
        await resolveApprovalMutation.mutateAsync({
          threadId,
          interactionId: interaction.id,
          resolution,
        });

        if (note && !isPromptDraftInputEmpty(note)) {
          try {
            await sendMessageMutation.mutateAsync({
              id: threadId,
              input: promptDraftToInput(note),
              mode: "queue-if-active",
            });
          } catch (noteError) {
            shellHaptic("error");
            appToast.error("Decision saved, but your note couldn’t be sent.", {
              description: getMutationErrorMessage({
                error: noteError,
                fallbackMessage: "The server did not accept the message.",
                lifecycleOperation: "send_message",
              }),
            });
          }
        }

        onResolved?.(kind);
      } catch (error) {
        shellHaptic("error");
        throw error;
      }
    },
    [onResolved, resolveApprovalMutation, sendMessageMutation, threadId],
  );

  const sendProseReply = useCallback(
    async (draft: PromptDraftState, onDismiss?: () => void) => {
      if (isPromptDraftInputEmpty(draft)) return;
      setProseError(null);
      setProseBusy(true);

      try {
        await sendMessageMutation.mutateAsync({
          id: threadId,
          input: promptDraftToInput(draft),
          mode: "queue-if-active",
        });
        shellHaptic("success");
        onDismiss?.();
        onResolved?.("prose_ask");
      } catch (error) {
        shellHaptic("error");
        setProseError(
          getMutationErrorMessage({
            error,
            fallbackMessage: "Couldn’t send reply",
            lifecycleOperation: "send_message",
          }),
        );
        throw error;
      } finally {
        setProseBusy(false);
      }
    },
    [onResolved, sendMessageMutation, threadId],
  );

  if (target === null) return null;

  switch (target.kind) {
    case "provider_question": {
      const base = providerDecisionRequest(target.interaction, provider);

      return {
        ...base,
        submit: async (answers) => {
          await base.submit(answers);
          onResolved?.("question");
        },
      };
    }

    case "native_question": {
      const base = nativeDecisionRequest(native);

      return {
        ...base,
        submit: async (answers) => {
          await base.submit(answers);
          onResolved?.("question");
        },
        cancel: async () => {
          await base.cancel();
          onResolved?.("question");
        },
      };
    }

    case "plan_review": {
      const { interaction, review } = target;
      const isResolving = interaction.status === "resolving";

      const error = resolveApprovalMutation.error
        ? getMutationErrorMessage({
            error: resolveApprovalMutation.error,
            fallbackMessage: "Failed to resolve plan review",
            lifecycleOperation: "resolve_interaction",
          })
        : null;

      return {
        kind: "plan_review",
        key: providerDecisionKey(interaction.id),
        optional: false,
        interaction,
        interactionId: interaction.id,
        askedAt: interaction.createdAt,
        title: review.approval.reason ?? "Ready to code?",
        plan: review.review.plan,
        planFilePath: review.review.planFilePath,
        availableDecisions: review.approval.availableDecisions,
        busy: resolveApprovalMutation.isPending || isResolving,
        loadingDecision: isResolving
          ? approvalResolutionDecision(interaction.resolution)
          : null,
        error,
        decide: (decision, note) =>
          decideApproval(interaction, "plan_review", decision, note),
      };
    }

    case "approval": {
      const { interaction, approval } = target;
      const isResolving = interaction.status === "resolving";

      const error = resolveApprovalMutation.error
        ? getMutationErrorMessage({
            error: resolveApprovalMutation.error,
            fallbackMessage: "Failed to resolve approval",
            lifecycleOperation: "resolve_interaction",
          })
        : null;

      return {
        kind: "approval",
        key: providerDecisionKey(interaction.id),
        optional: false,
        interaction,
        interactionId: interaction.id,
        askedAt: interaction.createdAt,
        payload: approval.payload,
        subject: approval.subject,
        availableDecisions: approval.payload.availableDecisions,
        busy: resolveApprovalMutation.isPending || isResolving,
        loadingDecision: isResolving
          ? approvalResolutionDecision(interaction.resolution)
          : null,
        error,
        decide: (decision, note) =>
          decideApproval(interaction, "approval", decision, note),
      };
    }

    case "proposal": {
      const current = proposalState?.key === target.key ? proposalState : null;

      return {
        ...target,
        optional: false,
        interactionId: null,
        busy: current?.phase === "sending",
        error: current?.phase === "error" ? current.message : null,
        decide: async (choice) => {
          if (current?.phase === "sending") return;
          const request = target.proposal[choice];
          setProposalState({ key: target.key, phase: "sending" });

          try {
            await runInboxAct({
              queryClient,
              request,
              send: () => sdk.experimental_inbox.act({ request }),
            });
            setProposalState(null);
            onResolved?.("proposal");
          } catch (error) {
            setProposalState({
              key: target.key,
              phase: "error",
              message: getMutationErrorMessage({
                error,
                fallbackMessage:
                  "Couldn’t confirm the decision. Check the Inbox.",
              }),
            });
          }
        },
      };
    }

    case "prose_ask":
      return {
        kind: "prose_ask",
        key: proseAskDecisionKey(threadId, target.needsYou.latch),
        optional: true,
        interactionId: null,
        askedAt: target.askedAt,
        needsYou: target.needsYou,
        busy: proseBusy || sendMessageMutation.isPending,
        error: proseError,
        sendReply: (draft) => sendProseReply(draft, target.onDismiss),
        dismiss: () => {
          target.onDismiss?.();
          onResolved?.("prose_ask");
        },
      };
  }
}

export function providerDecisionRequest(
  interaction: Pick<PendingInteraction, "id" | "createdAt">,
  provider: ProviderQuestionAnswering,
): QuestionDecisionRequest {
  return {
    kind: "question",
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
): QuestionDecisionRequest {
  return {
    kind: "question",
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
