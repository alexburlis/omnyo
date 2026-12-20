import { createSyncedPreferenceAtom } from "@/lib/ui-preferences/synced-preference-atom";

export const pluginNavPanelOrderAtom = createSyncedPreferenceAtom(
  "sidebar.pluginPanelOrder",
);

export const pluginNavVisiblePanelKeysAtom = createSyncedPreferenceAtom(
  "sidebar.visiblePluginPanels",
);

export const railPinnedToolsAtom = createSyncedPreferenceAtom(
  "sidebar.pinnedTools",
);

export const railHiddenSpacesAtom = createSyncedPreferenceAtom(
  "sidebar.hiddenSpaces",
);

export const railItemsAtom = createSyncedPreferenceAtom("sidebar.railItems");

export const railIconSizeAtom = createSyncedPreferenceAtom(
  "sidebar.railIconSize",
);
