import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";

import { cn } from "../../lib/utils";
import { Icon } from "../../components/ui/icon.js";
import { FOCUS_RING_CLASS } from "./focus-ring.js";

const Checkbox = React.forwardRef<
  React.ComponentRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      `group peer relative size-4 shrink-0 rounded-sm border border-input shadow-xs transition-colors duration-(--motion-duration-base) after:content-[''] after:absolute after:-inset-1 pointer-coarse:after:-inset-3.5 ${FOCUS_RING_CLASS} aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-(--system-accent) data-[state=checked]:bg-(--system-accent) data-[state=checked]:text-(--system-accent-foreground) data-[state=indeterminate]:border-(--system-accent) data-[state=indeterminate]:bg-(--system-accent) data-[state=indeterminate]:text-(--system-accent-foreground)`,
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      forceMount
      className="flex items-center justify-center text-current transition-[opacity,scale] duration-(--motion-duration-base) ease-(--motion-ease-snappy) motion-reduce:transition-opacity data-[state=unchecked]:scale-95 data-[state=unchecked]:opacity-0"
    >
      <Icon
        name="Check"
        aria-hidden="true"
        className="size-3.5 group-data-[state=indeterminate]:hidden"
      />
      <Icon
        name="Minus"
        aria-hidden="true"
        className="hidden size-3.5 group-data-[state=indeterminate]:block"
      />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));

Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
