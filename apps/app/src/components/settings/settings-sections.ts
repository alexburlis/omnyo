import type { IconName } from "@omnyo/shared-ui/icon";
import { SETTINGS_ROUTE_PATH, getSettingsRoutePath } from "@/lib/route-paths";

export const SETTINGS_NAV_SECTIONS = [
  { icon: "Settings", id: "general", label: "General" },
  { icon: "Bot", id: "providers", label: "Providers" },
  { icon: "Palette", id: "appearance", label: "Appearance" },
  { icon: "SlidersHorizontal", id: "keyboard", label: "Keyboard" },
  { icon: "Browser", id: "browser", label: "Browser" },
  { icon: "File", id: "files", label: "Files" },
  { icon: "FolderGit", id: "projects", label: "Projects" },
  { icon: "Laptop", id: "machines", label: "Machines" },
  { icon: "Smartphone", id: "mobile", label: "Mobile" },
  { icon: "Users", id: "team", label: "Team" },
  { icon: "ShieldCheck", id: "bot-access", label: "Bot access" },
  {
    icon: "Lock",
    id: "environment-variables",
    label: "Environment variables",
  },
  { icon: "PackageReceive", id: "updates", label: "Updates" },
  { icon: "Plug02", id: "plugins", label: "Installed plugins" },
  { icon: "Puzzle", id: "marketplaces", label: "Plugin marketplaces" },
  { icon: "Archive", id: "archived", label: "Archived threads" },
] as const satisfies readonly {
  icon: IconName;
  id: string;
  label: string;
}[];

export type SettingsNavSection = (typeof SETTINGS_NAV_SECTIONS)[number];

export type SettingsSectionId = SettingsNavSection["id"];

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SETTINGS_NAV_SECTIONS.some((section) => section.id === value);
}

export function getSettingsSectionRoutePath(
  sectionId: SettingsSectionId,
  isCompactViewport = false,
): string {
  return sectionId === "general" && !isCompactViewport
    ? SETTINGS_ROUTE_PATH
    : getSettingsRoutePath(sectionId);
}
