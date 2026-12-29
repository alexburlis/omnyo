// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderWithoutClient,
  screen,
  waitFor,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { wsManager } from "@/lib/ws";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { defaultAppSettings } from "@omnyo/domain";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  Tooltip,
  TooltipProvider,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { createPortal } from "react-dom";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  useEffect,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { pluginListQueryKey } from "@/hooks/queries/query-keys";
import { resetAppRouteHistoryForTest } from "@/lib/app-route-history";
import { Link, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AppCommandProvider,
  useAppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import {
  useIsMobileSidebarOpen,
  useSidebarDesktopOpen,
} from "@/components/ui/sidebar";
import {
  preloadSettingsRoute,
  SettingsRoute,
} from "@/views/settings-view-split";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { AppLayout } from "./AppLayout";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  sidebarScopeAtom,
  useSidebarScope,
} from "@/components/sidebar/sidebarScope";
import { setCompactSecondaryPanelPresentation } from "@/components/ui/secondary-panel-shelf-visibility";
import { beginSplitDrag } from "@/lib/split-drag";

function render(
  ui: ReactNode,
  role?: "owner" | "member" | "admin",
  hasExecutionHost = true,
) {
  const { queryClient, wrapper: QueryWrapper } = createQueryClientTestHarness();

  if (role) {
    queryClient.setQueryData(teamMeQueryKey(), {
      ...DEFAULT_SOLO_TEAM_ME,
      role,
      hasExecutionHost,
    });
  }

  if (!hasExecutionHost) queryClient.setQueryData(pluginListQueryKey(true), []);

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryWrapper>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryWrapper>
  );

  return renderWithoutClient(ui, { wrapper: Wrapper });
}

const useThreadDetailBootstrapMock = vi.hoisted(() =>
  vi.fn(
    (): {
      data?: { projectId: string };
      isError: boolean;
      isSuccess: boolean;
    } => ({ isError: false, isSuccess: false }),
  ),
);

const SIDEBAR_WIDTH_STORAGE_KEY = "omnyo.sidebar.width";

const SIDEBAR_OPEN_STORAGE_KEY = "omnyo.sidebar.open";

const APP_ROUTE = "/projects/proj_one/threads/thr_one?message=12#event-12";

const SETTINGS_ROUTE = "/settings/providers/codex?tab=models#preferred";

const PLUGINS_ROUTE = "/plugins/ui-patterns?tab=settings#source";

const SECONDARY_ROUTES = [SETTINGS_ROUTE, PLUGINS_ROUTE];

vi.mock("./AppLayoutSidebar", async () => {
  const { Sidebar } = await vi.importActual<
    typeof import("@/components/ui/sidebar")
  >("@/components/ui/sidebar");

  return {
    AppLayoutSidebar: ({
      mode,
      pluginSidebar,
      onResizeMouseDown,
    }: {
      mode: string;
      pluginSidebar?: {
        panel: { pluginId: string; id: string };
        subPath: string;
      } | null;
      onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
    }) => (
      <Sidebar>
        <div
          data-testid="sidebar-body"
          data-mode={mode}
          data-plugin-sidebar={
            pluginSidebar
              ? `${pluginSidebar.panel.pluginId}/${pluginSidebar.panel.id}`
              : ""
          }
        >
          App sidebar
        </div>
        <div data-testid="resize-handle" onMouseDown={onResizeMouseDown} />
      </Sidebar>
    ),
  };
});

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemVersion: () => ({ data: undefined, isError: false }),
  useSystemConfig: () => ({
    data: {
      experiments: {},
      generalSettings: defaultAppSettings,
      keybindings: [
        {
          command: "app.back",
          desktopOnly: false,
          shortcut: {
            key: "Escape",
            mod: false,
            meta: false,
            control: false,
            alt: false,
            shift: false,
          },
          when: { all: ["mainSurface"], none: ["modalOpen"] },
        },
      ],
    },
  }),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({ accessState: "unavailable" }),
}));

vi.mock("@/hooks/usePluginSafeModeCommands", () => ({
  usePluginSafeModeCommands: () => undefined,
}));

vi.mock("@/components/project/ProjectActionsProvider", () => ({
  ProjectActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/hooks/mutations/thread-state-mutations", () => ({}));

vi.mock("@/components/thread/ThreadActionsProvider", () => ({
  ThreadActionsProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@/components/dialogs/ProjectPathDialog", () => ({
  ProjectPathDialog: () => null,
}));

vi.mock("@/components/settings/GeneralSettingsPage", () => ({
  GeneralSettingsPage: () => <h2>General settings content</h2>,
}));

vi.mock("@/components/settings/TeamSettingsPage", () => ({
  TeamSettingsPage: () => <h2>Team settings content</h2>,
}));

vi.mock("@/components/settings/AppearanceSettingsPage", () => ({
  AppearanceSettingsPage: () => <h2>Appearance settings content</h2>,
}));

vi.mock("@/components/settings/MachinesSettingsSection", () => ({
  MachinesSettingsSection: () => <h2>Machines settings content</h2>,
}));

vi.mock("@/components/settings/MobileAppSection", () => ({
  MobileAppSection: () => <h2>Mobile settings content</h2>,
}));

vi.mock("@/components/settings/ProvidersSettingsSection", () => ({
  ProvidersSettingsSection: () => <h2>Providers settings content</h2>,
}));

vi.mock("./AppPageHeader", () => ({
  HEADER_ICON_BUTTON_CLASS: "header-icon-button",
  HEADER_SEAM_CLASS: "header-seam",
  AppPageHeader: ({
    center,
    actions,
  }: {
    center?: ReactNode;
    actions?: ReactNode;
  }) => (
    <header data-testid="settings-header-proof">
      {center}
      {actions}
    </header>
  ),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  BROWSER_SIDEBAR_TRIGGER_INSET_CLASS: "",
  CHROME_ROW_CLASS: "",
  DEFAULT_DESKTOP_WINDOW_STATE: { isFullScreen: false },
  MACOS_APP_REGION_NO_DRAG_CLASS: "",
  MACOS_CHROME_CONTROL_AXIS_CLASS: "",
  MACOS_CHROME_CONTROL_NO_DRAG_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS: "",
  MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS: "",
  MACOS_WINDOW_DRAG_CLASS: "",
  MACOS_WINDOW_NO_DRAG_CLASS: "",
  getOmnyoDesktopInfo: () => null,
  shouldReserveMacosTrafficLights: () => false,
  shouldUseMacosDesktopChrome: () => false,
}));

vi.mock("@/lib/favicon-color-preference", () => ({
  useFaviconBadge: vi.fn(),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    hostId: null,
    hostName: null,
    isCreating: false,
    platform: "darwin",
    projectPathDialog: { onOpenChange: vi.fn(), target: null },
    submitProjectPath: vi.fn(),
  }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: {
      orderedProjectIds: ["proj_personal"],
      sections: [
        { id: "sec_planning", name: "Planning" },
        { id: "sec_building", name: "Building" },
      ],
      personalProject: {
        id: "proj_personal",
        kind: "personal",
        name: "Personal",
        sources: [],
        threads: [],
        defaultExecutionOptions: null,
        createdAt: 1,
        updatedAt: 1,
      },
      projects: [],
    },
    isError: false,
    isSuccess: true,
  }),
}));

vi.mock("@/hooks/queries/thread-queries", () => ({
  useArchivedThreads: () => ({ data: undefined }),
  useShelvedThreads: () => ({ data: undefined }),
  didThreadDetailBootstrapRefreshAfterMount: () => true,
  useThread: () => ({ data: undefined }),
  useThreadDetailBootstrap: useThreadDetailBootstrapMock,
  useThreadPendingInteractions: () => ({ data: undefined }),
}));

function widthVar(element: Element | null): string {
  if (!(element instanceof HTMLElement)) throw new Error("missing element");

  return element.style.getPropertyValue("--sidebar-width");
}

function getRoot(): HTMLElement {
  const root = document.querySelector('[data-testid="app-layout-root"]');

  if (!(root instanceof HTMLElement)) throw new Error("missing app root");

  return root;
}

function SplitLayoutState() {
  const layout = useAtomValue(splitLayoutAtom);

  return <div data-testid="split-layout">{JSON.stringify(layout)}</div>;
}

function RouteContent() {
  const location = useLocation();

  return (
    <>
      <div data-testid="location">
        {location.pathname}
        {location.search}
        {location.hash}
      </div>
      {SECONDARY_ROUTES.map((route) => (
        <Link key={route} to={route}>
          {route}
        </Link>
      ))}
    </>
  );
}

function layoutTree(initialPath: string, children: ReactNode) {
  return (
    <MemoryRouter initialEntries={[initialPath]}>
      <AppCommandProvider>
        <AppLayout>
          <RouteContent />
          {children}
        </AppLayout>
      </AppCommandProvider>
    </MemoryRouter>
  );
}

function renderLayout(initialPath = "/", children: ReactNode = null) {
  return render(layoutTree(initialPath, children));
}

beforeEach(() => {
  resetAppRouteHistoryForTest();
  window.localStorage.clear();
  window.sessionStorage.clear();
  useThreadDetailBootstrapMock.mockReset();
  useThreadDetailBootstrapMock.mockReturnValue({
    isError: false,
    isSuccess: false,
  });
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  setCompactSecondaryPanelPresentation("closed");
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("toolbar scroll tracking", () => {
  it.each([
    { ios: false, compact: false },
    { ios: false, compact: true },
    { ios: true, compact: false },
    { ios: true, compact: true },
  ])(
    "tracks the header edge only on compact iOS ($ios, $compact)",
    ({ ios, compact }) => {
      const html = document.documentElement;
      const previous = html.dataset.nativePlatform;

      try {
        if (ios) html.dataset.nativePlatform = "ios";
        else delete html.dataset.nativePlatform;
        render(
          <CompactViewportOverrideProvider isCompactViewport={compact}>
            {layoutTree(
              PLUGINS_ROUTE,
              <div data-toolbar-scroll-edge="" data-testid="scroller" />,
            )}
          </CompactViewportOverrideProvider>,
        );
        const shell = screen.getByTestId("app-layout-content-shell");
        const viewport = screen.getByTestId("scroller");
        viewport.scrollTop = 90;
        fireEvent.scroll(viewport);
        expect(shell.hasAttribute("data-toolbar-scrolled")).toBe(
          ios && compact,
        );
        viewport.scrollTop = 0;
        fireEvent.scroll(viewport);
        expect(shell.hasAttribute("data-toolbar-scrolled")).toBe(false);
      } finally {
        if (previous === undefined) delete html.dataset.nativePlatform;
        else html.dataset.nativePlatform = previous;
      }
    },
  );
});

describe("thread-open focus", () => {
  it.each([APP_ROUTE, SETTINGS_ROUTE, PLUGINS_ROUTE])(
    "keeps the current route and split layout when a preview arrives on %s",
    (route) => {
      const subscribe = vi.spyOn(wsManager, "onThreadOpen");
      renderLayout(route, <SplitLayoutState />);
      const onThreadOpen = subscribe.mock.calls[0]?.[0];

      if (!onThreadOpen) throw new Error("missing thread-open listener");
      const layoutBefore = screen.getByTestId("split-layout").textContent;

      act(() => {
        onThreadOpen({
          type: "thread-open",
          projectId: "proj_other",
          threadId: "thr_other",
          split: "right",
          file: {
            source: "workspace",
            path: "preview.html",
            lineNumber: null,
          },
        });
      });

      expect(screen.getByTestId("location").textContent).toBe(route);
      expect(screen.getByTestId("split-layout").textContent).toBe(layoutBefore);
    },
  );

  it("navigates for an explicit thread open without a preview", () => {
    const subscribe = vi.spyOn(wsManager, "onThreadOpen");
    renderLayout(APP_ROUTE, <SplitLayoutState />);
    const onThreadOpen = subscribe.mock.calls[0]?.[0];

    if (!onThreadOpen) throw new Error("missing thread-open listener");

    act(() => {
      onThreadOpen({
        type: "thread-open",
        projectId: "proj_other",
        threadId: "thr_other",
        split: "replace",
        file: null,
      });
    });

    expect(screen.getByTestId("location").textContent).toBe(
      "/projects/proj_other/threads/thr_other",
    );
    expect(screen.getByTestId("split-layout").textContent).toContain(
      "thr_other",
    );
  });
});

describe("canonical thread routes", () => {
  it("keeps the layout mounted while redirecting to the thread's project route", async () => {
    let mounts = 0;

    function MountCounter() {
      useEffect(() => {
        mounts += 1;
      }, []);

      return null;
    }

    const view = renderLayout("/threads/thr_one", <MountCounter />);
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_actual" },
      isError: false,
      isSuccess: true,
    });

    view.rerender(layoutTree("/threads/thr_one", <MountCounter />));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/projects/proj_actual/threads/thr_one",
      ),
    );
    expect(mounts).toBe(1);
  });

  it.each([
    [
      "/threads/thr_one?message=12#event-12",
      "/projects/proj_actual/threads/thr_one?message=12#event-12",
    ],
    [
      "/projects/proj_wrong/threads/thr_one?panel=files#diff",
      "/projects/proj_actual/threads/thr_one?panel=files#diff",
    ],
  ])("redirects %s to the thread's project route", async (route, expected) => {
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_actual" },
      isError: false,
      isSuccess: true,
    });

    renderLayout(route);

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(expected),
    );
  });

  it("keeps an already canonical thread route", () => {
    useThreadDetailBootstrapMock.mockReturnValue({
      data: { projectId: "proj_one" },
      isError: false,
      isSuccess: true,
    });

    renderLayout(APP_ROUTE);

    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });
});

function SidebarCommandProbe() {
  const runner = useAppCommandRunner();
  const mobile = useIsMobileSidebarOpen();
  const desktop = useSidebarDesktopOpen();

  return (
    <button
      type="button"
      data-mobile={mobile}
      data-desktop={desktop}
      onClick={() => runner.dispatch("sidebar.toggle", null)}
    >
      Toggle with command
    </button>
  );
}

describe("mobile workspace sidebar access", () => {
  it.each([true, false])(
    "the sidebar command toggles only the visible surface (compact %s)",
    (compact) => {
      render(
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          {layoutTree("/settings", <SidebarCommandProbe />)}
        </CompactViewportOverrideProvider>,
      );

      const command = screen.getByRole("button", {
        name: "Toggle with command",
      });

      expect(command.dataset.mobile).toBe("false");
      expect(command.dataset.desktop).toBe("true");
      fireEvent.click(command);
      expect(command.dataset.mobile).toBe(String(compact));
      expect(command.dataset.desktop).toBe(String(compact));
      fireEvent.click(command);
      expect(command.dataset.mobile).toBe("false");
      expect(command.dataset.desktop).toBe("true");
    },
  );

  it.each([
    "/plugins",
    "/plugins/plugin-api-docs",
    "/plugins/plugin-api-docs/plugin-api",
    "/settings",
    "/skills",
  ])(
    "opens and collapses the sidebar on %s with a full detail panel",
    async (route) => {
      setCompactSecondaryPanelPresentation("full");
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          <MemoryRouter initialEntries={[route]}>
            <AppCommandProvider>
              <AppLayout>
                <div>Workspace content</div>
              </AppLayout>
            </AppCommandProvider>
          </MemoryRouter>
        </CompactViewportOverrideProvider>,
      );
      const toggle = screen.getByRole("button", { name: /^Toggle sidebar/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(toggle);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: /^Toggle sidebar/ }),
        ).toBeNull(),
      );
      fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: /^Toggle sidebar/ })
            .getAttribute("aria-expanded"),
        ).toBe("false"),
      );
      expect(getRoot().hasAttribute("inert")).toBe(false);
    },
  );
});

describe("phone launch", () => {
  const THREAD_ROUTE = "/projects/proj_one/threads/thr_one";

  function SidebarScopeProbe() {
    return <div data-testid="sidebar-scope">{useSidebarScope().kind}</div>;
  }

  function renderLaunch(route: string, isCompactViewport: boolean) {
    const store = createStore();
    store.set(sidebarScopeAtom, {
      kind: "project",
      projectId: "proj_personal",
    });

    return render(
      <JotaiProvider store={store}>
        <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
          {layoutTree(
            route,
            <>
              <SidebarScopeProbe />
              <Link to={THREAD_ROUTE}>Open thread</Link>
              <Link to="/">New chat</Link>
            </>,
          )}
        </CompactViewportOverrideProvider>
      </JotaiProvider>,
    );
  }

  function sidebarToggle() {
    return screen.getByRole("button", { name: /^Toggle sidebar/ });
  }

  it("opens the drawer on the Inbox from the first render at the bare root", () => {
    renderLaunch("/", true);

    expect(
      screen.getByTestId("sidebar-mobile-backdrop").getAttribute("data-state"),
    ).toBe("open");
    expect(
      screen.queryByRole("button", { name: /^Toggle sidebar/ }),
    ).toBeNull();
    expect(screen.getByTestId("sidebar-scope").textContent).toBe("inbox");
  });

  it.each(["/?initialPrompt=Hello", THREAD_ROUTE])(
    "keeps the drawer closed and the stored scope when launching at %s",
    (route) => {
      renderLaunch(route, true);

      expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
      expect(screen.getByTestId("sidebar-scope").textContent).toBe("project");
    },
  );

  it("leaves a desktop launch at the bare root unchanged", () => {
    renderLaunch("/", false);

    expect(screen.getByTestId("sidebar-scope").textContent).toBe("project");
    expect(
      document.querySelector(
        '[data-sidebar-mobile-backdrop][data-state="open"]',
      ),
    ).toBeNull();
  });

  it("keeps the drawer closed when New chat later returns to the root", async () => {
    renderLaunch("/", true);

    fireEvent.click(screen.getByTestId("sidebar-mobile-backdrop"));
    await waitFor(() =>
      expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false"),
    );

    fireEvent.click(screen.getByRole("link", { name: "Open thread" }));
    expect(screen.getByTestId("location").textContent).toBe(THREAD_ROUTE);
    fireEvent.click(screen.getByRole("link", { name: "New chat" }));
    expect(screen.getByTestId("location").textContent).toBe("/");

    expect(sidebarToggle().getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.getByTestId("sidebar-mobile-backdrop").getAttribute("data-state"),
    ).toBe("closed");
  });
});

describe("AppLayout Back to app", () => {
  it.each(SECONDARY_ROUTES)(
    "keeps %s open when a split drag cancels sidebar reordering",
    (route) => {
      renderLayout(route);
      const originalElementsFromPoint = document.elementsFromPoint;
      document.elementsFromPoint = () => [];
      const onEnd = vi.fn();

      try {
        beginSplitDrag({
          ghostLabel: "Panel tab",
          cancelSidebarReorderOnEngage: true,
          shouldEngage: () => true,
          decide: () => null,
          onDrop: vi.fn(),
          onEnd,
        });
        fireEvent.pointerMove(window, { clientX: 500, clientY: 300 });
        expect(screen.getByTestId("location").textContent).toBe(route);
        expect(document.body.style.cursor).toBe("grabbing");

        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        expect(onEnd).toHaveBeenCalledWith({ dropped: false });
        expect(screen.getByTestId("location").textContent).toBe(route);

        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        expect(screen.getByTestId("location").textContent).toBe("/");
      } finally {
        fireEvent.pointerCancel(window);
        fireEvent.click(document.body);
        document.elementsFromPoint = originalElementsFromPoint;
      }
    },
  );

  it.each(SECONDARY_ROUTES)(
    "returns from %s with the remembered query and hash, then releases Escape",
    (route) => {
      renderLayout(APP_ROUTE);
      fireEvent.click(screen.getByRole("link", { name: route }));
      expect(screen.getByTestId("location").textContent).toBe(route);

      expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);

      expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
    },
  );

  it("returns from Settings to Plugins before returning to the core app", () => {
    renderLayout(APP_ROUTE);
    fireEvent.click(screen.getByRole("link", { name: PLUGINS_ROUTE }));
    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(PLUGINS_ROUTE);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });

  it.each(SECONDARY_ROUTES)(
    "returns to the root when opened directly at %s",
    (route) => {
      renderLayout(route);

      fireEvent.keyDown(document, { key: "Escape" });

      expect(screen.getByTestId("location").textContent).toBe("/");
    },
  );

  it("closes a real popover on the first Escape and returns on the second", async () => {
    renderLayout(
      APP_ROUTE,
      <Popover>
        <PopoverTrigger>Open picker</PopoverTrigger>
        <PopoverContent aria-label="Test picker">
          <button type="button">Picker action</button>
        </PopoverContent>
      </Popover>,
    );
    fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
    fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
    const picker = screen.getByRole("dialog", { name: "Test picker" });

    fireEvent.keyDown(picker, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Test picker" })).toBeNull();
    });
    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
  });

  it("does not navigate while a modal is open even if it does not consume Escape", () => {
    renderLayout(
      SETTINGS_ROUTE,
      <div aria-modal="true" data-state="open" role="dialog">
        <button type="button">Modal action</button>
      </div>,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Modal action" }), {
      key: "Escape",
    });

    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);
  });

  it("leaves Escape to a focused interaction that consumes it", () => {
    renderLayout(
      SETTINGS_ROUTE,
      <button
        type="button"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.preventDefault();
        }}
      >
        Cancel editing
      </button>,
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel editing" }), {
      key: "Escape",
    });

    expect(screen.getByTestId("location").textContent).toBe(SETTINGS_ROUTE);
  });
});

describe("AppLayout plugin detail held by the split", () => {
  it("keeps the app shell when the split holds the routed plugin detail pane", () => {
    const store = createStore();
    store.set(splitLayoutAtom, {
      version: 3,
      root: {
        type: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        children: [
          {
            type: "pane",
            paneId: "pane-1",
            content: { kind: "plugin-detail", pluginId: "ui-patterns" },
          },
          {
            type: "pane",
            paneId: "pane-2",
            content: {
              kind: "thread",
              projectId: "proj_one",
              threadId: "thr_one",
            },
          },
        ],
      },
      focusedPaneId: "pane-1",
    });
    render(
      <JotaiProvider store={store}>
        {layoutTree("/plugins/ui-patterns", null)}
      </JotaiProvider>,
    );

    expect(screen.getByTestId("sidebar-body").dataset.mode).toBe("app");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("location").textContent).toBe(
      "/plugins/ui-patterns",
    );
  });

  it("keeps the Plugins shell for a plugin detail the split does not hold", () => {
    renderLayout("/plugins/ui-patterns");

    expect(screen.getByTestId("sidebar-body").dataset.mode).toBe("plugins");
  });
});

describe("AppLayout sidebar state is scoped to this tab", () => {
  function sidebarRoot() {
    const gap = document.querySelector('[data-sidebar="gap"]');

    if (!gap?.parentElement) throw new Error("missing sidebar");

    return gap.parentElement;
  }

  function dispatchCrossTabWrite(key: string, newValue: string) {
    window.localStorage.setItem(key, newValue);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key,
          newValue,
          storageArea: window.localStorage,
        }),
      );
    });
  }

  it("keeps this tab expanded when another tab collapses the sidebar", () => {
    renderLayout();
    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");

    dispatchCrossTabWrite(SIDEBAR_OPEN_STORAGE_KEY, "false");

    expect(sidebarRoot().getAttribute("data-state")).toBe("expanded");
  });

  it("keeps this tab's width when another tab resizes the sidebar", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();
    const gap = document.querySelector('[data-sidebar="gap"]');
    expect(widthVar(gap)).toBe("320px");

    dispatchCrossTabWrite(SIDEBAR_WIDTH_STORAGE_KEY, "420");

    expect(widthVar(gap)).toBe("320px");
  });
});

describe("AppLayout window chrome without title bar or footer", () => {
  it("renders neither app-window-title-bar nor app-footer on desktop", () => {
    renderLayout(APP_ROUTE);

    expect(screen.queryByTestId("app-window-title-bar")).toBeNull();
    expect(screen.queryByTestId("app-footer")).toBeNull();
    expect(screen.queryByTestId("window-tab-strip")).toBeNull();
  });
});

describe("AppLayout sidebar resize drag", () => {
  let frameCallbacks: FrameRequestCallback[];

  beforeEach(() => {
    frameCallbacks = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frameCallbacks.push(cb);

      return frameCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  function flushFrames() {
    const callbacks = frameCallbacks;
    frameCallbacks = [];
    act(() => {
      for (const callback of callbacks) callback(0);
    });
  }

  it.each(SECONDARY_ROUTES)(
    "finishes resizing before Escape can leave %s",
    (route) => {
      renderLayout(APP_ROUTE);
      fireEvent.click(screen.getByRole("link", { name: route }));
      fireEvent.mouseDown(screen.getByTestId("resize-handle"), {
        clientX: 320,
      });
      expect(document.body.classList.contains("sidebar-resizing")).toBe(true);

      fireEvent.keyDown(document, { key: "Escape" });

      expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(route);

      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.getByTestId("location").textContent).toBe(APP_ROUTE);
    },
  );

  it("writes the live width on the sidebar gap and panel only, never on the app root or body", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();

    const root = getRoot();
    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');
    expect(widthVar(gap)).toBe("320px");
    expect(widthVar(panel)).toBe("320px");
    expect(widthVar(root)).toBe("");
    const rootStyleBefore = root.getAttribute("style");

    const handle = document.querySelector('[data-testid="resize-handle"]');

    if (!handle) throw new Error("missing handle");
    act(() => {
      fireEvent.mouseDown(handle, { clientX: 320 });
    });
    act(() => {
      fireEvent.mouseMove(window, { clientX: 360 });
    });
    flushFrames();

    expect(widthVar(gap)).toBe("360px");
    expect(widthVar(panel)).toBe("360px");
    expect(widthVar(root)).toBe("");
    expect(root.getAttribute("style")).toBe(rootStyleBefore);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320");

    act(() => {
      fireEvent.mouseUp(window);
    });

    expect(widthVar(gap)).toBe("360px");
    expect(widthVar(panel)).toBe("360px");
    expect(widthVar(root)).toBe("");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("360");
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
  });

  it("reverts live resize width when Escape is pressed during drag", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    renderLayout();

    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');
    const handle = document.querySelector('[data-testid="resize-handle"]');

    if (!handle) throw new Error("missing handle");
    act(() => {
      fireEvent.mouseDown(handle, { clientX: 320 });
    });
    act(() => {
      fireEvent.mouseMove(window, { clientX: 380 });
    });
    flushFrames();
    expect(widthVar(gap)).toBe("380px");

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(widthVar(gap)).toBe("320px");
    expect(widthVar(panel)).toBe("320px");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320");
  });

  it("mounts the drag-guard overlay after the app root and gives it the resize cursor", () => {
    renderLayout();
    const root = getRoot();
    expect(
      document.querySelector('[data-testid="iframe-drag-guard-overlay"]'),
    ).toBeNull();

    const handle = document.querySelector('[data-testid="resize-handle"]');

    if (!handle) throw new Error("missing handle");
    act(() => {
      fireEvent.mouseDown(handle, { clientX: 320 });
    });

    const overlay = document.querySelector(
      '[data-testid="iframe-drag-guard-overlay"]',
    );

    if (!overlay) throw new Error("overlay did not mount");
    expect(overlay.className).toContain("cursor-col-resize");
    expect(
      root.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(root.contains(overlay)).toBe(false);

    act(() => {
      fireEvent.mouseUp(window);
    });
    expect(
      document.querySelector('[data-testid="iframe-drag-guard-overlay"]'),
    ).toBeNull();
  });

  it("mutates sidebar width directly during drag without re-rendering layout children", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    let childRenders = 0;

    function RenderCounter() {
      childRenders += 1;

      return <div>Counter</div>;
    }

    renderLayout(APP_ROUTE, <RenderCounter />);

    const handle = screen.getByTestId("resize-handle");
    const gap = document.querySelector('[data-sidebar="gap"]');
    const panel = document.querySelector('[data-sidebar="panel"]');

    act(() => {
      fireEvent.mouseDown(handle, { clientX: 320 });
    });

    const rendersAfterDragStart = childRenders;

    act(() => {
      fireEvent.mouseMove(window, { clientX: 360 });
    });
    flushFrames();
    act(() => {
      fireEvent.mouseMove(window, { clientX: 410 });
    });
    flushFrames();

    expect(widthVar(gap)).toBe("410px");
    expect(widthVar(panel)).toBe("410px");
    expect(childRenders).toBe(rendersAfterDragStart);
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320");

    act(() => {
      fireEvent.mouseUp(window);
    });
    expect(widthVar(gap)).toBe("410px");
    expect(widthVar(panel)).toBe("410px");
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("410");
  });
});

describe("AppLayout plugin overlay contexts", () => {
  beforeEach(() => {
    markPluginFrontendsSettled();
  });

  afterEach(() => {
    resetPluginFrontendBootStateForTest();
  });

  it.each([false, true])(
    "provides host tooltips to an overlay (portal: %s)",
    async (portaled) => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});

      function Overlay() {
        const content = (
          <Tooltip open>
            <TooltipTrigger>Overlay action</TooltipTrigger>
            <TooltipContent>Overlay tooltip</TooltipContent>
          </Tooltip>
        );

        return portaled ? createPortal(content, document.body) : content;
      }

      setPluginSlotRegistrations(
        "tooltip-overlay",
        makePluginRegistrationSet({
          appOverlays: [{ id: "tooltip", component: Overlay }],
        }),
      );

      renderLayout(
        "/",
        <Tooltip>
          <TooltipTrigger>Page action</TooltipTrigger>
          <TooltipContent>Page tooltip</TooltipContent>
        </Tooltip>,
      );

      expect(screen.getByRole("button", { name: "Page action" })).toBeDefined();

      const overlayHost = document.querySelector(
        "[data-omnyo-plugin-app-overlays]",
      );

      expect(overlayHost).not.toBeNull();
      expect(overlayHost?.parentElement).toBe(getRoot().parentElement);
      expect(getRoot().contains(overlayHost)).toBe(false);
      expect(errors).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Overlay action" }),
      ).toBeDefined();
      expect(
        (await screen.findByRole("tooltip", { hidden: true })).textContent,
      ).toBe("Overlay tooltip");
      fireEvent.click(screen.getByRole("link", { name: SETTINGS_ROUTE }));
      expect(
        screen.getByRole("button", { name: "Overlay action" }),
      ).toBeDefined();
      expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(
        "Overlay tooltip",
      );
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    },
  );
});

function SettingsControls() {
  const commands = useAppCommandRunner();
  const navigate = useNavigate();

  return (
    <>
      <SidebarCommandProbe />
      <button onClick={() => commands.dispatch("settings.open", null)}>
        Toggle settings
      </button>
      <button onClick={() => commands.dispatch("settings.openServers", null)}>
        Open machines
      </button>
      <button onClick={() => commands.dispatch("app.back", null)}>
        Back command
      </button>
      <button onClick={() => void navigate(-1)}>Browser back</button>
      <Link to="/settings/appearance">Appearance page</Link>
      <Link to="/settings/general">General page</Link>
    </>
  );
}

describe("Settings entry and exit", () => {
  const currentPath = () => screen.getByTestId("location").textContent;
  const click = (name: string) => fireEvent.click(screen.getByText(name));

  const tree = (compact: boolean, initial = APP_ROUTE) => (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      {layoutTree(initial, <SettingsControls />)}
    </CompactViewportOverrideProvider>
  );

  it("opens the index for members, dismisses the drawer first and resets on re-entry", () => {
    const view = render(tree(true), "member");
    const toggle = screen.getByText("Toggle with command");
    fireEvent.click(toggle);
    click("Toggle settings");
    expect(currentPath()).toBe("/settings");
    expect(toggle.dataset.mobile).toBe("false");
    click("Appearance page");
    fireEvent.click(toggle);
    click("Back command");
    expect(toggle.dataset.mobile).toBe("false");
    expect(currentPath()).toBe("/settings/appearance");
    click("Back command");
    expect(currentPath()).toBe(APP_ROUTE);
    click("Toggle settings");
    expect(currentPath()).toBe("/settings");
    fireEvent.click(toggle);
    view.rerender(tree(false));
    view.rerender(tree(true));
    expect(toggle.dataset.mobile).toBe("false");
  });

  it("does not offer a circular Close when the member has neither a host nor Team Chat", () => {
    render(tree(true), "member", false);
    click("Open machines");
    expect(currentPath()).toBe("/settings/machines");
    expect(screen.queryByRole("button", { name: "Close Settings" })).toBeNull();
    click("Toggle settings");
    expect(currentPath()).toBe("/settings");
  });

  it("dismisses the drawer even for a command targeting the current page", () => {
    render(tree(true, "/settings/machines"), "owner");
    click("Toggle with command");
    click("Open machines");
    expect(screen.getByText("Toggle with command").dataset.mobile).toBe(
      "false",
    );
    expect(currentPath()).toBe("/settings/machines");
  });

  it("keeps the desktop sidebar state in Settings, retains explicit General on resize and restores the collapsed app", () => {
    const view = render(tree(false), "owner");
    const toggle = screen.getByText("Toggle with command");
    fireEvent.click(toggle);
    expect(toggle.dataset.desktop).toBe("false");
    click("Toggle settings");
    expect(toggle.dataset.desktop).toBe("false");
    click("General page");
    view.rerender(tree(true));
    expect(currentPath()).toBe("/settings/general");
    view.rerender(tree(false));
    click("Appearance page");
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(toggle.dataset.desktop).toBe("false");
    expect(currentPath()).toBe(APP_ROUTE);
    click("Browser back");
    expect(currentPath()).toBe(APP_ROUTE);
    click("Toggle settings");
    expect(currentPath()).toBe("/settings/appearance");
    click("Toggle settings");
    expect(currentPath()).toBe(APP_ROUTE);
  });

  it("closes a visit launched directly in Settings without leaving Settings behind it", () => {
    render(tree(true, "/settings"), "owner");
    click("Appearance page");
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(currentPath()).toBe("/");
    click("Browser back");
    expect(currentPath()).toBe("/");
  });

  it("uses one native-tab Back link and restores the existing parent including its URL state", () => {
    const initial = "/settings/?q=user#section";
    const { dataset } = document.documentElement;
    const previous = dataset.nativeTabBar;
    dataset.nativeTabBar = "true";

    try {
      render(tree(true, initial), "owner");
      click("General page");
      expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
      fireEvent.click(screen.getByRole("link", { name: "Back to Settings" }));
      expect(currentPath()).toBe(initial);
      click("Browser back");
      expect(currentPath()).toBe(initial);
    } finally {
      if (previous === undefined) delete dataset.nativeTabBar;
      else dataset.nativeTabBar = previous;
    }
  });
});

describe("compact Settings stack", () => {
  const memberSections = ["appearance", "machines", "mobile", "team"];

  it("omits a Back link to itself at the compact Settings index with a trailing slash", async () => {
    await preloadSettingsRoute({ pathname: "/settings/" });

    render(
      <CompactViewportOverrideProvider isCompactViewport>
        {layoutTree("/settings/", <SettingsRoute />)}
      </CompactViewportOverrideProvider>,
      "owner",
    );
    await screen.findByRole("link", { name: "General" });
    expect(screen.queryByRole("link", { name: "Back to Settings" })).toBeNull();
  });

  it.each([
    { role: "member", sections: memberSections },
    { role: "admin", sections: ["providers", ...memberSections] },
  ] as const)(
    "returns from every allowed $role page to its filtered index",
    async ({ role, sections }) => {
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          {layoutTree("/settings/team", <SettingsRoute />)}
        </CompactViewportOverrideProvider>,
        role,
      );

      await screen.findByText("Team settings content");

      for (const [position, section] of sections.entries()) {
        fireEvent.click(screen.getByRole("link", { name: "Back to Settings" }));
        const index = document.querySelector("[data-settings-root-list]");
        expect(screen.getByTestId("location").textContent).toBe("/settings");
        expect(index).not.toBeNull();
        const links = Array.from(index!.querySelectorAll("a"));
        expect(links.map((link) => link.getAttribute("href"))).toEqual(
          sections.map((id) => `/settings/${id}`),
        );
        fireEvent.click(links[position]!);
        expect(screen.getByTestId("location").textContent).toBe(
          `/settings/${section}`,
        );
      }
    },
  );

  it.each(["member", "admin"] as const)(
    "keeps General restricted for a %s even on a compact screen",
    async (role) => {
      render(
        <CompactViewportOverrideProvider isCompactViewport>
          {layoutTree("/settings/general", <SettingsRoute />)}
        </CompactViewportOverrideProvider>,
        role,
      );
      await screen.findByText("Team settings content");
      expect(screen.getByTestId("location").textContent).toBe("/settings/team");
    },
  );

  it("opens General from the compact index and returns to a single list", async () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        {layoutTree("/settings", <SettingsRoute />)}
      </CompactViewportOverrideProvider>,
      "owner",
    );
    fireEvent.click(await screen.findByRole("link", { name: "General" }));
    await screen.findByText("General settings content");
    expect(screen.getByTestId("location").textContent).toBe(
      "/settings/general",
    );
    expect(screen.getByTestId("settings-header-proof").textContent).toContain(
      "General",
    );
    expect(screen.queryByTestId("settings-sidebar-body")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Back to Settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings");
    expect(screen.getByRole("link", { name: "General" })).toBeDefined();
    expect(screen.queryByText("General settings content")).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to Settings" })).toBeNull();
    expect(screen.getByTestId("settings-header-proof").textContent).toBe(
      "Settings",
    );
  });

  it.each([
    ["/settings/machines/h1", "Machines", "/settings/machines"],
    ["/settings/projects/p1", "Projects", "/settings/projects"],
    [
      "/settings/plugins/foo?view=installed",
      "Installed plugins",
      "/settings/plugins",
    ],
    ["/settings/plugins/foo", "Settings", "/settings"],
    [
      "/settings/plugins/foo?view=installed&configure=foo&tab=more",
      "Plugin details",
      "/settings/plugins/foo?view=installed&tab=more",
    ],
  ])("returns %s to its parent", (path, label, parent) => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        {layoutTree(path, null)}
      </CompactViewportOverrideProvider>,
      "owner",
    );
    fireEvent.click(screen.getByRole("link", { name: `Back to ${label}` }));
    expect(screen.getByTestId("location").textContent).toBe(parent);
  });

  it("keeps desktop Settings on General with the existing header title", async () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        {layoutTree("/settings", <SettingsRoute />)}
      </CompactViewportOverrideProvider>,
      "owner",
    );
    expect(
      await screen.findByRole("heading", { name: "General settings content" }),
    ).toBeDefined();
    expect(document.querySelector("[data-settings-root-list]")).toBeNull();
    expect(screen.getByTestId("settings-header-proof").textContent).toBe(
      "Settings",
    );
    const contentShell = screen.getByTestId("app-layout-content-shell");
    expect(
      contentShell.contains(screen.getByTestId("settings-page-layout")),
    ).toBe(true);
    expect(
      contentShell.contains(screen.getByTestId("settings-sidebar-body")),
    ).toBe(true);
  });
});

describe("sticky plugin sidebar (D20)", () => {
  afterEach(() => {
    cleanup();
    resetPluginSlotStoreForTest();
  });

  it("keeps the active app list across /needs-you, sidebarless tool pages, and Settings, resetting to Agents at /", () => {
    setPluginSlotRegistrations(
      "tasks",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "board",
            path: "board",
            title: "Work",
            icon: "ListTodo",
            component: () => <div>Work content</div>,
            experimental_sidebar: () => <div>Work list</div>,
          },
        ],
      }),
    );

    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "notes",
            path: "notes",
            title: "Docs",
            icon: "FileText",
            component: () => <div>Docs tool content</div>,
          },
        ],
      }),
    );

    const routes = [
      "/plugins/tasks/board",
      "/needs-you",
      "/plugins/docs/notes",
      "/settings/general",
      "/",
    ];

    render(
      <MemoryRouter initialEntries={["/plugins/tasks/board"]}>
        <AppCommandProvider>
          <AppLayout>
            {routes.map((route) => (
              <Link key={route} to={route}>
                Go {route}
              </Link>
            ))}
          </AppLayout>
        </AppCommandProvider>
      </MemoryRouter>,
    );

    const sidebarBody = () => screen.getByTestId("sidebar-body");

    expect(sidebarBody().dataset.mode).toBe("app");
    expect(sidebarBody().dataset.pluginSidebar).toBe("tasks/board");

    fireEvent.click(screen.getByRole("link", { name: "Go /needs-you" }));
    expect(sidebarBody().dataset.mode).toBe("app");
    expect(sidebarBody().dataset.pluginSidebar).toBe("tasks/board");

    fireEvent.click(
      screen.getByRole("link", { name: "Go /plugins/docs/notes" }),
    );
    expect(sidebarBody().dataset.mode).toBe("app");
    expect(sidebarBody().dataset.pluginSidebar).toBe("tasks/board");

    fireEvent.click(screen.getByRole("link", { name: "Go /settings/general" }));
    expect(sidebarBody().dataset.mode).toBe("settings");
    expect(sidebarBody().dataset.pluginSidebar).toBe("tasks/board");

    fireEvent.click(screen.getByRole("link", { name: "Go /" }));
    expect(sidebarBody().dataset.mode).toBe("app");
    expect(sidebarBody().dataset.pluginSidebar).toBe("");
  });
});
