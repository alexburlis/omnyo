import { FLOATING_PLACEMENT } from "./surface-styles.js";
import { type ReactNode, type RefObject } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
  COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
} from "./coarse-pointer-sizing";
import { Icon, type IconName } from "./icon";
import { Input } from "./input";
import {
  MENU_ITEM_LAST_HOVERED_CLASS,
  MenuHoverProvider,
  useMenuItemHover,
} from "./menu-item-hover";
import { LIST_HOVER_TRANSITION } from "./motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "./option-display";
import { blurActiveKeyboardInputWithin } from "./overlay-trigger";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const BRANCH_PICKER_ROW_CLASS_NAME =
  "flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.25 text-left text-xs outline-none hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:text-foreground";

const BRANCH_PICKER_HEADER_BASE_CLASS_NAME =
  "text-xs font-medium text-muted-foreground";

const BRANCH_PICKER_HEADER_STICKY_CLASS_NAME =
  "sticky top-0 z-20 -mx-1 bg-background px-3";

export const BRANCH_PICKER_CONTENT_CLASS_NAME =
  "flex w-full min-w-0 flex-col overflow-hidden p-0 md:w-max md:max-w-[min(18rem,calc(100vw-2rem))] md:max-h-[calc(100vh-6rem)]";

interface BranchPickerSectionHeaderProps {
  label: string;
  subtitle?: string;
  sticky?: boolean;
}

interface BranchPickerRowProps {
  disabled?: boolean;
  icon: IconName;
  selected: boolean;
  title: string;
  onSelect: () => void;
  children: ReactNode;
}

interface BranchPickerSearchProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  enterSelection: string | undefined;
  onEnterSelection: (branch: string) => void;
  onQueryChange: (query: string) => void;
  ariaLabel?: string;
  placeholder?: string;
}

export function BranchPickerSectionHeader({
  label,
  subtitle,
  sticky = true,
}: BranchPickerSectionHeaderProps) {
  const positionClassName = sticky
    ? BRANCH_PICKER_HEADER_STICKY_CLASS_NAME
    : "px-2";

  if (subtitle) {
    return (
      <div
        className={cn(
          BRANCH_PICKER_HEADER_BASE_CLASS_NAME,
          positionClassName,
          "py-1.25 pb-1.5",
        )}
        title={subtitle}
      >
        <div>{label}</div>
        <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
          <span className="min-w-0">{subtitle}</span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        BRANCH_PICKER_HEADER_BASE_CLASS_NAME,
        positionClassName,
        "flex h-7 items-center",
      )}
    >
      {label}
    </div>
  );
}

export function BranchPickerRow({
  disabled,
  icon,
  selected,
  title,
  onSelect,
  children,
}: BranchPickerRowProps) {
  const { hoverProps } = useMenuItemHover();

  return (
    <button
      type="button"
      className={cn(
        BRANCH_PICKER_ROW_CLASS_NAME,
        LIST_HOVER_TRANSITION,
        MENU_ITEM_LAST_HOVERED_CLASS,
        disabled &&
          "cursor-not-allowed text-muted-foreground opacity-60 hover:bg-transparent hover:text-muted-foreground",
      )}
      disabled={disabled}
      title={title}
      onClick={onSelect}
      {...hoverProps}
    >
      <Icon
        name={icon}
        className={cn(
          "text-muted-foreground",
          COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
        )}
      />
      {children}
      <Icon
        name="Check"
        className={cn(
          selected ? "opacity-100" : "opacity-0",
          COARSE_POINTER_ICON_SIZE_SHRINK_CLASS,
        )}
      />
    </button>
  );
}

export function BranchPickerSearch({
  inputRef,
  query,
  enterSelection,
  onEnterSelection,
  onQueryChange,
  ariaLabel,
  placeholder = "Search branches",
}: BranchPickerSearchProps) {
  return (
    <div className="shrink-0 border-b border-border p-1.5">
      <div className="relative">
        <Icon
          name="Search"
          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          aria-label={ariaLabel}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            event.stopPropagation();

            if (enterSelection) onEnterSelection(enterSelection);
          }}
          placeholder={placeholder}
          className="h-8 border-0 bg-transparent pl-8 pr-2 text-xs shadow-none"
        />
      </div>
    </div>
  );
}

export function BranchPickerPopover({
  open,
  onOpenChange,
  disabled = false,
  triggerAriaLabel,
  triggerTitle,
  triggerIcon = "GitMerge",
  triggerPrefix,
  triggerValue,
  mobileTitle,
  contentClassName,
  inputRef,
  query,
  onQueryChange,
  enterSelection,
  onEnterSelection,
  searchAriaLabel,
  searchPlaceholder,
  scrollRef,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  triggerAriaLabel: string;
  triggerTitle: string;
  triggerIcon?: IconName;
  triggerPrefix?: string | null;
  triggerValue: string;
  mobileTitle: string;
  contentClassName?: string;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  enterSelection: string | undefined;
  onEnterSelection: (selection: string) => void;
  searchAriaLabel?: string;
  searchPlaceholder?: string;
  scrollRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      blurActiveKeyboardInputWithin(inputRef.current);
    }

    onOpenChange(nextOpen);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={triggerAriaLabel}
          role="combobox"
          aria-expanded={open}
          className={cn(
            LIST_HOVER_TRANSITION,
            OPTION_BASE_CLASS_NAME,
            OPTION_INTERACTIVE_CLASS_NAME,
            OPTION_MUTED_CLASS_NAME,
          )}
        >
          <span
            className={OPTION_TRIGGER_CONTENT_CLASS_NAME}
            title={triggerTitle}
          >
            <Icon
              name={triggerIcon}
              className={COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS}
            />
            <span className="flex min-w-0 items-baseline gap-1 truncate">
              {triggerPrefix ? (
                <span
                  data-promptbox-hide-compact=""
                  className="shrink-0 text-muted-foreground"
                >
                  {triggerPrefix}
                </span>
              ) : null}
              <span className="min-w-0 truncate font-medium text-foreground">
                {triggerValue}
              </span>
            </span>
          </span>
          <Icon
            name="ChevronDown"
            className={cn(
              "shrink-0 text-muted-foreground",
              COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
            )}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={FLOATING_PLACEMENT.gap.loose}
        collisionPadding={FLOATING_PLACEMENT.edge.wide}
        mobileTitle={mobileTitle}
        autoFocusRef={inputRef}
        className={cn(BRANCH_PICKER_CONTENT_CLASS_NAME, contentClassName)}
      >
        <MenuHoverProvider>
          <BranchPickerSearch
            inputRef={inputRef}
            query={query}
            enterSelection={enterSelection}
            onEnterSelection={onEnterSelection}
            onQueryChange={onQueryChange}
            ariaLabel={searchAriaLabel}
            placeholder={searchPlaceholder}
          />
          <div
            ref={scrollRef}
            className="min-h-0 max-h-[60vh] overflow-y-auto overscroll-contain px-1 pb-1 pt-0 md:h-80"
            onWheel={(event) => event.stopPropagation()}
          >
            {children}
          </div>
        </MenuHoverProvider>
      </PopoverContent>
    </Popover>
  );
}
