import { pluginDetailKeyFromRoute } from "@/components/plugin/plugin-detail-key";
import { useMemo } from "react";
import { disableGlobalCursorStyles } from "react-resizable-panels";
import { matchPath, Navigate, useLocation } from "react-router-dom";
import { useAtomValue } from "jotai";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { holdsPluginDetailPane } from "@/lib/split-layout/openPaneContentInSplit";
import "@omnyo/shared-ui/icon-extended";
import {
  APP_ROOT_ROUTE_PATH,
  getSettingsRoutePath,
  LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
} from "@/lib/route-paths";
import type { PaneContent } from "@/lib/split-layout";
import { usePluginSlots } from "@/lib/plugin-slots";
import {
  getLegacyGraphRedirect,
  hasWorkflowsPanel,
} from "@/lib/workflow-panel-routes";
import { useRouteState } from "@/hooks/useRouteState";
import { LegacyProjectComposeRedirect } from "./LegacyProjectComposeRedirect";
import { SplitThreadArea } from "./thread-detail/SplitThreadArea";
import { LazyPluginsView } from "./ToolsViewSplits";
import {
  TEAM_CHAT_PLUGIN_ID,
  TEAM_CHAT_ROUTE_PATH,
  useIsChatOnlyMember,
} from "@/lib/team";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";

disableGlobalCursorStyles();

const ROOT_COMPOSE_CONTENT = { kind: "new-thread" } as const;

export default function SplitWorkspaceRoute() {
  const location = useLocation();
  const isChatOnlyMember = useIsChatOnlyMember();
  const pluginListQuery = usePluginList({ enabled: true });

  const teamChatDisabled =
    pluginListQuery.data !== undefined &&
    !pluginListQuery.data.plugins.some(
      (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID && plugin.enabled,
    );

  const { navPanels } = usePluginSlots();
  const { projectId, threadId, isThreadView } = useRouteState();
  const pluginMatch = matchPath(PLUGIN_PANEL_ROUTE_PATH, location.pathname);

  const pluginDetailMatch = matchPath(
    PLUGIN_DETAIL_ROUTE_PATH,
    location.pathname,
  );

  const legacyProjectMatch = matchPath(
    LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
    location.pathname,
  );

  const pluginId = pluginMatch?.params.pluginId;
  const panelPath = pluginMatch?.params.panelPath;
  const pluginSubPath = pluginMatch?.params["*"] ?? "";
  const detailPluginId = pluginDetailMatch?.params.pluginId;

  const routeContent = useMemo<PaneContent | null>(() => {
    if (location.pathname === APP_ROOT_ROUTE_PATH) {
      return ROOT_COMPOSE_CONTENT;
    }

    if (isThreadView && projectId && threadId) {
      return { kind: "thread", projectId, threadId };
    }

    if (detailPluginId) {
      return { kind: "plugin-detail", pluginId: detailPluginId };
    }

    if (pluginId && panelPath) {
      return {
        kind: "plugin-panel",
        pluginId,
        panelPath,
        subPath: pluginSubPath,
      };
    }

    return null;
  }, [
    detailPluginId,
    isThreadView,
    location.pathname,
    panelPath,
    pluginId,
    pluginSubPath,
    projectId,
    threadId,
  ]);

  const layout = useAtomValue(splitLayoutAtom);

  const legacyProjectId = legacyProjectMatch?.params.projectId;

  const graphRedirect = hasWorkflowsPanel(navPanels)
    ? getLegacyGraphRedirect(location.pathname)
    : null;

  if (graphRedirect !== null) {
    return (
      <Navigate
        to={{
          pathname: graphRedirect,
          search: location.search,
          hash: location.hash,
        }}
        replace
      />
    );
  }

  if (legacyProjectId) {
    return <LegacyProjectComposeRedirect projectId={legacyProjectId} />;
  }

  if (
    isChatOnlyMember &&
    (routeContent === null ||
      routeContent.kind === "new-thread" ||
      routeContent.kind === "thread")
  ) {
    return (
      <Navigate
        to={
          teamChatDisabled
            ? getSettingsRoutePath("machines")
            : TEAM_CHAT_ROUTE_PATH
        }
        replace
      />
    );
  }

  if (routeContent === null) {
    return <Navigate to={APP_ROOT_ROUTE_PATH} replace />;
  }

  if (
    routeContent.kind === "plugin-detail" &&
    !holdsPluginDetailPane(layout, routeContent.pluginId)
  ) {
    return (
      <LazyPluginsView
        detailKey={pluginDetailKeyFromRoute(
          routeContent.pluginId,
          location.search,
        )}
      />
    );
  }

  return <SplitThreadArea routeContent={routeContent} />;
}
