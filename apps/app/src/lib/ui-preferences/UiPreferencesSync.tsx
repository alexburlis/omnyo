import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtomValue, useStore } from "jotai";
import type { UiPreferenceKey, UiPreferenceValue } from "@omnyo/domain";
import { useUiPreferences } from "@/hooks/queries/system-queries";
import type { SyncedPreferenceAtom } from "./synced-preference-atom";
import {
  hasPendingUiPreferenceWrite,
  reconcileUiPreferences,
  resolveEffectiveUiPreferenceValue,
  startUiPreferencesSync,
  subscribeUiPreferenceSyncState,
} from "./ui-preferences-sync";

export type UiPreferencesLoadState = "loading" | "loaded" | "failed";

export function useUiPreferencesLoadState(): UiPreferencesLoadState {
  const { data, errorUpdateCount } = useUiPreferences();

  if (data !== undefined) return "loaded";

  return errorUpdateCount > 0 ? "failed" : "loading";
}

export function useUiPreferencesReady(): boolean {
  return useUiPreferencesLoadState() !== "loading";
}

export function useEffectiveUiPreference<Key extends UiPreferenceKey>(
  key: Key,
  preferenceAtom: SyncedPreferenceAtom<Key>,
): {
  value: UiPreferenceValue<Key>;
  loadState: UiPreferencesLoadState;
  ready: boolean;
} {
  const atomValue = useAtomValue(preferenceAtom);
  const { data, errorUpdateCount } = useUiPreferences();

  const hasPendingWrite = useSyncExternalStore(
    subscribeUiPreferenceSyncState,
    () => hasPendingUiPreferenceWrite(key),
    () => hasPendingUiPreferenceWrite(key),
  );

  const loadState: UiPreferencesLoadState =
    data !== undefined ? "loaded" : errorUpdateCount > 0 ? "failed" : "loading";

  return {
    value: resolveEffectiveUiPreferenceValue(key, {
      atomValue,
      queryData: data,
      hasPendingWrite,
    }),
    loadState,
    ready: loadState !== "loading",
  };
}

export function UiPreferencesSync() {
  const queryClient = useQueryClient();
  const store = useStore();
  const { data } = useUiPreferences();

  useEffect(
    () => startUiPreferencesSync({ queryClient, store }),
    [queryClient, store],
  );

  useEffect(() => {
    if (data !== undefined) reconcileUiPreferences(data);
  }, [data]);

  return null;
}
