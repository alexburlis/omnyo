import {
  useToolbarScrollEdge,
  usesToolbarScrollUnder,
  ToolbarScrollEdgeContext,
} from "./useToolbarScrollEdge";
import { useLatestRef } from "@/hooks/useLatestRef";
import { SETTINGS_NAV_SECTIONS } from "@/components/settings/settings-sections";
import { OwnerOnlyUsageCountNotice } from "@/components/settings/UsagePrivacyControls";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { atom, useAtom, useAtomValue, useStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  matchPath,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { RESOURCE_ROUTE_LABEL_EVENT } from "@omnyo/shared-ui/resource-route-label";
import {
  SidebarProvider,
  SidebarTrigger,
  useIsMobileSidebarOpen,
  useIsSidebarShowing,
  useSidebarActions,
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
import { ServerConnectionBanner } from "./ServerConnectionBanner";
import { NEEDS_YOU_ROUTE_PATH } from "@/lib/needs-you-model";
import {
  resolveAutomationBreadcrumbs,
  resolvePluginsWorkspaceHeaderMeta,
  resolveToolsBreadcrumbs,
} from "@/components/tools/tools-navigation";
import { AppBreadcrumbs } from "./AppBreadcrumbs";
import { resourceRouteLabelAtom } from "./resourceRouteLabelAtom";
import {
  AppPageHeader,
  HEADER_ICON_BUTTON_CLASS,
  HEADER_SEAM_CLASS,
} from "./AppPageHeader";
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
  getSettingsRoutePath,
  getRootComposeRoutePath,
  getThreadRoutePath,
  isPluginsRoutePath,
  PLUGIN_PANEL_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { useQuickCreateProjectController } from "@/hooks/useQuickCreateProject";
import { IframeDragGuardOverlay } from "@/lib/iframe-drag-guard";
import { SidebarResizeProvider } from "@/components/sidebar/SidebarChrome";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import { useFaviconBadge } from "@/lib/favicon-color-preference";
import { shouldShowFaviconAttentionDot } from "./faviconAttentionDot";
import { AppShellFrame } from "./AppShellFrame";
import type { ActivePluginPageSidebar } from "./AppLayoutSidebar";

import {
  hasOpenModal,
  useAppCommandHandler,
  useDesktopMenuTitle,
  useAppCommandShortcut,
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
import { resolveSettingsRoute } from "@/components/settings/settings-route";
import { SettingsBackLink } from "@/components/settings/SettingsBackLink";
import {
  isSettingsRoutePath,
  useAppSettingsRouteMemory,
  useSettingsNavigate,
} from "@/hooks/useAppSettingsRouteMemory";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { useIsChatOnlyMember } from "@/lib/team";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
  useSidebarScope,
} from "@/components/sidebar/sidebarScope";
import { useAccountNavigation } from "./useAccountNavigation";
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
  children: ReactNode;
}

type SidebarResizeMouseEvent = ReactMouseEvent<HTMLDivElement>;

type SidebarOpenChangeHandler = (open: boolean) => void;

function SidebarStateBridge({ framed, children }: SidebarStateBridgeProps) {
  const [appOpen, setAppOpen] = useAtom(sidebarOpenAtom);

  const { open, setOpen } = usePluginPageSidebarState(appOpen, setAppOpen);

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

  return (
    <SidebarProvider
      width={`${sidebarLiveWidth ?? sidebarWidth}px`}
      framed={framed}
      data-testid="app-layout-root"
      defaultOpenMobile={launchesIntoInbox}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <SidebarToggleCommand />
      {children}
    </SidebarProvider>
  );
}

function SidebarToggleCommand() {
  const { toggleSidebar, closeMobileSidebar } = useSidebarActions();
  const { pathname, key } = useLocation();
  const compact = useIsCompactViewport();
  const settingsKey = isSettingsRoutePath(pathname) ? key : null;
  const previousSettingsKey = useRef(settingsKey);

  useLayoutEffect(() => {
    if (settingsKey !== null || previousSettingsKey.current !== null) {
      closeMobileSidebar();
    }

    previousSettingsKey.current = settingsKey;
  }, [closeMobileSidebar, compact, settingsKey]);
  const showing = useIsSidebarShowing();

  useDesktopMenuTitle(
    "sidebar.toggle",
    showing ? "Hide Sidebar" : "Show Sidebar",
  );
  useAppCommandHandler("sidebar.toggle", () => {
    toggleSidebar();

    return true;
  });

  return null;
}

function SettingsCommands({ togglePath }: { togglePath: string }) {
  const navigate = useAccountNavigation();
  useDesktopMenuTitle(
    "settings.open",
    isSettingsRoutePath(togglePath) ? "Open Settings" : "Close Settings",
  );
  useAppCommandHandler("settings.open", () => {
    navigate(togglePath);

    return true;
  });
  useAppCommandHandler("settings.openServers", () => {
    navigate(getSettingsRoutePath("machines"));

    return true;
  });

  return null;
}

function resetSidebarResizeDocumentState(): void {
  document.body.classList.remove("sidebar-resizing");
}

function applySidebarWidthVar(
  targets: readonly HTMLElement[],
  width: number,
): void {
  const value = `${width}px`;

  for (const target of targets) {
    target.style.setProperty("--sidebar-width", value);
  }
}

interface SidebarTriggerOverlayProps {
  hideCompactSidebarTrigger: boolean;
  reserveMacosTrafficLights: boolean;
  usesDesktopChrome: boolean;
}

function SidebarTriggerOverlay({
  hideCompactSidebarTrigger,
  reserveMacosTrafficLights,
  usesDesktopChrome,
}: SidebarTriggerOverlayProps) {
  const isCompactViewport = useIsCompactViewport();
  const openMobile = useIsMobileSidebarOpen();
  const { pathname } = useLocation();
  const { canGoBack, goBack } = useRouteStateHistoryNavigation();
  const tab = document.documentElement.dataset.nativeTabBar;
  const tabRoot = matchPath("/native/*", pathname) !== null;

  const showsBackButton =
    tab !== undefined && canGoBack && !isSettingsRoutePath(pathname);

  const isFramed = !isCompactViewport;
  useWindowVibrancyAttribute(isFramed);

  const panelShelfState = usePanelShelfState({
    isCompactViewport,
    isSidebarDrawerOpen: openMobile,
  });

  const shortcut = useAppCommandShortcut("sidebar.toggle");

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
    !hideCompactSidebarTrigger &&
    !(tab !== undefined && tabRoot) &&
    showsBackButton;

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
    return null;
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

  if (hideCompactSidebarTrigger && !showsBackButton) return null;

  return (
    <div
      data-native-tab-leading={
        showsBackButton && !hideCompactSidebarTrigger ? "pair" : undefined
      }
      data-compact-sidebar-trigger=""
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
        {showsBackButton ? (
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
        {hideCompactSidebarTrigger ? null : (
          <>
            <SidebarTrigger {...triggerProps} />
            <PrimaryPluginNavUnreadDot />
          </>
        )}
      </div>
      {hideCompactSidebarTrigger ? null : (
        <AppCommandShortcutHint
          shortcut={shortcut}
          className="absolute left-full ml-1"
        />
      )}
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
  location: { pathname: string; search: string },
  isCompactViewport = false,
): { title: string } | undefined {
  const { pathname } = location;

  if (matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname)) {
    if (!isCompactViewport) return routeTitles[SETTINGS_ROUTE_PATH];

    const route = resolveSettingsRoute(location, true);

    if (route?.kind === "plugin") return { title: "Plugin settings" };

    if (route?.kind === "installed-detail")
      return {
        title: route.detailsParent ? "Plugin settings" : "Plugin details",
      };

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
  closeSettingsPath: string | null;
  usesDesktopChrome: boolean;
  meta: {
    title: string;
    breadcrumbs?: Array<{ label: string; to?: string }>;
  };
}

function AppHeader({
  usesDesktopChrome,
  meta,
  closeSettingsPath,
}: AppHeaderProps) {
  const navigate = useSettingsNavigate();
  const isCompactViewport = useIsCompactViewport();
  const settings = isSettingsRoutePath(useLocation().pathname);

  const headerBreadcrumbs = meta.breadcrumbs;

  const headerTitle = headerBreadcrumbs ? undefined : meta.title;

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
        <h1 className="truncate text-sm font-semibold">{headerTitle}</h1>
      ) : null}
    </div>
  ) : null;

  return (
    <AppPageHeader
      className={settings && !isCompactViewport ? HEADER_SEAM_CLASS : undefined}
      showBottomFade={!(settings && !isCompactViewport)}
      center={
        settings ? (
          <>
            <SettingsBackLink
              placement="header"
              className={cn(
                HEADER_ICON_BUTTON_CLASS,
                "inline-flex shrink-0 items-center justify-center",
              )}
            />
            {center}
          </>
        ) : (
          center
        )
      }
      actions={
        closeSettingsPath === null ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={HEADER_ICON_BUTTON_CLASS}
            aria-label="Close Settings"
            onClick={() => navigate(closeSettingsPath)}
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        )
      }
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

  const toolbarScrolled = useToolbarScrollEdge(
    usesToolbarScrollUnder(isCompactViewport) ? contentShell : null,
    location.pathname,
  );

  const { projectId, threadId, isThreadView, isRootView } = useRouteState();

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
  const isGlobalSettingsView = isSettingsRoutePath(location.pathname);

  const closeSettingsPath =
    isGlobalSettingsView && !isSettingsRoutePath(appRoutePath)
      ? appRoutePath
      : null;

  const settingsToggleRoutePath = isGlobalSettingsView
    ? (closeSettingsPath ??
      (isCompactViewport ? SETTINGS_ROUTE_PATH : appRoutePath))
    : settingsRoutePath;

  useServerDaemonLogsCommand();
  useDataDirectoryCommand();
  useWindowReloadCommand();
  const teamMeQuery = useTeamMe();

  const isOwnerCommandsEnabled =
    teamMeQuery.data?.role === "owner" &&
    !(teamMeQuery.data === undefined && teamMeQuery.isLoading);

  usePluginSafeModeCommands({ enabled: isOwnerCommandsEnabled });
  usePluginCachePruneCommand({ enabled: isOwnerCommandsEnabled });

  const navPanelChrome = usePluginNavPanelChrome();

  const splitLayout = useAtomValue(splitLayoutAtom);

  const isPluginsWorkspace =
    isPluginsRoutePath(location.pathname) &&
    !holdsPluginDetailRoute(splitLayout, location.pathname);

  const backToAppRoutePath = isGlobalSettingsView
    ? closeSettingsPath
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

  const routePaneContent = useMemo(
    () => paneContentForPathname(location.pathname),
    [location.pathname],
  );

  const resolvedAppList = useMemo<
    | { kind: "agents" }
    | { kind: "plugin"; sidebar: ActivePluginPageSidebar }
    | { kind: "keep" }
  >(() => {
    if (
      location.pathname === NEEDS_YOU_ROUTE_PATH ||
      isGlobalSettingsView ||
      isPluginsWorkspace
    ) {
      return { kind: "keep" };
    }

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

    if (focusedContent !== null) {
      if (
        focusedContent.kind === "thread" ||
        focusedContent.kind === "new-thread"
      ) {
        return { kind: "agents" };
      }

      if (focusedContent.kind === "plugin-panel") {
        const focusedEntry = navPanelChrome.find(
          (candidate) =>
            candidate.chrome.pluginId === focusedContent.pluginId &&
            candidate.chrome.path === focusedContent.panelPath,
        );

        return focusedEntry?.panel?.experimental_sidebar
          ? {
              kind: "plugin",
              sidebar: {
                panel: focusedEntry.panel,
                subPath: focusedContent.subPath,
              },
            }
          : { kind: "keep" };
      }

      return { kind: "keep" };
    }

    if (sidebarPluginPanel?.experimental_sidebar) {
      return {
        kind: "plugin",
        sidebar: {
          panel: sidebarPluginPanel,
          subPath: sidebarPluginMatch?.params["*"] ?? "",
        },
      };
    }

    if (sidebarPluginPanel !== undefined) {
      return { kind: "keep" };
    }

    return { kind: "agents" };
  }, [
    routePaneContent,
    isGlobalSettingsView,
    isPluginsWorkspace,
    location.pathname,
    navPanelChrome,
    sidebarPluginPanel,
    sidebarPluginMatch,
    splitLayout,
  ]);

  const [lastAppPluginSidebar, setLastAppPluginSidebar] =
    useState<ActivePluginPageSidebar | null>(null);

  if (resolvedAppList.kind === "agents" && lastAppPluginSidebar !== null) {
    setLastAppPluginSidebar(null);
  } else if (
    resolvedAppList.kind === "plugin" &&
    (lastAppPluginSidebar?.panel !== resolvedAppList.sidebar.panel ||
      lastAppPluginSidebar?.subPath !== resolvedAppList.sidebar.subPath)
  ) {
    setLastAppPluginSidebar(resolvedAppList.sidebar);
  }

  const activePluginSidebar =
    resolvedAppList.kind === "plugin"
      ? resolvedAppList.sidebar
      : resolvedAppList.kind === "agents"
        ? null
        : lastAppPluginSidebar;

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
  useActiveThreadPreloading(nonArchivedThreads, location.key);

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

  const sidebarWidth = useAtomValue(sidebarWidthAtom);
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);
  const liveWidthRef = useRef(0);
  const animationFrameRef = useRef<number | null>(null);
  const sidebarResizeTargetsRef = useRef<HTMLElement[]>([]);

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

  const projectName = projectId ? project?.name : undefined;
  const projectLabel = projectName ?? (projectId ? projectId : undefined);

  const threadQueryEnabled =
    Boolean(threadId) && (!isThreadView || hasThreadDetailBootstrapSettled);

  const threadQueryRefetchOnMount =
    isThreadView &&
    didThreadDetailBootstrapRefreshAfterMount(threadDetailBootstrapQuery)
      ? false
      : true;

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
          : projectId
            ? {
                title: projectLabel ?? projectId,
              }
            : (resolveRouteTitle(location, isCompactViewport) ?? {
                title: "",
              });

  const scopedProject = useSidebarScopedProject();

  const pageDocumentTitle = (() => {
    if (isThreadView) {
      return threadId ? `Thread ${threadId.slice(0, 8)}` : "Thread";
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

    if (projectId) {
      return projectLabel ?? projectId;
    }

    const routeTitle = resolveRouteTitle(location, isCompactViewport)?.title;

    return routeTitle && routeTitle.length > 0 ? routeTitle : "Omnyo";
  })();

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

  const handleResizeMouseDown = useCallback(
    (event: SidebarResizeMouseEvent) => {
      event.preventDefault();
      setIsSidebarResizing(true);
      startXRef.current = event.clientX;
      startWidthRef.current = store.get(sidebarWidthAtom);
      liveWidthRef.current = startWidthRef.current;
      sidebarResizeTargetsRef.current = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-sidebar="gap"], [data-sidebar="panel"]',
        ),
      );
      document.body.classList.add("sidebar-resizing");
    },
    [store],
  );

  const finishSidebarResize = useCallback(
    (commit = true) => {
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }

      const targets = sidebarResizeTargetsRef.current;
      sidebarResizeTargetsRef.current = [];
      const finalWidth = commit ? liveWidthRef.current : startWidthRef.current;

      if (!commit) {
        liveWidthRef.current = startWidthRef.current;
      }

      applySidebarWidthVar(targets, finalWidth);

      if (commit) {
        store.set(sidebarWidthAtom, finalWidth);
      }

      store.set(sidebarLiveWidthAtom, null);
      dispatchBrowserViewBoundsSync();
      setIsSidebarResizing(false);
      resetSidebarResizeDocumentState();
    },
    [store],
  );

  useEffect(() => {
    if (!isSidebarResizing) return;

    const applyLiveWidth = () => {
      animationFrameRef.current = null;
      applySidebarWidthVar(
        sidebarResizeTargetsRef.current,
        liveWidthRef.current,
      );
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

    const handleMouseUp = () => finishSidebarResize(true);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finishSidebarResize(false);
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleMouseUp);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.removeEventListener("blur", handleMouseUp);
      window.removeEventListener("keydown", handleKeyDown);

      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }

      if (sidebarResizeTargetsRef.current.length > 0) {
        applySidebarWidthVar(
          sidebarResizeTargetsRef.current,
          startWidthRef.current,
        );
        sidebarResizeTargetsRef.current = [];
      }

      store.set(sidebarLiveWidthAtom, null);
      resetSidebarResizeDocumentState();
    };
  }, [finishSidebarResize, isSidebarResizing, store]);

  const setSidebarWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampSidebarWidth(nextWidth);
      liveWidthRef.current = clamped;
      store.set(sidebarWidthAtom, clamped);
      dispatchBrowserViewBoundsSync();
    },
    [store],
  );

  const handleResetSidebarWidth = useCallback(
    () => store.set(sidebarWidthAtom, SIDEBAR_DEFAULT_WIDTH),
    [store],
  );

  const sidebarResizeValue = useMemo(
    () => ({
      width: sidebarWidth,
      minWidth: SIDEBAR_MIN_WIDTH,
      maxWidth: SIDEBAR_MAX_WIDTH,
      defaultWidth: SIDEBAR_DEFAULT_WIDTH,
      setWidth: setSidebarWidth,
    }),
    [setSidebarWidth, sidebarWidth],
  );

  return (
    <SidebarThreadEntriesProvider navigation={sidebarNavigationQuery.data}>
      <ThreadAttentionCacheHost />
      <AppWindowTitle
        isThreadView={isThreadView}
        threadId={threadId}
        enabled={threadQueryEnabled}
        refetchOnMount={threadQueryRefetchOnMount}
        titleMentionResources={titleMentionResources}
        fallbackPageTitle={pageDocumentTitle}
        scopedProjectName={scopedProject?.name ?? null}
        pageDocumentTitleRef={pageDocumentTitleRef}
      />
      <AppFaviconBadge
        isThreadView={isThreadView}
        threadId={threadId}
        enabled={threadQueryEnabled}
        refetchOnMount={threadQueryRefetchOnMount}
        sidebarThreads={sidebarThreads}
      />
      <ProjectActionsProvider>
        <ThreadTitleMentionResourcesProvider {...titleMentionResources}>
          <ActionHistoryProvider>
            <ThreadActionsProvider>
              <NeedsYouHost enabled={!isChatOnlyMember}>
                <SidebarStateBridge framed>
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
                  <SettingsCommands togglePath={settingsToggleRoutePath} />
                  <HistoryCommandHandlers />
                  <HistoryMouseButtonHandler />
                  <ActionHistoryCommandHandlers />
                  <SidebarResizeProvider value={sidebarResizeValue}>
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
                      onResetSidebarWidth={handleResetSidebarWidth}
                      isResizing={isSidebarResizing}
                      settingsToggleRoutePath={settingsToggleRoutePath}
                    >
                      <ToolbarScrollEdgeContext.Provider
                        value={toolbarScrolled}
                      >
                        <PageRefreshActivityProvider>
                          <div
                            ref={setContentShell}
                            data-testid="app-layout-content-shell"
                            data-app-content-shell=""
                            className="relative flex h-full min-h-0 min-w-0 w-full flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)] group-data-[framed]/sidebar-wrapper:pt-0 group-data-[framed]/sidebar-wrapper:pr-0 group-data-[framed]/sidebar-wrapper:pb-0 group-data-[framed]/sidebar-wrapper:pl-0"
                          >
                            {restoreIOSViewportOnKeyboardDismissal ? null : (
                              <ServerConnectionBanner />
                            )}
                            {isThreadView && threadId ? (
                              <AppMacosPermissionsBanner
                                key={threadId}
                                threadId={threadId}
                                enabled={threadQueryEnabled}
                                refetchOnMount={threadQueryRefetchOnMount}
                                padForTrafficLights={reserveMacosTrafficLights}
                              />
                            ) : null}
                            {isChatOnlyMember ? null : (
                              <OwnerOnlyUsageCountNotice />
                            )}
                            {showHeader ? (
                              <AppHeader
                                closeSettingsPath={closeSettingsPath}
                                usesDesktopChrome={usesDesktopChrome}
                                meta={meta}
                              />
                            ) : null}
                            <main
                              id="main-content"
                              tabIndex={-1}
                              className="flex min-h-0 flex-1 flex-col p-4 outline-none md:p-5"
                            >
                              {children}
                            </main>
                          </div>
                        </PageRefreshActivityProvider>
                      </ToolbarScrollEdgeContext.Provider>
                    </AppShellFrame>
                  </SidebarResizeProvider>
                  <AppSidebarTriggerOverlay
                    isThreadView={isThreadView}
                    threadId={threadId}
                    enabled={threadQueryEnabled}
                    refetchOnMount={threadQueryRefetchOnMount}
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

function ThreadAttentionCacheHost() {
  useThreadAttentionCache();

  return null;
}

function AppWindowTitle({
  isThreadView,
  threadId,
  enabled,
  refetchOnMount,
  titleMentionResources,
  fallbackPageTitle,
  scopedProjectName,
  pageDocumentTitleRef,
}: {
  isThreadView: boolean;
  threadId: string | undefined;
  enabled: boolean;
  refetchOnMount: boolean;
  titleMentionResources: ReturnType<
    typeof useSidebarThreadTitleMentionResources
  >;
  fallbackPageTitle: string;
  scopedProjectName: string | null;
  pageDocumentTitleRef: RefObject<string>;
}) {
  const { data: thread } = useThread(threadId ?? "", {
    enabled: isThreadView && enabled,
    refetchOnMount,
  });

  const resolvedPageTitle = isThreadView
    ? thread
      ? resolveThreadTitleDisplayText(
          getThreadDisplayTitle(thread),
          titleMentionResources,
        )
      : fallbackPageTitle
    : fallbackPageTitle;

  pageDocumentTitleRef.current = resolvedPageTitle;

  const documentTitle = scopedWindowTitle(resolvedPageTitle, scopedProjectName);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = documentTitle;
  }, [documentTitle]);

  useLayoutEffect(() => {
    updateCurrentAppRouteHistorySnapshot();
  }, [resolvedPageTitle]);

  return null;
}

function AppFaviconBadge({
  isThreadView,
  threadId,
  enabled,
  refetchOnMount,
  sidebarThreads,
}: {
  isThreadView: boolean;
  threadId: string | undefined;
  enabled: boolean;
  refetchOnMount: boolean;
  sidebarThreads: Parameters<
    typeof shouldShowFaviconAttentionDot
  >[0]["sidebarThreads"];
}) {
  const { data: thread } = useThread(threadId ?? "", {
    enabled,
    refetchOnMount,
  });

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

  return null;
}

function AppMacosPermissionsBanner({
  threadId,
  enabled,
  refetchOnMount,
  padForTrafficLights,
}: {
  threadId: string;
  enabled: boolean;
  refetchOnMount: boolean;
  padForTrafficLights: boolean;
}) {
  const { data: thread } = useThread(threadId, {
    enabled,
    refetchOnMount,
  });

  if (thread?.id !== threadId || !thread.environmentId) return null;

  return (
    <MacosPermissionsCatcherBanner
      threadId={threadId}
      environmentId={thread.environmentId}
      padForTrafficLights={padForTrafficLights}
    />
  );
}

function AppSidebarTriggerOverlay({
  isThreadView,
  threadId,
  enabled,
  refetchOnMount,
  reserveMacosTrafficLights,
  usesDesktopChrome,
}: {
  isThreadView: boolean;
  threadId: string | undefined;
  enabled: boolean;
  refetchOnMount: boolean;
  reserveMacosTrafficLights: boolean;
  usesDesktopChrome: boolean;
}) {
  const { data: thread } = useThread(threadId ?? "", {
    enabled: isThreadView && enabled,
    refetchOnMount,
  });

  return (
    <SidebarTriggerOverlay
      hideCompactSidebarTrigger={isThreadView && thread?.archivedAt === null}
      reserveMacosTrafficLights={reserveMacosTrafficLights}
      usesDesktopChrome={usesDesktopChrome}
    />
  );
}
