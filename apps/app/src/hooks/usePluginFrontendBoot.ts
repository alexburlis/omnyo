import { useEffect } from "react";
import {
  PLUGIN_FRONTEND_BOOT_TIMEOUT_MS,
  requestBrowserIdle,
  scheduleDeferredPluginFrontendBoot,
} from "../lib/plugin-frontend-boot-schedule";
import { markPluginFrontendSettleFloorReached } from "../lib/plugin-frontend-boot-state";
import { bootPluginFrontends } from "../lib/plugin-frontend-lazy";
import { whenRouteContentPainted } from "../lib/route-content-paint";
import { getPluginPanelRoutePluginId } from "../lib/route-paths";
import { isInsideNativeShell } from "../lib/native-shell/native-shell";
import { useSystemConfig } from "./queries/system-queries";

export const PLUGIN_FRONTEND_SETTLE_FLOOR_MS = 15_000;

export function usePluginFrontendBoot(): void {
  const systemConfig = useSystemConfig();

  const nativeShell = isInsideNativeShell();
  const ready = nativeShell || systemConfig.data !== undefined;
  useEffect(() => {
    if (!ready) return;
    const routePluginId = getPluginPanelRoutePluginId(window.location.pathname);

    const pathname = window.location.pathname;

    if (nativeShell || routePluginId !== null || pathname === "/") {
      void bootPluginFrontends();

      return;
    }

    return scheduleDeferredPluginFrontendBoot(
      () => void bootPluginFrontends(),
      {
        whenRoutePainted: whenRouteContentPainted,
        requestIdle: requestBrowserIdle,
        setTimeout: (callback, ms) => window.setTimeout(callback, ms),
        clearTimeout: (id) => window.clearTimeout(id),
        timeoutMs: PLUGIN_FRONTEND_BOOT_TIMEOUT_MS,
      },
    );
  }, [nativeShell, ready]);
  useEffect(() => {
    const timeout = window.setTimeout(
      markPluginFrontendSettleFloorReached,
      PLUGIN_FRONTEND_SETTLE_FLOOR_MS,
    );

    return () => window.clearTimeout(timeout);
  }, []);
}
