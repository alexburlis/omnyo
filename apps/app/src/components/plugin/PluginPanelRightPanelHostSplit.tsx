import type { ComponentProps } from "react";
import { defineSplit } from "@/lib/define-split";
import { PluginPanelLoading } from "./PluginPageLoad";

export const LazyPluginPanelRightPanelHost = defineSplit<
  ComponentProps<
    typeof import("./PluginPanelRightPanelHost").PluginPanelRightPanelHost
  >
>({
  id: "plugin-panel-right-panel-host",
  load: () =>
    import("./PluginPanelRightPanelHost").then(
      (module) => module.PluginPanelRightPanelHost,
    ),
  loading: () => <PluginPanelLoading />,
});
