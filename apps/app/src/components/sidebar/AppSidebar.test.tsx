// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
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
import { AppSidebar } from "./AppSidebar";

const commands = vi.hoisted(() => ({
  handlers: new Map<string, () => boolean>(),
  jump: null as ((index: number) => boolean) | null,
  rowIds: [] as string[],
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

vi.mock("@/lib/team", () => ({
  useIsChatOnlyMember: () => false,
  useTeamMe: () => ({ data: undefined, isLoading: false }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigationThreadSelection: () => ({ data: new Set<string>() }),
}));

vi.mock("./threadListProvider", () => ({
  useThreadListReplacement: () => ({ kind: "none" }),
}));

vi.mock("./sidebarScope", () => ({
  useSidebarScopeFollowsLocation: () => {},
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
  PluginSidebarFooterCards: () => null,
}));

vi.mock("./SidebarUnreadNavigation", () => ({
  SidebarUnreadNavigation: () => null,
}));

vi.mock("./SidebarPluginAttentionGlyph", () => ({
  SidebarPluginAttentionGlyph: () => null,
}));

vi.mock("./SidebarUpdatesBadge", () => ({
  SidebarUpdatesBadge: () => null,
}));

function Harness() {
  return (
    <AppSidebar
      onResizeMouseDown={() => {}}
      isResizing={false}
      isBodyHidden={false}
      renderRail={() => null}
      alternateBody={null}
      railFooter={null}
    />
  );
}

function SidebarProviders({
  framed = false,
  children,
}: {
  framed?: boolean;
  children: ReactNode;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <TooltipProvider>
        <SidebarProvider framed={framed}>{children}</SidebarProvider>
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
  commands.handlers.clear();
  commands.jump = null;
  commands.rowIds = [];
  window.history.replaceState(null, "", "/");
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
});

describe("AppSidebar", () => {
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
});
