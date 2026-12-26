import { FLOATING_PLACEMENT, FLOATING_PANEL_CLASS } from "./surface-styles.js";
import * as React from "react";
import * as HoverCardPrimitive from "@radix-ui/react-hover-card";

import {
  usePortalScopeProps,
  useTransientOpenState,
} from "../../lib/portal-scope";
import { cn } from "../../lib/utils";
import { FLOATING_POPOVER_MOTION, HOVER_DELAY_MS } from "./motion";

function HoverCard({
  openDelay = HOVER_DELAY_MS.preview,
  closeDelay = HOVER_DELAY_MS.close,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return (
    <HoverCardPrimitive.Root
      openDelay={openDelay}
      closeDelay={closeDelay}
      {...props}
      {...useTransientOpenState(props)}
    />
  );
}

const HoverCardTrigger = HoverCardPrimitive.Trigger;

const HoverCardContent = React.forwardRef<
  React.ElementRef<typeof HoverCardPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof HoverCardPrimitive.Content>
>(
  (
    {
      className,
      align = FLOATING_PLACEMENT.align,
      sideOffset = FLOATING_PLACEMENT.sideOffset,
      ...props
    },
    ref,
  ) => (
    <HoverCardPrimitive.Portal>
      <HoverCardPrimitive.Content
        ref={ref}
        {...usePortalScopeProps()}
        collisionPadding={FLOATING_PLACEMENT.collisionPadding}
        hideWhenDetached
        side={FLOATING_PLACEMENT.side}
        avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          FLOATING_PANEL_CLASS,
          "w-64 origin-(--radix-hover-card-content-transform-origin)",
          FLOATING_POPOVER_MOTION,
          className,
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  ),
);

HoverCardContent.displayName = HoverCardPrimitive.Content.displayName;

export { HoverCard, HoverCardTrigger, HoverCardContent };
