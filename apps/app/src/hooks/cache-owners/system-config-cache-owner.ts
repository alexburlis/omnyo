import type { QueryClient } from "@tanstack/react-query";
import {
  applyAppKeybindingOverrides,
  type AppKeybindingOverrides,
  type AppSettings,
  type AppTheme,
  type AppThemeSelection,
} from "@omnyo/domain";
import type {
  UsageConsentRequest,
  UsageStatus,
} from "@omnyo/domain/usage-telemetry";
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

export interface UsagePrivacyCacheTransaction {
  optimistic: UsageStatus | undefined;
  previous: UsageStatus | undefined;
}

interface BeginUsagePrivacyCacheTransactionArgs {
  enabled: boolean;
  purpose: UsageConsentRequest["purpose"];
  queryClient: QueryClient;
}

export function beginUsagePrivacyCacheTransaction({
  enabled,
  purpose,
  queryClient,
}: BeginUsagePrivacyCacheTransactionArgs): UsagePrivacyCacheTransaction {
  void queryClient.cancelQueries({ queryKey: USAGE_PRIVACY_QUERY_KEY });

  const previous = queryClient.getQueryData<UsageStatus>(
    USAGE_PRIVACY_QUERY_KEY,
  );

  if (previous === undefined) {
    return { optimistic: undefined, previous: undefined };
  }

  const choice = enabled ? "granted" : "declined";

  const optimistic: UsageStatus =
    purpose === "count"
      ? {
          ...previous,
          count: {
            ...previous.count,
            choice,
            effective: enabled,
            reason: choice,
            noticeRequired: false,
          },
        }
      : purpose === "notice"
        ? {
            ...previous,
            count: {
              ...previous.count,
              noticeRequired: false,
            },
          }
        : {
            ...previous,
            product: {
              ...previous.product,
              choice,
              effective: enabled,
              reason: choice,
            },
          };

  queryClient.setQueryData(USAGE_PRIVACY_QUERY_KEY, optimistic);

  return { optimistic, previous };
}

export function rollbackUsagePrivacyCacheTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UsagePrivacyCacheTransaction | undefined;
}): void {
  const previous = transaction?.previous;
  const optimistic = transaction?.optimistic;

  if (previous === undefined || optimistic === undefined) return;

  const current = queryClient.getQueryData<UsageStatus>(
    USAGE_PRIVACY_QUERY_KEY,
  );

  if (
    current === undefined ||
    current.count.choice !== optimistic.count.choice ||
    current.count.noticeRequired !== optimistic.count.noticeRequired ||
    current.product.choice !== optimistic.product.choice
  ) {
    return;
  }

  queryClient.setQueryData(USAGE_PRIVACY_QUERY_KEY, previous);
}

interface KeyboardSettingsCacheTransaction {
  optimisticOverrides: AppKeybindingOverrides;
  previous:
    | Pick<SystemConfigResponse, "keybindings" | "keybindingOverrides">
    | undefined;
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

export function beginKeyboardSettingsCacheTransaction({
  overrides,
  queryClient,
}: BeginKeyboardSettingsCacheTransactionArgs): KeyboardSettingsCacheTransaction {
  const queryKey = systemConfigQueryKey();
  void queryClient.cancelQueries({ queryKey });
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

  return {
    optimisticOverrides: overrides,
    previous:
      previous === undefined
        ? undefined
        : {
            keybindings: previous.keybindings,
            keybindingOverrides: previous.keybindingOverrides,
          },
  };
}

function areKeybindingOverridesEqual(
  left: AppKeybindingOverrides,
  right: AppKeybindingOverrides,
): boolean {
  if (left.length !== right.length) return false;

  return left.every(
    (entry, index) =>
      entry.command === right[index]?.command &&
      entry.shortcut === right[index]?.shortcut,
  );
}

interface RollbackKeyboardSettingsCacheTransactionArgs {
  queryClient: QueryClient;
  transaction: KeyboardSettingsCacheTransaction | undefined;
}

export function rollbackKeyboardSettingsCacheTransaction({
  queryClient,
  transaction,
}: RollbackKeyboardSettingsCacheTransactionArgs): void {
  const previous = transaction?.previous;

  if (transaction === undefined || previous === undefined) return;
  const queryKey = systemConfigQueryKey();
  const current = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (
    current === undefined ||
    !areKeybindingOverridesEqual(
      current.keybindingOverrides,
      transaction.optimisticOverrides,
    )
  ) {
    return;
  }

  queryClient.setQueryData<SystemConfigResponse>(queryKey, {
    ...current,
    keybindings: previous.keybindings,
    keybindingOverrides: previous.keybindingOverrides,
  });
}

export interface GeneralSettingsCacheTransaction {
  previous: AppSettings | undefined;
}

interface BeginGeneralSettingsCacheTransactionArgs {
  patch: Partial<AppSettings>;
  queryClient: QueryClient;
}

export function beginGeneralSettingsCacheTransaction({
  patch,
  queryClient,
}: BeginGeneralSettingsCacheTransactionArgs): GeneralSettingsCacheTransaction {
  const queryKey = systemConfigQueryKey();
  void queryClient.cancelQueries({ queryKey });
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

  if (transaction === undefined || previous === undefined) return;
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

export interface AppearanceCacheTransaction {
  optimistic: AppTheme | undefined;
  previous: AppTheme | undefined;
}

export function beginAppearanceCacheTransaction({
  queryClient,
  selection,
}: {
  queryClient: QueryClient;
  selection: AppThemeSelection;
}): AppearanceCacheTransaction {
  const queryKey = systemConfigQueryKey();
  void queryClient.cancelQueries({ queryKey });
  const previous = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (previous === undefined) {
    return { optimistic: undefined, previous: undefined };
  }

  const optimistic: AppTheme = {
    ...previous.appearance,
    themeId: selection.themeId,
    faviconColor: selection.faviconColor,
  };

  queryClient.setQueryData<SystemConfigResponse>(queryKey, {
    ...previous,
    appearance: optimistic,
  });

  return { optimistic, previous: previous.appearance };
}

export function rollbackAppearanceCacheTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: AppearanceCacheTransaction | undefined;
}): void {
  const previous = transaction?.previous;
  const optimistic = transaction?.optimistic;

  if (previous === undefined || optimistic === undefined) return;
  const queryKey = systemConfigQueryKey();
  const current = queryClient.getQueryData<SystemConfigResponse>(queryKey);

  if (
    current === undefined ||
    current.appearance.themeId !== optimistic.themeId ||
    current.appearance.faviconColor !== optimistic.faviconColor
  ) {
    return;
  }

  queryClient.setQueryData<SystemConfigResponse>(queryKey, {
    ...current,
    appearance: previous,
  });
}
