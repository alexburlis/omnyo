import type { PluginRuntimeStatus } from "@omnyo/server-contract";

export function isPluginRuntimeLive(status: PluginRuntimeStatus): boolean {
  return (
    status === "running" ||
    status === "degraded" ||
    status === "needs-configuration"
  );
}
