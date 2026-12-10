import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@omnyo/shared-ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  MENU_CONTENT_SIZE_CLASSES,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_LABEL_BASE_CLASS,
  MENU_SEPARATOR_BASE_CLASS,
  MENU_SHORTCUT_BASE_CLASS,
} from "@omnyo/shared-ui/menu-styles";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { HEADER_PANE_ACTION_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { useHoverPopover } from "@/components/ui/hooks/use-hover-popover";
import { useBrowserDimmingOverlay } from "@/hooks/useBrowserDimmingModal";
import { appCommandTarget } from "@/lib/app-command-targets";
import type { AppShortcutPresentation } from "@/lib/app-keybindings";
import type { KeyboardCommandId } from "@omnyo/domain";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useRef } from "react";
import type { SplitSide } from "@/lib/split-layout";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { usePaneContext } from "./PaneContext";

const ARRANGEMENT_ACTIONS: ReadonlyArray<{
  label: string;
  side: SplitSide;
}> = [
  { label: "Move left", side: "left" },
  { label: "Move right", side: "right" },
  { label: "Move top", side: "top" },
  { label: "Move bottom", side: "bottom" },
];

const MENU_ITEM_CLASS = cn(
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  "w-full text-left hover:bg-(--system-accent) hover:text-(--system-accent-foreground) focus-visible:bg-(--system-accent) focus-visible:text-(--system-accent-foreground)",
);

const ARRANGEMENT_REGION_CLASS: Record<SplitSide, string> = {
  left: "inset-y-[3px] left-[3px] w-2.5",
  right: "inset-y-[3px] right-[3px] w-2.5",
  top: "inset-x-[3px] top-[3px] h-1.5",
  bottom: "inset-x-[3px] bottom-[3px] h-1.5",
};

export function resolvePaneArrangementLabel({
  isDesktopApp,
  isFullScreen,
}: {
  isDesktopApp: boolean;
  isFullScreen: boolean;
}): string {
  if (isDesktopApp) {
    return isFullScreen ? "Exit Full Screen" : "Full Screen";
  }

  return isFullScreen ? "Restore split" : "Maximize pane";
}

function ArrangementGlyph({ side }: { side: SplitSide }) {
  return (
    <span
      data-pane-arrangement-glyph={side}
      aria-hidden
      className="relative block h-5 w-8 rounded-[5px] border-2 border-current"
    >
      <span
        className={cn(
          "absolute rounded-[2px] bg-current",
          ARRANGEMENT_REGION_CLASS[side],
        )}
      />
    </span>
  );
}

export function PaneMaximizeButton({ className }: { className?: string }) {
  const { isMaximized, onToggleMaximize, onMoveToSide } = usePaneContext();
  const shortcut = useAppCommandShortcut("pane.maximize.toggle");

  if (!onToggleMaximize) return null;

  return (
    <PaneArrangementButton
      className={className}
      command="pane.maximize.toggle"
      isFullScreen={Boolean(isMaximized)}
      onMoveToSide={onMoveToSide ?? undefined}
      onToggleFullScreen={onToggleMaximize}
      shortcut={shortcut ?? undefined}
    />
  );
}

export function PaneArrangementButton({
  className,
  command,
  isFullScreen,
  onMoveToSide,
  onToggleFullScreen,
  shortcut,
}: {
  className?: string;
  command: KeyboardCommandId;
  isFullScreen: boolean;
  onMoveToSide?: (side: SplitSide) => void;
  onToggleFullScreen: () => void;
  shortcut?: AppShortcutPresentation;
}) {
  const {
    open: hoverOpen,
    triggerHoverProps,
    contentHoverProps,
    handleOpenChange,
  } = useHoverPopover({ openDelayMs: 400, closeDelayMs: 100 });

  const label = resolvePaneArrangementLabel({
    isDesktopApp: getOmnyoDesktopInfo() !== null,
    isFullScreen,
  });

  const accessibleLabel = shortcut ? `${label} (${shortcut.label})` : label;
  const menuOpen = !isFullScreen && hoverOpen;
  const menuRef = useRef<HTMLDivElement>(null);

  const focusFirstMenuItem = () => {
    window.setTimeout(() => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }, 0);
  };

  const handleTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (event.key !== "ArrowDown" || isFullScreen) return;
    event.preventDefault();
    handleOpenChange(true);
    focusFirstMenuItem();
  };

  useBrowserDimmingOverlay(menuOpen);

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
        CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
        className,
      )}
      {...appCommandTarget(command)}
      aria-label={accessibleLabel}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      aria-pressed={isFullScreen}
      aria-haspopup={!isFullScreen ? "menu" : undefined}
      aria-expanded={!isFullScreen ? menuOpen : undefined}
      onKeyDown={handleTriggerKeyDown}
      onClick={() => {
        handleOpenChange(false);
        onToggleFullScreen();
      }}
      {...(!isFullScreen ? triggerHoverProps : {})}
    >
      <Icon name={isFullScreen ? "Minimize2" : "Maximize2"} />
    </Button>
  );

  if (isFullScreen) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="bottom">
          <span>{label}</span>
          {shortcut ? ` (${shortcut.label})` : ""}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Popover open={menuOpen} onOpenChange={handleOpenChange}>
      <PopoverAnchor asChild>{button}</PopoverAnchor>
      <PopoverContent
        ref={menuRef}
        role="menu"
        aria-label="Pane arrangement"
        side="bottom"
        align="end"
        sideOffset={6}
        className={cn(MENU_CONTENT_SIZE_CLASSES.wide, "space-y-1 p-[5px]")}
        onKeyDown={(event) => {
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
              '[role="menuitem"]:not(:disabled)',
            ),
          );

          if (items.length === 0) return;

          const index = items.indexOf(
            document.activeElement as HTMLButtonElement,
          );

          if (event.key === "ArrowDown" || event.key === "ArrowRight") {
            event.preventDefault();
            items[(index + 1) % items.length]?.focus();
          } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
            event.preventDefault();
            items[(index - 1 + items.length) % items.length]?.focus();
          } else if (event.key === "Home") {
            event.preventDefault();
            items[0]?.focus();
          } else if (event.key === "End") {
            event.preventDefault();
            items[items.length - 1]?.focus();
          }
        }}
        {...contentHoverProps}
      >
        <button
          type="button"
          role="menuitem"
          className={MENU_ITEM_CLASS}
          onClick={() => {
            handleOpenChange(false);
            onToggleFullScreen();
          }}
        >
          <Icon name="Maximize2" />
          <span className="flex-1">{label}</span>
          {shortcut ? (
            <span className={MENU_SHORTCUT_BASE_CLASS}>{shortcut.label}</span>
          ) : null}
        </button>
        {onMoveToSide ? (
          <div>
            <div role="separator" className={MENU_SEPARATOR_BASE_CLASS} />
            <div className={MENU_LABEL_BASE_CLASS}>Move</div>
            <div
              className="grid grid-cols-4 gap-1 px-1 pb-0.5"
              aria-label="Move pane"
            >
              {ARRANGEMENT_ACTIONS.map((action) => (
                <Tooltip key={action.side}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={action.label}
                      className={cn(
                        "flex h-11 cursor-pointer items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:text-foreground",
                        INSET_FOCUS_RING_CLASS,
                      )}
                      onClick={() => {
                        handleOpenChange(false);
                        onMoveToSide(action.side);
                      }}
                    >
                      <ArrangementGlyph side={action.side} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{action.label}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
