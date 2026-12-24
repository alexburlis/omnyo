import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "../../lib/utils";
import { SPACE, type Space } from "./surface-styles.js";

export type LayoutProps = ComponentPropsWithoutRef<"div"> & {
  asChild?: boolean;
  gap?: Space;
  inset?: Space;
  /** Space before the group, independent of the gaps between its children. */
  before?: Space;
};

function layout(name: string, direction: string) {
  const Group = forwardRef<HTMLDivElement, LayoutProps>(
    ({ asChild, gap = "control", inset, before, className, ...props }, ref) => {
      const Root = asChild ? Slot : "div";

      return (
        <Root
          ref={ref}
          className={cn(
            "flex min-w-0",
            direction,
            SPACE[gap].gap,
            inset && SPACE[inset].inset,
            before && SPACE[before].before,
            className,
          )}
          {...props}
        />
      );
    },
  );

  Group.displayName = name;

  return Group;
}

export const Stack = layout("Stack", "flex-col");

export const Inline = layout("Inline", "items-center");
