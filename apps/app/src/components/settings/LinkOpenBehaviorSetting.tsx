import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@omnyo/shared-ui/segmented-control";
import { SettingsWithControl } from "@/components/ui/settings-section";
import {
  LINK_OPEN_BEHAVIOR_SETTING_LABEL,
  type LinkOpenBehavior,
  linkOpenBehaviorFromPreference,
  preferenceFromLinkOpenBehavior,
  useOpenLinksInAppBrowserPreference,
} from "@/lib/in-app-browser-link-preference";

const LINK_OPEN_BEHAVIOR_OPTIONS: readonly SegmentedControlOption<LinkOpenBehavior>[] =
  [
    { value: "in-app", label: "In-app browser", icon: "Browser" },
    { value: "external", label: "External browser", icon: "ExternalLink" },
  ];

interface LinkOpenBehaviorSettingProps {
  openLinksInAppBrowser: boolean;
  onOpenLinksInAppBrowserChange: (openInAppBrowser: boolean) => void;
}

export function LinkOpenBehaviorSetting({
  openLinksInAppBrowser,
  onOpenLinksInAppBrowserChange,
}: LinkOpenBehaviorSettingProps) {
  return (
    <SettingsWithControl
      label={LINK_OPEN_BEHAVIOR_SETTING_LABEL}
      description="Choose where web links open by default across chats, files, and terminals."
    >
      <SegmentedControl
        value={linkOpenBehaviorFromPreference(openLinksInAppBrowser)}
        onValueChange={(behavior) =>
          onOpenLinksInAppBrowserChange(
            preferenceFromLinkOpenBehavior(behavior),
          )
        }
        options={LINK_OPEN_BEHAVIOR_OPTIONS}
        ariaLabel={LINK_OPEN_BEHAVIOR_SETTING_LABEL}
        size="sm"
      />
    </SettingsWithControl>
  );
}

export function ConnectedLinkOpenBehaviorSetting() {
  const [openLinksInAppBrowser, setOpenLinksInAppBrowser] =
    useOpenLinksInAppBrowserPreference();

  return (
    <LinkOpenBehaviorSetting
      openLinksInAppBrowser={openLinksInAppBrowser}
      onOpenLinksInAppBrowserChange={setOpenLinksInAppBrowser}
    />
  );
}
