// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore, Provider } from "jotai";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  PaneContext,
  type PaneContextValue,
} from "@/views/thread-detail/PaneContext";
import { sidebarScopeAtom } from "@/components/sidebar/sidebarScope";
import {
  readLastKnownPluginNavPanelChrome,
  writeLastKnownPluginNavPanelChrome,
} from "@/lib/plugin-nav-panel-chrome";
import { PluginPanelHeaderCenter } from "./PluginPanelHeader";

const pane: PaneContextValue = {
  paneId: "plugin",
  isFocused: true,
  isSplitPane: true,
  onRequestClose: null,
  isMaximized: false,
  onToggleMaximize: null,
  isBoundedPane: true,
  isTopRow: true,
  ownsWindowTopLeft: true,
  navigateInPane: vi.fn(),
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

function showHeader(
  pluginId: string,
  id: string,
  title: string,
  scoped: boolean,
) {
  const harness = createQueryClientTestHarness();
  const store = createStore();
  harness.queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({ id: "proj_scope", name: "Release" }),
      ],
    }),
  );

  if (scoped)
    store.set(sidebarScopeAtom, { kind: "project", projectId: "proj_scope" });

  writeLastKnownPluginNavPanelChrome([
    { pluginId, id, title, path: id, icon: "GridView" },
  ]);
  const [chrome] = readLastKnownPluginNavPanelChrome();

  if (!chrome) throw new Error("Missing panel");

  return render(
    <Provider store={store}>
      <QueryClientProvider client={harness.queryClient}>
        <PaneContext.Provider value={pane}>
          <PluginPanelHeaderCenter chrome={chrome} />
        </PaneContext.Provider>
      </QueryClientProvider>
    </Provider>,
  );
}

describe("split plugin headers", () => {
  it.each([
    ["team-chat", "chat", "Team Chat", "Team", "Users"],
    ["tasks", "tasks", "Tasks", "Work", "ListTodo"],
    ["canvas", "project-canvas", "Project canvas", "Canvas", "Whiteboard"],
  ])(
    "names the %s space and keeps the scoped project",
    (pluginId, id, title, label, icon) => {
      const view = showHeader(pluginId!, id!, title!, true);
      expect(screen.getByText(label!)).toBeDefined();
      expect(
        view.container.querySelector(`[data-icon="${icon}"]`),
      ).not.toBeNull();
      expect(
        view.container.querySelector("[data-pane-scope-chip]")?.textContent,
      ).toBe("Release");
    },
  );
  it("keeps a tool's own title and glyph without a project chip in All projects", () => {
    const view = showHeader("demo", "tool", "Debug console", false);
    expect(screen.getByText("Debug console")).toBeDefined();
    expect(
      view.container.querySelector('[data-icon="GridView"]'),
    ).not.toBeNull();
    expect(view.container.querySelector("[data-pane-scope-chip]")).toBeNull();
  });
  it("sets the title in the thread header's type so split panes match", () => {
    showHeader("tasks", "tasks", "Tasks", false);
    const title = screen.getByText("Work");
    expect(title.classList.contains("text-[13.5px]")).toBe(true);
    expect(title.classList.contains("font-semibold")).toBe(true);
    expect(title.classList.contains("text-sm")).toBe(false);
  });
});
