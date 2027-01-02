import type { LinkedQuestion, ThreadQuestion } from "@omnyo/domain";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { QuestionForm } from "@/components/ui/question-form";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import { useThreadAttention } from "@/hooks/queries/thread-attention";
import { useThreadPendingInteractions } from "@/hooks/queries/thread-queries";
import { getThreadRoutePath } from "@/lib/route-paths";
import { useDecisionViewPresentation } from "../decision-view/decision-view-store";
import { UserQuestionAnswerForm } from "../user-questions/UserQuestionInteractionContent";
import {
  nativeQuestionSetKey,
  toNativeFormQuestions,
  useNativeQuestionAnswering,
} from "../user-questions/native-question-answering";
import { PendingInteractionShell } from "./PendingInteractionShell";

function useDestination(link: LinkedQuestion, key: string, expanded: boolean) {
  const connection = useServerConnectionState();
  const title = link.title.trim() || "Untitled chat";

  const presentation = useDecisionViewPresentation(link.threadId, {
    key: `linked:${link.kind}:${key}`,
    optional: false,
  });

  return {
    status:
      connection === "reconnecting" ? (
        <span role="status">Reconnecting…</span>
      ) : undefined,
    expandedByDefault: expanded && !presentation.minimized,
    onExpandedChange: (open: boolean) =>
      open ? presentation.expand() : presentation.minimize(),
    label: `Question from ${title}`,
    threadId: link.threadId,
    sourceThread: {
      title,
      href: getThreadRoutePath({
        projectId: link.projectId,
        threadId: link.threadId,
      }),
    },
  };
}

function LinkedProviderQuestion({
  link,
  expanded,
}: {
  link: LinkedQuestion;
  expanded: boolean;
}) {
  const interactions = useThreadPendingInteractions(link.threadId, {
    refetchOnMount: "always",
  });

  const destination = useDestination(link, link.questionId, expanded);

  const interaction = interactions.data?.find(
    (entry) =>
      entry.threadId === link.threadId &&
      entry.id === link.questionId &&
      (entry.status === "pending" || entry.status === "resolving"),
  );

  if (interactions.error || interaction?.payload.kind !== "user_question")
    return null;
  const { questions } = interaction.payload;

  return (
    <PendingInteractionShell
      {...destination}
      questionForm
      testId="linked-provider-question"
    >
      {(_expanded, minimize) => (
        <UserQuestionAnswerForm
          threadId={link.threadId}
          interactionId={interaction.id}
          questions={questions}
          isResolving={interaction.status === "resolving"}
          linked={link}
          onLater={minimize}
        />
      )}
    </PendingInteractionShell>
  );
}

function LinkedNativeQuestions({
  link,
  expanded,
  questions,
  allQuestions,
}: {
  link: LinkedQuestion;
  expanded: boolean;
  questions: readonly ThreadQuestion[];
  allQuestions: readonly ThreadQuestion[];
}) {
  const answering = useNativeQuestionAnswering(link.threadId, questions, link);

  const destination = useDestination(
    link,
    answering.setKey,
    expanded && !answering.allOptional,
  );

  return (
    <PendingInteractionShell
      {...destination}
      questionForm
      errorMessage={answering.error}
      testId="linked-native-question"
      minimizeLabel="Later"
    >
      {() => (
        <QuestionForm
          threadId={link.threadId}
          draftKey={answering.draftKey}
          draftQuestions={toNativeFormQuestions(allQuestions)}
          questions={answering.formQuestions}
          disabled={answering.busy}
          submissionPending={answering.busy}
          cancelDisabled={answering.busy}
          cancelLabel={answering.cancelLabel}
          onSubmit={answering.submit}
          onCancel={answering.cancel}
        />
      )}
    </PendingInteractionShell>
  );
}

export function LinkedQuestions({ threadId }: { threadId: string }) {
  const { data, error } = useThreadAttention();
  const compact = useIsCompactViewport();

  if (error || !data?.linkedQuestions?.length) return null;

  const groups = new Map<string, LinkedQuestion[]>();
  const seen = new Set<string>();

  for (const link of data.linkedQuestions) {
    if (
      link.sourceThreadId !== threadId ||
      link.threadId === threadId ||
      (link.kind === "provider" && link.revision !== 1)
    )
      continue;

    const identity = JSON.stringify([
      link.threadId,
      link.kind,
      link.questionId,
      link.revision,
    ]);

    if (seen.has(identity)) continue;
    seen.add(identity);

    const key = JSON.stringify([
      threadId,
      link.threadId,
      link.requestId,
      link.kind,
      link.kind === "provider" ? identity : null,
    ]);

    const group = groups.get(key);

    if (group) group.push(link);
    else groups.set(key, [link]);
  }

  return Array.from(groups, ([key, links], index) => {
    const link = links[0]!;
    const expanded = !compact && index === 0;

    if (link.kind === "provider")
      return (
        <LinkedProviderQuestion key={key} link={link} expanded={expanded} />
      );

    const allQuestions = data.questions.filter(
      (question) =>
        question.threadId === link.threadId && question.state === "open",
    );

    const questions = allQuestions.filter((question) =>
      links.some(
        (entry) =>
          entry.questionId === question.id &&
          entry.revision === question.revision,
      ),
    );

    if (questions.length === 0) return null;

    return (
      <LinkedNativeQuestions
        key={key + nativeQuestionSetKey(questions)}
        link={link}
        expanded={expanded}
        questions={questions}
        allQuestions={allQuestions}
      />
    );
  });
}
