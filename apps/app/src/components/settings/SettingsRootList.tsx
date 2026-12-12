import { useState } from "react";
import { Link } from "react-router-dom";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { useThemePreference } from "@/hooks/useTheme";
import {
  isNativeIosShell,
  canOpenNativeScreen,
  shellOpenNative,
} from "@/lib/native-shell/native-shell";
import { getSettingsRoutePath } from "@/lib/route-paths";
import { useTeamMe, isMemberAllowedSettingsSection } from "@/lib/team";
import {
  SETTINGS_NAV_SECTIONS,
  type SettingsNavSection,
} from "./settings-sections";
import { VersionOverview } from "./VersionOverview";

const GROUPS: readonly {
  heading: string;
  sections: readonly SettingsNavSection[];
}[] = [
  { heading: "Preferences", sections: SETTINGS_NAV_SECTIONS.slice(0, 6) },
  { heading: "Workspace", sections: SETTINGS_NAV_SECTIONS.slice(6, 12) },
  { heading: "Updates & plugins", sections: SETTINGS_NAV_SECTIONS.slice(12) },
];

const ROW_CLASS =
  "relative flex min-h-11 w-full items-center gap-3 px-4 text-left text-[length:calc(15px*var(--omnyo-read-scale,1))] text-foreground hover:bg-state-hover active:bg-state-active focus-visible:bg-state-active focus-visible:outline-none [&+&]:before:absolute [&+&]:before:inset-x-0 [&+&]:before:top-0 [&+&]:before:ml-[57px] [&+&]:before:h-px [&+&]:before:bg-border-hairline";

function RowContent({
  icon,
  label,
  value,
}: {
  icon: IconName;
  label: string;
  value?: string;
}) {
  return (
    <>
      <span className="flex size-[29px] shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]">
        <Icon name={icon} className="size-[17px]" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">{label}</span>
      {value ? (
        <span className="text-sm text-subtle-foreground">{value}</span>
      ) : null}
      <Icon
        name="ChevronRight"
        className="size-[13px] shrink-0 text-subtle-foreground"
        aria-hidden="true"
      />
    </>
  );
}

export function SettingsRootList() {
  const [filter, setFilter] = useState("");
  const preference = useThemePreference();
  const role = useTeamMe().data?.role;
  const normalizedFilter = filter.trim().toLocaleLowerCase();

  const appearance = { system: "System", light: "Light", dark: "Dark" }[
    preference
  ];

  const row = (section: SettingsNavSection) => (
    <Link
      key={section.id}
      aria-label={
        section.id === "appearance"
          ? `${section.label}, ${appearance}`
          : section.label
      }
      to={getSettingsRoutePath(section.id)}
      className={ROW_CLASS}
    >
      <RowContent
        icon={section.icon}
        label={section.label}
        value={section.id === "appearance" ? appearance : undefined}
      />
    </Link>
  );

  return (
    <div data-settings-root-list="" className="space-y-5 pb-4">
      <VersionOverview className="bg-card px-4 py-3" />
      <div className="relative">
        <Icon
          name="Search"
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-subtle-foreground"
        />
        <Input
          aria-label="Filter settings"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter settings…"
          className="h-9 bg-card pl-8 text-sm"
        />
      </div>
      {isNativeIosShell() &&
      canOpenNativeScreen() &&
      normalizedFilter === "" ? (
        <div className="overflow-hidden rounded-xl bg-card">
          <button
            type="button"
            className={ROW_CLASS}
            onClick={() => shellOpenNative("device-settings")}
          >
            <RowContent icon="Smartphone" label="This iPhone" />
          </button>
        </div>
      ) : null}
      {GROUPS.map((group) => {
        const roleAllowed = group.sections.filter((section) =>
          section.id === "bot-access"
            ? role === "owner"
            : role !== "member" || isMemberAllowedSettingsSection(section.id),
        );

        const visible =
          normalizedFilter === ""
            ? roleAllowed
            : roleAllowed.filter((section) =>
                section.label.toLocaleLowerCase().includes(normalizedFilter),
              );

        return visible.length === 0 ? null : (
          <section key={group.heading} className="space-y-1.5">
            <h3 className="px-4 text-xs font-medium text-subtle-foreground">
              {group.heading}
            </h3>
            <div className="overflow-hidden rounded-xl bg-card">
              {visible.map(row)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
