import { useOpenBesideLabel } from "./usePaneContentSplitDrag";
import {
  forwardRef,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  RAIL_JUMP_APP_COMMAND_IDS,
  SPACE_OPEN_APP_COMMAND_IDS,
} from "@omnyo/domain";
import { DndContext, type DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useLocation, useNavigate } from "react-router-dom";
import { useAtom, useStore } from "jotai";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@omnyo/shared-ui/popover";
import { useSidebarSortable } from "@omnyo/shared-ui/sortable-motion";
import { useSidebarReorderDnd } from "@omnyo/shared-ui/use-sidebar-reorder-dnd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  AccountContextMenu,
  openSettingsDestination,
} from "@/components/layout/AccountContextMenu";
import {
  classifyOpenIntent,
  type OpenIntent,
  useOptionalRouteNavigation,
  useOptimisticPathname,
} from "@/components/ui/app-route-anchor.js";
import {
  useIsSidebarFramed,
  useSidebarActions,
  useSidebarDesktopOpen,
} from "@/components/ui/sidebar.js";
import { AppCommandShortcutPill } from "@/components/commands/AppCommandShortcutHint";
import {
  useAppCommandShortcut,
  useIndexedAppCommandHandlers,
} from "@/components/commands/AppCommandProvider";
import {
  CHROME_ROW_HEIGHT_CLASS,
  getOmnyoDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import {
  getPluginPanelRoutePluginId,
  getRootComposeRoutePath,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import {
  FRAMED_RAIL_BOTTOM_SPACING_CLASS,
  NAV_RAIL_WIDTH_CLASS,
} from "./navRailWidth";
import { ProjectRailTiles } from "./ProjectRail";
import { useProjectRailCatalog } from "./project-rail-catalog";
import { useRailFolderDrop } from "./useRailFolderDrop";
import {
  useSidebarScope,
  useSetSidebarScope,
  useLocationProject,
  INBOX_SIDEBAR_SCOPE,
  type SidebarScope,
  useSidebarProjectRoutes,
  useSidebarSpaceRoutes,
  sidebarSpaceForPaneContent,
  sidebarSpaceForPath,
  sidebarSpaceRoute,
  type SidebarSpace,
  SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
} from "./sidebarScope";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import {
  activateTab,
  findPane,
  getActiveContent,
  listPanes,
  paneContentRoute,
  setFocus,
} from "@/lib/split-layout";
import { SidebarNavigationCustomize } from "./SidebarNavigationCustomize";
import {
  SidebarNavigationIcon,
  useSidebarNavigation,
  useSidebarNavigationSplit,
} from "./SidebarNavigationModel";
import { SidebarTouchSensor } from "./sidebarTouchSensor";
import {
  getPrimaryPluginNavPanels,
  NEW_THREAD_NAVIGATION_ITEM_ID,
  CANVAS_NAVIGATION_ITEM_ID,
  PLUGINS_NAVIGATION_ITEM_ID,
  sidebarNavigationItemCommandProps,
  type SidebarNavigationItem,
} from "./sidebarNavigationItems";
import { appCommandTarget } from "@/lib/app-command-targets";
import {
  RAIL_SEPARATOR_CLASS,
  railFadeMaskStyle,
  useRailScrollFades,
} from "./useRailOverflow";
import { PROJECT_LIST_ACTION_BUTTON_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";
import { getSettingsRouteIntent } from "@/views/settings-view-split";
import {
  composeEventHandlers,
  getPluginPanelRouteIntent,
  getPluginsRouteIntent,
} from "@/lib/route-intent-preload";
import { useIsChatOnlyMember } from "@/lib/team";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { railHiddenSpacesAtom } from "@/components/plugin/pluginNavSidebarAtoms";
import { RailToolContextMenuItems } from "./rail-context-menus";
import { RailSpaceTile } from "./RailSpaceTile";
import { RailBadge } from "./RailBadge";
import {
  aggregateRailBadges,
  railAttentionBadge,
  railBadgeLabel,
} from "./rail-badge-data";
import { useRailPluginBadges } from "./useRailPluginBadges";
import { PluginFooterSidebarCards } from "@/components/plugin/PluginSidebarFooterCards";
import { RailToolsLauncher } from "./RailToolsLauncher";
import { useRailToolPins } from "./useRailToolPins";
import { useRailToolFold } from "./useRailToolFold";

export interface NavRailCustomizeState {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

const RAIL_ICON_CLASS = "size-(--omnyo-sidebar-control-icon-size)";

const RAIL_SCROLL_CLASS =
  "min-h-0 w-full overflow-y-auto overscroll-y-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

const RAIL_MENU_SIDE_OFFSET = 12;

const RAIL_BUTTON_CLASS = cn(
  "size-(--omnyo-sidebar-control-size) shrink-0 rounded-[10px] p-0 text-(--chrome-foreground) ring-sidebar-ring",
  "hover:bg-state-hover hover:text-sidebar-foreground focus-visible:ring-2",
  "aria-[current=page]:bg-state-active aria-[current=page]:text-foreground aria-[current=page]:shadow-[inset_0_0_0_0.5px_color-mix(in_oklab,var(--ink)_10%,transparent),inset_0_1px_0_var(--material-highlight)]",
  "data-[state=open]:bg-state-active data-[state=open]:text-sidebar-foreground",
  "[&_[data-icon-root]]:size-(--omnyo-sidebar-control-icon-size)",
);

interface RailButtonProps extends Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "aria-current"
> {
  label: string;
  active?: boolean;
  children: ReactNode;
}

const RailButton = forwardRef<HTMLButtonElement, RailButtonProps>(
  ({ label, active = false, className, children, ...props }, ref) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-current={active ? "page" : undefined}
          className={cn(RAIL_BUTTON_CLASS, className)}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  ),
);

RailButton.displayName = "RailButton";

export function PrimaryPluginNavUnreadDot() {
  const entries = usePluginNavPanelChrome();
  const { badges, observers } = useRailPluginBadges(entries);

  const badge = aggregateRailBadges(
    getPrimaryPluginNavPanels(entries)
      .map(({ chrome }) => badges.get(`${chrome.pluginId}/${chrome.id}`))
      .filter((value) => value !== undefined),
  );

  return (
    <>
      {observers}
      <RailBadge kind="tool" badge={badge} />
    </>
  );
}

interface RailItemProps {
  item: SidebarNavigationItem;
  onCustomize: () => void;
  onMenuCloseAutoFocus: (event: Event) => void;
  badge?: ExperimentalPluginNavPanelBadge;
  onUnpin: () => void;
}

function RailItem({
  item,
  onCustomize,
  onMenuCloseAutoFocus,
  badge,
  onUnpin,
}: RailItemProps) {
  const { activeItemId, actions } = useSidebarNavigation();
  const split = useSidebarNavigationSplit(item.id);
  const besideLabel = useOpenBesideLabel();
  const [disablePending, setDisablePending] = useState(false);
  const isPluginItem = item.pluginId !== null;

  const intent =
    item.pluginId !== null
      ? getPluginPanelRouteIntent(item.pluginId)
      : item.id === PLUGINS_NAVIGATION_ITEM_ID
        ? getPluginsRouteIntent()
        : {};

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="flex" data-nav-rail-item={item.id}>
          <RailButton
            label={[item.label, railBadgeLabel(badge)]
              .filter(Boolean)
              .join(" · ")}
            active={item.id === activeItemId}
            disabled={item.isDisabled}
            aria-busy={item.isLoading || undefined}
            aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
            {...sidebarNavigationItemCommandProps(item)}
            className={cn(
              "relative size-7 rounded-md [&_[data-icon-root]]:size-4",
              item.isLoading && "opacity-60",
            )}
            {...split.splitProps}
            onPointerEnter={intent.onPointerEnter}
            onFocus={intent.onFocus}
            onPointerDown={composeEventHandlers(
              split.splitProps.onPointerDown,
              intent.onPointerDown,
            )}
            onClick={(event) => {
              const open = classifyOpenIntent(event);

              if (open === null) return;

              actions.activate(item.id, {
                open,
                openInSplit: open === "beside",
              });
            }}
          >
            <span
              data-rail-badge-face
              className="flex size-7 items-center justify-center"
            >
              <SidebarNavigationIcon icon={item.icon} className="size-4" />
            </span>
            <RailBadge kind="tool" badge={badge} />
          </RailButton>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(
          isPluginItem
            ? `${item.label} panel options`
            : `${item.label} options`,
        )}
        onCloseAutoFocus={onMenuCloseAutoFocus}
      >
        <RailToolContextMenuItems
          showOpenBeside={isPluginItem && split.isAvailable}
          openBesideLabel={besideLabel}
          onOpenBeside={() => actions.activate(item.id, { openInSplit: true })}
          onViewDetails={
            isPluginItem ? () => actions.openDetails(item.id) : undefined
          }
          togglePinLabel="Unpin from rail"
          onTogglePin={onUnpin}
          onCustomize={onCustomize}
          disablePending={disablePending}
          onDisable={
            isPluginItem
              ? () => {
                  setDisablePending(true);
                  actions
                    .disablePlugin(item.id)
                    .catch(() => {})
                    .finally(() => setDisablePending(false));
                }
              : undefined
          }
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

const RAIL_WIGGLE_PHASES_MS = [0, -90, -40, -130] as const;

const RAIL_REORDER_KEY_SHORTCUTS = "Alt+ArrowUp Alt+ArrowDown";

function ArrangeableRailItem({
  item,
  index,
  onMove,
}: {
  item: SidebarNavigationItem;
  index: number;
  onMove: (direction: -1 | 1) => void;
}) {
  const { dragBindings, setNodeRef, style } = useSidebarSortable({
    id: item.id,
    disabled: false,
  });

  const pointerListeners = Object.fromEntries(
    Object.entries(dragBindings.listeners ?? {}).filter(
      ([name]) => name !== "onKeyDown",
    ),
  );

  return (
    <span
      ref={setNodeRef}
      style={style}
      className="flex"
      data-nav-rail-item={item.id}
      data-nav-rail-arranging="true"
    >
      <Button
        ref={dragBindings.setActivatorNodeRef}
        type="button"
        variant="ghost"
        size="icon"
        {...pointerListeners}
        aria-label={item.label}
        aria-keyshortcuts={RAIL_REORDER_KEY_SHORTCUTS}
        onKeyDown={(event) => {
          if (!event.altKey) return;

          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            onMove(event.key === "ArrowUp" ? -1 : 1);
          }
        }}
        data-dragging={dragBindings.isDragging || undefined}
        className={cn(
          RAIL_BUTTON_CLASS,
          "size-7 rounded-md [&_[data-icon-root]]:size-4 omnyo-rail-wiggle cursor-grab touch-none text-sidebar-foreground active:cursor-grabbing data-dragging:bg-state-active",
        )}
        style={{
          animationDelay: `${RAIL_WIGGLE_PHASES_MS[index % RAIL_WIGGLE_PHASES_MS.length]}ms`,
        }}
      >
        <SidebarNavigationIcon icon={item.icon} className={RAIL_ICON_CLASS} />
      </Button>
    </span>
  );
}

function ArrangeableRailItems({
  items,
  onMove,
}: {
  items: readonly SidebarNavigationItem[];
  onMove: (id: string, beforeId: string) => void;
}) {
  const railOrder = items;

  const { dndContextProps } = useSidebarReorderDnd({
    onDragEnd: (event: DragEndEvent) => {
      if (
        typeof event.active.id !== "string" ||
        typeof event.over?.id !== "string"
      )
        return;
      onMove(event.active.id, event.over.id);
    },
    touchSensor: SidebarTouchSensor,
  });

  return (
    <DndContext {...dndContextProps}>
      <SortableContext
        items={railOrder.map((item) => item.id)}
        strategy={verticalListSortingStrategy}
      >
        {railOrder.map((item, index) => (
          <ArrangeableRailItem
            key={item.id}
            item={item}
            index={index}
            onMove={(direction) => {
              const neighbor = railOrder[index + direction];

              if (neighbor) onMove(item.id, neighbor.id);
            }}
          />
        ))}
      </SortableContext>
    </DndContext>
  );
}

export function AppNavRail({
  isAppMode,
  customize,
}: {
  isAppMode: boolean;
  customize: NavRailCustomizeState;
}) {
  const { items, activeItemId, actions } = useSidebarNavigation();
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const customizeAfterMenuCloseRef = useRef(false);
  const projectScrollRef = useRef<HTMLDivElement>(null);
  const projectListRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const destinationsRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const store = useStore();
  const routeNavigation = useOptionalRouteNavigation();
  const optimisticPathname = useOptimisticPathname();
  const currentPathname = optimisticPathname ?? location.pathname;
  const isChatOnlyMember = useIsChatOnlyMember();

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const isFramed = useIsSidebarFramed();
  const isCompactViewport = useIsCompactViewport();

  const isSidebarOpen = useSidebarDesktopOpen();
  const { setOpen: setSidebarOpen } = useSidebarActions();

  const catalog = useProjectRailCatalog();
  const sidebarScope = useSidebarScope();
  const spaceRoutes = useSidebarSpaceRoutes();
  const projectHomeRoute = useSidebarProjectRoutes();
  const setRootComposeProjectId = useSetRootComposeProjectId();
  const setSidebarScope = useSetSidebarScope();
  const locationProject = useLocationProject();
  const navPanelChrome = usePluginNavPanelChrome();
  const folderDrop = useRailFolderDrop(!isChatOnlyMember);

  const [hiddenSpaces, setHiddenSpaces] = useAtom(railHiddenSpacesAtom);
  const { badges, observers } = useRailPluginBadges(navPanelChrome);
  const projectFades = useRailScrollFades(projectScrollRef, projectListRef);

  const spaceKeys = [
    "team-chat/chat",
    "tasks/tasks",
    CANVAS_NAVIGATION_ITEM_ID,
  ];

  const toolItems = items.filter(
    (item) =>
      item.action.kind === "open-plugin-panel" && !spaceKeys.includes(item.id),
  );

  const primaryToolKeys = getPrimaryPluginNavPanels(navPanelChrome)
    .map(({ chrome }) => `${chrome.pluginId}/${chrome.id}`)
    .filter((id) => !spaceKeys.includes(id));

  const { pinnedKeys, togglePin, movePin } = useRailToolPins(
    toolItems,
    primaryToolKeys,
  );

  const toolsById = new Map(toolItems.map((item) => [item.id, item]));
  const pinned = pinnedKeys.flatMap((id) => toolsById.get(id) ?? []);

  const visibleCount = useRailToolFold({
    railRef,
    projectListRef,
    projectScrollRef,
    projectCount: catalog.entries.length,
    totalPinned: pinned.length,
  });

  const visible = pinned.slice(0, visibleCount);

  const foldedBadge = aggregateRailBadges(
    pinned.slice(visibleCount).flatMap((item) => badges.get(item.id) ?? []),
  );

  /** Agents is the all-projects view; an open project lights its own tile. */
  const isHomeActive =
    sidebarScope.kind === "inbox" &&
    sidebarSpaceForPath(currentPathname) === "agents" &&
    isAppMode &&
    getPluginPanelRoutePluginId(currentPathname) === null &&
    (activeItemId === null || activeItemId === NEW_THREAD_NAVIGATION_ITEM_ID);

  const currentRoutePath =
    optimisticPathname !== null && optimisticPathname !== location.pathname
      ? optimisticPathname
      : `${location.pathname}${location.search}${location.hash}`;

  const isArranging = customize.isOpen && !isCompactViewport;

  const reservesChromeRow =
    !isFramed && shouldUseMacosDesktopChrome(desktopInfo);

  const isThreadListShowing = isCompactViewport || isSidebarOpen;
  const navigateTo = routeNavigation?.navigate ?? navigate;

  const scrollVisibleSidebarToTop = () => {
    if (typeof document === "undefined") return;

    const containers = document.querySelectorAll<HTMLElement>(
      '[data-sidebar="content"]',
    );

    for (const container of containers) {
      if (container.closest('[style*="display: none"]')) continue;
      container.scrollTop = 0;
    }
  };

  const openSpace = (space: SidebarSpace, scope = sidebarScope) => {
    if (!isThreadListShowing) setSidebarOpen(true);
    const route = sidebarSpaceRoute(space, spaceRoutes, scope);

    if (route !== currentRoutePath)
      void navigateTo(route, { state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE });
  };

  const handleOpenSpace = (space: SidebarSpace) => {
    const layout = store.get(splitLayoutAtom);

    if (layout !== null) {
      const focusedPane = findPane(layout.root, layout.focusedPaneId);

      if (
        focusedPane !== null &&
        sidebarSpaceForPaneContent(getActiveContent(focusedPane)) === space
      ) {
        if (!isThreadListShowing) setSidebarOpen(true);
        scrollVisibleSidebarToTop();

        return;
      }

      const panes = listPanes(layout.root);

      const activeElsewhere = panes.find(
        (pane) =>
          pane.paneId !== layout.focusedPaneId &&
          sidebarSpaceForPaneContent(getActiveContent(pane)) === space,
      );

      if (activeElsewhere !== undefined) {
        const next = setFocus(layout, activeElsewhere.paneId);

        if (next !== layout) store.set(splitLayoutAtom, next);
        void navigateTo(paneContentRoute(getActiveContent(activeElsewhere)), {
          replace: true,
          state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
        });

        return;
      }

      const orderedPanes =
        focusedPane !== null
          ? [
              focusedPane,
              ...panes.filter((pane) => pane.paneId !== focusedPane.paneId),
            ]
          : panes;

      for (const pane of orderedPanes) {
        const backgroundTab = pane.tabs.find(
          (tab) =>
            tab.tabId !== pane.activeTabId &&
            sidebarSpaceForPaneContent(tab.content) === space,
        );

        if (backgroundTab !== undefined) {
          const next = activateTab(layout, pane.paneId, backgroundTab.tabId);

          if (next !== layout) store.set(splitLayoutAtom, next);
          void navigateTo(paneContentRoute(backgroundTab.content), {
            replace: true,
            state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
          });

          return;
        }
      }
    }

    if (space !== "agents") {
      openSpace(space);

      return;
    }

    setSidebarScope(INBOX_SIDEBAR_SCOPE);
    openSpace("agents", INBOX_SIDEBAR_SCOPE);
  };

  /**
   * A project tile opens the project and never closes it. Switching projects
   * keeps Team, Work, Canvas and tool pages, which follow the open project.
   * Clicking the open project, or any project from chats or Settings, shows
   * its chats: the last one opened in it, or its new-chat composer.
   */
  const openProject = (projectId: string) => {
    const scope: SidebarScope = { kind: "project", projectId };

    const isOpenProject =
      sidebarScope.kind === "project" && sidebarScope.projectId === projectId;

    setSidebarScope(scope);
    const activeSpace = sidebarSpaceForPath(currentPathname);

    if (!isOpenProject && activeSpace !== null && activeSpace !== "agents") {
      openSpace(activeSpace, scope);

      return;
    }

    if (
      !isOpenProject &&
      activeSpace === null &&
      getPluginPanelRoutePluginId(currentPathname) !== null
    )
      return;

    if (!isThreadListShowing) setSidebarOpen(true);

    const isShowingProject =
      activeSpace === "agents" &&
      (locationProject === null
        ? isOpenProject
        : locationProject.projectId === projectId);

    if (isShowingProject) {
      if (currentPathname === getRootComposeRoutePath())
        setRootComposeProjectId(projectId);

      return;
    }

    const route = projectHomeRoute(projectId);

    if (route === null) setRootComposeProjectId(projectId);
    const target = route ?? getRootComposeRoutePath();

    if (target !== currentRoutePath)
      void navigateTo(target, {
        state: SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE,
      });
  };

  const agentsCounts = catalog.inbox;

  const spaces = [
    ...(!isChatOnlyMember
      ? [{ id: "agents" as const, label: "Agents", item: undefined }]
      : []),
    ...(
      [
        { id: "team", label: "Team", key: "team-chat/chat" },
        { id: "work", label: "Work", key: "tasks/tasks" },
        { id: "canvas", label: "Canvas", key: CANVAS_NAVIGATION_ITEM_ID },
      ] as const
    ).flatMap((space) => {
      const item = items.find((candidate) => candidate.id === space.key);

      return item &&
        !(space.id === "canvas" && isChatOnlyMember) &&
        !hiddenSpaces.includes(space.id as "team" | "canvas")
        ? [{ ...space, item }]
        : [];
    }),
  ];

  useIndexedAppCommandHandlers(SPACE_OPEN_APP_COMMAND_IDS, (index) => {
    const id = ["agents", "team", "work", "canvas"][index];

    const target = railRef.current?.querySelector<HTMLButtonElement>(
      `button[data-rail-space="${id}"]`,
    );

    if (!target || target.disabled) return false;
    target.click();

    return true;
  });

  useIndexedAppCommandHandlers(RAIL_JUMP_APP_COMMAND_IDS, (index) => {
    const target = railRef.current?.querySelectorAll<HTMLButtonElement>(
      "button[data-rail-scope-target]",
    )[index];

    if (!target || target.disabled) return false;
    target.click();
    target.scrollIntoView?.({ block: "nearest" });

    return true;
  });

  const requestCustomize = () => {
    customizeAfterMenuCloseRef.current = true;
  };

  const handleMenuCloseAutoFocus = (event: Event) => {
    if (!customizeAfterMenuCloseRef.current) return;
    customizeAfterMenuCloseRef.current = false;
    event.preventDefault();
    customize.onOpenChange(true);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(
            event.target,
            'button, a, [role="button"], [role="link"]',
          )
        }
      >
        <div
          ref={railRef}
          data-testid="app-nav-rail"
          onDragOver={folderDrop.onDragOver}
          onDrop={folderDrop.onDrop}
          className={cn(
            "relative z-10 flex min-h-0 flex-1 flex-col [--omnyo-rail-caption-size:10px] pointer-coarse:[--omnyo-rail-caption-size:11px]",
            NAV_RAIL_WIDTH_CLASS,
            isFramed
              ? "[--omnyo-rail-surface:var(--window-backdrop)]"
              : "[--omnyo-rail-surface:var(--canvas)]",
            !isFramed &&
              "-mt-[env(safe-area-inset-top)] pt-[env(safe-area-inset-top)] shadow-[inset_-0.5px_0_0_var(--material-line)] group-data-[collapsible=rail]:shadow-none",
          )}
        >
          {observers}
          {reservesChromeRow ? (
            <div
              aria-hidden="true"
              className={cn(
                CHROME_ROW_HEIGHT_CLASS,
                "shrink-0",
                MACOS_WINDOW_DRAG_CLASS,
              )}
            />
          ) : null}
          <nav
            aria-label="Primary navigation"
            className={cn(
              "flex min-h-0 flex-1 flex-col items-center pb-2",
              isFramed ? FRAMED_RAIL_BOTTOM_SPACING_CLASS : "md:pb-1.75",
              !reservesChromeRow && !isFramed && "pt-2 max-md:pt-3",
            )}
          >
            <Popover
              open={customize.isOpen}
              onOpenChange={customize.onOpenChange}
            >
              <div
                className={cn(
                  "flex shrink-0 flex-col items-center gap-1 pb-1.5",
                  isFramed ? "-mt-0.75" : "pt-1",
                )}
              >
                {spaces.map((space) => (
                  <RailSpaceTile
                    key={space.id}
                    id={space.id}
                    label={space.label}
                    item={space.item}
                    agentsActive={isHomeActive}
                    agentsCounts={agentsCounts}
                    badge={
                      space.id === "agents"
                        ? railAttentionBadge(agentsCounts)
                        : space.id === "team"
                          ? badges.get("team-chat/chat")
                          : undefined
                    }
                    onOpenSpace={handleOpenSpace}
                    rememberedRoute={sidebarSpaceRoute(
                      space.id,
                      spaceRoutes,
                      sidebarScope,
                    )}
                  />
                ))}
              </div>
              {!isChatOnlyMember ? (
                <div
                  aria-hidden="true"
                  data-testid="nav-rail-projects-separator"
                  className={RAIL_SEPARATOR_CLASS}
                />
              ) : null}
              {isChatOnlyMember ? (
                <div className="flex-1" />
              ) : (
                <div
                  ref={projectScrollRef}
                  data-testid="nav-rail-projects"
                  data-overflowing={projectFades.overflows || undefined}
                  data-fade-top={projectFades.fadeTop || undefined}
                  data-fade-bottom={projectFades.fadeBottom || undefined}
                  className={cn(RAIL_SCROLL_CLASS, "flex-1")}
                  style={railFadeMaskStyle(projectFades)}
                >
                  <ProjectRailTiles
                    ref={projectListRef}
                    entries={catalog.entries}
                    scope={sidebarScope}
                    showsProjectPage={
                      sidebarSpaceForPath(currentPathname) === "agents" &&
                      getPluginPanelRoutePluginId(currentPathname) === null
                    }
                    onOpenProject={openProject}
                  />
                </div>
              )}
              {!isChatOnlyMember ? (
                <div
                  aria-hidden="true"
                  data-testid="nav-rail-separator"
                  className={RAIL_SEPARATOR_CLASS}
                />
              ) : null}
              {isChatOnlyMember ? null : (
                <>
                  <PopoverAnchor asChild>
                    <div
                      ref={destinationsRef}
                      data-testid="nav-rail-destinations"
                      data-arranging={isArranging || undefined}
                      className="mt-auto flex w-full shrink-0 flex-col items-center gap-1"
                    >
                      {isArranging ? (
                        <ArrangeableRailItems
                          items={visible}
                          onMove={movePin}
                        />
                      ) : (
                        visible.map((item) => (
                          <RailItem
                            key={item.id}
                            item={item}
                            badge={badges.get(item.id)}
                            onUnpin={() => togglePin(item.id)}
                            onCustomize={requestCustomize}
                            onMenuCloseAutoFocus={handleMenuCloseAutoFocus}
                          />
                        ))
                      )}
                      {!isCompactViewport && (
                        <div data-footer-region="sidebar" className="contents">
                          <PluginFooterSidebarCards />
                        </div>
                      )}
                      <RailToolsLauncher
                        tools={toolItems}
                        pinnedKeys={pinnedKeys}
                        badges={badges}
                        triggerBadge={foldedBadge}
                        scopeLabel={
                          sidebarScope.kind === "inbox"
                            ? "All projects"
                            : (catalog.entries.find(
                                ({ project }) =>
                                  project.id === sidebarScope.projectId,
                              )?.project.name ?? sidebarScope.projectId)
                        }
                        onTogglePin={togglePin}
                        onOpenTool={(
                          id: string,
                          openInSplit: boolean,
                          open?: OpenIntent,
                        ) =>
                          actions.activate(id, {
                            ...(open !== undefined ? { open } : {}),
                            openInSplit,
                          })
                        }
                        onOpenPlugins={() =>
                          actions.activate(PLUGINS_NAVIGATION_ITEM_ID, {
                            openInSplit: false,
                          })
                        }
                        onCustomize={() => customize.onOpenChange(true)}
                        buttonRef={moreButtonRef}
                        arranging={isArranging}
                      />
                    </div>
                  </PopoverAnchor>
                  <PopoverContent
                    side="right"
                    align="end"
                    sideOffset={RAIL_MENU_SIDE_OFFSET}
                    aria-label="Customize rail"
                    mobileTitle="Customize rail"
                    data-testid="nav-rail-customize"
                    className="flex max-h-(--radix-popover-content-available-height) flex-col p-1.5 md:w-60"
                    onInteractOutside={(event) => {
                      if (
                        event.target instanceof Node &&
                        destinationsRef.current?.contains(event.target)
                      )
                        event.preventDefault();
                    }}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      moreButtonRef.current?.focus();
                    }}
                  >
                    <SidebarNavigationCustomize
                      reorderInList={isCompactViewport}
                      tools={toolItems}
                      pinnedKeys={pinnedKeys}
                      onTogglePin={togglePin}
                      onMovePin={movePin}
                      spaces={[
                        ...(items.some((item) => item.id === "team-chat/chat")
                          ? [{ id: "team", label: "Team" }]
                          : []),
                        ...(!isChatOnlyMember &&
                        items.some(
                          (item) => item.id === CANVAS_NAVIGATION_ITEM_ID,
                        )
                          ? [{ id: "canvas", label: "Canvas" }]
                          : []),
                      ]}
                      hiddenSpaces={hiddenSpaces}
                      onToggleSpace={(id) =>
                        setHiddenSpaces((current) =>
                          current.includes(id)
                            ? current.filter((key) => key !== id)
                            : [...current, id],
                        )
                      }
                      onClose={() => customize.onOpenChange(false)}
                    />
                  </PopoverContent>
                </>
              )}
            </Popover>
          </nav>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Navigation rail options">
        {!isChatOnlyMember ? (
          <>
            <ContextMenuItem
              onSelect={() =>
                actions.activate(NEW_THREAD_NAVIGATION_ITEM_ID, {
                  openInSplit: false,
                })
              }
            >
              <Icon name="MessageSquarePlus" aria-hidden="true" />
              New chat
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => customize.onOpenChange(true)}>
              <Icon name="SlidersHorizontal" aria-hidden="true" />
              Customize rail
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                actions.activate(PLUGINS_NAVIGATION_ITEM_ID, {
                  openInSplit: false,
                })
              }
            >
              <Icon name="Puzzle" aria-hidden="true" />
              Plugins
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        ) : null}
        <ContextMenuItem
          onSelect={() =>
            openSettingsDestination(SETTINGS_ROUTE_PATH, navigate)
          }
        >
          <Icon name="Settings" aria-hidden="true" />
          Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function NavRailSettingsButton({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const navigate = useNavigate();
  const settingsShortcut = useAppCommandShortcut("settings.open");

  return (
    <AccountContextMenu
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    >
      <span className="flex">
        <RailButton
          label={
            settingsShortcut
              ? `Settings (${settingsShortcut.label})`
              : "Settings"
          }
          active={isSettingsActive}
          aria-pressed={isSettingsActive}
          className="h-8 max-md:pointer-coarse:h-9"
          {...appCommandTarget("settings.open")}
          aria-keyshortcuts={settingsShortcut?.ariaKeyshortcuts}
          {...getSettingsRouteIntent(settingsToggleRoutePath)}
          onClick={() => void navigate(settingsToggleRoutePath)}
        >
          <Icon name="Settings" aria-hidden="true" />
        </RailButton>
      </span>
    </AccountContextMenu>
  );
}

export function NavRailNewThreadButton() {
  const { items, actions, isShortcutModifierHeld } = useSidebarNavigation();
  const split = useSidebarNavigationSplit(NEW_THREAD_NAVIGATION_ITEM_ID);
  const openBesideLabel = useOpenBesideLabel();
  const [desktopInfo] = useState(getOmnyoDesktopInfo);

  const item = items.find(
    (candidate) => candidate.action.kind === "new-thread",
  );

  if (item === undefined) return null;
  const shortcut = isShortcutModifierHeld ? item.shortcut : null;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={cn(
            PROJECT_LIST_ACTION_BUTTON_CLASS,
            "w-auto flex-1",
            shouldUseMacosDesktopChrome(desktopInfo) &&
              MACOS_CHROME_CONTROL_AXIS_CLASS,
          )}
          disabled={item.isDisabled}
          {...appCommandTarget("thread.new")}
          aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
          aria-label={
            item.shortcut ? `${item.label} (${item.shortcut.label})` : undefined
          }
          {...split.splitProps}
          onClick={(event) => {
            const open = classifyOpenIntent(event);

            if (open === null) return;

            actions.activate(item.id, {
              open,
              openInSplit: open === "beside",
            });
          }}
        >
          <SidebarNavigationIcon icon={item.icon} />
          <span className="min-w-0 flex-1 truncate text-left">
            {item.label}
          </span>
          {shortcut ? <AppCommandShortcutPill shortcut={shortcut} /> : null}
        </Button>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${item.label} options`)}
      >
        <ContextMenuItem
          disabled={item.isDisabled}
          onSelect={() => actions.activate(item.id, { openInSplit: false })}
        >
          <Icon name="MessageSquarePlus" aria-hidden="true" />
          {item.label}
        </ContextMenuItem>
        {split.isAvailable ? (
          <ContextMenuItem
            disabled={item.isDisabled}
            onSelect={() => actions.activate(item.id, { openInSplit: true })}
          >
            <Icon name="Columns2" aria-hidden="true" />
            {openBesideLabel}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
