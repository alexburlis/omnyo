import { useEffect } from "react";
import { useAtom, useAtomValue } from "jotai";
import {
  pluginNavVisiblePanelKeysAtom,
  railPinnedToolsAtom,
} from "@/components/plugin/pluginNavSidebarAtoms";
import {
  defaultPinnedToolKeys,
  togglePluginNavPanelVisibility,
} from "@/components/plugin/pluginNavSidebarOrder";
import { useUiPreferencesLoadState } from "@/lib/ui-preferences/UiPreferencesSync";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";

export function useRailToolPins(
  tools: readonly SidebarNavigationItem[],
  primaryToolKeys: readonly string[],
) {
  const [stored, setStored] = useAtom(railPinnedToolsAtom);
  const legacy = useAtomValue(pluginNavVisiblePanelKeysAtom);
  const preferencesState = useUiPreferencesLoadState();
  const keys = stored ?? defaultPinnedToolKeys(legacy, primaryToolKeys);
  const available = new Set(tools.map((tool) => tool.id));

  useEffect(() => {
    if (preferencesState !== "loaded" || stored !== null || legacy === null)
      return;

    setStored((current) => current ?? defaultPinnedToolKeys(legacy, []));
  }, [preferencesState, stored, legacy, setStored]);

  const togglePin = (key: string) => {
    setStored((current) => {
      const existing =
        current ?? defaultPinnedToolKeys(legacy, primaryToolKeys);

      return togglePluginNavPanelVisibility(
        existing,
        key,
        !existing.includes(key),
      );
    });
  };

  const movePin = (key: string, beforeKey: string) => {
    setStored((current) => {
      const existing =
        current ?? defaultPinnedToolKeys(legacy, primaryToolKeys);

      const start = existing.indexOf(key);
      const finish = existing.indexOf(beforeKey);

      if (start < 0 || finish < 0 || start === finish) return existing;
      const next = [...existing];
      next.splice(start, 1);
      next.splice(finish, 0, key);

      return next;
    });
  };

  return {
    pinnedKeys: keys.filter((key) => available.has(key)),
    togglePin,
    movePin,
  };
}
