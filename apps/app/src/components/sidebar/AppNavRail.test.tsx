// @vitest-environment jsdom
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import {
  createPaneNode,
  getActiveContent,
  listPanes,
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
import { appToast } from "@/components/ui/app-toast";
import { createStore, Provider } from "jotai";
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
  useSidebar,
} from "@/components/ui/sidebar";
import { AppLayoutSidebar } from "@/components/layout/AppLayoutSidebar";
import {
  pluginNavPanelOrderAtom,
  pluginNavVisiblePanelKeysAtom,
  railPinnedToolsAtom,
  railHiddenSpacesAtom,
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
  NavRailNewThreadButton,
  NavRailSettingsButton,
} from "./AppNavRail";
import { SidebarVisibilityCustomize } from "./SidebarVisibilityControls";
import { SidebarNavigationModelProvider } from "./SidebarNavigationModel";
import { useSidebarScopeFollowsLocation } from "./sidebarScope";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  beginSplitDrag: vi.fn<(options: SplitDragStart) => void>(),
  railJump: (_index: number): boolean => false,
  spaceOpen: (_index: number): boolean => false,
  onNavigate: vi.fn(),
  onNewChat: vi.fn(),
  navigate: (() => {}) as NavigateFunction,
  openCreateDialog: vi.fn(),
  openCreateDialogForLocalFolder: vi.fn((_path: string) => true),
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

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    isAvailable: true,
    isCreating: false,
    openCreateDialog: mocks.openCreateDialog,
    openCreateDialogForLocalFolder: mocks.openCreateDialogForLocalFolder,
  }),
}));

vi.mock("@/components/sidebar/AppSidebar", () => ({
  AppSidebar: ({
    renderRail,
    railFooter,
  }: {
    railFooter: ReactNode;
    renderRail: (customize: {
      isOpen: boolean;
      onOpenChange: () => void;
    }) => ReactNode;
  }) => (
    <>
      {renderRail({ isOpen: false, onOpenChange: () => {} })}
      {railFooter}
    </>
  ),
}));

vi.mock("@/components/settings/SettingsSidebar", () => ({
  SettingsSidebar: () => null,
}));

vi.mock("@/components/tools/ResourceSidebar", () => ({
  ResourceSidebar: () => null,
}));

vi.mock("@/hooks/useUpdateInventory", () => ({
  useUpdateInventory: () => ({
    appUpdateAvailable: true,
    desktopUpdateReady: false,
    machines: [],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
  useUiPreferences: () => ({ data: undefined, errorUpdateCount: 0 }),
}));

vi.mock("@/hooks/useMachineAttention", () => ({
  useMachineAttention: () => ({ label: null }),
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

const resizeObservers: ControlledResizeObserver[] = [];

class ControlledResizeObserver {
  readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeObservers.push(this);
  }

  observe() {}

  unobserve() {}

  disconnect() {}
}

function resizeRail(
  element: HTMLElement,
  metrics: { clientHeight?: number; scrollHeight?: number; scrollTop?: number },
) {
  for (const [key, value] of Object.entries(metrics)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }

  act(() => {
    for (const observer of [...resizeObservers]) {
      observer.callback([], observer);
    }
  });
}

const THREAD_PATH = getThreadRoutePath({
  projectId: "proj_one",
  threadId: "thr_one",
});

const PROJECT_TILES = ["One", "Empty", "Personal", "Add project"];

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

const AUTOMATIONS_PLUGIN_PANEL_PATH = "automations";

function RailHarness({ useLayout = false }: { useLayout?: boolean }) {
  const closeMobileSidebar = useCloseMobileSidebar();
  const { isCompactViewport, open, openMobile } = useSidebar();
  const location = useLocation();
  const isSettings = location.pathname.startsWith(SETTINGS_ROUTE_PATH);
  const { appRoutePath, settingsRoutePath } = useAppSettingsRouteMemory();
  const settingsToggleRoutePath = isSettings ? appRoutePath : settingsRoutePath;
  const isAppMode = !isSettings && !isPluginsRoutePath(location.pathname);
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
            isAppMode={isAppMode}
            customize={{ isOpen: isCustomizing, onOpenChange: setCustomizing }}
          />
          <NavRailSettingsButton
            isSettingsActive={isSettings}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
        </>
      )}
      <NavRailNewThreadButton />
      <output data-testid="pathname">{location.pathname}</output>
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
    useLayout?: boolean;
    splitLayout?: SplitLayout;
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
      hasExecutionHost: true,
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
                  <RailHarness useLayout={options.useLayout} />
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
      '[data-testid="app-nav-rail"] button, button[aria-label="Settings"]',
    ),
  ).find(
    (candidate) =>
      candidate.getAttribute("aria-label")?.split(" · ")[0] === name ||
      candidate.getAttribute("aria-label")?.startsWith(`${name},`),
  );

  if (!button) throw new Error(`Expected a rail button named ${name}`);

  return button;
}

function railLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] button, button[aria-label="Settings"]',
    ),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0] ?? null,
  );
}

function currentRailLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] button[aria-current], button[aria-label="Settings"][aria-current="page"]',
    ),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0] ?? null,
  );
}

function openProjectLabels(): (string | null)[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="app-nav-rail"] button[data-rail-scope-target][aria-current]',
    ),
    (button) => button.getAttribute("aria-label")?.split(" · ")[0] ?? null,
  );
}

function railLabelsWith(destinations: string[]): string[] {
  return ["Agents", ...PROJECT_TILES, ...destinations, "Tools", "Settings"];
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
  resizeObservers.length = 0;
  resetPluginFrontendBootStateForTest();
  resetPluginSlotStoreForTest();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("AppNavRail", () => {
  it("hosts the Task Manager plugin card alongside the desktop rail tools", () => {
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

    const taskManager = within(destinations).getByRole("button", {
      name: "Task Manager",
    });

    expect(
      taskManager.closest('[data-footer-region="sidebar"]'),
    ).not.toBeNull();
  });

  it("opens Add project with a folder dropped anywhere on the rail", async () => {
    vi.stubGlobal("omnyoDesktop", {
      platform: "macos",
      resolveNativeFiles: async () => [
        { kind: "directory", path: "/Users/me/projects/dropped" },
      ],
    });
    renderRail("/");
    const rail = screen.getByTestId("app-nav-rail");

    const dataTransfer = {
      types: ["Files"],
      files: [new File([""], "dropped")],
      dropEffect: "none",
    };

    expect(fireEvent.dragOver(rail, { dataTransfer })).toBe(false);
    expect(rail.hasAttribute("data-file-drop-active")).toBe(true);
    fireEvent.drop(railButton("Agents"), { dataTransfer });

    await waitFor(() =>
      expect(mocks.openCreateDialogForLocalFolder).toHaveBeenCalledWith(
        "/Users/me/projects/dropped",
      ),
    );
    expect(mocks.openCreateDialog).not.toHaveBeenCalled();
    expect(rail.hasAttribute("data-file-drop-active")).toBe(false);
  });

  it("asks for a folder when files are dropped on the rail", async () => {
    vi.stubGlobal("omnyoDesktop", {
      platform: "macos",
      resolveNativeFiles: async () => [
        { kind: "file", path: "/Users/me/notes.txt" },
      ],
    });
    const toastError = vi.spyOn(appToast, "error");
    renderRail("/");

    fireEvent.drop(screen.getByTestId("app-nav-rail"), {
      dataTransfer: { types: ["Files"], files: [new File(["x"], "notes.txt")] },
    });

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Drop a folder to add it as a project.",
      ),
    );
    toastError.mockRestore();
    expect(mocks.openCreateDialogForLocalFolder).not.toHaveBeenCalled();
  });

  it("jumps through rendered projects using the same open action and never closes one", () => {
    renderRail(THREAD_PATH);

    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(pathname()).toBe("/");
    act(() => {
      expect(mocks.railJump?.(1)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(pathname()).toBe("/");
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["One"]);
    expect(pathname()).toBe(THREAD_PATH);
    act(() => {
      expect(mocks.railJump?.(2)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["Personal"]);
    act(() => {
      expect(mocks.railJump?.(3)).toBe(false);
    });
    expect(mocks.onNewChat).not.toHaveBeenCalled();
  });

  it("uses rendered rail order after hiding a project", () => {
    renderRail(THREAD_PATH);
    fireEvent.contextMenu(railButton("One"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide from rail" }));

    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["Empty"]);
  });

  it("returns from settings and opens the list through a numbered project", () => {
    renderRail(SETTINGS_ROUTE_PATH);
    act(() => {
      expect(mocks.railJump?.(0)).toBe(true);
    });
    expect(openProjectLabels()).toEqual(["One"]);
    expect(threadListShowing()).toBe("true");
    expect(pathname()).toBe("/");
  });

  it.each([{ isCompactViewport: true }, { isCompactViewport: false }])(
    "keeps live account usage out of the rail ($isCompactViewport)",
    ({ isCompactViewport }) => {
      setPluginSlotRegistrations(
        "omnyo--account-usage",
        registrationSet({
          sidebarFooterCards: [
            {
              id: "usage",
              component: () => (
                <span role="img" aria-label="Claude work 75% remaining" />
              ),
            },
          ],
        }),
      );
      renderRail(THREAD_PATH, { isCompactViewport });
      expect(
        within(rail()).queryByRole("img", {
          name: "Claude work 75% remaining",
        }),
      ).toBeNull();
      expect(railButton("Settings")).toBeDefined();
      expect(pathname()).toBe(THREAD_PATH);
    },
  );

  it("opens projects from their tiles, keeps one open on re-click and shows all projects from Agents", () => {
    renderRail(THREAD_PATH);
    expect(railButton("Agents").getAttribute("aria-current")).toBe("page");

    fireEvent.click(railButton("Empty"));
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(
      JSON.parse(window.localStorage.getItem("omnyo.sidebar.scope") ?? ""),
    ).toEqual({ kind: "project", projectId: "proj_empty" });
    expect(pathname()).toBe("/");
    expect(railButton("Agents").hasAttribute("aria-current")).toBe(false);
    expect(railButton("Empty").getAttribute("aria-current")).toBe("page");

    fireEvent.click(railButton("Empty"));
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(pathname()).toBe("/");

    fireEvent.click(railButton("One"));
    expect(openProjectLabels()).toEqual(["One"]);
    expect(pathname()).toBe(THREAD_PATH);

    fireEvent.click(railButton("Agents"));
    expect(openProjectLabels()).toEqual([]);
    expect(
      JSON.parse(window.localStorage.getItem("omnyo.sidebar.scope") ?? ""),
    ).toEqual({ kind: "inbox" });
    expect(pathname()).toBe(THREAD_PATH);
    expect(railButton("Agents").getAttribute("aria-current")).toBe("page");
  });

  it("opens a project at the last chat opened in it, not at another project's chat", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Empty"));
    expect(pathname()).toBe("/");

    fireEvent.click(railButton("Settings"));
    fireEvent.click(railButton("One"));
    expect(pathname()).toBe(THREAD_PATH);

    fireEvent.click(railButton("Settings"));
    fireEvent.click(railButton("Empty"));
    expect(pathname()).toBe("/");
    expect(openProjectLabels()).toEqual(["Empty"]);
  });

  it("keeps the list open when the selected tile is clicked again", () => {
    renderRail(THREAD_PATH);
    expect(threadListShowing()).toBe("true");

    fireEvent.click(railButton("Agents"));
    fireEvent.click(railButton("Agents"));
    expect(threadListShowing()).toBe("true");
    expect(openProjectLabels()).toEqual([]);
    expect(pathname()).toBe(THREAD_PATH);
  });

  it("returns the selected tile to the chat from a plugin panel without hiding the list", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Docs"));
    fireEvent.click(railButton("Agents"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(threadListShowing()).toBe("true");
  });

  it("keeps the compact drawer open when the selected tile is tapped again", () => {
    vi.useFakeTimers();
    renderRail(THREAD_PATH, { isCompactViewport: true, useLayout: true });
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));
    expect(threadListShowing()).toBe("true");

    fireEvent.click(railButton("Agents"));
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
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(railButton("Docs").getAttribute("aria-current")).toBe("page");
    expect(railButton("Empty").getAttribute("aria-current")).toBe("true");

    fireEvent.click(railButton("Personal"));

    expect(pathname()).toBe(
      getPluginPanelRoutePath({
        pluginId: "garden",
        path: "docs",
        subPath: "proj_empty/v/view_board",
      }),
    );
    expect(openProjectLabels()).toEqual(["Personal"]);
  });

  it("points the new-chat composer at the open project when its tile is clicked again", () => {
    window.localStorage.setItem(
      "omnyo.sidebar.scope",
      JSON.stringify({ kind: "project", projectId: "proj_empty" }),
    );
    window.sessionStorage.setItem("omnyo.root-compose.project-id", "proj_one");
    renderRail("/");

    fireEvent.click(railButton("Empty"));

    expect(pathname()).toBe("/");
    expect(window.sessionStorage.getItem("omnyo.root-compose.project-id")).toBe(
      "proj_empty",
    );
  });

  it("returns a project tile to the last chat from Settings", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Settings"));
    fireEvent.click(railButton("One"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(openProjectLabels()).toEqual(["One"]);
  });

  it("keeps the selected project scoped when clicked from Settings", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("One"));
    expect(openProjectLabels()).toEqual(["One"]);

    fireEvent.click(railButton("Settings"));
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);

    fireEvent.click(railButton("One"));
    expect(pathname()).toBe(THREAD_PATH);
    expect(openProjectLabels()).toEqual(["One"]);
  });

  it("keeps a plugin panel highlighted on its nested routes", () => {
    renderRail(`${DOCS_PATH}/guides/getting-started.md`);

    expect(currentRailLabels()).toEqual(["Docs"]);
  });

  it("returns Agents to the last thread, skipping plugin panels and Settings visited since", () => {
    renderRail(THREAD_PATH);

    fireEvent.click(railButton("Docs"));
    fireEvent.click(railButton("Settings"));
    fireEvent.click(railButton("Agents"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(currentRailLabels()).toEqual(["Agents"]);
    expect(openProjectLabels()).toEqual([]);
  });

  it("returns Agents to the last thread after settings navigation closes the compact sidebar", () => {
    vi.useFakeTimers();
    renderRail(THREAD_PATH, { isCompactViewport: true, useLayout: true });
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));

    fireEvent.click(
      screen.getByRole("link", { name: "Server update available" }),
    );
    expect(pathname()).toBe(`${SETTINGS_ROUTE_PATH}/updates`);
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));

    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    act(() => vi.advanceTimersByTime(MOTION_SPRING.drawer.durationMs));
    fireEvent.click(railButton("Agents"));

    expect(pathname()).toBe(THREAD_PATH);
    expect(currentRailLabels()).toEqual(["Agents"]);
  });

  it("opens Agents to a new chat when the session started outside the thread list", () => {
    renderRail(SETTINGS_ROUTE_PATH);

    expect(currentRailLabels()).toEqual(["Settings"]);
    fireEvent.click(railButton("Agents"));

    expect(pathname()).toBe("/");
  });

  it("returns from Settings to the previous view on the second cog click", () => {
    renderRail(THREAD_PATH);
    fireEvent.click(railButton("Settings"));
    expect(pathname()).toBe(SETTINGS_ROUTE_PATH);
    fireEvent.click(railButton("Settings"));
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

  it("keeps the header New chat button when stored preferences leave New chat out", () => {
    renderRail(THREAD_PATH, { visibleKeys: ["__core__/extensions"] });

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(mocks.onNewChat).toHaveBeenCalledTimes(1);
  });
});

function registerSpacePanels() {
  registerCanvas();

  for (const [pluginId, id, title, path] of [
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

async function openCustomize() {
  fireEvent.click(railButton("Tools"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Customize rail" }),
  );

  return screen.findByTestId("nav-rail-customize");
}

describe("Spaces rail", () => {
  it("orders core spaces before the projects-only well and ordered pinned tools", () => {
    registerSpacePanels();
    renderRail("/");
    expect(railLabels()).toEqual([
      "Agents",
      "Team",
      "Work",
      "Canvas",
      ...PROJECT_TILES,
      "Docs",
      "Skills",
      "Tools",
      "Settings",
    ]);
    expect(screen.queryByRole("button", { name: /^All projects/u })).toBeNull();
    expect(openProjectLabels()).toEqual([]);
    expect(currentRailLabels()).toEqual(["Agents"]);
    expect(screen.getByTestId("nav-rail-projects").className).not.toContain(
      "max-h-max",
    );
    expect(railButton("Docs").className).toContain("size-7");
    expect(railButton("Team").className).toContain("h-12");
  });

  it.each([false, true])(
    "preserves the same zones on compact=%s",
    (isCompactViewport) => {
      registerSpacePanels();
      renderRail(THREAD_PATH, { isCompactViewport });
      expect(railLabels().slice(0, 5)).toEqual([
        "Agents",
        "Team",
        "Work",
        "Canvas",
        "One",
      ]);
      expect(railButton("Settings")).toBeDefined();
    },
  );

  it("opens each core space through bounded routes and fixed command positions", () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    fireEvent.click(railButton("Canvas"));
    expect(pathname()).toBe(CANVAS_PATH);
    expect(currentRailLabels()).toEqual(["Canvas"]);
    act(() => {
      void mocks.navigate("/plugins/team-chat/chatter");
    });
    expect(currentRailLabels()).not.toContain("Team");
    act(() => {
      expect(mocks.spaceOpen(1)).toBe(true);
    });
    expect(pathname()).toBe("/plugins/team-chat/chat");
    expect(currentRailLabels()).toEqual(["Team"]);
    act(() => {
      expect(mocks.spaceOpen(2)).toBe(true);
    });
    expect(pathname()).toBe("/plugins/tasks/tasks");
    expect(currentRailLabels()).toEqual(["Work"]);
    act(() => {
      void mocks.navigate("/plugins/tasks/tasks-extra");
    });
    expect(currentRailLabels()).not.toContain("Work");
    act(() => {
      void mocks.navigate("/plugins/canvas/paint");
    });
    expect(currentRailLabels()).not.toContain("Canvas");
    act(() => {
      expect(mocks.spaceOpen(0)).toBe(true);
    });
    expect(pathname()).toBe(THREAD_PATH);
    expect(mocks.spaceOpen(9)).toBe(false);
  });

  it("omits disabled spaces without renumbering the space commands", () => {
    renderRail(THREAD_PATH);
    expect(railLabels()).not.toContain("Team");
    expect(railLabels()).not.toContain("Work");
    expect(railLabels()).not.toContain("Canvas");
    expect(mocks.spaceOpen(1)).toBe(false);
  });

  it("keeps both zone rules while fading only hidden project edges", () => {
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);
    renderRail(THREAD_PATH);
    const projects = screen.getByTestId("nav-rail-projects");
    expect(screen.getByTestId("nav-rail-projects-separator")).toBeDefined();
    expect(screen.getByTestId("nav-rail-separator")).toBeDefined();
    expect(projects.hasAttribute("data-fade-top")).toBe(false);
    resizeRail(projects, {
      clientHeight: 120,
      scrollHeight: 400,
      scrollTop: 0,
    });
    expect(projects.hasAttribute("data-fade-bottom")).toBe(true);
    resizeRail(projects, {
      clientHeight: 120,
      scrollHeight: 400,
      scrollTop: 280,
    });
    expect(projects.hasAttribute("data-fade-top")).toBe(true);
    expect(projects.hasAttribute("data-fade-bottom")).toBe(false);
    resizeRail(projects, {
      clientHeight: 400,
      scrollHeight: 400,
      scrollTop: 0,
    });
    expect(screen.getByTestId("nav-rail-projects-separator")).toBeDefined();
    expect(screen.getByTestId("nav-rail-separator")).toBeDefined();
    expect(projects.hasAttribute("data-fade-top")).toBe(false);
  });

  it("keeps a space while switching projects, opens the open project's chats, and shows all projects from Agents", () => {
    registerSpacePanels();
    renderRail("/plugins/tasks/tasks");
    fireEvent.click(railButton("Empty"));
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(pathname()).toBe("/plugins/tasks/tasks");
    expect(currentRailLabels()).toEqual(["Work", "Empty"]);

    fireEvent.click(railButton("Empty"));
    expect(pathname()).toBe("/");
    expect(openProjectLabels()).toEqual(["Empty"]);
    expect(currentRailLabels()).toEqual(["Empty"]);

    fireEvent.click(railButton("Work"));
    fireEvent.click(railButton("Agents"));
    expect(currentRailLabels()).toEqual(["Agents"]);
    expect(openProjectLabels()).toEqual([]);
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

  it("hides and restores Team and Canvas without offering Agents or Work toggles", async () => {
    registerSpacePanels();
    renderRail(THREAD_PATH);
    const editor = await openCustomize();

    const team = within(editor).getByRole("switch", {
      name: "Show Team in rail",
    });

    fireEvent.click(team);
    expect(railLabels()).not.toContain("Team");
    fireEvent.click(team);
    expect(railLabels()).toContain("Team");
    fireEvent.click(
      within(editor).getByRole("switch", { name: "Show Canvas in rail" }),
    );
    expect(railLabels()).not.toContain("Canvas");
    expect(
      within(editor).queryByRole("switch", { name: "Show Agents in rail" }),
    ).toBeNull();
    expect(
      within(editor).queryByRole("switch", { name: "Show Work in rail" }),
    ).toBeNull();
  });

  it("customizes pins without leaving Settings and restores focus to Tools", async () => {
    renderRail(THREAD_PATH);
    fireEvent.click(railButton("Settings"));
    const editor = await openCustomize();
    fireEvent.click(
      within(editor).getByRole("switch", { name: "Pin Skills to rail" }),
    );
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
    fireEvent.keyDown(railButton("Docs"), { key: "ArrowDown", altKey: true });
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
    expect(railLabels()).toEqual(railLabelsWith(["Docs"]));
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
      railButton("Team").querySelector("[data-rail-badge]")?.textContent,
    ).toBe("4");
    expect(railButton("Docs").querySelector("[data-rail-badge]")).toBeNull();
    expect(screen.queryByRole("button", { name: /^All projects/u })).toBeNull();
  });
});

describe("Spaces rail native context menu", () => {
  it("collects a space details callback", async () => {
    registerSpacePanels();

    type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

    const reportError = vi.fn();

    const show = vi.fn<Bridge["show"]>(async ({ items }) => {
      expect(
        items.filter((item) => item.type === "item").map((item) => item.label),
      ).toEqual(["Open beside", "View details"]);

      return (
        items.find(
          (item) => item.type === "item" && item.label === "View details",
        )?.id ?? null
      );
    });

    renderRail(THREAD_PATH, {
      teamRole: "owner",
      nativeBridge: { show, navigate: vi.fn(), reportError },
    });
    fireEvent.contextMenu(railButton("Team"));
    await waitFor(() =>
      expect(pathname()).toBe(
        getPluginDetailRoutePath({ pluginId: "team-chat" }),
      ),
    );
    expect(show).toHaveBeenCalledOnce();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("collects Unpin from rail and runs the pin callback", async () => {
    type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

    const reportError = vi.fn();

    const show = vi.fn<Bridge["show"]>(async ({ items }) => {
      expect(
        items.filter((item) => item.type === "item").map((item) => item.label),
      ).toEqual(
        expect.arrayContaining([
          "View details",
          "Unpin from rail",
          "Customize rail",
          "Disable",
        ]),
      );

      return (
        items.find(
          (item) => item.type === "item" && item.label === "Unpin from rail",
        )?.id ?? null
      );
    });

    renderRail(THREAD_PATH, {
      nativeBridge: { show, navigate: vi.fn(), reportError },
    });
    fireEvent.contextMenu(railButton("Docs"));
    await waitFor(() => expect(railLabels()).not.toContain("Docs"));
    expect(show).toHaveBeenCalledOnce();
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("Rail plugin lifecycle and folding", () => {
  it("pins only the installed default tools in the declared order", () => {
    for (const [pluginId, id, title] of [
      ["workspace-github", "github", "GitHub"],
      ["sentry", "sentry", "Sentry"],
      [AUTOMATIONS_PLUGIN_ID, AUTOMATIONS_PLUGIN_PANEL_PATH, "Workflows"],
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
    expect(railLabels()).toEqual(
      railLabelsWith(["GitHub", "Sentry", "Workflows"]),
    );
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
  it("folds tools last first and puts only folded attention on the launcher", () => {
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);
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
            experimental_useBadge: () => ({ count: 2, tone: "attention" }),
          },
        ],
      }),
    );
    renderRail(THREAD_PATH);
    const projects = screen.getByTestId("nav-rail-projects");
    vi.spyOn(projects, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 40, 200),
    );
    const tiles = projects.querySelectorAll("[data-rail-scope-target]");

    for (const tile of tiles)
      vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 200, 40, 40),
      );
    resizeRail(projects, {
      clientHeight: 200,
      scrollHeight: 400,
      scrollTop: 0,
    });
    expect(railLabels()).not.toContain("Docs");
    expect(railLabels()).not.toContain("Skills");
    expect(
      railButton("Tools").querySelector("[data-rail-badge]")?.textContent,
    ).toBe("2");
    resizeRail(projects, {
      clientHeight: 400,
      scrollHeight: 400,
      scrollTop: 0,
    });
    expect(railLabels()).toEqual(railLabelsWith(["Docs", "Skills"]));
    expect(railButton("Tools").querySelector("[data-rail-badge]")).toBeNull();
  });
});

it("names the selected project in the Tools launcher", async () => {
  renderRail(THREAD_PATH);
  fireEvent.click(railButton("Empty"));
  fireEvent.click(railButton("Tools"));
  expect(await screen.findByRole("combobox")).toBeDefined();
  expect(screen.getByText("Empty", { selector: "span" })).toBeDefined();
});

it("returns each space to its last route and leaves no current space on Needs you", () => {
  registerSpacePanels();
  renderRail(THREAD_PATH);
  act(() => {
    void mocks.navigate("/plugins/tasks/tasks/my-board?view=board");
  });
  fireEvent.click(railButton("Team"));
  act(() => {
    void mocks.navigate("/plugins/team-chat/chat/c/release");
  });
  fireEvent.click(railButton("Work"));
  expect(pathname()).toBe("/plugins/tasks/tasks/my-board");
  fireEvent.click(railButton("Team"));
  expect(pathname()).toBe("/plugins/team-chat/chat/c/release");
  act(() => {
    void mocks.navigate("/needs-you");
  });
  expect(currentRailLabels()).toEqual([]);
  fireEvent.click(railButton("Work"));
  expect(pathname()).toBe("/plugins/tasks/tasks/my-board");
});

it("keeps the active space when a project is selected and opens its canvas", () => {
  registerSpacePanels();
  renderRail("/plugins/tasks/tasks/board?view=board");
  fireEvent.click(railButton("Empty"));
  expect(pathname()).toBe("/plugins/tasks/tasks/board");
  expect(openProjectLabels()).toEqual(["Empty"]);
  fireEvent.click(railButton("Canvas"));
  expect(pathname()).toBe("/plugins/canvas/p/proj_empty");
  fireEvent.click(railButton("One"));
  expect(pathname()).toBe("/plugins/canvas/p/proj_one");
  expect(openProjectLabels()).toEqual(["One"]);
});

it("keeps the Agents capsule on all projects while each project shows its own attention", () => {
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
      railButton("Agents").querySelector("[data-rail-badge]")?.textContent,
    ).toBe("1");
    fireEvent.click(railButton("Empty"));
    expect(
      railButton("Agents").querySelector("[data-rail-badge]")?.textContent,
    ).toBe("1");
    expect(
      railButton("One").querySelector('[data-rail-badge="project"]'),
    ).not.toBeNull();
    fireEvent.click(railButton("One"));
    expect(
      railButton("Agents")
        .querySelector("[data-rail-badge]")
        ?.getAttribute("data-tone"),
    ).toBe("failed");
    expect(
      railButton("One").style.getPropertyValue("--tw-ring-color"),
    ).toContain("oklch");
  } finally {
    project.threads = original;
  }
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
    version: 2,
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
      space: "Work",
      route: "/plugins/tasks/tasks/project_1%3Fview%3Dboard",
      content: {
        kind: "plugin-panel",
        pluginId: "tasks",
        panelPath: "tasks",
        subPath: "project_1?view=board",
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
  it("opens a new-chat pane from Agents and keeps the menu available", () => {
    const { store } = renderRail(THREAD_PATH, { splitLayout: splitFixture() });
    fireEvent.contextMenu(railButton("Agents"));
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
    expect(toolsMenu.textContent).toContain("Plugins…");
    expect(toolsMenu.textContent).toContain("Customize rail");

    const railNav = screen.getByRole("navigation", {
      name: "Primary navigation",
    });

    fireEvent.contextMenu(railNav, { button: 2 });

    const railMenu = await screen.findByRole("menu", {
      name: "Navigation rail options",
    });

    expect(railMenu.textContent).toContain("New chat");
    expect(railMenu.textContent).toContain("Customize rail");
    expect(railMenu.textContent).toContain("Plugins");
  });
});
