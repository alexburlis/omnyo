import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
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
  PluginFooterCenterCards,
  PluginFooterSidebarCards,
  PluginSidebarFooterCards,
} from "@/components/plugin/PluginSidebarFooterCards";
import {
  APP_FOOTER_ACTION_CLASS,
  PluginSidebarFooterDisclosure,
  PluginSidebarFooterItems,
} from "@/components/plugin/PluginSidebarFooterItems";
import { AccountCornerButton } from "@/components/layout/AccountCornerButton";
import { LazySidebarFooterCustomize } from "@/components/sidebar/LazySidebarFooterCustomize";
import { NAV_RAIL_WIDTH_CLASS } from "@/components/sidebar/navRailWidth";
import {
  useSidebarFooterBuiltInActions,
  useSidebarFooterState,
} from "@/components/sidebar/SidebarFooterState";
import { SidebarPluginAttentionGlyph } from "@/components/sidebar/SidebarPluginAttentionGlyph";
import { useNeedsYou } from "@/components/notifications/NeedsYouHost";
import { needsYouBellLabel } from "@/lib/needs-you-model";
import { SidebarUpdatesBadge } from "@/components/sidebar/SidebarUpdatesBadge";
import {
  SidebarMenu,
  useIsSidebarFramed,
  useSidebar,
  useSidebarWidth,
} from "@/components/ui/sidebar.js";
import { useConnectionProblem } from "@/hooks/useConnectionProblem";
import {
  setPreferredTheme,
  useThemePreference,
} from "@/hooks/useTheme";
import { useTeamMe } from "@/lib/team";
import { appCommandTarget } from "@/lib/app-command-targets";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { getNeedsYouRouteIntent } from "@/lib/route-intent-preload";
import { getSettingsSectionRoutePath } from "@/components/settings/settings-sections";
import { openSettingsDestination } from "./AccountContextMenu";

function noop(): void {}

function AppFooterConnection() {
  const { problem, status } = useConnectionProblem();
  const navigate = useNavigate();
  const desktop = getOmnyoDesktopInfo();
  const detailsId = useId();

  return (
    <>
      <span role="status" className="sr-only">
        {problem?.title ?? ""}
      </span>
      {problem === null ? null : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <span className="inline-flex">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    aria-label={problem.title}
                    aria-describedby={detailsId}
                    data-connection-state={status.state}
                    className="flex h-6 shrink-0 items-center gap-1.5 font-medium text-warning-text"
                  >
                    <Icon
                      name="AlertTriangle"
                      aria-hidden="true"
                      className="size-3"
                    />
                    {problem.label}
                    <span id={detailsId} className="sr-only">
                      {problem.details.join(". ")}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" align="end">
                  <span className="block font-medium">{problem.title}</span>
                  {problem.details.map((detail) => (
                    <span key={detail} className="block">
                      {detail}
                    </span>
                  ))}
                </TooltipContent>
              </Tooltip>
            </span>
          </ContextMenuTrigger>
          <ContextMenuContent
            size="default"
            aria-label={truncateMenuLabel(`${problem.title} actions`)}
          >
            {status.host ? (
              <ContextMenuItem
                onSelect={() => {
                  if (!status.host) return;
                  void copyToClipboardWithToast(status.host, {
                    successMessage: "Server address copied",
                    errorMessage: "Failed to copy server address",
                  });
                }}
              >
                <Icon name="Copy" aria-hidden />
                Copy server address
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem
              onSelect={() =>
                openSettingsDestination(
                  getSettingsSectionRoutePath("machines"),
                  navigate,
                )
              }
            >
              <Icon name="Laptop" aria-hidden />
              Machines settings
            </ContextMenuItem>
            {desktop?.openServerDaemonLogs ? (
              <ContextMenuItem
                onSelect={() => desktop.openServerDaemonLogs?.()}
              >
                <Icon name="FileText" aria-hidden />
                Open server logs
              </ContextMenuItem>
            ) : null}
            {desktop?.reloadWindow ? (
              <ContextMenuItem onSelect={() => desktop.reloadWindow?.()}>
                <Icon name="RefreshCw" aria-hidden />
                Reload window
              </ContextMenuItem>
            ) : null}
          </ContextMenuContent>
        </ContextMenu>
      )}
    </>
  );
}

function isInside(container: HTMLElement | null, target: EventTarget | null) {
  return container !== null && target instanceof Node
    ? container.contains(target)
    : false;
}

const CENTER_CLEARANCE_PX = 16;

interface FooterRegions {
  bar: HTMLElement | null;
  start: HTMLElement | null;
  center: HTMLElement | null;
  end: HTMLElement | null;
}

function fitsBarCenter({ bar, start, center, end }: FooterRegions): boolean {
  if (bar === null || center === null) return false;

  const barRect = bar.getBoundingClientRect();
  const middle = barRect.left + barRect.width / 2;
  const half = center.getBoundingClientRect().width / 2;
  const startEnd = start?.getBoundingClientRect().right ?? barRect.left;
  const endStart = end?.getBoundingClientRect().left ?? barRect.right;

  return (
    startEnd + CENTER_CLEARANCE_PX <= middle - half &&
    middle + half + CENTER_CLEARANCE_PX <= endStart
  );
}

function useFitsBarCenter({ bar, start, center, end }: FooterRegions): boolean {
  const [fits, setFits] = useState(false);

  useLayoutEffect(() => {
    const measure = () => setFits(fitsBarCenter({ bar, start, center, end }));

    measure();

    const observer = new ResizeObserver(measure);

    for (const element of [bar, start, center, end]) {
      if (element !== null) observer.observe(element);
    }

    return () => observer.disconnect();
  }, [bar, start, center, end]);

  return fits;
}

export interface AppFooterProps {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}

export function AppFooter({
  isSettingsActive,
  settingsToggleRoutePath,
}: AppFooterProps) {
  const isCompactViewport = useIsCompactViewport();

  if (isCompactViewport) return null;

  return (
    <DesktopAppFooter
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    />
  );
}

function DesktopAppFooter({
  isSettingsActive,
  settingsToggleRoutePath,
}: AppFooterProps) {
  const isFramed = useIsSidebarFramed();
  const teamMeQuery = useTeamMe();

  const showOwnerBadges =
    teamMeQuery.data?.role === "owner" &&
    !(teamMeQuery.data === undefined && teamMeQuery.isLoading);

  const { open: isSidebarOpen, toggleSidebar } = useSidebar();
  const navigate = useNavigate();
  const themePreference = useThemePreference();
  const sidebarWidth = useSidebarWidth();
  const footer = useSidebarFooterState();
  const builtInActions = useSidebarFooterBuiltInActions(noop);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [start, setStart] = useState<HTMLDivElement | null>(null);
  const [center, setCenter] = useState<HTMLDivElement | null>(null);
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  const [items, setItems] = useState<HTMLUListElement | null>(null);
  const centered = useFitsBarCenter({ bar, start, center, end });
  const focusContentOnOpenRef = useRef(false);
  const [isReordering, setIsReordering] = useState(false);

  const { disclosure, isCustomizing, finishCustomizing, closeCustomizing } =
    footer;

  const isPopoverOpen = isCustomizing || disclosure.activeItem !== null;
  const handleDisclosureCommand = disclosure.handleCommand;

  const handleUserDisclosureCommand = useCallback<
    typeof handleDisclosureCommand
  >(
    (itemKey, command, sequence) => {
      focusContentOnOpenRef.current = sequence === undefined;
      handleDisclosureCommand(itemKey, command, sequence);
    },
    [handleDisclosureCommand],
  );

  const handlePopoverOpenChange = useCallback(
    (open: boolean) => {
      if (open) return;

      if (isCustomizing) {
        closeCustomizing();

        return;
      }

      disclosure.close();
    },
    [closeCustomizing, disclosure, isCustomizing],
  );

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <footer
          ref={setBar}
          data-app-footer=""
          data-testid="app-footer"
          className={cn(
            "@container/app-footer fixed inset-x-0 z-10 flex select-none items-stretch text-xs text-muted-foreground",
            "top-[calc(var(--omnyo-shell-height)_-_var(--omnyo-app-footer-height)_-_env(safe-area-inset-bottom))] h-[calc(var(--omnyo-app-footer-height)_+_env(safe-area-inset-bottom))]",
            "pr-[calc(var(--omnyo-window-frame-lip)_+_env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]",
            isFramed
              ? "bg-transparent"
              : "border-t-[0.5px] border-(--material-line) bg-(--material-chrome)",
          )}
        >
      <div
        ref={setStart}
        data-testid="app-footer-start"
        className={cn(
          "flex shrink-0 items-stretch",
          isFramed && "pl-(--omnyo-corner-avatar-offset)",
        )}
        style={
          isSidebarOpen
            ? { width: `calc(${sidebarWidth} - env(safe-area-inset-left))` }
            : undefined
        }
      >
        <div
          data-testid="app-footer-settings-cell"
          className={cn(
            "flex shrink-0 items-center justify-center",
            NAV_RAIL_WIDTH_CLASS,
            isFramed && "relative -top-(--omnyo-corner-avatar-lift)",
          )}
        >
          <AccountCornerButton
            isSettingsActive={isSettingsActive}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
        </div>
        {isSidebarOpen ? (
          <div
            data-testid="app-footer-sidebar-cell"
            data-footer-region="sidebar"
            className={cn(
              "flex items-center",
              isFramed
                ? "ml-[calc((var(--omnyo-rail-item-pitch)_-_var(--omnyo-nav-rail-width))_/_2)] w-(--omnyo-rail-item-pitch) shrink-0 justify-center"
                : "min-w-0 flex-1 px-2",
            )}
          >
            <PluginFooterSidebarCards />
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-3 pr-1 pl-2">
        <div
          ref={setCenter}
          data-footer-center={centered ? "centered" : "inline"}
          className={cn(
            "flex shrink-0 items-center gap-4 empty:hidden",
            centered
              ? "absolute top-0 bottom-[env(safe-area-inset-bottom)] left-1/2 z-[1] -translate-x-1/2"
              : "ml-1",
          )}
        >
          <PluginFooterCenterCards />
        </div>
        <div
          ref={setEnd}
          data-testid="app-footer-end"
          className="ml-auto flex h-full min-w-0 items-center gap-3"
        >
          <div className="-mx-2 flex h-full min-w-0 items-center overflow-hidden px-2">
            <PluginSidebarFooterCards placement="footer" />
          </div>
          <Popover open={isPopoverOpen} onOpenChange={handlePopoverOpenChange}>
            <PopoverAnchor asChild>
              <SidebarMenu
                ref={setItems}
                aria-label="Footer actions"
                className="w-auto min-w-6 shrink-0 flex-row items-center justify-end gap-1"
              >
                <PluginSidebarFooterItems
                  placement="footer"
                  onCustomize={footer.startCustomizing}
                  activeDisclosureKey={disclosure.activeKey}
                  onDisclosureCommand={handleUserDisclosureCommand}
                  builtInActions={builtInActions}
                />
                {showOwnerBadges ? (
                  <>
                    <SidebarPluginAttentionGlyph
                      className={APP_FOOTER_ACTION_CLASS}
                    />
                    <SidebarUpdatesBadge compact />
                  </>
                ) : null}
                <StatusBarNotificationBell />
              </SidebarMenu>
            </PopoverAnchor>
            <PopoverContent
              side="top"
              align="end"
              sideOffset={6}
              className={cn(
                "w-80 max-w-[calc(100vw_-_2rem)] bg-sidebar p-1 text-sidebar-foreground",
                isCustomizing && "max-h-[50svh] overflow-y-auto",
              )}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onOpenAutoFocus={(event) => {
                if (isCustomizing || !focusContentOnOpenRef.current) {
                  event.preventDefault();
                }

                focusContentOnOpenRef.current = false;
              }}
              onEscapeKeyDown={(event) => {
                if (event.defaultPrevented) return;
                event.preventDefault();

                if (isCustomizing) {
                  if (!isReordering) finishCustomizing();

                  return;
                }

                disclosure.dismiss();
              }}
              onInteractOutside={(event) => {
                if (isInside(items, event.target)) {
                  event.preventDefault();
                }
              }}
            >
              {isCustomizing ? (
                <LazySidebarFooterCustomize
                  placement="footer"
                  onDone={finishCustomizing}
                  onReorderingChange={setIsReordering}
                />
              ) : (
                <PluginSidebarFooterDisclosure
                  placement="footer"
                  item={disclosure.activeItem}
                  onDismiss={disclosure.dismiss}
                />
              )}
            </PopoverContent>
          </Popover>
          <AppFooterConnection />
        </div>
      </div>
    </footer>
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label="Status bar actions">
        <ContextMenuItem onSelect={toggleSidebar}>
          <Icon name="PanelLeft" aria-hidden />
          {isSidebarOpen ? "Hide sidebar" : "Show sidebar"}
        </ContextMenuItem>
        <ContextMenuItem onSelect={footer.startCustomizing}>
          <Icon name="SlidersHorizontal" aria-hidden />
          Customize footer
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Icon name="Palette" aria-hidden />
            Theme
          </ContextMenuSubTrigger>
          <ContextMenuSubContent size="compact">
            <ContextMenuRadioGroup
              value={themePreference}
              onValueChange={(value) => {
                if (
                  value === "light" ||
                  value === "dark" ||
                  value === "system"
                ) {
                  setPreferredTheme(value);
                }
              }}
            >
              <ContextMenuRadioItem value="system">System</ContextMenuRadioItem>
              <ContextMenuRadioItem value="light">Light</ContextMenuRadioItem>
              <ContextMenuRadioItem value="dark">Dark</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() =>
            openSettingsDestination(settingsToggleRoutePath, navigate)
          }
        >
          <Icon name="Settings" aria-hidden />
          Open Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function StatusBarNotificationBell() {
  const { counts, pageOpen, openPage, refresh } = useNeedsYou();
  const navigate = useNavigate();
  const label = needsYouBellLabel(counts.total, counts.failed);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="inline-flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="status-bar-notifications"
                {...appCommandTarget("notifications.open")}
                aria-label={label}
                aria-pressed={pageOpen}
                className={cn(APP_FOOTER_ACTION_CLASS, "relative")}
                {...getNeedsYouRouteIntent()}
                onClick={openPage}
              >
                <Icon name="Bell" className="size-4" />
                {counts.total > 0 ? (
                  <span
                    aria-hidden="true"
                    data-testid="status-bar-notifications-dot"
                    data-tone={counts.failed > 0 ? "failed" : "attention"}
                    className={cn(
                      "pointer-events-none absolute top-0.5 right-0.5 size-[7px] rounded-full",
                      counts.failed > 0 ? "bg-destructive" : "bg-warning",
                    )}
                  />
                ) : null}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{label}</TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label="Notifications actions">
        <ContextMenuItem onSelect={openPage}>
          <Icon name="Bell" aria-hidden />
          Open notifications
        </ContextMenuItem>
        <ContextMenuItem onSelect={refresh}>
          <Icon name="RefreshCw" aria-hidden />
          Refresh
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() =>
            openSettingsDestination(
              getSettingsSectionRoutePath("general"),
              navigate,
            )
          }
        >
          <Icon name="Settings" aria-hidden />
          Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
