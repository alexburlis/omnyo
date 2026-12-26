import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { SearchField } from "@omnyo/shared-ui/search-field";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import {
  SectionSidebarIcon,
  SectionSidebarLabel,
} from "@/components/sidebar/SectionSidebar";
import { canOpenNativeScreen, shellOpenNative } from "@/lib/native-shell";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import type { SettingsNavState } from "./settings-nav";
import {
  getSettingsSectionRoutePath,
  SETTINGS_NAV_GROUPS,
  type SettingsSectionId,
} from "./settings-sections";

type SettingsMenuRow = {
  icon: ReactNode;
  label: string;
} & (
  | { kind: "section"; id: SettingsSectionId; to: string }
  | { kind: "plugin"; id: string; to: string }
  | { kind: "device"; onClick: () => void }
);

export function SettingsMenu({
  layout,
  navigation,
  children,
}: {
  layout: "sidebar" | "index";
  navigation: SettingsNavState;
  children: (row: SettingsMenuRow) => ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLocaleLowerCase();
  const sidebar = layout === "sidebar";

  const icon = (name: IconName) =>
    sidebar ? (
      <SectionSidebarIcon name={name} />
    ) : (
      <Icon name={name} className="size-[17px]" aria-hidden="true" />
    );

  const groups: { heading: string; rows: SettingsMenuRow[] }[] = [];

  function addGroup(heading: string, rows: SettingsMenuRow[]) {
    const matches = rows.filter((row) =>
      row.label.toLocaleLowerCase().includes(query),
    );

    if (matches.length > 0) groups.push({ heading, rows: matches });
  }

  if (canOpenNativeScreen()) {
    addGroup("This phone", [
      {
        kind: "device",
        icon: icon("Smartphone"),
        label: "Servers and phone settings",
        onClick: () => shellOpenNative("device-settings"),
      },
    ]);
  }

  const allowed = new Set(navigation.sections.map(({ id }) => id));

  for (const [heading, sections] of Object.entries(SETTINGS_NAV_GROUPS)) {
    addGroup(
      heading,
      sections
        .filter(({ id }) => allowed.has(id))
        .map((section) => ({
          kind: "section",
          id: section.id,
          icon: icon(section.icon),
          label: section.label,
          to: getSettingsSectionRoutePath(section.id),
        })),
    );
  }

  addGroup(
    "Plugins",
    navigation.pluginEntries.map((plugin) => ({
      kind: "plugin",
      id: plugin.id,
      icon: (
        <PluginIcon
          pluginId={plugin.id}
          icon={plugin.icon}
          className={sidebar ? "size-4 shrink-0" : "size-[17px]"}
        />
      ),
      label: plugin.label,
      to: getPluginConfigurationRoutePath({ pluginId: plugin.id }),
    })),
  );

  return (
    <>
      <SearchField
        aria-label="Filter settings"
        clearOnEscape
        surface={sidebar ? "recessed" : "raised"}
        className={sidebar ? "mt-3" : undefined}
        value={filter}
        onValueChange={setFilter}
        placeholder="Filter settings…"
      />
      {groups.length === 0 ? (
        <p role="status" className="mt-4 px-3 text-sm text-subtle-foreground">
          No matching settings. Try another search.
        </p>
      ) : null}
      {groups.map(({ heading, rows }) => (
        <section
          key={heading}
          className={sidebar ? "mt-4 space-y-1" : "space-y-1.5"}
        >
          {sidebar ? (
            <SectionSidebarLabel>{heading}</SectionSidebarLabel>
          ) : (
            <h3 className="px-4 text-xs font-medium text-subtle-foreground">
              {heading}
            </h3>
          )}
          <div
            className={
              sidebar ? "space-y-0.5" : "overflow-hidden rounded-xl bg-card"
            }
          >
            {rows.map(children)}
          </div>
        </section>
      ))}
    </>
  );
}
