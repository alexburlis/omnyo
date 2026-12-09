import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PendingInteractionStopButton,
  ThreadWaitingStatus,
} from "./ThreadWaitingStatus";

export const DECISION_MINIBAR_ANSWER_SELECTOR =
  "[data-decision-minibar-answer]";

export function DecisionAttentionDot({
  hasError = false,
  className,
}: {
  hasError?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full ring-[3px]",
        hasError
          ? "bg-destructive-text ring-surface-destructive"
          : "bg-attention ring-surface-attention",
        className,
      )}
    />
  );
}

export function DecisionMinimizedBar({
  threadId,
  prompt,
  providerName,
  askedAt,
  onAnswer,
  onStop,
  stopPending = false,
}: {
  threadId: string;
  prompt: string;
  providerName: string;
  askedAt: number;
  onAnswer: () => void;
  onStop?: () => void;
  stopPending?: boolean;
}) {
  return (
    <section
      aria-label="Needs your answer"
      data-decision-minibar={threadId}
      className="@container mb-2 flex min-h-8.5 min-w-0 items-center gap-2 rounded-xl border border-border-hairline bg-surface-raised-solid py-0.5 pl-3 pr-1.5 text-xs leading-5 shadow-card"
    >
      <DecisionAttentionDot />
      <span className="shrink-0 whitespace-nowrap font-medium text-foreground">
        Needs your answer
      </span>
      <span
        className="min-w-0 flex-1 truncate text-muted-foreground @max-[19rem]:invisible"
        title={prompt}
      >
        {prompt}
      </span>
      <ThreadWaitingStatus
        providerName={providerName}
        since={askedAt}
        className="shrink-0 text-subtle-foreground max-sm:hidden"
      />
      {onStop !== undefined ? (
        <PendingInteractionStopButton
          onStop={onStop}
          stopPending={stopPending}
        />
      ) : null}
      <Button
        type="button"
        size="xs"
        data-decision-minibar-answer=""
        className="shrink-0"
        onClick={onAnswer}
      >
        Answer
      </Button>
    </section>
  );
}
