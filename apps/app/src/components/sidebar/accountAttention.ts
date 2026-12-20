import { useMemo } from "react";
import type { ProviderCliKey } from "@omnyo/host-daemon-contract";
import {
  appUpdateProgressLabel,
  currentAppUpdateFailure,
  omnyoUpdateNowState,
} from "@/components/app-update/app-update-presentation";
import { useAccountConnection } from "@/components/layout/AccountAvatar";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { useMachineAttention } from "@/hooks/useMachineAttention";
import {
  pluginAttentionLabel,
  pluginsNeedingAttention,
} from "@/hooks/usePluginAttention";
import { useUpdateInventory } from "@/hooks/useUpdateInventory";

export interface StaleProviderItem {
  provider: ProviderCliKey;
  displayName: string;
}

export function useUpdateAttention() {
  const inventory = useUpdateInventory();

  const machineHosts = useMemo(
    () => inventory.machines.map((machine) => machine.host),
    [inventory.machines],
  );

  const machineAttention = useMachineAttention(
    machineHosts,
    inventory.isLoading,
  );

  const appUpdate = inventory.appUpdate;
  const updateNowState = omnyoUpdateNowState(appUpdate);
  const failure = currentAppUpdateFailure(appUpdate);

  const omnyoUpdateAvailable =
    inventory.appUpdateAvailable ||
    updateNowState === "updating" ||
    failure !== null ||
    (appUpdate?.blocked !== null && appUpdate?.blocked !== undefined);

  const staleProvidersByKey = new Map<ProviderCliKey, StaleProviderItem>();

  for (const machine of inventory.machines) {
    for (const issue of machine.issues) {
      if (!issue.status.installed) continue;

      if (!staleProvidersByKey.has(issue.provider)) {
        staleProvidersByKey.set(issue.provider, {
          provider: issue.provider,
          displayName: issue.status.displayName,
        });
      }
    }
  }

  const staleProviders = [...staleProvidersByKey.values()];

  return {
    inventory,
    appUpdate,
    updateNowState,
    failure,
    progressLabel:
      appUpdate === undefined ? null : appUpdateProgressLabel(appUpdate),
    omnyoUpdateAvailable,
    desktopUpdateReady: inventory.desktopUpdateReady,
    desktopVersion:
      inventory.desktopInfo?.pendingVersion ??
      inventory.desktopInfo?.latestVersion ??
      null,
    staleProviders,
    machineAttention,
  };
}

export function useAccountAttention() {
  const account = useAccountConnection();
  const updateAttention = useUpdateAttention();
  const isOwner = account.data.role === "owner";
  const pluginsQuery = usePluginList({ enabled: isOwner });
  const { omnyoUpdateAvailable, desktopUpdateReady } = updateAttention;
  const staleProviders = isOwner ? updateAttention.staleProviders : [];

  const attentionPlugins = isOwner
    ? pluginsNeedingAttention(pluginsQuery.data?.plugins ?? [])
    : [];

  const hasConnectionLoss = account.connection !== "connected";

  const hasUpdates =
    desktopUpdateReady || omnyoUpdateAvailable || staleProviders.length > 0;

  return {
    account,
    ...updateAttention,
    staleProviders,
    attentionPlugins,
    attentionPluginLabel:
      attentionPlugins.length > 0
        ? pluginAttentionLabel(attentionPlugins)
        : null,
    hasConnectionLoss,
    hasUpdates,
  };
}
