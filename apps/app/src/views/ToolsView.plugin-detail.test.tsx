// @vitest-environment jsdom

import {
  mockPanelMeasurements,
  panelWidthPercent,
} from "@/test/mocks/resizable-panels";
import { createStore } from "jotai";
import { splitLayoutAtom, maximizedPaneIdAtom } from "@/lib/split-layout/atoms";
import type { ComponentProps, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_PLUGIN_UPDATE_STATE,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SettingsBackLink } from "@/components/settings/SettingsBackLink";
import { renderWithProviders } from "@/test/renderWithProviders";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { PluginsOverview } from "@/components/plugin/PluginsOverview";
import { pluginDetailKeyFromRoute } from "@/components/plugin/plugin-detail-key";
import { PluginDetailPaneView } from "./PluginDetailPaneView";
import { pluginWorkspaceAtom } from "@/components/plugin/plugin-workspace-state";
import { LazyPluginDetailPaneView } from "./ToolsViewSplits";
import { PluginsView } from "./ToolsView";
import { AppRoutes } from "../App";
import {
  CatalogPluginDetail,
  CatalogPluginDetailBanner,
  PluginDetail,
  PluginDetailBanners,
  pluginFrontendDiagnosticRequiresFailureBanner,
} from "@/components/tools/PluginDetail";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import {
  pluginSourceQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { pluginCrashScope, recordPluginCrash } from "@/lib/plugin-crash-log";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { formatAbsoluteDate } from "@/components/plugin/management/plugin-ui";
import type { PluginFrontendDiagnostic } from "@/lib/plugin-frontend";
import {
  makeCatalogPluginEntry,
  makeInstalledPlugin,
  makePluginListItem,
  makePluginRegistrationSet,
} from "@/test/fixtures/plugins";

vi.mock("@/components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const GITHUB_PLUGIN = makePluginListItem({
  id: "github",
  source: "builtin:github",
  rootDir: "/Users/you/.omnyo/plugins/github",
  description: "Browse GitHub issues and pull requests in Omnyo.",
  name: "GitHub",
  icon: "Github",
  app: { hasApp: true, bundle: null },
  provenance: "catalog",
  catalogEntryId: "github",
  publisherLabel: "Omnyo Official",
  official: true,
  sourceDisplay: "Omnyo Official · GitHub",
});

const GITHUB_CATALOG_ENTRY = makeCatalogPluginEntry({
  entryId: "github",
  pluginId: "github",
  displayName: "GitHub",
  description: "Browse GitHub issues and pull requests in Omnyo.",
  icon: "Github",
  source: "builtin:github",
});

function RoutedPluginsView() {
  const location = useLocation();
  const isSettings = location.pathname.startsWith("/settings/plugins");
  const prefix = isSettings ? "/settings/plugins/" : "/plugins/";

  const pluginId = location.pathname.startsWith(prefix)
    ? decodeURIComponent(location.pathname.slice(prefix.length))
    : undefined;

  const detailKey =
    pluginId === undefined
      ? undefined
      : pluginDetailKeyFromRoute(pluginId, location.search);

  return (
    <>
      {isSettings ? (
        pluginId ? (
          <PluginDetailPaneView pluginId={pluginId} />
        ) : (
          <PluginsOverview mode="installed" />
        )
      ) : (
        <PluginsView detailKey={detailKey} />
      )}
      <LocationProbe />
    </>
  );
}

function LocationProbe() {
  const location = useLocation();

  return (
    <>
      <output data-testid="route-path">{location.pathname}</output>
      <output data-testid="route-search">{location.search}</output>
    </>
  );
}

function routeUrl(): string {
  return `${screen.getByTestId("route-path").textContent}${screen.getByTestId("route-search").textContent}`;
}

function HistoryBackButton() {
  const navigate = useNavigate();

  return <button onClick={() => navigate(-1)}>Browser back</button>;
}

function renderWithQueryClient(ui: ReactNode) {
  return renderWithProviders(ui, { router: true, tooltip: true });
}

type PluginDetailTestProps = Partial<ComponentProps<typeof PluginDetail>> & {
  plugin: PluginListItem;
};

function renderPluginDetail(
  props: PluginDetailTestProps,
  options: {
    catalogEntries?: PluginCatalogSearchEntry[];
    queryClient?: ReturnType<
      typeof createQueryClientTestHarness
    >["queryClient"];
    showBanners?: boolean;
  } = {},
) {
  const detailProps: ComponentProps<typeof PluginDetail> = {
    isLoading: false,
    pending: false,
    openSourceDisabled: true,
    onToggle: () => {},
    onEdit: () => {},
    onOpenSource: () => {},
    onDelete: () => {},
    catalogEntries: options.catalogEntries ?? [],
    onOpenPlugin: () => undefined,
    ...props,
  };

  return renderWithProviders(
    <>
      {options.showBanners ? (
        <PluginDetailBanners
          plugin={props.plugin}
          catalogEntries={detailProps.catalogEntries}
          onOpenPlugin={detailProps.onOpenPlugin}
        />
      ) : null}
      <PluginDetail {...detailProps} />
    </>,
    {
      queryClient: options.queryClient,
      router: true,
      tooltip: true,
    },
  );
}

function stubPluginFetch(
  options: {
    catalog?: readonly unknown[];
    plugins?: readonly unknown[];
    settings?: {
      schema: Record<string, unknown>;
      values: Record<string, unknown>;
    };
    onDisable?: () => Response | Promise<Response>;
    onCatalogInstall?: () => Response;
  } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (options.onCatalogInstall && url === "/api/v1/plugin-catalog/install")
        return options.onCatalogInstall();

      if (options.onDisable && url.includes("/disable")) {
        return options.onDisable();
      }

      if (url === "/api/v1/plugins") {
        return Response.json({
          enabled: true,
          plugins: options.plugins ?? [],
        });
      }

      if (url.startsWith("/api/v1/plugin-catalog/search")) {
        return Response.json({
          results: options.catalog ?? [],
          collections: [],
        });
      }

      if (options.settings && url === "/api/v1/plugins/github/settings") {
        return Response.json({ ok: true, ...options.settings });
      }

      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("omnyo.plugins.workspace.tabs");
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PluginDetail official catalog lifecycle", () => {
  it("offers Install from an unowned Omnyo Official plugin detail page", () => {
    const onInstall = vi.fn();

    const { container } = renderWithQueryClient(
      <CatalogPluginDetail
        entry={GITHUB_CATALOG_ENTRY}
        onInstall={onInstall}
        catalogEntries={[GITHUB_CATALOG_ENTRY]}
        onOpenPlugin={() => undefined}
      />,
    );

    expect(screen.getByRole("heading", { name: "GitHub" })).toBeTruthy();
    expect(screen.getAllByText("Omnyo").length).toBeGreaterThan(0);
    expect(screen.getByText("Official")).toBeTruthy();
    expect(screen.queryByText("Developer tools")).toBeNull();
    expect(
      screen.getByText("Browse GitHub issues and pull requests in Omnyo."),
    ).toBeTruthy();
    expect(screen.queryByText("Capabilities")).toBeNull();
    expect(container.querySelector('[data-icon="Github"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Install GitHub" }));
    expect(onInstall).toHaveBeenCalledWith(GITHUB_CATALOG_ENTRY);
  });

  it("links the catalog entry's repository from the metadata line", () => {
    renderWithQueryClient(
      <CatalogPluginDetail
        entry={{
          ...GITHUB_CATALOG_ENTRY,
          repositoryUrl: "https://github.com/acme/omnyo-github",
        }}
        onInstall={() => {}}
        catalogEntries={[]}
        onOpenPlugin={() => undefined}
      />,
    );

    const link = screen.getByRole("link", {
      name: /github\.com\/acme\/omnyo-github/u,
    });

    expect(link.getAttribute("href")).toBe(
      "https://github.com/acme/omnyo-github",
    );
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("loads remote screenshots only in detail and shows the listed date", () => {
    const { container } = renderWithQueryClient(
      <CatalogPluginDetail
        entry={{
          ...GITHUB_CATALOG_ENTRY,
          screenshots: ["https://images.example/plugin.png"],
          publishedAt: "2026-08-20T00:00:00Z",
        }}
        onInstall={() => undefined}
        catalogEntries={[]}
        onOpenPlugin={() => undefined}
      />,
    );

    const screenshot = screen.getByRole("img", {
      name: "GitHub screenshot 1",
    });

    expect(screenshot.getAttribute("src")).toBe(
      "https://images.example/plugin.png",
    );
    expect(screenshot.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screenshot.getAttribute("loading")).toBe("lazy");
    expect(screen.getByText("Listed")).toBeTruthy();
    expect(container.textContent).not.toContain("Last updated");
  });

  it("links the category from the byline and drops the duplicate official marketplace", () => {
    renderWithQueryClient(
      <CatalogPluginDetail
        entry={{
          ...GITHUB_CATALOG_ENTRY,
          categoryId: "code-and-reviews",
          category: "Code & Reviews",
        }}
        onInstall={() => undefined}
        catalogEntries={[]}
        onOpenPlugin={() => undefined}
      />,
    );

    const link = screen.getByRole("link", {
      name: "Browse Code & Reviews plugins",
    });

    expect(link.getAttribute("href")).toBe(
      "/plugins?shelf=category%3Acode-and-reviews",
    );
    expect(screen.queryByText("Marketplace")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Details" })).toBeNull();
  });

  it("explains why an incompatible official plugin cannot be installed", () => {
    const incompatibleEntry = {
      ...GITHUB_CATALOG_ENTRY,
      compatible: false,
      incompatibleReason: "Requires Omnyo 0.20 or newer.",
    };

    renderWithQueryClient(
      <>
        <CatalogPluginDetailBanner
          entry={incompatibleEntry}
          onOpenPlugin={vi.fn()}
        />
        <CatalogPluginDetail
          entry={incompatibleEntry}
          onInstall={() => {}}
          catalogEntries={[incompatibleEntry]}
          onOpenPlugin={() => undefined}
        />
      </>,
    );

    expect(screen.queryByRole("alert")).toBeNull();

    const compatibilityStatus = screen
      .getByText("Update Omnyo to install this plugin")
      .closest("div[class*='bg-surface-recessed']");

    expect(compatibilityStatus).not.toBeNull();

    if (compatibilityStatus === null) return;
    expect(compatibilityStatus.textContent).toContain(
      "Update Omnyo to install this plugin",
    );
    expect(compatibilityStatus.textContent).toContain(
      "Requires Omnyo 0.20 or newer.",
    );
    expect(
      screen
        .getByRole("button", { name: "Install GitHub" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("keeps catalog provenance and release management in the unified detail taxonomy", async () => {
    const onDelete = vi.fn();

    const { container } = renderPluginDetail(
      {
        plugin: GITHUB_PLUGIN,
        onDelete,
        catalogEntry: GITHUB_CATALOG_ENTRY,
      },
      { catalogEntries: [GITHUB_CATALOG_ENTRY] },
    );

    expect(screen.getAllByText("Omnyo").length).toBeGreaterThan(0);
    expect(screen.getByText("Official")).toBeTruthy();
    expect(screen.queryByText("Developer tools")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Uninstall GitHub" }),
    ).toBeNull();

    expect(screen.getByRole("heading", { name: "Details" })).toBeTruthy();
    expect(
      screen.getByText("Browse GitHub issues and pull requests in Omnyo."),
    ).toBeTruthy();
    const meta = screen.getByText("0.1.0");
    expect(
      meta
        .closest("[data-resource-detail-section]")
        ?.getAttribute("data-resource-detail-section"),
    ).toBe("release");
    expect(screen.queryByText("~/.omnyo/plugins/github")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Copy plugin path/u }),
    ).toBeNull();
    expect(screen.getByText("Updates with Omnyo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();

    expect(container.querySelector('[data-icon="Github"]')).not.toBeNull();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "GitHub actions" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Uninstall" }));
    expect(onDelete).toHaveBeenCalledWith(GITHUB_PLUGIN);
  });

  it("keeps the update action separate from Details metadata", () => {
    const plugin: PluginListItem = {
      ...GITHUB_PLUGIN,
      source: "npm:@example/github@^1.0.0",
      provenance: "direct",
      catalogEntryId: null,
      publisherLabel: null,
      updateState: {
        ...EMPTY_PLUGIN_UPDATE_STATE,
        availableVersion: "1.5.0",
      },
    };

    renderPluginDetail({ plugin });

    const version = screen.getByText(GITHUB_PLUGIN.version);

    const update = screen.getByRole("button", {
      name: "Update GitHub to 1.5.0",
    });

    const activation = screen.getByRole("switch", { name: "Disable GitHub" });
    const path = screen.queryByText("~/.omnyo/plugins/github");

    const releaseSection = document.querySelector(
      '[data-resource-detail-section="release"]',
    );

    expect(releaseSection?.contains(version)).toBe(true);
    expect(releaseSection?.contains(update)).toBe(true);
    expect(releaseSection?.contains(activation)).toBe(false);
    expect(path).toBeNull();
    expect(version.closest("dl")).not.toBeNull();
    expect(update.closest("dl")).toBeNull();
    const updateLabel = screen.getByText("Update", { selector: "p" });
    const updateRow = updateLabel.parentElement;
    expect(updateRow).not.toBeNull();

    if (updateRow === null) return;
    const updateDetails = updateRow.querySelector('[role="status"]');
    expect(updateRow.closest("dl")).toBeNull();
    expect(updateRow?.textContent).toContain("1.5.0");
    expect(updateRow?.textContent).toContain("Available");
    expect(updateRow?.contains(update)).toBe(false);
    expect(updateDetails?.textContent).toContain("1.5.0");
    const versionLabel = screen.getByText("Version", { selector: "dt" });
    expect(releaseSection?.contains(versionLabel)).toBe(true);
  });

  it("never describes a managed plugin with an unknown install date as bundled", () => {
    const plugin: PluginListItem = {
      ...GITHUB_PLUGIN,
      source: "npm:@example/github@^1.0.0",
      provenance: "direct",
      catalogEntryId: null,
      publisherLabel: null,
    };

    const { queryClient } = createQueryClientTestHarness();
    queryClient.setQueryData(pluginSourceQueryKey(plugin.id), null);
    renderPluginDetail({ plugin }, { queryClient });

    expect(screen.getByText("Installed", { selector: "dt" })).toBeTruthy();
    expect(screen.getByText("Install date unavailable")).toBeTruthy();
    expect(screen.queryByText("Updates with Omnyo")).toBeNull();
  });

  it("loads the install date for a local plugin", async () => {
    const installedAt = Date.UTC(2026, 8, 1);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/v1/plugins/github/source"
          ? Response.json({
              requested: "path:/Users/you/src/omnyo-plugin-github",
              resolved: "0.1.0",
              engines: {},
              installedAt,
              history: [],
            })
          : Response.json({ error: "not found" }, { status: 404 }),
      ),
    );

    const plugin: PluginListItem = {
      ...GITHUB_PLUGIN,
      source: "path:/Users/you/src/omnyo-plugin-github",
      rootDir: "/Users/you/src/omnyo-plugin-github",
      provenance: "direct",
      catalogEntryId: null,
      publisherLabel: null,
    };

    renderPluginDetail({ plugin });

    expect(
      await screen.findByText(formatAbsoluteDate(installedAt)),
    ).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it.each([
    {
      state: "failed",
      updateState: {
        ...EMPTY_PLUGIN_UPDATE_STATE,
        availableVersion: "1.5.0",
        lastFailure: {
          version: "1.5.0",
          at: null,
          detail: "The plugin failed to load.",
        },
      },
      expected: "Update failed",
      actionName: "Retry update to 1.5.0",
    },
    {
      state: "blocked",
      updateState: {
        ...EMPTY_PLUGIN_UPDATE_STATE,
        blockedVersion: "2.0.0",
        blockedReasons: ["Requires Omnyo 0.20 or newer."],
      },
      expected: "Update blocked",
      actionName: null,
    },
  ])(
    "places $state information below metadata and keeps its action in the section header",
    ({ updateState, expected, actionName }) => {
      renderPluginDetail({
        plugin: {
          ...GITHUB_PLUGIN,
          source: "npm:@example/github@^1.0.0",
          provenance: "direct",
          catalogEntryId: null,
          publisherLabel: null,
          updateState,
        },
      });

      const updateLabel = screen.getByText("Update", { selector: "p" });
      const updateRow = updateLabel.parentElement;
      const status = screen.getByRole("status", { name: expected });
      expect(updateRow?.contains(status)).toBe(true);
      expect(screen.queryByText(expected)).toBeNull();
      expect(
        screen.getByText("Version", { selector: "dt" }).parentElement,
      ).not.toBe(updateRow);

      const action =
        actionName === null
          ? null
          : screen.getByRole("button", { name: actionName });

      expect(action?.closest("dl") ?? null).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("uses a plugin-owned canonical icon when no rich logo is declared", () => {
    const compactIconUrl = "/api/v1/plugins/omega/assets/icon?h=abc";

    const { container } = renderPluginDetail({
      plugin: {
        ...GITHUB_PLUGIN,
        id: "omega",
        name: "Omegacode",
        icon: null,
        compactIconUrl,
        source: "path:/plugins/omega",
        provenance: "direct",
        catalogEntryId: null,
        publisherLabel: null,
      },
    });

    const icon = container.querySelector(
      `[data-plugin-icon-asset="${compactIconUrl}"]`,
    );

    expect(icon).not.toBeNull();
  });

  it.each([
    {
      label: "disables Uninstall for a core plugin",
      id: "automations",
      name: "Automations",
      removable: false,
      ariaDisabled: "true",
      deleteCalls: 0,
    },
    {
      label: "offers Uninstall for a removable bundled plugin",
      id: "chime-local",
      name: "Chime",
      removable: true,
      ariaDisabled: null,
      deleteCalls: 1,
    },
  ])("$label", async ({ id, name, removable, ariaDisabled, deleteCalls }) => {
    const onDelete = vi.fn();

    const builtinPlugin: PluginListItem = {
      ...GITHUB_PLUGIN,
      id,
      name,
      source: `builtin:${id}`,
      provenance: "builtin",
      removable,
      catalogEntryId: null,
      publisherLabel: "Omnyo Official",
    };

    renderPluginDetail({ plugin: builtinPlugin, onDelete });

    expect(screen.getAllByText("Omnyo").length).toBeGreaterThan(0);
    expect(screen.getByText("Official")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: `Disable ${name}` }),
    ).toBeTruthy();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: `${name} actions` }),
    );

    const uninstall = await screen.findByRole("menuitem", {
      name: "Uninstall",
    });

    expect(uninstall.getAttribute("aria-disabled")).toBe(ariaDisabled);
    fireEvent.pointerMove(uninstall);
    await waitFor(() =>
      expect(
        screen.queryAllByText(
          "Included with Omnyo; disable this plugin instead.",
        ).length > 0,
      ).toBe(!removable),
    );

    fireEvent.click(uninstall);
    expect(onDelete.mock.calls).toEqual(
      Array.from({ length: deleteCalls }, () => [builtinPlugin]),
    );
  });

  it("offers no marketplace link for an Acme Plugins catalog entry", () => {
    const entry = {
      ...GITHUB_CATALOG_ENTRY,
      entryId: "acme github",
      pluginId: "acme-github",
      marketplace: "acme-plugins",
      marketplaceDisplayName: "Acme Plugins",
      official: false,
    } satisfies PluginCatalogSearchEntry;

    const { container } = renderWithQueryClient(
      <CatalogPluginDetail
        entry={entry}
        onInstall={() => {}}
        catalogEntries={[entry]}
        onOpenPlugin={() => undefined}
      />,
    );

    expect(screen.queryByRole("button", { name: "GitHub actions" })).toBeNull();
    expect(container.innerHTML).not.toContain("getbb.app");
  });

  it("offers no marketplace link for an installed Acme Plugins plugin", async () => {
    renderPluginDetail({
      plugin: {
        ...GITHUB_PLUGIN,
        source: "github:acme/omnyo-github",
        catalogEntryId: "acme-github",
        catalogMarketplaceName: "acme-plugins",
      },
    });

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "GitHub actions" }),
    );
    await screen.findByRole("menuitem", { name: "Uninstall" });
    expect(
      screen.queryByRole("menuitem", { name: "Copy marketplace link" }),
    ).toBeNull();
  });
});

describe("Omnyo Official plugin detail routing", () => {
  it.each([false, true])(
    "keeps official attribution and tabs through collection navigation (compact: %s)",
    async (compact) => {
      const author = {
        name: "Omnyo",
        github: "get-bb",
        url: "https://github.com/get-bb",
      };

      const entries = [
        { ...GITHUB_CATALOG_ENTRY, author, installed: true },
        {
          ...GITHUB_CATALOG_ENTRY,
          author,
          entryId: "automations",
          pluginId: "automations",
          source: "builtin:automations",
          displayName: "Automations",
        },
      ];

      stubPluginFetch({
        plugins: [
          makeInstalledPlugin({
            id: "github",
            name: "GitHub",
            source: "builtin:github",
            provenance: "builtin",
            publisherLabel: "Omnyo Official",
          }),
        ],
        catalog: entries,
      });
      renderWithProviders(<RoutedPluginsView />, {
        compactViewport: compact,
        router: { initialEntries: ["/plugins/github?view=installed"] },
        tooltip: true,
      });

      const title = await screen.findByRole("heading", {
        name: "GitHub",
        level: 1,
      });

      const header = title.parentElement?.parentElement;
      expect(header).not.toBeNull();

      if (!header) throw new Error("Plugin header missing");

      const authorLink = await within(header).findByRole("link", {
        name: "Omnyo",
      });

      expect(within(header).queryByText(/^By/u)).toBeNull();
      expect(within(header).getAllByText("Omnyo")).toHaveLength(1);
      expect(within(header).getAllByText("Official")).toHaveLength(1);
      expect(
        within(header).getByRole("img", {
          name: "Omnyo's avatar",
        }),
      ).toBeTruthy();
      fireEvent.click(authorLink);
      expect(
        await screen.findByRole("heading", {
          name: /^Omnyo\s*\d+ plugins?$/u,
          level: 1,
        }),
      ).toBeTruthy();

      if (compact) {
        await waitFor(() =>
          expect(
            screen.queryByRole("heading", { name: "GitHub", level: 1 }),
          ).toBeNull(),
        );
        expect(
          JSON.parse(
            window.localStorage.getItem("omnyo.plugins.workspace.tabs") ?? "{}",
          ).tabs,
        ).toContain("github");
        fireEvent.click(
          (
            await screen.findAllByRole("button", {
              name: "Open Automations details",
            })
          )[0]!,
        );
        expect(
          await screen.findByRole("button", { name: "Close Automations" }),
        ).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Close GitHub" }),
        ).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Previous tab" }));
        expect(
          await screen.findByRole("heading", { name: "GitHub", level: 1 }),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Close GitHub" }),
        ).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: "Close Automations" }),
        ).toBeNull();

        return;
      }

      expect(screen.getByRole("button", { name: "Close GitHub" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "GitHub", level: 1 })).toBe(
        title,
      );
      fireEvent.click(
        (
          await screen.findAllByRole("button", {
            name: "Open Automations details",
          })
        )[0]!,
      );
      expect(
        await screen.findByRole("button", { name: "Close Automations" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Close GitHub" })).toBeTruthy();
      fireEvent.click(screen.getByRole("link", { name: "Browse plugins" }));
      await waitFor(() =>
        expect(screen.getByTestId("route-search").textContent).toBe(""),
      );
      expect(
        screen.getByRole("button", { name: "Close Automations" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Close GitHub" })).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Close Automations" }),
      );
      expect(
        await screen.findByRole("heading", { name: "GitHub", level: 1 }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Close Automations" }),
      ).toBeNull();
    },
  );

  it("opens a marketplace entry instead of a local plugin that shares its id", async () => {
    const marketplaceCanvas = {
      ...GITHUB_CATALOG_ENTRY,
      entryId: "canvas",
      pluginId: "canvas",
      displayName: "Canvas",
      description: "Draw diagrams on a shared tldraw canvas.",
      source: "git:https://github.com/example/canvas.git@main",
      marketplace: "acme-plugins",
      marketplaceDisplayName: "Acme Plugins",
      publisherKey: "acme-plugins",
      publisherLabel: "Acme Plugins",
      official: false,
      conflictingInstallSource: "path:/Users/you/git/canvas",
    } satisfies PluginCatalogSearchEntry;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (url === "/api/v1/plugins") {
          return new Response(
            JSON.stringify({
              enabled: true,
              plugins: [
                makeInstalledPlugin({
                  id: "canvas",
                  name: "Canvas",
                  description: "Edit .mdx files beside the chat.",
                  source: "path:/Users/you/git/canvas",
                  rootDir: "/Users/you/git/canvas",
                  provenance: "direct",
                }),
              ],
            }),
            { headers: { "content-type": "application/json" } },
          );
        }

        if (url.startsWith("/api/v1/plugin-catalog/search")) {
          return new Response(
            JSON.stringify({ results: [marketplaceCanvas], collections: [] }),
            { headers: { "content-type": "application/json" } },
          );
        }

        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    renderWithProviders(
      <Routes>
        <Route path="/plugins/*" element={<RoutedPluginsView />} />
      </Routes>,
      { router: { initialEntries: ["/plugins?q=canvas"] }, tooltip: true },
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Open Canvas details" }),
    );

    await waitFor(() => {
      expect(routeUrl()).toBe("/plugins/canvas?q=canvas&listing=acme-plugins");
    });
    await waitFor(() => {
      expect(document.querySelector("[data-plugin-summary]")?.textContent).toBe(
        "Draw diagrams on a shared tldraw canvas.",
      );
    });
    expect(screen.getByText("Another plugin uses this ID")).toBeTruthy();
    const installButtons = screen.getAllByRole("button", { name: /Install/u });
    expect(installButtons).toHaveLength(2);

    for (const button of installButtons) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    }

    fireEvent.click(
      screen.getByRole("button", { name: "View installed plugin" }),
    );
    await waitFor(() => {
      expect(routeUrl()).toBe("/plugins/canvas?q=canvas");
    });
    await waitFor(() => {
      expect(document.querySelector("[data-plugin-summary]")?.textContent).toBe(
        "Edit .mdx files beside the chat.",
      );
    });
    expect(screen.getByText("Also published in Acme Plugins")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "View listing" }));
    await waitFor(() => {
      expect(routeUrl()).toBe("/plugins/canvas?q=canvas&listing=acme-plugins");
    });
  });

  it("preserves the access revision across cancel, failed installation and explicit retry", async () => {
    const onCatalogInstall = vi.fn(() =>
      Response.json(
        {
          ok: true,
          job: {
            id: "github-install",
            target: {
              kind: "catalog",
              entryId: "github",
              marketplace: "omnyo-official",
            },
            displayName: "GitHub",
            state: "succeeded",
            plugin: makeInstalledPlugin({
              id: "github",
              source: "builtin:github",
            }),
          },
        },
        { status: 202 },
      ),
    );

    onCatalogInstall.mockReturnValueOnce(
      Response.json({ error: "Installation failed" }, { status: 503 }),
    );
    stubPluginFetch({
      plugins: [],
      catalog: [GITHUB_CATALOG_ENTRY],
      onCatalogInstall,
    });
    renderWithProviders(
      <Routes>
        <Route path="/plugins/github" element={<RoutedPluginsView />} />
        <Route path="/plugins/automations/*" element={<LocationProbe />} />
      </Routes>,
      {
        router: {
          initialEntries: [
            "/plugins/github?listing=omnyo-official&botProject=web&botOperation=check-1&botRevision=2",
          ],
        },
        tooltip: true,
      },
    );

    const start = async () => {
      const buttons = await screen.findAllByRole("button", {
        name: "Install GitHub",
      });

      fireEvent.click(buttons.at(-1)!);

      return within(await screen.findByRole("dialog"));
    };

    const first = await start();
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onCatalogInstall).not.toHaveBeenCalled();
    const retry = await start();
    const confirm = retry.getByRole("button", { name: "Install GitHub" });
    fireEvent.click(confirm);
    await retry.findByRole("alert");
    expect(onCatalogInstall).toHaveBeenCalledOnce();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onCatalogInstall).toHaveBeenCalledTimes(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Return to bot access" }),
    );
    await waitFor(() =>
      expect(routeUrl()).toBe(
        "/plugins/automations/automations/access/web/check-1/2",
      ),
    );
  });

  it("uses the installed catalog identity when plugin ids collide", async () => {
    const firstCatalogEntry = {
      ...GITHUB_CATALOG_ENTRY,
      marketplace: "acme-plugins",
      marketplaceDisplayName: "Acme Plugins",
      publisherKey: "acme-plugins:example",
      publisherLabel: "Acme Plugins",
      description: "Description from the first catalog.",
      repositoryUrl: "https://github.com/example/first-catalog-plugin",
      author: {
        name: "First publisher",
        github: "first-publisher",
        url: "https://github.com/first-publisher",
      },
    };

    const installedCatalogEntry = {
      ...GITHUB_CATALOG_ENTRY,
      marketplace: "partner-catalog",
      marketplaceDisplayName: "Partner Catalog",
      publisherKey: "partner-catalog:example",
      publisherLabel: "Partner Catalog",
      description: "Description from the installed catalog.",
      repositoryUrl: "https://github.com/example/installed-catalog-plugin",
      author: {
        name: "Installed publisher",
        github: "installed-publisher",
        url: "https://github.com/installed-publisher",
      },
      installed: true,
    };

    stubPluginFetch({
      plugins: [
        {
          ...GITHUB_PLUGIN,
          catalogMarketplaceName: "partner-catalog",
          publisherLabel: "Partner Catalog",
          iconUrl: null,
          screenshots: [],
          collections: [],
          providerIds: [],
          icons: {},
          updateState: {},
        },
      ],
      catalog: [firstCatalogEntry, installedCatalogEntry],
    });

    renderWithProviders(
      <Routes>
        <Route path="/settings/plugins/*" element={<RoutedPluginsView />} />
      </Routes>,
      {
        router: { initialEntries: ["/settings/plugins/github"] },
        tooltip: true,
      },
    );

    await waitFor(() => {
      expect(document.querySelector("[data-plugin-summary]")?.textContent).toBe(
        "Description from the installed catalog.",
      );
    });
    const title = screen.getByRole("heading", { name: "GitHub", level: 1 });
    const header = title.parentElement?.parentElement;

    if (!header) throw new Error("Plugin header missing");
    expect(within(header).queryByText("Partner Catalog")).toBeNull();

    const source = screen.getByRole("link", {
      name: /github.com\/example\/installed-catalog-plugin/u,
    });

    expect(source.querySelector('[data-icon="GithubLogo"]')).not.toBeNull();
    expect(
      within(header).getByRole("link", { name: "Installed publisher" }),
    ).toBeTruthy();
    expect(screen.getByText("Partner Catalog")).toBeTruthy();
  });

  it("uses installed metadata when its catalog entry is unavailable", async () => {
    const unrelatedCatalogEntry = {
      ...GITHUB_CATALOG_ENTRY,
      marketplace: "acme-plugins",
      marketplaceDisplayName: "Acme Plugins",
      publisherKey: "acme-plugins:example",
      publisherLabel: "Acme Plugins",
      description: "Description from an unrelated catalog entry.",
      repositoryUrl: "https://github.com/example/unrelated-catalog-plugin",
      author: {
        name: "Unrelated publisher",
        github: "unrelated-publisher",
        url: "https://github.com/unrelated-publisher",
      },
    };

    stubPluginFetch({
      plugins: [
        {
          ...GITHUB_PLUGIN,
          description: "Description from installed metadata.",
          catalogMarketplaceName: "partner-catalog",
          publisherLabel: "Partner Catalog",
          iconUrl: null,
          screenshots: [],
          collections: [],
          providerIds: [],
          icons: {},
          updateState: {},
        },
      ],
      catalog: [unrelatedCatalogEntry],
    });

    renderWithProviders(
      <Routes>
        <Route path="/settings/plugins/*" element={<RoutedPluginsView />} />
      </Routes>,
      {
        router: { initialEntries: ["/settings/plugins/github"] },
        tooltip: true,
      },
    );

    await waitFor(() => {
      expect(document.querySelector("[data-plugin-summary]")?.textContent).toBe(
        "Description from installed metadata.",
      );
    });
  });

  it("resolves an uninstalled catalog plugin and opens its install confirmation", async () => {
    stubPluginFetch({ catalog: [GITHUB_CATALOG_ENTRY] });

    renderWithProviders(
      <Routes>
        <Route
          path="/plugins/:pluginId"
          element={<PluginsView detailKey="github" />}
        />
      </Routes>,
      { router: { initialEntries: ["/plugins/github"] }, tooltip: true },
    );

    expect(await screen.findByRole("heading", { name: "GitHub" })).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Install GitHub" }).at(-1)!,
    );
    expect(
      await screen.findByRole("heading", { name: "Install GitHub?" }),
    ).toBeTruthy();
    expect(screen.getByTestId("full-trust-warning")).toBeTruthy();
  });

  it("keeps retained plugin tabs dormant until the panel opens", async () => {
    const store = createStore();
    const retained = { tabs: ["github"], activePluginId: null };
    store.set(pluginWorkspaceAtom, retained);
    stubPluginFetch({ plugins: [], catalog: [GITHUB_CATALOG_ENTRY] });
    await LazyPluginDetailPaneView.preload();

    renderWithProviders(<RoutedPluginsView />, {
      store,
      router: { initialEntries: ["/plugins"] },
      compactViewport: false,
    });

    const card = await screen.findByRole("button", {
      name: "Open GitHub details",
    });

    expect(store.get(pluginWorkspaceAtom)).toEqual(retained);
    expect(document.querySelector("[data-right-panel] h1")).toBeNull();

    fireEvent.click(card);
    expect(
      await screen.findByRole("heading", { name: "GitHub", level: 1 }),
    ).toBeTruthy();
  });

  it.each(["browse", "installed"] as const)(
    "preserves %s and restores card focus across the real app routes",
    async (mode) => {
      const installed = mode === "installed";
      const pluginName = installed ? "Local GitHub" : "GitHub";

      const searchLabel = installed
        ? "Search installed plugins"
        : "Search plugins";

      const catalogEntry = {
        ...GITHUB_CATALOG_ENTRY,
        installed,
        categoryId: "code-and-reviews",
        category: "Code & Reviews",
        author: {
          name: "Omnyo",
          github: "get-bb",
          url: "https://github.com/get-bb",
        },
      };

      stubPluginFetch({
        plugins: installed
          ? [makeInstalledPlugin({ id: "github", name: pluginName })]
          : [],
        catalog: [catalogEntry],
      });

      mockPanelMeasurements();
      renderWithProviders(
        <>
          <AppRoutes />
          <LocationProbe />
          <HistoryBackButton />
        </>,
        {
          router: {
            initialEntries: [
              installed ? "/plugins?view=installed" : "/plugins",
            ],
          },
          tooltip: true,
        },
      );

      const card = await screen.findByRole("button", {
        name: installed
          ? `${pluginName} plugin details`
          : "Open GitHub details",
      });

      const panels = Array.from(
        document.querySelectorAll<HTMLElement>("[data-panel]"),
      );

      expect(panels).toHaveLength(2);
      expect(panelWidthPercent(panels[0]!)).toBe(100);
      expect(panelWidthPercent(panels[1]!)).toBe(0);
      const search = screen.getByRole("textbox", { name: searchLabel });

      if (installed) {
        fireEvent.change(search, { target: { value: "Local GitHub" } });
      }

      card.focus();
      fireEvent.click(card);
      expect(
        await screen.findByRole("button", { name: `Close ${pluginName}` }),
      ).toBeTruthy();
      expect(screen.getByRole("textbox", { name: searchLabel })).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /^Close /u })).toHaveLength(
        1,
      );
      expect(Array.from(document.querySelectorAll("[data-panel]"))).toEqual(
        panels,
      );
      expect(screen.getByRole("textbox", { name: searchLabel })).toBe(search);

      fireEvent.click(
        screen.getByRole("button", { name: `Close ${pluginName}` }),
      );
      await waitFor(() => {
        expect(screen.getByTestId("route-path").textContent).toBe("/plugins");
        expect(screen.getByTestId("route-search").textContent).toBe(
          installed ? "?view=installed&query=Local+GitHub" : "",
        );
        expect(document.activeElement).toBe(card);

        if (installed) expect(search).toHaveProperty("value", "Local GitHub");
      });
      expect(Array.from(document.querySelectorAll("[data-panel]"))).toEqual(
        panels,
      );
      expect(panelWidthPercent(panels[0]!)).toBe(100);
      expect(panelWidthPercent(panels[1]!)).toBe(0);
      expect(screen.getByRole("textbox", { name: searchLabel })).toBe(search);

      fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
      await waitFor(() => {
        expect(screen.getByTestId("route-path").textContent).toBe(
          "/plugins/github",
        );
      });
    },
  );

  it.each([
    "/settings/plugins/github?view=installed",
    "/settings/plugins",
    "/plugins/github?view=installed",
    "/plugins?view=installed",
  ])("opens installed plugin settings from %s", async (path) => {
    const author = {
      name: "Omnyo",
      github: "get-bb",
      url: "https://github.com/get-bb",
    };

    const catalogEntries = [
      { ...GITHUB_CATALOG_ENTRY, author, installed: true },
      {
        ...GITHUB_CATALOG_ENTRY,
        entryId: "automations",
        pluginId: "automations",
        displayName: "Automations",
        author,
      },
    ];

    stubPluginFetch({
      plugins: [
        {
          ...GITHUB_PLUGIN,
          catalogMarketplaceName: "omnyo-official",
          iconUrl: null,
          screenshots: [],
          collections: [],
          providerIds: [],
          icons: {},
          updateState: {},
        },
      ],
      catalog: catalogEntries,
    });

    renderWithProviders(
      <Routes>
        <Route path="/plugins/*" element={<RoutedPluginsView />} />
        <Route path="/settings/plugins/*" element={<RoutedPluginsView />} />
      </Routes>,
      { router: { initialEntries: [path] }, tooltip: true },
    );

    if (path === "/settings/plugins" || path === "/plugins?view=installed") {
      expect(
        await screen.findByRole("textbox", {
          name: "Search installed plugins",
        }),
      ).toBeTruthy();
      expect(screen.getByTestId("route-path").textContent).toBe(
        path.split("?")[0],
      );

      const pluginButton = await screen.findByRole("button", {
        name: "GitHub plugin details",
      });

      fireEvent.click(pluginButton);
    }

    const relatedPluginButton = await screen.findByRole("button", {
      name: "Open Automations details",
    });

    expect(screen.getAllByText("GitHub", { selector: "h1" })).toHaveLength(1);
    fireEvent.click(relatedPluginButton);
    await waitFor(() => {
      expect(screen.getByTestId("route-path").textContent).toBe(
        "/plugins/automations",
      );
    });
    expect(screen.getByTestId("route-search").textContent).toBe(
      "?view=installed",
    );
    expect(
      await screen.findByRole("button", { name: "Close Automations" }),
    ).toBeTruthy();
  });

  it("opens an author from a card and returns to the prior Browse filters", async () => {
    const author = {
      name: "bb",
      github: "get-bb",
      url: "https://github.com/get-bb",
    };

    const catalogEntries = [
      {
        ...GITHUB_CATALOG_ENTRY,
        categoryId: "code-and-reviews",
        category: "Code & Reviews",
        author,
      },
      {
        ...GITHUB_CATALOG_ENTRY,
        entryId: "automations",
        pluginId: "automations",
        displayName: "Automations",
        categoryId: "tasks-and-workflows",
        category: "Tasks & Workflows",
        author,
      },
    ];

    stubPluginFetch({ catalog: catalogEntries });

    renderWithProviders(
      <>
        <Routes>
          <Route path="/plugins/*" element={<RoutedPluginsView />} />
        </Routes>
        <HistoryBackButton />
      </>,
      {
        router: {
          initialEntries: [
            "/plugins?category=code-and-reviews&sort=recently-added",
          ],
        },
        tooltip: true,
      },
    );

    fireEvent.click((await screen.findAllByRole("link", { name: "bb" }))[0]!);
    expect(
      await screen.findByRole("heading", { name: /^bb\s*\d+ plugins?$/u }),
    ).toBeTruthy();

    let params = new URLSearchParams(
      screen.getByTestId("route-search").textContent ?? "",
    );

    expect(params.get("author")).toBe("14:omnyo-official:github:get-bb");
    expect(params.getAll("category")).toEqual(["code-and-reviews"]);
    expect(params.get("sort")).toBe("recently-added");

    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: /^bb\s*\d+ plugins?$/u }),
      ).toBeNull();
    });
    params = new URLSearchParams(
      screen.getByTestId("route-search").textContent ?? "",
    );
    expect(params.has("author")).toBe(false);
    expect(params.getAll("category")).toEqual(["code-and-reviews"]);
    expect(params.get("sort")).toBe("recently-added");

    fireEvent.click((await screen.findAllByRole("link", { name: "bb" }))[0]!);

    const card = await screen.findByRole("button", {
      name: "Open GitHub details",
    });

    card.focus();
    fireEvent.click(card);
    expect(
      await screen.findByRole("heading", { name: "More from this author" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close GitHub" }));
    await waitFor(() => expect(document.activeElement).toBe(card));
  });

  it("routes the detail author link to the restored author page", async () => {
    const author = {
      name: "bb",
      github: "get-bb",
      url: "https://github.com/get-bb",
    };

    const catalogEntries = [
      { ...GITHUB_CATALOG_ENTRY, author },
      {
        ...GITHUB_CATALOG_ENTRY,
        entryId: "automations",
        pluginId: "automations",
        displayName: "Automations",
        author,
      },
    ];

    stubPluginFetch({ catalog: catalogEntries });

    renderWithProviders(
      <Routes>
        <Route path="/plugins/*" element={<RoutedPluginsView />} />
      </Routes>,
      { router: { initialEntries: ["/plugins/github"] }, tooltip: true },
    );

    expect(
      await screen.findByRole("heading", { name: "More from this author" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Official").length).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("link", { name: /^bb\s*Opens in a new tab$/u })
        .getAttribute("href"),
    ).toBe("https://github.com/get-bb");
    const authorLinks = screen.getAllByRole("link", { name: "bb" });
    fireEvent.click(authorLinks.at(-1)!);
    await waitFor(() => {
      expect(screen.getByTestId("route-path").textContent).toBe("/plugins");
    });
    expect(
      await screen.findByRole("heading", { name: /^bb\s*\d+ plugins?$/u }),
    ).toBeTruthy();
    expect(
      new URLSearchParams(
        screen.getByTestId("route-search").textContent ?? "",
      ).get("author"),
    ).toBe("14:omnyo-official:github:get-bb");
  });
});

describe("hosted plugin attribution", () => {
  function renderInstalled(plugin: PluginListItem) {
    renderPluginDetail({ plugin, openSourceDisabled: false });
  }

  it("marks a local checkout of a hosted plugin Official and links its original author and source", () => {
    renderInstalled(
      makePluginListItem({
        id: "workspace-github",
        name: "Workspace GitHub",
        source: "path:/Users/you/projects/omnyo-plugins/workspace-github",
        rootDir: "/Users/you/projects/omnyo-plugins/workspace-github",
        official: true,
        author: {
          name: "bb",
          github: "get-bb",
          url: "https://github.com/get-bb",
        },
        repositoryUrl: "https://github.com/get-bb/bb/tree/HEAD/plugins/github",
      }),
    );

    const header = screen.getByRole("heading", {
      name: "Workspace GitHub",
    }).parentElement?.parentElement;

    if (!header) throw new Error("Plugin header missing");
    expect(within(header).getByText("bb")).toBeTruthy();
    expect(within(header).getByText("Official")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /^bb\s*Opens in a new tab$/u })
        .getAttribute("href"),
    ).toBe("https://github.com/get-bb");
    expect(
      screen
        .getByRole("link", {
          name: /^github\.com\/get-bb\/bb\/tree\/HEAD\/plugins\/github/u,
        })
        .getAttribute("href"),
    ).toBe("https://github.com/get-bb/bb/tree/HEAD/plugins/github");
    expect(screen.getByRole("button", { name: "Open source" })).toBeTruthy();
  });

  it("leaves a plugin Omnyo does not host unbadged", () => {
    renderInstalled(
      makePluginListItem({
        author: { name: "Pat Lee", github: "patlee", url: null },
      }),
    );

    expect(screen.getAllByText("Pat Lee").length).toBeGreaterThan(0);
    expect(screen.queryByText("Official")).toBeNull();
    expect(
      screen.queryByRole("link", { name: /Opens in a new tab/u }),
    ).toBeNull();
  });
});

describe("plugin removal confirmation", () => {
  it("warns that removing a local plugin deletes its settings, secrets, and schedules and names the move path", async () => {
    const localPlugin = {
      id: "github",
      source: "path:/Users/you/src/omnyo-plugin-github",
      rootDir: "/Users/you/src/omnyo-plugin-github",
      version: "0.1.0",
      provenance: "direct",
      removable: true,
      isOrphanedBuiltin: false,
      publisherLabel: null,
      sourceDisplay: "path · /Users/you/src/omnyo-plugin-github",
      updateState: {},
      enabled: true,
      description: "Browse GitHub issues and pull requests in Omnyo.",
      name: "GitHub",
      icon: "Github",
      iconUrl: null,
      status: "running",
      statusDetail: null,
      handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
      services: [],
      schedules: [],
      cliCommand: null,
      capabilities: [],
      hasSettings: false,
      app: { hasApp: false, bundle: null },
      logoUrl: null,
      logoDarkUrl: null,
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/v1/plugins") {
          return new Response(
            JSON.stringify({ enabled: true, plugins: [localPlugin] }),
            { headers: { "content-type": "application/json" } },
          );
        }

        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    renderWithProviders(
      <Routes>
        <Route
          path="/plugins/:pluginId"
          element={<PluginsView detailKey="github" />}
        />
      </Routes>,
      { router: { initialEntries: ["/plugins/github"] }, tooltip: true },
    );

    expect(await screen.findByRole("heading", { name: "GitHub" })).toBeTruthy();
    // INVARIANT: JSDOM places the panel separator at the default pointer coordinates (0, 0).
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "GitHub actions" }),
      { button: 0, pointerType: "mouse", clientX: 900, clientY: 40 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Remove from Omnyo" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Remove plugin from Omnyo?" }),
    ).toBeTruthy();
    const description = screen.getByText(/Remove "github" from Omnyo/);
    expect(description.textContent).toContain(
      "delete its settings, secrets, and schedules",
    );
    expect(description.textContent).toContain("source files stay on disk");
    expect(description.textContent).toContain("install the new path instead");
  });
});

describe("PluginDetail banner precedence", () => {
  const managedPlugin: PluginListItem = {
    ...GITHUB_PLUGIN,
    source: "npm:@example/github@^1.0.0",
    provenance: "direct",
    catalogEntryId: null,
    publisherLabel: null,
  };

  const collision: PluginListItem = {
    ...managedPlugin,
    status: "degraded",
    statusDetail: "service issue-sync did not stop",
    handlerStats: {
      ...managedPlugin.handlerStats,
      errorCount: 3,
    },
    updateState: {
      ...EMPTY_PLUGIN_UPDATE_STATE,
      availableVersion: "1.5.0",
      blockedVersion: "2.0.0",
      blockedReasons: ["Requires a newer Omnyo."],
      lastFailure: {
        version: "1.4.5",
        at: null,
        detail: "The plugin failed to load after the update.",
      },
    },
  };

  it("renders only current health and keeps diagnostics out of user copy", () => {
    renderWithProviders(
      <PluginDetailBanners
        plugin={collision}
        catalogEntries={[]}
        onOpenPlugin={vi.fn()}
      />,
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain("service that is still stopping");
    expect(alerts[0]?.textContent).toContain("Wait, then reload.");
    expect(alerts[0]?.textContent).toContain("service issue-sync did not stop");
    expect(alerts[0]?.textContent).not.toContain("handler");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  });

  it("does not promote cumulative handler diagnostics into a page banner", () => {
    renderWithProviders(
      <PluginDetailBanners
        plugin={{
          ...managedPlugin,
          handlerStats: { ...managedPlugin.handlerStats, errorCount: 3 },
        }}
        catalogEntries={[]}
        onOpenPlugin={vi.fn()}
      />,
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("does not treat a cleanup failure from an active frontend as a startup failure", () => {
    const activeWithCleanupFailure = {
      pluginId: "github",
      status: "active",
      active: { generation: 2, hash: "v2", contentScriptIds: ["sync"] },
      lastFailure: {
        phase: "dispose",
        message: "old generation cleanup failed",
        scriptId: "sync",
      },
    } satisfies PluginFrontendDiagnostic;

    const failedToLoad = {
      pluginId: "github",
      status: "failed",
      active: null,
      lastFailure: {
        phase: "load",
        message: "bundle import failed",
        scriptId: null,
      },
    } satisfies PluginFrontendDiagnostic;

    expect(
      pluginFrontendDiagnosticRequiresFailureBanner(activeWithCleanupFailure),
    ).toBe(false);
    expect(pluginFrontendDiagnosticRequiresFailureBanner(failedToLoad)).toBe(
      true,
    );
  });
});

describe("PluginDetail runtime health", () => {
  function renderRuntimeStatus(
    status: Extract<
      PluginListItem["status"],
      | "starting"
      | "error"
      | "incompatible"
      | "missing"
      | "needs-configuration"
      | "degraded"
    >,
    overrides: Partial<PluginListItem> = {},
  ) {
    return renderPluginDetail(
      {
        plugin: {
          ...GITHUB_PLUGIN,
          source: "builtin:github",
          provenance: "builtin",
          catalogEntryId: null,
          publisherLabel: "Omnyo Official",
          status,
          statusDetail: "The runtime reported a problem.",
          ...overrides,
        },
      },
      { showBanners: true },
    );
  }

  it("shows startup as a neutral status without failure recovery", () => {
    renderRuntimeStatus("starting", { statusDetail: null });
    expect(screen.getByRole("status").textContent).toContain(
      "Plugin “GitHub” is starting",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("lifts a failed runtime status into a destructive alert above the content", () => {
    const { container } = renderRuntimeStatus("error");
    const alert = screen.getByRole("alert");

    expect(alert.textContent).toContain("Plugin “GitHub” failed to start");
    expect(alert.textContent).toContain("The runtime reported a problem.");
    expect(alert.textContent).not.toContain("Try reloading it.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();

    const about = container.querySelector(
      '[data-resource-detail-section="overview"]',
    ) as HTMLElement;

    expect(
      alert.compareDocumentPosition(about) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("offers Reload for degraded runtime status and keeps diagnostics out of the banner", () => {
    renderRuntimeStatus("degraded", {
      statusDetail: "service issue-sync did not stop",
      handlerStats: {
        ...GITHUB_PLUGIN.handlerStats,
        errorCount: 3,
      },
    });

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    const alertText = alerts[0]?.textContent;
    expect(alertText).toContain("service that is still stopping");
    expect(alertText).toContain("Wait, then reload.");
    expect(alertText).toContain("service issue-sync did not stop");
    expect(alertText).not.toContain("handler");
    expect(alertText).not.toContain("Restart Omnyo");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it.each([
    [
      "incompatible",
      "isn’t compatible with this version of Omnyo",
      "Update Omnyo.",
    ],
    ["missing", "is missing its files", "Update or reinstall Omnyo."],
  ] as const)(
    "explains the %s condition and a supported recovery without offering Reload",
    (status, condition, recovery) => {
      renderRuntimeStatus(status);

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(condition);
      expect(alert.textContent).toContain(recovery);
      expect(alert.textContent).toContain("The runtime reported a problem.");
      expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    },
  );

  it("sends needs-configuration to the plugin settings page instead of Reload", () => {
    renderRuntimeStatus("needs-configuration", {
      statusDetail: "An API token is required.",
      hasSettings: true,
    });

    const alert = screen.getByRole("alert");
    expect(alert.querySelector("p")?.textContent).toContain(
      "Plugin “GitHub” needs configuration",
    );
    expect(alert.textContent).toContain("An API token is required.");

    const settingsLink = within(alert).getByRole("link", {
      name: "Open settings",
    });

    expect(settingsLink.getAttribute("href")).toBe("/settings/plugins/github");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("offers Reload when required configuration lives outside Settings", () => {
    renderRuntimeStatus("needs-configuration", {
      statusDetail: "Set GITHUB_TOKEN in the server environment.",
      hasSettings: false,
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Set GITHUB_TOKEN in the server environment.",
    );
    expect(alert.textContent).toContain(
      "Complete the required settings, then reload.",
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(
      within(alert).queryByRole("link", { name: "Open settings" }),
    ).toBeNull();
  });

  it("links to a settings page contributed by the plugin frontend and keeps Reload", () => {
    setPluginSlotRegistrations(
      "github",
      makePluginRegistrationSet({
        settingsSections: [
          { id: "accounts", title: "Accounts", component: () => null },
        ],
        navPanels: [],
        threadPanelActions: [],
        composerCustomizations: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
        messageDirectives: [],
      }),
    );

    renderRuntimeStatus("needs-configuration", {
      statusDetail: "Add and enable an account.",
      hasSettings: false,
    });

    const alert = screen.getByRole("alert");

    const settingsLink = within(alert).getByRole("link", {
      name: "Open settings",
    });

    expect(settingsLink.getAttribute("href")).toBe("/settings/plugins/github");
    expect(within(alert).getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("does not offer a settings link for other runtime failures", () => {
    setPluginSlotRegistrations(
      "github",
      makePluginRegistrationSet({
        settingsSections: [
          { id: "accounts", title: "Accounts", component: () => null },
        ],
        navPanels: [],
        threadPanelActions: [],
        composerCustomizations: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
        messageDirectives: [],
      }),
    );

    renderRuntimeStatus("error");

    const alert = screen.getByRole("alert");
    expect(
      within(alert).queryByRole("link", { name: "Open settings" }),
    ).toBeNull();
    expect(within(alert).getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("reloads the affected plugin and reflects its pending state", async () => {
    let resolveReload: ((response: Response) => void) | undefined;

    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveReload = resolve;
        }),
    );

    vi.stubGlobal("fetch", fetchMock);
    const { queryClient } = renderRuntimeStatus("error");
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/plugins/reload?id=github",
        expect.objectContaining({ method: "POST" }),
      );
    });
    const pending = screen.getByRole("button", { name: "Reloading…" });
    expect(pending.getAttribute("disabled")).not.toBeNull();

    resolveReload?.(
      new Response(JSON.stringify({ ok: true, plugins: [] }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["plugin-list"] });
    });
  });
});

describe("PluginDetail capability inventory", () => {
  it("lists each contributed capability and keeps health separate", async () => {
    const EmptySlot = () => null;
    setPluginSlotRegistrations(
      "capability-demo",
      makePluginRegistrationSet({
        settingsSections: [
          {
            id: "preferences",
            title: "Advanced preferences",
            component: EmptySlot,
          },
        ],
        navPanels: [
          {
            id: "run-monitor",
            title: "Run monitor",
            icon: "Workflow",
            path: "runs",
            component: EmptySlot,
          },
        ],
        threadPanelActions: [],
        composerCustomizations: [
          {
            id: "prompt-tools",
            actions: [{ id: "enhance-prompt", component: EmptySlot }],
          },
        ],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
        messageDirectives: [],
      }),
    );

    const plugin = {
      ...GITHUB_PLUGIN,
      id: "capability-demo",
      name: "Capability demo",
      source: "path:/plugins/capability-demo",
      provenance: "direct" as const,
      catalogEntryId: null,
      publisherLabel: null,
      sourceDisplay: "Local path",
      hasSettings: true,
      cliCommand: {
        name: "capability",
        summary: "Inspect contributed capabilities.",
      },
      capabilities: [
        {
          kind: "skill",
          id: "review",
          label: "review",
          detail: "Review repository changes.",
        },
        {
          kind: "agent-tool",
          id: "fetch_issues",
          label: "fetch_issues",
          detail: "Fetches repository issues.",
        },
        {
          kind: "thread-integration",
          id: "pull-request-mentions",
          label: "Pull request mentions",
          detail: "Displays pull request references.",
        },
        {
          kind: "theme",
          id: "github.dark",
          label: "GitHub Dark",
          detail: "A dark GitHub-inspired theme.",
        },
      ],
      services: [
        { name: "watch", state: "running" as const },
        { name: "restart", state: "backoff" as const },
        { name: "sync", state: "stopped" as const },
      ],
      schedules: [
        {
          name: "daily-cleanup",
          cron: "0 9 * * *",
          nextRunAt: 1_800_000_000_000,
          lastRunAt: null,
          lastStatus: null,
          lastError: null,
        },
        {
          name: "in-progress",
          cron: "0 10 * * *",
          nextRunAt: 1_800_000_000_000,
          lastRunAt: null,
          lastStatus: "running" as const,
          lastError: null,
        },
        {
          name: "completed",
          cron: "0 11 * * *",
          nextRunAt: 1_800_000_000_000,
          lastRunAt: null,
          lastStatus: "ok" as const,
          lastError: null,
        },
        {
          name: "failed",
          cron: "0 12 * * *",
          nextRunAt: 1_800_000_000_000,
          lastRunAt: null,
          lastStatus: "error" as const,
          lastError: "Timed out",
        },
      ],
    } satisfies PluginListItem;

    const { container } = renderPluginDetail({ plugin });

    const includes = container.querySelector(
      '[data-resource-detail-section="includes"]',
    );

    expect(includes).not.toBeNull();
    const inventory = within(includes as HTMLElement);
    const table = includes?.querySelector("table");
    expect(table).not.toBeNull();

    expect(
      includes?.querySelector("[data-plugin-capability-group]"),
    ).toBeNull();

    for (const text of [
      "Run monitor",
      "Adds a page to the app sidebar.",
      "enhance-prompt",
      "Adds an action beside the thread composer.",
      "omnyo capability",
      "Inspect contributed capabilities.",
      "review",
      "Review repository changes.",
      "fetch_issues",
      "Fetches repository issues.",
      "Pull request mentions",
      "Displays pull request references.",
      "GitHub Dark",
      "A dark GitHub-inspired theme.",
    ]) {
      expect(inventory.getByText(text)).toBeTruthy();
    }

    expect(inventory.queryByText("Advanced preferences")).toBeNull();
    expect(inventory.queryByText("API token")).toBeNull();
    expect(inventory.queryByText("watch")).toBeNull();
    expect(inventory.queryByText("daily-cleanup")).toBeNull();
    expect(includes?.textContent).not.toContain("2 background services");

    const commandGlyph = inventory.getByRole("img", { name: "Command" });
    fireEvent.pointerMove(commandGlyph);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Command");

    const [services, schedules] = Array.from(
      container.querySelectorAll('[data-resource-detail-section="activity"]'),
    ) as HTMLElement[];

    expect(schedules).toBeTruthy();
    expect(container.textContent).not.toContain("Health");

    const serviceSection = within(services as HTMLElement);

    const serviceTable = serviceSection.getByRole("table", {
      name: "Background services",
    });

    const serviceTableQueries = within(serviceTable);
    expect(
      serviceTableQueries
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Status", "Service"]);

    for (const name of ["watch", "restart", "sync"]) {
      expect(serviceTableQueries.getByRole("rowheader", { name })).toBeTruthy();
    }

    expect(serviceTableQueries.queryByText("daily-cleanup")).toBeNull();

    for (const label of ["Running", "Restarting", "Stopped"]) {
      expect(serviceTableQueries.getByText(label)).toBeTruthy();
    }

    expect(
      serviceTableQueries.getByText("Running").getAttribute("class"),
    ).toContain("animate-shine");
    expect(
      serviceTableQueries.getByText("Restarting").getAttribute("class"),
    ).toContain("animate-shine");
    const scheduleTable = within(schedules as HTMLElement);
    expect(scheduleTable.getByText("Scheduled jobs")).toBeTruthy();
    expect(scheduleTable.getByText("daily-cleanup")).toBeTruthy();
    expect(scheduleTable.getByText("in-progress")).toBeTruthy();
    expect(scheduleTable.getByText("completed")).toBeTruthy();
    expect(scheduleTable.getByText("failed")).toBeTruthy();
    expect(scheduleTable.queryByText("watch")).toBeNull();

    for (const [label, icon] of [
      ["Scheduled", "Clock"],
      ["Running", "Clock"],
      ["Succeeded", "CircleCheck"],
      ["Failed", "CircleX"],
    ] as const) {
      const status = scheduleTable
        .getAllByRole("img", { name: label })
        .find(
          (element) => element.querySelector(`[data-icon="${icon}"]`) !== null,
        );

      expect(status, `${label} should use ${icon}`).toBeTruthy();
      expect(status?.getAttribute("tabindex")).toBe("0");
    }

    expect(
      scheduleTable
        .getAllByRole("img", { name: "Running" })
        .some((element) =>
          element
            .querySelector('[data-icon="Clock"]')
            ?.getAttribute("class")
            ?.includes("animate-shine-icon"),
        ),
    ).toBe(true);
  });

  it("names repeated product-titled surfaces by their actual capability", () => {
    const EmptySlot = () => null;
    setPluginSlotRegistrations(
      "simple-notes",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: EmptySlot,
          },
        ],
        threadPanelActions: [
          {
            id: "document",
            title: "Document",
            icon: "FileText",
            component: EmptySlot,
          },
        ],
        composerCustomizations: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [
          {
            id: "docs",
            title: "Markdown",
            extensions: ["md", "mdx", "markdown"],
            component: EmptySlot,
          },
        ],
        messageDirectives: [{ id: "docs", component: EmptySlot }],
      }),
    );

    renderPluginDetail({
      plugin: {
        ...GITHUB_PLUGIN,
        id: "simple-notes",
        name: "Docs",
        capabilities: [],
      },
    });

    expect(screen.getAllByText("Docs")).toHaveLength(2);

    for (const label of ["Document", "Markdown", "::docs"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });
});

describe("detail disable workspace cleanup", () => {
  it.each([false, true])(
    "preserves the workspace until disable settles (failure=%s)",
    async (fails) => {
      const store = createStore();

      const layout = {
        version: 3 as const,
        root: {
          type: "pane" as const,
          paneId: "github",
          content: {
            kind: "plugin-panel" as const,
            pluginId: "github",
            panelPath: "main",
            subPath: "",
          },
        },
        focusedPaneId: "github",
      };

      store.set(splitLayoutAtom, layout);
      store.set(maximizedPaneIdAtom, "github");
      let complete: ((response: Response) => void) | undefined;
      stubPluginFetch({
        plugins: [makeInstalledPlugin({ id: "github", name: "GitHub" })],
        onDisable: () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      });
      renderWithProviders(
        <>
          <PluginDetailPaneView pluginId="github" />
          <LocationProbe />
          <HistoryBackButton />
        </>,
        {
          router: { initialEntries: ["/skills", "/plugins/github/main"] },
          store,
          tooltip: true,
        },
      );
      fireEvent.click(
        await screen.findByRole("switch", { name: "Disable GitHub" }),
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole("switch", { name: "Enable GitHub" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      await waitFor(() => expect(complete).toBeDefined());
      expect(store.get(splitLayoutAtom)).toEqual(layout);
      await act(async () =>
        complete?.(
          fails
            ? Response.json({ error: "denied" }, { status: 500 })
            : Response.json({
                ok: true,
                plugin: makeInstalledPlugin({
                  id: "github",
                  enabled: false,
                  status: "disabled",
                }),
              }),
        ),
      );

      if (fails) {
        expect(
          await screen.findByRole("switch", { name: "Disable GitHub" }),
        ).toBeDefined();
        expect(store.get(splitLayoutAtom)).toEqual(layout);
        expect(store.get(maximizedPaneIdAtom)).toBe("github");
        expect(screen.getByTestId("route-path").textContent).toBe(
          "/plugins/github/main",
        );
      } else {
        expect(store.get(splitLayoutAtom)?.root).toMatchObject({
          content: { kind: "new-thread" },
        });
        expect(store.get(maximizedPaneIdAtom)).toBeNull();
        expect(screen.getByTestId("route-path").textContent).toBe("/");
        fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
        expect(screen.getByTestId("route-path").textContent).toBe("/skills");
      }
    },
  );
});

describe("plugin detail source and settings", () => {
  it("copies and clears only this plugin's local crashes and follows account and host changes", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { queryClient } = createQueryClientTestHarness();
    const host = "host-detail";
    const scope = pluginCrashScope(DEFAULT_SOLO_TEAM_ME, host)!;

    const setHost = (primaryHostId: string) => {
      queryClient.setQueryData(
        systemConfigQueryKey(),
        makeSystemConfig({ primaryHostId }),
      );
    };

    queryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
    setHost(host);
    recordPluginCrash(queryClient, "other", "threadList", new Error("private"));

    const { unmount } = renderPluginDetail(
      { plugin: GITHUB_PLUGIN },
      { queryClient },
    );

    expect(screen.queryByText("Recent UI crashes")).toBeNull();
    act(() =>
      recordPluginCrash(
        queryClient,
        "github",
        "appOverlay",
        new TypeError("private"),
      ),
    );
    expect(screen.getByText("App overlay · TypeError")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy crash details" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual([
      {
        at: expect.any(Number),
        kind: "TypeError",
        pluginId: "github",
        area: "App overlay",
      },
    ]);

    for (const queryKey of [teamMeQueryKey(), systemConfigQueryKey()]) {
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
      });
      expect(screen.queryByText("Recent UI crashes")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Copy crash details" }),
      ).toBeNull();
      act(() => {
        queryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
        setHost(host);
      });
      expect(await screen.findByText("App overlay · TypeError")).toBeTruthy();
    }

    let switchUser: (() => void) | undefined;

    const pending = queryClient.fetchQuery({
      queryKey: teamMeQueryKey(),
      staleTime: 0,
      queryFn: () =>
        new Promise<typeof DEFAULT_SOLO_TEAM_ME>((resolve) => {
          switchUser = () =>
            resolve({ ...DEFAULT_SOLO_TEAM_ME, userId: "second" });
        }),
    });

    expect(queryClient.isFetching({ queryKey: teamMeQueryKey() })).toBe(1);
    expect(screen.getByText("App overlay · TypeError")).toBeTruthy();
    await act(async () => {
      switchUser?.();
      await pending;
    });
    await waitFor(() =>
      expect(screen.queryByText("Recent UI crashes")).toBeNull(),
    );
    act(() => {
      queryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
      setHost("second-host");
    });
    unmount();
    renderPluginDetail({ plugin: GITHUB_PLUGIN }, { queryClient });
    expect(screen.queryByText("Recent UI crashes")).toBeNull();
    act(() => setHost(host));
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear crash history" }),
    );
    expect(screen.queryByText("Recent UI crashes")).toBeNull();
    expect(JSON.parse(localStorage.getItem(scope) ?? "null")).toEqual([
      expect.objectContaining({ pluginId: "other" }),
    ]);
    localStorage.removeItem(scope);
  });

  it("shows a local plugin's source with open and copy actions outside the overflow menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const onOpenSource = vi.fn();

    const plugin: PluginListItem = {
      ...GITHUB_PLUGIN,
      source: "path:/Users/you/src/omnyo-plugin-github",
      rootDir: "/Users/you/src/omnyo-plugin-github",
      provenance: "direct",
      catalogEntryId: null,
      publisherLabel: null,
    };

    renderPluginDetail({ plugin, openSourceDisabled: false, onOpenSource });

    const source = screen
      .getByRole("heading", { name: "Source" })
      .closest("[data-resource-detail-section]");

    expect(source).not.toBeNull();

    if (source === null) return;
    expect(
      within(source as HTMLElement).getByText("~/src/omnyo-plugin-github"),
    ).toBeTruthy();
    fireEvent.click(
      within(source as HTMLElement).getByRole("button", {
        name: "Open source",
      }),
    );
    expect(onOpenSource).toHaveBeenCalledWith(plugin);
    fireEvent.click(
      within(source as HTMLElement).getByRole("button", {
        name: "Copy plugin path: /Users/you/src/omnyo-plugin-github",
      }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        "/Users/you/src/omnyo-plugin-github",
      );
    });

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "GitHub actions" }),
    );
    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open source" })).toBeNull();
  });

  it.each([true, false])(
    "shows a single parent link for installed plugin settings (compact %s)",
    async (compactViewport) => {
      stubConfigurablePlugin("running");
      const detail = "/settings/plugins/github?view=installed";
      renderWithProviders(
        <>
          <SettingsBackLink placement="header" className="back" />
          <RoutedPluginsView />
        </>,
        { router: { initialEntries: [detail] }, compactViewport },
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "GitHub settings" }),
      );
      await screen.findByLabelText("Repository");
      expect(
        screen.queryByRole("button", { name: "Plugin details" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("link", { name: /Plugin details/ }));
      expect(routeUrl()).toBe(detail);
      expect(
        await screen.findByRole("heading", { name: "Details" }),
      ).toBeTruthy();
    },
  );

  it("opens settings in place from the detail gear and returns to details", async () => {
    stubConfigurablePlugin("running");
    renderWithProviders(
      <>
        <PluginDetailPaneView pluginId="github" />
        <LocationProbe />
        <HistoryBackButton />
      </>,
      {
        router: { initialEntries: ["/plugins/github?view=installed"] },
        tooltip: true,
      },
    );

    expect(
      await screen.findByRole("heading", { name: "Details" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Configuration" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "GitHub settings" }));
    expect(await screen.findByLabelText("Repository")).toHaveProperty(
      "value",
      "get-bb/bb",
    );
    expect(screen.getByTestId("route-search").textContent).toBe(
      "?view=installed&configure=github",
    );

    fireEvent.click(screen.getByRole("button", { name: "Plugin details" }));
    expect(
      await screen.findByRole("heading", { name: "Details" }),
    ).toBeTruthy();
    expect(screen.getByTestId("route-search").textContent).toBe(
      "?view=installed",
    );

    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    expect(await screen.findByLabelText("Repository")).toHaveProperty(
      "value",
      "get-bb/bb",
    );
  });

  function stubConfigurablePlugin(status: "running" | "needs-configuration") {
    stubPluginFetch({
      plugins: [
        makeInstalledPlugin({
          id: "github",
          name: "GitHub",
          hasSettings: true,
          status,
        }),
      ],
      settings: {
        schema: { repository: { type: "string", label: "Repository" } },
        values: { repository: "get-bb/bb" },
      },
    });
  }

  it("points the needs-configuration banner at settings in place", async () => {
    stubConfigurablePlugin("needs-configuration");
    renderWithProviders(<PluginDetailPaneView pluginId="github" />, {
      router: { initialEntries: ["/plugins/github?view=installed"] },
      tooltip: true,
    });

    const openSettings = await screen.findByRole("link", {
      name: "Open settings",
    });

    expect(openSettings.getAttribute("href")).toBe(
      "/plugins/github?view=installed&configure=github",
    );
  });

  it("opens settings in place for a legacy #configuration link", async () => {
    stubConfigurablePlugin("running");
    renderWithProviders(
      <>
        <PluginDetailPaneView pluginId="github" />
        <LocationProbe />
      </>,
      {
        router: {
          initialEntries: ["/plugins/github?view=installed#configuration"],
        },
        tooltip: true,
      },
    );

    expect(await screen.findByLabelText("Repository")).toHaveProperty(
      "value",
      "get-bb/bb",
    );
    expect(screen.getByTestId("route-search").textContent).toBe(
      "?view=installed&configure=github",
    );
  });

  it("keeps in-place settings out of the URL when the detail pane is embedded in a thread", async () => {
    stubConfigurablePlugin("running");
    renderWithProviders(
      <>
        <PluginDetailPaneView pluginId="github" />
        <LocationProbe />
      </>,
      {
        router: { initialEntries: ["/threads/thr_1?panel=files"] },
        tooltip: true,
      },
    );

    expect(
      await screen.findByRole("heading", { name: "Details" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "GitHub settings" }));
    expect(await screen.findByLabelText("Repository")).toHaveProperty(
      "value",
      "get-bb/bb",
    );
    expect(screen.getByTestId("route-path").textContent).toBe("/threads/thr_1");
    expect(screen.getByTestId("route-search").textContent).toBe("?panel=files");

    fireEvent.click(screen.getByRole("button", { name: "Plugin details" }));
    expect(
      await screen.findByRole("heading", { name: "Details" }),
    ).toBeTruthy();
    expect(screen.getByTestId("route-search").textContent).toBe("?panel=files");
  });
});
