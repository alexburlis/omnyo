import {
  hostUnavailableErrorDetailsSchema,
  type SystemExecutionOptionsModelLoadErrorCode,
  type SystemExecutionOptionsModelLoadError,
  type SystemExecutionOptionsModelNotice,
  type SystemExecutionOptionsQuery,
  type SystemExecutionOptionsResponse,
  type SystemProvidersQuery,
} from "@omnyo/server-contract";
import { type CustomProviderModel } from "@omnyo/config/managed-app-config";
import {
  reasoningEffortsForLevels,
  type AvailableModel,
  type ProviderInfo,
} from "@omnyo/domain";
import { getAppSettings, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type {
  HostDaemonBridgeLaunch,
  ProviderHealthResult,
} from "@omnyo/host-daemon-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { getHostPermissionCeiling } from "../hosts/permission-ceiling.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
} from "../lib/entity-lookup.js";
import { expectedFallbackErrorLogFields } from "../lib/error-log-fields.js";
import { isSuspendedHostUnavailableError } from "../lib/lifecycle-api-errors.js";
import {
  createProviderListingBudget,
  type ProviderListingBudget,
} from "../providers/native-roots.js";
import {
  toProviderModelCatalogFailureCode,
  toProviderModelCatalogFailureDetail,
  type ProviderModelCatalogAccess,
} from "../providers/provider-model-catalog-store.js";
import type {
  ProviderHealthCacheKey,
  ProviderRegistryService,
} from "../providers/provider-registry.js";
import { getSupportedReasoningLevelsForProvider } from "../threads/thread-reasoning-policy.js";
import { resolvePluginProviderModelNotice } from "../plugins/plugin-agent-contributions.js";
import { resolveSystemLookupHostId } from "./host-lookup.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";
import { requireThreadClaudeProfile } from "../providers/claude-profiles.js";

type SystemExecutionOptionsRequest = SystemExecutionOptionsQuery;

interface BuildModelLoadErrorArgs {
  error: ApiError;
  provider: ProviderInfo;
}

interface ResolveSystemProviderModelsArgs {
  claudeProfileId?: string;
  cwd?: string;
  hostId: string;
  ownerUserId?: string;
  providerId: string;
}

type ModelListResult = Pick<
  SystemExecutionOptionsResponse,
  "modelLoadError" | "models" | "selectedOnlyModels"
> &
  Partial<Pick<SystemExecutionOptionsResponse, "modelNotice">>;

function unavailableProviderModelResult(providerId: string): ModelListResult {
  return {
    models: [],
    selectedOnlyModels: [],
    modelLoadError: { providerId, code: "provider_unavailable", detail: null },
  };
}

interface AppendCustomModelsArgs {
  customModels: CustomProviderModel[];
  models: AvailableModel[];
  providerId: string;
  selectedOnlyModels: AvailableModel[];
}

type AppendCustomModelsResult = Pick<
  SystemExecutionOptionsResponse,
  "models" | "selectedOnlyModels"
>;

type ProviderCapabilityFilter =
  | NonNullable<SystemProvidersQuery["capability"]>
  | "installation";

type ListSystemProviderInfosRequest = Omit<
  SystemProvidersQuery,
  "capability"
> & {
  capability?: ProviderCapabilityFilter;
  onlyProviderId?: string;
  onHealth?: ProviderDiscoveryHealthObserver;
  ownerUserId?: string;
};

export interface ProviderDiscoveryHealth {
  hostId: string;
  providerId: string;
  bridgeLaunch: HostDaemonBridgeLaunch;
  result: ProviderHealthResult;
}

type ProviderDiscoveryHealthObserver = (
  observation: ProviderDiscoveryHealth,
) => void;

interface ProviderFilter {
  capability?: ProviderCapabilityFilter;
  providerId?: string;
}

interface ResolveSystemProviderInfosPlanResult {
  hostId: string | null;
  hostLookupError: ApiError | null;
  providersPromise: Promise<ProviderInfo[]>;
}

function providerMatchesFilter(
  provider: ProviderInfo,
  { capability, providerId }: ProviderFilter,
): boolean {
  if (providerId !== undefined && provider.id !== providerId) return false;

  switch (capability) {
    case "installation":
      return provider.maintenance.installation;
    case "usage":
      return provider.maintenance.usage;
    case undefined:
      return true;
  }
}

function listConfiguredSystemProviderInfos(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  filter: ProviderFilter = {},
): ProviderInfo[] {
  const disabled = deps.providerRegistry.disabledProviderIds();

  return deps.providerRegistry
    .list()
    .filter(
      (entry) =>
        !disabled.has(entry.info.id) &&
        entry.visibility === "always" &&
        providerMatchesFilter(entry.info, filter),
    )
    .map((entry) => entry.info);
}

function includeRequestedRegisteredProvider(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  providers: ProviderInfo[],
  providerId: string | undefined,
): ProviderInfo[] {
  if (
    providerId === undefined ||
    providers.some((provider) => provider.id === providerId)
  ) {
    return providers;
  }

  const registration = deps.providerRegistry.get(providerId);

  return registration === null ||
    deps.providerRegistry.disabledProviderIds().has(providerId)
    ? providers
    : [...providers, registration.info];
}

const HOST_DISCOVERY_STARTUP_GRACE_MS = 60_000;

function isDisconnectedHostUnavailableDuringStartupGrace(
  deps: Pick<LoggedWorkSessionDeps, "hub">,
  error: ApiError,
): boolean {
  if (error.body.code !== "host_unavailable") return false;
  const startedAt = deps.hub.startedAt;

  if (
    typeof startedAt !== "number" ||
    Date.now() - startedAt >= HOST_DISCOVERY_STARTUP_GRACE_MS
  ) {
    return false;
  }

  const parsed = hostUnavailableErrorDetailsSchema.safeParse(
    error.body.details,
  );

  return parsed.success && parsed.data.reason === "disconnected";
}

function canOmitProviderDiscoveryForError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && (error.status === 502 || error.status === 504)
  );
}

async function listInstalledPluginProviderInfos(
  deps: LoggedWorkSessionDeps,
  hostId: string,
  filter: ProviderFilter,
  onHealth?: ProviderDiscoveryHealthObserver,
): Promise<ProviderInfo[]> {
  const disabled = deps.providerRegistry.disabledProviderIds();

  const registrations = deps.providerRegistry
    .list()
    .filter(
      (registration) =>
        !disabled.has(registration.info.id) &&
        registration.visibility === "installed" &&
        providerMatchesFilter(registration.info, filter),
    );

  const budget = createProviderListingBudget();

  const results = await mapProviderMaintenanceRequests(
    registrations,
    async (registration) => {
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        deps,
        registration.info.id,
      );

      if (bridgeLaunch === null) return null;

      const cacheKey: ProviderHealthCacheKey = {
        hostId,
        providerId: registration.info.id,
      };

      const probe = async (
        probeBudget: ProviderListingBudget,
        observe?: ProviderDiscoveryHealthObserver,
      ) => {
        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: probeBudget.remainingMs(),
          command: {
            type: "provider.health",
            providerId: registration.info.id,
            bridgeLaunch,
          },
        });

        observe?.({
          hostId,
          providerId: registration.info.id,
          bridgeLaunch,
          result,
        });

        return result.supported && result.health.status !== "not_installed";
      };

      const cached = deps.providerRegistry.lookupInstalled(cacheKey);

      try {
        const installed = cached ?? probe(budget, onHealth);

        if (cached === undefined) {
          deps.providerRegistry.rememberInstalled(cacheKey, installed);
        } else {
          void deps.providerRegistry.revalidateInstalled(
            cacheKey,
            () => probe(createProviderListingBudget()),
            { keepOnError: canOmitProviderDiscoveryForError },
          );
        }

        return (await installed) ? registration.info : null;
      } catch (error) {
        deps.providerRegistry.forgetInstalledKey(cacheKey);

        if (!canOmitProviderDiscoveryForError(error)) {
          throw error;
        }

        if (!isSuspendedHostUnavailableError(error)) {
          const logFields = {
            ...expectedFallbackErrorLogFields(error),
            hostId,
            providerId: registration.info.id,
          };

          if (isDisconnectedHostUnavailableDuringStartupGrace(deps, error)) {
            deps.logger.debug(
              logFields,
              "Failed to resolve installed-only provider status during startup grace",
            );
          } else {
            deps.logger.warn(
              logFields,
              "Failed to resolve installed-only provider status",
            );
          }
        }

        return null;
      }
    },
  );

  return results.filter(
    (provider): provider is ProviderInfo => provider !== null,
  );
}

export async function listSystemProviderInfosForHost(
  deps: LoggedWorkSessionDeps,
  hostId: string,
  filter: ProviderFilter = {},
  onHealth?: ProviderDiscoveryHealthObserver,
): Promise<ProviderInfo[]> {
  const configured = listConfiguredSystemProviderInfos(deps, filter);

  const installed = await listInstalledPluginProviderInfos(
    deps,
    hostId,
    filter,
    onHealth,
  );

  const visibleIds = new Set([
    ...configured.map((provider) => provider.id),
    ...installed.map((provider) => provider.id),
  ]);

  return deps.providerRegistry
    .list()
    .filter((registration) => visibleIds.has(registration.info.id))
    .map((registration) => registration.info);
}

function resolveSystemProviderInfosPlan(
  deps: LoggedWorkSessionDeps,
  query: ListSystemProviderInfosRequest = {},
): ResolveSystemProviderInfosPlanResult {
  try {
    const hostId = resolveSystemLookupHostId(deps, query, query.ownerUserId);
    requireConnectedHostSession(deps, hostId, query.ownerUserId);

    return {
      hostId,
      hostLookupError: null,
      providersPromise: listSystemProviderInfosForHost(
        deps,
        hostId,
        {
          capability: query.capability,
          providerId: query.onlyProviderId,
        },
        query.onHealth,
      ),
    };
  } catch (error) {
    if (!canOmitProviderDiscoveryForError(error)) {
      throw error;
    }

    if (!isSuspendedHostUnavailableError(error)) {
      if (isDisconnectedHostUnavailableDuringStartupGrace(deps, error)) {
        deps.logger.debug(
          expectedFallbackErrorLogFields(error),
          "Failed to resolve host for provider discovery during startup grace",
        );
      } else {
        deps.logger.warn(
          expectedFallbackErrorLogFields(error),
          "Failed to resolve host for provider discovery",
        );
      }
    }

    return {
      hostId: null,
      hostLookupError: error,
      providersPromise: Promise.resolve(
        listConfiguredSystemProviderInfos(deps, {
          capability: query.capability,
          providerId: query.onlyProviderId,
        }),
      ),
    };
  }
}

export async function listSystemProviderInfos(
  deps: LoggedWorkSessionDeps,
  query: ListSystemProviderInfosRequest = {},
): Promise<ProviderInfo[]> {
  await deps.providerRegistry.whenRegistrationsSettled();

  return await resolveSystemProviderInfosPlan(deps, query).providersPromise;
}

export async function resolveSystemProviderModels(
  deps: LoggedWorkSessionDeps,
  args: ResolveSystemProviderModelsArgs,
): Promise<ModelListResult> {
  await deps.providerRegistry.whenProviderRegistered(args.providerId);

  const provider = includeRequestedRegisteredProvider(
    deps,
    listConfiguredSystemProviderInfos(deps),
    args.providerId,
  ).find((entry) => entry.id === args.providerId);

  if (provider === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      `Unsupported provider ${args.providerId}`,
    );
  }

  const result = await loadSystemProviderModels(deps, {
    ...(args.claudeProfileId === undefined
      ? {}
      : { claudeProfileId: args.claudeProfileId }),
    cwd: args.cwd ?? null,
    hostId: args.hostId,
    actorUserId: args.ownerUserId ?? LOCAL_OWNER_USER_ID,
    provider,
    access: { kind: "validation", requiredModel: null },
  });

  const { models, selectedOnlyModels } = appendCustomModels(
    deps.providerRegistry,
    {
      customModels: deps.config.customModels,
      models: result.models,
      providerId: provider.id,
      selectedOnlyModels: result.selectedOnlyModels,
    },
  );

  return {
    models,
    selectedOnlyModels,
    modelLoadError: result.modelLoadError,
  };
}

function listVisibleCustomModels(
  deps: Pick<LoggedWorkSessionDeps, "config" | "db">,
): CustomProviderModel[] {
  if (deps.config.customModels.length === 0) {
    return deps.config.customModels;
  }

  return getAppSettings(deps.db).streamerMode ? [] : deps.config.customModels;
}

function buildCustomModel(
  registry: ProviderRegistryService,
  customModel: CustomProviderModel,
): AvailableModel {
  return {
    id: customModel.model,
    model: customModel.model,
    displayName: customModel.displayName ?? customModel.model,
    description: "Custom model from config.json",
    supportedReasoningEfforts: reasoningEffortsForLevels(
      getSupportedReasoningLevelsForProvider(registry, customModel.providerId),
    ),
    defaultReasoningEffort: "medium",
    isDefault: false,
  };
}

export function appendCustomModels(
  registry: ProviderRegistryService,
  {
    customModels,
    models,
    providerId,
    selectedOnlyModels,
  }: AppendCustomModelsArgs,
): AppendCustomModelsResult {
  const providerCustomModels = customModels.filter(
    (customModel) => customModel.providerId === providerId,
  );

  if (providerCustomModels.length === 0) {
    return { models, selectedOnlyModels };
  }

  const seenModelIds = new Set(models.map((model) => model.model));
  const promotedModelIds = new Set<string>();
  const appendedModels: AvailableModel[] = [];

  for (const customModel of providerCustomModels) {
    if (seenModelIds.has(customModel.model)) {
      continue;
    }

    seenModelIds.add(customModel.model);

    const selectedOnlyMatch = selectedOnlyModels.find(
      (model) => model.model === customModel.model,
    );

    if (selectedOnlyMatch !== undefined) {
      promotedModelIds.add(selectedOnlyMatch.model);
      appendedModels.push(selectedOnlyMatch);
      continue;
    }

    appendedModels.push(buildCustomModel(registry, customModel));
  }

  return {
    models: [...models, ...appendedModels],
    selectedOnlyModels:
      promotedModelIds.size === 0
        ? selectedOnlyModels
        : selectedOnlyModels.filter(
            (model) => !promotedModelIds.has(model.model),
          ),
  };
}

export function resolveSystemExecutionOptions(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest & { ownerUserId?: string },
): Promise<SystemExecutionOptionsResponse> {
  return resolveExecutionOptions(deps, query, {
    kind: "picker",
    selectedModel: query.selectedModel,
  });
}

export function resolveSystemExecutionOptionsForValidation(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest & { ownerUserId?: string },
  requiredModel: string | null,
): Promise<SystemExecutionOptionsResponse> {
  return resolveExecutionOptions(deps, query, {
    kind: "validation",
    requiredModel,
  });
}

async function resolveExecutionOptions(
  deps: LoggedWorkSessionDeps,
  query: SystemExecutionOptionsRequest & { ownerUserId?: string },
  access: ProviderModelCatalogAccess,
): Promise<SystemExecutionOptionsResponse> {
  if (query.providerId === undefined) {
    await deps.providerRegistry.whenRegistrationsSettled();
  } else {
    await deps.providerRegistry.whenProviderRegistered(query.providerId);
  }

  const cwd =
    query.environmentId === undefined
      ? undefined
      : (requireEnvironment(deps.db, query.environmentId, query.ownerUserId)
          .path ?? undefined);

  const { hostId, hostLookupError, providersPromise } =
    resolveSystemProviderInfosPlan(deps, query);

  const configuredRequestedProvider = query.providerId
    ? includeRequestedRegisteredProvider(
        deps,
        listConfiguredSystemProviderInfos(deps),
        query.providerId,
      ).find((provider) => provider.id === query.providerId)
    : undefined;

  const actorUserId = query.ownerUserId ?? LOCAL_OWNER_USER_ID;

  const earlyModelResultPromise =
    hostId !== null && configuredRequestedProvider
      ? loadSystemProviderModels(deps, {
          ...(query.claudeProfileId === undefined
            ? {}
            : { claudeProfileId: query.claudeProfileId }),
          cwd: cwd ?? null,
          hostId,
          actorUserId,
          provider: configuredRequestedProvider,
          access,
        })
      : null;

  let providers: ProviderInfo[];

  try {
    providers = await providersPromise;
  } catch (error) {
    await earlyModelResultPromise?.catch(() => undefined);
    throw error;
  }

  providers = includeRequestedRegisteredProvider(
    deps,
    providers,
    query.providerId,
  );

  const requestedProvider = query.providerId
    ? providers.find((provider) => provider.id === query.providerId)
    : undefined;

  const modelsProvider =
    earlyModelResultPromise !== null
      ? configuredRequestedProvider
      : query.providerId === undefined
        ? providers[0]
        : requestedProvider;

  const permissionCeiling = getHostPermissionCeiling(deps, hostId);

  if (!modelsProvider) {
    return {
      providers,
      permissionCeiling,
      models: [],
      selectedOnlyModels: [],
      modelLoadError: null,
      modelNotice: null,
    };
  }

  if (!modelsProvider.available) {
    return {
      providers,
      permissionCeiling,
      ...unavailableProviderModelResult(modelsProvider.id),
      modelNotice: null,
    };
  }

  if (hostId === null) {
    const { models, selectedOnlyModels } = appendCustomModels(
      deps.providerRegistry,
      {
        customModels: listVisibleCustomModels(deps),
        models: [],
        providerId: modelsProvider.id,
        selectedOnlyModels: [],
      },
    );

    return {
      providers,
      permissionCeiling,
      models,
      selectedOnlyModels,
      modelLoadError:
        hostLookupError === null
          ? null
          : buildModelLoadError({
              error: hostLookupError,
              provider: modelsProvider,
            }),
      modelNotice: null,
    };
  }

  const [modelResult, modelNotice] = await Promise.all([
    earlyModelResultPromise ??
      loadSystemProviderModels(deps, {
        ...(query.claudeProfileId === undefined
          ? {}
          : { claudeProfileId: query.claudeProfileId }),
        cwd: cwd ?? null,
        hostId,
        actorUserId,
        provider: modelsProvider,
        access,
      }),
    query.claudeProfileId === undefined
      ? resolveProviderModelNotice(modelsProvider.id, hostId, actorUserId)
      : Promise.resolve(null),
  ]);

  const { models, selectedOnlyModels } = appendCustomModels(
    deps.providerRegistry,
    {
      customModels: listVisibleCustomModels(deps),
      models: modelResult.models,
      providerId: modelsProvider.id,
      selectedOnlyModels: modelResult.selectedOnlyModels,
    },
  );

  return {
    providers,
    permissionCeiling,
    models,
    selectedOnlyModels,
    modelLoadError: modelResult.modelLoadError,
    modelNotice: modelResult.modelNotice ?? modelNotice,
  };
}

async function resolveProviderModelNotice(
  providerId: string,
  hostId: string,
  actorUserId: string,
): Promise<SystemExecutionOptionsModelNotice | null> {
  const notice = await resolvePluginProviderModelNotice({
    providerId,
    hostId,
    actorUserId,
  });

  return notice === null
    ? null
    : {
        providerId,
        message: notice.message,
        detail: notice.detail,
        until: notice.until,
      };
}

async function loadSystemProviderModels(
  deps: LoggedWorkSessionDeps,
  args: {
    claudeProfileId?: string;
    cwd: string | null;
    hostId: string;
    actorUserId?: string;
    provider: ProviderInfo;
    access: ProviderModelCatalogAccess;
  },
): Promise<ModelListResult> {
  if (!args.provider.available) {
    return unavailableProviderModelResult(args.provider.id);
  }

  if (args.claudeProfileId !== undefined) {
    await requireThreadClaudeProfile(deps, {
      binding: { hostId: args.hostId, profileId: args.claudeProfileId },
      hostId: args.hostId,
      providerId: args.provider.id,
    });
  }

  const result = await deps.lifecycleDedupers.providerModelCatalogs.read(
    deps,
    args,
  );

  if (result.kind === "catalog") {
    return {
      models: result.models,
      selectedOnlyModels: result.selectedOnlyModels,
      modelLoadError: null,
      ...(result.discoveryFailure === undefined
        ? {}
        : {
            modelNotice: {
              providerId: args.provider.id,
              message: `Could not load reasoning options for ${result.discoveryFailure.model}`,
              detail: result.discoveryFailure.detail,
              until: null,
            },
          }),
    };
  }

  return {
    models: listFallbackModelsForLoadError(deps, {
      code: result.code,
      providerId: args.provider.id,
    }),
    selectedOnlyModels: [],
    modelLoadError: {
      providerId: args.provider.id,
      code: result.code,
      detail: result.detail,
    },
  };
}

function listFallbackModelsForLoadError(
  deps: Pick<LoggedWorkSessionDeps, "providerRegistry">,
  {
    code,
    providerId,
  }: {
    code: SystemExecutionOptionsModelLoadErrorCode;
    providerId: string;
  },
): AvailableModel[] {
  if (code !== "timeout" && code !== "failed") {
    return [];
  }

  const fallback = deps.providerRegistry.get(providerId)?.fallbackModels ?? [];

  return fallback.map((model) => ({
    ...model,
    supportedReasoningEfforts: model.supportedReasoningEfforts.map(
      (effort) => ({ ...effort }),
    ),
  }));
}

function buildModelLoadError({
  error,
  provider,
}: BuildModelLoadErrorArgs): SystemExecutionOptionsModelLoadError {
  return {
    providerId: provider.id,
    code: toProviderModelCatalogFailureCode(error),
    detail: toProviderModelCatalogFailureDetail(error),
  };
}
