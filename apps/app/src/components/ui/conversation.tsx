import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";

interface ConversationTimelineProps extends ComponentPropsWithoutRef<"div"> {
  children: ReactNode;
  className?: string;
}

export function ConversationTimeline({
  children,
  className,
  ...props
}: ConversationTimelineProps) {
  return (
    <div
      data-conversation-timeline=""
      {...props}
      className={cn(
        "flex min-w-0 flex-col gap-1 [&_button:not(:disabled)]:cursor-pointer",
        className,
      )}
    >
      {children}
    </div>
  );
}
