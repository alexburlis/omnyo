import * as React from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";

import { cn } from "../../lib/utils";
import { FOCUS_RING_CLASS } from "./focus-ring.js";

const RadioGroup = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>
>(({ className, ...props }, ref) => {
  return (
    <RadioGroupPrimitive.Root
      className={cn("grid gap-2", className)}
      {...props}
      ref={ref}
    />
  );
});

RadioGroup.displayName = RadioGroupPrimitive.Root.displayName;

const RadioGroupItem = React.forwardRef<
  React.ElementRef<typeof RadioGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>
>(({ className, ...props }, ref) => {
  return (
    <RadioGroupPrimitive.Item
      ref={ref}
      className={cn(
        "relative aspect-square h-4 w-4 rounded-full border border-input shadow-xs transition-colors duration-(--motion-duration-base) after:content-[''] after:absolute after:-inset-1 pointer-coarse:after:-inset-3.5 aria-invalid:border-destructive in-aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-(--system-accent) data-[state=checked]:bg-(--system-accent)",
        FOCUS_RING_CLASS,
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator
        forceMount
        className="flex items-center justify-center transition-[opacity,scale] duration-(--motion-duration-base) ease-(--motion-ease-snappy) motion-reduce:transition-opacity data-[state=unchecked]:scale-95 data-[state=unchecked]:opacity-0"
      >
        <span
          data-slot="radio-dot"
          className="size-1.5 rounded-full bg-(--system-accent-foreground)"
        />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
});

RadioGroupItem.displayName = RadioGroupPrimitive.Item.displayName;

export { RadioGroup, RadioGroupItem };
