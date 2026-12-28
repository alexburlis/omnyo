import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "./hover-reveal";
import { Icon } from "./icon";

type Overflow = {
  label: string;
  expanded: boolean;
  onExpand: () => void;
  disabled?: boolean;
  size: "sm" | "md";
};

type RowActionsProps = { children: ReactNode } & (
  | { visibility?: "hover" | "always"; overflow?: never }
  | { visibility?: never; overflow: Overflow }
);

export function rowActionContentFade(expanded: boolean) {
  return cn(
    "[--row-fade:linear-gradient(to_left,transparent,black_1rem)]",
    expanded
      ? "mask-(--row-fade)"
      : "group-hover/action-row:mask-(--row-fade) group-focus-within/action-row:mask-(--row-fade) [@media(hover:none)]:mask-(--row-fade)",
  );
}

export function RowActions({
  children,
  visibility,
  overflow,
  ...attributes
}: RowActionsProps) {
  const hiddenAtRest = visibility !== "always" && !overflow?.expanded;

  return (
    <span
      {...attributes}
      data-row-action=""
      className={cn(
        "flex shrink-0 cursor-default items-center gap-0.5",
        hiddenAtRest && [
          "opacity-0 group-hover/action-row:opacity-100 group-focus-within/action-row:opacity-100 has-[[data-state=open]]:opacity-100",
          HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
        ],
        overflow && "-my-1",
        overflow &&
          hiddenAtRest &&
          "pointer-events-none absolute end-0 group-hover/action-row:static group-hover/action-row:pointer-events-auto group-focus-within/action-row:static group-focus-within/action-row:pointer-events-auto has-[[data-state=open]]:static has-[[data-state=open]]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:pointer-events-auto",
      )}
    >
      {overflow ? (
        <CompactActions {...overflow}>{children}</CompactActions>
      ) : (
        children
      )}
    </span>
  );
}

function CompactActions({
  children,
  label,
  expanded,
  onExpand,
  disabled,
  size,
}: Overflow & { children: ReactNode }) {
  const actions = useRef<HTMLSpanElement>(null);
  const focusOnExpand = useRef(false);

  useLayoutEffect(() => {
    if (!expanded || !focusOnExpand.current) return;
    focusOnExpand.current = false;
    actions.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [expanded]);

  return (
    <>
      <span
        ref={actions}
        className={
          expanded ? "contents" : "hidden md:[@media(hover:hover)]:contents"
        }
      >
        {children}
      </span>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn(
          "text-muted-foreground md:[@media(hover:hover)]:hidden",
          size === "sm" ? "size-7" : "size-8",
          expanded && "hidden",
        )}
        disabled={disabled}
        aria-label={label}
        aria-expanded={expanded}
        onClick={(event) => {
          focusOnExpand.current = event.detail === 0;
          onExpand();
        }}
      >
        <Icon name="MoreHorizontal" className="size-4" aria-hidden />
      </Button>
    </>
  );
}
