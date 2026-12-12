import { useLocation } from "react-router-dom";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SettingsRootList } from "@/components/settings/SettingsRootList";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import "@omnyo/shared-ui/icon-extended";
import { defaultAppSettings } from "@omnyo/domain";
import { BotAccessSettingsPage } from "@/components/settings/BotAccessSettingsPage";
import { MobileAppSection } from "@/components/settings/MobileAppSection";
import { MachineEnvironmentSettings } from "@/components/settings/MachineEnvironmentSettings";
import { ProvidersSettingsSection } from "@/components/settings/ProvidersSettingsSection";
import { AppearanceSettingsPage } from "@/components/settings/AppearanceSettingsPage";
import { GeneralSettingsPage } from "@/components/settings/GeneralSettingsPage";
import { FilesSettingsPage } from "@/components/settings/FilesSettingsPage";
import { UpdatesSettingsSection } from "@/components/settings/UpdatesSettingsSection";
import { KeyboardSettingsSection } from "@/components/settings/KeyboardSettingsSection";
import { BrowserSettingsSection } from "@/components/settings/BrowserSettingsSection";
import { MachinesSettingsSection } from "@/components/settings/MachinesSettingsSection";
import { ProjectsSettingsSection } from "@/components/settings/ProjectsSettingsSection";
import { ArchivedThreadsSettingsSection } from "@/components/settings/ArchivedThreadsSettingsSection";
import { MarketplacesSettingsSection } from "@/components/settings/MarketplacesSettingsSection";
import { TeamSettingsPage } from "@/components/settings/TeamSettingsPage";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import type { CoreSettingsSectionId } from "@/components/settings/settings-route";

function ProvidersSettingsPage() {
  const systemConfigQuery = useSystemConfig();
  usePageBackgroundRefresh("settings-providers", systemConfigQuery.isFetching);
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();

  return (
    <ProvidersSettingsSection
      disabled={systemConfigQuery.data === undefined}
      generalSettings={
        systemConfigQuery.data?.generalSettings ?? defaultAppSettings
      }
      onGeneralSettingsChange={updateGeneralSettingsMutation.mutateAsync}
    />
  );
}

function MachinesSettingsPage() {
  return <MachinesSettingsSection />;
}

const pages = {
  general: GeneralSettingsPage,
  appearance: AppearanceSettingsPage,
  providers: ProvidersSettingsPage,
  keyboard: KeyboardSettingsSection,
  browser: BrowserSettingsSection,
  files: FilesSettingsPage,
  projects: ProjectsSettingsSection,
  machines: MachinesSettingsPage,
  team: TeamSettingsPage,
  "environment-variables": MachineEnvironmentSettings,
  updates: UpdatesSettingsSection,
  mobile: MobileAppSection,
  "bot-access": BotAccessSettingsPage,
  marketplaces: MarketplacesSettingsSection,
  archived: ArchivedThreadsSettingsSection,
} satisfies Record<CoreSettingsSectionId, React.ComponentType>;

export function SettingsView({ section }: { section: CoreSettingsSectionId }) {
  const isCompactViewport = useIsCompactViewport();
  const location = useLocation();

  if (isCompactViewport && location.pathname === SETTINGS_ROUTE_PATH)
    return <SettingsRootList />;
  const Page = pages[section];

  return <Page />;
}
