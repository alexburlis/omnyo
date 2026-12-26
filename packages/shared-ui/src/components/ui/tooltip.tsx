import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cn } from "../../lib/utils";
import {
  usePortalScopeProps,
  useTransientOpenState,
} from "../../lib/portal-scope";
import { HOVER_DELAY_MS, TOOLTIP_MOTION } from "./motion.js";
import { FLOATING_PLACEMENT } from "./surface-styles.js";
import { isLastInputKeyboard } from "./overlay-trigger.js";

export const TOOLTIP_DELAY_MS = HOVER_DELAY_MS.tooltip;

export const TOOLTIP_SKIP_DELAY_MS = HOVER_DELAY_MS.tooltipSkip;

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

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root {...props} {...useTransientOpenState(props)} />;
}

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
    avoidCollisions = FLOATING_PLACEMENT.avoidCollisions,
    className,
    collisionPadding = FLOATING_PLACEMENT.collisionPadding,
    hideWhenDetached = true,
    sideOffset = FLOATING_PLACEMENT.tooltipOffset,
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
          "z-50 max-w-[min(20rem,var(--radix-tooltip-content-available-width))] overflow-hidden rounded-md omnyo-glass-popover px-2.5 py-1 text-caption leading-[14px] text-popover-foreground break-words origin-(--radix-tooltip-content-transform-origin)",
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
