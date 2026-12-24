import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { Fragment, type ReactElement, type ReactNode } from "react";
import type { KeyboardCommandId } from "@omnyo/domain";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { appCommandTarget } from "@/lib/app-command-targets";
import { buttonVariants } from "@omnyo/shared-ui/button";
import { COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";

const SPLIT_BUTTON_TOOLBAR_CLASS = COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS;

function OptionalTooltip({
  children,
  content,
  wrapTrigger = false,
}: {
  children: ReactElement;
  content?: string;
  wrapTrigger?: boolean;
}) {
  if (!content) {
    return children;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {wrapTrigger ? (
          <span className="inline-flex">{children}</span>
        ) : (
          children
        )}
      </TooltipTrigger>
      <TooltipContent>{content}</TooltipContent>
    </Tooltip>
  );
}

interface SplitButtonAction {
  ariaKeyshortcuts?: string;
  command?: KeyboardCommandId;
  groupLabel?: string;
  label: string;
  onSelect: () => void;
  content?: ReactNode;
}

interface SplitButtonProps {
  primaryAction: SplitButtonAction;
  secondaryActions: SplitButtonAction[];
  disabled?: boolean;
  className?: string;
  /** Classes for the wrapper around both halves, e.g. one shared hover surface. */
  groupClassName?: string;
  primaryClassName?: string;
  triggerClassName?: string;
  triggerLabel?: string;
  primaryTooltip?: string;
  triggerTooltip?: string;
  mobileTitle?: string;
  defaultOpen?: boolean;
  modal?: boolean;
}

function SplitButton({
  primaryAction,
  secondaryActions,
  disabled = false,
  className,
  groupClassName,
  primaryClassName,
  triggerClassName,
  triggerLabel = "More actions",
  primaryTooltip,
  triggerTooltip,
  mobileTitle,
  defaultOpen,
  modal,
}: SplitButtonProps) {
  const base = cn(
    buttonVariants({ variant: "outline", size: "sm" }),
    SPLIT_BUTTON_TOOLBAR_CLASS,
    className,
  );

  const primaryButton = (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        base,
        "origin-right rounded-r-none border-r-0 pr-1 focus-visible:z-10",
        primaryClassName,
      )}
      aria-label={primaryAction.label}
      aria-keyshortcuts={primaryAction.ariaKeyshortcuts}
      {...(primaryAction.command
        ? appCommandTarget(primaryAction.command)
        : {})}
      onClick={primaryAction.onSelect}
    >
      {primaryAction.content ?? primaryAction.label}
    </button>
  );

  const menuTrigger = (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        disabled={disabled}
        className={cn(
          base,
          "origin-left rounded-l-none border-l-0 px-1 focus-visible:z-10",
          "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
          triggerClassName,
        )}
        aria-label={triggerLabel}
      >
        <Icon name="ChevronDown" className="size-3" />
      </button>
    </DropdownMenuTrigger>
  );

  return (
    <div className={cn("inline-flex items-center", groupClassName)}>
      <OptionalTooltip content={primaryTooltip}>
        {primaryButton}
      </OptionalTooltip>
      <DropdownMenu defaultOpen={defaultOpen} modal={modal}>
        <OptionalTooltip content={triggerTooltip} wrapTrigger>
          {menuTrigger}
        </OptionalTooltip>
        <DropdownMenuContent
          align="end"
          sideOffset={FLOATING_PLACEMENT.gap.joined}
          mobileTitle={mobileTitle}
        >
          {secondaryActions.map((action, index) => {
            const previousAction = secondaryActions[index - 1];

            const showGroupLabel =
              action.groupLabel !== undefined &&
              action.groupLabel !== previousAction?.groupLabel;

            return (
              <Fragment key={action.label}>
                {showGroupLabel ? (
                  <>
                    {index > 0 ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuLabel>{action.groupLabel}</DropdownMenuLabel>
                  </>
                ) : null}
                <DropdownMenuItem
                  onSelect={action.onSelect}
                  textValue={action.label}
                >
                  {action.content ?? action.label}
                </DropdownMenuItem>
              </Fragment>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export { SplitButton };

export type { SplitButtonAction };
