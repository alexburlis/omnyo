import { LazyPluginsOverview } from "@/components/plugin/PluginsOverviewSplit";
import { LazyPluginPanelRightPanelHost } from "@/components/plugin/PluginPanelRightPanelHostSplit";
import { pluginCatalogSearchQueryOptions } from "@/hooks/queries/plugin-catalog-queries";
import { pluginListQueryOptions } from "@/hooks/queries/plugin-settings-queries";
import { teamMeQueryOptions } from "@/lib/team";
import { appQueryClient } from "@/lib/app-query-client";
import { warmPluginCss } from "@/lib/plugin-css";
import { SplitWorkspaceRoute } from "@/views/SplitWorkspaceRouteSplit";
import {
  LazyPluginDetailPaneView,
  LazyPluginsView,
} from "@/views/ToolsViewSplits";

export interface RouteIntentHandlers {
  onPointerEnter?: () => void;
  onFocus?: () => void;
  onPointerDown?: () => void;
}

export function composeEventHandlers<Event>(
  theirHandler?: (event: Event) => void,
  ourHandler?: (event: Event) => void,
): ((event: Event) => void) | undefined {
  if (!theirHandler && !ourHandler) {
    return undefined;
  }

  return (event: Event) => {
    theirHandler?.(event);
    ourHandler?.(event);
  };
}

export function preloadPluginPanelIntent(pluginId: string): void {
  void SplitWorkspaceRoute.preload();
  void LazyPluginPanelRightPanelHost.preload();
  warmPluginCss(pluginId);
}

export function preloadPluginsRouteModules() {
  return Promise.all([
    LazyPluginsView.preload(),
    LazyPluginsOverview.preload(),
  ]);
}

export async function preloadInitialPluginCatalog() {
  const path = window.location.pathname;
  const team = teamMeQueryOptions();
  let departed = false;

  const onPageHide = () => {
    departed = true;
  };

  window.addEventListener("pagehide", onPageHide, { once: true });

  try {
    await appQueryClient.prefetchQuery(team);
  } finally {
    window.removeEventListener("pagehide", onPageHide);
  }

  const state = appQueryClient.getQueryState(team.queryKey);

  if (
    !departed &&
    window.location.pathname === path &&
    state?.status === "success" &&
    state.data?.role === "owner"
  ) {
    await appQueryClient.prefetchQuery(pluginCatalogSearchQueryOptions(""));
  }
}

export function preloadPluginsRouteIntent(pluginId?: string): void {
  void preloadPluginsRouteModules();
  void appQueryClient
    .prefetchQuery(pluginListQueryOptions({ enabled: true }))
    .catch(() => {});
  void appQueryClient
    .prefetchQuery(pluginCatalogSearchQueryOptions("", true))
    .catch(() => {});

  if (pluginId !== undefined) {
    void LazyPluginDetailPaneView.preload();
  }
}

export function getPluginPanelRouteIntent(
  pluginId: string | null | undefined,
): RouteIntentHandlers {
  if (!pluginId) {
    return {};
  }

  const preload = () => preloadPluginPanelIntent(pluginId);

  return {
    onPointerEnter: preload,
    onFocus: preload,
    onPointerDown: preload,
  };
}

export function getPluginsRouteIntent(pluginId?: string): RouteIntentHandlers {
  const preload = () => preloadPluginsRouteIntent(pluginId);

  return {
    onPointerEnter: preload,
    onFocus: preload,
    onPointerDown: preload,
  };
}
