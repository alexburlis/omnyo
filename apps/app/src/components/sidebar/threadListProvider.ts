import { useEffect } from "react";
import {
  markInitialThreadListResolved,
  useInitialThreadListResolved,
  usePluginFrontendDiscovery,
  usePluginFrontendsSettled,
  type PluginFrontendDiscoverySnapshot,
} from "@/lib/plugin-frontend-boot-state";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  BUNDLED_THREAD_LIST_PROVIDER,
  normalizeThreadListPreference,
  replacementProviderKey,
  resolvePreferredReplacement,
} from "@/lib/plugin-replacement-preference";
import type { ResolvedReplacement } from "@/lib/plugin-slot-resolvers";
import { usePluginSlots, type PluginThreadListSlot } from "@/lib/plugin-slots";
import { createSyncedPreferenceAtom } from "@/lib/ui-preferences/synced-preference-atom";
import { useEffectiveUiPreference } from "@/lib/ui-preferences/UiPreferencesSync";

export { BUNDLED_THREAD_LIST_PROVIDER };

export const threadListProviderAtom = createSyncedPreferenceAtom(
  "sidebar.threadListProvider",
);

export type ThreadListReplacement =
  | ResolvedReplacement<PluginThreadListSlot>
  | { kind: "loading" }
  | { kind: "preferences-error" };

export interface ResolveThreadListReplacementArgs {
  slots: readonly PluginThreadListSlot[];
  preference: string;
  preferencesReady: boolean;
  discovery: PluginFrontendDiscoverySnapshot;
  bootSettled: boolean;
  initialResolved: boolean;
}

function hasAnyUnresolved(discovery: PluginFrontendDiscoverySnapshot): boolean {
  return (
    discovery.startingPluginIds.size > 0 ||
    discovery.pendingEagerPluginIds.size > 0
  );
}

function hasUnresolvedAtOrBefore(
  discovery: PluginFrontendDiscoverySnapshot,
  boundPluginId: string,
): boolean {
  for (const id of discovery.startingPluginIds) {
    if (id <= boundPluginId) return true;
  }

  for (const id of discovery.pendingEagerPluginIds) {
    if (id <= boundPluginId) return true;
  }

  return false;
}

export function resolveThreadListReplacement(
  args: ResolveThreadListReplacementArgs,
): ThreadListReplacement {
  const preference = normalizeThreadListPreference(args.preference);

  const resolved = resolvePreferredReplacement(
    args.slots,
    preference,
    BUNDLED_THREAD_LIST_PROVIDER,
  );

  if (!args.preferencesReady) {
    return args.initialResolved && resolved.kind === "plugin"
      ? resolved
      : { kind: "loading" };
  }

  if (preference !== AUTOMATIC_REPLACEMENT_PROVIDER) {
    if (resolved.kind === "plugin") return resolved;

    if (!args.discovery.inventoryLoaded) {
      return args.bootSettled ? { kind: "owner" } : { kind: "loading" };
    }

    const slashIndex = preference.indexOf("/");

    const pinnedPluginId =
      slashIndex === -1 ? preference : preference.slice(0, slashIndex);

    if (
      args.discovery.startingPluginIds.has(pinnedPluginId) ||
      args.discovery.pendingEagerPluginIds.has(pinnedPluginId)
    ) {
      return { kind: "loading" };
    }

    return { kind: "owner" };
  }

  if (args.initialResolved) {
    if (resolved.kind === "plugin") return resolved;

    return hasAnyUnresolved(args.discovery)
      ? { kind: "loading" }
      : { kind: "owner" };
  }

  if (!args.discovery.inventoryLoaded) {
    return args.bootSettled ? resolved : { kind: "loading" };
  }

  if (
    resolved.kind === "plugin" &&
    replacementProviderKey(resolved.registration) !==
      BUNDLED_THREAD_LIST_PROVIDER
  ) {
    return hasUnresolvedAtOrBefore(
      args.discovery,
      resolved.registration.pluginId,
    )
      ? { kind: "loading" }
      : resolved;
  }

  return hasAnyUnresolved(args.discovery) ? { kind: "loading" } : resolved;
}

export function useThreadListReplacement(): ThreadListReplacement {
  const { threadLists } = usePluginSlots();

  const {
    value: preference,
    ready: preferencesReady,
    loadState,
  } = useEffectiveUiPreference(
    "sidebar.threadListProvider",
    threadListProviderAtom,
  );

  const discovery = usePluginFrontendDiscovery();
  const bootSettled = usePluginFrontendsSettled();
  const initialResolved = useInitialThreadListResolved();

  const result = resolveThreadListReplacement({
    slots: threadLists,
    preference,
    preferencesReady,
    discovery,
    bootSettled,
    initialResolved,
  });

  useEffect(() => {
    if (
      loadState !== "failed" &&
      result.kind === "plugin" &&
      !initialResolved
    ) {
      markInitialThreadListResolved();
    }
  }, [initialResolved, loadState, result.kind]);

  return loadState === "failed" ? { kind: "preferences-error" } : result;
}
