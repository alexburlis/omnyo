import { matchPath } from "react-router-dom";
import {
  getPluginsRoutePath,
  PLUGIN_DETAIL_ROUTE_PATH,
  SETTINGS_PLUGINS_ROUTE_PATH,
  AUTOMATIONS_BROWSE_ROUTE_PATH,
  AUTOMATIONS_ROUTE_PATH,
  AUTOMATION_DETAIL_ROUTE_PATH,
  AUTOMATION_EDIT_ROUTE_PATH,
  isPluginsRoutePath,
} from "@/lib/route-paths";

import { WORKFLOW_GRAPHS_PATH } from "@/lib/workflow-panel-routes";

export type ToolsSectionId = "plugins";

export const TOOLS_PAGE_BAND_CLASSES = "mx-auto w-full max-w-5xl px-4 md:px-5";

interface ToolsSectionDefinition {
  id: ToolsSectionId;
  label: string;
  to: string;
}

const TOOLS_SECTIONS = {
  plugins: {
    id: "plugins",
    label: "Plugins",
    to: getPluginsRoutePath(),
  },
} satisfies Record<ToolsSectionId, ToolsSectionDefinition>;

const TOOLS_OWNED_COLLECTION_LABEL = {
  plugins: "Installed",
} as const satisfies Record<ToolsSectionId, string>;

const TOOLS_OWNED_COLLECTION_VIEW = {
  plugins: "installed",
} as const satisfies Record<ToolsSectionId, string>;

export function getToolsOwnedCollectionRoutePath(_id: ToolsSectionId): string {
  return SETTINGS_PLUGINS_ROUTE_PATH;
}

interface ToolsBreadcrumbSegment {
  label: string;
  to?: string;
}

function resolvePluginCreateBreadcrumbs(
  pathname: string,
  search: string,
): ToolsBreadcrumbSegment[] | null {
  if (
    pathname !== TOOLS_SECTIONS.plugins.to ||
    new URLSearchParams(search).get("view") !== "create"
  ) {
    return null;
  }

  return [
    { label: "Plugins", to: getPluginsRoutePath() },
    { label: "Create a plugin" },
  ];
}

export function resolveAutomationBreadcrumbs(
  pathname: string,
  resourceLabel?: string | null,
): ToolsBreadcrumbSegment[] | null {
  const root = { label: "Workflows", to: AUTOMATIONS_ROUTE_PATH };

  if (pathname === AUTOMATIONS_BROWSE_ROUTE_PATH) {
    return [root, { label: "Browse" }];
  }

  if (belongsToRoute(pathname, WORKFLOW_GRAPHS_PATH)) {
    return [root, { label: "State machines", to: WORKFLOW_GRAPHS_PATH }];
  }

  const installedPath = `${AUTOMATIONS_ROUTE_PATH}/copies`;

  if (belongsToRoute(pathname, installedPath)) {
    return [root, { label: "Installed workflows", to: installedPath }];
  }

  if (belongsToRoute(pathname, `${AUTOMATIONS_ROUTE_PATH}/import`)) {
    return [root, { label: "Import workflow" }];
  }

  for (const pattern of [
    AUTOMATION_DETAIL_ROUTE_PATH,
    AUTOMATION_EDIT_ROUTE_PATH,
  ]) {
    const match = matchPath(pattern, pathname);

    if (!match) continue;

    return [
      root,
      { label: "Automations", to: AUTOMATIONS_ROUTE_PATH },
      {
        label:
          resourceLabel ??
          routeResourceLabel(match.params.automationId, "Automation"),
      },
    ];
  }

  if (pathname === AUTOMATIONS_ROUTE_PATH) {
    return [root];
  }

  return null;
}

function belongsToRoute(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function routeResourceLabel(value: string | undefined, fallback: string) {
  if (!value) return fallback;
  let decoded = value;

  try {
    decoded = decodeURIComponent(value);
  } catch {}

  const segments = decoded.split("/").filter(Boolean);

  return segments.at(-1) ?? fallback;
}

function sectionCrumb(id: ToolsSectionId): ToolsBreadcrumbSegment {
  const section = TOOLS_SECTIONS[id];

  return { label: section.label, to: section.to };
}

function collectionCrumb(
  id: ToolsSectionId,
  label: string = TOOLS_OWNED_COLLECTION_LABEL[id],
  to = getToolsOwnedCollectionRoutePath(id),
): ToolsBreadcrumbSegment {
  return { label, to };
}

const DETAIL_ROUTES = [
  {
    pattern: PLUGIN_DETAIL_ROUTE_PATH,
    section: "plugins",
    collection: collectionCrumb("plugins"),
    param: "pluginId",
    fallback: "Plugin",
  },
] as const;

export function resolveToolsBreadcrumbs(
  pathname: string,
  search = "",
  resourceLabel?: string | null,
): ToolsBreadcrumbSegment[] | null {
  const view = new URLSearchParams(search).get("view");

  const pluginCreateBreadcrumbs = resolvePluginCreateBreadcrumbs(
    pathname,
    search,
  );

  if (pluginCreateBreadcrumbs !== null) {
    return pluginCreateBreadcrumbs;
  }

  if (pathname === TOOLS_SECTIONS.plugins.to) {
    return [
      sectionCrumb("plugins"),
      {
        label:
          view === TOOLS_OWNED_COLLECTION_VIEW.plugins
            ? TOOLS_OWNED_COLLECTION_LABEL.plugins
            : "Browse",
      },
    ];
  }

  for (const detail of DETAIL_ROUTES) {
    const match = matchPath(detail.pattern, pathname);

    if (!match) continue;

    const collection =
      view !== TOOLS_OWNED_COLLECTION_VIEW.plugins
        ? collectionCrumb("plugins", "Browse", getPluginsRoutePath())
        : detail.collection;

    return [
      sectionCrumb(detail.section),
      collection,
      {
        label:
          resourceLabel ??
          routeResourceLabel(match.params[detail.param], detail.fallback),
      },
    ];
  }

  return null;
}

interface ResourcePageDefinition {
  id: "plugins-browse" | "plugins-installed";
  label: string;
  to: string;
}

export const PLUGIN_PAGES: readonly ResourcePageDefinition[] = [
  {
    id: "plugins-browse",
    label: "Browse plugins",
    to: TOOLS_SECTIONS.plugins.to,
  },
  {
    id: "plugins-installed",
    label: "Installed plugins",
    to: `${TOOLS_SECTIONS.plugins.to}?view=installed`,
  },
];

export function resolveToolsActivePage(
  _pathname: string,
  search = "",
): ResourcePageDefinition["id"] {
  const view = new URLSearchParams(search).get("view");

  return view === TOOLS_OWNED_COLLECTION_VIEW.plugins
    ? "plugins-installed"
    : "plugins-browse";
}

type ResourceWorkspaceHeaderMeta =
  | { kind: "section-title"; title: string }
  | { kind: "breadcrumbs"; breadcrumbs: ToolsBreadcrumbSegment[] };

export function resolvePluginsWorkspaceHeaderMeta(
  pathname: string,
  search = "",
): ResourceWorkspaceHeaderMeta | null {
  if (!isPluginsRoutePath(pathname)) return null;

  const pluginCreateBreadcrumbs = resolvePluginCreateBreadcrumbs(
    pathname,
    search,
  );

  if (pluginCreateBreadcrumbs !== null) {
    return { kind: "breadcrumbs", breadcrumbs: pluginCreateBreadcrumbs };
  }

  return { kind: "section-title", title: "Plugins" };
}
