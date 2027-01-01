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
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { Icon } from "@omnyo/shared-ui/icon";
import { NavStripItem } from "@omnyo/shared-ui/nav-strip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { useAppCommandShortcuts } from "@/components/commands/AppCommandProvider";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RailIconSize } from "./RailIconSize";
import { RailToolContextMenuItems } from "./rail-context-menus";
import {
  railBadgeCount,
  railBadgeHasMark,
  railBadgeLabel,
  railSpaceBadge,
} from "./rail-badge-data";
import { useSidebarNavigation } from "./SidebarNavigationModel";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import { sidebarSpaceForPath, type SidebarSpace } from "./sidebarScope";

export function RailSpaceTile({
  id,
  label,
  item,
  agentsActive,
  currentSpace,
  isShowing = false,
  openInPaneNumbers = [],
  badge,
  onOpenSpace,
  onOpenComposer,
  onUnpin,
  onCustomize,
  onResetOrder,
  resetOrderDisabled = false,
  isRailDragging = false,
  canEngageSplitDrag,
  onMenuCloseAutoFocus,
  rememberedRoute,
}: {
  id: SidebarSpace;
  label: string;
  item: SidebarNavigationItem | undefined;
  agentsActive: boolean;
  currentSpace?: SidebarSpace;
  isShowing?: boolean;
  openInPaneNumbers?: readonly number[];
  badge?: ExperimentalPluginNavPanelBadge;
  onOpenSpace: (space: SidebarSpace) => void;
  onOpenComposer?: () => void;
  onUnpin?: () => void;
  onCustomize?: () => void;
  onResetOrder?: () => void;
  resetOrderDisabled?: boolean;
  isRailDragging?: boolean;
  canEngageSplitDrag?: () => boolean;
  onMenuCloseAutoFocus: (event: Event) => void;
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
    onNavigate: () => {
      onOpenComposer?.();
      closeOnMobile();
    },
    ...(canEngageSplitDrag ? { canEngage: canEngageSplitDrag } : {}),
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

  const command = SPACE_OPEN_APP_COMMAND_IDS.find(
    (key) => key === `space.open.${id}`,
  );

  const shortcuts = useAppCommandShortcuts(SPACE_OPEN_APP_COMMAND_IDS);
  const shortcut = command && shortcuts.get(command);

  const active =
    currentSpace !== undefined
      ? currentSpace === id
      : id === "agents"
        ? agentsActive
        : sidebarSpaceForPath(pathname) === id;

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

  const open = (openIntent: OpenIntent | null) => {
    if (openIntent === null || item?.isDisabled || item?.isLoading) return;

    if (openIntent === "here" && !isCompactViewport && !isSidebarOpen)
      setSidebarOpen(true);

    if (openIntent === "beside") split.openInSplit();
    else onOpenSpace(id);
  };

  return (
    <ContextMenu nativeMenu={isCompactViewport}>
      <ContextMenuTrigger asChild disabled={isRailDragging}>
        <span role="none">
          <NavStripItem
            icon={<Icon name={NAVIGATION_ICONS[id]} aria-hidden="true" />}
            label={isCompactViewport ? label : ""}
            className={
              isCompactViewport
                ? undefined
                : "size-8.5 min-w-6 shrink gap-0 px-0 pointer-coarse:size-8.5 [&>[data-slot=nav-badge]]:absolute [&>[data-slot=nav-badge]]:top-px [&>[data-slot=nav-badge]]:-right-px"
            }
            aria-label={accessibleName}
            selected={isShowing}
            openElsewhere={openInPaneNumbers.length > 0}
            badge={railSpaceBadge(badge)}
            tooltip={isRailDragging ? null : tooltipText}
            aria-current={active ? "page" : undefined}
            data-rail-space={id}
            {...(command && appCommandTarget(command))}
            aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
            disabled={item?.isDisabled || item?.isLoading}
            aria-busy={item?.isLoading || undefined}
            onPointerEnter={composeEventHandlers(intent.onPointerEnter, () => {
              if (!isRailDragging) setHoveredRailSpace(id);
            })}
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
          />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        scrollable
        onCloseAutoFocus={onMenuCloseAutoFocus}
        size="default"
        aria-label={truncateMenuLabel(`${label} panel options`)}
      >
        <RailToolContextMenuItems
          showOpenBeside
          onCustomize={onCustomize}
          onResetOrder={onResetOrder}
          resetOrderDisabled={resetOrderDisabled}
          onTogglePin={onUnpin}
          togglePinLabel="Unpin"
          openBesideDisabled={
            isCompactViewport || item?.isDisabled || item?.isLoading
          }
          openBesideLabel={besideLabel}
          onOpenBeside={() => open("beside")}
          onViewDetails={
            item && isOwner ? () => actions.openDetails(item.id) : undefined
          }
        />
        {!isCompactViewport && <RailIconSize />}
      </ContextMenuContent>
    </ContextMenu>
  );
}
