import { useQueryClient } from "@tanstack/react-query";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { appToast } from "@/components/ui/app-toast";
import {
  applyPluginSafeMode,
  beginPluginSafeModeTransaction,
  invalidatePluginList,
  rollbackPluginSafeModeTransaction,
} from "@/hooks/cache-owners/plugin-cache-owner";
import {
  setPluginSafeMode,
  usePluginSafeMode,
} from "@/hooks/queries/plugin-settings-queries";

export function usePluginSafeModeCommands(options?: {
  enabled?: boolean;
}): void {
  const enabledCommand = options?.enabled ?? true;
  const queryClient = useQueryClient();
  const safeMode = usePluginSafeMode({ enabled: enabledCommand }).data;

  function run(enabled: boolean): boolean {
    if (!enabledCommand) return false;

    const transaction = beginPluginSafeModeTransaction({
      queryClient,
      enabled,
    });

    void setPluginSafeMode(fetch, enabled)
      .then(
        (result) => {
          applyPluginSafeMode({ queryClient, enabled: result.enabled });

          if (result.problems.length > 0) {
            appToast.warning(
              result.enabled
                ? "Plugin safe mode is on"
                : "Some plugins did not start",
              { description: result.problems.join("\n") },
            );

            return;
          }

          appToast.success(
            result.enabled
              ? "Plugin safe mode is on"
              : "Plugin safe mode is off",
            {
              description: result.enabled
                ? "Only plugins included with Omnyo are running."
                : "Your enabled plugins are running again.",
            },
          );
        },
        (error: unknown) => {
          rollbackPluginSafeModeTransaction({ queryClient, transaction });
          appToast.error(
            enabled
              ? "Failed to turn on plugin safe mode"
              : "Failed to turn off plugin safe mode",
            {
              description:
                error instanceof Error ? error.message : String(error),
            },
          );
        },
      )
      .finally(() => invalidatePluginList({ queryClient }));

    return true;
  }

  useAppCommandHandler(
    "plugins.enterSafeMode",
    () => run(true),
    0,
    safeMode === false,
  );
  useAppCommandHandler(
    "plugins.exitSafeMode",
    () => run(false),
    0,
    safeMode === true,
  );
}
