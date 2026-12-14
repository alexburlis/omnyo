import type {
  BotSourceDirectory,
  ExperimentalPluginRpcCaller,
} from "@omnyo/plugin-sdk";

export function maintenanceCaller(
  target: string,
  method: string,
  caller: ExperimentalPluginRpcCaller,
  directory: Pick<BotSourceDirectory, "inspect"> | undefined,
) {
  if (target !== "account-pool" || caller.kind !== "plugin" || !directory)
    return null;

  const expected =
    method === "workflowMaintenanceAccount"
      ? "automations"
      : method === "workflowModelCapabilities" ||
          method === "workflowModelComplete"
        ? "provider-codex"
        : null;

  if (!expected || caller.pluginId !== expected) return null;

  const route =
    expected === "automations"
      ? ["automations", "account-pool"]
      : ["automations", "state-machines", "provider-codex", "account-pool"];

  function registration(pluginId: string) {
    const source = directory!.inspect(pluginId, "0.0.0");

    return source.kind === "active" && source.pluginId === pluginId
      ? source.registrationId
      : null;
  }

  const ids = route.map(registration);

  if (ids.some((id) => !id)) return null;

  return (): "automations" | "provider-codex" | null =>
    route.every((pluginId, i) => registration(pluginId) === ids[i])
      ? expected
      : null;
}
