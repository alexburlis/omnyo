// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { appToast } from "@/components/ui/app-toast";
import { DesktopUpdatePromptHost } from "@/components/app-update/DesktopUpdatePromptHost";
import { AppToasterView } from "@/components/AppToasterView";
import { AppSidebar } from "./AppSidebar";

const DESKTOP_INFO = {
  version: "1.0.363",
  pendingVersion: null,
  latestVersion: "1.0.363",
  platform: "macos",
  updateDownloaded: false,
  updateAvailable: false,
  lastCheckedAt: null,
} as const;

const commands = vi.hoisted(() => ({
  handlers: new Map<string, () => boolean>(),
  jump: null as ((index: number) => boolean) | null,
  rowIds: [] as string[],
}));

const badge = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
}));

const projects = vi.hoisted(() => ({
  openCreateDialog: vi.fn(),
  openCreateDialogForLocalFolder: vi.fn((_path: string) => true),
}));

const team = vi.hoisted(() => ({
  role: undefined as "owner" | "member" | undefined,
  userId: undefined as string | undefined,
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandHandler: (command: string, handler: () => boolean) => {
    commands.handlers.set(command, handler);
  },
  useAppCommandRunner: () => ({
    dispatch: () => {},
  }),
  useAppCommandShortcut: () => null,
  useAppCommandShortcuts: () => [],
  useIndexedAppCommandHandlers: (
    _commands: readonly string[],
    handler: (index: number) => boolean,
  ) => {
    commands.jump = handler;
  },
  useIsAppCommandAvailable: () => true,
  useIsAppCommandModifierHeld: () => false,
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    isAvailable: true,
    isCreating: false,
    ...projects,
  }),
}));

vi.mock("./RailAccountButton", () => ({
  RailAccountButton: () => <button type="button">Account</button>,
}));

vi.mock("./SidebarFooterBar", () => ({
  SidebarFooterBar: () => <div data-testid="sidebar-footer-bar" />,
}));

vi.mock("@/lib/team", () => ({
  useIsChatOnlyMember: () => false,
  useTeamMe: () => ({
    data:
      team.role === undefined
        ? undefined
        : { role: team.role, userId: team.userId ?? "user_1" },
    isLoading: false,
  }),
}));

vi.mock("./threadListProvider", () => ({
  useThreadListReplacement: () => ({ kind: "none" }),
}));

vi.mock("./sidebarScope", () => ({
  INBOX_SIDEBAR_SCOPE: { kind: "inbox" },
  SIDEBAR_SCOPE_KEEPING_NAVIGATION_STATE: { keepSidebarScope: true },
  sidebarSpaceForPath: () => "agents",
  sidebarSpaceRoute: () => "/",
  useSetSidebarScope: () => () => {},
  useSidebarProjectRoutes: () => () => null,
  useSidebarScope: () => ({ kind: "inbox" }),
  useSidebarScopeFollowsLocation: () => {},
  useSidebarScopedProject: () => null,
  useSidebarSpaceRoutes: () => ({}),
}));

vi.mock("./project-rail-catalog", () => ({
  useProjectRailCatalog: () => ({
    entries: [],
    inbox: { needs: 0, failed: 0, running: 0 },
    triage: { needs: 0, running: 0, finished: 0, waiting: 0 },
    attentionRoots: [],
  }),
}));

vi.mock("./ScopedProject", () => ({
  useScopedProjectMenuProps: () => null,
}));

vi.mock("./SidebarNavigationModel", () => ({
  SidebarNavigationIcon: () => null,
  SidebarNavigationModelProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  useSidebarNavigation: () => ({
    items: [],
    activeItemId: null,
    isShortcutModifierHeld: false,
    actions: { activate: () => {} },
  }),
  useSidebarNavigationModel: () => ({
    state: {
      items: [],
      activeItemId: null,
      isShortcutModifierHeld: false,
      actions: { activate: () => {} },
    },
    arrangement: {
      orderedIds: [],
      hiddenIds: new Set(),
      move: () => {},
      setHidden: () => {},
      reset: () => {},
    },
    rowsById: new Map(),
    splitEnabled: false,
  }),
  useSidebarNavigationSplit: () => ({ splitProps: {}, isAvailable: false }),
}));

vi.mock("./SidebarFooterState", () => ({
  useSidebarFooterBuiltInActions: () => [],
  useSidebarFooterState: () => ({
    disclosure: {
      activeItem: null,
      activeKey: null,
      dismiss: () => {},
      handleCommand: () => {},
    },
    isCustomizing: false,
    isNavigationCustomizing: false,
    setNavigationCustomizing: () => {},
    closeCustomizing: () => {},
    startCustomizing: () => {},
    finishCustomizing: () => {},
  }),
}));

vi.mock("./PluginThreadList", () => ({
  PluginThreadList: () => (
    <div data-testid="thread-list">
      {commands.rowIds.map((threadId) => (
        <a
          key={threadId}
          href={`/projects/proj_1/threads/${threadId}`}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={threadId}
        >
          {threadId}
        </a>
      ))}
    </div>
  ),
}));

vi.mock("@/components/plugin/PluginSidebarEntry", () => ({
  PluginSidebarEntry: () => null,
}));

vi.mock("@/components/plugin/PluginSidebarFooterItems", () => ({
  PluginSidebarFooterItems: () => null,
  PluginSidebarFooterDisclosure: () => null,
}));

vi.mock("@/components/plugin/PluginSidebarFooterCards", () => ({
  PluginSidebarFooterCards: ({ placement }: { placement: string }) => (
    <div data-card-placement={placement} />
  ),
  PluginFooterSidebarCards: () => null,
}));

vi.mock("./SidebarPluginAttentionGlyph", () => ({
  SidebarPluginAttentionGlyph: () => null,
}));

vi.mock("./SidebarUpdatesBadge", () => ({
  SidebarUpdatesBadge: (props: Record<string, unknown>) => {
    badge.calls.push(props);

    return <span data-testid="updates-badge" />;
  },
}));

function Harness() {
  return (
    <AppSidebar
      onResizeMouseDown={() => {}}
      isResizing={false}
      isBodyHidden={false}
      renderRail={(_, { mode, setMode }) => (
        <button
          type="button"
          onClick={() => setMode(mode === "closed" ? "browse" : "closed")}
        >
          Toggle apps
        </button>
      )}
      alternateBody={null}
      isAppMode
      isSettingsActive={false}
      settingsToggleRoutePath="/settings"
    />
  );
}

function SidebarProviders({
  framed = false,
  isCompactViewport = false,
  children,
}: {
  framed?: boolean;
  isCompactViewport?: boolean;
  children: ReactNode;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <TooltipProvider>
        <SidebarProvider framed={framed} defaultOpenMobile={isCompactViewport}>
          {children}
        </SidebarProvider>
      </TooltipProvider>
    </CompactViewportOverrideProvider>
  );
}

function renderSidebarAtThread(threadIds: readonly string[]) {
  commands.rowIds = [...threadIds];
  window.history.replaceState(
    null,
    "",
    `/projects/proj_1/threads/${threadIds[0]}`,
  );
  const queryClient = new QueryClient();

  for (const id of threadIds) {
    queryClient.setQueryData(
      threadQueryKey(id),
      makeThreadResponse({ id, projectId: "proj_1" }),
    );
  }

  render(
    <QueryClientProvider client={queryClient}>
      <Provider store={createStore()}>
        <BrowserRouter>
          <RouteNavigationProvider>
            <SidebarProviders>
              <Harness />
            </SidebarProviders>
          </RouteNavigationProvider>
        </BrowserRouter>
      </Provider>
    </QueryClientProvider>,
  );
  const rowClicks = vi.fn();

  for (const row of document.querySelectorAll<HTMLElement>(
    "[data-sidebar-thread-id]",
  )) {
    row.checkVisibility = () => true;
    row.addEventListener("click", rowClicks);
  }

  return rowClicks;
}

function runCommand(command: string): boolean {
  const handler = commands.handlers.get(command);

  if (handler === undefined) throw new Error(`No ${command} handler`);

  return handler();
}

beforeEach(() => {
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  markPluginFrontendsSettled();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  delete window.omnyoDesktop;
  badge.calls = [];
  team.role = undefined;
  team.userId = undefined;
  commands.handlers.clear();
  commands.jump = null;
  commands.rowIds = [];
  window.history.replaceState(null, "", "/");
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
});

describe("AppSidebar", () => {
  it("keeps the previous list in place while browsing apps and suspends its shortcuts", () => {
    renderSidebarAtThread(["thr_a", "thr_b"]);
    const body = screen.getByTestId("app-sidebar-body");
    const list = screen.getByTestId("thread-list");
    const toggle = screen.getByRole("button", { name: "Toggle apps" });
    list.scrollTop = 137;
    fireEvent.click(toggle);
    expect(body.hidden).toBe(true);
    expect(runCommand("thread.next")).toBe(false);
    expect(screen.getByTestId("apps-resize-handle")).toBeDefined();
    fireEvent.click(toggle);
    expect(body.hidden).toBe(false);
    expect(screen.getByTestId("thread-list")).toBe(list);
    expect(list.scrollTop).toBe(137);
  });

  it("mounts plugin cards in the sidebar outside the scrolling thread list", () => {
    renderSidebarAtThread(["thr_a"]);

    const card = document.querySelector(
      '[data-testid="app-sidebar-body"] [data-card-placement="sidebar"]',
    );

    expect(card).not.toBeNull();
    expect(card?.closest('[data-testid="thread-list"]')).toBeNull();
  });

  it("advances from the thread a shortcut just opened, before the route commits, without clicking rows", () => {
    const rowClicks = renderSidebarAtThread(["thr_a", "thr_b", "thr_c"]);

    act(() => {
      expect(runCommand("thread.next")).toBe(true);
      expect(runCommand("thread.next")).toBe(true);
    });

    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_c");
    act(() => {
      expect(runCommand("thread.previous")).toBe(true);
    });
    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_b");
    expect(rowClicks).not.toHaveBeenCalled();
  });

  it("jumps to a numbered sidebar thread without clicking its row", () => {
    const rowClicks = renderSidebarAtThread(["thr_a", "thr_b", "thr_c"]);

    act(() => {
      expect(commands.jump?.(2)).toBe(true);
    });

    expect(window.location.pathname).toBe("/projects/proj_1/threads/thr_c");
    expect(rowClicks).not.toHaveBeenCalled();
  });

  it.each(["Later", "Dismiss notification"])(
    "keeps the chat list free of duplicate desktop actions before and after %s",
    async (dismiss) => {
      team.role = "owner";

      const info = {
        version: "1.0.362",
        pendingVersion: "1.0.363",
        latestVersion: "1.0.363",
        platform: "macos",
        updateDownloaded: true,
        updateAvailable: true,
        lastCheckedAt: null,
      } as const;

      const api = createOmnyoDesktopApi(info);
      const install = vi.spyOn(api, "installUpdate");
      window.omnyoDesktop = api;
      render(
        <>
          <AppToasterView />
          <DesktopUpdatePromptHost />
        </>,
      );
      await screen.findByText("Desktop 1.0.363 ready");
      renderSidebarAtThread(["thr_a"]);

      const dismissButton = screen.getByRole("button", { name: dismiss });

      expect(screen.getByRole("button", { name: "Install now" })).toBeDefined();
      expect(
        screen.queryByRole("button", { name: /Install now — Desktop/ }),
      ).toBeNull();
      fireEvent.click(dismissButton);
      await waitFor(() =>
        expect(screen.queryByText("Desktop 1.0.363 ready")).toBeNull(),
      );
      expect(install).not.toHaveBeenCalled();
      expect(
        window.localStorage.getItem("omnyo.desktopUpdateLaterVersion"),
      ).toBe("1.0.363");

      expect(screen.queryByRole("button", { name: /Install now/ })).toBeNull();
    },
  );

  it("opens Add project with a folder dropped anywhere on the sidebar", async () => {
    vi.stubGlobal("omnyoDesktop", {
      ...createOmnyoDesktopApi(DESKTOP_INFO),
      resolveNativeFiles: async () => [
        { kind: "directory", path: "/Users/me/projects/dropped" },
      ],
    });
    renderSidebarAtThread(["thr_a"]);

    const dataTransfer = {
      types: ["Files"],
      files: [new File([""], "dropped")],
      dropEffect: "none",
    };

    const list = screen.getByTestId("thread-list");
    expect(fireEvent.dragOver(list, { dataTransfer })).toBe(false);
    expect(document.querySelector("[data-file-drop-active]")).not.toBeNull();
    fireEvent.drop(list, { dataTransfer });

    await waitFor(() =>
      expect(projects.openCreateDialogForLocalFolder).toHaveBeenCalledWith(
        "/Users/me/projects/dropped",
      ),
    );
    expect(projects.openCreateDialog).not.toHaveBeenCalled();
    expect(document.querySelector("[data-file-drop-active]")).toBeNull();
  });

  it("asks for a folder when files are dropped on the sidebar", async () => {
    vi.stubGlobal("omnyoDesktop", {
      ...createOmnyoDesktopApi(DESKTOP_INFO),
      resolveNativeFiles: async () => [
        { kind: "file", path: "/Users/me/notes.txt" },
      ],
    });
    const toastError = vi.spyOn(appToast, "error");
    renderSidebarAtThread(["thr_a"]);

    fireEvent.drop(screen.getByTestId("thread-list"), {
      dataTransfer: { types: ["Files"], files: [new File(["x"], "notes.txt")] },
    });

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Drop a folder to add it as a project.",
      ),
    );
    toastError.mockRestore();
    expect(projects.openCreateDialogForLocalFolder).not.toHaveBeenCalled();
  });

  it("leaves a drop alone when a reply box inside the list already took it", () => {
    renderSidebarAtThread(["thr_a"]);
    const list = screen.getByTestId("thread-list");
    list.addEventListener("drop", (event) => event.preventDefault());

    fireEvent.drop(list, {
      dataTransfer: { types: ["Files"], files: [new File([""], "dropped")] },
    });

    expect(projects.openCreateDialog).not.toHaveBeenCalled();
    expect(projects.openCreateDialogForLocalFolder).not.toHaveBeenCalled();
  });

  it("puts the foot of the column on desktop and the action bar on phones", () => {
    renderSidebarAtThread(["thr_a"]);
    expect(screen.getByTestId("sidebar-footer-bar")).toBeDefined();
    expect(screen.queryByTestId("sidebar-bottom-rail")).toBeNull();
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  });

  it("renders the updates badge on compact viewports only", () => {
    team.role = "owner";
    team.userId = "user_1";

    const queryClient = new QueryClient();

    render(
      <QueryClientProvider client={queryClient}>
        <Provider store={createStore()}>
          <BrowserRouter>
            <RouteNavigationProvider>
              <SidebarProviders isCompactViewport>
                <Harness />
              </SidebarProviders>
            </RouteNavigationProvider>
          </BrowserRouter>
        </Provider>
      </QueryClientProvider>,
    );

    expect(badge.calls.length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("updates-badge")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Account" })).toHaveLength(1);
    expect(screen.queryByTestId("sidebar-footer-bar")).toBeNull();
    const bar = screen.getByTestId("sidebar-bottom-rail");
    expect(within(bar).getByRole("button", { name: "New chat" })).toBeDefined();
  });
});
