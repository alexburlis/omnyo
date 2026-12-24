import * as React from "react";
import * as TogglePrimitive from "@radix-ui/react-toggle";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";
import {
  ACTION_BASE_CLASS,
  ACTION_HOVER_CLASS,
  TOGGLE_SIZE_CLASS,
} from "./control-styles.js";
import { TOGGLE_COLOR_TRANSITION } from "./motion.js";

const toggleVariants = cva(
  `${ACTION_BASE_CLASS} font-medium ${TOGGLE_COLOR_TRANSITION} ${ACTION_HOVER_CLASS} data-[state=on]:bg-accent data-[state=on]:text-accent-foreground`,
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border border-input bg-transparent shadow-sm",
      },
      size: TOGGLE_SIZE_CLASS,
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

const Toggle = React.forwardRef<
  React.ElementRef<typeof TogglePrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TogglePrimitive.Root> &
    VariantProps<typeof toggleVariants>
>(({ className, variant, size, ...props }, ref) => (
  <TogglePrimitive.Root
    ref={ref}
    className={cn(toggleVariants({ variant, size, className }))}
    {...props}
  />
));

Toggle.displayName = TogglePrimitive.Root.displayName;

export { Toggle, toggleVariants };
