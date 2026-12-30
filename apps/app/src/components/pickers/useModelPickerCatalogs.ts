import { useMemo } from "react";
import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  buildProviderCliIssue,
  hasProviderCliAction,
  type ProviderCliActionableIssue,
} from "@/components/provider-cli/provider-cli-install";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useHosts } from "@/hooks/queries/host-queries";
import { useAtomValue } from "jotai";
import type { ProviderInfo, SessionOptionSelections } from "@omnyo/domain";
import type {
  SystemExecutionOptionsModelLoadError,
  SystemExecutionOptionsModelNotice,
  SystemExecutionOptionsResponse,
  SystemProvidersQuery,
} from "@omnyo/server-contract";
import {
  systemExecutionOptionsQueryOptions,
  useHostProviderCliStatus,
  useSystemProviderCatalog,
} from "@/hooks/queries/system-queries";
import {
  resolveModelPickerRows,
  type ModelPickerRows,
} from "@/hooks/thread-creation-options/model-catalog-selection";
import { formatModelLabel } from "@/hooks/thread-creation-options/selection-state";
import {
  useHostListRealtimeSubscription,
  useSystemRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import {
  modelPickerCatalogStatus,
  type ModelPickerProviderCatalog,
} from "./model-picker-selection";
import { modelPickerHiddenModelsAtom } from "./modelPickerPreferences";

export interface UseModelPickerCatalogsArgs {
  routing: SystemProvidersQuery;
  providers: readonly ProviderInfo[];
  selectedProviderId: string;
  enabled: boolean;
  sessionOptionSelectionsForProvider: (
    providerId: string,
  ) => SessionOptionSelections;
}

export interface SelectedModelPickerCatalogArgs extends ModelPickerRows {
  provider: ProviderInfo;
  modelCatalogIsVerified: boolean;
  modelLoadFailed: boolean;
  modelLoadError: SystemExecutionOptionsModelLoadError | null;
  modelNotice: SystemExecutionOptionsModelNotice | null;
}

interface CatalogQueryState {
  data: SystemExecutionOptionsResponse | undefined;
  isError: boolean;
  isPlaceholderData: boolean;
}

const NO_ROWS: ModelPickerRows = {
  modelOptions: [],
  moreModelOptions: [],
  catalogModelOptions: [],
};

const NO_HIDDEN_MODELS: ReadonlySet<string> = new Set();

function combineCatalogQueries(
  results: UseQueryResult<SystemExecutionOptionsResponse>[],
): CatalogQueryState[] {
  return results.map((result) => ({
    data: result.data,
    isError: result.isError,
    isPlaceholderData: result.isPlaceholderData,
  }));
}

function siblingCatalog(
  provider: ProviderInfo,
  state: CatalogQueryState | undefined,
  hiddenModels: ReadonlySet<string>,
  sessionOptionSelections: SessionOptionSelections,
): ModelPickerProviderCatalog {
  const data = state?.data;

  const offersProvider =
    data?.providers.some((offered) => offered.id === provider.id) ?? false;

  const loadError = offersProvider ? (data?.modelLoadError ?? null) : null;

  const settled =
    data !== undefined && state?.isPlaceholderData === false && offersProvider;

  const rows =
    data === undefined || !offersProvider
      ? NO_ROWS
      : resolveModelPickerRows({
          models: data.models,
          selectedOnlyModels: data.selectedOnlyModels,
          sessionOptionSelections,
          hiddenModels,
          provider,
          formatModelLabel,
        });

  return {
    providerId: provider.id,
    provider,
    status: modelPickerCatalogStatus({
      verified: settled && state?.isError === false && loadError === null,
      failed:
        state?.isError === true ||
        loadError !== null ||
        (data !== undefined && !offersProvider),
    }),
    loadError,
    notice: offersProvider ? (data?.modelNotice ?? null) : null,
    ...rows,
  };
}

export function selectedModelPickerCatalog({
  provider,
  modelCatalogIsVerified,
  modelLoadFailed,
  modelLoadError,
  modelNotice,
  modelOptions,
  moreModelOptions,
  catalogModelOptions,
}: SelectedModelPickerCatalogArgs): ModelPickerProviderCatalog {
  return {
    providerId: provider.id,
    provider,
    status: modelPickerCatalogStatus({
      verified: modelCatalogIsVerified,
      failed: modelLoadFailed,
    }),
    loadError: modelLoadError,
    notice: modelNotice,
    modelOptions,
    moreModelOptions,
    catalogModelOptions,
  };
}

export function useModelPickerCatalogs({
  routing,
  providers,
  selectedProviderId,
  enabled,
  sessionOptionSelectionsForProvider,
}: UseModelPickerCatalogsArgs): readonly ModelPickerProviderCatalog[] {
  useSystemRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });

  const queryClient = useQueryClient();
  const environmentId = routing.environmentId ?? null;
  const hostId = routing.hostId ?? null;

  const siblings = useMemo(
    () => providers.filter((provider) => provider.id !== selectedProviderId),
    [providers, selectedProviderId],
  );

  const activeStates = useQueries({
    queries: enabled
      ? siblings.map((provider) => ({
          ...systemExecutionOptionsQueryOptions({
            environmentId,
            hostId,
            providerId: provider.id,
            writeLastKnown: false,
          }),
          enabled: true,
        }))
      : [],
    combine: combineCatalogQueries,
  });

  const states = useMemo<CatalogQueryState[]>(() => {
    if (enabled) return activeStates;

    return siblings.map((provider) => {
      const options = systemExecutionOptionsQueryOptions({
        environmentId,
        hostId,
        providerId: provider.id,
        writeLastKnown: false,
      });

      const cached = queryClient.getQueryState<SystemExecutionOptionsResponse>(
        options.queryKey,
      );

      return {
        data: cached?.data,
        isError: cached?.status === "error",
        isPlaceholderData: false,
      };
    });
  }, [activeStates, enabled, environmentId, hostId, queryClient, siblings]);

  const hiddenModels = useAtomValue(modelPickerHiddenModelsAtom);

  return useMemo(
    () =>
      siblings.map((provider, index) => {
        const hidden = hiddenModels[provider.id];

        return siblingCatalog(
          provider,
          states[index],
          hidden === undefined ? NO_HIDDEN_MODELS : new Set(hidden),
          sessionOptionSelectionsForProvider(provider.id),
        );
      }),
    [hiddenModels, sessionOptionSelectionsForProvider, siblings, states],
  );
}

export function useModelPickerRegistry() {
  const { data } = useSystemProviderCatalog();

  return useMemo(
    () => ({
      registered: new Map((data ?? []).map((entry) => [entry.id, entry])),
      disabledProviders: new Map(
        (data ?? [])
          .filter((entry) => !entry.enabled || !entry.pluginEnabled)
          .map((entry) => [entry.id, entry.displayName]),
      ),
    }),
    [data],
  );
}

export function useDisabledProviderLabels(): ReadonlyMap<string, string> {
  return useModelPickerRegistry().disabledProviders;
}

export interface PickerCliInstall {
  hostId: string;
  hostName: string;
  issue: ProviderCliActionableIssue;
  checking: boolean;
}

export function usePickerCliContext(
  routing: SystemProvidersQuery,
  enabled: boolean,
  disabledProviders: ReadonlyMap<string, string>,
) {
  const environment = useEnvironment(routing.environmentId, { enabled });

  const hostId = routing.environmentId
    ? environment.data?.hostId
    : routing.hostId;

  const hosts = useHosts({ enabled: enabled && hostId !== undefined });
  const host = hosts.data?.find((candidate) => candidate.id === hostId);

  const connected =
    host?.status === "connected" &&
    host.lifecycle.phase === "active" &&
    host.executionEnabled !== false &&
    !hosts.isError &&
    (!routing.environmentId || !environment.isError);

  const status = useHostProviderCliStatus({
    hostId: hostId ?? null,
    enabled: enabled && connected,
    refreshOnOpen: true,
  });

  const installs = useMemo(() => {
    const actions = new Map<string, PickerCliInstall>();

    if (!connected || status.isError || !status.data) return actions;

    for (const [provider, cli] of Object.entries(status.data)) {
      if (
        cli.installed ||
        cli.installAction?.kind !== "install" ||
        disabledProviders.has(provider)
      )
        continue;

      const issue = buildProviderCliIssue({ provider, status: cli });

      if (!issue || !hasProviderCliAction(issue)) continue;

      actions.set(provider, {
        hostId: host.id,
        hostName: host.name,
        issue,
        checking:
          status.isFetching ||
          (Boolean(routing.environmentId) && environment.isFetching),
      });
    }

    return actions;
  }, [
    connected,
    disabledProviders,
    environment.isFetching,
    host,
    routing.environmentId,
    status.data,
    status.isError,
    status.isFetching,
  ]);

  const loginHost =
    enabled &&
    connected &&
    host.availability !== "away" &&
    host.type !== "ephemeral" &&
    (!host.sharing || host.sharing.audience === "personal") &&
    (!routing.environmentId || !environment.isPlaceholderData)
      ? { hostId: host.id, hostName: host.name }
      : null;

  return { installs, hostName: host?.name, loginHost };
}
