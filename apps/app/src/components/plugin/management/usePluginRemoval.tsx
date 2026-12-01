import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import {
  pluginIsLocalSource,
  pluginRemovalDescription,
  pluginRemovalLabel,
} from "@/components/tools/PluginDetail";
import { pluginToast } from "@/components/plugin/PluginNotificationDescription";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import {
  beginPluginRemovalTransaction,
  invalidatePluginCatalogSearch,
  invalidatePluginList,
  rollbackPluginRemovalTransaction,
} from "@/hooks/cache-owners/plugin-cache-owner";
import {
  removePlugin,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";

export function usePluginRemoval() {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<PluginListItem | null>(null);

  const mutation = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (plugin: PluginListItem) => {
      if (!plugin.removable) {
        throw new Error("Included plugins cannot be uninstalled.");
      }

      return removePlugin(fetch, plugin.id);
    },
    onMutate: (plugin) => {
      setTarget(null);

      return beginPluginRemovalTransaction({
        queryClient,
        pluginId: plugin.id,
      });
    },
    onSuccess: (_data, plugin) => {
      pluginToast.success(
        pluginIsLocalSource(plugin)
          ? "Plugin removed from Omnyo"
          : "Plugin uninstalled",
        plugin,
        "catalog",
      );
      invalidatePluginCatalogSearch({ queryClient });

      return invalidatePluginList({ queryClient });
    },
    onError: (error, plugin, transaction) => {
      rollbackPluginRemovalTransaction({ queryClient, transaction });
      pluginToast.error(
        pluginIsLocalSource(plugin)
          ? "Plugin removal failed"
          : "Plugin uninstall failed",
        plugin,
        "installed",
        pluginAdminErrorMessage(error),
      );
    },
  });

  return {
    target,
    pending: false,
    open: (plugin: PluginListItem) => {
      if (plugin.removable) setTarget(plugin);
    },
    close: () => {
      setTarget(null);
    },
    confirm: () => {
      if (target !== null) mutation.mutate(target);
    },
  };
}

interface PluginRemovalDialogProps {
  removal: ReturnType<typeof usePluginRemoval>;
}

export function PluginRemovalDialog({ removal }: PluginRemovalDialogProps) {
  return (
    <ConfirmDeleteDialog
      open={removal.target !== null}
      onOpenChange={(open) => {
        if (!open) removal.close();
      }}
    >
      {removal.target !== null ? (
        <ConfirmDeleteDialogContent
          title={
            pluginIsLocalSource(removal.target)
              ? "Remove plugin from Omnyo?"
              : "Uninstall plugin?"
          }
          description={pluginRemovalDescription(removal.target)}
          confirmLabel={pluginRemovalLabel(removal.target)}
          pending={removal.pending}
          onConfirm={removal.confirm}
          onCancel={removal.close}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}
