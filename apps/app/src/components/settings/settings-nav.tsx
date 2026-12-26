import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useHostDaemon, useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import { activatePluginDeferredSurface } from "@/lib/plugin-frontend-lazy";
import { usePluginSlots, type PluginFileOpenerSlot } from "@/lib/plugin-slots";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { isMemberAllowedSettingsSection, useTeamMe } from "@/lib/team";
import { resolveSettingsRoute } from "./settings-route";
import {
  SETTINGS_NAV_SECTIONS,
  type SettingsNavSection,
  type SettingsSectionId,
} from "./settings-sections";
import {
  buildPluginSettingsEntries,
  type PluginSettingsEntry,
} from "./plugin-settings-entries";

export interface SettingsNavState {
  activeSection: SettingsSectionId | null;
  activePluginId: string | null;
  pluginEntries: readonly PluginSettingsEntry[];
  sections: readonly SettingsNavSection[];
}

export function useSettingsNavSections(
  fileOpeners: readonly PluginFileOpenerSlot[],
): readonly SettingsNavSection[] {
  const { hasDaemon } = useHostDaemon();
  const { accessState } = useLocalHostDaemonAccess();
  const role = useTeamMe().data?.role;

  return useMemo(() => {
    if (role !== "owner") {
      return SETTINGS_NAV_SECTIONS.filter((section) =>
        isMemberAllowedSettingsSection(section.id, role),
      );
    }

    return SETTINGS_NAV_SECTIONS.filter((section) => {
      if (section.id === "files") {
        return (
          hasDaemon || accessState !== "unavailable" || fileOpeners.length > 0
        );
      }

      return true;
    });
  }, [accessState, fileOpeners.length, hasDaemon, role]);
}

export function useSettingsNavState(): SettingsNavState {
  const location = useLocation();
  useEffect(() => {
    activatePluginDeferredSurface("settings");
    activatePluginDeferredSurface("file-opener");
  }, []);
  const { fileOpeners, settingsSections } = usePluginSlots();
  const sections = useSettingsNavSections(fileOpeners);
  const canConfigurePlugins = sections.some(({ id }) => id === "plugins");
  const pluginListQuery = usePluginList({ enabled: canConfigurePlugins });

  const route = resolveSettingsRoute(location, useIsCompactViewport());
  const activePluginId = route?.kind === "plugin" ? route.pluginId : null;
  let activeSection: SettingsSectionId | null;

  switch (route?.kind) {
    case "core":
      activeSection = route.section === "index" ? null : route.section;
      break;
    case "installed":
    case "installed-detail":
      activeSection = "plugins";
      break;
    case "machine":
      activeSection = "machines";
      break;
    case "project":
      activeSection = "projects";
      break;
    case "plugin":
      activeSection = null;
      break;
    default:
      activeSection = "general";
  }

  const installedPlugins = pluginListQuery.data?.plugins;

  const pluginEntries = useMemo(
    () =>
      !canConfigurePlugins
        ? []
        : buildPluginSettingsEntries({
            installedPlugins: installedPlugins ?? [],
            settingsSections,
          }),
    [installedPlugins, settingsSections, canConfigurePlugins],
  );

  return {
    activePluginId,
    activeSection,
    pluginEntries,
    sections,
  };
}
