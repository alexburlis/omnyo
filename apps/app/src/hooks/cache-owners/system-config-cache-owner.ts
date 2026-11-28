import type { QueryClient } from "@tanstack/react-query";
import {
  applyAppKeybindingOverrides,
  type AppKeybindingOverrides,
  type AppSettings,
} from "@omnyo/domain";
import type { UsageStatus } from "@omnyo/domain/usage-telemetry";
import type { SystemConfigResponse } from "@omnyo/server-contract";
import { systemConfigQueryKey } from "../queries/query-keys";

export const USAGE_PRIVACY_QUERY_KEY = ["system", "usage"] as const;

export function applyUsagePrivacyStatus(
  queryClient: QueryClient,
  status: UsageStatus,
): void {
  queryClient.setQueryData(USAGE_PRIVACY_QUERY_KEY, status);
}

export function invalidateUsagePrivacyStatus(
  queryClient: QueryClient,
): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: USAGE_PRIVACY_QUERY_KEY });
}

interface KeyboardSettingsCacheTransaction {
  previous: SystemConfigResponse | undefined;
}

export function markSystemConfigStale(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    exact: true,
    queryKey: systemConfigQueryKey(),
    refetchType: "none",
  });
}

interface BeginKeyboardSettingsCacheTransactionArgs {
  overrides: AppKeybindingOverrides;
  queryClient: QueryClient;
}

export async function beginKeyboardSettingsCacheTransaction({
  overrides,
  queryClient,
}: BeginKeyboardSettingsCacheTransactionArgs): Promise<KeyboardSettingsCacheTransaction> {
  const queryKey = systemConfigQueryKey();
  await queryClient.cancelQueries({ queryKey });
  const previous = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (previous !== undefined) {
    queryClient.setQueryData<SystemConfigResponse>(queryKey, {
      ...previous,
      keybindings: applyAppKeybindingOverrides(
        previous.defaultKeybindings,
        overrides,
      ),
      keybindingOverrides: overrides,
    });
  }

  return { previous };
}

interface RollbackKeyboardSettingsCacheTransactionArgs {
  queryClient: QueryClient;
  transaction: KeyboardSettingsCacheTransaction | undefined;
}

export function rollbackKeyboardSettingsCacheTransaction({
  queryClient,
  transaction,
}: RollbackKeyboardSettingsCacheTransactionArgs): void {
  if (transaction?.previous === undefined) return;
  queryClient.setQueryData(systemConfigQueryKey(), transaction.previous);
}

export interface GeneralSettingsCacheTransaction {
  previous: AppSettings | undefined;
}

interface BeginGeneralSettingsCacheTransactionArgs {
  patch: Partial<AppSettings>;
  queryClient: QueryClient;
}

export async function beginGeneralSettingsCacheTransaction({
  patch,
  queryClient,
}: BeginGeneralSettingsCacheTransactionArgs): Promise<GeneralSettingsCacheTransaction> {
  const queryKey = systemConfigQueryKey();
  await queryClient.cancelQueries({ queryKey });
  const previous = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (previous !== undefined) {
    queryClient.setQueryData<SystemConfigResponse>(queryKey, {
      ...previous,
      generalSettings: { ...previous.generalSettings, ...patch },
    });
  }

  return { previous: previous?.generalSettings };
}

interface RollbackGeneralSettingsCacheTransactionArgs {
  patch: Partial<AppSettings>;
  queryClient: QueryClient;
  transaction: GeneralSettingsCacheTransaction | undefined;
}

export function rollbackGeneralSettingsCacheTransaction({
  patch,
  queryClient,
  transaction,
}: RollbackGeneralSettingsCacheTransactionArgs): void {
  const previous = transaction?.previous;

  if (previous === undefined) return;
  const queryKey = systemConfigQueryKey();
  const current = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (current === undefined) return;

  const reverted = Object.fromEntries(
    Object.entries(previous).filter(([key]) => Object.hasOwn(patch, key)),
  );

  queryClient.setQueryData<SystemConfigResponse>(queryKey, {
    ...current,
    generalSettings: { ...current.generalSettings, ...reverted },
  });
}

export function readCachedGeneralSettings(
  queryClient: QueryClient,
): AppSettings | undefined {
  return queryClient.getQueryData<SystemConfigResponse>(systemConfigQueryKey())
    ?.generalSettings;
}
