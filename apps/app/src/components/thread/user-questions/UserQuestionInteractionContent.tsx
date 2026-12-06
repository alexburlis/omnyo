import type { PendingInteractionUserQuestionQuestion } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { QuestionForm } from "@/components/ui/question-form";
import { useProviderQuestionAnswering } from "./provider-question-answering";

interface UserQuestionAnswerFormProps {
  interactionId: string;
  isResolving: boolean;
  questions: readonly PendingInteractionUserQuestionQuestion[];
  threadId: string;
}

export function UserQuestionAnswerForm({
  interactionId,
  isResolving,
  questions,
  threadId,
}: UserQuestionAnswerFormProps) {
  const answering = useProviderQuestionAnswering({
    threadId,
    interactionId,
    questions,
    isResolving,
  });

  return (
    <div>
      <QuestionForm
        key={interactionId}
        threadId={threadId}
        draftKey={answering.draftKey}
        questions={answering.questions}
        disabled={answering.busy}
        submissionPending={answering.busy}
        cancelDisabled={answering.cancelDisabled}
        onSubmit={answering.submit}
        onCancel={answering.cancel}
      />
      {answering.error ? (
        <AnswerNotSentAlert message={answering.error} className="mt-2" />
      ) : null}
    </div>
  );
}

export function AnswerNotSentAlert({
  message,
  className,
}: {
  message: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex shrink-0 items-start gap-2 rounded-md border border-surface-destructive-border bg-surface-destructive px-3 py-2 text-xs text-destructive-text",
        className,
      )}
    >
      <Icon
        name="AlertCircle"
        className="mt-px size-3.5 shrink-0"
        aria-hidden="true"
      />
      <span className="min-w-0">
        <span className="font-medium">Your answer wasn’t sent.</span> {message}
      </span>
    </div>
  );
}
