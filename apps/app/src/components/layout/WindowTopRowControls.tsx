import { useState, type ReactNode } from "react";
import { useInRouterContext } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import {
  SidebarHistoryNavigationControls,
  TOP_ROW_DISABLED_ICON_BUTTON_CLASS,
  TOP_ROW_ICON_BUTTON_CLASS,
} from "@/components/sidebar/SidebarHistoryNavigationControls";
import {
  useOptionalIsSidebarShowing,
  useOptionalSidebarActions,
} from "@/components/ui/sidebar.js";
import { appCommandTarget } from "@/lib/app-command-targets";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  getOmnyoDesktopInfo,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";

function StaticDisabledHistoryButtons() {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          TOP_ROW_ICON_BUTTON_CLASS,
          TOP_ROW_DISABLED_ICON_BUTTON_CLASS,
        )}
        aria-label="Back"
        aria-disabled="true"
      >
        <Icon name="ChevronLeft" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          TOP_ROW_ICON_BUTTON_CLASS,
          TOP_ROW_DISABLED_ICON_BUTTON_CLASS,
        )}
        aria-label="Forward"
        aria-disabled="true"
      >
        <Icon name="ChevronRight" aria-hidden />
      </Button>
    </div>
  );
}

export function WindowTopRowControls({
  placement,
  onNavigate,
}: {
  placement: "sidebar" | "pane-header";
  onNavigate?: () => void;
}) {
  const isSidebarShowing = useOptionalIsSidebarShowing();
  const sidebarActions = useOptionalSidebarActions();
  const inRouter = useInRouterContext();
  const shortcut = useAppCommandShortcut("sidebar.toggle");
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  if (isSidebarShowing === null || sidebarActions === null) return null;

  const isExpanded = isSidebarShowing;

  const toggleLabel = isExpanded ? "Hide sidebar" : "Show sidebar";

  return (
    <TooltipProvider>
      <div
        data-testid="window-top-row-controls"
        data-placement={placement}
        className={cn(
          "flex shrink-0 items-center gap-0.5",
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="window-sidebar-toggle"
              aria-label={toggleLabel}
              aria-expanded={isExpanded}
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              {...appCommandTarget("sidebar.toggle")}
              className={TOP_ROW_ICON_BUTTON_CLASS}
              onClick={sidebarActions.toggleSidebar}
            >
              <Icon name="PanelLeft" aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="px-1.5 py-1">
            {toggleLabel}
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
        {inRouter ? (
          <SidebarHistoryNavigationControls
            showShortcutHints={false}
            onNavigate={onNavigate}
            className="gap-0.5"
          />
        ) : (
          <StaticDisabledHistoryButtons />
        )}
      </div>
    </TooltipProvider>
  );
}

export function WindowLeftColumnTopRow({ children }: { children?: ReactNode }) {
  const isSidebarShowing = useOptionalIsSidebarShowing() ?? false;
  const isCompactViewport = useIsCompactViewport();
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  if (isCompactViewport) return null;

  return (
    <div
      data-testid="window-left-top-row"
      className={cn(
        "@container/toprow flex h-10 shrink-0 items-center gap-1 px-1.5 pt-1",
        usesDesktopChrome && MACOS_WINDOW_DRAG_CLASS,
      )}
    >
      {isSidebarShowing ? (
        <>
          <WindowTopRowControls placement="sidebar" />
          {children}
        </>
      ) : null}
    </div>
  );
}
