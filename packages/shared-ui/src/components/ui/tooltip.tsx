import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { TOOLTIP_MOTION } from "./motion.js";
import { isLastInputKeyboard } from "./overlay-trigger.js";

export const TOOLTIP_DELAY_MS = 700;

export const TOOLTIP_SKIP_DELAY_MS = 500;

function TooltipProvider({
  delayDuration = TOOLTIP_DELAY_MS,
  skipDelayDuration = TOOLTIP_SKIP_DELAY_MS,
  disableHoverableContent = false,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      disableHoverableContent={disableHoverableContent}
      {...props}
    />
  );
}

const Tooltip = TooltipPrimitive.Root;

const TooltipTrigger = React.forwardRef<
  React.ComponentRef<typeof TooltipPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>
>(function TooltipTriggerComponent({ onFocus, ...props }, ref) {
  return (
    <TooltipPrimitive.Trigger
      ref={ref}
      onFocus={(event) => {
        onFocus?.(event);

        if (!event.defaultPrevented && !isLastInputKeyboard()) {
          event.preventDefault();
        }
      }}
      {...props}
    />
  );
});

TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName;

const TooltipContent = React.forwardRef<
  React.ComponentRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(function TooltipContentComponent(
  {
    avoidCollisions = true,
    className,
    collisionPadding = 8,
    hideWhenDetached = true,
    sideOffset = 6,
    ...props
  },
  ref,
) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        ref={ref}
        {...usePortalScopeProps()}
        avoidCollisions={avoidCollisions}
        collisionPadding={collisionPadding}
        hideWhenDetached={hideWhenDetached}
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-w-[min(20rem,var(--radix-tooltip-content-available-width))] overflow-hidden rounded-md bg-(--material-raised) [backdrop-filter:var(--material-raised-filter)] px-2.5 py-1 text-caption leading-[14px] text-popover-foreground shadow-(--material-shadow-raised) break-words origin-(--radix-tooltip-content-transform-origin)",
          TOOLTIP_MOTION,
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
});

TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
