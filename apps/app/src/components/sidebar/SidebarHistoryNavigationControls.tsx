import { useCallback } from "react";
import type { AppCommandId } from "@omnyo/domain";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { appCommandTarget } from "@/lib/app-command-targets";
import {
  formatRouteHistoryLabel,
  useRouteStateHistoryNavigation,
  type AppRouteHistoryJumpEntry,
} from "@/lib/app-route-history";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";

interface SidebarHistoryNavigationControlsProps {
  onNavigate?: () => void;
  className?: string;
  showShortcutHints?: boolean;
}

interface SidebarHistoryNavButtonProps {
  command: AppCommandId;
  icon: IconName;
  label: string;
  disabled: boolean;
  entries: readonly AppRouteHistoryJumpEntry[];
  onClick: () => void;
  onJumpToEntry: (index: number) => void;
}

const SIDEBAR_HISTORY_NAV_BUTTON_CLASS = cn(
  "h-7 w-7 rounded-[8px] pointer-coarse:h-8 pointer-coarse:w-9",
  "text-(--chrome-foreground) ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2",
);

function SidebarHistoryNavButton({
  command,
  icon,
  label,
  disabled,
  entries,
  onClick,
  onJumpToEntry,
}: SidebarHistoryNavButtonProps) {
  const shortcut = useAppCommandShortcut(command);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  SIDEBAR_HISTORY_NAV_BUTTON_CLASS,
                  disabled &&
                    "cursor-default opacity-50 hover:bg-transparent hover:text-muted-foreground",
                )}
                onClick={onClick}
                {...appCommandTarget(command)}
                aria-disabled={disabled || undefined}
                aria-label={label}
                aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              >
                <Icon name={icon} aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent className="px-1.5 py-1">
              {label}
              {shortcut ? (
                <>
                  {" "}
                  <kbd className="font-sans leading-4 tabular-nums">
                    {shortcut.label}
                  </kbd>
                </>
              ) : null}
            </TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label={`${label} options`}>
        <ContextMenuItem disabled={disabled} onSelect={onClick}>
          <Icon name={icon} aria-hidden="true" />
          {label}
          {shortcut ? (
            <ContextMenuShortcut>{shortcut.label}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
        {entries.length > 0 ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuLabel>History</ContextMenuLabel>
            {entries.map((entry) => (
              <ContextMenuItem
                key={`${entry.index}:${entry.url}`}
                onSelect={() => onJumpToEntry(entry.index)}
              >
                {truncateMenuLabel(
                  entry.title ?? formatRouteHistoryLabel(entry.url),
                )}
              </ContextMenuItem>
            ))}
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SidebarHistoryNavigationControls({
  onNavigate,
  className,
  showShortcutHints = true,
}: SidebarHistoryNavigationControlsProps) {
  const {
    canGoBack,
    canGoForward,
    backEntries,
    forwardEntries,
    goBack,
    goForward,
    jumpToHistoryIndex,
  } = useRouteStateHistoryNavigation();

  const handleBack = useCallback(() => {
    if (!canGoBack) {
      return;
    }

    goBack();
    onNavigate?.();
  }, [canGoBack, goBack, onNavigate]);

  const handleForward = useCallback(() => {
    if (!canGoForward) {
      return;
    }

    goForward();
    onNavigate?.();
  }, [canGoForward, goForward, onNavigate]);

  const handleJumpToEntry = useCallback(
    (index: number) => {
      jumpToHistoryIndex(index);
      onNavigate?.();
    },
    [jumpToHistoryIndex, onNavigate],
  );

  return (
    <div
      className={cn(
        "relative flex items-center gap-(--omnyo-chrome-control-gap)",
        className,
      )}
    >
      {showShortcutHints ? <SidebarHistoryShortcutHints /> : null}
      <SidebarHistoryNavButton
        command="history.back"
        icon="ChevronLeft"
        label="Back"
        disabled={!canGoBack}
        entries={backEntries}
        onClick={handleBack}
        onJumpToEntry={handleJumpToEntry}
      />
      <SidebarHistoryNavButton
        command="history.forward"
        icon="ChevronRight"
        label="Forward"
        disabled={!canGoForward}
        entries={forwardEntries}
        onClick={handleForward}
        onJumpToEntry={handleJumpToEntry}
      />
    </div>
  );
}

function SidebarHistoryShortcutHints() {
  const back = useAppCommandShortcut("history.back");
  const forward = useAppCommandShortcut("history.forward");

  return (
    <span
      data-sidebar-history-shortcut-hints
      className="pointer-events-none absolute right-full mr-1 flex items-center gap-1"
    >
      <AppCommandShortcutHint shortcut={back} />
      <AppCommandShortcutHint shortcut={forward} />
    </span>
  );
}
