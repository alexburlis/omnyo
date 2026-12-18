import { defineSplit } from "@/lib/define-split";
import { RouteLoadingSkeleton } from "@/components/ui/route-loading-skeleton";
import { SecondaryPanelContentSkeleton } from "@/components/secondary-panel/lazySecondaryPanelComponents";

export const LazyPluginsView = defineSplit<{ detailKey?: string }>({
  id: "plugins-view",
  load: () => import("./ToolsView").then((module) => module.PluginsView),
  loading: () => <RouteLoadingSkeleton isBoundedPane={false} />,
});

export const LazyPluginDetailPaneView = defineSplit<{ pluginId: string }>({
  id: "plugin-detail-pane-view",
  load: () =>
    import("./PluginDetailPaneView").then(
      (module) => module.PluginDetailPaneView,
    ),
  loading: SecondaryPanelContentSkeleton,
});
