import "./components/ui/reduced-transparency.css";
import { SettingsWindowShell } from "./components/settings/SettingsWindowShell";
import { getOmnyoDesktopInfo } from "./lib/omnyo-desktop";
import {
  createPluginPortalRetention,
  PluginPortalRetentionBoundary,
} from "./lib/plugin-portal-retention";
import { usePluginPageSession } from "./lib/plugin-session";
import { ExtendedAnalyticsViewTracker } from "./lib/view-telemetry";
import { MachineAccessNotifications } from "./components/machines/MachineAccessNotifications";
import { PluginUpdateJobsHost } from "./components/plugin/PluginUpdateJobsHost";
import { ArchiveStorageCleanupBannerHost } from "./components/storage/ArchiveStorageCleanupBannerHost";
import { LazyPluginsOverview } from "./components/plugin/PluginsOverviewSplit";
import { LazyPluginPanelRightPanelHost } from "./components/plugin/PluginPanelRightPanelHostSplit";
import { LazyThreadDetailView } from "./views/thread-detail/LazyThreadDetailView";
import { LazyRootComposeView } from "./views/LazyRootComposeView";
import { NeedsYouRoute } from "./views/NeedsYouRouteSplit";
import { SplitWorkspaceRoute } from "./views/SplitWorkspaceRouteSplit";
import { useRouteState } from "./hooks/useRouteState";
import {
  Activity,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { parseMessageLink } from "@omnyo/client-core";
import {
  UNSAFE_LocationContext as RouterLocationContext,
  matchPath,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { useAtomValue } from "jotai";
import { splitLayoutAtom } from "./lib/split-layout/atoms";
import { holdsPluginDetailRoute } from "./lib/split-layout/openPaneContentInSplit";
import { CollectionHistory } from "@omnyo/shared-ui/resource-list";
import { useCollectionHistory } from "./lib/view-state/use-view-state-slot";
import { AppLayout as Layout } from "./components/layout/AppLayout";
import { RouteErrorBoundary } from "./components/RouteErrorBoundary";
import { NEEDS_YOU_ROUTE_PATH } from "./lib/needs-you-model";
import { AuthCallbackView } from "./views/AuthCallbackView";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { QuickCreateProjectProvider } from "./hooks/useQuickCreateProject";
import {
  RouteNavigationProvider,
  useIsRouteNavigationPending,
} from "./components/ui/app-route-anchor";
import { RouteNavigationIndicator } from "./components/ui/route-navigation-indicator";
import { AppNavigationUrlHost } from "./lib/url-open-routing";
import { DesktopWindowReporter } from "@/lib/desktop-window/DesktopWindowReporter";
import { NativeShellReporter } from "./lib/native-shell";
import { NativeShellPresentation } from "./lib/native-shell/NativeShellPresentation";
import { UiPreferencesSync } from "@/lib/ui-preferences/UiPreferencesSync";
import { AppFileExternalNavigationHost } from "./components/plugin/AppFileExternalNavigationHost";
import { pluginDetailKeyFromRoute } from "./components/plugin/plugin-detail-key";
import { useAppTheme } from "./hooks/useAppTheme";
import { useFaviconColorSync } from "./lib/favicon-color-preference";
import { useDesktopThemeSync } from "./hooks/useDesktopThemeSync";
import { usePluginFrontendBoot } from "./hooks/usePluginFrontendBoot";
import { requestBrowserIdle } from "./lib/plugin-frontend-boot-schedule";
import { whenForegroundThreadIdle } from "./lib/foreground-thread-priority";
import { warmPluginCss } from "./lib/plugin-css";
import { usePluginSlots } from "./lib/plugin-slots";
import {
  markRouteContentPainted,
  whenRouteContentPainted,
} from "./lib/route-content-paint";
import { useRememberPluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { useWebSocket } from "./hooks/useWebSocket";
import {
  AUTH_CALLBACK_ROUTE_PATH,
  LEGACY_AUTOMATION_DETAIL_ROUTE_PATH,
  LEGACY_AUTOMATIONS_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_BROWSE_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_EDIT_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATIONS_ROUTE_PATH,
  LEGACY_TOOLS_PREFIX_ROUTE_PATH,
  LEGACY_TOOLS_SKILL_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_SPLAT_ROUTE_PATH,
  PROJECT_ARCHIVED_ROUTE_PATH,
  PROJECTLESS_ARCHIVED_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGINS_ROUTE_PATH,
  isPluginsRoutePath,
  REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  REGISTRY_SKILLS_ROUTE_PATH,
  SKILL_DETAIL_ROUTE_PATH,
  SKILLS_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_REGISTRY_SKILLS_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  APP_ROOT_ROUTE_PATH,
  TOOLS_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  getAutomationDetailRoutePath,
  getAutomationEditRoutePath,
  getAutomationsRoutePath,
  getPluginConfigurationRoutePath,
  getPluginPanelRoutePath,
  SETTINGS_ROUTE_PATH,
  SKILLS_PANEL,
  getSettingsRoutePath,
  getSettingsProjectRoutePath,
  isWorkspaceRoutePath,
} from "./lib/route-paths";
import { InterfaceDetailCommand } from "./components/commands/InterfaceDetailCommand";
import { AppCommandProvider } from "./components/commands/AppCommandProvider";
import { AppCommandShortcutOverlay } from "./components/commands/AppCommandShortcutOverlay";
import { LocalAuthUnlockOverlay } from "./components/LocalAuthUnlockOverlay";
import { WindowFindHost } from "./components/layout/WindowFindHost";
import { GlobalContextMenuHost } from "./components/ui/GlobalContextMenuHost";
import { NativeDesktopContextMenuProvider } from "./components/ui/NativeDesktopContextMenuProvider";
import { DesktopZoomIndicator } from "./components/layout/DesktopZoomIndicator";
import { ProviderCliInstallLogDialogHost } from "./components/provider-cli/provider-cli-install";
import { TerminalCloseConfirmHost } from "./components/thread/terminal/terminal-close-guard";
import { ServerMoveOverlay } from "./components/machines/ServerMoveOverlay";
import { OnboardingGate } from "./components/onboarding/OnboardingGate";
import { AppUpdateHost } from "./components/app-update/AppUpdateHost";
import { WebInterfaceRefreshHost } from "./components/app-update/WebInterfaceRefreshHost";
import { DesktopUpdatePromptHost } from "./components/app-update/DesktopUpdatePromptHost";
import { DesktopVersionMenuHost } from "./components/app-update/DesktopVersionMenuHost";
import { PluginInstallJobsHost } from "./components/plugin/PluginInstallJobsHost";
import { RouteLoadingSkeleton } from "./components/ui/route-loading-skeleton";
import { defineSplit } from "./lib/define-split";
import { NATIVE_SHELL_ROUTE_PATH } from "./components/native-shell/native-shell-routes";
import {
  LazyPluginDetailPaneView,
  LazyPluginsView as PluginsView,
} from "./views/ToolsViewSplits";
import {
  preloadSettingsRoute,
  SettingsRoute,
} from "./views/settings-view-split";
import { settingsRoutePaths } from "./components/settings/settings-route";
import { ThreadTimelineLoadingSkeleton } from "./components/thread/timeline/ThreadTimelineLoadingSkeleton";
import { trackCriticalLoad, whenCriticalLoadsSettled } from "./lib/split-load";
import { useTeamMe } from "./lib/team";
import {
  preloadInitialPluginCatalog,
  preloadPluginsRouteIntent,
  preloadPluginsRouteModules,
} from "./lib/route-intent-preload";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { beginInitialCatalogFrame } from "./lib/initial-catalog-frame";
import { markStartupChatRendered } from "./lib/startup-settled";

function OwnerOnlyGlobalHosts() {
  const { data: teamMe, isLoading } = useTeamMe();

  if (
    (teamMe !== undefined && teamMe.role !== "owner") ||
    (teamMe === undefined && isLoading)
  ) {
    return null;
  }

  return (
    <>
      <ServerMoveOverlay />
      <AppUpdateHost />
      <PluginInstallJobsHost />
      <PluginUpdateJobsHost />
      {teamMe?.role === "owner" && (
        <MachineAccessNotifications ownerId={teamMe.userId} />
      )}
      <ArchiveStorageCleanupBannerHost />
    </>
  );
}

const NativeShellRoute = defineSplit({
  id: "native-shell-route",
  load: () =>
    import("./components/native-shell/NativeShellRoute").then(
      (module) => module.default,
    ),
  loading: () => null,
});

if (typeof window !== "undefined") {
  if (matchPath(NATIVE_SHELL_ROUTE_PATH, window.location.pathname) !== null) {
    void trackCriticalLoad(NativeShellRoute.preload());
  }

  if (matchPath(PLUGINS_ROUTE_PATH, window.location.pathname) !== null) {
    if (window.location.search === "") beginInitialCatalogFrame();
    void trackCriticalLoad(preloadPluginsRouteModules());
    void preloadInitialPluginCatalog();
  } else if (matchPath(PLUGIN_DETAIL_ROUTE_PATH, window.location.pathname)) {
    void trackCriticalLoad(LazyPluginDetailPaneView.preload());
  }

  const settingsLoad = preloadSettingsRoute(window.location);

  if (settingsLoad !== undefined) void trackCriticalLoad(settingsLoad);
}

if (
  typeof window !== "undefined" &&
  isWorkspaceRoutePath(window.location.pathname)
) {
  void trackCriticalLoad(SplitWorkspaceRoute.preload());

  if (
    matchPath(
      { path: THREAD_DETAIL_ROUTE_PATH, end: false },
      window.location.pathname,
    ) ||
    matchPath(
      { path: PROJECTLESS_THREAD_DETAIL_ROUTE_PATH, end: false },
      window.location.pathname,
    )
  ) {
    void trackCriticalLoad(LazyThreadDetailView.preload());
  }
}

function NavigatePreservingLocation({ pathname }: { pathname: string }) {
  const location = useLocation();

  return (
    <Navigate
      to={{ pathname, search: location.search, hash: location.hash }}
      replace
    />
  );
}

function LegacyProjectSettingsRedirect() {
  const { projectId } = useParams<{ projectId: string }>();

  return (
    <NavigatePreservingLocation
      pathname={
        projectId
          ? getSettingsProjectRoutePath(projectId)
          : getSettingsRoutePath("projects")
      }
    />
  );
}

function LegacyAutomationDetailRedirect() {
  const location = useLocation();

  const { projectId, automationId } = useParams<{
    projectId?: string;
    automationId?: string;
  }>();

  if (!projectId || !automationId) {
    return <Navigate to={getAutomationsRoutePath()} replace />;
  }

  return (
    <Navigate
      to={
        location.pathname.endsWith("/edit")
          ? getAutomationEditRoutePath({ projectId, automationId })
          : getAutomationDetailRoutePath({ projectId, automationId })
      }
      replace
    />
  );
}

function LegacyAutomationCollectionRedirect() {
  const location = useLocation();

  const browse =
    location.pathname.endsWith("/browse") ||
    new URLSearchParams(location.search).get("view") === "browse";

  return (
    <Navigate
      to={
        browse
          ? `${getAutomationsRoutePath()}/browse`
          : getAutomationsRoutePath()
      }
      replace
    />
  );
}

function normalizeLegacyPluginSuffix(suffix: string): string {
  return matchPath("/browse", suffix) !== null ? "" : suffix;
}

export function LegacyPluginsPathRedirect() {
  const location = useLocation();

  const suffix = normalizeLegacyPluginSuffix(
    location.pathname.slice(TOOLS_PLUGINS_ROUTE_PATH.length),
  );

  return (
    <NavigatePreservingLocation pathname={`${PLUGINS_ROUTE_PATH}${suffix}`} />
  );
}

function skillsPanelPath(suffix: string): string {
  const root = getPluginPanelRoutePath(SKILLS_PANEL);

  const match = /^(?:\/)(library|installed|registry)(?:\/([^/]+))?\/?$/u.exec(
    suffix,
  );

  if (match === null) return root;
  const [, section, item] = match;

  if (section === "registry")
    return `${root}/marketplace${item ? `/${item}` : ""}`;

  return item ? `${root}/installed/${item}` : root;
}

export function LegacySkillsPathRedirect() {
  const { pathname } = useLocation();

  const prefix = pathname.startsWith(TOOLS_SKILLS_ROUTE_PATH)
    ? TOOLS_SKILLS_ROUTE_PATH
    : SKILLS_ROUTE_PATH;

  return (
    <NavigatePreservingLocation
      pathname={skillsPanelPath(pathname.slice(prefix.length))}
    />
  );
}

function LegacySkillMarketplaceRedirect() {
  return (
    <NavigatePreservingLocation
      pathname={getPluginPanelRoutePath({
        ...SKILLS_PANEL,
        subPath: "marketplace",
      })}
    />
  );
}

export function LegacyToolsPathRedirect() {
  const location = useLocation();
  const suffix = location.pathname.slice(LEGACY_TOOLS_PREFIX_ROUTE_PATH.length);

  const pathname = suffix.startsWith("/plugins")
    ? `${PLUGINS_ROUTE_PATH}${normalizeLegacyPluginSuffix(
        suffix.slice("/plugins".length),
      )}`
    : suffix.startsWith("/skills")
      ? skillsPanelPath(suffix.slice("/skills".length))
      : suffix === "" || suffix === "/"
        ? PLUGINS_ROUTE_PATH
        : `${TOOLS_ROUTE_PATH}${suffix}`;

  return <NavigatePreservingLocation pathname={pathname} />;
}

function hashTargetId(hash: string): string | null {
  if (hash.length <= 1) return null;

  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
}

const HASH_NAVIGATION_WAIT_MS = 2_000;

export function HashNavigationScroll() {
  const location = useLocation();

  useEffect(() => {
    if (parseMessageLink(`${location.pathname}${location.hash}`) !== null) {
      return;
    }

    const targetId = hashTargetId(location.hash);

    if (targetId === null) return;

    const scrollToTarget = (): boolean => {
      const target = document.getElementById(targetId);

      if (target === null) return false;

      if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) {
        target.tabIndex = -1;
      }

      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start", inline: "nearest" });

      return true;
    };

    if (scrollToTarget()) return;

    let observer: MutationObserver | null = null;
    let timeoutId: number | null = null;

    const stopWaiting = () => {
      observer?.disconnect();
      observer = null;

      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    observer = new MutationObserver(() => {
      if (scrollToTarget()) stopWaiting();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    timeoutId = window.setTimeout(stopWaiting, HASH_NAVIGATION_WAIT_MS);

    return stopWaiting;
  }, [location.hash, location.key, location.pathname]);

  return null;
}

function WorkspaceRoutes({ children }: { children: ReactNode }) {
  const router = useContext(RouterLocationContext);
  const pendingChat = useIsRouteNavigationPending();
  const { location } = router;
  const splitLayout = useAtomValue(splitLayoutAtom);

  const workspace =
    isWorkspaceRoutePath(location.pathname) ||
    holdsPluginDetailRoute(splitLayout, location.pathname);

  const [lastWorkspace, setLastWorkspace] = useState<typeof router | null>(
    null,
  );

  const [retention] = useState(createPluginPortalRetention);
  const retainable = workspace || retention.canRetain();
  useLayoutEffect(() => {
    if (!workspace && !retainable) setLastWorkspace(null);

    if (workspace) setLastWorkspace(router);
  }, [router, workspace, retainable]);

  const workspaceLocation = workspace
    ? router
    : retainable
      ? lastWorkspace
      : null;

  return (
    <>
      {workspaceLocation && (
        <Activity mode={workspace && !pendingChat ? "visible" : "hidden"}>
          <RouterLocationContext.Provider value={workspaceLocation}>
            <PluginPortalRetentionBoundary retention={retention}>
              <Routes>{children}</Routes>
            </PluginPortalRetentionBoundary>
          </RouterLocationContext.Provider>
        </Activity>
      )}
      {workspace && pendingChat && (
        <RouteLoadingSkeleton isBoundedPane={false} chat>
          <ThreadTimelineLoadingSkeleton />
        </RouteLoadingSkeleton>
      )}
      {!workspace && <Routes>{children}</Routes>}
    </>
  );
}

function AppLayout({ children }: { children: React.ReactNode }) {
  const history = useCollectionHistory();

  return (
    <CollectionHistory.Provider value={history}>
      <Layout>{children}</Layout>
    </CollectionHistory.Provider>
  );
}

export function AppRoutes() {
  const pluginSession = usePluginPageSession();
  const { isThreadView } = useRouteState();
  const location = useLocation();
  const navigate = useNavigate();
  const isCompactViewport = useIsCompactViewport();
  const isRootComposeView = location.pathname === APP_ROOT_ROUTE_PATH;

  const deferRootComposePreload =
    isRootComposeView &&
    isCompactViewport &&
    location.search.length === 0 &&
    location.hash.length === 0;

  useEffect(() => {
    if (isThreadView) {
      void trackCriticalLoad(LazyThreadDetailView.preload());

      return;
    }

    let active = true;
    let cancelIdle: (() => void) | null = null;
    let fallbackTimer: number | null = null;

    void whenRouteContentPainted().then(() => {
      if (!active) return;

      markStartupChatRendered();

      if (isCompactViewport) {
        void LazyThreadDetailView.preload();

        return;
      }

      cancelIdle = requestBrowserIdle(() => {
        if (!active) return;
        void LazyThreadDetailView.preload();
      });
      fallbackTimer = window.setTimeout(() => {
        if (!active) return;
        void LazyThreadDetailView.preload();
      }, 150);
    });

    return () => {
      active = false;
      cancelIdle?.();

      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    };
  }, [isCompactViewport, isThreadView]);
  useEffect(() => {
    if (!isRootComposeView) return;

    if (!deferRootComposePreload) {
      void trackCriticalLoad(LazyRootComposeView.preload());

      return;
    }

    const timer = window.setTimeout(() => {
      void LazyRootComposeView.preload();
    }, 1_500);

    return () => window.clearTimeout(timer);
  }, [deferRootComposePreload, isRootComposeView]);

  const workspaceRouteElement = (
    <WorkspaceOrPluginsRoute isThreadView={isThreadView} />
  );

  return (
    <AppLayout>
      {isCompactViewport ? null : <DesktopRouteWarmup />}
      <Suspense fallback={null}>
        <RouteErrorBoundary
          resetKey={`${location.pathname}${location.search}:${pluginSession}`}
          onGoHome={() => navigate(APP_ROOT_ROUTE_PATH)}
        >
          <WorkspaceRoutes key={pluginSession}>
            <Route
              path="/settings/usage"
              element={
                <Navigate
                  to={getPluginConfigurationRoutePath({
                    pluginId: "omnyo--provider-usage",
                  })}
                  replace
                />
              }
            />
            {settingsRoutePaths.map((path) => (
              <Route key={path} path={path} element={<SettingsRoute />} />
            ))}
            <Route
              path={LEGACY_PROJECT_SETTINGS_ROUTE_PATH}
              element={<LegacyProjectSettingsRedirect />}
            />
            <Route
              path={PROJECT_ARCHIVED_ROUTE_PATH}
              element={
                <Navigate to={getSettingsRoutePath("archived")} replace />
              }
            />
            <Route
              path={PROJECTLESS_ARCHIVED_ROUTE_PATH}
              element={
                <Navigate to={getSettingsRoutePath("archived")} replace />
              }
            />
            <Route
              path={LEGACY_TOOLS_AUTOMATIONS_ROUTE_PATH}
              element={<LegacyAutomationCollectionRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_AUTOMATION_BROWSE_ROUTE_PATH}
              element={<LegacyAutomationCollectionRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_AUTOMATION_DETAIL_ROUTE_PATH}
              element={<LegacyAutomationDetailRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_AUTOMATION_EDIT_ROUTE_PATH}
              element={<LegacyAutomationDetailRedirect />}
            />
            <Route
              path={LEGACY_AUTOMATIONS_ROUTE_PATH}
              element={<LegacyAutomationCollectionRedirect />}
            />
            <Route
              path={LEGACY_AUTOMATION_DETAIL_ROUTE_PATH}
              element={<LegacyAutomationDetailRedirect />}
            />
            <Route
              path={TOOLS_ROUTE_PATH}
              element={
                <NavigatePreservingLocation pathname={PLUGINS_ROUTE_PATH} />
              }
            />
            <Route
              path={TOOLS_PLUGINS_ROUTE_PATH}
              element={<LegacyPluginsPathRedirect />}
            />
            <Route
              path={TOOLS_PLUGIN_BROWSE_ROUTE_PATH}
              element={<LegacyPluginsPathRedirect />}
            />
            <Route
              path={TOOLS_PLUGIN_DETAIL_ROUTE_PATH}
              element={<LegacyPluginsPathRedirect />}
            />
            <Route
              path={TOOLS_SKILLS_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={TOOLS_SKILL_DETAIL_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_SKILL_DETAIL_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={TOOLS_REGISTRY_SKILLS_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={TOOLS_REGISTRY_SKILL_DETAIL_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_PREFIX_ROUTE_PATH}
              element={<LegacyToolsPathRedirect />}
            />
            <Route
              path={LEGACY_TOOLS_SPLAT_ROUTE_PATH}
              element={<LegacyToolsPathRedirect />}
            />
            <Route
              path={SKILLS_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={SKILL_DETAIL_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={REGISTRY_SKILLS_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path={REGISTRY_SKILL_DETAIL_ROUTE_PATH}
              element={<LegacySkillsPathRedirect />}
            />
            <Route
              path="/plugins/skill-discovery/marketplace"
              element={<LegacySkillMarketplaceRedirect />}
            />
            <Route path={PLUGINS_ROUTE_PATH} element={workspaceRouteElement} />
            <Route
              path={PLUGIN_DETAIL_ROUTE_PATH}
              element={workspaceRouteElement}
            />
            <Route path={NEEDS_YOU_ROUTE_PATH} element={<NeedsYouRoute />} />
            <Route
              path={NATIVE_SHELL_ROUTE_PATH}
              element={<NativeShellRoute />}
            />
            <Route path="*" element={workspaceRouteElement} />
          </WorkspaceRoutes>
        </RouteErrorBoundary>
        <RouteContentPaintSignal />
      </Suspense>
    </AppLayout>
  );
}

function DesktopRouteWarmup() {
  const { navPanels } = usePluginSlots();
  const [idleReached, setIdleReached] = useState(false);

  useEffect(() => {
    let active = true;
    let cancelIdle: (() => void) | null = null;
    let cancelStepIdle: (() => void) | null = null;
    let warmupTimer: ReturnType<typeof setTimeout> | null = null;

    const waitNextIdle = () =>
      new Promise<void>((resolve) => {
        cancelStepIdle = requestBrowserIdle(() => {
          cancelStepIdle = null;
          resolve();
        });
      });

    void whenRouteContentPainted().then(() => {
      if (!active) return;

      cancelIdle = requestBrowserIdle(() => {
        if (!active) return;
        setIdleReached(true);
        void LazyThreadDetailView.preload();

        warmupTimer = setTimeout(() => {
          warmupTimer = null;

          if (!active) return;

          const steps = [
            () => LazyPluginPanelRightPanelHost.preload(),
            () => NeedsYouRoute.preload(),
            () => PluginsView.preload(),
            () => LazyPluginsOverview.preload(),
            () => preloadSettingsRoute({ pathname: SETTINGS_ROUTE_PATH }),
          ];

          void (async () => {
            for (const step of steps) {
              await whenForegroundThreadIdle();

              if (!active) return;
              await waitNextIdle();

              if (!active) return;
              await Promise.resolve(step()).catch(() => {});
            }
          })();
        }, 4_000);
      });
    });

    return () => {
      active = false;
      cancelIdle?.();
      cancelStepIdle?.();

      if (warmupTimer !== null) clearTimeout(warmupTimer);
    };
  }, []);

  useEffect(() => {
    if (!idleReached) {
      return;
    }

    let active = true;

    void whenForegroundThreadIdle().then(() => {
      if (!active) return;

      for (const panel of navPanels) {
        warmPluginCss(panel.pluginId);
      }
    });

    return () => {
      active = false;
    };
  }, [idleReached, navPanels]);

  return null;
}

function RouteContentPaintSignal() {
  useEffect(() => {
    void whenCriticalLoadsSettled().then(() => {
      markRouteContentPainted();
    });
  }, []);

  return null;
}

function WorkspaceOrPluginsRoute({ isThreadView }: { isThreadView: boolean }) {
  const { pathname } = useLocation();
  const splitLayout = useAtomValue(splitLayoutAtom);

  if (
    isPluginsRoutePath(pathname) &&
    !holdsPluginDetailRoute(splitLayout, pathname)
  ) {
    return <PluginsRoute />;
  }

  return (
    <Suspense
      fallback={
        <RouteLoadingSkeleton isBoundedPane={false}>
          {isThreadView ? <ThreadTimelineLoadingSkeleton /> : null}
        </RouteLoadingSkeleton>
      }
    >
      <SplitWorkspaceRoute />
    </Suspense>
  );
}

function PluginsRoute() {
  const { pluginId } = useParams<{ pluginId?: string }>();
  const { search } = useLocation();
  const teamMe = useTeamMe().data;

  useEffect(() => {
    if (pluginId === undefined && teamMe?.role === "owner") {
      preloadPluginsRouteIntent();
    }
  }, [pluginId, teamMe?.role]);

  if (teamMe !== undefined && teamMe.role !== "owner") {
    return <Navigate to={getSettingsRoutePath("machines")} replace />;
  }

  return (
    <PluginsView
      detailKey={
        pluginId === undefined
          ? undefined
          : pluginDetailKeyFromRoute(pluginId, search)
      }
    />
  );
}

export function App() {
  useWebSocket();
  useDesktopThemeSync();
  useAppTheme();
  useFaviconColorSync();
  usePluginFrontendBoot();
  useRememberPluginNavPanelChrome();

  return (
    <NativeShellPresentation>
      <QuickCreateProjectProvider>
        <TooltipProvider>
          <AppCommandProvider>
            <InterfaceDetailCommand />
            <RouteNavigationProvider>
              <NativeDesktopContextMenuProvider>
                <RouteNavigationIndicator />
                <AppNavigationUrlHost>
                  <AppFileExternalNavigationHost>
                    <HashNavigationScroll />
                    <NativeShellReporter />
                    <DesktopWindowReporter />
                    <UiPreferencesSync />
                    <ExtendedAnalyticsViewTracker />
                    <Routes>
                      <Route
                        path={AUTH_CALLBACK_ROUTE_PATH}
                        element={<AuthCallbackView />}
                      />
                      <Route
                        path="*"
                        element={
                          <OnboardingGate>
                            {getOmnyoDesktopInfo()?.windowRole ===
                            "settings" ? (
                              <SettingsWindowShell />
                            ) : (
                              <AppRoutes />
                            )}
                          </OnboardingGate>
                        }
                      />
                    </Routes>
                    <WindowFindHost />
                    <GlobalContextMenuHost />
                    <AppCommandShortcutOverlay />
                    <DesktopZoomIndicator />
                    <ProviderCliInstallLogDialogHost />
                    <TerminalCloseConfirmHost />
                    <WebInterfaceRefreshHost />
                    <DesktopUpdatePromptHost />
                    <DesktopVersionMenuHost />
                    <LocalAuthUnlockOverlay />
                    <OwnerOnlyGlobalHosts />
                  </AppFileExternalNavigationHost>
                </AppNavigationUrlHost>
              </NativeDesktopContextMenuProvider>
            </RouteNavigationProvider>
          </AppCommandProvider>
        </TooltipProvider>
      </QuickCreateProjectProvider>
    </NativeShellPresentation>
  );
}
