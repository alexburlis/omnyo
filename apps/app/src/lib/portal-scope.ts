import { useContext } from "react";
import {
  TransientOverlayContext,
  usePortalRetentionProps,
} from "@omnyo/shared-ui/lib/portal-scope";
import { PluginContext } from "@/components/plugin/plugin-context";
import { usePluginCss } from "@/lib/plugin-css";

export {
  useDismissOnOwnerHide,
  useTransientOpenState,
} from "@omnyo/shared-ui/lib/portal-scope";

export function usePortalScopeProps() {
  const pluginId = useContext(PluginContext);
  const owner = useContext(TransientOverlayContext);
  const retention = usePortalRetentionProps();
  usePluginCss(pluginId);

  return {
    ...(owner ? retention : {}),
    "data-omnyo-portaled-overlay": "" as const,
    ...(pluginId === null
      ? {}
      : {
          "data-omnyo-plugin-root": "" as const,
          "data-omnyo-plugin": pluginId,
        }),
  };
}
