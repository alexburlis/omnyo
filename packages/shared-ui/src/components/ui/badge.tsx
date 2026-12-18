import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex max-w-full items-center rounded-full border text-xs",
  {
    variants: {
      variant: {
        default: "border-transparent bg-foreground text-background",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground",
        outline: "border-border bg-background text-foreground",
      },
      size: {
        default: "px-2 py-0.5",
        sm: "px-1.5 py-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type BadgeVariant = NonNullable<
  VariantProps<typeof badgeVariants>["variant"]
>;

export type BadgeProps = ComponentProps<"span"> &
  VariantProps<typeof badgeVariants>;

/** A short tag that names something. A label that does not fit its width ends in an ellipsis. */
export function Badge({
  className,
  variant,
  size,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      data-type-scale="chrome"
      className={cn(badgeVariants({ variant, size }), className)}
      {...props}
    >
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
