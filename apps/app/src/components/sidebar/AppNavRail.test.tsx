// @vitest-environment jsdom
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import {
  createPaneNode,
  getActiveContent,
  listPanes,
  paneContentRoute,
  paneContentForUrl,
  type PaneNode,
  type SplitLayout,
} from "@/lib/split-layout";

type SplitDragStart = Parameters<
  typeof import("@/lib/split-drag").beginSplitDrag
>[0];

import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import type { ContextType } from "react";
import { useAppSettingsRouteMemory } from "@/hooks/useAppSettingsRouteMemory";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { createStore, Provider, useStore } from "jotai";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import {
  focusedPaneRoute,
  reconcileLayoutForContent,
} from "@/views/thread-detail/splitThreadNavigation";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TeamMeResponse } from "@omnyo/server-contract";
import { teamMeQueryKey } from "@/hooks/cache-owners/team-cache-owner";
import {
  MemoryRouter,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MOTION_SPRING } from "@omnyo/shared-ui/motion";
import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  SidebarProvider,
  SidebarTrigger,
  useCloseMobileSidebar,
  useIsMobileSidebarOpen,
  useIsSidebarCompactViewport,
  useSidebarDesktopOpen,
} from "@/components/ui/sidebar";
import { AppLayoutSidebar } from "@/components/layout/AppLayoutSidebar";
import {
  pluginNavPanelOrderAtom,
  pluginNavVisiblePanelKeysAtom,
  railPinnedToolsAtom,
  railHiddenSpacesAtom,
  railItemsAtom,
  railIconSizeAtom,
} from "@/components/plugin/pluginNavSidebarAtoms";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { writeLastKnownPluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import {
  AUTOMATIONS_PLUGIN_ID,
  getPluginPanelRoutePath,
  getPluginDetailRoutePath,
  getThreadRoutePath,
  isPluginsRoutePath,
  PLUGINS_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { SidebarUpdatesBadge } from "./SidebarUpdatesBadge";
import {
  AppNavRail,
  PrimaryPluginNavUnreadDot,
  type AppBrowser,
} from "./AppNavRail";
import { makeServiceRestart } from "@/test/fixtures/macos-permissions";
import { SidebarFooterBar } from "./SidebarFooterBar";
import { SidebarVisibilityCustomize } from "./SidebarVisibilityControls";
import { SidebarNavigationModelProvider } from "./SidebarNavigationModel";
import {
  useSidebarScope,
  useSidebarScopeFollowsLocation,
} from "./sidebarScope";
import { ChatListShownMark, ChatListVisibleContext } from "./chatListShown";
import { SidebarListHeader } from "./SidebarListHeader";
import { hoveredRailSpaceAtom } from "./rail-hover-outline";

const mocks = vi.hoisted(() => ({
  pendingApprovals: 0,
  dispatch: vi.fn(),
  beginSplitDrag: vi.fn<(options: SplitDragStart) => void>(),
  railJump: (_index: number): boolean => false,
  spaceOpen: (_index: number): boolean => false,
  onNavigate: vi.fn(),
  onNewChat: vi.fn(),
  navigate: (() => {}) as NavigateFunction,
  connectionProblem: null as { label: string } | null,
  machineAttentionLabel: null as string | null,
  appUpdateAvailable: true,
  serviceRestarts: [] as ReturnType<typeof makeServiceRestart>[],
  desktopInfo: null as {
    pendingVersion: string | null;
    latestVersion: string | null;
  } | null,
  acknowledgeMachines: vi.fn(),
}));

vi.mock("@/components/approvals/AutomationApprovals", () => ({
  usePendingApprovalCount: () => mocks.pendingApprovals,
}));

vi.mock("@/lib/split-drag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/split-drag")>()),
  beginSplitDrag: mocks.beginSplitDrag,
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({
    dispatch: mocks.dispatch,
    isCommandAvailable: () => true,
  }),
  useIndexedAppCommandHandlers: (
    _commands: readonly string[],
    handler: (index: number) => boolean,
  ) => {
    if (_commands[0] === "rail.jump.1") mocks.railJump = handler;
    else mocks.spaceOpen = handler;
  },
  useAppCommandHandler: () => {},
  useDesktopMenuTitle: () => {},
  useAppCommandShortcuts: () => new Map(),
  useAppCommandShortcut: () => null,
  useIsAppCommandModifierHeld: () => false,
}));

vi.mock("@/components/sidebar/AppSidebar", () => ({
  AppSidebar: ({
    renderRail,
  }: {
    renderRail: (
      customize: {
        isOpen: boolean;
        onOpenChange: () => void;
      },
      browser: AppBrowser,
    ) => ReactNode;
  }) => (
    <>
      {renderRail(
        { isOpen: false, onOpenChange: () => {} },
        { mode: "closed", setMode: () => {} },
      )}
    </>
  ),
}));

vi.mock("@/components/tools/ResourceSidebar", () => ({
  ResourceSidebar: () => null,
}));

vi.mock("@/hooks/useUpdateInventory", () => ({
  useUpdateInventory: () => ({
    appUpdateAvailable: mocks.appUpdateAvailable,
    serviceRestarts: mocks.serviceRestarts,
    systemVersion: { currentVersion: "1.0.1" },
    desktopInfo: mocks.desktopInfo,
    desktopUpdateReady: mocks.desktopInfo !== null,
    machines: [],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
  useUiPreferences: () => ({ data: undefined, errorUpdateCount: 0 }),
}));

vi.mock("@/hooks/useMachineAttention", () => ({
  useMachineAttention: () => ({
    label: mocks.acknowledgeMachines.mock.calls.length
      ? null
      : mocks.machineAttentionLabel,
    issueLabel: mocks.machineAttentionLabel,
    acknowledge: mocks.acknowledgeMachines,
  }),
}));

vi.mock("@/hooks/useConnectionProblem", () => ({
  useConnectionProblem: () => ({
    status: { host: "Mac", failedAttempts: mocks.connectionProblem ? 1 : 0 },
    problem: mocks.connectionProblem,
  }),
}));

vi.mock("@/components/provider-cli/provider-cli-install", () => ({
  useProviderCliInstallRunner: () => ({ runningJobKey: null }),
}));

const CATALOG = makeSidebarBootstrapResponse({
  projects: [
    makeProjectWithThreadsResponse({
      id: "proj_one",
      name: "One",
      threads: [makeThreadListEntry({ id: "thr_one", projectId: "proj_one" })],
    }),
    makeProjectWithThreadsResponse({ id: "proj_empty", name: "Empty" }),
  ],
});

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({ data: CATALOG, isPlaceholderData: false }),
}));

vi.mock("@/hooks/queries/host-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/host-queries")>()),
  useHosts: () => ({ data: [] }),
}));

const THREAD_PATH = getThreadRoutePath({
  projectId: "proj_one",
  threadId: "thr_one",
});

const CANVAS_PATH = getPluginPanelRoutePath({ pluginId: "canvas", path: "p" });

function registerCanvas() {
  setPluginSlotRegistrations(
    "canvas",
    registrationSet({
      navPanels: [
        {
          id: "project-canvas",
          title: "Canvas",
          icon: "GridView",
          path: "p",
          component: () => null,
        },
      ],
    }),
  );
}

const ALL_KEYS = [
  "__core__/new-thread",
  "__core__/search-threads",
  "__core__/extensions",
  "__core__/skills",
  "garden/docs",
];

const DOCS_PATH = getPluginPanelRoutePath({ pluginId: "garden", path: "docs" });

function WorkspaceProbe() {
  const store = useStore();
  const { pathname, search, hash } = useLocation();
  const route = pathname + search + hash;
  const [project] = useRootComposeProjectId();
  useEffect(() => {
    const content = paneContentForUrl(route);

    if (content && content.kind !== "plugin-detail") {
      store.set(splitLayoutAtom, (layout) =>
        reconcileLayoutForContent(layout, content),
      );
    }
  }, [store, route]);

  return (
    <>
      <output data-testid="full-route">{route}</output>
      <output data-testid="compose-project">{project}</output>
    </>
  );
}

function RailHarness({
  useLayout = false,
  includeListHeader = false,
}: {
  useLayout?: boolean;
  includeListHeader?: boolean;
}) {
  const closeMobileSidebar = useCloseMobileSidebar();
  const isCompactViewport = useIsSidebarCompactViewport();
  const open = useSidebarDesktopOpen();
  const openMobile = useIsMobileSidebarOpen();
  const sidebarScope = useSidebarScope();
  const location = useLocation();
  const isSettings = location.pathname.startsWith(SETTINGS_ROUTE_PATH);
  const { appRoutePath, settingsRoutePath } = useAppSettingsRouteMemory();
  const settingsToggleRoutePath = isSettings ? appRoutePath : settingsRoutePath;
  const isAppMode = !isSettings && !isPluginsRoutePath(location.pathname);
  const [mode, setMode] = useState<AppBrowser["mode"]>("closed");
  const [isCustomizing, setCustomizing] = useState(false);
  const navigate = useNavigate();

  useSidebarScopeFollowsLocation();

  useEffect(() => {
    mocks.navigate = navigate;
  }, [navigate]);

  return (
    <SidebarNavigationModelProvider
      onNavigate={mocks.onNavigate}
      onNewChat={mocks.onNewChat}
      splitEnabled
    >
      {useLayout ? (
        <>
          <AppLayoutSidebar
            mode={isSettings ? "settings" : "app"}
            onResizeMouseDown={() => {}}
            isResizing={false}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
          <SidebarTrigger />
          <SidebarUpdatesBadge onNavigate={closeMobileSidebar} />
        </>
      ) : (
        <>
          <AppNavRail
            browser={{ mode, setMode }}
            isAppMode={isAppMode}
            customize={{ isOpen: isCustomizing, onOpenChange: setCustomizing }}
          />
          {includeListHeader ? <SidebarListHeader app="agents" /> : null}
          {isCompactViewport ? null : (
            <SidebarFooterBar
              isSettingsActive={isSettings}
              settingsToggleRoutePath={settingsToggleRoutePath}
            />
          )}
        </>
      )}
      <output data-testid="pathname">{location.pathname}</output>
      <output data-testid="sidebar-scope">
        {sidebarScope.kind === "project" ? sidebarScope.projectId : "inbox"}
      </output>
      <output data-testid="thread-list-showing">
        {String(isCompactViewport ? openMobile : open)}
      </output>
    </SidebarNavigationModelProvider>
  );
}

function renderRail(
  initialPath: string,
  options: {
    visibleKeys?: string[];
    pinnedKeys?: string[];
    useDefaultPins?: boolean;
    hiddenSpaces?: ("team" | "canvas")[];
    isCompactViewport?: boolean;
    isFramed?: boolean;
    isChatListShown?: boolean;
    useLayout?: boolean;
    includeListHeader?: boolean;
    splitLayout?: SplitLayout;
    syncWorkspace?: boolean;
    nativeBridge?: ContextType<typeof NativeMenuBridgeContext>;
    teamRole?: TeamMeResponse["role"];
  } = {},
) {
  const store = createStore();

  if (options.splitLayout) store.set(splitLayoutAtom, options.splitLayout);

  if (!options.visibleKeys && !options.useDefaultPins)
    store.set(
      railPinnedToolsAtom,
      options.pinnedKeys ?? ["garden/docs", "__core__/skills"],
    );

  if (options.hiddenSpaces)
    store.set(railHiddenSpacesAtom, options.hiddenSpaces);

  if (options.visibleKeys) {
    store.set(pluginNavPanelOrderAtom, ALL_KEYS);
    store.set(pluginNavVisiblePanelKeysAtom, options.visibleKeys);
  }

  const queryClient = new QueryClient();

  if (options.teamRole !== undefined) {
    queryClient.setQueryData<TeamMeResponse>(teamMeQueryKey(), {
      userId: "user_rail",
      relayUserId: "user_rail",
      role: options.teamRole,
      displayName: "Rail tester",
      handle: "rail-tester",
      avatarUrl: null,
      githubLogin: null,
      onboardingCompletedAt: null,
      workspaceName: "Rail test",
      hasExecutionHost: options.teamRole !== "member",
      hasTeam: true,
      connectPaired: false,
    });
  }

  const view = render(
    <NativeMenuBridgeContext.Provider value={options.nativeBridge ?? null}>
      <QueryClientProvider client={queryClient}>
        <Provider store={store}>
          <MemoryRouter initialEntries={[initialPath]}>
            <CompactViewportOverrideProvider
              isCompactViewport={options.isCompactViewport ?? false}
            >
              <TooltipProvider>
                <SidebarProvider framed={options.isFramed ?? false}>
                  {options.isChatListShown === undefined ? null : (
                    <ChatListVisibleContext value={options.isChatListShown}>
                      <ChatListShownMark />
                    </ChatListVisibleContext>
                  )}
                  {options.syncWorkspace ? <WorkspaceProbe /> : null}
                  <RailHarness
                    useLayout={options.useLayout}
                    includeListHeader={options.includeListHeader}
                  />
                </SidebarProvider>
              </TooltipProvider>
            </CompactViewportOverrideProvider>
          </MemoryRouter>
        </Provider>
      </QueryClientProvider>
    </NativeMenuBridgeContext.Provider>,
  );

  return { ...view, store };
}

function rail(): HTMLElement {
  return screen.getByTestId("app-nav-rail");
}

function railButton(name: string): HTMLElement {
  const button = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] button, [data-testid="sidebar-footer-bar"] button',
    ),
  ).find((candidate) => {
    const label = candidate.getAttribute("aria-label") ?? "";

    return (
      label.split(" · ")[0] === name ||
      label.startsWith(`${name},`) ||
      label === `${name} account`
    );
  });

  if (!button) throw new Error(`Expected a rail button named ${name}`);

  return button;
}

function railLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] [data-rail-space], [data-testid="app-nav-rail"] [data-nav-rail-item] button, [data-testid="app-nav-rail"] [data-nav-rail-tools]',
    ),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0] ?? null,
  );
}

function currentRailLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] button[aria-current]',
    ),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0] ?? null,
  );
}

function sidebarScopeId(): string | null {
  return screen.getByTestId("sidebar-scope").textContent;
}

function railLabelsWith(destinations: string[]): string[] {
  return ["Chats", ...destinations, "Tools"];
}

function openSettings() {
  fireEvent.click(railButton("Settings"));
}

function threadListShowing(): string | null {
  return screen.getByTestId("thread-list-showing").textContent;
}

function pathname(): string | null {
  return screen.getByTestId("pathname").textContent;
}

beforeAll(async () => {
  await SidebarVisibilityCustomize.preload();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetPluginFrontendBootStateForTest();
  markPluginFrontendsSettled();
  window.localStorage.clear();
  window.sessionStorage.clear();
  mocks.connectionProblem = null;
  mocks.machineAttentionLabel = null;
  mocks.serviceRestarts = [];
  mocks.appUpdateAvailable = true;
  mocks.desktopInfo = null;
  mocks.pendingApprovals = 0;
  setPluginSlotRegistrations(
    "skill-discovery",
    registrationSet({
      navPanels: [
        {
          id: "browse",
          title: "Skills",
          icon: "Zap",
          path: "browse",
          component: () => null,
        },
      ],
    }),
  );
  setPluginSlotRegistrations(
    "garden",
    registrationSet({
      navPanels: [
        {
          id: "docs",
          title: "Docs",
          icon: "BookOpen",
          path: "docs",
          component: () => null,
        },
      ],
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();

  resetPluginFrontendBootStateForTest();
  resetPluginSlotStoreForTest();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("AppNavRail", () => {
  it("keeps usage, installed chat presence and machine problems visible in Minimalist", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    mocks.machineAttentionLabel = "Mac is offline";
    mocks.acknowledgeMachines();
    setPluginSlotRegistrations(
      "team-chat",
      registrationSet({
        sidebarFooterCards: [
          { id: "presence", component: () => <span>Online in Team Chat</span> },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "omnyo--account-usage",
      registrationSet({
        sidebarFooterCards: [
          { id: "usage", component: () => <span>Usage bar</span> },
        ],
      }),
    );
    renderRail(THREAD_PATH);
    const footer = within(screen.getByTestId("sidebar-footer-bar"));
    expect(footer.getByText("Usage bar")).toBeDefined();
    const presence = footer.getByText("Online in Team Chat");
    const anchor = presence.closest(".relative");
    expect(anchor).not.toBe(screen.getByTestId("sidebar-footer-bar"));
    expect(anchor?.contains(footer.getByTestId("rail-account-button"))).toBe(
      true,
    );
    expect(presence.closest(".absolute")?.classList).toContain(
      "pointer-events-none",
    );
    expect(
      footer.getByRole("button", { name: "Mac is offline" }),
    ).toBeDefined();
  });

  it("opens customization from the collapsed Apps and tools button", async () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    localStorage.setItem(
      "omnyo.interfaceOptions",
      JSON.stringify({ apps: false }),
    );
    renderRail(THREAD_PATH);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Apps and tools/ }),
      { button: 2 },
    );
    const menu = await screen.findByRole("menu", { name: "App strip options" });
    expect(menu.textContent).toContain("Sidebar details");
    fireEvent.click(within(menu).getByText("Customize apps"));
    expect(await screen.findByTestId("nav-rail-customize")).toBeDefined();
    expect(rail().querySelector("nav")?.hidden).toBe(false);
  });

  it("keeps desktop navigation one click away in Minimalist", () => {
    localStorage.setItem("omnyo.interfaceDetail", "minimalist");
    localStorage.setItem(
      "omnyo.interfaceOptions",
      JSON.stringify({ apps: false }),
    );
    renderRail(THREAD_PATH);
    localStorage.removeItem("omnyo.interfaceDetail");
    expect(screen.queryByTestId("rail-machines-button")).toBeNull();
    const apps = screen.getByRole("button", { name: /Apps and tools/ });
    expect(
      screen.queryByRole("navigation", { name: "Primary navigation" }),
    ).toBeNull();
    fireEvent.click(apps);
    expect(
      screen.getByRole("navigation", { name: "Primary navigation" }),
    ).toBeTruthy();
    expect(apps.getAttribute("aria-expanded")).toBe("true");
  });
  it.each([THREAD_PATH, SETTINGS_ROUTE_PATH])(
    "keeps apps and tools visible in Minimalist on %s",
    (path) => {
      localStorage.setItem("omnyo.interfaceDetail", "minimalist");
      renderRail(path);
      expect(screen.queryByTestId("rail-machines-button")).toBeNull();

      const nav = screen.getByRole("navigation", {
        name: "Primary navigation",
      });

      expect(within(nav).getByRole("button", { name: /^Tools/ })).toBeTruthy();
      expect(railLabels()).toEqual(railLabelsWith(["Docs", "Skills"]));
      expect(
        screen.queryByRole("button", { name: /Apps and tools/ }),
      ).toBeNull();
    },
  );

  it.each([
    ["1.0.2", "1.0.3", "Desktop 1.0.2 is ready"],
    [null, "1.0.3", "Desktop 1.0.3 is ready"],
    [null, null, "An update is ready"],
  ] as const)(
    "labels Restart with the prepared desktop version (pending %s, latest %s)",
    (pendingVersion, latestVersion, label) => {
      mocks.desktopInfo = { pendingVersion, latestVersion };
      renderRail(THREAD_PATH);
      fireEvent.click(screen.getByTestId("rail-account-button"));
      const restart = screen.getByRole("button", { name: /Restart$/ });
      expect(restart.textContent).toContain(label);
    },
  );

  it("keeps the Task Manager plugin card out of the desktop rail destinations", () => {
    setPluginSlotRegistrations(
      "chat-topics",
      registrationSet({
        sidebarFooterCards: [
          { id: "tag-filter", component: () => <button>Task Manager</button> },
        ],
      }),
    );
    renderRail(THREAD_PATH);
    const destinations = screen.getByTestId("nav-rail-destinations");

    expect(
      within(destinations).queryByRole("button", {
        name: "Task Manager",
      }),
    ).toBeNull();
  });

  it("jumps directly to projects by index and never closes one", () => {
    renderRail(THREAD_PATH);

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(pathname()).toBe("/");
    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(pathname()).toBe("/");
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_one");
    expect(pathname()).toBe(THREAD_PATH);
    act(() => {
      expect(mocks.railJump?.(2)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_personal");
    act(() => {
      expect(mocks.railJump?.(3)).toBe(false);
    });
    expect(mocks.onNewChat).not.toHaveBeenCalled();
  });

  it("moves project scope items onto the list header switcher", async () => {
    renderRail(THREAD_PATH, { includeListHeader: true });
    const switcher = screen.getByTestId("sidebar-project-switcher");
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(switcher);

    const targets = await screen.findAllByRole("menuitem");

    const targetIds = targets
      .map((item) => item.getAttribute("data-rail-scope-target"))
      .filter(Boolean);

    expect(targetIds).toEqual([
      "inbox",
      "proj_one",
      "proj_empty",
      "proj_personal",
    ]);
  });

  it("returns from settings and opens the list through a numbered project", () => {
    renderRail(SETTINGS_ROUTE_PATH);
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_one");
    expect(threadListShowing()).toBe("true");
    expect(pathname()).toBe("/");
  });

  it.each([{ isCompactViewport: true }, { isCompactViewport: false }])(
    "keeps usage out of the app strip ($isCompactViewport)",
    ({ isCompactViewport }) => {
      setPluginSlotRegistrations(
        "omnyo--account-usage",
        registrationSet({
          sidebarFooterCards: [
            {
              id: "usage",
              component: ({ experimental_placement }) => (
                <span>{`Usage in ${experimental_placement ?? "none"}`}</span>
              ),
            },
          ],
        }),
      );
      renderRail(THREAD_PATH, { isCompactViewport });

      expect(within(rail()).queryByText(/Usage/)).toBeNull();

      if (!isCompactViewport)
        expect(
          within(screen.getByTestId("sidebar-footer-bar")).getByText(
            "Usage in footer",
          ),
        ).toBeDefined();
    },
  );

  it("switches project scope through rail jump commands and All projects through the switcher", async () => {
    renderRail(THREAD_PATH, { includeListHeader: true });
    expect(railButton("Chats").getAttribute("aria-current")).toBe("page");

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(
      JSON.parse(window.localStorage.getItem("omnyo.sidebar.scope") ?? ""),
    ).toEqual({ kind: "project", projectId: "proj_empty" });
    expect(pathname()).toBe("/");

    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_one");
    expect(pathname()).toBe(THREAD_PATH);

    const switcher = screen.getByTestId("sidebar-project-switcher");
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(switcher);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /All projects/u }),
    );
    expect(sidebarScopeId()).toBe("inbox");
    expect(
      JSON.parse(window.localStorage.getItem("omnyo.sidebar.scope") ?? ""),
    ).toEqual({ kind: "inbox" });
    expect(railButton("Chats").getAttribute("aria-current")).toBe("page");
  });

  it("opens a project at the last chat opened in it, not at another project's chat", () => {
    renderRail(THREAD_PATH);

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(pathname()).toBe("/");

    openSettings();
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(pathname()).toBe(THREAD_PATH);

    openSettings();
    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(pathname()).toBe("/");
    expect(sidebarScopeId()).toBe("proj_empty");
  });

  it("keeps the list open when the selected tile is clicked again", () => {
    renderRail(THREAD_PATH);
    expect(threadListShowing()).toBe("true");

    fireEvent.click(railButton("Chats"));
    fireEvent.click(railButton("Chats"));
    expect(threadListShowing()).toBe("true");
    expect(sidebarScopeId()).toBe("inbox");
    expect(pathname()).toBe(THREAD_PATH);
  });

  it("returns the selected tile to the chat from a plugin panel without hiding the list", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Docs"));
    fireEvent.click(railButton("Chats"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(threadListShowing()).toBe("true");
  });

  it("keeps the compact drawer open when the selected tile is tapped again", () => {
    vi.useFakeTimers();
    renderRail(THREAD_PATH, { isCompactViewport: true, useLayout: true });
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));
    expect(threadListShowing()).toBe("true");

    fireEvent.click(railButton("Chats"));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));

    expect(threadListShowing()).toBe("true");
    expect(pathname()).toBe(THREAD_PATH);
  });

  it("keeps the tool page while changing its project scope", () => {
    window.localStorage.setItem(
      "omnyo.sidebar.scope",
      JSON.stringify({ kind: "project", projectId: "proj_one" }),
    );
    renderRail(THREAD_PATH);

    act(() => {
      void mocks.navigate(
        getPluginPanelRoutePath({
          pluginId: "garden",
          path: "docs",
          subPath: "proj_empty/v/view_board",
        }),
      );
    });
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(railButton("Docs").getAttribute("aria-current")).toBe("page");

    act(() => {
      expect(mocks.railJump?.(2)).toBe(true);
    });

    expect(pathname()).toBe(
      getPluginPanelRoutePath({
        pluginId: "garden",
        path: "docs",
        subPath: "proj_empty/v/view_board",
      }),
    );
    expect(sidebarScopeId()).toBe("proj_personal");
  });

  it("points the new-chat composer at the selected project when its space opens", () => {
    window.localStorage.setItem(
      "omnyo.sidebar.scope",
      JSON.stringify({ kind: "project", projectId: "proj_empty" }),
    );
    window.sessionStorage.setItem("omnyo.root-compose.project-id", "proj_one");
    renderRail("/");

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });

    expect(pathname()).toBe("/");
    expect(window.sessionStorage.getItem("omnyo.root-compose.project-id")).toBe(
      "proj_empty",
    );
  });

  it("returns a scoped project to the last chat from Settings", () => {
    renderRail(THREAD_PATH);

    openSettings();
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });

    expect(pathname()).toBe(THREAD_PATH);
    expect(sidebarScopeId()).toBe("proj_one");
  });

  it("keeps the selected project scoped when clicked from Settings", () => {
    renderRail(THREAD_PATH);

    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_one");

    openSettings();
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);

    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(pathname()).toBe(THREAD_PATH);
    expect(sidebarScopeId()).toBe("proj_one");
  });

  it("keeps a plugin panel highlighted on its nested routes", () => {
    renderRail(`${DOCS_PATH}/guides/getting-started.md`);

    expect(currentRailLabels()).toEqual(["Docs"]);
  });

  it("returns Chats to the last thread, skipping plugin panels and Settings visited since", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Docs"));
    openSettings();
    fireEvent.click(railButton("Chats"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(currentRailLabels()).toEqual(["Chats"]);
    expect(sidebarScopeId()).toBe("inbox");
  });

  it.each([
    [SETTINGS_ROUTE_PATH, "false"],
    [PLUGINS_ROUTE_PATH, "false"],
    ["/needs-you", "true"],
  ])("returns to the open Team channel from %s", (path, selected) => {
    registerSpacePanels();
    const channel = "/plugins/team-chat/chat/c/release";
    renderRail(channel, {
      splitLayout: {
        version: 3,
        root: createPaneNode("team", {
          kind: "plugin-panel",
          pluginId: "team-chat",
          panelPath: "chat",
          subPath: "c/release",
        }),
        focusedPaneId: "team",
      },
    });

    act(() => void mocks.navigate(path));
    expect(railButton("Team").getAttribute("aria-selected")).toBe(selected);
    fireEvent.click(railButton("Team"));
    expect(pathname()).toBe(channel);
  });

  it("clears the app selection in Settings and restores the focused chat in one click", () => {
    const layout = splitFixture(2);

    const thread = paneContentRoute(
      getActiveContent(listPanes(layout.root)[0]!),
    );

    const { store } = renderRail(thread, { splitLayout: layout });

    openSettings();
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("false");

    fireEvent.click(railButton("Chats"));
    expect(pathname()).toBe(thread);
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("true");
    expect(store.get(splitLayoutAtom)).toStrictEqual(layout);
  });

  it("returns Chats to the last thread after settings navigation closes the compact sidebar", () => {
    vi.useFakeTimers();
    const layout = splitFixture();

    const thread = paneContentRoute(
      getActiveContent(listPanes(layout.root)[0]!),
    );

    renderRail(thread, {
      isCompactViewport: true,
      useLayout: true,
      splitLayout: layout,
    });
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));

    fireEvent.click(
      screen.getByRole("link", { name: "Server update available" }),
    );
    expect(pathname()).toBe(`${SETTINGS_ROUTE_PATH}/updates`);
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(railButton("Chats"));

    expect(pathname()).toBe(thread);
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("true");
    expect(currentRailLabels()).toEqual(["Chats"]);
  });

  it("opens Chats to a new chat when the session started outside the thread list", () => {
    renderRail(SETTINGS_ROUTE_PATH);
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("false");

    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    fireEvent.click(railButton("Chats"));

    expect(pathname()).toBe("/");
  });

  it("returns from Settings to the previous view on the second cog click", () => {
    renderRail(THREAD_PATH);
    fireEvent.click(railButton("Settings"));
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    fireEvent.click(railButton("Close Settings"));
    expect(pathname()).toBe(THREAD_PATH);
  });

  it("does not mount a plugin panel's sidebar accessory", () => {
    const accessoryMounted = vi.fn();
    setPluginSlotRegistrations(
      "garden",
      registrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "BookOpen",
            path: "docs",
            component: () => null,
            experimental_sidebarAccessory: () => {
              accessoryMounted();

              return <span>492/1</span>;
            },
          },
        ],
      }),
    );

    renderRail(THREAD_PATH);

    expect(railButton("Docs")).toBeDefined();
    expect(accessoryMounted).not.toHaveBeenCalled();
    expect(rail().textContent).not.toContain("492/1");
  });
});

function registerSpacePanels() {
  registerCanvas();

  for (const [pluginId, id, title, path] of [
    [AUTOMATIONS_PLUGIN_ID, "automations", "Bots", "automations"],
    ["team-chat", "chat", "Team Chat", "chat"],
    ["tasks", "tasks", "Tasks", "tasks"],
  ]) {
    setPluginSlotRegistrations(
      pluginId!,
      registrationSet({
        navPanels: [
          {
            id: id!,
            title: title!,
            path: path!,
            icon: "ListTodo",
            component: () => null,
          },
        ],
      }),
    );
  }
}

function registerAllSpaces() {
  registerSpacePanels();
  setPluginSlotRegistrations(
    "chat-topics",
    registrationSet({
      navPanels: [
        {
          id: "inbox",
          title: "Inbox",
          path: "inbox",
          icon: "Mail",
          component: () => null,
        },
      ],
    }),
  );
}

const spaceRoots = {
  Inbox: "/plugins/chat-topics/inbox",
  Chats: "/",
  Bots: "/plugins/automations/automations",
  Team: "/plugins/team-chat/chat",
  Tasks: "/plugins/tasks/tasks",
  Canvas: "/plugins/canvas/p",
};

type SpaceLabel = keyof typeof spaceRoots;

const spaces = Object.keys(spaceRoots) as SpaceLabel[];

const deepLinks: Record<SpaceLabel, string> = {
  Chats: THREAD_PATH,
  Inbox: spaceRoots.Inbox,
  Bots: `${spaceRoots.Bots}/browse`,
  Team: `${spaceRoots.Team}/c/release`,
  Tasks: `${spaceRoots.Tasks}/work/all%3Flayout%3Dlist%26who%3Dme%26item%3DOMN-1`,
  Canvas: `${spaceRoots.Canvas}/proj_one`,
};

const detours = [
  "/settings",
  "/settings/general",
  "/settings/machines/h1",
  "/settings/projects/proj_one",
  "/settings/plugins/example",
  "/plugins",
  "/plugins/example",
  "/needs-you",
];

function goTo(path: string) {
  act(() => void mocks.navigate(path));
}

function checkNavigation(
  store: ReturnType<typeof createStore>,
  message: string,
  expected: {
    path: string;
    space: SpaceLabel | null;
    focused?: string;
    scope?: string;
  },
) {
  const layout = store.get(splitLayoutAtom);

  const selected = Array.from(
    rail().querySelectorAll('[data-rail-space][aria-selected="true"]'),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0],
  );

  expect(
    {
      path: screen.getByTestId("full-route").textContent,
      selected,
      current: currentRailLabels(),
      focused: layout && focusedPaneRoute(layout),
      scope: sidebarScopeId(),
    },
    message,
  ).toEqual({
    path: expected.path,
    selected: expected.space ? [expected.space] : [],
    current:
      expected.space && expected.path !== "/needs-you" ? [expected.space] : [],
    focused: expected.focused ?? expected.path,
    scope: expected.scope ?? "inbox",
  });
}

describe("workspace navigation", () => {
  beforeEach(registerAllSpaces);

  describe.each([false, true])("compact=%s", (isCompactViewport) => {
    it.each(spaces)(
      "opens every space from %s directly and through secondary pages",
      (start) => {
        const initial = deepLinks[start];

        const { store } = renderRail(initial, {
          isCompactViewport,
          syncWorkspace: true,
        });

        const renderedSpaces = Array.from(
          rail().querySelectorAll("[data-rail-space]"),
          (tile) => tile.getAttribute("aria-label")?.split(" · ")[0],
        );

        expect(renderedSpaces).toEqual(spaces);

        for (const via of [null, ...detours]) {
          for (const end of spaces) {
            const message = `${start} → ${via ?? "direct"} → ${end}`;
            goTo(initial);
            checkNavigation(store, message, { path: initial, space: start });

            if (via) {
              goTo(via);
              checkNavigation(store, message, {
                path: via,
                space: via === "/needs-you" ? start : null,
                focused: initial,
              });
            }

            fireEvent.click(railButton(end));
            checkNavigation(store, message, {
              path: start === end ? initial : spaceRoots[end],
              space: end,
            });
          }
        }
      },
      45000,
    );

    it.each([1729, 8675309])(
      "remembers each space throughout a mixed sequence (seed %i)",
      (seed) => {
        let state = seed;

        function choose<T>(values: readonly T[]): T {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

          return values[Math.floor((state / 2 ** 32) * values.length)]!;
        }

        const remembered = { ...spaceRoots, Chats: THREAD_PATH };
        let active: SpaceLabel = "Chats";

        const { store } = renderRail(THREAD_PATH, {
          isCompactViewport,
          syncWorkspace: true,
        });

        const commands = ["Chats", "Bots", "Team", "Tasks", "Canvas"] as const;

        for (let step = 1; step <= 64; step++) {
          const action = choose([
            "link",
            "detour",
            "click",
            "command",
          ] as const);

          const message = `seed ${seed}, step ${step}, ${action} from ${active}`;

          if (action === "detour") {
            const path = choose(detours);
            goTo(path);
            checkNavigation(store, message, {
              path,
              space: path === "/needs-you" ? active : null,
              focused: remembered[active],
            });
            continue;
          }

          if (action === "command") {
            const target = choose(commands);
            act(() => {
              expect(mocks.spaceOpen(commands.indexOf(target)), message).toBe(
                true,
              );
            });
            active = target;
          } else {
            active = choose(spaces);

            if (action === "link") {
              remembered[active] = choose([
                deepLinks[active],
                spaceRoots[active],
              ]);
              goTo(remembered[active]);
            } else {
              fireEvent.click(railButton(active));
            }
          }

          checkNavigation(store, message, {
            path: remembered[active],
            space: active,
          });
        }
      },
      30000,
    );

    it.each(spaces)(
      "keeps %s reachable after Back and Forward through Settings",
      (space) => {
        const path = deepLinks[space];

        const { store } = renderRail(path, {
          isCompactViewport,
          syncWorkspace: true,
        });

        const settings = {
          path: "/settings/appearance",
          space: null,
          focused: path,
        };

        goTo(settings.path);
        checkNavigation(store, "open settings", settings);
        act(() => void mocks.navigate(-1));
        checkNavigation(store, "back", { path, space });
        act(() => void mocks.navigate(1));
        checkNavigation(store, "forward", settings);
        fireEvent.click(railButton(space));
        checkNavigation(store, "return", { path, space });
      },
    );

    it.each(["Team", "Canvas"] as const)(
      "does not select Chats on a hidden %s deep link",
      (space) => {
        const { store } = renderRail(THREAD_PATH, {
          isCompactViewport,
          syncWorkspace: true,
          hiddenSpaces: [space === "Team" ? "team" : "canvas"],
        });

        goTo(deepLinks[space]);
        checkNavigation(store, space, { path: deepLinks[space], space: null });
        fireEvent.click(railButton("Chats"));
        checkNavigation(store, space, { path: THREAD_PATH, space: "Chats" });
      },
    );
  });

  it.each(["here", "beside"])(
    "composes in the selected project when opening Chats %s",
    (intent) => {
      const { store } = renderRail("/", { syncWorkspace: true });
      act(() => {
        expect(mocks.railJump(0)).toBe(true);
      });
      expect(screen.getByTestId("compose-project").textContent).toBe(
        "proj_one",
      );
      fireEvent.click(railButton("Team"));
      act(() => {
        expect(mocks.railJump(1)).toBe(true);
      });
      checkNavigation(store, intent, {
        path: spaceRoots.Team,
        space: "Team",
        scope: "proj_empty",
      });
      fireEvent.click(railButton("Chats"), {
        metaKey: intent === "beside",
      });
      checkNavigation(store, intent, {
        path: "/",
        space: "Chats",
        scope: "proj_empty",
      });
      expect(screen.getByTestId("compose-project").textContent).toBe(
        "proj_empty",
      );
    },
  );

  describe.each(["here", "beside"])("open %s", (intent) => {
    it.each(["Chats", "Canvas"] as const)(
      "keeps a project switch when reopening %s",
      async (space) => {
        window.localStorage.setItem(
          "omnyo.sidebar.scope",
          JSON.stringify({ kind: "project", projectId: "proj_one" }),
        );

        const { store } = renderRail(deepLinks[space], {
          syncWorkspace: true,
          includeListHeader: true,
        });

        fireEvent.click(railButton("Team"), {
          metaKey: intent === "beside",
        });
        const switcher = screen.getByTestId("sidebar-project-switcher");
        fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
        fireEvent.click(switcher);
        fireEvent.click(
          await screen.findByRole("menuitem", { name: /Empty/u }),
        );
        checkNavigation(store, intent, {
          path: spaceRoots.Team,
          space: "Team",
          scope: "proj_empty",
        });

        const path =
          space === "Chats" ? "/" : `${spaceRoots.Canvas}/proj_empty`;

        for (const via of ["direct", "repeat", "settings"]) {
          if (via === "settings") openSettings();
          fireEvent.click(railButton(space));
          checkNavigation(store, via, { path, space, scope: "proj_empty" });
        }
      },
    );

    it.each([
      ["Team", `${deepLinks.Team}?msg=msg_test`],
      ["Chats", `${THREAD_PATH}?triage=needs-you`],
      ["Tasks", deepLinks.Tasks],
    ] as const)("preserves the full %s target on return", (space, path) => {
      const { store } = renderRail(path, { syncWorkspace: true });
      const other = space === "Chats" ? "Team" : "Chats";
      fireEvent.click(railButton(other), {
        metaKey: intent === "beside",
      });
      checkNavigation(store, intent, { path: spaceRoots[other], space: other });
      fireEvent.click(railButton(space));
      checkNavigation(store, intent, { path, space });
    });

    it("opens Team on a cold Settings page without a prior workspace", () => {
      const { store } = renderRail(SETTINGS_ROUTE_PATH, {
        syncWorkspace: true,
      });

      expect(store.get(splitLayoutAtom)).toBeNull();
      fireEvent.click(railButton("Team"), {
        metaKey: intent === "beside",
      });
      checkNavigation(store, intent, { path: spaceRoots.Team, space: "Team" });
    });
  });
});

async function openCustomize() {
  fireEvent.click(railButton("Tools"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Customize apps" }),
  );

  return screen.findByTestId("nav-rail-customize");
}

describe("App strip", () => {
  it("pairs each destination with its navigation icon", () => {
    registerAllSpaces();
    setPluginSlotRegistrations(
      "omnyo--storage-retention",
      registrationSet({
        navPanels: [
          {
            id: "storage",
            title: "Storage & retention",
            path: "storage",
            icon: "DatabaseRestore",
            component: () => null,
          },
        ],
      }),
    );
    renderRail(THREAD_PATH, {
      pinnedKeys: ["__core__/skills", "omnyo--storage-retention/storage"],
    });

    for (const [label, icon] of Object.entries({
      Inbox: "Inbox",
      Chats: "MessageSquare",
      Bots: "Bot",
      Team: "Users",
      Tasks: "ListTodo",
      Canvas: "Whiteboard",
      Skills: "BookOpen",
      "Storage & retention": "HardDrive",
      Tools: "Wrench",
    })) {
      expect(
        railButton(label).querySelector(`[data-icon="${icon}"]`),
        label,
      ).not.toBeNull();
    }
  });

  it("marks the closed phone drawer while Inbox approvals are waiting", () => {
    registerAllSpaces();
    mocks.pendingApprovals = 1;
    const { container, rerender } = render(<PrimaryPluginNavUnreadDot />);
    expect(container.querySelector("[data-slot=nav-badge]")).toBeTruthy();
    mocks.pendingApprovals = 0;
    rerender(<PrimaryPluginNavUnreadDot />);
    expect(container.querySelector("[data-slot=nav-badge]")).toBeNull();
  });

  it.each([true, false])(
    "counts pending approvals on the Inbox tile (compact %s)",
    (isCompactViewport) => {
      registerAllSpaces();
      mocks.pendingApprovals = 3;
      renderRail(THREAD_PATH, { isCompactViewport });
      expect(
        railButton("Inbox").querySelector("[data-slot=nav-badge]")?.textContent,
      ).toBe("3");
      mocks.pendingApprovals = 0;
      fireEvent.click(railButton("Inbox"));
      expect(pathname()).toBe(spaceRoots.Inbox);
      expect(
        railButton("Inbox").querySelector("[data-slot=nav-badge]"),
      ).toBeNull();
    },
  );

  it("opens the cross-project Inbox beside Chats without taking the Bots shortcut", () => {
    registerAllSpaces();
    renderRail(THREAD_PATH);
    expect(railLabels().slice(0, 3)).toEqual(["Inbox", "Chats", "Bots"]);
    expect(railButton("Inbox").hasAttribute("data-app-command")).toBe(false);
    expect(railButton("Bots").getAttribute("data-app-command")).toBe(
      "space.open.bots",
    );
    fireEvent.click(railButton("Inbox"));
    expect(pathname()).toBe("/plugins/chat-topics/inbox");
    expect(currentRailLabels()).toEqual(["Inbox"]);
    fireEvent.click(railButton("Chats"));
    expect(pathname()).toBe(THREAD_PATH);
  });

  it("names the active app or tool above the desktop strip", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    const title = screen.getByTestId("window-left-top-row");
    expect(title.textContent).toBe("Chats");
    fireEvent.click(railButton("Tasks"));
    expect(title.textContent).toBe("Tasks");
    fireEvent.click(railButton("Docs"));
    expect(title.textContent).toBe("Docs");
    fireEvent.click(railButton("Chats"));
    expect(title.textContent).toBe("Chats");
  });

  it("keeps the left sidebar title on the active space when Settings opens", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    const title = screen.getByTestId("window-left-top-row");
    expect(title.textContent).toBe("Chats");

    openSettings();
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    expect(title.textContent).toBe("Chats");
    expect(railButton("Chats").getAttribute("aria-selected")).toBe("false");
    expect(railButton("Close Settings")).toBeDefined();

    fireEvent.click(railButton("Tasks"));
    expect(title.textContent).toBe("Tasks");

    openSettings();
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    expect(title.textContent).toBe("Tasks");
    expect(railButton("Tasks").getAttribute("aria-selected")).toBe("false");
    expect(railButton("Close Settings")).toBeDefined();
  });

  it("opens the app switcher from the title and searches apps and tools", async () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    const title = screen.getByTestId("window-left-top-row");

    const open = async () => {
      fireEvent.click(within(title).getByRole("button", { name: /All apps/ }));

      return screen.findByRole("combobox", { name: "Search apps" });
    };

    const search = await open();
    fireEvent.change(search, { target: { value: "Tas" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(title.textContent).toBe("Tasks");
    const tools = await open();
    fireEvent.change(tools, { target: { value: "Doc" } });
    fireEvent.keyDown(tools, { key: "Enter" });
    expect(title.textContent).toBe("Docs");
    expect(railButton("Docs").getAttribute("aria-current")).toBe("page");
    expect(railButton("Tasks").getAttribute("aria-selected")).not.toBe("true");
  });

  it("lists exactly the customizable destinations with their current pins in the title picker", async () => {
    registerSpacePanels();
    renderRail(THREAD_PATH, {
      hiddenSpaces: ["team"],
      pinnedKeys: ["garden/docs"],
    });
    fireEvent.click(screen.getByRole("button", { name: /All apps/ }));
    const picker = await screen.findByTestId("nav-rail-app-switcher");

    const pinLabels = () =>
      within(picker)
        .getAllByRole("button", { name: /^Pin / })
        .map((b) => b.getAttribute("aria-label"));

    expect(pinLabels()).toEqual(["Pin Skills", "Pin Team"]);
    const pins = [...railLabels().map((name) => "Pin " + name), ...pinLabels()];
    expect(picker.closest('[role="dialog"]')).toBeNull();
    fireEvent.click(within(picker).getByRole("button", { name: "Pin Team" }));
    expect(railLabels().at(-1)).toBe("Team");
    expect(pinLabels()).toEqual(["Pin Skills"]);
    const search = within(picker).getByRole("combobox");
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "chats" } });
    expect(
      within(picker)
        .getByRole("button", { name: "Pin Chats" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.keyDown(search, { key: "Enter", altKey: true });
    expect(railLabels()).not.toContain("Chats");
    expect(pathname()).toBe(THREAD_PATH);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByTestId("nav-rail-app-switcher")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /All apps/ }),
    );
    const editor = await openCustomize();
    expect(
      within(editor)
        .getAllByRole("switch")
        .map((b) => b.getAttribute("aria-label"))
        .sort(),
    ).toEqual(pins.sort());
  });

  it("edits the actual strip and makes an unpinned app available immediately", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH, { useDefaultPins: true });
    const title = screen.getByRole("button", { name: /All apps/ });
    fireEvent.click(title);
    const picker = screen.getByTestId("nav-rail-app-switcher");
    fireEvent.click(within(picker).getByRole("button", { name: "Edit pins" }));
    fireEvent.click(screen.getByRole("button", { name: "Unpin Chats" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Done" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Pin Chats" }));
    expect(railLabels().at(-1)).toBe("Chats");
    fireEvent.click(within(picker).getByRole("button", { name: "Close" }));
    expect(title.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(title);
    fireEvent.click(railButton("Tasks"));
    expect(screen.queryByTestId("nav-rail-app-switcher")).toBeNull();
    expect(title.textContent).toBe("Tasks");
  });

  it("can pin the launcher and browse its tools without leaving All apps", async () => {
    renderRail(THREAD_PATH, { useDefaultPins: true });
    fireEvent.click(screen.getByRole("button", { name: /All apps/ }));
    const picker = await screen.findByTestId("nav-rail-app-switcher");
    fireEvent.click(within(picker).getByRole("button", { name: "Pin Tools" }));
    expect(railLabels()).toContain("Tools");
    fireEvent.change(within(picker).getByRole("combobox"), {
      target: { value: "tools" },
    });
    fireEvent.click(within(picker).getByRole("button", { name: "Tools" }));
    expect(
      within(picker).getByRole("combobox", { name: "Find a tool" }),
    ).toBeTruthy();
    expect(within(picker).queryByRole("button", { name: "Chats" })).toBeNull();
    fireEvent.click(
      within(picker).getByRole("button", { name: "Back to all apps" }),
    );
    expect(
      within(picker).getByRole("combobox", { name: "Search apps" }),
    ).toBeTruthy();
  });

  it("puts the five apps first, then pinned tools, with Tools last", () => {
    registerSpacePanels();
    renderRail("/");
    expect(railLabels()).toEqual([
      "Chats",
      "Bots",
      "Team",
      "Tasks",
      "Canvas",
      "Docs",
      "Skills",
      "Tools",
    ]);
    expect(screen.queryByRole("button", { name: /^All projects/u })).toBeNull();
    expect(screen.queryByTestId("nav-rail-projects")).toBeNull();
    expect(currentRailLabels()).toEqual(["Chats"]);
    expect(railButton("Bots").getAttribute("data-app-command")).toBe(
      "space.open.bots",
    );
    expect(railButton("Team").getAttribute("data-app-command")).toBe(
      "space.open.team",
    );
    expect(railButton("Tasks").getAttribute("data-app-command")).toBe(
      "space.open.work",
    );
    expect(railButton("Canvas").getAttribute("data-app-command")).toBe(
      "space.open.canvas",
    );
  });

  it.each([false, true])(
    "keeps captions on phones and uses the title row on desktop (compact=%s)",
    (isCompactViewport) => {
      registerSpacePanels();
      renderRail(THREAD_PATH, { isCompactViewport });
      expect(railLabels().slice(0, 5)).toEqual([
        "Chats",
        "Bots",
        "Team",
        "Tasks",
        "Canvas",
      ]);

      expect(
        Array.from(
          rail().querySelectorAll("[data-rail-space]"),
          (app) => app.textContent?.replace(/\d+$/, "") ?? "",
        ).filter((name) => name !== ""),
      ).toEqual(
        isCompactViewport ? ["Chats", "Bots", "Team", "Tasks", "Canvas"] : [],
      );
    },
  );

  it("opens each core space through bounded routes and fixed command positions (⌥⌘1..5)", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    fireEvent.click(railButton("Canvas"));
    expect(pathname()).toBe(CANVAS_PATH);
    expect(currentRailLabels()).toEqual(["Canvas"]);
    act(() => {
      expect(mocks.spaceOpen(1)).toBe(true);
    });
    expect(pathname()).toBe("/plugins/automations/automations");
    expect(currentRailLabels()).toEqual(["Bots"]);
    act(() => {
      void mocks.navigate("/plugins/team-chat/chatter");
    });
    expect(currentRailLabels()).not.toContain("Team");
    act(() => {
      expect(mocks.spaceOpen(2)).toBe(true);
    });
    expect(pathname()).toBe("/plugins/team-chat/chat");
    expect(currentRailLabels()).toEqual(["Team"]);
    act(() => {
      expect(mocks.spaceOpen(3)).toBe(true);
    });
    expect(pathname()).toBe("/plugins/tasks/tasks");
    expect(currentRailLabels()).toEqual(["Tasks"]);
    act(() => {
      void mocks.navigate("/plugins/tasks/tasks-extra");
    });
    expect(currentRailLabels()).not.toContain("Tasks");
    act(() => {
      void mocks.navigate("/plugins/canvas/paint");
    });
    expect(currentRailLabels()).not.toContain("Canvas");
    act(() => {
      expect(mocks.spaceOpen(4)).toBe(true);
    });
    expect(pathname()).toBe(CANVAS_PATH);
    act(() => {
      expect(mocks.spaceOpen(0)).toBe(true);
    });
    expect(pathname()).toBe(THREAD_PATH);
    expect(mocks.spaceOpen(9)).toBe(false);
  });

  it("omits disabled spaces without renumbering the space commands", () => {
    renderRail(THREAD_PATH);
    expect(railLabels()).not.toContain("Bots");
    expect(railLabels()).not.toContain("Team");
    expect(railLabels()).not.toContain("Tasks");
    expect(railLabels()).not.toContain("Canvas");
    expect(mocks.spaceOpen(1)).toBe(false);
    expect(mocks.spaceOpen(2)).toBe(false);
  });

  it("moves focus along the strip with the arrow keys and names the app it opens", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    const tablist = screen.getByRole("tablist", { name: "Apps" });
    expect(tablist.getAttribute("aria-orientation")).toBe("horizontal");

    railButton("Chats").focus();
    fireEvent.keyDown(railButton("Chats"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(railButton("Bots"));
    fireEvent.keyDown(railButton("Bots"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(railButton("Team"));
    fireEvent.keyDown(railButton("Team"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(railButton("Bots"));

    fireEvent.click(railButton("Team"));
    expect(railButton("Team").textContent).toBe("");
    expect(screen.getByTestId("window-left-top-row").textContent).toBe("Team");
    expect(railButton("Chats").textContent).toBe("");
    fireEvent.keyDown(railButton("Canvas"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(railButton("Docs"));
  });

  it("restricts team-only members to Team and Tasks without a running indicator", () => {
    registerSpacePanels();
    renderRail("/plugins/team-chat/chat", { teamRole: "member" });
    expect(railLabels()).toEqual(["Team", "Tasks"]);
    expect(screen.queryByTestId("rail-running-indicator")).toBeNull();
    expect(screen.getByTestId("rail-account-button")).toBeDefined();
  });

  it("keeps a space while switching projects, and opens scoped chats", () => {
    registerSpacePanels();
    renderRail("/plugins/tasks/tasks");
    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(pathname()).toBe("/plugins/tasks/tasks");
    expect(currentRailLabels()).toEqual(["Tasks"]);

    fireEvent.click(railButton("Chats"));
    expect(pathname()).toBe("/");
    expect(sidebarScopeId()).toBe("proj_empty");
    expect(currentRailLabels()).toEqual(["Chats"]);
  });

  it("keeps unpinned tools and Plugins reachable through the launcher", async () => {
    registerSpacePanels();
    renderRail(THREAD_PATH, { pinnedKeys: [] });
    fireEvent.click(railButton("Tools"));
    expect(await screen.findByRole("combobox")).toBeDefined();
    expect(
      document.querySelector('[data-tool-row="canvas/project-canvas"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-tool-row="team-chat/chat"]'),
    ).toBeNull();
    expect(document.querySelector('[data-tool-row="tasks/tasks"]')).toBeNull();
    expect(
      document.querySelector('[data-tool-row="__core__/search-threads"]'),
    ).toBeNull();
    fireEvent.click(screen.getByText("Docs"));
    expect(pathname()).toBe(DOCS_PATH);
    fireEvent.click(railButton("Tools"));
    fireEvent.click(screen.getByRole("button", { name: "Plugins…" }));
    expect(isPluginsRoutePath(pathname() ?? "")).toBe(true);
  });

  it("mixes spaces and tools and can hide and restore every item", async () => {
    registerSpacePanels();
    const { store } = renderRail(THREAD_PATH);
    const editor = await openCustomize();
    fireEvent.keyDown(railButton("Docs"), { key: "ArrowLeft", altKey: true });
    expect(railLabels().slice(-4)).toEqual([
      "Docs",
      "Canvas",
      "Skills",
      "Tools",
    ]);
    const order = railLabels();

    for (const name of order)
      fireEvent.click(
        within(editor).getByRole("switch", { name: "Pin " + name }),
      );
    expect(railLabels()).toEqual([]);
    expect(store.get(railItemsAtom)).toEqual(["inbox"]);

    for (const name of order.reverse())
      fireEvent.click(
        within(editor).getByRole("switch", { name: "Pin " + name }),
      );
    expect(railLabels()).toEqual(order);
  });

  it("customizes pins without leaving Settings and restores focus to Tools", async () => {
    renderRail(THREAD_PATH);
    openSettings();
    const editor = await openCustomize();
    fireEvent.click(within(editor).getByRole("switch", { name: "Pin Skills" }));
    expect(railLabels()).toEqual(railLabelsWith(["Docs"]));
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    expect(within(editor).queryByText("New chat")).toBeNull();
    expect(within(editor).queryByText("Search threads")).toBeNull();
    fireEvent.click(within(editor).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByTestId("nav-rail-customize")).toBeNull(),
    );
    expect(document.activeElement).toBe(railButton("Tools"));
  });

  it("wiggles tools and reorders the displayed pinned sequence with keyboard controls", async () => {
    renderRail(THREAD_PATH);
    const editor = await openCustomize();
    expect(railButton("Docs").classList.contains("omnyo-rail-wiggle")).toBe(
      true,
    );
    expect(railButton("Tools").classList.contains("omnyo-rail-wiggle")).toBe(
      true,
    );
    railButton("Docs").focus();
    fireEvent.keyDown(railButton("Docs"), { key: "ArrowRight", altKey: true });
    expect(railLabels()).toEqual(railLabelsWith(["Skills", "Docs"]));
    expect(document.activeElement).toBe(railButton("Docs"));
    fireEvent.click(within(editor).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByTestId("nav-rail-customize")).toBeNull(),
    );
    expect(railLabels()).toEqual(railLabelsWith(["Skills", "Docs"]));
  });

  it("keeps compact pin customization available", async () => {
    renderRail(THREAD_PATH, { isCompactViewport: true });
    const editor = await openCustomize();

    const list = within(editor).getByRole("list", {
      name: "Sidebar navigation",
    });

    fireEvent.click(within(list).getByRole("checkbox", { name: /Skills/u }));
    expect(railLabels()).toEqual(railLabelsWith([]));
    expect(
      within(list)
        .getByRole("checkbox", { name: /Docs/u })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("seeds legacy visibility without retaining dropped host rows", () => {
    renderRail(THREAD_PATH, {
      visibleKeys: [
        "__core__/new-thread",
        "__core__/extensions",
        "garden/docs",
        "__core__/skills",
      ],
    });
    expect(railLabels()).toEqual(railLabelsWith(["Docs", "Skills"]));
  });

  it("turns unknown primary panels into central-action tools and contains badge failures", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      setPluginSlotRegistrations(
        "garden",
        registrationSet({
          navPanels: [
            {
              id: "docs",
              title: "Docs",
              path: "docs",
              icon: "BookOpen",
              component: () => null,
              experimental_railPlacement: "primary",
              experimental_useBadge: () => {
                throw Error("badge boom");
              },
            },
          ],
        }),
      );
      renderRail(THREAD_PATH);
      expect(
        railButton("Docs").closest('[data-testid="nav-rail-destinations"]'),
      ).not.toBeNull();
      fireEvent.click(railButton("Docs"));
      expect(pathname()).toBe(DOCS_PATH);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it("shows a Team attention capsule while keeping informational and Canvas marks off the rail", () => {
    setPluginSlotRegistrations(
      "team-chat",
      registrationSet({
        navPanels: [
          {
            id: "chat",
            title: "Chat",
            path: "chat",
            icon: "MessageSquare",
            component: () => null,
            experimental_useBadge: () => ({ count: 4, tone: "attention" }),
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "garden",
      registrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            path: "docs",
            icon: "BookOpen",
            component: () => null,
            experimental_useBadge: () => ({ count: 48 }),
          },
        ],
      }),
    );
    renderRail(THREAD_PATH);
    expect(
      railButton("Team").querySelector("[data-slot=nav-badge]")?.textContent,
    ).toBe("4");
    expect(
      railButton("Docs").querySelector("[data-slot=nav-badge]"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^All projects/u })).toBeNull();
  });
});

describe("Shared rail context menu", () => {
  it.each(["Team", "Docs", "Tools"])(
    "sizes all icons from %s even with a desktop bridge",
    async (name) => {
      registerSpacePanels();
      const show = vi.fn();

      const { store } = renderRail(THREAD_PATH, {
        teamRole: "owner",
        nativeBridge: { show, navigate: vi.fn(), reportError: vi.fn() },
      });

      fireEvent.contextMenu(railButton(name));
      const slider = await screen.findByRole("slider", { name: "Icon size" });
      expect(show).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Large" }));
      expect(store.get(railIconSizeAtom)).toBe(125);
      fireEvent.change(slider, { target: { value: "91" } });
      expect(store.get(railIconSizeAtom)).toBe(91);
      fireEvent.click(screen.getByRole("button", { name: "Default" }));
      expect(store.get(railIconSizeAtom)).toBe(100);

      if (name === "Team") {
        fireEvent.click(screen.getByRole("menuitem", { name: "View details" }));
        await waitFor(() =>
          expect(pathname()).toBe(
            getPluginDetailRoutePath({ pluginId: "team-chat" }),
          ),
        );
      } else {
        fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
        await waitFor(() => expect(railLabels()).not.toContain(name));
      }
    },
  );
});

describe("Rail plugin lifecycle", () => {
  it("uses the seven installed defaults and keeps Tools available from the title", async () => {
    registerSpacePanels();

    for (const [pluginId, id, title] of [
      ["workspace-github", "github", "GitHub"],
      ["sentry", "sentry", "Sentry"],
      ["chat-topics", "inbox", "Inbox"],
    ])
      setPluginSlotRegistrations(
        pluginId!,
        registrationSet({
          navPanels: [
            {
              id: id!,
              title: title!,
              path: id!,
              icon: "Zap",
              component: () => null,
            },
          ],
        }),
      );
    renderRail(THREAD_PATH, { useDefaultPins: true });
    expect(railLabels()).toEqual([
      "Inbox",
      "Chats",
      "Bots",
      "Team",
      "Tasks",
      "Canvas",
      "GitHub",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /All apps/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Pin Tools" }));
    expect(railLabels().at(-1)).toBe("Tools");
  });
  it("keeps a remembered pinned tile disabled until the live panel registers", () => {
    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    writeLastKnownPluginNavPanelChrome([
      {
        pluginId: "demo",
        id: "board",
        path: "board",
        title: "Demo board",
        icon: "columns",
      },
    ]);
    renderRail(THREAD_PATH, { pinnedKeys: ["demo/board"] });
    const tile = railButton("Demo board");
    expect(tile.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(tile);
    expect(pathname()).toBe(THREAD_PATH);
    act(() => {
      setPluginSlotRegistrations(
        "demo",
        registrationSet({
          navPanels: [
            {
              id: "board",
              title: "Demo board",
              path: "board",
              icon: "columns",
              component: () => null,
            },
          ],
        }),
      );
      markPluginFrontendsSettled();
    });
    expect(railButton("Demo board")).toBe(tile);
    fireEvent.click(tile);
    expect(pathname()).toBe("/plugins/demo/board");
  });
  it("removes a remembered tool when its frontend never registers", () => {
    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();
    writeLastKnownPluginNavPanelChrome([
      {
        pluginId: "ghost",
        id: "board",
        path: "board",
        title: "Ghost board",
        icon: "columns",
      },
    ]);
    renderRail(THREAD_PATH, { pinnedKeys: ["ghost/board"] });
    expect(railButton("Ghost board")).toBeDefined();
    act(() => markPluginFrontendsSettled());
    expect(railLabels()).not.toContain("Ghost board");
  });
  it("keeps every pin in the grid, including previously hidden spaces after restoring them", async () => {
    registerSpacePanels();
    renderRail(THREAD_PATH, {
      hiddenSpaces: ["canvas"],
      pinnedKeys: ["garden/docs", "__core__/skills"],
    });
    expect(railLabels()).toEqual([
      "Chats",
      "Bots",
      "Team",
      "Tasks",
      "Docs",
      "Skills",
      "Tools",
    ]);
    const editor = await openCustomize();
    fireEvent.click(within(editor).getByRole("switch", { name: "Pin Canvas" }));
    expect(railLabels().at(-1)).toBe("Canvas");
  });
});

it("names the selected project in the Tools launcher", async () => {
  renderRail(THREAD_PATH);
  act(() => {
    expect(mocks.railJump?.(1)).toBe(true);
  });
  fireEvent.click(railButton("Tools"));
  expect(await screen.findByRole("combobox")).toBeDefined();
  expect(screen.getByText("Empty", { selector: "span" })).toBeDefined();
});

it("returns each space to its last route and keeps the last app named on Needs you", () => {
  registerSpacePanels();
  renderRail(THREAD_PATH);
  act(() => {
    void mocks.navigate("/plugins/tasks/tasks/my-board?view=board");
  });
  fireEvent.click(railButton("Team"));
  act(() => {
    void mocks.navigate("/plugins/team-chat/chat/c/release");
  });
  fireEvent.click(railButton("Tasks"));
  expect(pathname()).toBe("/plugins/tasks/tasks/my-board");
  fireEvent.click(railButton("Team"));
  expect(pathname()).toBe("/plugins/team-chat/chat/c/release");
  act(() => {
    void mocks.navigate("/needs-you");
  });
  expect(currentRailLabels()).toEqual([]);
  expect(railButton("Team").getAttribute("aria-selected")).toBe("true");
  fireEvent.click(railButton("Tasks"));
  expect(pathname()).toBe("/plugins/tasks/tasks/my-board");
});

it("keeps the active space when a project is selected and opens its canvas", () => {
  registerSpacePanels();
  renderRail("/plugins/tasks/tasks/board?view=board");
  act(() => {
    expect(mocks.railJump?.(1)).toBe(true);
  });
  expect(pathname()).toBe("/plugins/tasks/tasks/board");
  expect(sidebarScopeId()).toBe("proj_empty");
  fireEvent.click(railButton("Canvas"));
  expect(pathname()).toBe("/plugins/canvas/p/proj_empty");
  act(() => {
    expect(mocks.railJump?.(0)).toBe(true);
  });
  expect(pathname()).toBe("/plugins/canvas/p/proj_one");
  expect(sidebarScopeId()).toBe("proj_one");
});

it("scopes the Chats badge to the selected project and turns red when failures exist", () => {
  const project = CATALOG.projects[0]!;
  const original = project.threads;
  project.threads = [
    makeThreadListEntry({
      id: "thr_failed",
      projectId: project.id,
      work: makeThreadWorkSummary({
        primary: {
          label: "failed",
          reason: { code: "failure", text: "Failed" },
        },
      }),
    }),
  ];

  try {
    renderRail("/");
    expect(
      railButton("Chats").querySelector("[data-slot=nav-badge]")?.textContent,
    ).toBe("1");
    expect(
      railButton("Chats")
        .querySelector("[data-slot=nav-badge]")
        ?.getAttribute("data-tone"),
    ).toBe("failed");

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(
      railButton("Chats").querySelector("[data-slot=nav-badge]"),
    ).toBeNull();

    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(
      railButton("Chats").querySelector("[data-slot=nav-badge]")?.textContent,
    ).toBe("1");
    expect(
      railButton("Chats")
        .querySelector("[data-slot=nav-badge]")
        ?.getAttribute("data-tone"),
    ).toBe("failed");
  } finally {
    project.threads = original;
  }
});

it("leaves the waiting count to Omnyo's own list while that list shows", () => {
  const project = CATALOG.projects[0]!;
  const original = project.threads;
  project.threads = [
    makeThreadListEntry({
      id: "thr_waiting",
      projectId: project.id,
      work: makeThreadWorkSummary({
        primary: {
          label: "needs-you",
          reason: { code: "question", text: "Asks a question" },
        },
      }),
    }),
  ];

  const chatsBadge = () =>
    railButton("Chats").querySelector("[data-slot=nav-badge]");

  try {
    renderRail("/", { isChatListShown: true });
    expect(chatsBadge()).toBeNull();
    expect(railButton("Chats").getAttribute("aria-label")).toBe("Chats");
    cleanup();

    renderRail("/", { isChatListShown: false });
    expect(chatsBadge()?.textContent).toBe("1");
  } finally {
    project.threads = original;
  }
});

describe("Rail account card and hover outline", () => {
  it("keeps running activity in the chat list", () => {
    renderRail("/");
    expect(screen.queryByTestId("rail-running-indicator")).toBeNull();
  });

  it("opens the Account card with deduplicated footer items, theme submenu, mobile and report-a-bug", async () => {
    const customSpy = vi.fn();
    const reportBugSpy = vi.fn();
    setPluginSlotRegistrations(
      "custom-footer",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "custom",
            title: "Custom tool",
            icon: "Sparkles",
            run: customSpy,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "omnyo--report-bug",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "report-bug",
            title: "Report a bug",
            icon: "Bug",
            run: reportBugSpy,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "omnyo--account-usage",
      registrationSet({
        sidebarFooterCards: [
          {
            id: "usage",
            component: ({ experimental_placement }) => (
              <span>{`Usage slot: ${experimental_placement ?? "none"}`}</span>
            ),
          },
        ],
      }),
    );

    renderRail("/");
    expect(railButton("View updates")).toBeDefined();
    const accountBtn = screen.getByTestId("rail-account-button");
    expect(screen.queryByTestId("rail-account-dot")).toBeNull();
    expect(screen.getByTestId("sidebar-footer-bar").textContent).toContain(
      "Usage slot: footer",
    );

    fireEvent.click(accountBtn);
    const card = await screen.findByTestId("account-card");
    expect(card.textContent).toContain("Connected");
    expect(card.textContent).not.toContain("Usage slot");
    expect(card.textContent).toContain("Server update available");
    expect(
      within(card).getAllByRole("button", { name: "Custom tool" }),
    ).toHaveLength(1);
    expect(
      within(card).getAllByRole("button", { name: "Mobile app" }),
    ).toHaveLength(1);
    expect(
      within(card).getAllByRole("button", { name: "Report a bug" }),
    ).toHaveLength(1);

    fireEvent.click(within(card).getByRole("button", { name: /Theme/u }));
    expect(
      within(card).getByRole("menuitemradio", { name: "Dark" }),
    ).toBeDefined();

    fireEvent.click(within(card).getByRole("button", { name: "Report a bug" }));
    expect(reportBugSpy).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "uses only the existing Updates button for a service restart (other updates: %s)",
    (otherUpdates) => {
      mocks.appUpdateAvailable = otherUpdates;
      mocks.serviceRestarts = [makeServiceRestart()];
      renderRail("/", { teamRole: "owner" });
      const bar = screen.getByTestId("sidebar-footer-bar");
      const footer = within(bar);

      const updates = footer.getByRole("button", {
        name: /Update requires restart on Mac Pro/,
      });

      expect(updates.closest(".sidebar-tray")).toBe(bar);
      expect(footer.queryAllByRole("button", { name: /updates?/i })).toEqual([
        updates,
      ]);
      expect(footer.queryByRole("link")).toBeNull();
      expect(
        updates
          .querySelector('[data-slot="nav-badge"]')
          ?.getAttribute("data-tone"),
      ).toBe("attention");
      expect(
        footer
          .getByTestId("rail-machines-button")
          .querySelector('[data-slot="nav-badge"]'),
      ).toBeNull();
      fireEvent.click(updates);
      expect(pathname()).toBe("/settings/updates");
      expect(mocks.acknowledgeMachines).not.toHaveBeenCalled();
    },
  );

  it("shows a queued restart on the same button without an action dot", () => {
    mocks.appUpdateAvailable = false;
    mocks.serviceRestarts = [makeServiceRestart("Mac Pro", true)];
    renderRail("/", { teamRole: "owner" });

    const button = screen.getByRole("button", {
      name: /Restart queued on Mac Pro/,
    });

    expect(button.querySelector('[data-slot="nav-badge"]')).toBeNull();
  });

  it("counts Macs that need action separately from queued restarts", () => {
    mocks.serviceRestarts = [
      makeServiceRestart("Mac Pro", true),
      makeServiceRestart("MacBook"),
      makeServiceRestart("Studio"),
    ];
    renderRail("/", { teamRole: "owner" });
    expect(
      screen.getByRole("button", { name: /Update requires restart on 2 Macs/ }),
    ).toBeDefined();
  });

  it("puts the Machines button after the avatar and opens Settings → Machines from it", async () => {
    mocks.machineAttentionLabel = "Machines offline";
    renderRail("/");

    const foot = screen.getByTestId("sidebar-footer-bar");

    const machines = within(foot).getByRole("button", {
      name: "Machines offline",
    });

    const account = within(foot).getByTestId("rail-account-button");
    expect(
      account.compareDocumentPosition(machines) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      machines
        .querySelector("[data-slot=nav-badge]")
        ?.getAttribute("data-tone"),
    ).toBe("neutral");

    fireEvent.click(account);
    const card = await screen.findByTestId("account-card");
    expect(card.textContent).not.toContain("Machines offline");

    fireEvent.click(machines);
    expect(mocks.acknowledgeMachines).toHaveBeenCalledTimes(1);
    expect(pathname()).toBe("/settings/machines");
  });

  it.each(["member", "admin"] as const)(
    "keeps update notices without restricted actions for a %s",
    async (teamRole) => {
      mocks.serviceRestarts = [makeServiceRestart()];
      renderRail("/", { teamRole });
      expect(
        screen.queryByRole("button", { name: /restart on Mac Pro/i }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "View updates" })).toBeNull();
      expect(
        screen.getByTestId("rail-account-dot").getAttribute("data-tone"),
      ).toBe("notice");
      fireEvent.click(screen.getByTestId("rail-account-button"));
      const card = await screen.findByTestId("account-card");
      expect(
        within(card).getByText("Server update available").closest("button"),
      ).toBeNull();
    },
  );

  it("shows a red avatar dot and connection error when disconnected", async () => {
    mocks.connectionProblem = { label: "Reconnecting…" };
    renderRail("/");
    expect(
      screen.getByTestId("rail-account-dot").getAttribute("data-tone"),
    ).toBe("connection-lost");
    fireEvent.click(screen.getByTestId("rail-account-button"));
    const card = await screen.findByTestId("account-card");
    expect(card.textContent).toContain("Reconnecting…");
  });

  it("outlines panes on hover and shows 'open in pane N' for inactive panes", () => {
    registerSpacePanels();

    const layout: SplitLayout = {
      version: 3,
      root: {
        type: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        children: [
          createPaneNode("pane_0", {
            kind: "thread",
            projectId: "proj_one",
            threadId: "thr_0",
          }),
          createPaneNode("pane_1", {
            kind: "plugin-panel",
            pluginId: "team-chat",
            panelPath: "chat",
            subPath: "",
          }),
        ],
      },
      focusedPaneId: "pane_0",
    };

    const { store } = renderRail(THREAD_PATH, { splitLayout: layout });
    const teamTile = railButton("Team");
    expect(teamTile.getAttribute("aria-label")).toBe("Team · open in pane 2");
    expect(teamTile.hasAttribute("data-open-elsewhere")).toBe(true);

    fireEvent.pointerEnter(teamTile);
    expect(store.get(hoveredRailSpaceAtom)).toBe("team");
    fireEvent.pointerLeave(teamTile);
    expect(store.get(hoveredRailSpaceAtom)).toBeNull();
  });
});

function splitFixture(count = 1): SplitLayout {
  const panes: PaneNode[] = Array.from({ length: count }, (_, index) =>
    createPaneNode(`pane_${index}`, {
      kind: "thread",
      projectId: "proj_one",
      threadId: `thr_${index}`,
    }),
  );

  return {
    version: 3,
    root:
      panes.length === 1
        ? panes[0]!
        : {
            type: "split",
            dir: "row",
            sizes: panes.map(() => 1 / count),
            children: panes,
          },
    focusedPaneId: "pane_0",
  };
}

describe("space Open beside", () => {
  it.each([
    {
      space: "Team",
      route: "/plugins/team-chat/chat/c/release",
      content: {
        kind: "plugin-panel",
        pluginId: "team-chat",
        panelPath: "chat",
        subPath: "c/release",
      },
    },
    {
      space: "Tasks",
      route: "/plugins/tasks/tasks/project_1%3Fview%3Dboard",
      content: {
        kind: "plugin-panel",
        pluginId: "tasks",
        panelPath: "tasks",
        subPath: "project_1%3Fview%3Dboard",
      },
    },
    {
      space: "Canvas",
      route: "/plugins/canvas/p/proj_one/v/view_release",
      content: {
        kind: "plugin-panel",
        pluginId: "canvas",
        panelPath: "p",
        subPath: "proj_one/v/view_release",
      },
    },
  ])(
    "meta-clicks $space into a pane with its remembered subPath",
    ({ space, route, content }) => {
      registerSpacePanels();
      const { store } = renderRail(route, { splitLayout: splitFixture() });
      fireEvent.click(railButton(space), { metaKey: true });
      const layout = store.get(splitLayoutAtom)!;
      expect(listPanes(layout.root)).toHaveLength(2);

      const focusedPane = listPanes(layout.root).find(
        (pane) => pane.paneId === layout.focusedPaneId,
      );

      expect(focusedPane ? getActiveContent(focusedPane) : undefined).toEqual(
        content,
      );
    },
  );
  it("opens a new-chat pane from Chats and keeps the menu available", () => {
    const { store } = renderRail(THREAD_PATH, { splitLayout: splitFixture() });
    fireEvent.contextMenu(railButton("Chats"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open beside" }));
    expect(
      listPanes(store.get(splitLayoutAtom)!.root).map(getActiveContent),
    ).toContainEqual({ kind: "new-thread" });
  });
  it("uses the remembered route as the space drag payload", () => {
    registerSpacePanels();

    const { store } = renderRail("/plugins/team-chat/chat/c/release", {
      splitLayout: splitFixture(),
    });

    fireEvent.pointerDown(railButton("Team"), {
      button: 0,
      clientX: 20,
      clientY: 80,
    });
    const drag = mocks.beginSplitDrag.mock.calls[0]?.[0];
    expect(drag).toBeDefined();
    expect(drag?.ghostLabel).toBe("Team");
    act(() => {
      drag!.onDrop({ paneId: "pane_0", zone: "right" });
    });
    expect(
      listPanes(store.get(splitLayoutAtom)!.root).map(getActiveContent),
    ).toContainEqual({
      kind: "plugin-panel",
      pluginId: "team-chat",
      panelPath: "chat",
      subPath: "c/release",
    });
  });
  it("labels capacity replacement and replaces the focused pane at eight", () => {
    registerSpacePanels();

    const { store } = renderRail("/plugins/team-chat/chat/c/release", {
      splitLayout: splitFixture(8),
    });

    fireEvent.contextMenu(railButton("Team"));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Replace this chat" }),
    );
    const layout = store.get(splitLayoutAtom)!;
    expect(listPanes(layout.root)).toHaveLength(8);

    const focusedPane = listPanes(layout.root).find(
      (pane) => pane.paneId === layout.focusedPaneId,
    );

    expect(focusedPane ? getActiveContent(focusedPane) : undefined).toEqual({
      kind: "plugin-panel",
      pluginId: "team-chat",
      panelPath: "chat",
      subPath: "c/release",
    });
  });
  it("keeps the compact tile a navigation target without exposing a split action", () => {
    registerSpacePanels();

    const { store } = renderRail("/plugins/team-chat/chat/c/release", {
      splitLayout: splitFixture(),
      isCompactViewport: true,
    });

    fireEvent.click(railButton("Team"), { metaKey: true });
    expect(listPanes(store.get(splitLayoutAtom)!.root)).toHaveLength(1);
    fireEvent.pointerDown(railButton("Team"), { button: 0 });
    expect(mocks.beginSplitDrag).not.toHaveBeenCalled();
  });

  it("opens context menus for the Tools launcher and navigation rail background", async () => {
    renderRail("/");

    const toolsButton = screen.getByRole("button", { name: /^Tools/ });
    fireEvent.contextMenu(toolsButton, { button: 2 });

    const toolsMenu = await screen.findByRole("menu", {
      name: "Tools launcher options",
    });

    expect(toolsMenu.textContent).toContain("Open tools");
    expect(toolsMenu.querySelector('[data-icon="Wrench"]')).not.toBeNull();
    expect(toolsMenu.textContent).toContain("Plugins…");
    expect(toolsMenu.textContent).toContain("Customize apps");

    fireEvent.keyDown(toolsMenu, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("menu", { name: "Tools launcher options" }),
      ).toBeNull(),
    );

    const railNav = screen.getByRole("navigation", {
      name: "Primary navigation",
    });

    fireEvent.contextMenu(railNav, { button: 2 });

    const railMenu = await screen.findByRole("menu", {
      name: "App strip options",
    });

    expect(railMenu.textContent).toContain("New chat");
    expect(railMenu.textContent).toContain("Customize apps");
    expect(railMenu.textContent).toContain("Plugins");
  });

  it("shows a horizontal app strip and one Tools launcher in the drawer", async () => {
    registerSpacePanels();
    renderRail("/", { isCompactViewport: true });
    expect(
      screen
        .getByRole("tablist", { name: "Apps" })
        .getAttribute("aria-orientation"),
    ).toBe("horizontal");
    const tray = screen.getByTestId("nav-rail-destinations");
    expect(within(tray).getAllByRole("button", { name: "Tools" })).toEqual([
      railButton("Tools"),
    ]);
    fireEvent.click(railButton("Tools"));
    const tools = await screen.findByRole("grid", { name: "Tools" });
    expect(within(tools).getByText("Docs")).toBeDefined();
  });
});

function mockRailSlotRects() {
  const slots = Array.from(
    document.querySelectorAll<HTMLElement>("[data-rail-slot]"),
  );

  const originals = slots.map((slot) => ({
    slot,
    descriptor: Object.getOwnPropertyDescriptor(slot, "getBoundingClientRect"),
  }));

  slots.forEach((slot, index) => {
    const left = index * 40;
    Object.defineProperty(slot, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        ({
          left,
          right: left + 36,
          top: 0,
          bottom: 36,
          width: 36,
          height: 36,
          x: left,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    });
  });

  return () => {
    for (const { slot, descriptor } of originals) {
      if (descriptor)
        Object.defineProperty(slot, "getBoundingClientRect", descriptor);
      else
        delete (slot as { getBoundingClientRect?: unknown })
          .getBoundingClientRect;
    }
  };
}

function finishFakeTimers() {
  act(() => {
    vi.advanceTimersByTime(400);
  });
  vi.useRealTimers();
}

describe("Hold-to-reorder and reset order", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("navigates on quick click without starting a drag", () => {
    registerSpacePanels();
    vi.useFakeTimers();

    try {
      renderRail(THREAD_PATH);
      const restoreRects = mockRailSlotRects();

      try {
        const team = railButton("Team");
        fireEvent.mouseDown(team, { button: 0, clientX: 90, clientY: 16 });
        act(() => {
          vi.advanceTimersByTime(100);
        });
        expect(
          document
            .querySelector('[data-rail-slot="team"]')
            ?.hasAttribute("data-dragging"),
        ).toBe(false);
        fireEvent.mouseUp(document, { clientX: 90, clientY: 16 });
        fireEvent.click(team);
        expect(pathname()).toBe(spaceRoots.Team);
      } finally {
        restoreRects();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("reorders after a 200ms hold, suppresses split drag and drop click, and hides tooltips", () => {
    registerSpacePanels();
    vi.useFakeTimers();

    try {
      const { store } = renderRail(THREAD_PATH);
      const restoreRects = mockRailSlotRects();

      try {
        const bots = railButton("Bots");
        fireEvent.pointerDown(bots, { button: 0, clientX: 56, clientY: 16 });
        fireEvent.mouseDown(bots, { button: 0, clientX: 56, clientY: 16 });
        act(() => {
          vi.advanceTimersByTime(200);
        });

        const slot = document.querySelector('[data-rail-slot="bots"]');
        expect(slot?.getAttribute("data-dragging")).toBe("true");
        expect(screen.queryByRole("tooltip")).toBeNull();

        const splitConfig = mocks.beginSplitDrag.mock.calls[0]?.[0];
        expect(splitConfig?.shouldEngage(400, 16)).toBe(false);

        fireEvent.mouseMove(document, { clientX: 136, clientY: 16 });
        fireEvent.mouseUp(document, { clientX: 136, clientY: 16 });
        fireEvent.click(bots);

        expect(pathname()).toBe(THREAD_PATH);
        expect(railLabels()).toEqual([
          "Chats",
          "Team",
          "Tasks",
          "Bots",
          "Canvas",
          "Docs",
          "Skills",
          "Tools",
        ]);
        expect(store.get(railItemsAtom)).toEqual([
          "inbox",
          "agents",
          "team",
          "work",
          "bots",
          "canvas",
          "garden/docs",
          "__core__/skills",
          "tools",
        ]);
      } finally {
        restoreRects();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("aborts hold-reorder on early movement past tolerance so split drag still engages", () => {
    registerSpacePanels();
    vi.useFakeTimers();

    try {
      renderRail(THREAD_PATH);
      const restoreRects = mockRailSlotRects();

      try {
        const bots = railButton("Bots");
        fireEvent.pointerDown(bots, { button: 0, clientX: 56, clientY: 16 });
        fireEvent.mouseDown(bots, { button: 0, clientX: 56, clientY: 16 });
        fireEvent.mouseMove(document, { clientX: 66, clientY: 16 });
        act(() => {
          vi.advanceTimersByTime(250);
        });

        expect(
          document
            .querySelector('[data-rail-slot="bots"]')
            ?.hasAttribute("data-dragging"),
        ).toBe(false);
        const splitConfig = mocks.beginSplitDrag.mock.calls[0]?.[0];
        expect(splitConfig?.shouldEngage(400, 16)).toBe(true);
        fireEvent.mouseUp(document, { clientX: 66, clientY: 16 });
      } finally {
        restoreRects();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("cancels an active hold drag on Escape without changing order", () => {
    registerSpacePanels();
    vi.useFakeTimers();

    try {
      const { store } = renderRail(THREAD_PATH);
      const restoreRects = mockRailSlotRects();

      try {
        const initialLabels = railLabels();
        const bots = railButton("Bots");
        fireEvent.mouseDown(bots, { button: 0, clientX: 56, clientY: 16 });
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(
          document
            .querySelector('[data-rail-slot="bots"]')
            ?.getAttribute("data-dragging"),
        ).toBe("true");
        fireEvent.mouseMove(document, { clientX: 136, clientY: 16 });
        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        fireEvent.mouseUp(document, { clientX: 136, clientY: 16 });
        expect(railLabels()).toEqual(initialLabels);
        expect(store.get(railItemsAtom)).toBeNull();
      } finally {
        restoreRects();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("ignores modifier and secondary mouse buttons for hold-reorder", () => {
    registerSpacePanels();
    vi.useFakeTimers();

    try {
      renderRail(THREAD_PATH);
      const restoreRects = mockRailSlotRects();

      try {
        const bots = railButton("Bots");

        for (const init of [
          { button: 2, clientX: 56, clientY: 16 },
          { button: 0, ctrlKey: true, clientX: 56, clientY: 16 },
          { button: 0, metaKey: true, clientX: 56, clientY: 16 },
        ]) {
          fireEvent.mouseDown(bots, init);
          act(() => {
            vi.advanceTimersByTime(250);
          });
          expect(
            document
              .querySelector('[data-rail-slot="bots"]')
              ?.hasAttribute("data-dragging"),
          ).toBe(false);
          fireEvent.mouseUp(document, { clientX: 56, clientY: 16 });
        }
      } finally {
        restoreRects();
      }
    } finally {
      finishFakeTimers();
    }
  });

  it("reorders directly on the desktop strip with Alt+Arrow keys", () => {
    registerSpacePanels();
    const { store } = renderRail(THREAD_PATH);
    fireEvent.keyDown(railButton("Docs"), { key: "ArrowLeft", altKey: true });
    expect(railLabels()).toEqual([
      "Chats",
      "Bots",
      "Team",
      "Tasks",
      "Docs",
      "Canvas",
      "Skills",
      "Tools",
    ]);
    expect(store.get(railItemsAtom)).toEqual([
      "inbox",
      "agents",
      "bots",
      "team",
      "work",
      "garden/docs",
      "canvas",
      "__core__/skills",
      "tools",
    ]);
  });

  it.each(["Team", "Docs", "Tools", "background"] as const)(
    "resets order from the %s context menu and disables when already default",
    async (target) => {
      registerSpacePanels();
      const { store } = renderRail(THREAD_PATH);

      const openMenu = async () => {
        if (target === "background") {
          fireEvent.contextMenu(
            screen.getByRole("navigation", { name: "Primary navigation" }),
            { button: 2 },
          );
        } else {
          fireEvent.contextMenu(railButton(target), { button: 2 });
        }

        return screen.findByRole("menuitem", {
          name: "Reset to default order",
        });
      };

      const disabledItem = await openMenu();
      expect(disabledItem.hasAttribute("data-disabled")).toBe(true);
      fireEvent.keyDown(disabledItem, { key: "Escape" });

      fireEvent.keyDown(railButton("Docs"), { key: "ArrowLeft", altKey: true });
      expect(store.get(railItemsAtom)).not.toBeNull();

      const enabledItem = await openMenu();
      expect(enabledItem.hasAttribute("data-disabled")).toBe(false);
      fireEvent.click(enabledItem);

      await waitFor(() => {
        expect(railLabels()).toEqual([
          "Chats",
          "Bots",
          "Team",
          "Tasks",
          "Canvas",
          "Docs",
          "Skills",
          "Tools",
        ]);
      });
      expect(store.get(railItemsAtom)).toBeNull();
    },
  );

  it("preserves custom pins and unpinned spaces when resetting order", async () => {
    registerSpacePanels();
    setPluginSlotRegistrations(
      "extra-zeta",
      registrationSet({
        navPanels: [
          {
            id: "zeta",
            title: "Zeta",
            path: "zeta",
            icon: "Zap",
            component: () => null,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "extra-alpha",
      registrationSet({
        navPanels: [
          {
            id: "alpha",
            title: "Alpha",
            path: "alpha",
            icon: "Zap",
            component: () => null,
          },
        ],
      }),
    );

    const { store } = renderRail(THREAD_PATH);
    act(() => {
      store.set(railItemsAtom, [
        "tools",
        "extra-zeta/zeta",
        "team",
        "__core__/skills",
        "extra-alpha/alpha",
        "agents",
        "garden/docs",
      ]);
    });

    expect(railLabels()).toEqual([
      "Tools",
      "Zeta",
      "Team",
      "Skills",
      "Alpha",
      "Chats",
      "Docs",
    ]);

    fireEvent.contextMenu(railButton("Team"), { button: 2 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Reset to default order" }),
    );

    await waitFor(() => {
      expect(railLabels()).toEqual([
        "Chats",
        "Team",
        "Docs",
        "Skills",
        "Alpha",
        "Zeta",
        "Tools",
      ]);
    });
    expect(store.get(railItemsAtom)).toEqual([
      "agents",
      "team",
      "garden/docs",
      "__core__/skills",
      "extra-alpha/alpha",
      "extra-zeta/zeta",
      "tools",
    ]);
  });

  it("hides Reset to default order for chat-only members and launcher popover rows", async () => {
    registerSpacePanels();
    renderRail("/plugins/team-chat/chat", { teamRole: "member" });
    fireEvent.contextMenu(railButton("Team"), { button: 2 });
    await screen.findByRole("menu", { name: "Team panel options" });
    expect(
      screen.queryByRole("menuitem", { name: "Reset to default order" }),
    ).toBeNull();
    cleanup();

    renderRail(THREAD_PATH, { pinnedKeys: [] });
    fireEvent.click(railButton("Tools"));
    const docsRow = await screen.findByText("Docs");
    fireEvent.contextMenu(docsRow, { button: 2 });
    await screen.findByRole("menu", { name: "Docs options" });
    expect(
      screen.queryByRole("menuitem", { name: "Reset to default order" }),
    ).toBeNull();
  });
});
