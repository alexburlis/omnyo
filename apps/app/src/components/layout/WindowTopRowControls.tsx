import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useState } from "react";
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
import { useProjectRailCatalog } from "@/components/sidebar/project-rail-catalog";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import {
  useOptionalIsSidebarShowing,
  useOptionalSidebarActions,
} from "@/components/ui/sidebar.js";
import { appCommandTarget } from "@/lib/app-command-targets";
import { NEEDS_YOU_ROUTE_PATH } from "@/lib/needs-you-model";
import {
  getOmnyoDesktopInfo,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";

const TOP_ROW_ICON_BUTTON_CLASS = cn(
  "h-7 w-7 shrink-0 rounded-[8px] p-0",
  "text-(--chrome-foreground) ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2",
);

function NeedsYouPillConnected() {
  const { inbox } = useProjectRailCatalog();
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  const { needs, failed } = inbox;

  if (needs === 0 && failed === 0) return null;

  const accessibleLabel = `Needs you: ${needs}. Failed: ${failed}.`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <RouteAnchor
          href={NEEDS_YOU_ROUTE_PATH}
          data-testid="needs-you-pill"
          aria-label={accessibleLabel}
          className={cn(
            "inline-flex h-[26px] shrink-0 items-center gap-2 rounded-[13px] border border-border-hairline bg-(--canvas) px-2.5 text-xs leading-none font-semibold text-foreground tabular-nums transition-colors hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-ring",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
        >
          {needs > 0 ? (
            <span
              data-needs-you-count=""
              className="inline-flex items-center gap-1"
            >
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-attention"
              />
              <span>{needs}</span>
            </span>
          ) : null}
          {failed > 0 ? (
            <span
              data-failed-count=""
              className="inline-flex items-center gap-1"
            >
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-destructive"
              />
              <span>{failed}</span>
            </span>
          ) : null}
        </RouteAnchor>
      </TooltipTrigger>
      <TooltipContent className="px-1.5 py-1">{accessibleLabel}</TooltipContent>
    </Tooltip>
  );
}

export function NeedsYouPill() {
  const queryClient = useContext(QueryClientContext);

  if (!queryClient) return null;

  return <NeedsYouPillConnected />;
}

function StaticDisabledHistoryButtons() {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(TOP_ROW_ICON_BUTTON_CLASS, "cursor-default opacity-50")}
        aria-label="Back"
        aria-disabled="true"
      >
        <Icon name="ChevronLeft" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(TOP_ROW_ICON_BUTTON_CLASS, "cursor-default opacity-50")}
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
          "flex min-w-0 items-center gap-1",
          placement === "sidebar" && "w-full",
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
            className="gap-1"
          />
        ) : (
          <StaticDisabledHistoryButtons />
        )}
        {placement === "sidebar" ? (
          <div className="ml-auto flex shrink-0 items-center">
            <NeedsYouPill />
          </div>
        ) : (
          <NeedsYouPill />
        )}
      </div>
    </TooltipProvider>
  );
}

export function WindowLeftColumnTopRow() {
  const isSidebarShowing = useOptionalIsSidebarShowing() ?? false;
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  if (!isSidebarShowing) return null;

  return (
    <div
      data-testid="window-left-top-row"
      className={cn(
        "flex h-14 shrink-0 items-center pt-2",
        isSidebarShowing && "pl-[84px] pr-3",
        usesDesktopChrome && MACOS_WINDOW_DRAG_CLASS,
      )}
    >
      {isSidebarShowing ? <WindowTopRowControls placement="sidebar" /> : null}
    </div>
  );
}
