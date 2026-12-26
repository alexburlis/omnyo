import { Link } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";
import { useThemePreference } from "@/hooks/useTheme";
import { SettingsMenu } from "./SettingsMenu";
import { useSettingsNavState } from "./settings-nav";
import { VersionOverview } from "./VersionOverview";

const ROW_CLASS =
  "relative flex min-h-11 w-full items-center gap-3 px-4 text-left text-[length:calc(15px*var(--omnyo-read-scale,1))] text-foreground hover:bg-state-hover active:bg-state-active focus-visible:bg-state-active focus-visible:outline-none [&+&]:before:absolute [&+&]:before:inset-x-0 [&+&]:before:top-0 [&+&]:before:ml-14.25 [&+&]:before:h-px [&+&]:before:bg-border-hairline";

export function SettingsRootList() {
  const navigation = useSettingsNavState();
  const preference = useThemePreference();

  const appearance = { system: "System", light: "Light", dark: "Dark" }[
    preference
  ];

  return (
    <div data-settings-root-list="" className="space-y-5 pb-4">
      <VersionOverview className="bg-card px-4 py-3" />
      <SettingsMenu layout="index" navigation={navigation}>
        {(row) => {
          const value =
            row.kind === "section" && row.id === "appearance"
              ? appearance
              : undefined;

          const content = (
            <>
              <span className="flex size-[29px] shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]">
                {row.icon}
              </span>
              <span className="min-w-0 flex-1">{row.label}</span>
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

          return row.kind === "device" ? (
            <button
              key={row.kind}
              type="button"
              className={ROW_CLASS}
              data-testid="settings-nav-native-device"
              onClick={row.onClick}
            >
              {content}
            </button>
          ) : (
            <Link
              key={row.to}
              aria-label={value ? `${row.label}, ${value}` : row.label}
              to={row.to}
              className={ROW_CLASS}
            >
              {content}
            </Link>
          );
        }}
      </SettingsMenu>
    </div>
  );
}
