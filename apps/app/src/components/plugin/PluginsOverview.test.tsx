// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
  type RenderOptions,
} from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { resetAppRouteHistoryForTest } from "@/lib/app-route-history";
import { PluginsOverview } from "./PluginsOverview";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

function render(ui: Parameters<typeof renderBase>[0], options?: RenderOptions) {
  const Inner = options?.wrapper;

  return renderBase(ui, {
    ...options,
    wrapper: ({ children }) => (
      <TooltipProvider>
        {Inner ? <Inner>{children}</Inner> : children}
      </TooltipProvider>
    ),
  });
}

vi.mock("@/components/plugin/PluginNewThreadComposer", () => ({
  PluginNewThreadComposer: ({ initialPrompt }: { initialPrompt?: string }) => (
    <div data-testid="inline-composer">{initialPrompt}</div>
  ),
}));

function SwitchViewButton({ view }: { view: "browse" | "installed" }) {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() =>
        navigate(view === "browse" ? "/plugins" : "/plugins?view=installed")
      }
    >
      {`switch-to-${view}`}
    </button>
  );
}

function responseJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const AUTOMATIONS_PLUGIN = {
  id: "automations",
  source: "builtin:automations",
  rootDir: "/settings/plugins/automations",
  version: "0.1.0",
  enabled: true,
  status: "running",
  statusDetail: null,
  description: "Schedule recurring and one-shot agent or script work.",
  name: "Automations",
  icon: "Repeat",
  iconUrl: null,
  logoUrl: null,
  logoDarkUrl: null,
  hasSettings: false,
  provenance: "builtin",
  publisherKey: "omnyo-official",
  publisherLabel: "Omnyo Official",
  official: true,
  isOrphanedBuiltin: false,
  sourceDisplay: "builtin · automations",
  updateState: {},
  handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
  services: [],
  schedules: [],
  cliCommand: null,
  app: { hasApp: true, bundle: null },
};

const GITHUB_CATALOG_ENTRY = {
  entryId: "github",
  pluginId: "github",
  displayName: "GitHub",
  description: "Browse GitHub issues and pull requests in Omnyo.",
  icon: "Github",
  iconUrl: null,
  categoryId: "code-and-reviews",
  category: "Developer tools",
  source: "builtin:github",
  marketplace: "omnyo-official",
  marketplaceDisplayName: "Omnyo Official",
  publisherKey: "omnyo-official",
  publisherLabel: "Omnyo Official",
  official: true,
  author: null,
  installed: false,
  conflictingInstallSource: null,
  installedByDefault: false,
  compatible: true,
  incompatibleReason: null,
};

const AUTOMATIONS_CATALOG_ENTRY = {
  ...GITHUB_CATALOG_ENTRY,
  entryId: "automations",
  pluginId: "automations",
  displayName: "Automations",
  description: AUTOMATIONS_PLUGIN.description,
  icon: AUTOMATIONS_PLUGIN.icon,
  categoryId: "tasks-and-workflows",
  category: "Workflow management",
  source: AUTOMATIONS_PLUGIN.source,
  installed: true,
};

const DOCS_CATALOG_ENTRY = {
  ...GITHUB_CATALOG_ENTRY,
  entryId: "docs",
  pluginId: "simple-notes",
  displayName: "Docs",
  description: "Create and edit Markdown documents.",
  icon: "NotebookText",
  categoryId: "memory-and-context",
  category: "Context & knowledge",
  source: "builtin:docs",
  installed: true,
};

function installFetch(
  plugins: readonly unknown[] = [AUTOMATIONS_PLUGIN],
  results: readonly unknown[] = [
    AUTOMATIONS_CATALOG_ENTRY,
    DOCS_CATALOG_ENTRY,
    GITHUB_CATALOG_ENTRY,
  ],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      const url = new URL(rawUrl, "http://localhost");

      if (url.pathname === "/api/v1/system/config") {
        return responseJson(makeSystemConfig());
      }

      if (url.pathname === "/api/v1/plugins") {
        return responseJson({ plugins });
      }

      if (url.pathname === "/api/v1/plugins/updates/check") {
        return responseJson({ results: [] });
      }

      if (url.pathname === "/api/v1/plugin-catalog") {
        return responseJson({
          catalog: {
            pluginCount: 13,
            includedPluginCount: 8,
            optionalPluginCount: 5,
          },
        });
      }

      if (url.pathname === "/api/v1/plugin-catalog/search") {
        return responseJson({
          results,
          collections: [],
        });
      }

      if (url.pathname === "/api/v1/plugin-catalog/install") {
        return responseJson(
          {
            ok: true,
            job: {
              id: "job-github",
              target: {
                kind: "catalog",
                entryId: GITHUB_CATALOG_ENTRY.entryId,
                marketplace: GITHUB_CATALOG_ENTRY.marketplace,
              },
              displayName: GITHUB_CATALOG_ENTRY.displayName,
              state: "queued",
            },
          },
          202,
        );
      }

      return responseJson({ error: "not found" }, 404);
    }),
  );
}

function LocationPath() {
  return <span data-testid="location-path">{useLocation().pathname}</span>;
}

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  resetAppRouteHistoryForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PluginsOverview", () => {
  it.each(["path:/plugins/ours", "builtin:ours"])(
    "shows the declared author for an installed %s plugin",
    async (source) => {
      installFetch([
        {
          ...AUTOMATIONS_PLUGIN,
          id: "ours",
          name: "Our plugin",
          source,
          provenance: source.startsWith("path:") ? "direct" : "builtin",
          author: {
            name: "alexburlis",
            github: "alexburlis",
            url: "https://github.com/alexburlis",
          },
        },
      ]);
      const { wrapper } = createQueryClientTestHarness();
      render(
        <MemoryRouter initialEntries={["/plugins?view=installed"]}>
          <PluginsOverview />
        </MemoryRouter>,
        { wrapper },
      );
      const row = await screen.findByTestId("plugin-row-ours");
      expect(within(row).getByText("alexburlis")).toBeTruthy();
      expect(within(row).queryByText("Local")).toBeNull();
      expect(within(row).queryByText("Omnyo Official")).toBeNull();
    },
  );

  it("explains a failed plugin even when search hides its card and opens its recovery details", async () => {
    installFetch([
      {
        ...AUTOMATIONS_PLUGIN,
        status: "incompatible",
        statusDetail:
          "Incompatible plugin at /Users/example/plugins/automations.",
      },
    ]);
    const { wrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <PluginsOverview />
        <LocationPath />
      </MemoryRouter>,
      { wrapper },
    );

    const banner = await screen.findByRole("region", {
      name: "1 plugin isn’t running",
    });

    expect(
      within(banner).getByText(
        "Plugin “Automations” isn’t compatible with this version of Omnyo",
      ),
    ).toBeTruthy();

    expect(banner.textContent).toContain(
      "Incompatible plugin at /Users/example/plugins/automations.",
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "nomatch" } },
    );
    await waitFor(() =>
      expect(screen.queryByTestId("plugin-row-automations")).toBeNull(),
    );
    fireEvent.click(
      within(banner).getByRole("button", {
        name: "View details for Automations",
      }),
    );
    expect(screen.getByTestId("location-path").textContent).toContain(
      "automations",
    );
  });

  it("only stages the first visit to a large catalog within this overview", async () => {
    const results = Array.from({ length: 8 }, (_, index) => ({
      ...GITHUB_CATALOG_ENTRY,
      pluginId: `plugin-${index}`,
      entryId: `plugin-${index}`,
      displayName: `Plugin ${index}`,
      categoryId: `category-${index}`,
      category: `Category ${index}`,
    }));

    installFetch(undefined, results);

    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <PluginsOverview />
        <SwitchViewButton view="browse" />
        <SwitchViewButton view="installed" />
      </MemoryRouter>,
      { wrapper },
    );

    const cards = () =>
      screen.getAllByRole("button", { name: /^Open Plugin [0-9]+ details$/u });

    await screen.findByRole("button", { name: "Open Plugin 0 details" });
    expect(cards()).toHaveLength(3);
    await act(async () => {
      for (const callback of frames.splice(0)) callback(performance.now());
    });
    expect(cards()).toHaveLength(results.length);

    fireEvent.click(
      screen.getByRole("button", { name: "switch-to-installed" }),
    );
    await screen.findByTestId("plugin-row-automations");
    fireEvent.click(screen.getByRole("button", { name: "switch-to-browse" }));
    expect(cards().map((button) => button.getAttribute("aria-label"))).toEqual(
      results.map((entry) => `Open ${entry.displayName} details`),
    );
  });

  it("checks updates on entering Installed, without rechecking on filters or focus", async () => {
    installFetch();

    const requestCount = (path: string) =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => String(input).endsWith(path)).length;

    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    await screen.findByRole("textbox", { name: "Search plugins" });
    expect(requestCount("/plugins/updates/check")).toBe(0);
    fireEvent.click(
      screen.getByRole("button", { name: "switch-to-installed" }),
    );
    await screen.findByTestId("plugin-row-automations");
    await waitFor(() => {
      expect(requestCount("/plugins/updates/check")).toBe(1);
      expect(requestCount("/api/v1/plugins")).toBe(1);
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "Automations" } },
    );
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(requestCount("/plugins/updates/check")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "switch-to-browse" }));
    fireEvent.click(
      screen.getByRole("button", { name: "switch-to-installed" }),
    );
    await waitFor(() => expect(requestCount("/plugins/updates/check")).toBe(1));
  });

  it("clears only Source while retaining search, category, and sort", async () => {
    installFetch();

    function LocationSearch() {
      return <span data-testid="location-search">{useLocation().search}</span>;
    }

    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter
        initialEntries={[
          "/plugins?view=installed&source=publisher%3AOmnyo%20Official&query=Automations&category=tasks-and-workflows&sort=name&direction=desc",
        ]}
      >
        <QueryClientWrapper>
          <PluginsOverview />
          <LocationSearch />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Source: 1 selected" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear filter" }));

    const params = new URLSearchParams(
      screen.getByTestId("location-search").textContent ?? "",
    );

    expect([...params]).toEqual([
      ["view", "installed"],
      ["query", "Automations"],
      ["category", "tasks-and-workflows"],
      ["sort", "name"],
      ["direction", "desc"],
    ]);
    expect(
      screen
        .getByRole("menuitem", { name: "Clear filter" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("opens on Browse and renders it before Installed", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("GitHub")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Browse" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Installed/ })).toBeNull();
    expect(screen.getByRole("button", { name: "New plugin" })).toBeTruthy();

    const comboTrigger = screen.getByRole("button", {
      name: "New plugin options",
    });

    fireEvent.pointerDown(comboTrigger);
    expect(
      screen.getByRole("menuitem", { name: "Install from source" }),
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });

    const catalogRequests = () =>
      vi.mocked(fetch).mock.calls.filter(([input]) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;

        return (
          new URL(rawUrl, "http://localhost").pathname ===
          "/api/v1/plugin-catalog/search"
        );
      });

    expect(catalogRequests()).toHaveLength(1);

    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(catalogRequests()).toHaveLength(1));
  });

  it("uses the existing sidebar history control to return from creation", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <SidebarHistoryNavigationControls />
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    await screen.findByText("GitHub");

    const createPlugin = screen.getByRole("button", {
      name: "New plugin",
    });

    fireEvent.click(createPlugin);
    expect(await screen.findByTestId("inline-composer")).toBeTruthy();
    expect(screen.queryByText("Back to browse plugins")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Close the composer" }),
    ).toBeNull();

    fireEvent.click(createPlugin);
    expect(screen.getByTestId("inline-composer")).toBeTruthy();

    const goBack = screen.getByRole("button", { name: "Back" });
    await waitFor(() =>
      expect(goBack.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(goBack);
    await waitFor(() =>
      expect(screen.queryByTestId("inline-composer")).toBeNull(),
    );
  });

  it("filters Browse by category", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "simple-notes",
        source: "builtin:docs",
        name: "Docs",
        description: DOCS_CATALOG_ENTRY.description,
        icon: DOCS_CATALOG_ENTRY.icon,
        provenance: "catalog",
        publisherKey: "omnyo-official",
        publisherLabel: "Omnyo Official",
        catalogEntryId: "docs",
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("GitHub")).toBeTruthy();

    const categoryTrigger = screen.getByRole("button", {
      name: "Filter plugins by category: All categories",
    });

    expect(screen.queryByRole("button", { name: "Type" })).toBeNull();
    fireEvent.click(categoryTrigger);
    fireEvent.click(
      screen.getByRole("option", { name: /Context & knowledge/u }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText("Docs")).toBeTruthy();
    expect(screen.queryByText("GitHub")).toBeNull();
  });

  it("sends Installed's New plugin to the new chat page with the seed", async () => {
    installFetch([AUTOMATIONS_PLUGIN]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <LocationPath />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Automations")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New plugin" }));

    expect(screen.getByTestId("location-path").textContent).toBe("/");
  });

  it("retains Direct install source filtering when sorting Installed", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-notes",
        name: "Local notes",
        source: "path:/plugins/local-notes",
        provenance: "direct",
        publisherKey: null,
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed&source=user"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Local notes")).toBeTruthy();
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort: Default" }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Source: 1 selected" }),
    );
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Direct install" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByText("Automations")).toBeTruthy();
  });

  it("keeps Browse filters in the toolbar rather than a separate pill band", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();

    const { container } = render(
      <MemoryRouter initialEntries={["/plugins?view=browse"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    await screen.findByText("GitHub");
    expect(
      screen.queryByRole("radiogroup", {
        name: "Filter plugins by category",
      }),
    ).toBeNull();
    expect(
      container.querySelector(
        "[data-resource-collection-viewport] > .shrink-0",
      ),
    ).toBeNull();
    const search = screen.getByRole("textbox", { name: "Search plugins" });
    const toolbar = search.closest("[data-resource-toolbar]");

    if (!toolbar) throw new Error("Missing collection toolbar");

    const category = screen.getByRole("button", {
      name: "Filter plugins by category: All categories",
    });

    const sort = screen.getByRole("button", { name: /^Sort:/ });
    expect(toolbar.contains(category)).toBe(true);
    expect(toolbar.contains(sort)).toBe(true);

    const heroHeading = screen.getByRole("heading", {
      level: 2,
      name: /^Turn Omnyo into/,
    });

    expect(
      heroHeading.compareDocumentPosition(toolbar) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("opens installed resources on the canonical Settings detail route", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/settings/plugins"]}>
        <QueryClientWrapper>
          <Routes>
            <Route
              path="/settings/plugins"
              element={<PluginsOverview mode="installed" />}
            />
            <Route path="*" element={<LocationPath />} />
          </Routes>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Automations plugin details",
      }),
    );
    expect(screen.getByTestId("location-path").textContent).toBe(
      "/settings/plugins/automations",
    );
  });

  it("keeps Browse and its filters open after installation", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter
        initialEntries={["/plugins?view=browse&query=GitHub&sort=name"]}
      >
        <QueryClientWrapper>
          <LocationPath />
          <Routes>
            <Route path="/plugins" element={<PluginsOverview />} />
            <Route path="*" element={<LocationPath />} />
          </Routes>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Install GitHub" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Install GitHub?" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install GitHub" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Install GitHub?" }),
      ).toBeNull();
    });
    expect(screen.getByTestId("location-path").textContent).toBe("/plugins");
    expect(
      screen.getByRole("textbox", { name: "Search plugins" }),
    ).toHaveProperty("value", "GitHub");
  });

  it("loads more installed plugins as the scroll sentinel is reached", async () => {
    const plugins = Array.from({ length: 14 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, "0");

      return {
        ...AUTOMATIONS_PLUGIN,
        id: `plugin-${ordinal}`,
        source: `builtin:plugin-${ordinal}`,
        name: `Plugin ${ordinal}`,
      };
    });

    const intersectionCallbacks = new Set<IntersectionObserverCallback>();
    vi.stubGlobal(
      "IntersectionObserver",
      class IntersectionObserverMock {
        constructor(private readonly callback: IntersectionObserverCallback) {
          intersectionCallbacks.add(this.callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          intersectionCallbacks.delete(this.callback);
        }
      },
    );

    const reachSentinel = () =>
      act(() => {
        for (const callback of intersectionCallbacks) {
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        }
      });

    installFetch(plugins);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Plugin 01")).toBeTruthy();
    expect(screen.getByText("Plugin 12")).toBeTruthy();
    expect(screen.queryByText("Plugin 13")).toBeNull();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();

    reachSentinel();
    expect(screen.getByText("Plugin 01")).toBeTruthy();
    expect(screen.getByText("Plugin 14")).toBeTruthy();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).toBeNull();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "Plugin 01" } },
    );
    await waitFor(() => expect(screen.queryByText("Plugin 14")).toBeNull());
    expect(screen.getByText("Plugin 01")).toBeTruthy();
  });

  it("keeps loading in Settings while the sentinel stays visible so disabled plugins are reachable", async () => {
    const plugins = Array.from({ length: 40 }, (_, index) => ({
      ...AUTOMATIONS_PLUGIN,
      id: `plugin-${String(index).padStart(2, "0")}`,
      name: `Plugin ${String(index).padStart(2, "0")}`,
      enabled: index < 36,
      status: index < 36 ? "running" : "disabled",
    }));

    let atBottom = false;
    const observers = new Set<IntersectionObserverMock>();

    class IntersectionObserverMock {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe() {
        observers.add(this);
        queueMicrotask(() => {
          if (observers.has(this)) this.check();
        });
      }
      check() {
        this.callback(
          [
            {
              isIntersecting:
                atBottom ||
                document.querySelectorAll('[data-testid^="plugin-row-"]')
                  .length <= 24,
            } as IntersectionObserverEntry,
          ],
          this as unknown as IntersectionObserver,
        );
      }
      unobserve() {}
      disconnect() {
        observers.delete(this);
      }
    }

    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
    installFetch(plugins);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/settings/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview mode="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Plugin 35")).toBeTruthy();
    expect(screen.queryByText("Plugin 36")).toBeNull();
    await act(async () => {
      atBottom = true;

      for (const observer of observers) observer.check();
    });
    expect(
      screen.getByRole("switch", { name: "Enable Plugin 39" }),
    ).toBeTruthy();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).toBeNull();
  });

  it("keeps disabled plugins in place, sorting published plugins first", async () => {
    installFetch([
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-official",
        name: "Inactive Official",
        enabled: false,
        status: "disabled",
        provenance: "catalog",
        publisherKey: "acme-plugins",
        publisherLabel: "Acme Plugins",
        official: false,
        catalogEntryId: "inactive-official",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-local-alpha",
        name: "Enabled Local",
        provenance: "direct",
        publisherLabel: null,
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-official-zulu",
        name: "Enabled Official Zulu",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-official-alpha",
        name: "Enabled Official Alpha",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-local",
        name: "Inactive Local",
        enabled: false,
        status: "disabled",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    await screen.findByText("Enabled Official Alpha");
    const rows = [...document.querySelectorAll('[data-testid^="plugin-row-"]')];
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-official",
      "plugin-row-enabled-local-alpha",
      "plugin-row-inactive-local",
    ]);
    expect(screen.getAllByText("Omnyo")).toHaveLength(2);
    expect(screen.getAllByText("Official")).toHaveLength(2);
    expect(screen.getAllByText("Acme Plugins")).toHaveLength(1);

    const sortTrigger = screen.getByRole("button", { name: "Sort: Default" });
    fireEvent.pointerDown(sortTrigger);
    expect(
      screen.getByRole("menuitemradio", { name: "Published" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitemradio", { name: "Installs" }),
    ).toBeNull();

    const rowIds = () =>
      [...document.querySelectorAll('[data-testid^="plugin-row-"]')].map(
        (row) => row.getAttribute("data-testid"),
      );

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(rowIds()).toEqual([
      "plugin-row-enabled-local-alpha",
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-local",
      "plugin-row-inactive-official",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(rowIds()).toEqual([
      "plugin-row-inactive-official",
      "plugin-row-inactive-local",
      "plugin-row-enabled-official-zulu",
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-local-alpha",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear sort" }));
    expect(rowIds()).toEqual([
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-official",
      "plugin-row-enabled-local-alpha",
      "plugin-row-inactive-local",
    ]);
    expect(
      screen
        .getByRole("menuitem", { name: "Clear sort" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("groups path installs as Local while preserving marketplace categories", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-notes",
        source: "path:/workspace/notes",
        name: "Local Notes",
        provenance: "direct",
        publisherLabel: null,
        categoryId: "memory-and-context",
        category: "Memory & Context",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-other",
        source: "path:/workspace/other",
        name: "Other Plugin",
        provenance: "direct",
        publisherLabel: null,
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "uncategorized",
        source: "git:https://github.com/example/uncategorized.git",
        name: "Marketplace Plugin",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    await screen.findByText("Local Notes");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Filter plugins by category: All categories",
      }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: /Local, 2 plugins/ }),
    );
    expect(screen.queryByRole("option", { name: /Uncategorized/ })).toBeNull();
    expect(screen.getByText("Local Notes")).toBeTruthy();
    expect(screen.getByText("Other Plugin")).toBeTruthy();
    expect(screen.queryByText("Marketplace Plugin")).toBeNull();
    expect(
      screen.queryByRole("option", { name: /Memory & Context/ }),
    ).toBeNull();
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.click(
      screen.getByRole("option", { name: /Workflow management, 1 plugin/ }),
    );
    expect(screen.getByText("Automations")).toBeTruthy();
    expect(screen.queryByText("Marketplace Plugin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(screen.getByText("Other Plugin")).toBeTruthy();
    expect(screen.getByText("Marketplace Plugin")).toBeTruthy();
  });

  it("keeps disabled plugins installed regardless of provenance", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-builtin",
        name: "Inactive Builtin",
        enabled: false,
        status: "disabled",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-catalog",
        name: "Inactive Catalog Plugin",
        enabled: false,
        status: "disabled",
        provenance: "catalog",
        publisherKey: "acme-plugins",
        publisherLabel: "Acme Plugins",
        catalogEntryId: "inactive-catalog",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-local",
        name: "Inactive Local Plugin",
        enabled: false,
        status: "disabled",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Automations")).toBeTruthy();
    expect(screen.getByText("Inactive Builtin")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Enable Inactive Builtin" }),
    ).toBeTruthy();
    expect(screen.getByText("Inactive Catalog Plugin")).toBeTruthy();
    expect(screen.getByText("Inactive Local Plugin")).toBeTruthy();
  });

  it("keeps the recorded publisher when the catalog entry belongs to another marketplace", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "github",
        name: "GitHub",
        source: GITHUB_CATALOG_ENTRY.source,
        provenance: "catalog",
        publisherKey: "acme-plugins",
        publisherLabel: "Acme Plugins",
        official: false,
        catalogEntryId: GITHUB_CATALOG_ENTRY.entryId,
        catalogMarketplaceName: "acme-plugins",
        sourceDisplay: "Omnyo Official · GitHub",
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    const official = await screen.findAllByText("Omnyo");
    expect(official).toHaveLength(1);
    expect(screen.getAllByText("Official")).toHaveLength(1);
    const community = screen.getAllByText("Acme Plugins");
    expect(community).toHaveLength(1);
    expect(official[0]?.parentElement?.className).toBe(
      community[0]?.parentElement?.className,
    );
  });
});
