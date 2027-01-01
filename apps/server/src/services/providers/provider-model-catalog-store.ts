import { createHash } from "node:crypto";
import {
  deleteStoredProviderModelCatalogsByScopePrefix,
  deleteStoredProviderModelCatalogsForHost,
  getHost,
  getStoredProviderModelCatalog,
  LOCAL_OWNER_USER_ID,
  replaceStoredProviderModelCatalog,
  type ProviderModelCatalogRowKey,
} from "@omnyo/db";
import {
  ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
  availableModelSchema,
  providerModelCatalogDependsOnWorkspace,
  type AvailableModel,
  type ProviderInfo,
} from "@omnyo/domain";
import type { HostDaemonBridgeLaunch } from "@omnyo/host-daemon-contract";
import type { SystemExecutionOptionsModelLoadErrorCode } from "@omnyo/server-contract";
import { z } from "zod";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import { audienceForHost } from "../../ws/audience.js";
import type { WorkSessionDeps } from "../../types.js";
import { resolvePluginProviderEnv } from "../plugins/plugin-agent-contributions.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import {
  callHostOnlineRpc,
  isHostUnavailableApiError,
} from "../hosts/online-rpc.js";
import {
  expectedFallbackErrorLogFields,
  runtimeErrorLogFields,
} from "../lib/error-log-fields.js";
import {
  requireBridgeLaunchForProviderId,
  resolveBridgeLaunchForProviderId,
} from "../system/provider-bridge-launch.js";

export const PROVIDER_MODEL_CATALOG_PUSH_COALESCE_MS = 250;

export const PROVIDER_MODEL_CATALOG_MEMORY_ENTRY_LIMIT = 256;

const FRESH_MS = 30 * 60_000;

const VALIDATION_MIN_AGE_MS = 60_000;

const FAILURE_TTL_MS = 30_000;

const AUTH_FAILURE_BACKOFF_MS = 60 * 60_000;

const SETUP_FAILURE_BACKOFF_MAX_MS = 5 * 60_000;

const FAILURE_DETAIL_MAX_LENGTH = 300;

const PREWARM_MIN_AGE_MS = 4 * 60 * 60_000;

const WORKSPACE_ROW_RETENTION_MS = 7 * 24 * 60 * 60_000;

type ProviderModelCatalogFailureCode = Exclude<
  SystemExecutionOptionsModelLoadErrorCode,
  "provider_unavailable"
>;

export type ProviderModelCatalogAccess =
  | { kind: "picker"; selectedModel?: string }
  | { kind: "validation"; requiredModel: string | null };

type ProviderModelCatalogReadResult =
  | {
      kind: "catalog";
      models: AvailableModel[];
      selectedOnlyModels: AvailableModel[];
      discoveryFailure?: { model: string; detail: string | null };
    }
  | {
      kind: "error";
      code: ProviderModelCatalogFailureCode;
      detail: string | null;
    };

export interface ProviderModelCatalogStore {
  read(
    deps: WorkSessionDeps,
    args: {
      hostId: string;
      provider: ProviderInfo;
      cwd: string | null;
      claudeProfileId?: string;
      actorUserId?: string;
      access: ProviderModelCatalogAccess;
    },
  ): Promise<ProviderModelCatalogReadResult>;
  refreshForPrewarm(
    deps: WorkSessionDeps,
    args: { hostId: string; provider: ProviderInfo; actorUserId?: string },
  ): Promise<void>;
  clearFailure(
    hostId: string,
    providerId: string,
    scope?: { actorUserId: string; code: ProviderModelCatalogFailureCode },
  ): void;
  clearFailuresForHost(hostId: string): void;
  forgetProvider(
    deps: WorkSessionDeps,
    hostId: string,
    providerId: string,
  ): void;
  forgetClaudeProfile(
    deps: WorkSessionDeps,
    hostId: string,
    profileId: string,
  ): void;
  markAllStale(): void;
  forgetHost(deps: WorkSessionDeps, hostId: string): void;
}

interface CatalogGood {
  fingerprint: string;
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
  fetchedAt: number;
}

interface SerializedCatalogGood {
  modelsJson: string;
  selectedOnlyModelsJson: string;
}

function serializeGood(good: CatalogGood): SerializedCatalogGood {
  return {
    modelsJson: JSON.stringify(good.models),
    selectedOnlyModelsJson: JSON.stringify(good.selectedOnlyModels),
  };
}

type CatalogLastError =
  | {
      kind: "failure";
      fingerprint: string;
      code: ProviderModelCatalogFailureCode;
      detail: string | null;
      failedAt: number;
      consecutiveCount: number;
    }
  | {
      kind: "unavailable";
      detail: string | null;
    };

type SelectedModelDiscovery =
  | {
      kind: "discovering";
      fingerprint: string;
      sessionId: string | null;
      markedStale: boolean;
      promise: Promise<void>;
    }
  | {
      kind: "confirmed";
      fingerprint: string;
    }
  | {
      kind: "unknown";
      fingerprint: string;
      expiresAt: number;
    }
  | {
      kind: "failed";
      fingerprint: string;
      detail: string | null;
      expiresAt: number;
    };

interface CatalogRefresh {
  fingerprint: string;
  sessionId: string | null;
  startedAt: number;
  markedStale: boolean;
  promise: Promise<void>;
}

interface CatalogEntry {
  key: ProviderModelCatalogRowKey;
  cwd: string | null;
  claudeProfileId: string | null;
  actorUserId: string;
  good: CatalogGood | null;
  lastError: CatalogLastError | null;
  refresh: CatalogRefresh | null;
  selectedModels: Map<string, SelectedModelDiscovery>;
}

type RefreshSettlement =
  | { ok: true; models: AvailableModel[]; selectedOnlyModels: AvailableModel[] }
  | { ok: false; error: unknown };

type CatalogDecision =
  | {
      kind: "serve";
      result: ProviderModelCatalogReadResult;
      backgroundRefresh: boolean;
    }
  | { kind: "wait" };

const storedModelListSchema = z.array(availableModelSchema);

export function toProviderModelCatalogFailureCode(
  error: ApiError,
): ProviderModelCatalogFailureCode {
  if (error.body.message.includes(ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED)) {
    return "failed";
  }

  switch (error.body.code) {
    case "command_timeout":
      return "timeout";
    case "missing_executable":
      return "missing_executable";
    case "auth_required":
      return "auth_required";
    default:
      return "failed";
  }
}

export function toProviderModelCatalogFailureDetail(
  error: unknown,
): string | null {
  if (!(error instanceof ApiError)) {
    return null;
  }

  if (error.body.message.includes(ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED)) {
    return ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED;
  }

  const collapsed = error.body.message.replace(/\s+/g, " ").trim();

  if (collapsed.length === 0) {
    return null;
  }

  return collapsed.length > FAILURE_DETAIL_MAX_LENGTH
    ? `${collapsed.slice(0, FAILURE_DETAIL_MAX_LENGTH - 1).trimEnd()}\u2026`
    : collapsed;
}

function catalogFingerprint(
  providerId: string,
  bridgeLaunch: HostDaemonBridgeLaunch,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        providerId,
        bridgeLaunch.pluginId,
        bridgeLaunch.source,
        bridgeLaunch.providerOptions,
        bridgeLaunch.envPassthrough,
      ]),
    )
    .digest("hex");
}

function parseStoredModels(json: string): AvailableModel[] | null {
  try {
    const parsed = storedModelListSchema.safeParse(JSON.parse(json));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function keepDiscoveredReasoning(
  discovered: readonly AvailableModel[],
  models: AvailableModel[],
): AvailableModel[] {
  const known = new Map(
    discovered
      .filter((model) => model.reasoningDiscovery === "known")
      .map((model) => [model.model, model] as const),
  );

  return models.map((model) => {
    const source =
      model.reasoningDiscovery === "unknown"
        ? known.get(model.model)
        : undefined;

    return source === undefined
      ? model
      : {
          ...model,
          reasoningDiscovery: source.reasoningDiscovery,
          supportedReasoningEfforts: source.supportedReasoningEfforts,
          defaultReasoningEffort: source.defaultReasoningEffort,
          ...(source.supportedServiceTiers === undefined
            ? {}
            : { supportedServiceTiers: source.supportedServiceTiers }),
        };
  });
}

function nextGood(
  entry: CatalogEntry,
  args: {
    fingerprint: string;
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
    fetchedAt: number;
  },
): CatalogGood {
  const previous =
    entry.good?.fingerprint === args.fingerprint
      ? [...entry.good.models, ...entry.good.selectedOnlyModels]
      : [];

  const models = keepDiscoveredReasoning(previous, args.models);

  const selectedOnlyModels = keepDiscoveredReasoning(
    previous,
    args.selectedOnlyModels,
  );

  return {
    fingerprint: args.fingerprint,
    models,
    selectedOnlyModels,
    fetchedAt: args.fetchedAt,
  };
}

function currentState(entry: CatalogEntry, fingerprint: string) {
  const good = entry.good?.fingerprint === fingerprint ? entry.good : null;

  const failure =
    entry.lastError?.kind === "failure" &&
    entry.lastError.fingerprint === fingerprint
      ? entry.lastError
      : null;

  const unavailableDetail =
    entry.lastError?.kind === "unavailable" ? entry.lastError.detail : null;

  const servable =
    failure === null ||
    failure.code === "timeout" ||
    (failure.code === "failed" &&
      failure.detail !== ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED)
      ? good
      : null;

  return { good, failure, unavailableDetail, servable };
}

function pickerView(
  entry: CatalogEntry,
  fingerprint: string,
  serialized?: SerializedCatalogGood,
): string {
  const { failure, servable } = currentState(entry, fingerprint);

  if (servable !== null) {
    const json = serialized ?? serializeGood(servable);

    return `catalog:${json.modelsJson}\0${json.selectedOnlyModelsJson}`;
  }

  return failure === null
    ? "none"
    : `error:${failure.code}\0${failure.detail ?? ""}`;
}

function lacksRequiredModel(
  good: CatalogGood,
  requiredModel: string | null,
): boolean {
  if (requiredModel === null) {
    return good.models.length === 0;
  }

  return ![...good.models, ...good.selectedOnlyModels].some(
    (entry) => entry.model === requiredModel,
  );
}

function failureCooldownMs(
  failure: Extract<CatalogLastError, { kind: "failure" }>,
): number {
  if (failure.code === "auth_required") {
    return AUTH_FAILURE_BACKOFF_MS;
  }

  if (failure.code === "missing_executable") {
    return Math.min(
      SETUP_FAILURE_BACKOFF_MAX_MS,
      FAILURE_TTL_MS * 2 ** Math.min(failure.consecutiveCount - 1, 4),
    );
  }

  return FAILURE_TTL_MS;
}

function evaluate(
  entry: CatalogEntry,
  fingerprint: string,
  access: ProviderModelCatalogAccess,
  now: number,
  refreshed: boolean,
): CatalogDecision {
  const { failure, unavailableDetail, servable } = currentState(
    entry,
    fingerprint,
  );

  const active =
    failure !== null && now - failure.failedAt < failureCooldownMs(failure);

  if (servable !== null) {
    const age = now - servable.fetchedAt;

    if (
      access.kind === "validation" &&
      !refreshed &&
      !active &&
      age >= VALIDATION_MIN_AGE_MS &&
      lacksRequiredModel(servable, access.requiredModel)
    ) {
      return { kind: "wait" };
    }

    return {
      kind: "serve",
      result: {
        kind: "catalog",
        models: servable.models,
        selectedOnlyModels: servable.selectedOnlyModels,
      },
      backgroundRefresh: !refreshed && !active && age >= FRESH_MS,
    };
  }

  if (refreshed) {
    return {
      kind: "serve",
      result:
        failure === null
          ? { kind: "error", code: "failed", detail: unavailableDetail }
          : { kind: "error", code: failure.code, detail: failure.detail },
      backgroundRefresh: false,
    };
  }

  if (
    failure !== null &&
    active &&
    (failure.code === "auth_required" || failure.code === "missing_executable")
  ) {
    return {
      kind: "serve",
      result: { kind: "error", code: failure.code, detail: failure.detail },
      backgroundRefresh: false,
    };
  }

  if (access.kind === "validation" || failure === null) {
    return { kind: "wait" };
  }

  return {
    kind: "serve",
    result: { kind: "error", code: failure.code, detail: failure.detail },
    backgroundRefresh: !active,
  };
}

export function createProviderModelCatalogStore(options: {
  now: () => number;
  pushCoalesceMs: number;
  memoryEntryLimit: number;
}): ProviderModelCatalogStore {
  const entries = new Map<string, CatalogEntry>();
  const pendingPushByHost = new Map<string, ReturnType<typeof setTimeout>>();

  function loadStoredGood(
    deps: WorkSessionDeps,
    key: ProviderModelCatalogRowKey,
  ): CatalogGood | null {
    const row = getStoredProviderModelCatalog(deps.db, key);

    if (row === null) {
      return null;
    }

    const models = parseStoredModels(row.modelsJson);
    const selectedOnlyModels = parseStoredModels(row.selectedOnlyModelsJson);

    if (models === null || selectedOnlyModels === null) {
      return null;
    }

    return {
      fingerprint: row.fingerprint,
      models,
      selectedOnlyModels,
      fetchedAt: row.fetchedAt,
    };
  }

  function loadEntry(
    deps: WorkSessionDeps,
    key: ProviderModelCatalogRowKey,
    meta: {
      cwd: string | null;
      claudeProfileId: string | null;
      actorUserId: string;
    } = {
      cwd: null,
      claudeProfileId: null,
      actorUserId: LOCAL_OWNER_USER_ID,
    },
  ): CatalogEntry {
    const mapKey = JSON.stringify([key.hostId, key.providerId, key.scopeKey]);
    const existing = entries.get(mapKey);

    if (existing !== undefined) {
      existing.cwd = meta.cwd;
      existing.claudeProfileId = meta.claudeProfileId;
      existing.actorUserId = meta.actorUserId;
      entries.delete(mapKey);
      entries.set(mapKey, existing);

      return existing;
    }

    const entry: CatalogEntry = {
      key,
      cwd: meta.cwd,
      claudeProfileId: meta.claudeProfileId,
      actorUserId: meta.actorUserId,
      good: loadStoredGood(deps, key),
      lastError: null,
      refresh: null,
      selectedModels: new Map(),
    };

    entries.set(mapKey, entry);

    for (const [victimKey, victim] of entries) {
      if (entries.size <= options.memoryEntryLimit) {
        break;
      }

      if (victim !== entry && victim.refresh === null) {
        victim.selectedModels.clear();
        entries.delete(victimKey);
      }
    }

    return entry;
  }

  function schedulePush(deps: WorkSessionDeps, hostId: string): void {
    if (pendingPushByHost.has(hostId)) {
      return;
    }

    const timer = setTimeout(() => {
      pendingPushByHost.delete(hostId);
      deps.hub.notifyHost(
        hostId,
        ["provider-model-catalog-changed"],
        audienceForHost(deps.db, hostId),
      );
    }, options.pushCoalesceMs);

    timer.unref?.();
    pendingPushByHost.set(hostId, timer);
  }

  function persistGood(
    deps: WorkSessionDeps,
    key: ProviderModelCatalogRowKey,
    good: CatalogGood,
    serialized: SerializedCatalogGood = serializeGood(good),
  ): void {
    if (isServerMoveFrozen(deps.db)) {
      return;
    }

    try {
      const host = getHost(deps.db, key.hostId);

      if (
        host === null ||
        host.destroyedAt !== null ||
        host.type === "ephemeral"
      ) {
        return;
      }

      replaceStoredProviderModelCatalog(deps.db, {
        row: {
          ...key,
          fingerprint: good.fingerprint,
          modelsJson: serialized.modelsJson,
          selectedOnlyModelsJson: serialized.selectedOnlyModelsJson,
          fetchedAt: good.fetchedAt,
        },
        pruneWorkspaceRowsFetchedBefore:
          key.scopeKey === ""
            ? null
            : good.fetchedAt - WORKSPACE_ROW_RETENTION_MS,
      });
    } catch (error) {
      deps.logger.warn(
        {
          hostId: key.hostId,
          providerId: key.providerId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Failed to persist provider model catalog",
      );
    }
  }

  function settle(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    refresh: CatalogRefresh,
    settlement: RefreshSettlement,
  ): void {
    const { hostId, providerId } = entry.key;
    const now = options.now();

    const log = (
      level: "info" | "warn" | "error",
      fields: Record<string, unknown>,
    ): void => {
      deps.logger[level](
        {
          hostId,
          providerId,
          scope: entry.cwd === null ? "host" : "workspace",
          durationMs: now - refresh.startedAt,
          ...fields,
        },
        "Provider model catalog refresh settled",
      );
    };

    if (entry.refresh !== refresh) {
      log("info", { outcome: "superseded", changed: false });

      return;
    }

    entry.refresh = null;
    const before = pickerView(entry, refresh.fingerprint);
    let level: "info" | "warn" | "error" = "info";
    let fields: Record<string, unknown>;

    let serialized: SerializedCatalogGood | undefined;

    if (settlement.ok) {
      entry.good = nextGood(entry, {
        fingerprint: refresh.fingerprint,
        models: settlement.models,
        selectedOnlyModels: settlement.selectedOnlyModels,
        fetchedAt: refresh.markedStale ? 0 : now,
      });
      entry.lastError = null;
      serialized = serializeGood(entry.good);
      persistGood(deps, entry.key, entry.good, serialized);
      fields = {
        outcome: "success",
        modelCount:
          settlement.models.length + settlement.selectedOnlyModels.length,
      };
    } else {
      const { error } = settlement;

      const errorFields =
        error instanceof ApiError
          ? expectedFallbackErrorLogFields(error)
          : runtimeErrorLogFields(deps.config, error);

      if (
        isHostUnavailableApiError(error) ||
        refresh.sessionId !== deps.hub.getDaemonSessionIdForHost(hostId)
      ) {
        entry.lastError = {
          kind: "unavailable",
          detail: toProviderModelCatalogFailureDetail(error),
        };
        log("info", {
          outcome: "host_unavailable",
          changed: false,
          ...errorFields,
        });

        return;
      }

      const code =
        error instanceof ApiError &&
        (error.status === 502 || error.status === 504)
          ? toProviderModelCatalogFailureCode(error)
          : null;

      const nextCode = code ?? "failed";

      const previous =
        entry.lastError?.kind === "failure" &&
        entry.lastError.fingerprint === refresh.fingerprint &&
        entry.lastError.code === nextCode
          ? entry.lastError
          : null;

      entry.lastError = {
        kind: "failure",
        fingerprint: refresh.fingerprint,
        code: nextCode,
        detail: toProviderModelCatalogFailureDetail(error),
        failedAt: now,
        consecutiveCount: (previous?.consecutiveCount ?? 0) + 1,
      };
      level = code === null ? "error" : "warn";
      fields = { outcome: code ?? "failed", ...errorFields };
    }

    const changed =
      before !== pickerView(entry, refresh.fingerprint, serialized);

    if (changed) {
      schedulePush(deps, hostId);
    }

    log(level, { ...fields, changed });
  }

  function startRefresh(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    fingerprint: string,
    bridgeLaunch: HostDaemonBridgeLaunch,
  ): Promise<void> {
    const { hostId, providerId } = entry.key;

    const refresh: CatalogRefresh = {
      fingerprint,
      sessionId: deps.hub.getDaemonSessionIdForHost(hostId),
      startedAt: options.now(),
      markedStale: false,
      promise: Promise.resolve(),
    };

    entry.refresh = refresh;
    refresh.promise = (
      entry.claudeProfileId !== null
        ? Promise.resolve([])
        : resolvePluginProviderEnv({
            providerId,
            context: {
              purpose: "model-list",
              hostId,
              actorUserId: entry.actorUserId,
            },
          })
    )
      .then((contributedEnv) =>
        callHostOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "provider.list_models",
            providerId,
            ...(entry.cwd === null ? {} : { cwd: entry.cwd }),
            ...(entry.claudeProfileId === null
              ? {}
              : { claudeProfileBinding: { profileId: entry.claudeProfileId } }),
            bridgeLaunch,
            contributedEnv,
          },
        }),
      )
      .then(
        (result) =>
          settle(deps, entry, refresh, {
            ok: true,
            models: result.models,
            selectedOnlyModels: result.selectedOnlyModels,
          }),
        (error: unknown) => settle(deps, entry, refresh, { ok: false, error }),
      );

    return refresh.promise;
  }

  function joinOrStartRefresh(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    fingerprint: string,
    bridgeLaunch: HostDaemonBridgeLaunch,
  ): Promise<void> {
    return entry.refresh?.fingerprint === fingerprint
      ? entry.refresh.promise
      : startRefresh(deps, entry, fingerprint, bridgeLaunch);
  }

  async function refineSelectedModel(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    fingerprint: string,
    bridgeLaunch: HostDaemonBridgeLaunch,
    selectedModel: string,
  ): Promise<void> {
    const good = currentState(entry, fingerprint).servable;

    const model = [
      ...(good?.models ?? []),
      ...(good?.selectedOnlyModels ?? []),
    ].find((model) => model.model === selectedModel);

    if (model === undefined || model.reasoningDiscovery !== "unknown") return;
    const existing = entry.selectedModels.get(selectedModel);

    if (existing?.fingerprint === fingerprint) {
      if (existing.kind === "discovering") return existing.promise;

      if (existing.kind === "confirmed") return;

      if (options.now() < existing.expiresAt) return;
    }

    const discovery: Extract<SelectedModelDiscovery, { kind: "discovering" }> =
      {
        kind: "discovering",
        fingerprint,
        sessionId: deps.hub.getDaemonSessionIdForHost(entry.key.hostId),
        markedStale: false,
        promise: Promise.resolve(),
      };

    entry.selectedModels.set(selectedModel, discovery);
    discovery.promise = (async () => {
      try {
        const contributedEnv =
          entry.claudeProfileId !== null
            ? []
            : await resolvePluginProviderEnv({
                providerId: entry.key.providerId,
                context: {
                  purpose: "model-list",
                  hostId: entry.key.hostId,
                  actorUserId: entry.actorUserId,
                },
              });

        const result = await callHostOnlineRpc(deps, {
          hostId: entry.key.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "provider.list_models",
            providerId: entry.key.providerId,
            bridgeLaunch,
            contributedEnv,
            selectedModel,
            ...(entry.cwd === null ? {} : { cwd: entry.cwd }),
            ...(entry.claudeProfileId === null
              ? {}
              : { claudeProfileBinding: { profileId: entry.claudeProfileId } }),
          },
        });

        if (
          entry.selectedModels.get(selectedModel) !== discovery ||
          discovery.markedStale ||
          discovery.sessionId !==
            deps.hub.getDaemonSessionIdForHost(entry.key.hostId) ||
          entry.good?.fingerprint !== fingerprint
        ) {
          if (entry.selectedModels.get(selectedModel) === discovery) {
            entry.selectedModels.set(selectedModel, {
              kind: "unknown",
              fingerprint,
              expiresAt: options.now() + FAILURE_TTL_MS,
            });
          }

          return;
        }

        const discovered = [
          ...result.models,
          ...result.selectedOnlyModels,
        ].filter(
          (candidate) =>
            candidate.model === selectedModel &&
            candidate.reasoningDiscovery === "known",
        );

        const current = [
          ...entry.good.models,
          ...entry.good.selectedOnlyModels,
        ].find((candidate) => candidate.model === selectedModel);

        if (
          discovered.length === 0 ||
          current?.reasoningDiscovery !== "unknown"
        ) {
          entry.selectedModels.set(selectedModel, {
            kind: "unknown",
            fingerprint,
            expiresAt: options.now() + FAILURE_TTL_MS,
          });

          return;
        }

        const models = keepDiscoveredReasoning(discovered, entry.good.models);

        const selectedOnlyModels = keepDiscoveredReasoning(
          discovered,
          entry.good.selectedOnlyModels,
        );

        entry.good = {
          ...entry.good,
          models,
          selectedOnlyModels,
        };
        entry.selectedModels.set(selectedModel, {
          kind: "confirmed",
          fingerprint,
        });
        persistGood(deps, entry.key, entry.good);
        schedulePush(deps, entry.key.hostId);
      } catch (error) {
        if (entry.selectedModels.get(selectedModel) === discovery) {
          const detail = toProviderModelCatalogFailureDetail(error);

          if (detail === ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED) {
            entry.selectedModels.delete(selectedModel);

            if (
              !discovery.markedStale &&
              discovery.sessionId ===
                deps.hub.getDaemonSessionIdForHost(entry.key.hostId) &&
              entry.good?.fingerprint === fingerprint
            ) {
              entry.lastError = {
                kind: "failure",
                fingerprint,
                code: "failed",
                detail,
                failedAt: options.now(),
                consecutiveCount: 1,
              };
              schedulePush(deps, entry.key.hostId);
            }
          } else {
            entry.selectedModels.set(selectedModel, {
              kind: "failed",
              fingerprint,
              detail,
              expiresAt: options.now() + FAILURE_TTL_MS,
            });
          }
        }

        deps.logger.warn(
          {
            providerId: entry.key.providerId,
            selectedModel,
            ...runtimeErrorLogFields(deps.config, error),
          },
          "Selected model reasoning discovery failed",
        );
      }
    })();

    return discovery.promise;
  }

  return {
    async read(deps, args) {
      const bridgeLaunch = requireBridgeLaunchForProviderId(
        deps,
        args.provider.id,
      );

      const fingerprint = catalogFingerprint(args.provider.id, bridgeLaunch);

      const workspaceScope =
        args.cwd !== null &&
        providerModelCatalogDependsOnWorkspace(
          args.provider.capabilities.modelCatalogScope,
        )
          ? args.cwd
          : "";

      const actorUserId = args.actorUserId ?? LOCAL_OWNER_USER_ID;

      const baseScope =
        args.claudeProfileId === undefined
          ? workspaceScope
          : workspaceScope === ""
            ? `claude-profile:${args.claudeProfileId}`
            : `claude-profile:${args.claudeProfileId}\0${workspaceScope}`;

      const scopeKey =
        actorUserId === LOCAL_OWNER_USER_ID
          ? baseScope
          : baseScope === ""
            ? `actor:${actorUserId}`
            : `actor:${actorUserId}\0${baseScope}`;

      const entry = loadEntry(
        deps,
        {
          hostId: args.hostId,
          providerId: args.provider.id,
          scopeKey,
        },
        {
          cwd: workspaceScope === "" ? null : workspaceScope,
          claudeProfileId: args.claudeProfileId ?? null,
          actorUserId,
        },
      );

      for (let refreshed = false; ; refreshed = true) {
        const decision = evaluate(
          entry,
          fingerprint,
          args.access,
          options.now(),
          refreshed,
        );

        if (decision.kind === "serve") {
          if (decision.backgroundRefresh) {
            void joinOrStartRefresh(deps, entry, fingerprint, bridgeLaunch);
          }

          if (
            decision.result.kind === "catalog" &&
            args.access.kind === "picker" &&
            args.access.selectedModel
          ) {
            const selectedModel = args.access.selectedModel;
            await refineSelectedModel(
              deps,
              entry,
              fingerprint,
              bridgeLaunch,
              selectedModel,
            );

            const { servable: latest, failure } = currentState(
              entry,
              fingerprint,
            );

            if (failure?.detail === ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED) {
              continue;
            }

            if (latest !== null) {
              const selectedDiscovery = entry.selectedModels.get(selectedModel);

              const discoveryDetail =
                selectedDiscovery?.kind === "failed"
                  ? selectedDiscovery.detail
                  : undefined;

              const selected = [
                ...latest.models,
                ...latest.selectedOnlyModels,
              ].find((model) => model.model === selectedModel);

              return {
                kind: "catalog",
                models: latest.models,
                selectedOnlyModels: latest.selectedOnlyModels,
                ...(selectedDiscovery?.kind === "failed" &&
                selected?.reasoningDiscovery === "unknown"
                  ? {
                      discoveryFailure: {
                        model: selectedModel,
                        detail: discoveryDetail ?? null,
                      },
                    }
                  : {}),
              };
            }
          }

          return decision.result;
        }

        await joinOrStartRefresh(deps, entry, fingerprint, bridgeLaunch);
      }
    },

    async refreshForPrewarm(deps, args) {
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        deps,
        args.provider.id,
      );

      if (bridgeLaunch === null) {
        return;
      }

      const fingerprint = catalogFingerprint(args.provider.id, bridgeLaunch);
      const actorUserId = args.actorUserId ?? LOCAL_OWNER_USER_ID;

      const scopeKey =
        actorUserId === LOCAL_OWNER_USER_ID ? "" : `actor:${actorUserId}`;

      const entry = loadEntry(
        deps,
        {
          hostId: args.hostId,
          providerId: args.provider.id,
          scopeKey,
        },
        {
          cwd: null,
          claudeProfileId: null,
          actorUserId,
        },
      );

      if (entry.refresh?.fingerprint === fingerprint) {
        return;
      }

      const { good, failure } = currentState(entry, fingerprint);

      const lastAttemptAt = Math.max(
        good?.fetchedAt ?? Number.NEGATIVE_INFINITY,
        failure?.failedAt ?? Number.NEGATIVE_INFINITY,
      );

      if (options.now() - lastAttemptAt < PREWARM_MIN_AGE_MS) {
        return;
      }

      await startRefresh(deps, entry, fingerprint, bridgeLaunch);
    },

    clearFailure(hostId, providerId, scope) {
      for (const entry of entries.values()) {
        if (
          entry.key.hostId === hostId &&
          entry.key.providerId === providerId &&
          (scope === undefined ||
            (entry.actorUserId === scope.actorUserId &&
              entry.lastError?.kind === "failure" &&
              entry.lastError.code === scope.code))
        ) {
          entry.lastError = null;
        }
      }
    },

    clearFailuresForHost(hostId) {
      for (const entry of entries.values()) {
        if (entry.key.hostId === hostId) {
          entry.lastError = null;
        }
      }
    },

    forgetProvider(deps, hostId, providerId) {
      // SAFETY: Supersede reads from the old identity before dropping its cached models.
      for (const [mapKey, entry] of entries) {
        if (
          entry.key.hostId === hostId &&
          entry.key.providerId === providerId
        ) {
          entry.refresh = null;
          entry.selectedModels.clear();
          entries.delete(mapKey);
        }
      }

      deleteStoredProviderModelCatalogsForHost(deps.db, hostId, providerId);
    },

    forgetClaudeProfile(deps, hostId, profileId) {
      for (const [mapKey, entry] of entries) {
        if (
          entry.key.hostId === hostId &&
          entry.claudeProfileId === profileId
        ) {
          entry.refresh = null;
          entry.selectedModels.clear();
          entries.delete(mapKey);
        }
      }

      deleteStoredProviderModelCatalogsByScopePrefix(deps.db, {
        hostId,
        scopePrefix: `claude-profile:${profileId}`,
      });
    },

    markAllStale() {
      for (const entry of entries.values()) {
        entry.lastError = null;
        entry.selectedModels.clear();

        if (entry.good !== null) {
          entry.good.fetchedAt = 0;
        }

        if (entry.refresh !== null) {
          entry.refresh.markedStale = true;
        }
      }
    },

    forgetHost(deps, hostId) {
      for (const [mapKey, entry] of entries) {
        if (entry.key.hostId === hostId) {
          entry.refresh = null;
          entry.selectedModels.clear();
          entries.delete(mapKey);
        }
      }

      const timer = pendingPushByHost.get(hostId);

      if (timer !== undefined) {
        clearTimeout(timer);
        pendingPushByHost.delete(hostId);
      }

      deleteStoredProviderModelCatalogsForHost(deps.db, hostId);
    },
  };
}
