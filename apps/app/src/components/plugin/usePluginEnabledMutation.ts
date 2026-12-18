import { useMutation, useQueryClient } from "@tanstack/react-query";
import { appToast } from "@/components/ui/app-toast";
import {
  beginPluginEnabledTransaction,
  invalidatePluginList,
  rollbackPluginEnabledTransaction,
} from "@/hooks/cache-owners/plugin-cache-owner";
import { useSetPluginEnabled } from "./useSetPluginEnabled";

export function usePluginEnabledMutation<Enabled extends boolean | undefined>(
  plugin: { id: string; enabled: Enabled },
  onSettled?: () => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const setEnabled = useSetPluginEnabled();

  const toggle = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (enabled: boolean) => setEnabled(plugin.id, enabled),
    onMutate: (enabled) =>
      beginPluginEnabledTransaction({
        queryClient,
        pluginId: plugin.id,
        enabled,
      }),
    onError: (error, enabled, transaction) => {
      rollbackPluginEnabledTransaction({ queryClient, transaction });
      appToast.error(
        `${enabled ? "Enabling" : "Disabling"} ${plugin.id} failed`,
        {
          description: error instanceof Error ? error.message : String(error),
        },
      );
    },
    onSettled: async () => {
      await invalidatePluginList({ queryClient });
      await onSettled?.();
    },
  });

  return {
    toggle,
    enabled:
      plugin.enabled !== undefined && toggle.isPending
        ? toggle.variables
        : plugin.enabled,
  };
}
