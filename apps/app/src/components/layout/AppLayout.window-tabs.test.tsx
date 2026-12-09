// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { defaultAppSettings, type ThreadListEntry } from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { PluginContext } from "@/components/plugin/plugin-context";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  RouteNavigationProvider,
  useIsRouteNavigationPending,
} from "@/components/ui/app-route-anchor";
import {
  ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS,
  RouteNavigationIndicator,
} from "@/components/ui/route-navigation-indicator";
import { Sidebar } from "@/components/ui/sidebar.js";
import { SidebarNavigationModelProvider } from "@/components/sidebar/SidebarNavigationModel";
import { resetAppRouteHistoryForTest } from "@/lib/app-route-history";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { AppLayout } from "./AppLayout";

const ACTIVE_PROJECT_ID = "proj_active";

const ACTIVE_THREAD_ID = "thr_active";

const ACTIVE_THREAD_TITLE = "Active Chat Title";

const ACTIVE_THREAD_ROUTE = `/projects/${ACTIVE_PROJECT_ID}/threads/${ACTIVE_THREAD_ID}`;

const INDICATOR_SETTLE_WAIT_MS =
  ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS + 60;

const ACTIVE_THREAD: ThreadListEntry = makeThreadListEntry({
  id: ACTIVE_THREAD_ID,
  projectId: ACTIVE_PROJECT_ID,
  title: ACTIVE_THREAD_TITLE,
  titleFallback: ACTIVE_THREAD_TITLE,
  lastReadAt: 100,
  latestAttentionAt: 100,
});

const SIDEBAR_CATALOG = makeSidebarBootstrapResponse({
  projects: [
    makeProjectWithThreadsResponse({
      id: ACTIVE_PROJECT_ID,
      name: "Active Project",
      threads: [ACTIVE_THREAD],
    }),
  ],
});

const pendingSamples: boolean[] = [];

let badgeHookCalls = 0;

let latestBadgePluginId: string | null = null;

function useStatefulRailBadge() {
  badgeHookCalls += 1;
  latestBadgePluginId = useContext(PluginContext);
  const { pathname } = useLocation();
  const [count, setCount] = useState(1);

  useEffect(() => {
    setCount(2);
  }, [count]);

  return {
    count,
    tone: "attention" as const,
    label: `${pathname}:${count}`,
  };
}

vi.mock("@/components/sidebar/AppSidebar", () => ({
  AppSidebar: ({
    renderRail,
    railFooter,
  }: {
    renderRail: (customize: {
      isOpen: boolean;
      onOpenChange: (isOpen: boolean) => void;
    }) => ReactNode;
    railFooter: ReactNode;
  }) => (
    <SidebarNavigationModelProvider
      onNavigate={() => {}}
      onNewChat={() => {}}
      splitEnabled
    >
      <Sidebar>
        {renderRail({ isOpen: false, onOpenChange: () => {} })}
        {railFooter}
      </Sidebar>
    </SidebarNavigationModelProvider>
  ),
}));

vi.mock("./AppFooter", () => ({
  AppFooter: () => <footer data-testid="app-footer" />,
}));

vi.mock("./AppPageHeader", () => ({
  HEADER_ICON_BUTTON_CLASS: "header-icon-button",
  AppPageHeader: ({
    center,
    actions,
  }: {
    center?: ReactNode;
    actions?: ReactNode;
  }) => (
    <header data-testid="app-page-header">
      {center}
      {actions}
    </header>
  ),
}));

vi.mock("@/components/settings/SettingsSidebar", () => ({
  SettingsSidebar: () => null,
}));

vi.mock("@/components/tools/ResourceSidebar", () => ({
  ResourceSidebar: () => null,
}));

vi.mock("@/components/project/ProjectActionsProvider", () => ({
  ProjectActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/thread/ThreadActionsProvider", () => ({
  ThreadActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/dialogs/ProjectPathDialog", () => ({
  ProjectPathDialog: () => null,
}));

vi.mock("@/components/commands/CommandPalette", () => ({
  CommandPalette: () => null,
}));

vi.mock("@/components/new-chat-launcher/NewChatLauncherOverlay", () => ({
  NewChatLauncherOverlay: () => null,
}));

vi.mock("@/components/commands/ThreadGroupCommandHandler", () => ({
  ThreadGroupCommandHandler: () => null,
}));

vi.mock("@/components/notifications/NeedsYouHost", () => ({
  NeedsYouHost: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/plugin/PluginAppOverlays", () => ({
  PluginAppOverlays: () => null,
}));

vi.mock("@/lib/iframe-drag-guard", () => ({
  IframeDragGuardOverlay: () => null,
}));

vi.mock("@/hooks/mutations/thread-state-mutations", () => ({}));

vi.mock("@/hooks/queries/system-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/system-queries")>()),
  useSystemConfig: () => ({
    data: {
      experiments: {},
      generalSettings: defaultAppSettings,
      defaultKeybindings: [],
      keybindingOverrides: [],
      keybindings: [],
    },
  }),
  useSystemProviders: () => ({ data: [] }),
  useUiPreferences: () => ({
    data: undefined,
    errorUpdateCount: 0,
    isError: false,
  }),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("@/hooks/usePluginSafeModeCommands", () => ({
  usePluginSafeModeCommands: () => undefined,
}));

vi.mock("@/hooks/usePluginCachePruneCommand", () => ({
  usePluginCachePruneCommand: () => undefined,
}));

vi.mock("@/hooks/useServerDaemonLogsCommand", () => ({
  useServerDaemonLogsCommand: () => undefined,
}));

vi.mock("@/hooks/useDataDirectoryCommand", () => ({
  useDataDirectoryCommand: () => undefined,
}));

vi.mock("@/hooks/useWindowReloadCommand", () => ({
  useWindowReloadCommand: () => undefined,
}));

vi.mock("@/hooks/useActiveThreadPreloading", () => ({
  useActiveThreadPreloading: () => undefined,
}));

vi.mock("@/hooks/queries/thread-attention", () => ({
  useThreadAttentionCache: () => undefined,
}));

vi.mock("@/hooks/useDesktopOpenThread", () => ({
  useDesktopOpenThread: () => undefined,
}));

vi.mock("@/hooks/useUpdateInventory", () => ({
  useUpdateInventory: () => ({
    appUpdateAvailable: false,
    desktopUpdateReady: false,
    machines: [],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useMachineAttention", () => ({
  useMachineAttention: () => ({ label: null }),
}));

vi.mock(
  "@/components/provider-cli/provider-cli-install",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/provider-cli/provider-cli-install")
    >()),
    useProviderCliInstallRunner: () => ({ runningJobKey: null }),
  }),
);

vi.mock("@/lib/favicon-color-preference", () => ({
  useFaviconBadge: vi.fn(),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    isAvailable: true,
    hostId: null,
    hostName: null,
    hosts: [],
    isCreating: false,
    platform: "darwin",
    projectPathDialog: { onOpenChange: vi.fn(), target: null },
    openCreateDialog: vi.fn(),
    openCreateDialogForLocalFolder: vi.fn(() => true),
    submitProjectPath: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/host-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/host-queries")>()),
  useHosts: () => ({ data: [] }),
}));

vi.mock("@/lib/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/team")>()),
  useTeamMe: () => ({ data: undefined, isLoading: false }),
  useIsChatOnlyMember: () => false,
}));

vi.mock("@/lib/omnyo-desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/omnyo-desktop")>()),
  getOmnyoDesktopInfo: () => null,
  shouldReserveMacosTrafficLights: () => false,
  shouldUseMacosDesktopChrome: () => false,
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: SIDEBAR_CATALOG,
    isPlaceholderData: false,
    isError: false,
    isSuccess: true,
  }),
  useSidebarNavigationThreadSelection: <T,>(
    select: (threads: ThreadListEntry[]) => T,
  ) => ({
    data: select([ACTIVE_THREAD]),
    isBootstrapPending: false,
  }),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useArchivedThreads: () => ({ data: undefined }),
  useShelvedThreads: () => ({ data: undefined }),
  didThreadDetailBootstrapRefreshAfterMount: () => true,
  useThread: (threadId: string) => ({
    data:
      threadId === ACTIVE_THREAD_ID
        ? {
            id: ACTIVE_THREAD_ID,
            projectId: ACTIVE_PROJECT_ID,
            title: ACTIVE_THREAD_TITLE,
            titleFallback: ACTIVE_THREAD_TITLE,
            lastReadAt: 100,
            latestAttentionAt: 100,
          }
        : undefined,
  }),
  useThreadDetailBootstrap: (threadId: string) => ({
    data:
      threadId === ACTIVE_THREAD_ID
        ? { projectId: ACTIVE_PROJECT_ID }
        : undefined,
    isError: false,
    isSuccess: threadId === ACTIVE_THREAD_ID,
  }),
  useThreadPendingInteractions: () => ({ data: undefined }),
}));

function NavigationPendingProbe() {
  const isPending = useIsRouteNavigationPending();
  pendingSamples.push(isPending);

  return null;
}

function LocationProbe() {
  const location = useLocation();

  return <output data-testid="router-pathname">{location.pathname}</output>;
}

function renderDesktopShell() {
  const { wrapper: QueryWrapper } = createQueryClientTestHarness();

  return render(
    <QueryWrapper>
      <TooltipProvider>
        <CompactViewportOverrideProvider isCompactViewport={false}>
          <BrowserRouter>
            <RouteNavigationProvider>
              <NavigationPendingProbe />
              <RouteNavigationIndicator />
              <AppCommandProvider>
                <AppLayout>
                  <LocationProbe />
                  <Routes>
                    <Route
                      path="/"
                      element={<textarea aria-label="New chat composer" />}
                    />
                    <Route
                      path="/projects/:projectId/threads/:threadId"
                      element={
                        <div data-testid="active-thread-view">
                          Active thread content
                        </div>
                      }
                    />
                  </Routes>
                </AppLayout>
              </AppCommandProvider>
            </RouteNavigationProvider>
          </BrowserRouter>
        </CompactViewportOverrideProvider>
      </TooltipProvider>
    </QueryWrapper>,
  );
}

function queryWindowTabs(): HTMLButtonElement[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[role="tab"][data-window-tab-id]',
    ),
  );
}

function expectNoLoadingBar() {
  expect(pendingSamples).not.toContain(true);
  expect(screen.queryByTestId("route-navigation-indicator")).toBeNull();
}

async function settleIndicatorWindow() {
  await act(async () => {
    await new Promise((resolve) =>
      setTimeout(resolve, INDICATOR_SETTLE_WAIT_MS),
    );
  });
}

describe("AppLayout window-tabs 5-flow regression", () => {
  beforeEach(() => {
    pendingSamples.length = 0;
    badgeHookCalls = 0;
    latestBadgePluginId = null;
    resetAppRouteHistoryForTest();
    resetPluginSlotStoreForTest();
    resetAllCrashedPluginSlotsForTest();
    resetPluginFrontendBootStateForTest();
    markPluginFrontendsSettled();
    window.localStorage.clear();
    window.sessionStorage.clear();
    setPluginSlotRegistrations(
      "tabs-badge-plugin",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "status",
            title: "Badge Tool",
            path: "status",
            icon: "Wrench",
            component: () => null,
            experimental_useBadge: useStatefulRailBadge,
          },
        ],
      }),
    );
    window.history.replaceState(null, "", ACTIVE_THREAD_ROUTE);
  });

  afterEach(() => {
    cleanup();
    resetAppRouteHistoryForTest();
    resetPluginSlotStoreForTest();
    resetAllCrashedPluginSlotsForTest();
    resetPluginFrontendBootStateForTest();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("passes all five live window-tab flows with no loading bar or AppNavRail badge errors", async () => {
    const pageErrors: string[] = [];

    const onWindowError = (event: ErrorEvent) => {
      pageErrors.push(event.message || String(event.error));
    };

    window.addEventListener("error", onWindowError);

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const consoleWarnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => {});

    try {
      renderDesktopShell();

      await waitFor(() => {
        expect(screen.getByTestId("active-thread-view")).toBeTruthy();
        expect(screen.getByTestId("router-pathname").textContent).toBe(
          ACTIVE_THREAD_ROUTE,
        );
        expect(document.title).toBe(ACTIVE_THREAD_TITLE);
        expect(badgeHookCalls).toBeGreaterThan(0);
      });

      expect(latestBadgePluginId).toBe("tabs-badge-plugin");
      expect(screen.queryByRole("tablist")).toBeNull();
      expectNoLoadingBar();

      fireEvent.click(screen.getByRole("button", { name: "New tab" }));

      await waitFor(() => {
        expect(queryWindowTabs()).toHaveLength(2);
        expect(window.location.pathname).toBe("/");
        expect(
          screen.getByRole("textbox", { name: "New chat composer" }),
        ).toBeTruthy();
      });

      let tabs = queryWindowTabs();
      const tab1Id = tabs[0]?.getAttribute("data-window-tab-id");
      const tab2Id = tabs[1]?.getAttribute("data-window-tab-id");
      expect(tab1Id).toBeTruthy();
      expect(tab2Id).toBeTruthy();
      expect(tabs[0]?.textContent).toContain(ACTIVE_THREAD_TITLE);
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("false");
      expect(tabs[1]?.textContent).toContain("New chat");
      expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      const badgeCallsBeforeFlow2 = badgeHookCalls;

      fireEvent.click(tabs[0]!);

      await waitFor(() => {
        expect(window.location.pathname).toBe(ACTIVE_THREAD_ROUTE);
        expect(screen.getByTestId("active-thread-view")).toBeTruthy();
        const currentTabs = queryWindowTabs();
        expect(currentTabs[0]?.getAttribute("aria-selected")).toBe("true");
        expect(currentTabs[1]?.getAttribute("aria-selected")).toBe("false");
      });

      expect(badgeHookCalls).toBeGreaterThan(badgeCallsBeforeFlow2);
      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      tabs = queryWindowTabs();
      fireEvent.click(tabs[1]!);

      await waitFor(() => {
        expect(window.location.pathname).toBe("/");
        expect(
          screen.getByRole("textbox", { name: "New chat composer" }),
        ).toBeTruthy();
        const currentTabs = queryWindowTabs();
        expect(currentTabs[1]?.getAttribute("aria-selected")).toBe("true");
        expect(currentTabs[0]?.getAttribute("aria-selected")).toBe("false");
      });

      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      const historyLengthBeforeFlow4 = window.history.length;

      fireEvent.click(screen.getByRole("button", { name: "New tab" }));

      await waitFor(() => {
        expect(queryWindowTabs()).toHaveLength(3);
      });

      tabs = queryWindowTabs();
      const tab3Id = tabs[2]?.getAttribute("data-window-tab-id");
      expect(tab3Id).toBeTruthy();
      expect(tab3Id).not.toBe(tab2Id);
      expect(tabs[2]?.textContent).toContain("New chat");
      expect(tabs[2]?.getAttribute("aria-selected")).toBe("true");
      expect(tabs[1]?.getAttribute("aria-selected")).toBe("false");
      expect(window.location.pathname).toBe("/");
      expect(window.history.length).toBe(historyLengthBeforeFlow4);
      expectNoLoadingBar();

      fireEvent.click(tabs[1]!);

      await waitFor(() => {
        const currentTabs = queryWindowTabs();
        expect(currentTabs[1]?.getAttribute("aria-selected")).toBe("true");
        expect(currentTabs[2]?.getAttribute("aria-selected")).toBe("false");
      });

      expect(window.location.pathname).toBe("/");
      expect(window.history.length).toBe(historyLengthBeforeFlow4);
      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      tabs = queryWindowTabs();
      fireEvent.click(tabs[0]!);

      await waitFor(() => {
        expect(window.location.pathname).toBe(ACTIVE_THREAD_ROUTE);
        expect(screen.getByTestId("active-thread-view")).toBeTruthy();
        expect(queryWindowTabs()[0]?.getAttribute("aria-selected")).toBe(
          "true",
        );
      });

      const historyLengthBeforeFlow5 = window.history.length;

      fireEvent.contextMenu(queryWindowTabs()[0]!, { button: 2 });
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Duplicate tab" }),
      );

      await waitFor(() => {
        expect(queryWindowTabs()).toHaveLength(4);
      });

      tabs = queryWindowTabs();

      const duplicatedTab = tabs.find(
        (tab) =>
          tab.getAttribute("aria-selected") === "true" &&
          tab.getAttribute("data-window-tab-id") !== tab1Id,
      );

      expect(duplicatedTab).toBeTruthy();
      expect(duplicatedTab?.textContent).toContain(ACTIVE_THREAD_TITLE);
      expect(duplicatedTab?.textContent).not.toContain("New chat");
      expect(tabs[0]?.getAttribute("aria-selected")).toBe("false");
      expect(window.location.pathname).toBe(ACTIVE_THREAD_ROUTE);
      expect(window.history.length).toBe(historyLengthBeforeFlow5);
      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      fireEvent.click(tabs[0]!);

      await waitFor(() => {
        const currentTabs = queryWindowTabs();
        expect(currentTabs[0]?.getAttribute("aria-selected")).toBe("true");
        const dupId = duplicatedTab?.getAttribute("data-window-tab-id");

        const currentDup = currentTabs.find(
          (tab) => tab.getAttribute("data-window-tab-id") === dupId,
        );

        expect(currentDup?.getAttribute("aria-selected")).toBe("false");
      });

      expect(window.location.pathname).toBe(ACTIVE_THREAD_ROUTE);
      expect(window.history.length).toBe(historyLengthBeforeFlow5);
      expectNoLoadingBar();
      await settleIndicatorWindow();
      expectNoLoadingBar();

      expect(pendingSamples).not.toContain(true);
      expect(pageErrors).toEqual([]);
      expect(consoleErrorSpy).not.toHaveBeenCalled();

      const pluginCrashWarnings = consoleWarnSpy.mock.calls.filter((call) =>
        call.some(
          (arg) =>
            typeof arg === "string" && /\[plugin:[^\]]+\].*crashed:/u.test(arg),
        ),
      );

      expect(pluginCrashWarnings).toEqual([]);
    } finally {
      window.removeEventListener("error", onWindowError);
    }
  }, 60_000);
});
