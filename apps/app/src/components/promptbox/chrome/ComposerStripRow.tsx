import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";

export const COMPOSER_STRIP_CELL_CLASS =
  "flex h-full min-h-9 w-full min-w-0 flex-1 items-center gap-1.5 px-3 text-xs max-md:min-h-10";

export interface ComposerStripButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  drawerOpen?: boolean;
  showChevron?: boolean;
  children: ReactNode;
}

export function ComposerStripButton({
  drawerOpen,
  showChevron = drawerOpen !== undefined,
  className,
  children,
  type = "button",
  ...props
}: ComposerStripButtonProps) {
  return (
    <button
      type={type}
      aria-expanded={drawerOpen}
      className={cn(
        COMPOSER_STRIP_CELL_CLASS,
        "cursor-pointer text-left hover:bg-state-hover aria-expanded:bg-state-active",
        CONTROL_HOVER_TRANSITION,
        INSET_FOCUS_RING_CLASS,
        className,
      )}
      {...props}
    >
      {children}
      {showChevron ? (
        <Icon
          name="ChevronUp"
          className={cn(
            "ml-auto size-3.5 shrink-0 text-muted-foreground",
            DISCLOSURE_CHEVRON_TRANSITION,
            drawerOpen && "rotate-180",
          )}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
}

export function ComposerStripRow({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn(COMPOSER_STRIP_CELL_CLASS, className)} {...props}>
      {children}
    </div>
  );
}
