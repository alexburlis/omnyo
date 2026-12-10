import { eq } from "drizzle-orm";
import {
  getProjectExecutionDefaults,
  getThread,
  getThreadExecutionOverride,
  LOCAL_OWNER_USER_ID,
  providerModelCatalogs,
  setThreadExecutionOverride,
  type StoredProviderModelCatalog,
  type ThreadExecutionOverride,
} from "@omnyo/db";
import {
  providerModelCatalogDependsOnWorkspace,
  reconcileReasoningLevel,
  type AvailableModel,
  type CallerExecutionInputSource,
  type ReasoningLevel,
  type Thread,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type {
  LoggedWorkSessionDeps,
  ServerRuntimeConfig,
} from "../../types.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { resolveSystemExecutionOptionsForValidation } from "../system/execution-options.js";
import { getLastExecutionOptions } from "./thread-events.js";
import { getSupportedReasoningLevelsForProvider } from "./thread-reasoning-policy.js";

interface ThreadExecutionOverridePatch {
  model?: string | null;
  reasoningLevel?: ReasoningLevel | null;
}

interface ResolveThreadExecutionOverrideUpdateArgs {
  existing: ThreadExecutionOverride;
  patch: ThreadExecutionOverridePatch;
  models: readonly AvailableModel[];
  providerId: string;
  fallbackModel: string | null;
}

interface ApplyThreadExecutionOverrideArgs {
  thread: Thread;
  patch: ThreadExecutionOverridePatch;
}

interface RecoverThreadModelOverrideArgs {
  model: string | undefined;
  modelSource: CallerExecutionInputSource | undefined;
  reasoningLevel: ReasoningLevel | undefined;
  reasoningLevelSource: CallerExecutionInputSource | undefined;
  thread: Thread;
}

interface CatalogModelIdentifier {
  id: string | null;
  model: string | null;
}

export interface AssertModelAllowedForProviderArgs {
  hostId: string | null;
  providerId: string;
  model: string;
  cwd?: string | null;
  claudeProfileId?: string | null;
  ownerUserId?: string;
}

function parseCatalogModelList(json: string): CatalogModelIdentifier[] {
  try {
    const parsed: unknown = JSON.parse(json);

    if (!Array.isArray(parsed)) {
      return [];
    }

    const entries: CatalogModelIdentifier[] = [];

    for (const item of parsed) {
      if (typeof item !== "object" || item === null) {
        continue;
      }

      const record = item as { id?: unknown; model?: unknown };
      const id = typeof record.id === "string" ? record.id : null;
      const model = typeof record.model === "string" ? record.model : null;

      if (id !== null || model !== null) {
        entries.push({ id, model });
      }
    }

    return entries;
  } catch {
    return [];
  }
}

function parseStoredCatalogModels(
  row: StoredProviderModelCatalog,
): CatalogModelIdentifier[] {
  return [
    ...parseCatalogModelList(row.modelsJson),
    ...parseCatalogModelList(row.selectedOnlyModelsJson),
  ];
}

function catalogContainsModel(
  entries: readonly CatalogModelIdentifier[],
  model: string,
  allowSuffix = false,
): boolean {
  return entries.some(
    (candidate) =>
      candidate.model === model ||
      candidate.id === model ||
      (allowSuffix && (candidate.model?.endsWith(`/${model}`) ?? false)),
  );
}

function buildCatalogScopeKeys(args: {
  claudeProfileId: string | null;
  cwd: string | null;
  ownerUserId: string;
  workspaceScoped: boolean;
}): { exactScopeKey: string; hostFallbackScopeKey: string } {
  const workspaceScope =
    args.workspaceScoped && args.cwd !== null ? args.cwd : "";

  const baseScope =
    args.claudeProfileId === null
      ? workspaceScope
      : workspaceScope === ""
        ? `claude-profile:${args.claudeProfileId}`
        : `claude-profile:${args.claudeProfileId}\0${workspaceScope}`;

  const exactScopeKey =
    args.ownerUserId === LOCAL_OWNER_USER_ID
      ? baseScope
      : baseScope === ""
        ? `actor:${args.ownerUserId}`
        : `actor:${args.ownerUserId}\0${baseScope}`;

  const hostFallbackScopeKey =
    args.ownerUserId === LOCAL_OWNER_USER_ID ? "" : `actor:${args.ownerUserId}`;

  return { exactScopeKey, hostFallbackScopeKey };
}

function scopeKeyMatchesActor(scopeKey: string, actorUserId: string): boolean {
  if (!scopeKey.startsWith("actor:")) {
    return true;
  }

  return (
    scopeKey === `actor:${actorUserId}` ||
    scopeKey.startsWith(`actor:${actorUserId}\0`)
  );
}

/**
 * Rejects models known to belong to another provider when creating, sending,
 * queuing, or continuing a thread without rejecting unlisted same-provider IDs.
 */
export function assertModelAllowedForProvider(
  deps: {
    config: Pick<ServerRuntimeConfig, "customModels">;
    db: LoggedWorkSessionDeps["db"];
    providerRegistry: LoggedWorkSessionDeps["providerRegistry"];
  },
  args: AssertModelAllowedForProviderArgs,
): void {
  const customModels = deps.config?.customModels ?? [];

  if (
    customModels.some(
      (entry) =>
        entry.providerId === args.providerId && entry.model === args.model,
    )
  ) {
    return;
  }

  const registration = deps.providerRegistry.get(args.providerId);

  if (
    (registration?.fallbackModels ?? []).some(
      (candidate) =>
        candidate.model === args.model || candidate.id === args.model,
    )
  ) {
    return;
  }

  const hostRows =
    args.hostId === null
      ? []
      : deps.db
          .select()
          .from(providerModelCatalogs)
          .where(eq(providerModelCatalogs.hostId, args.hostId))
          .all();

  const workspaceScoped =
    registration !== null &&
    providerModelCatalogDependsOnWorkspace(
      registration.info.capabilities.modelCatalogScope,
    );

  const actorUserId = args.ownerUserId ?? LOCAL_OWNER_USER_ID;
  const claudeProfileId = args.claudeProfileId ?? null;

  const { exactScopeKey, hostFallbackScopeKey } = buildCatalogScopeKeys({
    claudeProfileId,
    cwd: args.cwd ?? null,
    ownerUserId: actorUserId,
    workspaceScoped,
  });

  const providerRows = hostRows.filter(
    (row) => row.providerId === args.providerId,
  );

  const matchingProviderRow =
    providerRows.find((row) => row.scopeKey === exactScopeKey) ??
    (claudeProfileId === null && exactScopeKey !== hostFallbackScopeKey
      ? providerRows.find((row) => row.scopeKey === hostFallbackScopeKey)
      : undefined);

  if (
    matchingProviderRow !== undefined &&
    catalogContainsModel(
      parseStoredCatalogModels(matchingProviderRow),
      args.model,
      true,
    )
  ) {
    return;
  }

  if (
    providerRows.some(
      (row) =>
        scopeKeyMatchesActor(row.scopeKey, actorUserId) &&
        catalogContainsModel(parseStoredCatalogModels(row), args.model, true),
    )
  ) {
    return;
  }

  const belongsToOtherProviderCatalog = hostRows.some(
    (row) =>
      row.providerId !== args.providerId &&
      scopeKeyMatchesActor(row.scopeKey, actorUserId) &&
      catalogContainsModel(parseStoredCatalogModels(row), args.model),
  );

  const belongsToOtherProviderFallback = deps.providerRegistry
    .list()
    .some(
      (other) =>
        other.info.id !== args.providerId &&
        (other.fallbackModels ?? []).some(
          (candidate) =>
            candidate.model === args.model || candidate.id === args.model,
        ),
    );

  if (belongsToOtherProviderCatalog || belongsToOtherProviderFallback) {
    throw new ApiError(
      400,
      "invalid_request",
      `Model "${args.model}" is not available in ${args.providerId}'s model catalog. Choose a model offered by ${args.providerId}; changing providers requires starting a new thread.`,
    );
  }
}

export function resolveThreadExecutionOverrideUpdate(
  registry: ProviderRegistryService,
  args: ResolveThreadExecutionOverrideUpdateArgs,
): ThreadExecutionOverride {
  const { existing, patch, models, providerId, fallbackModel } = args;

  const modelChanged = "model" in patch;
  let nextModel = existing.modelOverride;

  if (modelChanged) {
    if (patch.model === null || patch.model === undefined) {
      nextModel = null;
    } else {
      const target = models.find(
        (candidate) => candidate.model === patch.model,
      );

      if (!target) {
        throw new ApiError(
          400,
          "invalid_request",
          `Model "${patch.model}" is not available in this thread's ${providerId} model catalog. Choose a model offered by ${providerId}; changing providers requires starting a new thread.`,
        );
      }

      nextModel = patch.model;
    }
  }

  const effectiveModel = nextModel ?? fallbackModel;

  const effectiveModelEntry = effectiveModel
    ? models.find((candidate) => candidate.model === effectiveModel)
    : undefined;

  const supportedReasoning: readonly ReasoningLevel[] = effectiveModelEntry
    ? effectiveModelEntry.supportedReasoningEfforts.map(
        (effort) => effort.reasoningEffort,
      )
    : getSupportedReasoningLevelsForProvider(registry, providerId);

  let nextReasoning = existing.reasoningLevelOverride;

  if ("reasoningLevel" in patch) {
    if (patch.reasoningLevel === null || patch.reasoningLevel === undefined) {
      nextReasoning = null;
    } else {
      if (
        supportedReasoning.length > 0 &&
        !supportedReasoning.includes(patch.reasoningLevel)
      ) {
        throw new ApiError(
          400,
          "invalid_request",
          `Reasoning level "${patch.reasoningLevel}" is not supported by ${
            effectiveModel
              ? `model "${effectiveModel}"`
              : `provider ${providerId}`
          }. Supported reasoning levels: ${supportedReasoning.join(", ")}.`,
        );
      }

      nextReasoning = patch.reasoningLevel;
    }
  } else if (
    nextReasoning !== null &&
    supportedReasoning.length > 0 &&
    !supportedReasoning.includes(nextReasoning)
  ) {
    nextReasoning = reconcileReasoningLevel(
      nextReasoning,
      supportedReasoning,
      effectiveModelEntry?.defaultReasoningEffort,
    );
  }

  return { modelOverride: nextModel, reasoningLevelOverride: nextReasoning };
}

export async function applyThreadExecutionOverride(
  deps: LoggedWorkSessionDeps,
  args: ApplyThreadExecutionOverrideArgs,
): Promise<void> {
  const { thread, patch } = args;

  const models = await loadThreadProviderModels(
    deps,
    thread,
    typeof patch.model === "string" ? patch.model : null,
  );

  const existing = getThreadExecutionOverride(deps.db, thread.id) ?? {
    modelOverride: null,
    reasoningLevelOverride: null,
  };

  const next = resolveThreadExecutionOverrideUpdate(deps.providerRegistry, {
    existing,
    patch,
    models,
    providerId: thread.providerId,
    fallbackModel: resolveFallbackModel(deps, thread),
  });

  setThreadExecutionOverride(deps.db, {
    threadId: thread.id,
    modelOverride: next.modelOverride,
    reasoningLevelOverride: next.reasoningLevelOverride,
  });
}

export async function recoverThreadModelOverride(
  deps: LoggedWorkSessionDeps,
  args: RecoverThreadModelOverrideArgs,
): Promise<void> {
  const existing = getThreadExecutionOverride(deps.db, args.thread.id);
  const patch: ThreadExecutionOverridePatch = {};

  if (
    args.model !== undefined &&
    args.modelSource === "explicit" &&
    existing?.modelOverride != null &&
    existing.modelOverride !== args.model
  ) {
    patch.model = args.model;
  }

  if (
    args.reasoningLevel !== undefined &&
    args.reasoningLevelSource === "explicit" &&
    existing?.reasoningLevelOverride != null &&
    existing.reasoningLevelOverride !== args.reasoningLevel
  ) {
    patch.reasoningLevel = args.reasoningLevel;
  }

  if (patch.model === undefined && patch.reasoningLevel === undefined) return;

  await applyThreadExecutionOverride(deps, {
    thread: args.thread,
    patch,
  });
}

async function loadThreadProviderModels(
  deps: LoggedWorkSessionDeps,
  thread: Thread,
  requiredModel: string | null,
): Promise<readonly AvailableModel[]> {
  const ownerUserId =
    getThread(deps.db, thread.id)?.ownerUserId ?? LOCAL_OWNER_USER_ID;

  const result = await resolveSystemExecutionOptionsForValidation(
    deps,
    {
      providerId: thread.providerId,
      ownerUserId,
      ...(thread.environmentId !== null
        ? { environmentId: thread.environmentId }
        : {}),
    },
    requiredModel,
  );

  if (result.modelLoadError !== null) {
    throw new ApiError(
      503,
      "model_catalog_unavailable",
      `Unable to load ${thread.providerId} models to validate the change. Try again once the host is connected.`,
    );
  }

  return [...result.models, ...result.selectedOnlyModels];
}

function resolveFallbackModel(
  deps: LoggedWorkSessionDeps,
  thread: Thread,
): string | null {
  const lastExecution = getLastExecutionOptions(deps, thread.id);

  if (lastExecution?.model) {
    return lastExecution.model;
  }

  const projectDefaults = getProjectExecutionDefaults(deps.db, {
    projectId: thread.projectId,
  });

  return projectDefaults?.model ?? null;
}
