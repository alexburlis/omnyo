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
import { useTeamMe } from "@/lib/team";
import { useLocation } from "react-router-dom";
import {
  classifyOpenIntent,
  type OpenIntent,
} from "@/components/ui/app-route-anchor";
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

const RAIL_SPACE_CHIP_CLASS = cn(
  "relative flex h-7 w-9 items-center justify-center rounded-[10px]",
  "transition-[background-color,box-shadow] duration-(--motion-duration-fast) ease-(--motion-ease-standard)",
  "pointer-fine:group-active/space:bg-[image:linear-gradient(var(--state-active),var(--state-active))]",
);

const RAIL_SPACE_CHIP_ACTIVE_CLASS = cn(
  "bg-state-active shadow-[inset_0_0_0_0.5px_color-mix(in_oklab,var(--ink)_10%,transparent),inset_0_1px_0_var(--material-highlight)]",
  "before:absolute before:top-1/2 before:-left-2 before:h-5 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground",
);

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

  const isSidebarOpen = useSidebarDesktopOpen();
  const isCompactViewport = useIsSidebarCompactViewport();
  const { setOpen: setSidebarOpen } = useSidebarActions();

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

  const open = (intent: OpenIntent | null) => {
    if (intent === null || item?.isDisabled || item?.isLoading) return;

    if (intent === "here" && !isCompactViewport && !isSidebarOpen)
      setSidebarOpen(true);

    if (intent === "beside") split.openInSplit();
    else if (intent === "tab") split.openInTab();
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
                onClick={(event) => open(classifyOpenIntent(event))}
                className={cn(
                  "group/space relative h-12 w-10 shrink-0 flex-col gap-0.5 rounded-[10px] p-0 text-(--chrome-foreground) hover:bg-transparent hover:text-foreground pointer-fine:active:not-data-[state=open]:bg-none focus-visible:ring-2 aria-[current=page]:text-foreground",
                )}
              >
                <span
                  data-rail-badge-face
                  className={cn(
                    RAIL_SPACE_CHIP_CLASS,
                    active
                      ? RAIL_SPACE_CHIP_ACTIVE_CLASS
                      : "group-hover/space:bg-state-hover",
                  )}
                >
                  <Icon
                    name={
                      id === "agents"
                        ? "Sparkles"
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
                <span
                  className={cn(
                    "text-(length:--omnyo-rail-caption-size) leading-3",
                    active ? "font-semibold" : "font-medium",
                  )}
                >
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
