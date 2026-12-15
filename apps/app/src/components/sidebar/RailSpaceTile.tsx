import { useEffect } from "react";
import { useSetAtom } from "jotai";
import {
  useCloseMobileSidebar,
  useIsSidebarCompactViewport,
  useSidebarActions,
  useSidebarDesktopOpen,
} from "@/components/ui/sidebar";
import {
  composeEventHandlers,
  getPluginPanelRouteIntent,
} from "@/lib/route-intent-preload";
import { SplitWorkspaceRoute } from "@/views/SplitWorkspaceRouteSplit";
import { LazyRootComposeView } from "@/views/LazyRootComposeView";
import {
  useOpenBesideLabel,
  usePaneContentSplitDrag,
} from "./usePaneContentSplitDrag";
import { railSpacePaneContent } from "./railSpacePaneContent";
import { hoveredRailSpaceAtom } from "./rail-hover-outline";
import { useTeamMe } from "@/lib/team";
import { useLocation } from "react-router-dom";
import {
  classifyOpenIntent,
  type OpenIntent,
} from "@/components/ui/app-route-anchor";
import { SPACE_OPEN_APP_COMMAND_IDS } from "@omnyo/domain";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RailBadge } from "./RailBadge";
import { RailSpaceContextMenuItems } from "./rail-context-menus";
import {
  railBadgeCount,
  railBadgeHasMark,
  railBadgeLabel,
} from "./rail-badge-data";
import { useSidebarNavigation } from "./SidebarNavigationModel";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import type { SidebarSpace } from "./sidebarScope";

const SPACES: readonly SidebarSpace[] = [
  "agents",
  "bots",
  "team",
  "work",
  "canvas",
];

const PATHS: Partial<Record<SidebarSpace, string>> = {
  bots: "/plugins/automations/automations",
  team: "/plugins/team-chat/chat",
  work: "/plugins/tasks/tasks",
  canvas: "/plugins/canvas/p",
};

function spaceIconName(id: SidebarSpace) {
  switch (id) {
    case "agents":
      return "Sparkles";
    case "bots":
      return "Bot";
    case "team":
      return "MessageSquare";
    case "work":
      return "ListTodo";
    case "canvas":
      return "GridView";
  }
}

export function RailSpaceTile({
  id,
  label,
  item,
  agentsActive,
  isShowing = false,
  openInPaneNumbers = [],
  badge,
  onOpenSpace,
  rememberedRoute,
}: {
  id: SidebarSpace;
  label: string;
  item: SidebarNavigationItem | undefined;
  agentsActive: boolean;
  isShowing?: boolean;
  openInPaneNumbers?: readonly number[];
  badge?: ExperimentalPluginNavPanelBadge;
  onOpenSpace: (space: SidebarSpace) => void;
  rememberedRoute: string;
}) {
  const { pathname } = useLocation();
  const { actions } = useSidebarNavigation();
  const setHoveredRailSpace = useSetAtom(hoveredRailSpaceAtom);

  const isSidebarOpen = useSidebarDesktopOpen();
  const isCompactViewport = useIsSidebarCompactViewport();
  const { setOpen: setSidebarOpen } = useSidebarActions();

  const isOwner = useTeamMe().data?.role === "owner";
  const closeOnMobile = useCloseMobileSidebar();

  useEffect(() => {
    return () => {
      setHoveredRailSpace((current) => (current === id ? null : current));
    };
  }, [id, setHoveredRailSpace]);

  const split = usePaneContentSplitDrag({
    content: railSpacePaneContent(id, rememberedRoute),
    enabled: item === undefined || (!item.isDisabled && !item.isLoading),
    label,
    onNavigate: closeOnMobile,
  });

  const preloadAgents = () => {
    void SplitWorkspaceRoute.preload();
    void LazyRootComposeView.preload();
  };

  const intent =
    item?.pluginId != null
      ? getPluginPanelRouteIntent(item.pluginId)
      : id === "agents"
        ? {
            onPointerEnter: preloadAgents,
            onFocus: preloadAgents,
            onPointerDown: preloadAgents,
          }
        : {};

  const besideLabel = useOpenBesideLabel();
  const command = SPACE_OPEN_APP_COMMAND_IDS[SPACES.indexOf(id)]!;
  const shortcut = useAppCommandShortcut(command);
  const path = PATHS[id];

  const active =
    id === "agents"
      ? agentsActive
      : path !== undefined &&
        (pathname === path || pathname.startsWith(`${path}/`));

  const badgeCount = railBadgeHasMark(badge) ? railBadgeCount(badge) : 0;
  const unreadDot = badge?.dot === true;

  const countText =
    badgeCount > 0
      ? String(badgeCount)
      : unreadDot
        ? railBadgeLabel(badge)
        : "";

  const openInPaneLabel =
    openInPaneNumbers.length > 0
      ? `open in pane ${String(openInPaneNumbers[0])}`
      : "";

  const accessibleName = [label, countText, openInPaneLabel]
    .filter(Boolean)
    .join(" · ");

  const tooltipText = [label, countText, openInPaneLabel, shortcut?.label]
    .filter(Boolean)
    .join(" · ");

  const isOpenInAnotherPane = openInPaneNumbers.length > 0;

  const open = (openIntent: OpenIntent | null) => {
    if (openIntent === null || item?.isDisabled || item?.isLoading) return;

    if (openIntent === "here" && !isCompactViewport && !isSidebarOpen)
      setSidebarOpen(true);

    if (openIntent === "beside") split.openInSplit();
    else if (openIntent === "tab") split.openInTab();
    else onOpenSpace(id);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span role="none" className="relative flex min-w-0">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                role="tab"
                aria-selected={isShowing}
                tabIndex={isShowing ? 0 : -1}
                variant="ghost"
                size="icon"
                aria-label={accessibleName}
                aria-current={active ? "page" : undefined}
                data-rail-space={id}
                data-rail-tile-state={
                  isShowing ? "showing" : isOpenInAnotherPane ? "open" : "idle"
                }
                {...appCommandTarget(command)}
                aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                disabled={item?.isDisabled || item?.isLoading}
                aria-busy={item?.isLoading || undefined}
                onPointerEnter={composeEventHandlers(
                  intent.onPointerEnter,
                  () => setHoveredRailSpace(id),
                )}
                onPointerLeave={() =>
                  setHoveredRailSpace((current) =>
                    current === id ? null : current,
                  )
                }
                onFocus={intent.onFocus}
                onPointerDown={composeEventHandlers(
                  split.onPointerDown,
                  intent.onPointerDown,
                )}
                onClick={(event) => open(classifyOpenIntent(event))}
                className={cn(
                  "group/space relative z-10 size-auto h-[50px] w-full pointer-coarse:size-auto pointer-coarse:h-[50px] pointer-coarse:w-full shrink-0 flex-col gap-1 rounded-[11px] p-0 transition-colors",
                  isShowing
                    ? cn(
                        "text-foreground hover:bg-transparent",
                        isCompactViewport &&
                          "bg-(--rail-thumb) shadow-(--rail-thumb-shadow)",
                      )
                    : cn(
                        "text-(--chrome-foreground) hover:bg-state-hover hover:text-foreground",
                        isOpenInAnotherPane &&
                          "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--ink)_15%,transparent)]",
                      ),
                  "pointer-fine:active:not-data-[state=open]:bg-none",
                  INSET_FOCUS_RING_CLASS,
                )}
              >
                <span
                  data-rail-badge-face
                  className={cn(
                    "relative flex items-center justify-center",
                    isShowing &&
                      "[&_[data-icon-root]]:[fill:color-mix(in_oklab,var(--ink)_18%,transparent)]",
                  )}
                >
                  <Icon
                    name={spaceIconName(id)}
                    className="size-[21px]"
                    aria-hidden="true"
                  />
                </span>
                <span
                  className={cn(
                    "max-w-full truncate px-1 text-(length:--omnyo-rail-caption-size) leading-none max-[360px]:px-0.5",
                    isShowing ? "font-semibold" : "font-medium",
                  )}
                >
                  {label}
                </span>
                <RailBadge
                  kind="space"
                  badge={badge}
                  className="top-[4px] right-auto left-[calc(50%+6px)] h-[15px] min-w-[15px]"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{tooltipText}</TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${label} panel options`)}
      >
        <RailSpaceContextMenuItems
          besideDisabled={
            isCompactViewport || item?.isDisabled || item?.isLoading
          }
          besideLabel={besideLabel}
          onOpenBeside={() => open("beside")}
          onViewDetails={
            item && isOwner ? () => actions.openDetails(item.id) : undefined
          }
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
