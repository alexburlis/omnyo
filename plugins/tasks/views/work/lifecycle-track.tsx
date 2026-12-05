import { cn } from "@/lib/utils";

type StepState = "complete" | "current" | "upcoming";

const STEP_STATE_LABEL: Record<StepState, string> = {
  complete: "Completed",
  current: "Current step",
  upcoming: "Not started",
};

function stepState(index: number, currentIndex: number): StepState {
  if (index < currentIndex) return "complete";

  if (index === currentIndex) return "current";

  return "upcoming";
}

export function WorkLifecycleTrack({
  steps,
  currentIndex,
  attention,
  ariaLabel,
  className,
}: {
  steps: readonly string[];
  currentIndex: number;
  attention: boolean;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <ol
      aria-label={ariaLabel}
      className={cn("grid w-full min-w-0", className)}
      style={{
        gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
      }}
    >
      {steps.map((label, index) => {
        const state = stepState(index, currentIndex);
        const isLast = index === steps.length - 1;

        return (
          <li
            key={label}
            aria-current={state === "current" ? "step" : undefined}
            className="relative flex min-w-0 flex-col items-center"
          >
            {isLast ? null : (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute left-1/2 top-[5px] h-px w-full",
                  index < currentIndex ? "bg-success" : "bg-border",
                )}
              />
            )}
            <span
              aria-hidden="true"
              className={cn(
                "relative size-[11px] shrink-0 rounded-full border-[1.5px]",
                state === "complete" && "border-success bg-success",
                state === "current" &&
                  (attention
                    ? "border-attention bg-attention ring-4 ring-attention/20"
                    : "border-foreground bg-foreground ring-4 ring-foreground/15"),
                state === "upcoming" && "border-border bg-background",
              )}
            />
            <span
              className={cn(
                "mt-1.5 max-w-full truncate text-2xs",
                state === "complete" && "text-muted-foreground",
                state === "current" &&
                  (attention
                    ? "font-medium text-attention-text"
                    : "font-medium text-foreground"),
                state === "upcoming" && "text-subtle-foreground",
              )}
            >
              {label}
              <span className="sr-only">, {STEP_STATE_LABEL[state]}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
