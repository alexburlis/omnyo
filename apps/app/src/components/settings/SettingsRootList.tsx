import { Link } from "react-router-dom";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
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

const GROUPS = [
  SETTINGS_NAV_SECTIONS.slice(0, 6),
  SETTINGS_NAV_SECTIONS.slice(6, 11),
  SETTINGS_NAV_SECTIONS.slice(11),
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
      <span className="flex size-[29px] shrink-0 items-center justify-center rounded-[7px] bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]">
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
  const preference = useThemePreference();
  const isMember = useTeamMe().data?.role === "member";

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
      {isNativeIosShell() && canOpenNativeScreen() ? (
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
      {GROUPS.map((group, index) => {
        const visible = isMember
          ? group.filter((section) =>
              isMemberAllowedSettingsSection(section.id),
            )
          : group;

        return visible.length === 0 ? null : (
          <div key={index} className="overflow-hidden rounded-xl bg-card">
            {visible.map(row)}
          </div>
        );
      })}
    </div>
  );
}
