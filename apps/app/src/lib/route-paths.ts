import { matchPath } from "react-router-dom";
import {
  AUTH_CALLBACK_ROUTE_PATH,
  getSettingsMachineRoutePath,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_ARCHIVED_ROUTE_PATH,
  PROJECTLESS_ARCHIVED_ROUTE_PATH,
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGINS_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
  REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  REGISTRY_SKILLS_ROUTE_PATH,
  ROUTE_PATTERNS,
  SKILL_DETAIL_ROUTE_PATH,
  SKILLS_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  stripRoutePathSuffix,
} from "@omnyo/client-core/route-paths";

export {
  APP_ROOT_ROUTE_PATH,
  CHAT_PICKER_ROUTE_PATH,
  AUTH_CALLBACK_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
  SETTINGS_PLUGINS_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_PROJECT_ROUTE_PATH,
  PLUGINS_ROUTE_PATH,
  PLUGIN_DETAIL_ROUTE_PATH,
  SKILLS_ROUTE_PATH,
  SKILL_DETAIL_ROUTE_PATH,
  REGISTRY_SKILLS_ROUTE_PATH,
  REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  TOOLS_SKILL_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_REGISTRY_SKILLS_ROUTE_PATH,
  TOOLS_REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_PREFIX_ROUTE_PATH,
  LEGACY_TOOLS_SPLAT_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATIONS_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_BROWSE_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_EDIT_ROUTE_PATH,
  LEGACY_AUTOMATIONS_ROUTE_PATH,
  LEGACY_AUTOMATION_DETAIL_ROUTE_PATH,
  AUTOMATIONS_PLUGIN_ID,
  AUTOMATIONS_ROUTE_PATH,
  AUTOMATIONS_BROWSE_ROUTE_PATH,
  AUTOMATION_DETAIL_ROUTE_PATH,
  AUTOMATION_EDIT_ROUTE_PATH,
  LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
  PROJECTLESS_ARCHIVED_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_ARCHIVED_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
  isProjectlessProjectId,
  getRootComposeRoutePath,
  getLegacyProjectComposeRoutePath,
  getProjectComposeRoutePath,
  getSettingsRoutePath,
  getSettingsMachineRoutePath,
  getSettingsProjectRoutePath,
  getSkillsRoutePath,
  getSkillDetailRoutePath,
  getRegistrySkillDetailRoutePath,
  getPluginsRoutePath,
  getPluginDetailRoutePath,
  getPluginConfigurationRoutePath,
  getAutomationsRoutePath,
  getAutomationDetailRoutePath,
  getAutomationEditRoutePath,
  getPluginPanelRoutePath,
  getThreadRoutePath,
  isWorkspaceRoutePath,
} from "@omnyo/client-core/route-paths";

export type { ThreadRoutePathArgs } from "@omnyo/client-core/route-paths";

export const MACOS_PERMISSIONS_HASH = "#macos-permissions";

export function getMacosPermissionsRoutePath(hostId: string): string {
  return getSettingsMachineRoutePath(hostId) + MACOS_PERMISSIONS_HASH;
}

export const SKILLS_PANEL = {
  pluginId: "skill-discovery",
  path: "browse",
} as const;

export function getPluginPanelRoutePluginId(pathname: string): string | null {
  return matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname)?.params.pluginId ?? null;
}

/** These legacy URLs immediately redirect into Settings. */
export function isSettingsRedirectPath(pathname: string): boolean {
  return (
    matchPath(LEGACY_PROJECT_SETTINGS_ROUTE_PATH, pathname) !== null ||
    matchPath(PROJECT_ARCHIVED_ROUTE_PATH, pathname) !== null ||
    matchPath(PROJECTLESS_ARCHIVED_ROUTE_PATH, pathname) !== null
  );
}

interface IsRoutePathArgs {
  path: string;
}

interface ResolveRouteHrefArgs {
  currentOrigin: string;
  canonicalOrigin?: string | null;
  href: string;
}

interface RouteHrefResolution {
  path: string;
  canonicalAlias?: true;
}

export function isToolsRoutePath(pathname: string): boolean {
  return (
    isPluginsRoutePath(pathname) ||
    isSkillsRoutePath(pathname) ||
    pathname === TOOLS_ROUTE_PATH ||
    matchPath(`${TOOLS_ROUTE_PATH}/*`, pathname) !== null
  );
}

export function isPluginsRoutePath(pathname: string): boolean {
  return (
    matchPath(PLUGINS_ROUTE_PATH, pathname) !== null ||
    matchPath(PLUGIN_DETAIL_ROUTE_PATH, pathname) !== null
  );
}

export function isSkillsRoutePath(pathname: string): boolean {
  return (
    matchPath(SKILLS_ROUTE_PATH, pathname) !== null ||
    matchPath(REGISTRY_SKILLS_ROUTE_PATH, pathname) !== null ||
    matchPath(SKILL_DETAIL_ROUTE_PATH, pathname) !== null ||
    matchPath(REGISTRY_SKILL_DETAIL_ROUTE_PATH, pathname) !== null
  );
}

const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\/[^/\\\s]/iu;

export function isRoutePath({ path }: IsRoutePathArgs): boolean {
  const pathname = stripRoutePathSuffix(path);

  return ROUTE_PATTERNS.some(
    (pattern) => matchPath(pattern, pathname) !== null,
  );
}

function parseAppUrl(href: string, currentOrigin?: string): URL | null {
  if (
    href.length === 0 ||
    href.startsWith("//") ||
    /[\\\r\n\t]/u.test(href) ||
    (!href.startsWith("/") && !ABSOLUTE_HTTP_URL_PATTERN.test(href))
  ) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(href, currentOrigin);
  } catch {
    return null;
  }

  if (
    url.username !== "" ||
    url.password !== "" ||
    url.pathname.startsWith("//")
  ) {
    return null;
  }

  return url;
}

export function parseCanonicalAppOrigin(
  serverUrl: string | undefined,
): string | null {
  return serverUrl ? (parseAppUrl(serverUrl)?.origin ?? null) : null;
}

export function resolveRouteHref({
  currentOrigin,
  canonicalOrigin,
  href,
}: ResolveRouteHrefArgs): RouteHrefResolution | null {
  const url = parseAppUrl(href, currentOrigin);

  if (
    url === null ||
    (url.origin !== currentOrigin &&
      (url.origin !== canonicalOrigin ||
        matchPath(AUTH_CALLBACK_ROUTE_PATH, url.pathname) !== null)) ||
    !isRoutePath({ path: url.pathname })
  ) {
    return null;
  }

  return {
    path: `${url.pathname}${url.search}${url.hash}`,
    ...(url.origin !== currentOrigin && { canonicalAlias: true as const }),
  };
}
