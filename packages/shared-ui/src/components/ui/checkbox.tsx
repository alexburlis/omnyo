import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";

import { cn } from "../../lib/utils";
import { Icon } from "../../components/ui/icon.js";
import { CHOICE_BASE_CLASS, CHOICE_MARK_CLASS } from "./control-styles.js";

const Checkbox = React.forwardRef<
  React.ComponentRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      CHOICE_BASE_CLASS,
      "group peer shrink-0 rounded-sm data-[state=checked]:text-(--system-accent-foreground) data-[state=indeterminate]:border-(--system-accent) data-[state=indeterminate]:bg-(--system-accent) data-[state=indeterminate]:text-(--system-accent-foreground)",
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      forceMount
      className={cn(CHOICE_MARK_CLASS, "text-current")}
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
