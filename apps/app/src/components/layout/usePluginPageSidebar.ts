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

export function usePluginPageSidebar(
  appOpen: boolean,
  setAppOpen: (open: boolean) => void,
): [boolean, (open: boolean) => void] {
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

  const [pluginSidebar, setPluginSidebar] = useState({
    path: pluginPagePath,
    open: false,
  });

  if (pluginSidebar.path !== pluginPagePath) {
    setPluginSidebar({ path: pluginPagePath, open: false });
  }

  const open =
    pluginPagePath === null
      ? appOpen
      : pluginSidebar.path === pluginPagePath && pluginSidebar.open;

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (pluginPagePath === null) setAppOpen(nextOpen);
      else setPluginSidebar({ path: pluginPagePath, open: nextOpen });
    },
    [pluginPagePath, setAppOpen],
  );

  return [open, setOpen];
}
