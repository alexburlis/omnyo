/**
 * Public docs live under /docs. The plugin API is split into one page per
 * part of the app a plugin can extend, so every link says where it leads.
 * This module stays free of the surface data so the site footer can import it.
 */
export const docsPath = "/docs";

export const pluginDocsPath = "/docs/plugins";

export const pluginDocAreas = [
  {
    slug: "app-window",
    groupId: "app-shell",
    label: "App window",
    summary:
      "Sidebar rows, full-page panels, thread controls and message content.",
  },
  {
    slug: "composer",
    groupId: "composer",
    label: "Composer",
    summary:
      "Banners, menu entries, buttons and mention search in the prompt box.",
  },
  {
    slug: "command-palette",
    groupId: "command-palette",
    label: "Command palette",
    summary: "Actions that sit beside Omnyo's own commands.",
  },
  {
    slug: "home-page",
    groupId: "home",
    label: "Home page",
    summary: "A section below the home composer and a tab in its side panel.",
  },
  {
    slug: "settings",
    groupId: "settings",
    label: "Settings page",
    summary:
      "Fields Omnyo renders for your plugin, plus a section of your own.",
  },
  {
    slug: "plugin-status",
    groupId: "extensions",
    label: "Plugin status",
    summary: "Tell people when your plugin still needs configuring.",
  },
  {
    slug: "compact-drawers",
    groupId: "compact-drawers",
    label: "Compact drawers",
    summary: "The shared bottom drawer for small controls.",
  },
  {
    slug: "backend",
    groupId: "headless",
    label: "Backend",
    summary:
      "CLI commands, agent tools, background work, events and providers.",
  },
] as const;

export type PluginDocArea = (typeof pluginDocAreas)[number];

export function pluginDocPath(area: Pick<PluginDocArea, "slug">): string {
  return `${pluginDocsPath}/${area.slug}`;
}

export function pluginDocAreaBySlug(slug: string): PluginDocArea | undefined {
  return pluginDocAreas.find((area) => area.slug === slug);
}

/** Map slides use group ids; phone layouts split the app window into sub-slides. */
export function pluginDocAreaForSlide(
  slideId: string,
): PluginDocArea | undefined {
  return pluginDocAreas.find(
    (area) =>
      area.groupId === slideId || slideId.startsWith(`${area.groupId}-`),
  );
}

export const docsPaths = [
  docsPath,
  pluginDocsPath,
  ...pluginDocAreas.map(pluginDocPath),
];

export const developerLinks = [
  { href: docsPath, label: "All docs" },
  { href: pluginDocsPath, label: "Build a plugin" },
  ...pluginDocAreas.map((area) => ({
    href: pluginDocPath(area),
    label: `${area.label} API`,
  })),
];
