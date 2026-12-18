import * as React from "react";
import * as HoverCardPrimitive from "@radix-ui/react-hover-card";

import { usePortalScopeProps } from "../../lib/portal-scope";
import { cn } from "../../lib/utils";
import { FLOATING_POPOVER_MOTION } from "./motion";

const HoverCard = HoverCardPrimitive.Root;

const HoverCardTrigger = HoverCardPrimitive.Trigger;

const HoverCardContent = React.forwardRef<
  React.ElementRef<typeof HoverCardPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof HoverCardPrimitive.Content>
>(({ className, align = "center", sideOffset = 4, ...props }, ref) => (
  <HoverCardPrimitive.Portal>
    <HoverCardPrimitive.Content
      ref={ref}
      {...usePortalScopeProps()}
      collisionPadding={8}
      hideWhenDetached
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 w-64 max-w-(--radix-hover-card-content-available-width) max-h-(--radix-hover-card-content-available-height) overflow-auto rounded-xl bg-(--material-raised) backdrop-filter-(--material-raised-filter) p-4 text-popover-foreground shadow-(--material-shadow-raised) outline-none origin-(--radix-hover-card-content-transform-origin)",
        FLOATING_POPOVER_MOTION,
        className,
      )}
      {...props}
    />
  </HoverCardPrimitive.Portal>
));

HoverCardContent.displayName = HoverCardPrimitive.Content.displayName;

export { HoverCard, HoverCardTrigger, HoverCardContent };
