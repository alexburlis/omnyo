import { forwardRef, type ComponentProps, type ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";

export const RAIL_BUTTON_CLASS = cn(
  "size-(--omnyo-sidebar-control-size) shrink-0 rounded-[10px] p-0 text-(--chrome-foreground) ring-sidebar-ring",
  "hover:bg-state-hover hover:text-sidebar-foreground focus-visible:ring-2",
  "aria-[current=page]:bg-(--rail-thumb) aria-[current=page]:text-foreground aria-[current=page]:shadow-(--rail-thumb-shadow)",
  "data-[state=open]:bg-state-active data-[state=open]:text-sidebar-foreground",
  "[&_[data-icon-root]]:size-(--omnyo-sidebar-control-icon-size)",
);

interface RailButtonProps extends Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "aria-current"
> {
  label: string;
  active?: boolean;
  tooltipSide: "top" | "bottom";
  children: ReactNode;
}

/** An icon button in the sidebar's app strip or footer. */
export const RailButton = forwardRef<HTMLButtonElement, RailButtonProps>(
  (
    { label, active = false, tooltipSide, className, children, ...props },
    ref,
  ) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-current={active ? "page" : undefined}
          className={cn(RAIL_BUTTON_CLASS, className)}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{label}</TooltipContent>
    </Tooltip>
  ),
);

RailButton.displayName = "RailButton";
