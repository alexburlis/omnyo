import { useCallback, useState } from "react";
import { useSidebarContentPathname } from "@/components/sidebar/sidebarScope";
import { matchPath } from "react-router-dom";
import { usePluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import { PLUGIN_PANEL_ROUTE_PATH } from "@/lib/route-paths";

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
    (panel?.params.pluginId === "canvas" && panel.params.panelPath === "p") ||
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
