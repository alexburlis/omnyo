import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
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
  if (hasError) {
    return (
      <Icon
        name="AlertCircle"
        aria-hidden="true"
        className={cn("size-3.5 shrink-0 text-destructive-text", className)}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full ring-[3px] bg-attention ring-surface-attention",
        className,
      )}
    />
  );
}

export function DecisionMinimizedBar({
  threadId,
  label = "Needs your answer",
  actionLabel = "Answer",
  prompt,
  providerName,
  askedAt,
  hasError = false,
  onAnswer,
  onStop,
  stopPending = false,
}: {
  threadId: string;
  label?: string;
  actionLabel?: string;
  prompt: string;
  providerName: string;
  askedAt: number;
  hasError?: boolean;
  onAnswer: () => void;
  onStop?: () => void;
  stopPending?: boolean;
}) {
  return (
    <section
      aria-label={hasError ? `Error: ${label}` : label}
      data-decision-minibar={threadId}
      className="@container mb-2 flex min-h-8.5 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl border border-border-hairline bg-surface-raised-solid py-0.5 pl-3 pr-1.5 text-xs leading-5 shadow-card"
    >
      <DecisionAttentionDot hasError={hasError} />
      {hasError ? <span className="sr-only">Error: </span> : null}
      <span className="min-w-0 truncate font-medium text-foreground">
        {label}
      </span>
      <span
        className="min-w-0 flex-1 basis-0 truncate text-muted-foreground @max-[19rem]:hidden"
        title={prompt}
      >
        {prompt}
      </span>
      <ThreadWaitingStatus
        providerName={providerName}
        since={askedAt}
        className="shrink-0 text-subtle-foreground @max-[28rem]:hidden"
      />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {onStop !== undefined ? (
          <PendingInteractionStopButton
            onStop={onStop}
            stopPending={stopPending}
            labelClassName="@max-[20rem]:sr-only"
          />
        ) : null}
        <Button
          type="button"
          size="xs"
          data-decision-minibar-answer=""
          className="shrink-0"
          onClick={onAnswer}
        >
          {actionLabel}
        </Button>
      </div>
    </section>
  );
}
