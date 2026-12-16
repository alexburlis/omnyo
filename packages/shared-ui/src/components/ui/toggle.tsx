import * as React from "react";
import * as TogglePrimitive from "@radix-ui/react-toggle";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";
import { FOCUS_RING_CLASS } from "./focus-ring";

const toggleVariants = cva(
  `${FOCUS_RING_CLASS} inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-accent data-[state=on]:text-accent-foreground [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 [&_[data-icon-root]]:shrink-0`,
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border border-input bg-transparent shadow-sm",
      },
      size: {
        default:
          "h-9 min-w-9 px-2 max-md:pointer-coarse:h-10 max-md:pointer-coarse:min-w-10",
        sm: "h-8 min-w-8 px-1.5 max-md:pointer-coarse:h-9 max-md:pointer-coarse:min-w-9",
        lg: "h-10 min-w-10 px-2.5 max-md:pointer-coarse:h-11 max-md:pointer-coarse:min-w-11",
      },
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
