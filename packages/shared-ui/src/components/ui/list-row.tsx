import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "../../lib/utils";
import { INSET_FOCUS_RING_CLASS } from "./focus-ring";
import { LIST_HOVER_TRANSITION } from "./motion";

/**
 * One choice in a list that sits beside what it opens. It is as tall as a
 * sidebar row and grows for a second line. For a link, pass `asChild` and
 * `aria-current="page"`.
 */
export const ListRow = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & {
    /** The row whose content is open. */
    selected?: boolean;
    asChild?: boolean;
  }
>(
  (
    {
      selected = false,
      asChild = false,
      "aria-current": ariaCurrent = selected ? "true" : undefined,
      className,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : "button";

    return (
      <Comp
        ref={ref}
        {...(asChild ? {} : { type: "button" as const })}
        data-slot="list-row"
        aria-current={ariaCurrent}
        className={cn(
          "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-row px-2 py-1 text-left text-sm text-foreground hover:bg-state-hover active:bg-state-active disabled:pointer-events-none disabled:opacity-50 aria-[current=page]:bg-state-active aria-[current=true]:bg-state-active pointer-coarse:min-h-9 max-md:pointer-coarse:min-h-10 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
          LIST_HOVER_TRANSITION,
          INSET_FOCUS_RING_CLASS,
          className,
        )}
        {...props}
      />
    );
  },
);

ListRow.displayName = "ListRow";
