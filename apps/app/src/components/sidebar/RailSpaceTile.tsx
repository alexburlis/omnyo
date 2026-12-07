import { useCloseMobileSidebar } from "@/components/ui/sidebar";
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
import { useSidebar } from "@/components/ui/sidebar";
import { useTeamMe } from "@/lib/team";
import { useLocation } from "react-router-dom";
import { SPACE_OPEN_APP_COMMAND_IDS } from "@omnyo/domain";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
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
import { railBadgeLabel } from "./rail-badge-data";
import { useSidebarNavigation } from "./SidebarNavigationModel";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import type { SidebarSpace } from "./sidebarScope";
import type { RailAttentionCounts } from "./railAttention";

const SPACES = ["agents", "team", "work", "canvas"];

const PATHS: Record<string, string> = {
  team: "/plugins/team-chat/chat",
  work: "/plugins/tasks/tasks",
  canvas: "/plugins/canvas/p",
};

export function RailSpaceTile({
  id,
  label,
  item,
  agentsActive,
  agentsCounts,
  badge,
  onOpenSpace,
  rememberedRoute,
}: {
  id: SidebarSpace;
  label: string;
  item: SidebarNavigationItem | undefined;
  agentsActive: boolean;
  agentsCounts: Pick<RailAttentionCounts, "needs" | "failed" | "running">;
  badge?: ExperimentalPluginNavPanelBadge;
  onOpenSpace: (space: SidebarSpace) => void;
  rememberedRoute: string;
}) {
  const { pathname } = useLocation();
  const { actions } = useSidebarNavigation();

  const {
    open: isSidebarOpen,
    setOpen: setSidebarOpen,
    isCompactViewport,
  } = useSidebar();

  const isOwner = useTeamMe().data?.role === "owner";
  const closeOnMobile = useCloseMobileSidebar();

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

  const counts =
    id === "agents"
      ? `${agentsCounts.needs} need you · ${agentsCounts.failed} failed · ${agentsCounts.running} running`
      : railBadgeLabel(badge);

  const description = [label, counts, shortcut?.label]
    .filter(Boolean)
    .join(" · ");

  const open = (openInSplit: boolean) => {
    if (item?.isDisabled || item?.isLoading) return;

    if (!openInSplit && !isCompactViewport && !isSidebarOpen)
      setSidebarOpen(true);

    if (openInSplit) split.openInSplit();
    else onOpenSpace(id);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="relative flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={description}
                aria-current={active ? "page" : undefined}
                data-rail-space={id}
                {...appCommandTarget(command)}
                aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                disabled={item?.isDisabled || item?.isLoading}
                aria-busy={item?.isLoading || undefined}
                onPointerEnter={intent.onPointerEnter}
                onFocus={intent.onFocus}
                onPointerDown={composeEventHandlers(
                  split.onPointerDown,
                  intent.onPointerDown,
                )}
                onClick={(event) => open(event.metaKey || event.ctrlKey)}
                className={cn(
                  "relative h-12 w-10 shrink-0 flex-col gap-0.5 rounded-[10px] p-0 text-(--chrome-foreground) hover:bg-state-hover focus-visible:ring-2 aria-[current=page]:bg-state-active aria-[current=page]:text-foreground",
                  active &&
                    "before:absolute before:-left-2 before:h-4 before:w-0.5 before:rounded-full before:bg-foreground",
                )}
              >
                <span
                  data-rail-badge-face
                  className="flex size-6 items-center justify-center"
                >
                  <Icon
                    name={
                      id === "agents"
                        ? "Bot"
                        : id === "team"
                          ? "MessageSquare"
                          : id === "work"
                            ? "ListTodo"
                            : "GridView"
                    }
                    className="size-5"
                    aria-hidden="true"
                  />
                </span>
                <span className="text-(length:--omnyo-rail-caption-size) leading-3 font-medium">
                  {label}
                </span>
                <RailBadge kind="space" badge={badge} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{description}</TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${label} panel options`)}
      >
        <RailSpaceContextMenuItems
          besideDisabled={isCompactViewport || item?.isDisabled || item?.isLoading}
          besideLabel={besideLabel}
          onOpenBeside={() => open(true)}
          onViewDetails={item && isOwner ? () => actions.openDetails(item.id) : undefined}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
