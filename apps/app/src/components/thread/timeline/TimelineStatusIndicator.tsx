import type { ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { StatusDot } from "@omnyo/shared-ui/status-dot";

export const TIMELINE_INDICATOR_ROW_CLASS = "min-h-7 items-center";

interface TimelineStatusIndicatorProps {
  label: ReactNode;
  className?: string;
}

export function TimelineStatusIndicator({
  label,
  className,
}: TimelineStatusIndicatorProps) {
  return (
    <div className={cn("px-0 text-sm text-muted-foreground", className)}>
      {label}
    </div>
  );
}

export function TimelineWorkingDot() {
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <StatusDot
        tone="active"
        className="animate-spin motion-reduce:animate-none"
      />
    </span>
  );
}

export function TimelineWorkingStatus({ label }: { label: string }) {
  return (
    <TimelineStatusIndicator
      label={
        <span className="inline-flex items-center gap-1.5">
          <TimelineWorkingDot />
          <span className="animate-shine">{label}</span>
        </span>
      }
      className={cn("flex", TIMELINE_INDICATOR_ROW_CLASS)}
    />
  );
}
