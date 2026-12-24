import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";
import {
  ACTION_BASE_CLASS,
  ACTION_HOVER_CLASS,
  BUTTON_SIZE_CLASS,
  CONTROL_LABEL_CLASS,
} from "./control-styles.js";
import { CONTROL_PRESS_FEEDBACK, CONTROL_PRESS_TRANSITION } from "./motion.js";

const buttonVariants = cva(
  `${ACTION_BASE_CLASS} select-none whitespace-nowrap ${CONTROL_LABEL_CLASS} ${CONTROL_PRESS_TRANSITION} disabled:shadow-none`,
  {
    variants: {
      variant: {
        default: `omnyo-glass-button bg-control-primary text-control-primary-foreground shadow-control-primary hover:bg-control-primary-hover ${CONTROL_PRESS_FEEDBACK}`,
        destructive: `bg-destructive text-destructive-foreground shadow-control hover:bg-destructive/90 ${CONTROL_PRESS_FEEDBACK}`,
        outline: `border border-border bg-surface-raised text-foreground shadow-control hover:border-input ${ACTION_HOVER_CLASS} ${CONTROL_PRESS_FEEDBACK}`,
        secondary: `bg-secondary text-secondary-foreground hover:bg-muted ${CONTROL_PRESS_FEEDBACK}`,
        soft: `bg-state-hover text-foreground hover:bg-state-active ${CONTROL_PRESS_FEEDBACK}`,
        ghost: `${CONTROL_PRESS_FEEDBACK} ${ACTION_HOVER_CLASS} aria-pressed:bg-state-active aria-pressed:text-foreground aria-pressed:hover:bg-state-active data-[state=open]:bg-state-active data-[state=open]:text-foreground data-[state=open]:hover:bg-state-active`,
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: BUTTON_SIZE_CLASS,
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title">,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";

    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        data-link-cursor={variant === "link" ? "" : undefined}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";

export { Button, buttonVariants };
