import type { ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { cn } from "@omnyo/shared-ui/lib/utils";

export function PromptStopButton({
  inline = false,
  className,
  onStop,
  hint,
}: {
  inline?: boolean;
  className: string;
  onStop: () => void;
  hint: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-promptbox-submit-action={inline ? undefined : ""}
          data-promptbox-inline-stop={inline ? "" : undefined}
          type="button"
          size="icon"
          variant="secondary"
          aria-label="Stop run"
          onClick={onStop}
          className={cn(
            className,
            "bg-surface-recessed text-foreground hover:bg-state-active",
          )}
        >
          <Icon
            name="Square"
            className="size-3.5 fill-current [&_*]:stroke-0"
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent
        data-promptbox-stop-hint=""
        side="top"
        className="max-h-[min(40dvh,var(--radix-tooltip-content-available-height))] overflow-y-auto whitespace-pre-wrap wrap-anywhere"
      >
        Stop run{hint}
      </TooltipContent>
    </Tooltip>
  );
}
