import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PULL_REQUEST_NEXT_STEP_TONE_CLASS,
  type PullRequestNextStep,
} from "@/lib/pull-request-display";

export function PullRequestNextStepLabel({
  nextStep,
  className,
}: {
  nextStep: PullRequestNextStep;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1 text-muted-foreground",
        className,
      )}
    >
      {nextStep.icon ? (
        <Icon
          name={nextStep.icon}
          className={cn(
            "size-3 shrink-0",
            PULL_REQUEST_NEXT_STEP_TONE_CLASS[nextStep.tone],
            nextStep.running && "animate-shine-icon",
          )}
          aria-hidden
        />
      ) : null}
      <span
        className={cn("min-w-0 truncate", nextStep.running && "animate-shine")}
      >
        {nextStep.label}
      </span>
    </span>
  );
}
