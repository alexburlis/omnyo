import { useCallback, useState } from "react";
import { useSidebarContentPathname } from "@/components/sidebar/sidebarScope";
import { matchPath } from "react-router-dom";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { PLUGIN_PANEL_ROUTE_PATH } from "@/lib/route-paths";

/**
 * Plugin pages whose items sit in the app sidebar keep it open: a page opened
 * from its sidebar row must not hide the list that row is in.
 */
const SIDEBAR_KEEPING_PANELS: ReadonlySet<string> = new Set([
  "canvas/p",
  "state-machines/machines",
]);

export interface PluginPageSidebarState {
  open: boolean;
  setOpen: (open: boolean) => void;
  instantTransition: boolean;
}

export function usePluginPageSidebarState(
  appOpen: boolean,
  setAppOpen: (open: boolean) => void,
): PluginPageSidebarState {
  const pathname = useSidebarContentPathname();
  const navPanelChrome = usePluginNavPanelChrome();

  const panel = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);

  const panelEntry = panel
    ? navPanelChrome.find(
        (candidate) =>
          candidate.chrome.pluginId === panel.params.pluginId &&
          candidate.chrome.path === panel.params.panelPath,
      )
    : undefined;

  const hasCustomSidebar =
    panelEntry?.panel?.experimental_sidebar !== undefined ||
    panelEntry?.chrome.hasSidebar === true;

  const keepsSidebar =
    (panel !== null &&
      SIDEBAR_KEEPING_PANELS.has(
        `${panel.params.pluginId}/${panel.params.panelPath}`,
      )) ||
    hasCustomSidebar;

  const pluginPagePath = panel && !keepsSidebar ? pathname : null;

  const [sidebarState, setSidebarState] = useState<{
    path: string | null;
    pathname: string;
    appOpen: boolean;
    open: boolean;
    source: "route" | "user";
  }>({
    path: pluginPagePath,
    pathname,
    appOpen,
    open: false,
    source: "route",
  });

  const routeChanged =
    sidebarState.path !== pluginPagePath || sidebarState.pathname !== pathname;

  if (routeChanged) {
    setSidebarState({
      path: pluginPagePath,
      pathname,
      appOpen,
      open: false,
      source: "route",
    });
  } else if (pluginPagePath === null && sidebarState.appOpen !== appOpen) {
    setSidebarState({
      path: pluginPagePath,
      pathname,
      appOpen,
      open: false,
      source: "user",
    });
  }

  const open =
    pluginPagePath === null ? appOpen : !routeChanged && sidebarState.open;

  const instantTransition =
    routeChanged ||
    (!(pluginPagePath === null && sidebarState.appOpen !== appOpen) &&
      sidebarState.source === "route");

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (pluginPagePath === null) {
        setAppOpen(nextOpen);
        setSidebarState({
          path: pluginPagePath,
          pathname,
          appOpen: nextOpen,
          open: false,
          source: "user",
        });
      } else {
        setSidebarState({
          path: pluginPagePath,
          pathname,
          appOpen,
          open: nextOpen,
          source: "user",
        });
      }
    },
    [appOpen, pathname, pluginPagePath, setAppOpen],
  );

  return { open, setOpen, instantTransition };
}

export function usePluginPageSidebar(
  appOpen: boolean,
  setAppOpen: (open: boolean) => void,
): [boolean, (open: boolean) => void] {
  const { open, setOpen } = usePluginPageSidebarState(appOpen, setAppOpen);

  return [open, setOpen];
}
