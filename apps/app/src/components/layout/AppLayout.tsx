import {
  useToolbarScrollEdge,
  ToolbarScrollEdgeContext,
} from "./useToolbarScrollEdge";
import { useLatestRef } from "@/hooks/useLatestRef";
import { SETTINGS_NAV_SECTIONS } from "@/components/settings/settings-sections";
import { OwnerOnlyUsageCountNotice } from "@/components/settings/UsagePrivacyControls";
import { type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { atom, useAtom, useAtomValue, useStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  Link,
  matchPath,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router-dom";
import type { ProjectResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { RESOURCE_ROUTE_LABEL_EVENT } from "@omnyo/shared-ui/resource-route-label";
import {
  SidebarProvider,
  SidebarTrigger,
  useIsMobileSidebarOpen,
  useIsSidebarFramed,
} from "@/components/ui/sidebar.js";
import {
  resolveThreadTitleDisplayText,
  ThreadTitleMentionResourcesProvider,
  useSidebarThreadTitleMentionResources,
} from "@/components/thread/ThreadTitleMentions";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { appCommandTarget } from "@/lib/app-command-targets";
import { CommandPalette } from "@/components/commands/CommandPalette";
import { ThreadGroupCommandHandler } from "@/components/commands/ThreadGroupCommandHandler";
import { NeedsYouHost } from "@/components/notifications/NeedsYouHost";
import { MacosPermissionsCatcherBanner } from "@/components/permissions/MacosPermissionsCatcherBanner";
import { NEEDS_YOU_ROUTE_PATH } from "@/lib/needs-you-model";
import {
  resolveAutomationBreadcrumbs,
  resolvePluginsWorkspaceHeaderMeta,
  resolveToolsBreadcrumbs,
} from "@/components/tools/tools-navigation";
import { AppBreadcrumbs } from "./AppBreadcrumbs";
import { resourceRouteLabelAtom } from "./resourceRouteLabelAtom";
import { AppPageHeader, HEADER_ICON_BUTTON_CLASS } from "./AppPageHeader";
import { stripProjectThreads } from "@/hooks/queries/project-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { SidebarThreadEntriesProvider } from "@/lib/sidebar-thread-entries";
import { useActiveThreadPreloading } from "@/hooks/useActiveThreadPreloading";
import { useNonArchivedThreads } from "@/hooks/useNonArchivedThreads";
import { useThreadAttentionCache } from "@/hooks/queries/thread-attention";
import {
  didThreadDetailBootstrapRefreshAfterMount,
  useThread,
  useThreadDetailBootstrap,
  useThreadPendingInteractions,
} from "@/hooks/queries/thread-queries";
import {
  useSidebarContentPathname,
  useSidebarScopedProject,
  scopedWindowTitle,
} from "@/components/sidebar/sidebarScope";
import { useRouteState } from "@/hooks/useRouteState";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import {
  COMPACT_SHELF_HIDDEN_FIXED_CHROME_CLASS,
  usePanelShelfState,
} from "@/components/ui/secondary-panel-shelf-visibility";
import { ProjectPathDialog } from "@/components/dialogs/ProjectPathDialog";
import { ProjectActionsMenu } from "@/components/project/ProjectActionsMenu";
import { ProjectActionsProvider } from "@/components/project/ProjectActionsProvider";
import { PluginAppOverlays } from "@/components/plugin/PluginAppOverlays";
import { ThreadActionsProvider } from "@/components/thread/ThreadActionsProvider";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { createTabScopedStorage } from "@/lib/browser-storage";
import {
  BROWSER_SIDEBAR_TRIGGER_INSET_CLASS,
  CHROME_ROW_CLASS,
  getOmnyoDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_CHROME_CONTROL_NO_DRAG_CLASS,
  MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS,
  MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { useWindowVibrancyAttribute } from "./useWindowVibrancyAttribute";
import { useDesktopIsFullScreen } from "@/hooks/useDesktopIsFullScreen";
import { useDataDirectoryCommand } from "@/hooks/useDataDirectoryCommand";
import { useWindowReloadCommand } from "@/hooks/useWindowReloadCommand";
import { usePluginSafeModeCommands } from "@/hooks/usePluginSafeModeCommands";
import { usePluginCachePruneCommand } from "@/hooks/usePluginCachePruneCommand";
import { useTeamMe } from "@/lib/team";
import { useServerDaemonLogsCommand } from "@/hooks/useServerDaemonLogsCommand";
import {
  APP_ROOT_ROUTE_PATH,
  getLegacyProjectComposeRoutePath,
  getSettingsProjectRoutePath,
  getSettingsRoutePath,
  getRootComposeRoutePath,
  getThreadRoutePath,
  isPluginsRoutePath,
  isProjectlessProjectId,
  PLUGIN_PANEL_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { useQuickCreateProjectController } from "@/hooks/useQuickCreateProject";
import { IframeDragGuardOverlay } from "@/lib/iframe-drag-guard";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { useFaviconBadge } from "@/lib/favicon-color-preference";
import { shouldShowFaviconAttentionDot } from "./faviconAttentionDot";
import { AppShellFrame } from "./AppShellFrame";

import { NAV_RAIL_COLLAPSED_SIDEBAR_WIDTH } from "@/components/sidebar/navRailWidth";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { ScopedProjectTitle } from "@/components/sidebar/ScopedProject";
import { TITLE_BAR_SEGMENT_CLASS } from "./title-bar-segment";
import { PluginTitleBarCenter } from "@/components/plugin/PluginTitleBarCenter";
import {
  hasOpenModal,
  useAppCommandHandler,
  useDesktopMenuTitle,
  useAppCommandShortcut,
  useIsAppCommandModifierHeld,
} from "@/components/commands/AppCommandProvider";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useMobileVisualViewportHeight } from "./useMobileVisualViewportHeight";
import { isIOSWebKit } from "@/lib/ios-webkit";
import { wsManager } from "@/lib/ws";
import {
  registerAppRouteHistorySnapshotController,
  updateCurrentAppRouteHistorySnapshot,
  useRouteStateHistoryNavigation,
} from "@/lib/app-route-history";
import { useOpenThreadInLayout } from "@/views/thread-detail/useOpenThreadInLayout";
import { useDesktopOpenThread } from "@/hooks/useDesktopOpenThread";
import {
  maximizedPaneIdAtom,
  pendingRightPanelRestoreAtom,
  splitLayoutAtom,
  windowRightPanelOpenAtom,
} from "@/lib/split-layout/atoms";
import { findPane, getActiveContent, listPanes } from "@/lib/split-layout";
import { sidebarScopeAtom } from "@/components/sidebar/sidebarScope";
import { holdsPluginDetailRoute } from "@/lib/split-layout/openPaneContentInSplit";
import {
  paneContentForPathname,
  reconcileLayoutForContent,
} from "@/views/thread-detail/splitThreadNavigation";
import { PrimaryPluginNavUnreadDot } from "@/components/sidebar/AppNavRail";
import { NewChatLauncherOverlay } from "@/components/new-chat-launcher/NewChatLauncherOverlay";
import {
  newChatLauncherAtom,
  openNewChatLauncher,
  resolveNewChatEntry,
} from "@/components/new-chat-launcher/new-chat-launcher";
import { useAppSettingsRouteMemory } from "@/hooks/useAppSettingsRouteMemory";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { useIsChatOnlyMember } from "@/lib/team";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScope,
} from "@/components/sidebar/sidebarScope";
import { BackToAppCommandHandler } from "./BackToAppCommandHandler";
import { HistoryCommandHandlers } from "./HistoryCommandHandlers";
import { HistoryMouseButtonHandler } from "./HistoryMouseButtonHandler";
import { ActionHistoryProvider } from "./ActionHistoryProvider";
import { ActionHistoryCommandHandlers } from "./ActionHistoryCommandHandlers";
import { usePluginPageSidebarState } from "./usePluginPageSidebar";
import { PageRefreshActivityProvider } from "@/lib/page-refresh-activity";

const SIDEBAR_WIDTH_KEY = "omnyo.sidebar.width";

const SIDEBAR_OPEN_KEY = "omnyo.sidebar.open";

const SIDEBAR_MIN_WIDTH = 240;

const SIDEBAR_MAX_WIDTH = 460;

const SIDEBAR_DEFAULT_WIDTH = 320;

function clampSidebarWidth(value: number) {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value));
}

const sidebarWidthStorage = createTabScopedStorage<number>(
  {
    parse: (storedValue, initialValue) => {
      if (storedValue === null) {
        return initialValue;
      }

      const parsedValue = Number(storedValue);

      if (!Number.isFinite(parsedValue)) {
        return initialValue;
      }

      return clampSidebarWidth(parsedValue);
    },
    serialize: (value) => String(clampSidebarWidth(value)),
  },
  { persistInitialValue: true },
);

const sidebarWidthAtom = atomWithStorage<number>(
  SIDEBAR_WIDTH_KEY,
  SIDEBAR_DEFAULT_WIDTH,
  sidebarWidthStorage,
  { getOnInit: true },
);

const sidebarLiveWidthAtom = atom<number | null>(null);

const sidebarOpenStorage = createTabScopedStorage<boolean>(
  {
    parse: (storedValue, initialValue) => {
      if (storedValue === "true") return true;

      if (storedValue === "false") return false;

      return initialValue;
    },
    serialize: (value) => String(value),
  },
  { persistInitialValue: true },
);

const sidebarOpenAtom = atomWithStorage<boolean>(
  SIDEBAR_OPEN_KEY,
  true,
  sidebarOpenStorage,
  { getOnInit: true },
);

interface SidebarStateBridgeProps {
  framed: boolean;
  usesDesktopChrome: boolean;
  children: ReactNode;
}

const MACOS_TITLE_BAR_HEIGHT_CLASS =
  "[--omnyo-window-title-bar-height:calc(var(--omnyo-macos-traffic-light-axis)*2)]";

type SidebarResizeMouseEvent = ReactMouseEvent<HTMLDivElement>;

type SidebarOpenChangeHandler = (open: boolean) => void;

function SidebarStateBridge({
  framed,
  usesDesktopChrome,
  children,
}: SidebarStateBridgeProps) {
  const [appOpen, setAppOpen] = useAtom(sidebarOpenAtom);

  const { open, setOpen, instantTransition } = usePluginPageSidebarState(
    appOpen,
    setAppOpen,
  );

  const sidebarWidth = useAtomValue(sidebarWidthAtom);
  const sidebarLiveWidth = useAtomValue(sidebarLiveWidthAtom);
  const isCompactViewport = useIsCompactViewport();
  const { pathname, search, hash } = useLocation();
  const setSidebarScope = useSetSidebarScope();

  const [launchesIntoInbox] = useState(
    () =>
      isCompactViewport &&
      pathname === APP_ROOT_ROUTE_PATH &&
      search === "" &&
      hash === "",
  );

  useLayoutEffect(() => {
    if (launchesIntoInbox) setSidebarScope(INBOX_SIDEBAR_SCOPE);
  }, [launchesIntoInbox, setSidebarScope]);

  const handleOpenChange = useCallback<SidebarOpenChangeHandler>(
    (nextOpen) => {
      setOpen(nextOpen);
      window.requestAnimationFrame(dispatchBrowserViewBoundsSync);
    },
    [setOpen],
  );

  useDesktopMenuTitle("sidebar.toggle", open ? "Hide Sidebar" : "Show Sidebar");
  useAppCommandHandler("sidebar.toggle", () => {
    handleOpenChange(!open);

    return true;
  });

  return (
    <SidebarProvider
      width={`${sidebarLiveWidth ?? sidebarWidth}px`}
      collapsedRailWidth={NAV_RAIL_COLLAPSED_SIDEBAR_WIDTH}
      framed={framed}
      className={usesDesktopChrome ? MACOS_TITLE_BAR_HEIGHT_CLASS : undefined}
      data-testid="app-layout-root"
      defaultOpenMobile={launchesIntoInbox}
      open={open}
      instantTransition={instantTransition}
      onOpenChange={handleOpenChange}
    >
      {children}
    </SidebarProvider>
  );
}

function resetSidebarResizeDocumentState(): void {
  document.body.classList.remove("sidebar-resizing");
}

interface SidebarTriggerOverlayProps {
  hostsPageChrome: boolean;
  reserveMacosTrafficLights: boolean;
  usesDesktopChrome: boolean;
}

function TitleBarShortcutHints({
  sidebarShortcut,
}: {
  sidebarShortcut: ReturnType<typeof useAppCommandShortcut>;
}) {
  const back = useAppCommandShortcut("history.back");
  const forward = useAppCommandShortcut("history.forward");

  return (
    <span
      data-title-bar-shortcut-hints=""
      className="pointer-events-none absolute left-full ml-2 flex items-center gap-1"
    >
      <AppCommandShortcutHint shortcut={sidebarShortcut} />
      <AppCommandShortcutHint shortcut={back} />
      <AppCommandShortcutHint shortcut={forward} />
    </span>
  );
}

function SidebarTriggerOverlay({
  hostsPageChrome,
  reserveMacosTrafficLights,
  usesDesktopChrome,
}: SidebarTriggerOverlayProps) {
  const isCompactViewport = useIsCompactViewport();
  const openMobile = useIsMobileSidebarOpen();
  const { pathname } = useLocation();
  const { canGoBack, goBack } = useRouteStateHistoryNavigation();
  const tab = document.documentElement.dataset.nativeTabBar;
  const tabRoot = matchPath("/native/*", pathname) !== null;
  const isFramed = useIsSidebarFramed();
  useWindowVibrancyAttribute(isFramed);

  const panelShelfState = usePanelShelfState({
    isCompactViewport,
    isSidebarDrawerOpen: openMobile,
  });

  const shortcut = useAppCommandShortcut("sidebar.toggle");
  const isShortcutModifierHeld = useIsAppCommandModifierHeld();

  const triggerProps = {
    "aria-label": shortcut
      ? `Toggle sidebar (${shortcut.label})`
      : "Toggle sidebar",
    "aria-keyshortcuts": shortcut?.ariaKeyshortcuts,
    ...appCommandTarget("sidebar.toggle"),
  };

  const showsNativeTabLeadingPair =
    !isFramed &&
    !usesDesktopChrome &&
    isCompactViewport &&
    !openMobile &&
    !(tab !== undefined && tabRoot) &&
    tab !== undefined &&
    canGoBack;

  useLayoutEffect(() => {
    if (!showsNativeTabLeadingPair) {
      return;
    }

    document.documentElement.setAttribute("data-native-tab-leading", "pair");

    return () => {
      document.documentElement.removeAttribute("data-native-tab-leading");
    };
  }, [showsNativeTabLeadingPair]);

  if (isFramed) {
    return (
      <div
        data-testid="app-window-title-bar"
        style={{ zIndex: APP_OVERLAY_LAYER.sidebarTrigger }}
        className={cn(
          "fixed top-[env(safe-area-inset-top)] right-[env(safe-area-inset-right)] left-[env(safe-area-inset-left)]",
          "grid h-(--omnyo-window-title-bar-height) grid-cols-[minmax(min-content,1fr)_auto_minmax(max-content,1fr)] items-center gap-3",
          reserveMacosTrafficLights
            ? "[--omnyo-macos-chrome-control-y:calc(var(--omnyo-macos-traffic-light-axis)_-_var(--omnyo-window-title-bar-height)/2)]"
            : "[--omnyo-macos-chrome-control-y:0px]",
          MACOS_WINDOW_DRAG_CLASS,
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center",
            reserveMacosTrafficLights
              ? MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS
              : BROWSER_SIDEBAR_TRIGGER_INSET_CLASS,
          )}
        >
          <div
            className={cn(
              "flex shrink-0 items-center gap-(--omnyo-chrome-control-gap)",
              MACOS_CHROME_CONTROL_NO_DRAG_CLASS,
            )}
          >
            <SidebarTrigger
              {...triggerProps}
              className={TITLE_BAR_SEGMENT_CLASS}
            />
            <SidebarHistoryNavigationControls showShortcutHints={false} />
            <TitleBarShortcutHints sidebarShortcut={shortcut} />
          </div>
          {hostsPageChrome ? null : (
            <nav
              aria-label="Breadcrumb"
              data-testid="app-top-rail-breadcrumbs"
              className={cn(
                "ml-3 flex min-w-0 flex-1 items-center gap-1.5 [contain:inline-size]",
                MACOS_CHROME_CONTROL_AXIS_CLASS,
                isShortcutModifierHeld && "invisible",
              )}
            >
              <ScopedProjectTitle className="shrink-[2]" />
            </nav>
          )}
        </div>
        <div
          className={cn(
            "flex items-center gap-2",
            MACOS_CHROME_CONTROL_AXIS_CLASS,
          )}
        >
          <PluginTitleBarCenter />
        </div>
        <div className="col-start-3" />
      </div>
    );
  }

  if (usesDesktopChrome) {
    return (
      <div
        data-testid="app-desktop-sidebar-trigger"
        data-panel-shelf={panelShelfState}
        style={{ zIndex: APP_OVERLAY_LAYER.sidebarTrigger }}
        className={cn(
          "fixed top-0",
          COMPACT_SHELF_HIDDEN_FIXED_CHROME_CLASS,
          CHROME_ROW_CLASS,
          reserveMacosTrafficLights
            ? MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS
            : ["left-0", BROWSER_SIDEBAR_TRIGGER_INSET_CLASS],
          MACOS_WINDOW_DRAG_CLASS,
        )}
      >
        <SidebarTrigger
          className={MACOS_CHROME_CONTROL_NO_DRAG_CLASS}
          {...triggerProps}
        />
        <AppCommandShortcutHint
          shortcut={shortcut}
          className={cn(
            "absolute left-full ml-1",
            MACOS_CHROME_CONTROL_AXIS_CLASS,
          )}
        />
      </div>
    );
  }

  if (!isCompactViewport || openMobile || (tab !== undefined && tabRoot))
    return null;

  return (
    <div
      data-native-tab-leading={
        tab !== undefined && canGoBack ? "pair" : undefined
      }
      data-testid="app-sidebar-trigger-overlay"
      data-panel-shelf={panelShelfState}
      style={{
        zIndex: isCompactViewport
          ? APP_OVERLAY_LAYER.compactSidebarTrigger
          : APP_OVERLAY_LAYER.sidebarTrigger,
      }}
      className={cn(
        "fixed top-[env(safe-area-inset-top)] left-[env(safe-area-inset-left)]",
        COMPACT_SHELF_HIDDEN_FIXED_CHROME_CLASS,
        CHROME_ROW_CLASS,
        BROWSER_SIDEBAR_TRIGGER_INSET_CLASS,
      )}
    >
      <div className="relative inline-flex">
        {tab !== undefined && canGoBack ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Go back"
            onClick={goBack}
          >
            <Icon name="ChevronLeft" aria-hidden />
          </Button>
        ) : null}
        <SidebarTrigger {...triggerProps} />
        <PrimaryPluginNavUnreadDot />
      </div>
      <AppCommandShortcutHint
        shortcut={shortcut}
        className="absolute left-full ml-1"
      />
    </div>
  );
}

const routeTitles: Record<string, { title: string }> = {
  "/": { title: "Omnyo" },
  "/settings": { title: "Settings" },
  "/automations": { title: "Automations" },
  "/skills": { title: "Skills" },
};

function resolveRouteTitle(
  pathname: string,
  isCompactViewport = false,
): { title: string } | undefined {
  if (matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname)) {
    if (!isCompactViewport) return routeTitles[SETTINGS_ROUTE_PATH];

    const sectionId = pathname
      .slice(`${SETTINGS_ROUTE_PATH}/`.length)
      .split("/")[0];

    const section = SETTINGS_NAV_SECTIONS.find(
      (candidate) => candidate.id === sectionId,
    );

    return section
      ? { title: section.label }
      : routeTitles[SETTINGS_ROUTE_PATH];
  }

  return routeTitles[pathname];
}

interface AppHeaderProps {
  usesProjectChromeStyle: boolean;
  usesDesktopChrome: boolean;
  projectId?: string;
  project?: ProjectResponse;
  meta: {
    title: string;
    breadcrumbs?: Array<{ label: string; to?: string }>;
  };
}

function AppHeader({
  usesProjectChromeStyle,
  usesDesktopChrome,
  projectId,
  project,
  meta,
}: AppHeaderProps) {
  const isCompactViewport = useIsCompactViewport();
  const location = useLocation();

  const isSettingsSection =
    isCompactViewport &&
    location.pathname.startsWith(`${SETTINGS_ROUTE_PATH}/`);

  const headerBreadcrumbs = meta.breadcrumbs;

  const headerTitle =
    headerBreadcrumbs || usesProjectChromeStyle ? undefined : meta.title;

  const hasCenterContent = Boolean(headerBreadcrumbs) || Boolean(headerTitle);

  const center = headerBreadcrumbs ? (
    <div className="min-w-0 flex-1">
      <AppBreadcrumbs
        breadcrumbs={headerBreadcrumbs}
        usesDesktopChrome={usesDesktopChrome}
      />
    </div>
  ) : hasCenterContent ? (
    <div className="min-w-0 flex-1">
      {headerTitle ? (
        <p className="truncate text-sm font-semibold">{headerTitle}</p>
      ) : null}
    </div>
  ) : null;

  const actions =
    usesProjectChromeStyle &&
    projectId &&
    !isProjectlessProjectId(projectId) ? (
      <>
        <Link
          to={getSettingsProjectRoutePath(projectId)}
          className={cn(
            HEADER_ICON_BUTTON_CLASS,
            "inline-flex items-center justify-center transition-colors",
            "text-muted-foreground hover:bg-state-hover hover:text-foreground",
          )}
          aria-label="Project settings"
        >
          <Icon name="Settings" />
        </Link>
        {project ? (
          <ProjectActionsMenu
            project={project}
            triggerClassName={HEADER_ICON_BUTTON_CLASS}
          />
        ) : null}
      </>
    ) : null;

  return (
    <AppPageHeader
      center={
        isSettingsSection ? (
          <>
            <Link
              to={SETTINGS_ROUTE_PATH}
              aria-label="Back to Settings"
              className={cn(
                HEADER_ICON_BUTTON_CLASS,
                "inline-flex shrink-0 items-center justify-center",
              )}
            >
              <Icon name="ChevronLeft" />
            </Link>
            {center}
          </>
        ) : (
          center
        )
      }
      actions={actions}
    />
  );
}

interface AppLayoutProps {
  children: ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const quickCreateProject = useQuickCreateProjectController();
  const isCompactViewport = useIsCompactViewport();
  const store = useStore();
  const [contentShell, setContentShell] = useState<HTMLDivElement | null>(null);

  const restoreIOSViewportOnKeyboardDismissal = useMemo(
    () => isIOSWebKit(navigator),
    [],
  );

  useMobileVisualViewportHeight(
    contentShell,
    isCompactViewport || restoreIOSViewportOnKeyboardDismissal,
    restoreIOSViewportOnKeyboardDismissal,
    isCompactViewport ? "compact" : "framed",
  );
  const location = useLocation();
  const toolbarScrolled = useToolbarScrollEdge(contentShell, location.pathname);

  const { projectId, threadId, isThreadView, isArchivedView, isRootView } =
    useRouteState();

  const [resourceRouteLabel, setResourceRouteLabel] = useAtom(
    resourceRouteLabelAtom,
  );

  useEffect(() => {
    setResourceRouteLabel(null);

    function handleResourceRouteLabel(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const detail = event.detail;

      if (
        typeof detail !== "object" ||
        detail === null ||
        !("label" in detail) ||
        (typeof detail.label !== "string" && detail.label !== null)
      ) {
        return;
      }

      setResourceRouteLabel(detail.label);
    }

    window.addEventListener(
      RESOURCE_ROUTE_LABEL_EVENT,
      handleResourceRouteLabel,
    );

    return () => {
      window.removeEventListener(
        RESOURCE_ROUTE_LABEL_EVENT,
        handleResourceRouteLabel,
      );
    };
  }, [location.pathname, setResourceRouteLabel]);
  const navigate = useNavigate();

  const { appRoutePath, settingsRoutePath, toolsBackRoutePath } =
    useAppSettingsRouteMemory();

  const isChatOnlyMember = useIsChatOnlyMember();

  const setRootComposeProjectId = useSetRootComposeProjectId();
  const sidebarScope = useSidebarScope();
  const openThreadInLayout = useOpenThreadInLayout();
  useEffect(
    () =>
      wsManager.onThreadOpen((signal) => {
        const tab = document.documentElement.dataset.nativeTabBar;

        if (signal.file !== null || (tab !== undefined && tab !== "chats")) {
          return;
        }

        openThreadInLayout(
          { projectId: signal.projectId, threadId: signal.threadId },
          signal.split,
        );
      }),
    [openThreadInLayout],
  );
  useAppCommandHandler("thread.new", () => {
    if (isChatOnlyMember) return false;

    const entry = resolveNewChatEntry({
      launcher: store.get(newChatLauncherAtom),
      otherModalOpen: hasOpenModal(),
      compact: isCompactViewport,
      pathname: location.pathname,
      layout: store.get(splitLayoutAtom),
    });

    if (entry.kind === "ignore") return false;

    if (entry.kind !== "focus-launcher") {
      const newChatProjectId =
        sidebarScope.kind === "project" ? sidebarScope.projectId : projectId;

      if (newChatProjectId !== undefined) {
        setRootComposeProjectId(newChatProjectId);
      }
    }

    if (entry.kind === "show-page") {
      void navigate(getRootComposeRoutePath(), {
        state: { focusPrompt: true },
      });

      return true;
    }

    store.set(newChatLauncherAtom, openNewChatLauncher);

    return true;
  });
  useAppCommandHandler("settings.open", () => {
    const desktop = getOmnyoDesktopInfo();

    if (desktop?.platform === "macos" && desktop.openSettingsWindow)
      desktop.openSettingsWindow();
    else void navigate(settingsRoutePath);

    return true;
  });
  useAppCommandHandler("settings.openServers", () => {
    void navigate(getSettingsRoutePath("machines"));

    return true;
  });
  useServerDaemonLogsCommand();
  useDataDirectoryCommand();
  useWindowReloadCommand();
  const teamMeQuery = useTeamMe();

  const isOwnerCommandsEnabled =
    teamMeQuery.data?.role === "owner" &&
    !(teamMeQuery.data === undefined && teamMeQuery.isLoading);

  usePluginSafeModeCommands({ enabled: isOwnerCommandsEnabled });
  usePluginCachePruneCommand({ enabled: isOwnerCommandsEnabled });

  const archivedSectionId = isArchivedView
    ? new URLSearchParams(location.search).get("sectionId")
    : null;

  const navPanelChrome = usePluginNavPanelChrome();

  const isGlobalSettingsView =
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, location.pathname) !== null;

  const splitLayout = useAtomValue(splitLayoutAtom);

  const isPluginsWorkspace =
    isPluginsRoutePath(location.pathname) &&
    !holdsPluginDetailRoute(splitLayout, location.pathname);

  const backToAppRoutePath = isGlobalSettingsView
    ? appRoutePath
    : isPluginsWorkspace
      ? toolsBackRoutePath
      : null;

  const sidebarContentPathname = useSidebarContentPathname();

  const sidebarPluginMatch = matchPath(
    PLUGIN_PANEL_ROUTE_PATH,
    sidebarContentPathname,
  );

  const sidebarPluginPanel = sidebarPluginMatch
    ? navPanelChrome.find(
        (candidate) =>
          candidate.chrome.pluginId === sidebarPluginMatch.params.pluginId &&
          candidate.chrome.path === sidebarPluginMatch.params.panelPath,
      )?.panel
    : undefined;

  const pluginPanelMatch = matchPath(
    PLUGIN_PANEL_ROUTE_PATH,
    location.pathname,
  );

  const pluginPanelEntry = pluginPanelMatch
    ? navPanelChrome.find(
        (candidate) =>
          candidate.chrome.pluginId === pluginPanelMatch.params.pluginId &&
          candidate.chrome.path === pluginPanelMatch.params.panelPath,
      )
    : undefined;

  const pluginPanel = pluginPanelEntry?.panel ?? undefined;

  const activePluginSidebar = useMemo(() => {
    const routePaneContent = paneContentForPathname(location.pathname);

    const reconciledSplitLayout =
      routePaneContent !== null
        ? reconcileLayoutForContent(splitLayout, routePaneContent)
        : splitLayout;

    const focusedPane =
      reconciledSplitLayout !== null
        ? (listPanes(reconciledSplitLayout.root).find(
            (pane) => pane.paneId === reconciledSplitLayout.focusedPaneId,
          ) ?? null)
        : null;

    const focusedContent =
      focusedPane === null ? null : getActiveContent(focusedPane);

    if (
      location.pathname !== NEEDS_YOU_ROUTE_PATH &&
      focusedContent?.kind === "plugin-panel"
    ) {
      const focusedPanelContent = focusedContent;

      const focusedEntry = navPanelChrome.find(
        (candidate) =>
          candidate.chrome.pluginId === focusedPanelContent.pluginId &&
          candidate.chrome.path === focusedPanelContent.panelPath,
      );

      if (focusedEntry?.panel?.experimental_sidebar) {
        return {
          panel: focusedEntry.panel,
          subPath: focusedPanelContent.subPath,
        };
      }
    }

    if (sidebarPluginPanel?.experimental_sidebar) {
      return {
        panel: sidebarPluginPanel,
        subPath: sidebarPluginMatch?.params["*"] ?? "",
      };
    }

    return null;
  }, [
    location.pathname,
    navPanelChrome,
    sidebarPluginPanel,
    sidebarPluginMatch,
    splitLayout,
  ]);

  const sidebarNavigationQuery = useSidebarNavigation();

  const projects = useMemo(
    () => sidebarNavigationQuery.data?.projects.map(stripProjectThreads),
    [sidebarNavigationQuery.data],
  );

  const sidebarThreads = useMemo(() => {
    const sidebarNavigation = sidebarNavigationQuery.data;

    if (!sidebarNavigation) {
      return [];
    }

    return [
      ...sidebarNavigation.projects.flatMap((project) => project.threads),
      ...sidebarNavigation.personalProject.threads,
    ];
  }, [sidebarNavigationQuery.data]);

  const nonArchivedThreads = useNonArchivedThreads(sidebarThreads);
  useActiveThreadPreloading(nonArchivedThreads);
  useThreadAttentionCache();

  useDesktopOpenThread({
    threads: nonArchivedThreads,
    openThread: openThreadInLayout,
    navigate,
  });

  const titleMentionResources = useSidebarThreadTitleMentionResources(
    sidebarNavigationQuery.data,
  );

  const threadDetailBootstrapQuery = useThreadDetailBootstrap(threadId ?? "", {
    enabled: isThreadView && Boolean(threadId),
    timelinePrefetch: isThreadView && Boolean(threadId),
  });

  const hasThreadDetailBootstrapSettled =
    threadDetailBootstrapQuery.isSuccess || threadDetailBootstrapQuery.isError;

  const resolvedThreadProjectId = threadDetailBootstrapQuery.data?.projectId;

  const canonicalThreadRoutePath =
    isThreadView &&
    projectId !== undefined &&
    threadId !== undefined &&
    resolvedThreadProjectId !== undefined &&
    resolvedThreadProjectId !== projectId
      ? getThreadRoutePath({
          projectId: resolvedThreadProjectId,
          threadId,
        })
      : null;

  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);
  const liveWidthRef = useRef(0);
  const animationFrameRef = useRef<number | null>(null);

  const showHeader =
    !isThreadView &&
    !isRootView &&
    pluginPanelMatch === null &&
    location.pathname !== NEEDS_YOU_ROUTE_PATH;

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const desktopWindowState = { isFullScreen: useDesktopIsFullScreen() };
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  const reserveMacosTrafficLights = shouldReserveMacosTrafficLights({
    desktopInfo,
    windowState: desktopWindowState,
  });

  const project = projectId
    ? projects?.find((candidate) => candidate.id === projectId)
    : undefined;

  const archivedSectionName = archivedSectionId
    ? (sidebarNavigationQuery.data?.sections.find(
        (section) => section.id === archivedSectionId,
      )?.name ?? archivedSectionId)
    : null;

  const projectName = projectId ? project?.name : undefined;
  const projectLabel = projectName ?? (projectId ? projectId : undefined);

  const { data: thread } = useThread(threadId ?? "", {
    enabled:
      Boolean(threadId) && (!isThreadView || hasThreadDetailBootstrapSettled),
    refetchOnMount:
      isThreadView &&
      didThreadDetailBootstrapRefreshAfterMount(threadDetailBootstrapQuery)
        ? false
        : "always",
  });

  const threadDisplayTitle = thread
    ? resolveThreadTitleDisplayText(
        getThreadDisplayTitle(thread),
        titleMentionResources,
      )
    : threadId
      ? `Thread ${threadId.slice(0, 8)}`
      : "Thread";

  const toolsBreadcrumbs = resolveToolsBreadcrumbs(
    location.pathname,
    location.search,
    resourceRouteLabel,
  );

  const automationBreadcrumbs = resolveAutomationBreadcrumbs(
    location.pathname,
    resourceRouteLabel,
  );

  const documentTitleBreadcrumbs = toolsBreadcrumbs ?? automationBreadcrumbs;

  const resourceWorkspaceHeaderMeta = resolvePluginsWorkspaceHeaderMeta(
    location.pathname,
    location.search,
  );

  const meta =
    resourceWorkspaceHeaderMeta?.kind === "section-title"
      ? { title: resourceWorkspaceHeaderMeta.title }
      : resourceWorkspaceHeaderMeta?.kind === "breadcrumbs"
        ? {
            title: "",
            breadcrumbs: resourceWorkspaceHeaderMeta.breadcrumbs,
          }
        : automationBreadcrumbs !== null
          ? { title: "", breadcrumbs: automationBreadcrumbs }
          : isArchivedView && projectId
            ? isProjectlessProjectId(projectId)
              ? {
                  title: "",
                  breadcrumbs: [
                    { label: "Threads", to: getRootComposeRoutePath() },
                    ...(archivedSectionName
                      ? [{ label: archivedSectionName }]
                      : []),
                    { label: "Archived" },
                  ],
                }
              : {
                  title: "",
                  breadcrumbs: [
                    {
                      label: projectLabel ?? projectId,
                      to: getLegacyProjectComposeRoutePath(projectId),
                    },
                    { label: "Archived" },
                  ],
                }
            : projectId
              ? {
                  title: projectLabel ?? projectId,
                }
              : (resolveRouteTitle(location.pathname, isCompactViewport) ?? {
                  title: "",
                });

  const scopedProject = useSidebarScopedProject();

  const pageDocumentTitle = (() => {
    if (isThreadView) {
      return threadDisplayTitle;
    }

    if (pluginPanel) {
      return pluginPanel.title;
    }

    if (documentTitleBreadcrumbs) {
      const sectionLabel = documentTitleBreadcrumbs[0]?.label ?? "Omnyo";
      const pageLabel = documentTitleBreadcrumbs.at(-1)?.label ?? sectionLabel;

      return pageLabel === sectionLabel
        ? sectionLabel
        : `${pageLabel} · ${sectionLabel}`;
    }

    if (isArchivedView && projectId) {
      if (isProjectlessProjectId(projectId)) {
        return archivedSectionName
          ? `${archivedSectionName} · Archived`
          : "Threads · Archived";
      }

      return `${projectLabel ?? projectId} · Archived`;
    }

    if (projectId) {
      return projectLabel ?? projectId;
    }

    const routeTitle = resolveRouteTitle(
      location.pathname,
      isCompactViewport,
    )?.title;

    return routeTitle && routeTitle.length > 0 ? routeTitle : "Omnyo";
  })();

  const documentTitle = scopedWindowTitle(
    pageDocumentTitle,
    scopedProject?.name ?? null,
  );

  const pageDocumentTitleRef = useLatestRef(pageDocumentTitle);
  const windowRightPanelOpen = useAtomValue(windowRightPanelOpenAtom);
  const currentSidebarScope = useAtomValue(sidebarScopeAtom);

  useLayoutEffect(
    () =>
      registerAppRouteHistorySnapshotController({
        capture: () => ({
          layout: store.get(splitLayoutAtom),
          rightPanelOpen: store.get(windowRightPanelOpenAtom),
          scope: store.get(sidebarScopeAtom),
          title: pageDocumentTitleRef.current,
        }),
        restore: (snapshot, entry) => {
          if (snapshot.layout !== null) {
            store.set(splitLayoutAtom, snapshot.layout);
            const currentMax = store.get(maximizedPaneIdAtom);

            if (
              currentMax !== null &&
              findPane(snapshot.layout.root, currentMax) === null
            ) {
              store.set(maximizedPaneIdAtom, null);
            }
          }

          store.set(sidebarScopeAtom, snapshot.scope);
          store.set(pendingRightPanelRestoreAtom, {
            locationKey: entry.key,
            isOpen: snapshot.rightPanelOpen,
          });
        },
      }),
    [pageDocumentTitleRef, store],
  );

  useLayoutEffect(() => {
    updateCurrentAppRouteHistorySnapshot();
  }, [
    location.key,
    pageDocumentTitle,
    splitLayout,
    currentSidebarScope,
    windowRightPanelOpen,
  ]);

  const currentThreadPendingInteractionsQuery = useThreadPendingInteractions(
    threadId ?? "",
    { enabled: isThreadView && Boolean(threadId) },
  );

  const currentThreadHasPendingInteraction =
    (currentThreadPendingInteractionsQuery.data?.length ?? 0) > 0;

  const faviconBadge = shouldShowFaviconAttentionDot({
    currentThreadHasPendingInteraction,
    currentThreadId: threadId,
    isThreadView,
    sidebarThreads,
    thread,
  })
    ? "unread"
    : "none";

  useFaviconBadge(faviconBadge);

  const handleResizeMouseDown = useCallback(
    (event: SidebarResizeMouseEvent) => {
      event.preventDefault();
      setIsSidebarResizing(true);
      startXRef.current = event.clientX;
      startWidthRef.current = store.get(sidebarWidthAtom);
      liveWidthRef.current = startWidthRef.current;
      document.body.classList.add("sidebar-resizing");
    },
    [store],
  );

  const finishSidebarResize = useCallback(() => {
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    flushSync(() => {
      store.set(sidebarWidthAtom, liveWidthRef.current);
      store.set(sidebarLiveWidthAtom, null);
    });
    dispatchBrowserViewBoundsSync();
    setIsSidebarResizing(false);
    resetSidebarResizeDocumentState();
  }, [store]);

  useEffect(() => {
    if (!isSidebarResizing) return;

    const applyLiveWidth = () => {
      animationFrameRef.current = null;
      flushSync(() => {
        store.set(sidebarLiveWidthAtom, liveWidthRef.current);
      });
      dispatchBrowserViewBoundsSync();
    };

    const handleMouseMove = (event: MouseEvent) => {
      const delta = event.clientX - startXRef.current;
      liveWidthRef.current = clampSidebarWidth(startWidthRef.current + delta);

      if (animationFrameRef.current === null) {
        animationFrameRef.current =
          window.requestAnimationFrame(applyLiveWidth);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        finishSidebarResize();
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", finishSidebarResize);
    window.addEventListener("blur", finishSidebarResize);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", finishSidebarResize);
      window.removeEventListener("blur", finishSidebarResize);
      window.removeEventListener("keydown", handleKeyDown);

      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }

      store.set(sidebarLiveWidthAtom, null);
      resetSidebarResizeDocumentState();
    };
  }, [finishSidebarResize, isSidebarResizing, store]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = documentTitle;
  }, [documentTitle]);

  return (
    <SidebarThreadEntriesProvider navigation={sidebarNavigationQuery.data}>
      <ProjectActionsProvider>
        <ThreadTitleMentionResourcesProvider {...titleMentionResources}>
          <ActionHistoryProvider>
            <ThreadActionsProvider>
              <NeedsYouHost enabled={!isChatOnlyMember}>
                <SidebarStateBridge
                  framed
                  usesDesktopChrome={usesDesktopChrome}
                >
                  {canonicalThreadRoutePath !== null ? (
                    <Navigate
                      to={{
                        pathname: canonicalThreadRoutePath,
                        search: location.search,
                        hash: location.hash,
                      }}
                      replace
                    />
                  ) : null}
                  {backToAppRoutePath !== null && !isSidebarResizing ? (
                    <BackToAppCommandHandler routePath={backToAppRoutePath} />
                  ) : null}
                  <HistoryCommandHandlers />
                  <HistoryMouseButtonHandler />
                  <ActionHistoryCommandHandlers />
                  <AppShellFrame
                    mode={
                      isGlobalSettingsView
                        ? "settings"
                        : isPluginsWorkspace
                          ? "plugins"
                          : "app"
                    }
                    pluginSidebar={activePluginSidebar}
                    onResizeMouseDown={handleResizeMouseDown}
                    onResetSidebarWidth={() =>
                      store.set(sidebarWidthAtom, SIDEBAR_DEFAULT_WIDTH)
                    }
                    isResizing={isSidebarResizing}
                    settingsToggleRoutePath={
                      isGlobalSettingsView ? appRoutePath : settingsRoutePath
                    }
                  >
                    <ToolbarScrollEdgeContext.Provider value={toolbarScrolled}>
                      <PageRefreshActivityProvider>
                        <div
                          ref={setContentShell}
                          data-testid="app-layout-content-shell"
                          data-app-content-shell=""
                          className="relative flex h-full min-h-0 min-w-0 w-full flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)] group-data-[framed]/sidebar-wrapper:pt-0 group-data-[framed]/sidebar-wrapper:pr-0 group-data-[framed]/sidebar-wrapper:pb-0 group-data-[framed]/sidebar-wrapper:pl-0"
                        >
                          {isChatOnlyMember ? null : (
                            <OwnerOnlyUsageCountNotice />
                          )}
                          {showHeader ? (
                            <AppHeader
                              usesDesktopChrome={usesDesktopChrome}
                              usesProjectChromeStyle={
                                isRootView || isArchivedView
                              }
                              projectId={projectId}
                              project={project}
                              meta={meta}
                            />
                          ) : null}
                          <MacosPermissionsCatcherBanner
                            padForTrafficLights={
                              !showHeader && reserveMacosTrafficLights
                            }
                            padForRightToggle={!showHeader && isRootView}
                          />
                          <main className="flex min-h-0 flex-1 flex-col p-4 md:p-5">
                            {children}
                          </main>
                        </div>
                      </PageRefreshActivityProvider>
                    </ToolbarScrollEdgeContext.Provider>
                  </AppShellFrame>
                  <SidebarTriggerOverlay
                    hostsPageChrome={isThreadView || pluginPanelMatch !== null}
                    reserveMacosTrafficLights={reserveMacosTrafficLights}
                    usesDesktopChrome={usesDesktopChrome}
                  />
                </SidebarStateBridge>
              </NeedsYouHost>
              <PluginAppOverlays />
              <IframeDragGuardOverlay
                active={isSidebarResizing}
                cursor="col-resize"
              />
              <CommandPalette
                threadId={threadId ?? null}
                projectId={projectId ?? null}
              />
              {isChatOnlyMember ? null : <NewChatLauncherOverlay />}
              <ThreadGroupCommandHandler />
              <ProjectPathDialog
                target={quickCreateProject.projectPathDialog.target}
                pending={quickCreateProject.isCreating}
                platform={quickCreateProject.platform}
                hostId={quickCreateProject.hostId}
                hostName={quickCreateProject.hostName}
                hosts={quickCreateProject.hosts}
                onOpenChange={quickCreateProject.projectPathDialog.onOpenChange}
                onSubmit={quickCreateProject.submitProjectPath}
              />
            </ThreadActionsProvider>
          </ActionHistoryProvider>
        </ThreadTitleMentionResourcesProvider>
      </ProjectActionsProvider>
    </SidebarThreadEntriesProvider>
  );
}
