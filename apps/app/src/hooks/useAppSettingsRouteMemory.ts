import { useEffect, useRef } from "react";
import { matchPath, useLocation } from "react-router-dom";
import {
  getRootComposeRoutePath,
  getSettingsRoutePath,
  isToolsRoutePath,
  SETTINGS_ROUTE_PATH,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import {
  TEAM_CHAT_PLUGIN_ID,
  TEAM_CHAT_ROUTE_PATH,
  useTeamMe,
} from "@/lib/team";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";

interface AppSettingsRouteMemory {
  appRoutePath: string;
  settingsRoutePath: string;
  toolsBackRoutePath: string;
}

function getLocationRoutePath(location: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

function isSettingsRoutePath(pathname: string): boolean {
  return (
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null ||
    matchPath(LEGACY_PROJECT_SETTINGS_ROUTE_PATH, pathname) !== null
  );
}

export function useAppSettingsRouteMemory(): AppSettingsRouteMemory {
  const location = useLocation();
  const teamMe = useTeamMe().data;
  const pluginListQuery = usePluginList({ enabled: true });
  const isMember = teamMe !== undefined && teamMe.role !== "owner";
  const isChatOnlyMember = isMember && !teamMe.hasExecutionHost;

  const teamChatDisabled =
    pluginListQuery.data !== undefined &&
    !pluginListQuery.data.plugins.some(
      (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID && plugin.enabled,
    );

  const currentRoutePath = getLocationRoutePath(location);
  const isSettingsRoute = isSettingsRoutePath(location.pathname);
  const isCurrentToolsRoute = isToolsRoutePath(location.pathname);

  const defaultAppPath = isChatOnlyMember
    ? teamChatDisabled
      ? getSettingsRoutePath("machines")
      : TEAM_CHAT_ROUTE_PATH
    : getRootComposeRoutePath();

  const defaultSettingsPath = isMember
    ? getSettingsRoutePath("team")
    : SETTINGS_ROUTE_PATH;

  const hasSeenAppRouteRef = useRef(!isSettingsRoute);

  const hasSeenCoreAppRouteRef = useRef(
    !isSettingsRoute && !isCurrentToolsRoute,
  );

  const hasSeenSettingsRouteRef = useRef(isSettingsRoute);

  const lastAppRoutePathRef = useRef(
    isSettingsRoute ? defaultAppPath : currentRoutePath,
  );

  const lastCoreAppRoutePathRef = useRef(
    isSettingsRoute || isCurrentToolsRoute ? defaultAppPath : currentRoutePath,
  );

  const lastSettingsRoutePathRef = useRef(
    isSettingsRoute ? currentRoutePath : defaultSettingsPath,
  );

  useEffect(() => {
    if (isSettingsRoute) {
      hasSeenSettingsRouteRef.current = true;
      lastSettingsRoutePathRef.current = currentRoutePath;

      return;
    }

    hasSeenAppRouteRef.current = true;
    lastAppRoutePathRef.current = currentRoutePath;

    if (isCurrentToolsRoute) {
      return;
    }

    hasSeenCoreAppRouteRef.current = true;
    lastCoreAppRoutePathRef.current = currentRoutePath;
  }, [currentRoutePath, isCurrentToolsRoute, isSettingsRoute]);

  return {
    appRoutePath: isSettingsRoute
      ? hasSeenAppRouteRef.current
        ? lastAppRoutePathRef.current
        : defaultAppPath
      : currentRoutePath,
    settingsRoutePath: isSettingsRoute
      ? currentRoutePath
      : hasSeenSettingsRouteRef.current
        ? lastSettingsRoutePathRef.current
        : defaultSettingsPath,
    toolsBackRoutePath: isCurrentToolsRoute
      ? hasSeenCoreAppRouteRef.current
        ? lastCoreAppRoutePathRef.current
        : defaultAppPath
      : currentRoutePath,
  };
}
