import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";

import { cn } from "../../lib/utils";
import { PROGRESS_FILL_TRANSITION } from "./motion";

/** Pass `value={null}` while the amount of work is unknown. */
const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(({ className, value = 0, ...props }, ref) => {
  const percent = value === null ? null : Math.min(100, Math.max(0, value));

  return (
    <ProgressPrimitive.Root
      ref={ref}
      data-slot="progress"
      value={percent}
      className={cn(
        "relative h-1.5 w-full overflow-hidden rounded-full bg-state-active",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-fill"
        className={cn(
          "h-full rounded-full bg-foreground",
          percent === null
            ? "w-1/3 animate-indeterminate-progress"
            : ["w-full flex-1 origin-left", PROGRESS_FILL_TRANSITION],
        )}
        style={
          percent === null
            ? undefined
            : { transform: `translateX(-${100 - percent}%)` }
        }
      />
    </ProgressPrimitive.Root>
  );
});

Progress.displayName = ProgressPrimitive.Root.displayName;

export { Progress };
