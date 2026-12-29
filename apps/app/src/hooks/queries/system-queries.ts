import {
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";
import {
  QueryClientContext,
  notifyManager,
  partialMatchKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  QueryCacheNotifyEvent,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import type {
  PermissionMode,
  ProviderInfo,
  ProviderModelCatalogScope,
} from "@omnyo/domain";
import { SYSTEM_EXECUTION_OPTIONS_QUERY_KEY } from "@/hooks/queries/query-keys";
import {
  permissionModeValues,
  providerModelCatalogDependsOnWorkspace,
} from "@omnyo/domain";
import type {
  SystemCliSkillsStatusResponse,
  SystemExecutionOptionsResponse,
  SystemProvidersQuery,
  SystemProviderStatesResponse,
  SystemVersionResponse,
} from "@omnyo/server-contract";
import type { HostProviderCliStatusResponse as ProviderCliStatusResponse } from "@omnyo/server-contract";
import { appQueryClient } from "@/lib/app-query-client";
import { OmnyoHttpError, sdk } from "@/lib/sdk";
import { hydrateSystemConfigKeybindings } from "@/lib/hydrate-system-config";
import { isAbortLikeError } from "@/lib/mutation-errors";
import {
  modelCatalogCacheKey,
  readCachedModelCatalog,
  writeCachedModelCatalog,
} from "@/lib/model-catalog-cache";
import {
  providerListCacheKey,
  readCachedProviderList,
  writeCachedProviderList,
} from "@/lib/provider-list-cache";
import {
  useHostListRealtimeSubscription,
  useSystemRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import {
  allSystemExecutionOptionsQueryKeyPrefix,
  allSystemProvidersQueryKeyPrefix,
  hostProviderCliStatusQueryKey,
  systemCliSkillsQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
  systemProviderCatalogQueryKey,
  systemProviderStatesQueryKey,
  systemThemeQueryKey,
  systemVersionQueryKey,
  uiPreferencesQueryKey,
} from "./query-keys";
import { requireEnabledQueryArg, type QueryOptions } from "./query-helpers";
import {
  SERVER_SESSION_QUERY_POLICY,
  SESSION_STATIC_QUERY_POLICY,
} from "./query-policies";

interface UseSystemExecutionOptionsArgs {
  selectedModel?: string;
  claudeProfileId?: string;
  enabled?: boolean;
  environmentId?: string;
  hostId?: string;
  providerId?: string;
}

interface SystemExecutionOptionsQueryArgs {
  selectedModel?: string;
  claudeProfileId?: string;
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  writeLastKnown: boolean;
}

interface UseSystemProviderStatesOptions extends QueryOptions {
  environmentId?: string;
  hostId?: string;
  poll?: boolean;
}

type SystemProviderRoutingArgs =
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never };

type UseSystemProvidersArgs = QueryOptions &
  SystemProviderRoutingArgs &
  Pick<SystemProvidersQuery, "capability">;

type UseSystemProviderInfoArgs = UseSystemProvidersArgs & {
  providerId?: string;
};

const SYSTEM_EXECUTION_OPTIONS_RETRY_DELAY_MS = 250;

const SYSTEM_EXECUTION_OPTIONS_RETRY_COUNT = 1;

const PLACEHOLDER_PERMISSION_CEILING: PermissionMode = permissionModeValues[0];

function isSameExecutionOptionsRoute(
  previousQueryKey: QueryKey | undefined,
  environmentId: string | null,
  hostId: string | null,
): boolean {
  return (
    previousQueryKey?.[0] === SYSTEM_EXECUTION_OPTIONS_QUERY_KEY &&
    previousQueryKey[1] === environmentId &&
    previousQueryKey[2] === hostId
  );
}

function resolveExecutionOptionsPlaceholder({
  previousData,
  previousQueryKey,
  environmentId,
  hostId,
  providerId,
  claudeProfileId,
  catalogCacheKey,
  providersCacheKey,
}: {
  previousData: SystemExecutionOptionsResponse | undefined;
  previousQueryKey: QueryKey | undefined;
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  claudeProfileId?: string;
  catalogCacheKey: string;
  providersCacheKey: string;
}): SystemExecutionOptionsResponse | undefined {
  const sameRoute = isSameExecutionOptionsRoute(
    previousQueryKey,
    environmentId,
    hostId,
  );

  const sameClaudeProfile =
    claudeProfileId === undefined
      ? previousQueryKey?.[4] === undefined
      : previousQueryKey?.[4] === claudeProfileId;

  const previousProviders =
    sameRoute && sameClaudeProfile ? previousData?.providers : undefined;

  const cached = readCachedModelCatalog(catalogCacheKey);

  if (
    claudeProfileId !== undefined &&
    cached === null &&
    !(sameRoute && sameClaudeProfile && previousData !== undefined)
  ) {
    return undefined;
  }

  const remembered = readCachedProviderList(providersCacheKey);

  const providers =
    previousProviders ??
    (remembered !== null && remembered.length > 0 ? remembered : null);

  if (
    providers === null ||
    (providerId !== null &&
      !providers.some((provider) => provider.id === providerId))
  ) {
    return undefined;
  }

  return {
    providers,
    models:
      cached?.models ??
      (sameRoute && sameClaudeProfile ? (previousData?.models ?? []) : []),
    selectedOnlyModels:
      cached?.selectedOnlyModels ??
      (sameRoute && sameClaudeProfile
        ? (previousData?.selectedOnlyModels ?? [])
        : []),
    permissionCeiling: PLACEHOLDER_PERMISSION_CEILING,
    modelLoadError: null,
    modelNotice: null,
  };
}

export function findCachedProviderInfo(
  queryClient: import("@tanstack/react-query").QueryClient,
  providerId: string,
): ProviderInfo | null {
  const entries = queryClient.getQueriesData<SystemExecutionOptionsResponse>({
    queryKey: [SYSTEM_EXECUTION_OPTIONS_QUERY_KEY],
  });

  for (const [, data] of entries) {
    const match = data?.providers.find((info) => info.id === providerId);

    if (match !== undefined) {
      return match;
    }
  }

  return null;
}

function shouldRetrySystemExecutionOptions(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= SYSTEM_EXECUTION_OPTIONS_RETRY_COUNT) {
    return false;
  }

  if (isAbortLikeError(error)) {
    return false;
  }

  if (error instanceof OmnyoHttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }

  return true;
}

const KNOWN_PROVIDER_MODEL_CATALOG_SCOPE_MAX = 64;

const knownProviderModelCatalogScopesByClient = new WeakMap<
  QueryClient,
  Map<string, ProviderModelCatalogScope>
>();

function rememberProviderModelCatalogScopes(
  queryClient: QueryClient,
  providers: readonly ProviderInfo[] | undefined,
): void {
  if (!providers || providers.length === 0) return;

  let scopes = knownProviderModelCatalogScopesByClient.get(queryClient);

  if (scopes === undefined) {
    scopes = new Map();
    knownProviderModelCatalogScopesByClient.set(queryClient, scopes);
  }

  for (const provider of providers) {
    const scope = provider.capabilities.modelCatalogScope;

    if (scope === undefined) continue;
    scopes.delete(provider.id);
    scopes.set(provider.id, scope);

    while (scopes.size > KNOWN_PROVIDER_MODEL_CATALOG_SCOPE_MAX) {
      const oldest = scopes.keys().next().value;

      if (oldest === undefined) break;
      scopes.delete(oldest);
    }
  }
}

function readKnownProviderModelCatalogScope(
  queryClient: QueryClient,
  providerId: string,
): ProviderModelCatalogScope | undefined {
  if (providerId.length === 0) {
    return undefined;
  }

  const scopeIn = (
    providers: readonly ProviderInfo[] | undefined,
  ): ProviderModelCatalogScope | undefined =>
    providers?.find((provider) => provider.id === providerId)?.capabilities
      .modelCatalogScope;

  for (const [, options] of queryClient.getQueriesData<{
    providers: ProviderInfo[];
  }>({ queryKey: allSystemExecutionOptionsQueryKeyPrefix() })) {
    const scope = scopeIn(options?.providers);

    if (scope !== undefined) {
      return scope;
    }
  }

  for (const [, providers] of queryClient.getQueriesData<ProviderInfo[]>({
    queryKey: allSystemProvidersQueryKeyPrefix(),
  })) {
    const scope = scopeIn(providers);

    if (scope !== undefined) {
      return scope;
    }
  }

  return knownProviderModelCatalogScopesByClient
    .get(queryClient)
    ?.get(providerId);
}

function isProviderRosterCacheChange(event: QueryCacheNotifyEvent): boolean {
  if (
    event.type !== "added" &&
    event.type !== "removed" &&
    event.type !== "updated"
  ) {
    return false;
  }

  return (
    partialMatchKey(
      event.query.queryKey,
      allSystemExecutionOptionsQueryKeyPrefix(),
    ) ||
    partialMatchKey(event.query.queryKey, allSystemProvidersQueryKeyPrefix())
  );
}

export function useKnownProviderModelCatalogScope(
  providerId: string,
): ProviderModelCatalogScope | undefined {
  const queryClient = useQueryClient();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const notify = notifyManager.batchCalls(onStoreChange);

      return queryClient.getQueryCache().subscribe((event) => {
        if (isProviderRosterCacheChange(event)) {
          notify();
        }
      });
    },
    [queryClient],
  );

  const getSnapshot = () =>
    readKnownProviderModelCatalogScope(queryClient, providerId);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSystemProviders(args: UseSystemProvidersArgs = {}) {
  const capability = args.capability ?? null;
  const environmentId = args.environmentId ?? null;
  const hostId = args.hostId ?? null;
  const enabled = args.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });
  const providersCacheKey = providerListCacheKey({ environmentId, hostId });

  return useQuery<ProviderInfo[]>({
    queryKey: systemProvidersQueryKey({ capability, environmentId, hostId }),
    queryFn: async ({ signal, client }) => {
      const capabilityFilter =
        args.capability === undefined ? {} : { capability: args.capability };

      const providers = await (args.environmentId !== undefined
        ? sdk.providers.list({
            ...capabilityFilter,
            environmentId: args.environmentId,
            signal,
          })
        : args.hostId !== undefined
          ? sdk.providers.list({
              ...capabilityFilter,
              hostId: args.hostId,
              signal,
            })
          : sdk.providers.list({ ...capabilityFilter, signal }));

      rememberProviderModelCatalogScopes(client, providers);

      if (capability === null) {
        writeCachedProviderList(providersCacheKey, providers);
      }

      return providers;
    },
    enabled,
    staleTime: 5 * 60_000,
    placeholderData: () => {
      const remembered = readCachedProviderList(providersCacheKey);

      if (remembered === null) return undefined;

      const eligible =
        capability === null
          ? remembered
          : remembered.filter((provider) => provider.maintenance[capability]);

      return eligible.length > 0 ? eligible : undefined;
    },
  });
}

export function useSystemProviderInfo({
  providerId,
  ...args
}: UseSystemProviderInfoArgs): ProviderInfo | null {
  const queryClient = useQueryClient();

  const providersQuery = useSystemProviders({
    ...args,
    enabled: (args.enabled ?? true) && providerId !== undefined,
  });

  return (
    providersQuery.data?.find((provider) => provider.id === providerId) ??
    (providerId === undefined
      ? null
      : findCachedProviderInfo(queryClient, providerId))
  );
}

async function requestOfferedProviderExecutionOptions({
  selectedModel,
  claudeProfileId,
  environmentId,
  hostId,
  providerId,
  signal,
}: Omit<SystemExecutionOptionsQueryArgs, "writeLastKnown"> & {
  signal: AbortSignal;
}): Promise<{
  response: SystemExecutionOptionsResponse;
  loadedProviderId: string | null;
}> {
  const request = (requestedProviderId: string | null) =>
    sdk.system.executionOptions({
      environmentId: environmentId ?? undefined,
      hostId: hostId ?? undefined,
      providerId: requestedProviderId ?? undefined,
      ...(requestedProviderId === providerId && selectedModel !== undefined
        ? { selectedModel }
        : {}),
      ...(claudeProfileId === undefined ? {} : { claudeProfileId }),
      signal,
    });

  const response = await request(providerId);
  const fallbackProviderId = response.providers[0]?.id;

  if (
    claudeProfileId !== undefined ||
    providerId === null ||
    fallbackProviderId === undefined ||
    response.providers.some((provider) => provider.id === providerId)
  ) {
    return { response, loadedProviderId: providerId };
  }

  return {
    response: await request(fallbackProviderId),
    loadedProviderId: fallbackProviderId,
  };
}

export function systemExecutionOptionsQueryOptions({
  selectedModel,
  claudeProfileId,
  environmentId,
  hostId,
  providerId,
  writeLastKnown,
}: SystemExecutionOptionsQueryArgs) {
  return queryOptions<SystemExecutionOptionsResponse>({
    queryKey: systemExecutionOptionsQueryKey({
      selectedModel,
      claudeProfileId,
      environmentId,
      hostId,
      providerId,
    }),
    queryFn: async ({ signal, client }) => {
      const { response, loadedProviderId } =
        await requestOfferedProviderExecutionOptions({
          selectedModel,
          claudeProfileId,
          environmentId,
          hostId,
          providerId,
          signal,
        });

      rememberProviderModelCatalogScopes(client, response.providers);

      const modelsProviderId =
        loadedProviderId ?? response.providers[0]?.id ?? null;

      if (writeLastKnown) {
        if (claudeProfileId === undefined) {
          writeCachedProviderList(
            providerListCacheKey({ environmentId, hostId }),
            response.providers,
          );
        }

        if (response.modelLoadError === null) {
          const catalog = {
            models: response.models,
            selectedOnlyModels: response.selectedOnlyModels,
          };

          writeCachedModelCatalog(
            modelCatalogCacheKey({
              environmentId,
              hostId,
              providerId: loadedProviderId,
              claudeProfileId,
            }),
            catalog,
          );

          if (loadedProviderId === null && modelsProviderId !== null) {
            writeCachedModelCatalog(
              modelCatalogCacheKey({
                environmentId,
                hostId,
                providerId: modelsProviderId,
                claudeProfileId,
              }),
              catalog,
            );
          }
        }
      }

      if (
        writeLastKnown &&
        response.modelLoadError?.providerId === modelsProviderId &&
        response.models.length === 0 &&
        response.selectedOnlyModels.length === 0 &&
        (response.modelLoadError?.code === "failed" ||
          response.modelLoadError?.code === "timeout")
      ) {
        const cached = readCachedModelCatalog(
          modelCatalogCacheKey({
            environmentId,
            hostId,
            providerId: modelsProviderId,
            claudeProfileId,
          }),
        );

        if (
          cached !== null &&
          (cached.models.length > 0 || cached.selectedOnlyModels.length > 0)
        ) {
          return { ...response, ...cached, modelLoadError: null };
        }
      }

      return response;
    },
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000,
    retry: shouldRetrySystemExecutionOptions,
    retryDelay: SYSTEM_EXECUTION_OPTIONS_RETRY_DELAY_MS,
  });
}

export function threadModelCatalogRouting(
  environmentId: string | undefined,
  environmentHostId: string | undefined,
  scope: ProviderModelCatalogScope | undefined,
): SystemProviderRoutingArgs {
  if (environmentId === undefined) return {};

  if (
    environmentHostId !== undefined &&
    !providerModelCatalogDependsOnWorkspace(scope)
  )
    return { hostId: environmentHostId };

  return { environmentId };
}

export interface ThreadComposerModelSource {
  providerId: string;
  environmentId: string | null;
  environmentHostId?: string;
  claudeProfileId?: string;
}

export function usePreloadThreadComposerModels({
  providerId,
  environmentId,
  environmentHostId,
  claudeProfileId,
}: ThreadComposerModelSource) {
  const queryClient = useQueryClient();
  const scope = useKnownProviderModelCatalogScope(providerId);

  useEffect(() => {
    if (!providerId) return;

    if (
      environmentId !== null &&
      (scope === undefined || (scope === "host" && !environmentHostId))
    )
      return;

    const routing = threadModelCatalogRouting(
      environmentId ?? undefined,
      environmentHostId,
      scope,
    );

    void queryClient.prefetchQuery(
      systemExecutionOptionsQueryOptions({
        environmentId: routing.environmentId ?? null,
        hostId: routing.hostId ?? null,
        providerId,
        claudeProfileId:
          providerId === "claude-code" ? claudeProfileId : undefined,
        writeLastKnown: true,
      }),
    );
  }, [
    claudeProfileId,
    environmentHostId,
    environmentId,
    providerId,
    queryClient,
    scope,
  ]);
}

export function prefetchSystemExecutionOptions(
  queryClient: QueryClient,
  args: { routing: SystemProvidersQuery; providerIds: readonly string[] },
): void {
  for (const providerId of args.providerIds) {
    void queryClient.prefetchQuery(
      systemExecutionOptionsQueryOptions({
        environmentId: args.routing.environmentId ?? null,
        hostId: args.routing.hostId ?? null,
        providerId,
        writeLastKnown: false,
      }),
    );
  }
}

export function useSystemExecutionOptions(
  args: UseSystemExecutionOptionsArgs = {},
) {
  const environmentId = args.environmentId ?? null;
  const hostId = args.hostId ?? null;
  const providerId = args.providerId ?? null;
  const claudeProfileId = args.claudeProfileId;
  const enabled = args.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });
  const providersCacheKey = providerListCacheKey({ environmentId, hostId });

  const catalogCacheKey = modelCatalogCacheKey({
    environmentId,
    hostId,
    providerId,
    claudeProfileId,
  });

  return useQuery({
    ...systemExecutionOptionsQueryOptions({
      selectedModel: args.selectedModel,
      claudeProfileId,
      environmentId,
      hostId,
      providerId,
      writeLastKnown: true,
    }),
    enabled,
    placeholderData: (previousData, previousQuery) =>
      resolveExecutionOptionsPlaceholder({
        previousData,
        previousQueryKey: previousQuery?.queryKey,
        environmentId,
        hostId,
        providerId,
        claudeProfileId,
        catalogCacheKey,
        providersCacheKey,
      }),
  });
}

export function systemConfigQueryOptions() {
  return queryOptions({
    queryKey: systemConfigQueryKey(),
    queryFn: async ({ signal }) =>
      hydrateSystemConfigKeybindings(await sdk.system.config({ signal })),
    staleTime: 5 * 60_000,
  });
}

export function uiPreferencesQueryOptions() {
  return queryOptions({
    queryKey: uiPreferencesQueryKey(),
    queryFn: ({ signal }) => sdk.system.uiPreferences.list({ signal }),
    staleTime: 5 * 60_000,
  });
}

export function useUiPreferences(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...uiPreferencesQueryOptions(),
    enabled,
  });
}

export function systemThemeQueryOptions(themeId: string) {
  return queryOptions({
    queryKey: systemThemeQueryKey(themeId),
    queryFn: ({ signal }) => sdk.theme.resolve({ signal, themeId }),
    staleTime: 5 * 60_000,
  });
}

export function useSystemConfig(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...systemConfigQueryOptions(),
    enabled,
  });
}

export function useCliSkillsStatus(options?: QueryOptions) {
  return useQuery<SystemCliSkillsStatusResponse>({
    queryKey: systemCliSkillsQueryKey(),
    queryFn: ({ signal }) => sdk.system.cliSkillsStatus({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 30_000,
  });
}

export function useSystemVersion(options?: QueryOptions) {
  const queryClient = useContext(QueryClientContext) ?? appQueryClient;

  return useQuery<SystemVersionResponse>(
    {
      queryKey: systemVersionQueryKey(),
      queryFn: ({ signal }) => sdk.system.version({ signal }),
      enabled: options?.enabled ?? true,
      ...SERVER_SESSION_QUERY_POLICY,
    },
    queryClient,
  );
}

interface UseHostProviderCliStatusArgs {
  hostId: string | null;
  enabled?: boolean;
  refreshOnOpen?: boolean;
}

export function useHostProviderCliStatus({
  hostId,
  enabled,
  refreshOnOpen = false,
}: UseHostProviderCliStatusArgs) {
  return useQuery<ProviderCliStatusResponse>({
    queryKey: hostProviderCliStatusQueryKey(hostId),
    queryFn: ({ signal }) =>
      sdk.hosts.providerCliStatus({
        hostId: requireEnabledQueryArg({
          value: hostId,
          hookName: "useHostProviderCliStatus",
          argName: "hostId",
        }),
        signal,
      }),
    enabled: (enabled ?? true) && hostId !== null,
    ...SESSION_STATIC_QUERY_POLICY,

    ...(refreshOnOpen ? { refetchOnMount: false, staleTime: 5 * 60_000 } : {}),
  });
}

export function useSystemProviderStates(
  options: UseSystemProviderStatesOptions = {},
) {
  const environmentId = options.environmentId ?? null;
  const hostId = options.hostId ?? null;

  return useQuery<SystemProviderStatesResponse>({
    queryKey: systemProviderStatesQueryKey({ environmentId, hostId }),
    queryFn: ({ signal }) =>
      sdk.system.providerStates({
        environmentId: options.environmentId,
        hostId: options.hostId,
        signal,
      }),
    enabled: options.enabled ?? true,
    ...(options.poll === false
      ? { staleTime: 5 * 60_000 }
      : { refetchInterval: 15_000, staleTime: 15_000 }),
  });
}

export function useSystemProviderCatalog() {
  useSystemRealtimeSubscription({ enabled: true });

  return useQuery({
    queryKey: systemProviderCatalogQueryKey(),
    queryFn: () => sdk.providers.catalog(),
    staleTime: 5 * 60_000,
  });
}
