import { useCallback, useEffect } from "react";
import { atom, useAtom } from "jotai";
import { useSidebarContentPathname } from "@/components/sidebar/sidebarScope";
import { matchPath } from "react-router-dom";
import { PLUGIN_PANEL_ROUTE_PATH } from "@/lib/route-paths";

export interface PluginPageSidebarState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/**
 * The plugin panel ("pluginId/panelPath") the owner put in Focus, which hides
 * the sidebar for that panel only. Plugin pages otherwise keep the sidebar
 * like every other page; Focus ends when the owner leaves the panel, presses
 * Escape or shows the sidebar again.
 */
const pluginPageFocusAtom = atom<string | null>(null);

export function pluginPanelFocusKey(pathname: string): string | null {
  const panel = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);

  return panel
    ? `${panel.params.pluginId ?? ""}/${panel.params.panelPath ?? ""}`
    : null;
}

export interface PluginPageFocus {
  /** The panel the sidebar shows content for can enter Focus. */
  available: boolean;
  focused: boolean;
  setFocused: (focused: boolean) => void;
}

export function usePluginPageFocus(): PluginPageFocus {
  const panelKey = pluginPanelFocusKey(useSidebarContentPathname());
  const [focusedKey, setFocusedKey] = useAtom(pluginPageFocusAtom);
  const focused = panelKey !== null && focusedKey === panelKey;

  useEffect(() => {
    if (focusedKey !== null && focusedKey !== panelKey) setFocusedKey(null);
  }, [focusedKey, panelKey, setFocusedKey]);

  const setFocused = useCallback(
    (next: boolean) => setFocusedKey(next ? panelKey : null),
    [panelKey, setFocusedKey],
  );

  return { available: panelKey !== null, focused, setFocused };
}

export function usePluginPageSidebarState(
  appOpen: boolean,
  setAppOpen: (open: boolean) => void,
): PluginPageSidebarState {
  const { focused, setFocused } = usePluginPageFocus();

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (focused) setFocused(false);
      setAppOpen(nextOpen);
    },
    [focused, setAppOpen, setFocused],
  );

  return { open: appOpen && !focused, setOpen };
}
