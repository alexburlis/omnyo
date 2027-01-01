import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { useAccountNavigation } from "@/components/layout/useAccountNavigation";
import { InterfaceOptions } from "@/components/settings/InterfaceOptions";
import { useOpenBesideLabel } from "./usePaneContentSplitDrag";
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { WindowLeftColumnTopRow } from "@/components/layout/WindowTopRowControls";
import {
  RAIL_JUMP_APP_COMMAND_IDS,
  SPACE_OPEN_APP_COMMAND_IDS,
} from "@omnyo/domain";
import {
  closestCenter,
  DndContext,
  MouseSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type MouseSensorOptions,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy } from "@dnd-kit/sortable";
import { isSettingsRoutePath } from "@/hooks/useAppSettingsRouteMemory";
import { useLocation, useNavigate } from "react-router-dom";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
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
import {
  NavAction,
  NavBadgeMark,
  NavStrip,
  NavStripItem,
} from "@omnyo/shared-ui/nav-strip";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@omnyo/shared-ui/popover";
import { useSidebarSortable } from "@omnyo/shared-ui/sortable-motion";
import { useSidebarReorderDnd } from "@omnyo/shared-ui/use-sidebar-reorder-dnd";
import {
  classifyOpenIntent,
  type OpenIntent,
  useOptionalRouteNavigation,
  useOptimisticPathname,
} from "@/components/ui/app-route-anchor.js";
import {
  useSidebarActions,
  useSidebarDesktopOpen,
} from "@/components/ui/sidebar.js";
import { useIndexedAppCommandHandlers } from "@/components/commands/AppCommandProvider";
import {
  getPluginPanelRoutePluginId,
  getRootComposeRoutePath,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { useProjectRailCatalog } from "./project-rail-catalog";
import {
  useSidebarScope,
  useSetSidebarScope,
  useLocationProject,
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
  findPane,
  getActiveContent,
  listPanes,
  paneContentRoute,
  setFocus,
  type PaneContent,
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
import {
  composeEventHandlers,
  getPluginPanelRouteIntent,
  getPluginsRouteIntent,
} from "@/lib/route-intent-preload";
import { usePendingApprovalCount } from "@/components/approvals/AutomationApprovals";
import { useIsChatOnlyMember } from "@/lib/team";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import {
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS,
  INBOX_NAVIGATION_ITEM_ID,
  isRailToolKey,
} from "@/components/plugin/pluginNavSidebarOrder";
import { RailIconSize, railScaleAtom } from "./RailIconSize";
import "./app-rail.css";
import type { SidebarVisibilityItem } from "@omnyo/shared-ui/sidebar-visibility-customize";
import { RailToolContextMenuItems } from "./rail-context-menus";
import { hoveredRailSpaceAtom } from "./rail-hover-outline";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { haveSameOrder } from "@/lib/stored-order";
import {
  ConversationNavigationContext,
  SidebarOverridesContext,
} from "./SidebarOverrides";
import { RailSpaceTile } from "./RailSpaceTile";
import {
  aggregateRailBadges,
  railAttentionBadge,
  railBadgeLabel,
  railSpaceBadge,
  railToolBadge,
} from "./rail-badge-data";
import { useRailPluginBadges } from "./useRailPluginBadges";
import { RailToolsLauncher, type RailEntry } from "./RailToolsLauncher";
import { useRailItems } from "./useRailItems";
import {
  appStripDisclosedAtom,
  useInterfaceOption,
} from "@/lib/interface-detail";
import { useIsChatListShown } from "./chatListShown";

export interface AppBrowser {
  mode: "closed" | "browse" | "edit";
  setMode: (next: AppBrowser["mode"]) => void;
}

export interface NavRailCustomizeState {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

function useInboxApprovalBadge(
  available: boolean,
): ExperimentalPluginNavPanelBadge | undefined {
  const count = usePendingApprovalCount();

  return available && count > 0 ? { count, tone: "attention" } : undefined;
}

export function PrimaryPluginNavUnreadDot() {
  const entries = usePluginNavPanelChrome();
  const { badges, observers } = useRailPluginBadges(entries);

  const isChatOnlyMember = useIsChatOnlyMember();

  const approvals = useInboxApprovalBadge(
    !isChatOnlyMember &&
      entries.some(
        ({ chrome }) =>
          `${chrome.pluginId}/${chrome.id}` === INBOX_NAVIGATION_ITEM_ID,
      ),
  );

  const badge = aggregateRailBadges([
    approvals,
    ...getPrimaryPluginNavPanels(entries).map(({ chrome }) =>
      badges.get(`${chrome.pluginId}/${chrome.id}`),
    ),
  ]);

  const mark = railToolBadge(badge);

  return (
    <>
      {observers}
      {mark === undefined ? null : (
        <NavBadgeMark badge={mark} className="absolute -top-px -right-px" />
      )}
    </>
  );
}

interface RailItemProps {
  item: SidebarNavigationItem;
  onCustomize: () => void;
  onResetOrder?: () => void;
  resetOrderDisabled?: boolean;
  isRailDragging?: boolean;
  canEngageSplitDrag?: () => boolean;
  onMenuCloseAutoFocus: (event: Event) => void;
  badge?: ExperimentalPluginNavPanelBadge;
  onUnpin: () => void;
}

function RailItem({
  item,
  onCustomize,
  onResetOrder,
  resetOrderDisabled = false,
  isRailDragging = false,
  canEngageSplitDrag,
  onMenuCloseAutoFocus,
  badge,
  onUnpin,
}: RailItemProps) {
  const { activeItemId, actions } = useSidebarNavigation();

  const split = useSidebarNavigationSplit(item.id, {
    canEngage: canEngageSplitDrag,
  });

  const besideLabel = useOpenBesideLabel();
  const [disablePending, setDisablePending] = useState(false);
  const isPluginItem = item.pluginId !== null;

  const nameWithBadge = [item.label, railBadgeLabel(badge)]
    .filter(Boolean)
    .join(" · ");

  const intent =
    item.pluginId !== null
      ? getPluginPanelRouteIntent(item.pluginId)
      : item.id === PLUGINS_NAVIGATION_ITEM_ID
        ? getPluginsRouteIntent()
        : {};

  return (
    <ContextMenu nativeMenu={false}>
      <ContextMenuTrigger asChild disabled={isRailDragging}>
        <span className="flex" data-nav-rail-item={item.id}>
          <NavStripItem
            icon={
              <SidebarNavigationIcon
                icon={item.icon}
                className="rail-tool-glyph"
              />
            }
            label=""
            aria-label={nameWithBadge}
            tooltip={isRailDragging ? null : nameWithBadge}
            badge={railToolBadge(badge)}
            selected={item.id === activeItemId}
            aria-current={item.id === activeItemId ? "page" : undefined}
            disabled={item.isDisabled}
            aria-busy={item.isLoading || undefined}
            aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
            {...sidebarNavigationItemCommandProps(item)}
            className={cn(
              item.isLoading && "opacity-60",
              "[&>[data-slot=nav-badge]]:absolute [&>[data-slot=nav-badge]]:top-px [&>[data-slot=nav-badge]]:-right-px",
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
          />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(
          isPluginItem
            ? `${item.label} panel options`
            : `${item.label} options`,
        )}
        scrollable
        onCloseAutoFocus={onMenuCloseAutoFocus}
      >
        <RailToolContextMenuItems
          showOpenBeside={isPluginItem && split.isAvailable}
          openBesideLabel={besideLabel}
          onOpenBeside={() => actions.activate(item.id, { openInSplit: true })}
          onViewDetails={
            isPluginItem ? () => actions.openDetails(item.id) : undefined
          }
          togglePinLabel="Unpin"
          onTogglePin={onUnpin}
          onCustomize={onCustomize}
          onResetOrder={onResetOrder}
          resetOrderDisabled={resetOrderDisabled}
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
        <RailIconSize />
      </ContextMenuContent>
    </ContextMenu>
  );
}

const RAIL_WIGGLE_PHASES_MS = [0, -90, -40, -130] as const;

const RAIL_REORDER_KEY_SHORTCUTS = "Alt+ArrowLeft Alt+ArrowRight";

const RAIL_HOLD_SENSOR_OPTIONS = {
  activationConstraint: { delay: 200, tolerance: 6 },
};

class RailMouseSensor extends MouseSensor {
  static override activators = [
    {
      eventName: "onMouseDown" as const,
      handler: (
        { nativeEvent: event }: ReactMouseEvent,
        { onActivation }: MouseSensorOptions,
      ) => {
        if (
          event.button !== 0 ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          event.shiftKey
        ) {
          return false;
        }

        onActivation?.({ event });

        return true;
      },
    },
  ];
}

const railCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);

  if (pointerCollisions.length > 0) return pointerCollisions;

  if (String(args.active.id).startsWith("list:")) return [];

  return closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      (container) => container.id !== "rail-list",
    ),
  });
};

type RailDragState =
  | { phase: "idle" }
  | { phase: "dragging"; activeId: string; allowOverflowVisible: boolean };

function SortableRailSlot({
  id,
  disabled,
  onMove,
  children,
}: {
  id: string;
  disabled: boolean;
  onMove: (direction: -1 | 1) => void;
  children: ReactNode;
}) {
  const { dragBindings, setNodeRef, style } = useSidebarSortable({
    id,
    disabled,
  });

  const pointerListeners = Object.fromEntries(
    Object.entries(dragBindings.listeners ?? {}).filter(
      ([name]) => name !== "onKeyDown",
    ),
  );

  return (
    <span
      ref={setNodeRef}
      style={{ ...style, opacity: undefined }}
      {...pointerListeners}
      onKeyDown={(event) => {
        if (!event.altKey) return;

        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          onMove(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
      data-rail-slot={id}
      data-dragging={dragBindings.isDragging || undefined}
      className="flex min-w-0 rounded-(--nav-strip-item-radius)"
    >
      {children}
    </span>
  );
}

function ArrangeableRailItem({
  item,
  index,
  onMove,
  onRemove,
}: {
  onRemove?: (id: string) => void;
  item: SidebarVisibilityItem;
  index: number;
  onMove: (direction: -1 | 1) => void;
}) {
  const { dragBindings, setNodeRef, style, isOver } = useSidebarSortable({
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
      className={cn(
        "relative flex rounded-(--nav-strip-item-radius)",
        isOver &&
          !dragBindings.isDragging &&
          "bg-primary/10 ring-1 ring-inset ring-primary/40",
      )}
      data-nav-rail-item={item.id}
      data-nav-rail-arranging="true"
    >
      <NavAction
        ref={dragBindings.setActivatorNodeRef}
        icon={item.icon}
        label={item.title}
        tooltip={null}
        {...pointerListeners}
        aria-keyshortcuts={RAIL_REORDER_KEY_SHORTCUTS}
        onKeyDown={(event) => {
          if (!event.altKey) return;

          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            onMove(event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
        data-dragging={dragBindings.isDragging || undefined}
        className="omnyo-rail-wiggle cursor-grab touch-none text-foreground active:cursor-grabbing data-dragging:bg-state-active"
        style={{
          animationDelay: `${RAIL_WIGGLE_PHASES_MS[index % RAIL_WIGGLE_PHASES_MS.length]}ms`,
        }}
      />
      {onRemove && (
        <button
          type="button"
          aria-label={`Unpin ${item.title}`}
          className="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-foreground text-background shadow-sm hover:scale-110"
          onClick={() => onRemove(item.id)}
        >
          <Icon name="Minus" className="size-3!" aria-hidden />
        </button>
      )}
    </span>
  );
}

function ArrangeableRailItems({
  items,
  onMove,
  onRemove,
}: {
  onRemove?: (id: string) => void;
  items: readonly SidebarVisibilityItem[];
  onMove: (id: string, target: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: "rail-end" });

  return (
    <>
      <SortableContext
        items={items.map((item) => item.id)}
        strategy={rectSortingStrategy}
      >
        {items.map((item, index) => (
          <ArrangeableRailItem
            key={item.id}
            item={item}
            index={index}
            onRemove={onRemove}
            onMove={(direction) => {
              const neighbor = items[index + direction];

              if (neighbor) onMove(item.id, neighbor.id);
            }}
          />
        ))}
      </SortableContext>
      {items.length === 0 ? (
        <span
          ref={setNodeRef}
          className={cn(
            "col-span-full justify-center py-2 text-xs text-muted-foreground",
            isOver && "bg-state-active",
          )}
        >
          {onRemove ? "Add apps below" : "Drop apps here"}
        </span>
      ) : null}
    </>
  );
}

export function AppNavRail({
  isAppMode,
  settingsToggleRoutePath = SETTINGS_ROUTE_PATH,
  customize,
  browser: { mode, setMode },
}: {
  browser: AppBrowser;
  isAppMode: boolean;
  settingsToggleRoutePath?: string;
  customize: NavRailCustomizeState;
}) {
  const conversations = useContext(ConversationNavigationContext);
  const overrides = useContext(SidebarOverridesContext) ?? conversations;
  const { items, activeItemId, actions } = useSidebarNavigation();
  const titleRef = useRef<HTMLButtonElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const customizeAfterMenuCloseRef = useRef(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const destinationsRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigateSettings = useAccountNavigation();
  const navigate = useNavigate();
  const store = useStore();
  const layout = useAtomValue(splitLayoutAtom);
  const routeNavigation = useOptionalRouteNavigation();
  const optimisticPathname = useOptimisticPathname();
  const currentPathname = optimisticPathname ?? location.pathname;
  const isChatOnlyMember = useIsChatOnlyMember();
  const isCompactViewport = useIsCompactViewport();

  const isSidebarOpen = useSidebarDesktopOpen();
  const { setOpen: setSidebarOpen } = useSidebarActions();

  const catalog = useProjectRailCatalog();
  const sidebarScope = useSidebarScope();
  const spaceRoutes = useSidebarSpaceRoutes();
  const projectHomeRoute = useSidebarProjectRoutes();
  const [composeProjectId, setRootComposeProjectId] = useRootComposeProjectId();
  const setSidebarScope = useSetSidebarScope();
  const locationProject = useLocationProject();
  const navPanelChrome = usePluginNavPanelChrome();

  const size = useAtomValue(railScaleAtom);

  const toolItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.action.kind === "open-plugin-panel" && isRailToolKey(item.id),
      ),
    [items],
  );

  const toolTitles = useMemo(
    () => new Map(toolItems.map((item) => [item.id, item.label])),
    [toolItems],
  );

  const { keys, defaultOrderedKeys, togglePin, movePin, resetOrder } =
    useRailItems(toolTitles);

  const { badges: pluginBadges, observers } =
    useRailPluginBadges(navPanelChrome);

  const [railDrag, setRailDrag] = useState<RailDragState>({ phase: "idle" });
  const railDragPhaseRef = useRef<RailDragState["phase"]>("idle");
  const setHoveredRailSpace = useSetAtom(hoveredRailSpaceAtom);

  const canEngageSplitDrag = useCallback(
    () => railDragPhaseRef.current === "idle",
    [],
  );

  useEffect(() => {
    return () => {
      railDragPhaseRef.current = "idle";
    };
  }, []);

  const isDraggingRail = railDrag.phase === "dragging";

  const allowStripOverflow =
    railDrag.phase === "dragging" && railDrag.allowOverflowVisible;

  const toolsById = new Map(toolItems.map((item) => [item.id, item]));
  const pinnedKeys = keys.filter((id) => toolsById.has(id));

  const routeSpace = isAppMode ? sidebarSpaceForPath(currentPathname) : null;

  const isHomeActive =
    routeSpace === "agents" &&
    getPluginPanelRoutePluginId(currentPathname) === null &&
    (activeItemId === null || activeItemId === NEW_THREAD_NAVIGATION_ITEM_ID);

  const currentRoutePath =
    optimisticPathname !== null && optimisticPathname !== location.pathname
      ? optimisticPathname
      : `${location.pathname}${location.search}${location.hash}`;

  const browsing = mode !== "closed" && !isCompactViewport && !isChatOnlyMember;
  const editing = browsing && mode === "edit";
  const isArranging = editing || (customize.isOpen && !isCompactViewport);

  useEffect(() => {
    setMode("closed");
  }, [
    location.key,
    isCompactViewport,
    isChatOnlyMember,
    isSidebarOpen,
    setMode,
  ]);

  function closeBrowser() {
    setMode("closed");
    titleRef.current?.focus({ preventScroll: true });
  }

  const isThreadListShowing = isCompactViewport || isSidebarOpen;
  const isChatListShown = useIsChatListShown();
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
    if (
      overrides &&
      (space === "agents" || space === "inbox" || space === "bots")
    ) {
      if (browsing) closeBrowser();

      if (!isThreadListShowing) setSidebarOpen(true);
      overrides.openSpace(space);

      if (conversations && routeSpace !== "agents") openSpace("agents");

      return;
    }

    const layout = store.get(splitLayoutAtom);

    const matchesSpace = (content: PaneContent) =>
      sidebarSpaceForPaneContent(content, sidebarScope, composeProjectId) ===
      space;

    if (layout !== null) {
      const focusedPane = findPane(layout.root, layout.focusedPaneId);

      if (focusedPane !== null && matchesSpace(getActiveContent(focusedPane))) {
        if (routeSpace !== space) {
          openSpace(space);
        } else {
          if (!isThreadListShowing) setSidebarOpen(true);
          scrollVisibleSidebarToTop();
        }

        return;
      }

      const panes = listPanes(layout.root);

      const activeElsewhere = panes.find(
        (pane) =>
          pane.paneId !== layout.focusedPaneId &&
          matchesSpace(getActiveContent(pane)),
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
    }

    if (space !== "agents") {
      openSpace(space);

      return;
    }

    if (sidebarScope.kind === "project") {
      openProject(sidebarScope.projectId);

      return;
    }

    openSpace("agents", sidebarScope);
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

    if (
      overrides &&
      activeSpace === "agents" &&
      (!conversations || conversations.space !== "agents")
    ) {
      overrides.onScopeChange();

      return;
    }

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

  const scopedCounts = useMemo(() => {
    if (sidebarScope.kind === "project") {
      return (
        catalog.entries.find(
          ({ project }) => project.id === sidebarScope.projectId,
        )?.counts ?? catalog.inbox
      );
    }

    return catalog.inbox;
  }, [catalog.entries, catalog.inbox, sidebarScope]);

  const availableSpaces = [
    ...(!isChatOnlyMember
      ? [{ id: "agents" as const, label: "Chats", item: undefined }]
      : []),
    ...(
      [
        { id: "inbox", label: "Inbox", key: INBOX_NAVIGATION_ITEM_ID },
        {
          id: "bots",
          label: "Bots",
          key: BUILT_IN_SIDEBAR_NAVIGATION_KEYS.automations,
        },
        { id: "team", label: "Team", key: "team-chat/chat" },
        { id: "work", label: "Tasks", key: "tasks/tasks" },
        { id: "canvas", label: "Canvas", key: CANVAS_NAVIGATION_ITEM_ID },
      ] as const
    ).flatMap((space) => {
      const item = items.find((candidate) => candidate.id === space.key);

      if (
        !item &&
        !(overrides && (space.id === "inbox" || space.id === "bots"))
      )
        return [];

      if (
        isChatOnlyMember &&
        (space.id === "inbox" || space.id === "bots" || space.id === "canvas")
      ) {
        return [];
      }

      return [{ ...space, item }];
    }),
  ];

  const spacesById = new Map<string, (typeof availableSpaces)[number]>(
    availableSpaces.map((space) => [space.id, space]),
  );

  const approvals = useInboxApprovalBadge(spacesById.has("inbox"));

  const badges = approvals
    ? new Map(pluginBadges).set("inbox", approvals)
    : pluginBadges;

  const spaces = isChatOnlyMember
    ? availableSpaces
    : keys.flatMap((id) => spacesById.get(id) ?? []);

  const entries: RailEntry[] = [
    ...availableSpaces.map(({ id, label, item }): RailEntry => ({
      kind: "space",
      disabled: !!(item?.isDisabled || item?.isLoading),
      open: () => handleOpenSpace(id),
      id,
      title: label,
      icon: <Icon name={NAVIGATION_ICONS[id]} aria-hidden />,
    })),
    ...toolItems.map((item): RailEntry => ({
      kind: "tool",
      pluginId: item.pluginId,
      disabled: item.isDisabled || item.isLoading,
      id: item.id,
      title: item.label,
      icon: (
        <SidebarNavigationIcon icon={item.icon} className="rail-tool-glyph" />
      ),
    })),
    ...(isCompactViewport
      ? []
      : [
          {
            kind: "launcher" as const,
            id: "tools",
            title: "Tools",
            icon: <Icon name={NAVIGATION_ICONS.tools} aria-hidden />,
          },
        ]),
  ];

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const visibleEntries = keys.flatMap((id) => byId.get(id) ?? []);
  const visibleIds = visibleEntries.map((entry) => entry.id);

  const defaultVisibleIds = defaultOrderedKeys.filter((id) => byId.has(id));

  const canResetOrder = !haveSameOrder(visibleIds, defaultVisibleIds);
  const showLauncher = isCompactViewport || keys.includes("tools");

  const holdSensors = useSensors(
    useSensor(RailMouseSensor, RAIL_HOLD_SENSOR_OPTIONS),
    useSensor(SidebarTouchSensor, RAIL_HOLD_SENSOR_OPTIONS),
  );

  const { dndContextProps, onClickCapture } = useSidebarReorderDnd({
    axis: "free",
    touchSensor: SidebarTouchSensor,
    collisionDetection: railCollisionDetection,
    onDragStart: ({ active }) => {
      railDragPhaseRef.current = "dragging";
      setHoveredRailSpace(null);
      const strip = stripRef.current;

      const allowOverflowVisible =
        strip === null || strip.scrollHeight <= strip.clientHeight;

      setRailDrag({
        phase: "dragging",
        activeId: String(active.id),
        allowOverflowVisible,
      });
    },
    onDragCancel: () => {
      railDragPhaseRef.current = "idle";
      setRailDrag({ phase: "idle" });
    },
    onDragEnd: ({ active, over }: DragEndEvent) => {
      railDragPhaseRef.current = "idle";
      setRailDrag({ phase: "idle" });

      if (!over || typeof active.id !== "string" || typeof over.id !== "string")
        return;
      const id = active.id.replace(/^list:/, "");

      if (over.id === "rail-list") {
        if (keys.includes(id)) togglePin(id);
      } else if (over.id === "rail-end") {
        if (!keys.includes(id)) togglePin(id);
      } else movePin(id, over.id);
    },
  });

  const focusedPane =
    !isAppMode || layout === null
      ? null
      : findPane(layout.root, layout.focusedPaneId);

  const focusedPaneContent =
    focusedPane === null ? null : getActiveContent(focusedPane);

  const focusedPaneSpace =
    focusedPaneContent === null
      ? null
      : sidebarSpaceForPaneContent(focusedPaneContent);

  const activeSpace = focusedPaneSpace ?? routeSpace;
  const overrideSpace = activeSpace === "agents" ? overrides?.space : undefined;
  const resolvedSpace = overrideSpace ?? activeSpace;

  const [lastShownSpace, setLastShownSpace] = useState<SidebarSpace>(
    () => resolvedSpace ?? (isChatOnlyMember ? "team" : "agents"),
  );

  const visibleSpaceIds = new Set(spaces.map((space) => space.id));

  if (
    resolvedSpace !== null &&
    visibleSpaceIds.has(resolvedSpace) &&
    lastShownSpace !== resolvedSpace
  ) {
    setLastShownSpace(resolvedSpace);
  }

  const shownSpace = visibleSpaceIds.has(lastShownSpace)
    ? lastShownSpace
    : (spaces[0]?.id ?? null);

  const spaceLabel = availableSpaces.find(
    (space) => space.id === (resolvedSpace ?? shownSpace),
  )?.label;

  const title =
    activeItemId === PLUGINS_NAVIGATION_ITEM_ID
      ? "Plugins"
      : (toolsById.get(activeItemId ?? "")?.label ?? spaceLabel ?? "Apps");

  const foldApps = !useInterfaceOption("apps");
  const [disclosed, setDisclosed] = useAtom(appStripDisclosedAtom);
  const collapsible = foldApps && !isCompactViewport && !isChatOnlyMember;
  const collapsed = collapsible && !isArranging && !disclosed && !browsing;

  const attention = aggregateRailBadges([
    ...badges.values(),
    isChatListShown ? undefined : railAttentionBadge(scopedCounts),
  ]);

  const mark = railSpaceBadge(attention);

  const foldedBadge = isCompactViewport
    ? aggregateRailBadges(pinnedKeys.flatMap((id) => badges.get(id) ?? []))
    : undefined;

  const openInPaneNumbersBySpace = useMemo(() => {
    const map = new Map<SidebarSpace, number[]>();

    if (layout === null) return map;

    const panes = listPanes(layout.root);

    panes.forEach((pane, paneIndex) => {
      const paneNumber = paneIndex + 1;

      if (pane.paneId === layout.focusedPaneId) return;

      const space = sidebarSpaceForPaneContent(
        pane.content,
        sidebarScope,
        composeProjectId,
      );

      if (space === null) return;
      const numbers = map.get(space);

      if (numbers === undefined) map.set(space, [paneNumber]);
      else numbers.push(paneNumber);
    });

    return map;
  }, [composeProjectId, layout, sidebarScope]);

  useIndexedAppCommandHandlers(SPACE_OPEN_APP_COMMAND_IDS, (index) => {
    const id = SPACE_OPEN_APP_COMMAND_IDS[index]?.slice("space.open.".length);

    const target = stripRef.current?.querySelector<HTMLButtonElement>(
      `button[data-rail-space="${id}"]`,
    );

    if (!target) {
      const space = id && spacesById.get(id);

      if (!space || space.item?.isDisabled || space.item?.isLoading)
        return false;
      handleOpenSpace(space.id);

      return true;
    }

    if (target.disabled) return false;
    target.click();

    return true;
  });

  useIndexedAppCommandHandlers(RAIL_JUMP_APP_COMMAND_IDS, (index) => {
    const entry = catalog.entries[index];

    if (!entry) return false;
    openProject(entry.project.id);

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

  const launcherProps = {
    entries,
    pinnedKeys: keys,
    badges,
    scopeLabel:
      sidebarScope.kind === "inbox"
        ? "All projects"
        : (catalog.entries.find(
            ({ project }) => project.id === sidebarScope.projectId,
          )?.project.name ?? sidebarScope.projectId),
    onTogglePin: togglePin,
    onOpenTool: (id: string, openInSplit: boolean, open?: OpenIntent) =>
      actions.activate(id, {
        openInSplit,
        ...(open !== undefined ? { open } : {}),
      }),
    onOpenPlugins: () =>
      actions.activate(PLUGINS_NAVIGATION_ITEM_ID, { openInSplit: false }),
    onCustomize: () => {
      if (collapsed) setDisclosed(true);
      customize.onOpenChange(true);
    },
  };

  const raisedSpace = pinnedKeys.includes(activeItemId ?? "")
    ? null
    : (resolvedSpace ?? shownSpace);

  const renderSpace = (space: (typeof availableSpaces)[number]) => (
    <RailSpaceTile
      key={space.id}
      onCustomize={isChatOnlyMember ? undefined : requestCustomize}
      onResetOrder={isChatOnlyMember ? undefined : resetOrder}
      resetOrderDisabled={!canResetOrder}
      isRailDragging={isDraggingRail}
      canEngageSplitDrag={canEngageSplitDrag}
      onUnpin={isChatOnlyMember ? undefined : () => togglePin(space.id)}
      onMenuCloseAutoFocus={handleMenuCloseAutoFocus}
      id={space.id}
      label={space.label}
      item={space.item}
      agentsActive={isHomeActive}
      currentSpace={overrideSpace}
      isShowing={isAppMode && raisedSpace === space.id}
      openInPaneNumbers={openInPaneNumbersBySpace.get(space.id) ?? []}
      badge={
        space.id === "agents"
          ? isChatListShown
            ? undefined
            : railAttentionBadge(scopedCounts)
          : space.id === "team"
            ? badges.get("team-chat/chat")
            : space.id === "bots"
              ? badges.get("automations/automations")
              : space.id === "work"
                ? badges.get("tasks/tasks")
                : badges.get(space.id)
      }
      onOpenSpace={handleOpenSpace}
      onOpenComposer={
        space.id === "agents" && sidebarScope.kind === "project"
          ? () => setRootComposeProjectId(sidebarScope.projectId)
          : undefined
      }
      rememberedRoute={sidebarSpaceRoute(space.id, spaceRoutes, sidebarScope)}
    />
  );

  const launcher = (
    <RailToolsLauncher
      key="tools"
      {...launcherProps}
      onReveal={collapsed ? () => setDisclosed(true) : undefined}
      triggerBadge={foldedBadge}
      buttonRef={moreButtonRef}
      onUnpin={isCompactViewport ? undefined : () => togglePin("tools")}
      onResetOrder={isChatOnlyMember ? undefined : resetOrder}
      resetOrderDisabled={!canResetOrder}
      isRailDragging={isDraggingRail}
    />
  );

  return (
    <ContextMenu nativeMenu={false}>
      {isCompactViewport ? null : (
        <WindowLeftColumnTopRow
          title={
            isChatOnlyMember || !title ? (
              title
            ) : (
              <button
                type="button"
                ref={titleRef}
                className={cn(
                  MACOS_APP_REGION_NO_DRAG_CLASS,
                  "picker-title flex h-8 min-w-0 max-w-full items-center gap-1 rounded-full px-1.5 @[80px]/rail-title:gap-1.5 @[80px]/rail-title:px-3",
                )}
                aria-label={`${title} · All apps`}
                aria-expanded={browsing}
                onClick={() => setMode(browsing ? "closed" : "browse")}
                onKeyDown={(event) => {
                  if (browsing && event.key === "Escape") {
                    event.stopPropagation();
                    closeBrowser();
                  }
                }}
              >
                <span className="truncate" title={title}>
                  {title}
                </span>
                <Icon
                  name="ChevronDown"
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              </button>
            )
          }
        />
      )}
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          !isDraggingRail &&
          isContainerContextMenuTarget(
            event.target,
            'button:not([data-app-disclosure]), a, [role="button"], [role="link"]',
          )
        }
      >
        <div
          data-testid="app-nav-rail"
          className={cn(
            "relative z-10 shrink-0",
            isCompactViewport ? "w-full px-1.5 pt-0.5 pb-1" : "px-2.5 pb-2",
          )}
        >
          {observers}
          {collapsible ? (
            <button
              type="button"
              className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground"
              data-app-disclosure=""
              aria-expanded={!collapsed}
              disabled={isArranging || browsing}
              aria-label={["Apps and tools", railBadgeLabel(attention)]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => setDisclosed(!disclosed)}
            >
              <Icon name="Layers" className="size-4" aria-hidden />
              Apps and tools
              <Icon
                name={collapsed ? "ChevronRight" : "ChevronDown"}
                className="size-3"
                aria-hidden
              />
              {collapsed && mark ? (
                <NavBadgeMark className="ml-auto" badge={mark} />
              ) : null}
            </button>
          ) : null}
          <nav aria-label="Primary navigation" hidden={collapsed}>
            <Popover
              open={customize.isOpen}
              onOpenChange={customize.onOpenChange}
            >
              <DndContext
                {...dndContextProps}
                sensors={isArranging ? dndContextProps.sensors : holdSensors}
              >
                <PopoverAnchor asChild>
                  <div
                    ref={destinationsRef}
                    data-testid="nav-rail-destinations"
                    onClickCapture={onClickCapture}
                    onClick={(event) => {
                      if (
                        browsing &&
                        !editing &&
                        event.target instanceof Element &&
                        event.currentTarget.contains(event.target) &&
                        event.target.closest("button, a")
                      )
                        setMode("closed");
                    }}
                    onKeyDown={(event) => {
                      if (
                        browsing &&
                        !event.defaultPrevented &&
                        event.currentTarget.contains(event.target as Node) &&
                        event.key === "Escape"
                      ) {
                        event.stopPropagation();
                        closeBrowser();
                      }
                    }}
                    data-arranging={isArranging || undefined}
                    style={
                      {
                        "--rail-glyph": `${size / 5}px`,
                        "--rail-count": isChatOnlyMember
                          ? spaces.length
                          : visibleEntries.length || 4,
                      } as CSSProperties
                    }
                  >
                    <NavStrip
                      ref={stripRef}
                      label="Apps"
                      scopeKey={visibleIds.join("\0")}
                      className={cn(
                        isCompactViewport ? undefined : "omnyo-app-rail",
                        allowStripOverflow && "omnyo-app-rail-dragging",
                      )}
                      variant={isCompactViewport ? "captioned" : "inline"}
                      trailing={
                        isCompactViewport && !isChatOnlyMember
                          ? launcher
                          : undefined
                      }
                    >
                      {isCompactViewport || isChatOnlyMember ? (
                        spaces.map(renderSpace)
                      ) : isArranging ? (
                        <ArrangeableRailItems
                          items={visibleEntries}
                          onMove={movePin}
                          onRemove={editing ? togglePin : undefined}
                        />
                      ) : visibleEntries.length === 0 ? (
                        <button
                          type="button"
                          className="col-span-full flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs text-muted-foreground hover:bg-state-hover"
                          onClick={(event) => {
                            event.stopPropagation();
                            setMode("browse");
                          }}
                        >
                          <Icon name="Plus" className="size-4" aria-hidden />
                          Add apps
                        </button>
                      ) : (
                        <SortableContext
                          items={visibleIds}
                          strategy={rectSortingStrategy}
                        >
                          {visibleEntries.map(({ id }, index) => {
                            let tile: ReactNode = null;

                            if (id === "tools") tile = launcher;
                            else {
                              const space = spacesById.get(id);

                              if (space) tile = renderSpace(space);
                              else {
                                const item = toolsById.get(id);

                                if (item) {
                                  tile = (
                                    <RailItem
                                      item={item}
                                      badge={badges.get(id)}
                                      onUnpin={() => togglePin(id)}
                                      onCustomize={requestCustomize}
                                      onResetOrder={resetOrder}
                                      resetOrderDisabled={!canResetOrder}
                                      isRailDragging={isDraggingRail}
                                      canEngageSplitDrag={canEngageSplitDrag}
                                      onMenuCloseAutoFocus={
                                        handleMenuCloseAutoFocus
                                      }
                                    />
                                  );
                                }
                              }
                            }

                            if (tile === null) return null;

                            return (
                              <SortableRailSlot
                                key={id}
                                id={id}
                                disabled={visibleIds.length < 2}
                                onMove={(direction) => {
                                  const neighbor =
                                    visibleIds[index + direction];

                                  if (neighbor) movePin(id, neighbor);
                                }}
                              >
                                {tile}
                              </SortableRailSlot>
                            );
                          })}
                        </SortableContext>
                      )}
                    </NavStrip>
                  </div>
                </PopoverAnchor>
                {isChatOnlyMember ? null : (
                  <PopoverContent
                    side="bottom"
                    align="end"
                    sideOffset={FLOATING_PLACEMENT.gap.detached}
                    aria-label="Customize apps"
                    mobileTitle="Customize apps"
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
                      (moreButtonRef.current ?? titleRef.current)?.focus();
                    }}
                  >
                    <SidebarNavigationCustomize
                      reorderInList={isCompactViewport}
                      items={[
                        ...visibleEntries,
                        ...entries.filter((item) => !keys.includes(item.id)),
                      ]}
                      pinnedKeys={keys}
                      onTogglePin={togglePin}
                      onMovePin={movePin}
                      onActivate={(id, beside) => {
                        const space = spacesById.get(id);

                        if (space) handleOpenSpace(space.id);
                        else actions.activate(id, { openInSplit: beside });
                      }}
                      onClose={() => customize.onOpenChange(false)}
                    />
                  </PopoverContent>
                )}
              </DndContext>
            </Popover>
          </nav>
        </div>
      </ContextMenuTrigger>
      {!isCompactViewport && !isChatOnlyMember && (
        <RailToolsLauncher
          key={browsing ? "active" : "idle"}
          {...launcherProps}
          handlesShortcut={!showLauncher}
          inline={{ mode, setMode, close: closeBrowser }}
        />
      )}
      <ContextMenuContent
        scrollable
        size="compact"
        aria-label="App strip options"
      >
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
            <InterfaceOptions group="Sidebar" surface="context" />
            <ContextMenuItem onSelect={() => customize.onOpenChange(true)}>
              <Icon name="SlidersHorizontal" aria-hidden="true" />
              Customize apps
            </ContextMenuItem>
            <ContextMenuItem disabled={!canResetOrder} onSelect={resetOrder}>
              <Icon name="RotateCcw" aria-hidden="true" />
              Reset to default order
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
          onSelect={() => navigateSettings(settingsToggleRoutePath)}
        >
          <Icon name="Settings" aria-hidden="true" />
          {isSettingsRoutePath(settingsToggleRoutePath)
            ? "Settings"
            : "Close Settings"}
        </ContextMenuItem>
        {!isCompactViewport && <RailIconSize />}
      </ContextMenuContent>
    </ContextMenu>
  );
}
