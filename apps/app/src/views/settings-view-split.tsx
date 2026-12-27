import { Suspense, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { LazyPluginsOverview } from "@/components/plugin/PluginsOverviewSplit";
import { SettingsSidebar } from "@/components/settings/SettingsSidebar";
import { resolveSettingsRoute } from "@/components/settings/settings-route";
import { getSettingsRoutePath, SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { isMemberAllowedSettingsSection, useTeamMe } from "@/lib/team";
import { LazyPluginDetailPaneView } from "./ToolsViewSplits";
import {
  MachineSettingsSplit,
  PluginSettingsSplit,
  ProjectSettingsSplit,
  SettingsLoading,
  SettingsViewSplit,
} from "./settings-route-splits";

export {
  getSettingsRouteIntent,
  preloadSettingsRoute,
} from "./settings-route-splits";

function SettingsPageLayout({ children }: { children: ReactNode }) {
  return (
    <div
      data-testid="settings-page-layout"
      className="@container/settings-page -mx-4 -mb-4 -mt-4 flex min-h-0 min-w-0 flex-1 overflow-hidden md:-mx-5 md:-mb-5 md:-mt-5"
    >
      <aside
        aria-label="Settings"
        className="flex w-56 shrink-0 flex-col border-r border-border-seam-vertical/60 @[48rem]/settings-page:w-60 @[64rem]/settings-page:w-64"
      >
        <SettingsSidebar />
      </aside>
      <div
        data-testid="settings-page-content"
        className="flex min-h-0 min-w-0 flex-1 flex-col p-4 md:p-5"
      >
        <Suspense fallback={<SettingsLoading />}>{children}</Suspense>
      </div>
    </div>
  );
}

export function SettingsRoute({
  showSidebar = true,
}: {
  showSidebar?: boolean;
} = {}) {
  const isCompactViewport = useIsCompactViewport();
  const route = resolveSettingsRoute(useLocation(), isCompactViewport);
  const team = useTeamMe();
  const teamMe = team.data;

  if (route === null || route.kind === "unknown") {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }

  if (teamMe !== undefined && teamMe.role !== "owner") {
    const allowed =
      route.kind === "machine" ||
      (route.kind === "core" &&
        (route.section === "index" ||
          isMemberAllowedSettingsSection(route.section, teamMe.role)));

    if (!allowed) {
      return <Navigate to={getSettingsRoutePath("team")} replace />;
    }
  }

  let content: ReactNode;

  if (
    route.kind === "core" &&
    route.section === "bot-access" &&
    team.isPending
  ) {
    content = <SettingsLoading />;
  } else {
    switch (route.kind) {
      case "core":
        content = <SettingsViewSplit section={route.section} />;
        break;
      case "plugin":
        content = <PluginSettingsSplit pluginId={route.pluginId} />;
        break;
      case "installed":
      case "installed-detail":
        content = (
          <div className="-mx-4 -mb-4 -mt-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mb-5 md:-mt-5">
            {route.kind === "installed-detail" ? (
              <LazyPluginDetailPaneView pluginId={route.pluginId} />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col pt-4 md:pt-5">
                <LazyPluginsOverview mode="installed" />
              </div>
            )}
          </div>
        );
        break;
      case "machine":
        content = <MachineSettingsSplit />;
        break;
      case "project":
        content = <ProjectSettingsSplit />;
        break;
    }
  }

  if (!showSidebar || isCompactViewport) {
    return content;
  }

  return <SettingsPageLayout>{content}</SettingsPageLayout>;
}
