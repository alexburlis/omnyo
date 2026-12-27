import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  SectionSidebarActionRow,
  SectionSidebarRow,
} from "@/components/sidebar/SectionSidebar";
import { canOpenNativeScreen } from "@/lib/native-shell";
import { getSettingsRouteIntent } from "@/views/settings-route-splits";
import { SettingsAccountHeader } from "./SettingsAccountHeader";
import { SettingsMenu } from "./SettingsMenu";
import { useSettingsNavState, type SettingsNavState } from "./settings-nav";
import { VersionOverview } from "./VersionOverview";

interface SettingsSidebarContentProps {
  navigation: SettingsNavState;
  testIdPrefix?: string;
}

export function SettingsSidebarContent({
  navigation,
  testIdPrefix = "settings",
}: SettingsSidebarContentProps) {
  const { activePluginId, activeSection } = navigation;
  const isCompactViewport = useIsCompactViewport();

  return (
    <div
      data-testid={`${testIdPrefix}-sidebar-body`}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-2 pt-2 pb-4 select-none"
    >
      {!isCompactViewport && !canOpenNativeScreen() ? (
        <SettingsAccountHeader />
      ) : null}
      <VersionOverview className="mx-1 mt-1" />
      <nav aria-label="Settings sections">
        <SettingsMenu layout="sidebar" navigation={navigation}>
          {(section) =>
            section.kind === "device" ? (
              <SectionSidebarActionRow
                key={section.kind}
                label={section.label}
                testId="settings-nav-native-device"
                onClick={section.onClick}
              >
                {section.icon}
              </SectionSidebarActionRow>
            ) : (
              <SectionSidebarRow
                key={section.to}
                active={
                  section.kind === "section"
                    ? activeSection === section.id
                    : activePluginId === section.id
                }
                label={section.label}
                to={section.to}
                intent={getSettingsRouteIntent(section.to)}
              >
                {section.icon}
              </SectionSidebarRow>
            )
          }
        </SettingsMenu>
      </nav>
    </div>
  );
}

export function SettingsSidebar() {
  const navigation = useSettingsNavState();

  return <SettingsSidebarContent navigation={navigation} />;
}
