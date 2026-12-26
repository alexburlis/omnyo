import { type MouseEvent as ReactMouseEvent } from "react";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  SectionSidebar,
  SectionSidebarActionRow,
  SectionSidebarRow,
} from "@/components/sidebar/SectionSidebar";
import { canOpenNativeScreen } from "@/lib/native-shell";
import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { SettingsAccountHeader } from "./SettingsAccountHeader";
import { SettingsMenu } from "./SettingsMenu";
import { useSettingsNavState, type SettingsNavState } from "./settings-nav";
import { VersionOverview } from "./VersionOverview";

interface SettingsSidebarProps {
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
}

interface SettingsSidebarContentProps extends SettingsSidebarProps {
  navigation: SettingsNavState;
  testIdPrefix?: string;
}

export function SettingsSidebarContent({
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  navigation,
  testIdPrefix = "settings",
}: SettingsSidebarContentProps) {
  const { activePluginId, activeSection } = navigation;
  const isCompactViewport = useIsCompactViewport();

  return (
    <SectionSidebar
      isResizing={isResizing}
      onResizeMouseDown={onResizeMouseDown}
      onResetSidebarWidth={onResetSidebarWidth}
      testIdPrefix={testIdPrefix}
      title="Settings"
    >
      {!isCompactViewport && !canOpenNativeScreen() ? (
        <SettingsAccountHeader />
      ) : null}
      <VersionOverview className="mx-1 mt-1" />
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
    </SectionSidebar>
  );
}

export function SettingsSidebar(props: SettingsSidebarProps) {
  const navigation = useSettingsNavState();

  return <SettingsSidebarContent {...props} navigation={navigation} />;
}
