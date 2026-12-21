// @vitest-environment jsdom

import { useState, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { AppRoutes } from "./App";
import { appQueryClient } from "./lib/app-query-client";
import { preloadInitialPluginCatalog } from "./lib/route-intent-preload";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "./lib/team";
import { pluginCatalogSearchQueryKey } from "./hooks/queries/query-keys";
import { splitLayoutAtom } from "./lib/split-layout/atoms";
import { createPaneNode, type SplitLayout } from "./lib/split-layout";

const mounts = vi.hoisted(() => ({ workspace: 0, plugins: 0 }));

vi.mock("./components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("./views/thread-detail/LazyThreadDetailView", () => ({
  LazyThreadDetailView: { preload: () => Promise.resolve() },
}));

vi.mock("./views/ToolsView", () => ({
  PluginsView: function PluginsView({ detailKey }: { detailKey?: string }) {
    useState(() => {
      mounts.plugins += 1;

      return null;
    });

    return <h1>Plugins page: {detailKey ?? "browse"}</h1>;
  },
}));

vi.mock("./views/SplitWorkspaceRoute", () => ({
  default: function SplitWorkspaceRoute() {
    useState(() => {
      mounts.workspace += 1;

      return null;
    });

    return <h1>App workspace</h1>;
  },
}));

const THREAD_ROUTE = "/projects/proj_1/threads/thr_1";

const SPLIT_WITH_PLUGIN_DETAIL: SplitLayout = {
  version: 3,
  root: {
    type: "split",
    dir: "row",
    sizes: [0.4, 0.6],
    children: [
      createPaneNode("pane-1", {
        kind: "plugin-detail",
        pluginId: "chat-topics",
      }),
      createPaneNode("pane-2", {
        kind: "thread",
        projectId: "proj_1",
        threadId: "thr_1",
      }),
    ],
  },
  focusedPaneId: "pane-2",
};

let navigateTo: (path: string) => void = () => undefined;

function NavigateProbe() {
  const navigate = useNavigate();
  navigateTo = (path) => navigate(path, { replace: true });

  return null;
}

function renderRoutes(initialPath: string, layout: SplitLayout | null) {
  const store = createStore();
  store.set(splitLayoutAtom, layout);

  return render(
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppRoutes />
        <NavigateProbe />
      </MemoryRouter>
    </JotaiProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  appQueryClient.clear();
  mounts.workspace = 0;
  mounts.plugins = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("Plugins route data", () => {
  const catalog = expect.objectContaining({
    queryKey: pluginCatalogSearchQueryKey(""),
  });

  it.each(["owner", "member", "unresolved", "left", "hidden"] as const)(
    "checks the initial identity and route before loading the catalog (%s)",
    async (scenario) => {
      history.replaceState(null, "", "/plugins");

      try {
        const prefetch = vi
          .spyOn(appQueryClient, "prefetchQuery")
          .mockResolvedValue();

        const pending = preloadInitialPluginCatalog();
        expect(prefetch).toHaveBeenCalledWith(
          expect.objectContaining({ queryKey: teamMeQueryKey() }),
        );

        if (scenario !== "unresolved") {
          appQueryClient.setQueryData(teamMeQueryKey(), {
            ...DEFAULT_SOLO_TEAM_ME,
            role: scenario === "member" ? "member" : "owner",
          });
        }

        if (scenario === "left") history.replaceState(null, "", "/");

        if (scenario === "hidden") window.dispatchEvent(new Event("pagehide"));
        await pending;

        if (scenario === "owner")
          expect(prefetch).toHaveBeenCalledWith(catalog);
        else expect(prefetch).not.toHaveBeenCalledWith(catalog);
      } finally {
        history.replaceState(null, "", "/");
      }
    },
  );

  it("warms the catalog on owner entry without waiting for the view to fetch it", () => {
    appQueryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);

    const prefetch = vi
      .spyOn(appQueryClient, "prefetchQuery")
      .mockResolvedValue();

    renderRoutes("/plugins", null);

    expect(prefetch).toHaveBeenCalledWith(catalog);
  });

  it.each([
    ["/plugins", undefined],
    ["/plugins", "member"],
    ["/plugins/github", "owner"],
  ] as const)("skips catalog prefetch at %s with role %s", (path, role) => {
    if (role !== undefined) {
      appQueryClient.setQueryData(teamMeQueryKey(), {
        ...DEFAULT_SOLO_TEAM_ME,
        role,
      });
    }

    const prefetch = vi
      .spyOn(appQueryClient, "prefetchQuery")
      .mockResolvedValue();

    renderRoutes(path, null);

    expect(prefetch).not.toHaveBeenCalledWith(catalog);
  });
});

describe("plugin detail route with a split layout", () => {
  it("keeps the split workspace mounted when a split plugin-detail pane takes the route", async () => {
    renderRoutes(THREAD_ROUTE, SPLIT_WITH_PLUGIN_DETAIL);
    expect(
      await screen.findByRole("heading", { name: "App workspace" }),
    ).toBeTruthy();

    act(() => navigateTo("/plugins/chat-topics"));

    expect(
      await screen.findByRole("heading", { name: "App workspace" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /Plugins page/ })).toBeNull();
    expect(mounts.workspace).toBe(1);
  });

  it("opens the Plugins page for a plugin the split does not hold", async () => {
    renderRoutes(THREAD_ROUTE, SPLIT_WITH_PLUGIN_DETAIL);
    await screen.findByRole("heading", { name: "App workspace" });

    act(() => navigateTo("/plugins/github"));

    expect(
      await screen.findByRole("heading", { name: "Plugins page: github" }),
    ).toBeTruthy();
  });

  it("keeps the Plugins page mounted between browse and detail", async () => {
    renderRoutes("/plugins", null);
    await screen.findByRole("heading", { name: "Plugins page: browse" });

    act(() => navigateTo("/plugins/github"));

    expect(
      await screen.findByRole("heading", { name: "Plugins page: github" }),
    ).toBeTruthy();
    expect(mounts.plugins).toBe(1);
  });
});
