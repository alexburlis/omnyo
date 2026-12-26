import { useLayoutEffect, useRef } from "react";
import { atom, useStore } from "jotai";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  matchPath,
  parsePath,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  getRootComposeRoutePath,
  getSettingsRoutePath,
  isSettingsRedirectPath,
  isToolsRoutePath,
  SETTINGS_ROUTE_PATH,
  APP_ROOT_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
} from "@/lib/route-paths";
import {
  TEAM_CHAT_PLUGIN_ID,
  TEAM_CHAT_ROUTE_PATH,
  useTeamMe,
} from "@/lib/team";
import { findRouteReturn } from "@/lib/app-route-history";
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

export function isSettingsRoutePath(path: string): boolean {
  const { pathname = "" } = parsePath(path);

  return (
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null ||
    isSettingsRedirectPath(pathname)
  );
}

const pendingSettingsExit = atom<{ key: string; path: string } | null>(null);

export function useSettingsNavigate() {
  const store = useStore();
  const location = useLocation();
  const navigate = useNavigate();

  return (path: string, intent: "open" | "back" = "open") => {
    if (getLocationRoutePath(location) === path) return;

    const returning =
      isSettingsRoutePath(location.pathname) &&
      (intent === "back" || !isSettingsRoutePath(path));

    if (returning) {
      const target = findRouteReturn(
        location.key,
        intent === "back" && !parsePath(path).search
          ? (url) => matchPath(path, parsePath(url).pathname ?? "") !== null
          : (url) => url === path,
        isSettingsRoutePath,
      );

      if (target?.kind === "match") {
        void navigate(target.delta);

        return;
      }

      if (target?.kind === "first" && intent !== "back") {
        store.set(pendingSettingsExit, { key: target.key, path });
        void navigate(target.delta);

        return;
      }
    }

    void navigate(path, { replace: returning });
  };
}

export function useAppSettingsRouteMemory(): AppSettingsRouteMemory {
  const store = useStore();
  const navigate = useNavigate();
  const compact = useIsCompactViewport();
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

  const lastApp = useRef<string | null>(null);
  const lastCoreApp = useRef<string | null>(null);
  const lastSettings = useRef<string | null>(null);

  useLayoutEffect(() => {
    const pending = store.get(pendingSettingsExit);

    if (pending) {
      store.set(pendingSettingsExit, null);

      if (location.key === pending.key && isSettingsRoute) {
        void navigate(pending.path, { replace: true });

        return;
      }
    }

    if (isSettingsRoute) {
      lastSettings.current = currentRoutePath;

      return;
    }

    lastApp.current = currentRoutePath;

    if (!isCurrentToolsRoute) lastCoreApp.current = currentRoutePath;
  }, [
    currentRoutePath,
    isCurrentToolsRoute,
    isSettingsRoute,
    location.key,
    navigate,
    store,
  ]);

  function appDestination(previous: string | null) {
    if (!previous) return defaultAppPath;

    if (!isChatOnlyMember) return previous;

    const { pathname = "" } = parsePath(previous);

    if (
      [
        APP_ROOT_ROUTE_PATH,
        THREAD_DETAIL_ROUTE_PATH,
        PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
        LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
      ].some((pattern) => matchPath(pattern, pathname))
    )
      return defaultAppPath;

    if (teamChatDisabled && pathname === TEAM_CHAT_ROUTE_PATH)
      return defaultAppPath;

    return previous;
  }

  return {
    appRoutePath: isSettingsRoute
      ? appDestination(lastApp.current)
      : currentRoutePath,
    settingsRoutePath: isSettingsRoute
      ? currentRoutePath
      : compact
        ? SETTINGS_ROUTE_PATH
        : (lastSettings.current ?? defaultSettingsPath),
    toolsBackRoutePath: isCurrentToolsRoute
      ? appDestination(lastCoreApp.current)
      : currentRoutePath,
  };
}
