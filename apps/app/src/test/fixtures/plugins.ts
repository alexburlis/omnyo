import type { InstalledPlugin } from "@omnyo/server-contract";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import type { PluginRegistrationSet } from "@/lib/plugin-slots";

type PluginListItemOverrides = Omit<
  Partial<PluginListItem>,
  "app" | "handlerStats" | "updateState"
> & {
  app?: Partial<PluginListItem["app"]>;
  handlerStats?: Partial<PluginListItem["handlerStats"]>;
  updateState?: Partial<PluginListItem["updateState"]>;
};

type InstalledPluginOverrides = Omit<
  Partial<InstalledPlugin>,
  "app" | "handlerStats"
> & {
  app?: Partial<InstalledPlugin["app"]>;
  handlerStats?: Partial<InstalledPlugin["handlerStats"]>;
};

export function makePluginRegistrationSet(
  overrides: Partial<PluginRegistrationSet> = {},
): PluginRegistrationSet {
  return {
    homepageSections: [],
    settingsSections: [],
    appOverlays: [],
    sidebarFooterCards: [],
    titleBarCenters: [],
    sidebarEntries: [],
    navPanels: [],
    threadPanelActions: [],
    newThreadPanelActions: [],
    composerCustomizations: [],
    pendingInteractions: [],
    sidebarFooterActions: [],
    threadLists: [],
    threadHeaderActions: [],
    threadInfoSections: [],
    needsYouSources: [],
    threadViews: [],
    threadActions: [],
    browserToolbarActions: [],
    fileOpeners: [],
    sourceCodeRenderers: [],
    diffRenderers: [],
    messageDirectives: [],
    codeFenceRenderers: [],
    messageActions: [],
    commandPaletteActions: [],
    paletteProviders: [],
    providerIcons: [],
    timelineRenderers: [],
    ...overrides,
  };
}

export function makePluginListItem(
  overrides: PluginListItemOverrides = {},
): PluginListItem {
  const plugin: PluginListItem = {
    id: "plugin-test",
    source: "path:/plugins/plugin-test",
    rootDir: "/plugins/plugin-test",
    version: "0.1.0",
    enabled: true,
    status: "running",
    statusDetail: null,
    description: null,
    name: "Test plugin",
    shortName: null,
    icon: null,
    compactIconUrl: null,
    logoUrl: null,
    logoDarkUrl: null,
    hasSettings: false,
    provenance: "direct",
    removable: true,
    isOrphanedBuiltin: false,
    catalogEntryId: null,
    catalogMarketplaceName: null,
    publisherLabel: null,
    official: false,
    repositoryUrl: null,
    sourceDisplay: "path · /plugins/plugin-test",
    updateState: {
      outcome: null,
      detail: null,
      availableVersion: null,
      blockedVersion: null,
      blockedReasons: [],
      lastCheckAt: null,
      lastFailure: null,
    },
    handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
    services: [],
    schedules: [],
    cliCommand: null,
    capabilities: [],
    app: { hasApp: false, bundle: null },
  };

  return {
    ...plugin,
    ...overrides,
    app: { ...plugin.app, ...overrides.app },
    handlerStats: { ...plugin.handlerStats, ...overrides.handlerStats },
    updateState: { ...plugin.updateState, ...overrides.updateState },
  };
}

export function makeInstalledPlugin(
  overrides: InstalledPluginOverrides = {},
): InstalledPlugin {
  const plugin: InstalledPlugin = {
    id: "plugin-test",
    source: "path:/plugins/plugin-test",
    rootDir: "/plugins/plugin-test",
    version: "0.1.0",
    provenance: "direct",
    removable: true,
    isOrphanedBuiltin: false,
    publisherLabel: null,
    official: false,
    repositoryUrl: null,
    sourceDisplay: "path · /plugins/plugin-test",
    updateState: {},
    enabled: true,
    description: null,
    name: "Test plugin",
    shortName: null,
    screenshots: [],
    collections: [],
    icon: null,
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
    providerIds: [],
    icons: {},
  };

  return {
    ...plugin,
    ...overrides,
    app: { ...plugin.app, ...overrides.app },
    handlerStats: { ...plugin.handlerStats, ...overrides.handlerStats },
  };
}

export function makeCatalogPluginEntry(
  overrides: Partial<PluginCatalogSearchEntry> = {},
): PluginCatalogSearchEntry {
  return {
    entryId: "plugin-test",
    marketplace: "omnyo-official",
    pluginId: "plugin-test",
    displayName: "Test plugin",
    description: "Test plugin description",
    icon: null,
    iconUrl: null,
    iconTinted: false,
    category: "Developer tools",
    screenshots: [],
    collections: [],
    source: "builtin:plugin-test",
    repositoryUrl: null,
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
    ...overrides,
  };
}
