import { archiveRequestContext } from "../threads/archive-scope.js";
import { invalidateThreadContextCatalogs } from "../threads/context-catalog.js";
import { invokingToolScope } from "./plugin-tool-calls.js";
import type { PluginApplyUpdateRequest } from "@omnyo/server-contract";
import {
  getPluginThreadBootstrapAssetUrls,
  readPluginThreadBootstrap,
} from "./plugin-thread-bootstrap.js";
import type {
  PluginRpcDiscoveryQuery,
  PublishedPluginRpcMethod,
} from "@omnyo/server-contract";
import { watch } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import type Database from "better-sqlite3";
import type { Context } from "hono";
import {
  CUSTOM_THEME_CSS_MAX_LENGTH,
  deepFreezePluginMetadata,
  derivePluginId,
  formatPluginThemeId,
  parsePersistedPluginMetadata,
  type DeclaredCodeTheme,
  type JsonObject,
  type JsonValue,
  type PluginThemeMeta,
  type SystemChangeKind,
  type ThreadEventItemPresentation,
  type ToolCallResponse,
  type Thread,
} from "@omnyo/domain";
import {
  experimental_getHttpCallerUser,
  experimental_getHttpCallerSurface,
  type ExperimentalPluginWebSocketContext,
  type ExperimentalPluginWebSocketHandlers,
  type PluginCliExecutionResult,
  type ExperimentalPluginProviderEnvContext,
  type ExperimentalPluginProviderEnvHealthContext,
  type ExperimentalPluginProviderModelNotice,
  type ExperimentalPluginProviderModelNoticeContext,
  type PluginRpcError,
  type ExperimentalPluginCallerSurface,
  type ExperimentalHumanActionContext,
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcCaller,
  type ExperimentalPluginRpcCallerUser,
  type PluginThreadEventPayloads,
} from "@omnyo/plugin-sdk";
import {
  enforcePluginCliOutputLimit,
  normalizePluginAgentConfiguration,
  normalizeRpcJsonResult,
  RESERVED_AGENT_TOOL_NAMES,
  adoptHttpRouteResponse,
  validatePluginProviderEnvEntries,
  validateRpcValue,
  validateSettingsUpdate,
} from "@omnyo/plugin-sdk/internal/host-policy";
import {
  buildPluginApp,
  buildPluginHost,
  createPluginDevLoop,
} from "@omnyo/plugin-build";
import { getPluginBuildToolchain } from "./build-toolchain.js";
import {
  marketplacePublisherLabel,
  pluginIsOfficial,
  pluginPublisherLabel,
} from "../plugin-catalog/marketplace-publishers.js";
import {
  pluginUpdateCheckEntrySchema,
  ROOT_PLUGIN_SOURCE_SELECTION,
  type ThreadWithIncludesResponse,
  type InstalledPlugin,
  type PluginCapabilitySummary,
  type PluginCachePruneResponse,
  type PluginCachePruneRequest,
  type PluginPathRelocationResponse,
  type PluginRuntimeStatus,
  type PluginSafeModeUpdateResponse,
  type PluginSourceDetail,
  type PluginSourceSelection,
  type PluginUpdateCheckEntry,
} from "@omnyo/server-contract";
import {
  claimPluginScheduledRun,
  deleteAllPluginSettings,
  deleteInstalledPlugin,
  deletePluginHostGeneration,
  deletePluginSchedules,
  forgetPluginProviders,
  getDisabledPluginProviderCatalog,
  getHost,
  getInstalledPlugin,
  getPluginSafeMode,
  getThread,
  getTeamMember,
  getLatestThreadSequence,
  installedPlugins,
  listDuePluginSchedules,
  listInstalledPlugins,
  listPendingGitPluginArtifacts,
  listPluginMarketplaces,
  listPluginHostGenerationIds,
  listPluginSchedules,
  listThreadPluginMetadataRows,
  markInstalledPluginRemoved,
  recordPluginScheduleResult,
  setDisabledPluginProviderCatalog,
  setInstalledPluginEnabled,
  setPluginSafeMode,
  type InstalledPluginRow,
  type PluginMarketplaceRow,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { signedPluginWebhook } from "@omnyo/server-contract/signed-plugin-webhooks";
import { toHostRecord } from "../lib/entity-lookup.js";
import {
  catalogEntryMetadata,
  isBundledMarketplaceEntry,
  marketplaceEntryCollections,
  marketplaceRowIconBase,
  parseStoredMarketplaceManifest,
  type MarketplaceManifest,
} from "../plugin-catalog/marketplace-manifest.js";
import { getLastThreadOutput } from "../threads/thread-data.js";
import {
  buildTurnFailedEvent,
  loadFailedTurnErrorMessage,
} from "../threads/turn-failed.js";
import type {
  PluginBrandingAssetSet,
  PluginBrandingAssetSnapshot,
  PluginBrandingAssetVariant,
} from "./app-bundle.js";
import { readPluginThemeCodeTheme } from "../system/code-themes.js";
import {
  npmInstallPrefix,
  parsePluginSource,
  recoverInterruptedGitPluginPromotion,
} from "./install-sources.js";
import {
  prunePluginCache,
  removeUnusedPluginArtifacts,
} from "./plugin-artifact-gc.js";
import { readPluginManifest, type PluginManifest } from "./manifest.js";
import {
  isRemovableBundledPlugin,
  listBundledPluginRegistrations,
} from "./builtin-registry.js";
import {
  runWithPluginSdkCaller,
  runWithoutPluginSdkCaller,
  type PluginApi,
  type PluginAgentConfigurationContext,
  type PluginAgentToolContext,
  type PluginAgentToolRecord,
  type PluginCliContext,
  type PluginHttpRouteRecord,
  type PluginMentionTrigger,
  type PluginRpcHandler,
  type PluginWebSocketRouteRecord,
} from "./plugin-api.js";
import { getLaunchingThreadId } from "../../request-context.js";
import { maintenanceCaller } from "./maintenance-caller.js";
import type { PluginRpcCallerResolution } from "./plugin-rpc-caller.js";
import {
  syncPluginCommandsSkill,
  type PluginCliContribution,
} from "./plugin-commands-skill.js";
import { readPluginLogTail } from "./plugin-log.js";
import {
  createPluginSecretStores,
  pluginSecretsDir,
} from "./plugin-secrets.js";
import {
  buildPluginSettingsView,
  readPluginSettingsValues,
  writePluginSettingsUpdate,
  PluginSettingsValidationError,
  type PluginSettingsView,
} from "./plugin-settings.js";
import {
  createPluginActivation,
  pluginRestartConflict,
} from "./plugin-activation.js";
import {
  createManagedPluginArtifacts,
  type InstallContext,
} from "./managed-plugin-artifacts.js";
import {
  DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
  type PluginEnvironmentProviderBridge,
  type PluginEventSourceBridge,
  type PluginHookProvider,
  type PluginMachineProviderBridge,
  type ServerAccessBridge,
} from "./plugin-extension-bridge.js";
import { createPluginRegistration } from "./plugin-registration.js";
import {
  consolidatedPluginOwner,
  isOmnyoConsolidationSource,
} from "./plugin-consolidations.js";
import {
  createPluginRuntime,
  forgetMutableRoot,
  PLUGIN_SAFE_MODE_DETAIL,
  type PluginLoadHold,
} from "./plugin-runtime.js";
import {
  nextCronRunAt,
  raceTimeout,
  settledWithin,
} from "./plugin-time-box.js";
import { createPluginUpdates, type PluginUpdates } from "./plugin-updates.js";

import {
  formatWireLookupFailure,
  servicePublicState,
  type LoadedPlugin,
  type PluginAgentToolContribution,
  type PluginApplyUpdateOutcome,
  type PluginInstructionContribution,
  type PluginMentionProviderContribution,
  type PluginMentionResolveResult,
  type PluginMentionSearchGroup,
  type PluginMentionSearchItem,
  type PluginServiceDeps,
  type PluginSubsystemContext,
  type PluginThreadEventEmitter,
  type PluginWireLookup,
  type PluginResolvedAgentConfiguration,
  type PluginResolvedProviderEnv,
  type PluginResolvedProviderEnvHealth,
} from "./plugin-service-internal.js";
import { fillPluginPresentation } from "./plugin-presentation.js";

export type {
  PluginAgentToolContribution,
  PluginMentionResolveResult,
  PluginServiceDeps,
  PluginThreadEventEmitter,
  PluginWireLookup,
} from "./plugin-service-internal.js";

export interface PluginSkillRootContribution {
  pluginId: string;
  rootPath: string;
}

export type PluginReloadOutcome =
  | { ok: true; plugins: InstalledPlugin[] }
  | { ok: false; error: string; plugins: InstalledPlugin[] };

export function dispatchPluginSourceWatchChange(
  handleChange: (relativePath: string) => void,
  filename: string | null,
): void {
  handleChange(filename === null || filename.length === 0 ? "." : filename);
}

interface BuiltinPluginSourceWatcher {
  close(): void;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export function superviseBuiltinPluginSourceWatcher(args: {
  watcher: BuiltinPluginSourceWatcher;
  onClose: () => void;
  onError: (error: Error) => void;
}): void {
  args.watcher.on("close", args.onClose);
  args.watcher.on("error", (error) => {
    args.onError(error);
    args.watcher.close();
  });
}

export interface PluginStartOptions {
  hold: PluginLoadHold;
}

export interface PluginService {
  fenceTeamBotMembership(memberId: string, membershipGeneration: number): void;
  removalRefusal(id: string): string | null;
  events: PluginThreadEventEmitter;

  hooks: PluginHookProvider;
  environmentProviders: PluginEnvironmentProviderBridge;
  machineProviders: PluginMachineProviderBridge;
  serverAccessProviders: ServerAccessBridge;
  eventSources: PluginEventSourceBridge;

  bindSdk(args: {
    baseUrl: string;
    localAuthToken?: string;
    inProcessFetch?: typeof fetch;
  }): void;
  reconcileFrozenBoot(): void;
  start(options?: PluginStartOptions): Promise<void>;
  stop(): Promise<void>;
  handleUncaughtException(error: unknown): boolean;
  list(): InstalledPlugin[];
  consolidatedInto(id: string): string | undefined;
  getThreadWorkContributorStates(): ReadonlyMap<string, boolean>;
  getDisplayName(id: string): string;
  providerCatalog(): Array<{
    id: string;
    displayName: string;
    pluginId: string;
  }>;
  listThemes(): PluginThemeMeta[];
  readThemeCss(themeId: string): Promise<string | null>;
  readThemeCodeTheme(themeId: string): DeclaredCodeTheme | null;
  install(
    source: string,
    selection: PluginSourceSelection,
  ): Promise<InstalledPlugin>;
  installOfficialPlugin(name: string): Promise<InstalledPlugin>;
  installCatalogPlugin(args: {
    marketplace: string;
    entryId: string;
    pluginId: string;
    source: string;
    selection: PluginSourceSelection;
    npmRegistry?: string;
    expectedGitCommit?: string;
    expectedNpmVersion?: string;
    expectedNpmIntegrity?: string;
  }): Promise<InstalledPlugin>;
  resolveCatalogNpmSource(args: {
    packageName: string;
    registry?: string;
    requestedSpec: string;
    specKind: "default" | "exact" | "tag" | "range";
  }): Promise<
    | { outcome: "resolved"; version: string; integrity: string }
    | { outcome: "unavailable"; detail: string }
  >;
  installPath(path: string): Promise<InstalledPlugin>;
  rebindInstalledPath(pluginId: string, path: string): Promise<string>;
  relocatePathSources(args: {
    from: string;
    to: string;
    dryRun: boolean;
  }): Promise<PluginPathRelocationResponse>;
  checkForUpdates(id?: string): Promise<PluginUpdateCheckEntry[]>;
  startPeriodicUpdateChecks(): void;
  stopPeriodicUpdateChecks(): Promise<void>;
  listUpdateResults(): PluginUpdateCheckEntry[];
  getSource(id: string): Promise<PluginSourceDetail | undefined>;
  applyUpdate(
    id: string,
    request?: PluginApplyUpdateRequest,
  ): Promise<PluginApplyUpdateOutcome>;
  applyPublicBuiltinUpdate: PluginUpdates["applyPublicBuiltinUpdate"];
  remove(id: string): Promise<boolean>;
  pruneCache(args: PluginCachePruneRequest): Promise<PluginCachePruneResponse>;
  setEnabled(
    id: string,
    enabled: boolean,
  ): Promise<InstalledPlugin | undefined>;
  reload(id?: string): Promise<PluginReloadOutcome>;
  getSafeMode(): boolean;
  setSafeMode(enabled: boolean): Promise<PluginSafeModeUpdateResponse>;
  getApi(id: string): PluginApi | undefined;

  isPluginExpectedToRun(id: string): boolean;

  getThreadBootstrapAssetUrls(): string[];
  getAppAsset(
    id: string,
    kind: "js" | "css",
  ): { path: string; hash: string } | undefined;
  getAppAssetByHash(
    hash: string,
    kind: "js" | "css",
  ): { pluginId: string; path: string; hash: string } | undefined;
  getBrandingAsset(
    id: string,
    variant: PluginBrandingAssetVariant,
  ): { bytes: Uint8Array; contentType: string; hash: string } | undefined;
  getIconAsset(
    id: string,
    name: string,
  ): { bytes: Uint8Array; contentType: string; hash: string } | undefined;
  listHostArtifactGenerations(): Array<{
    pluginId: string;
    generation: string;
  }>;
  isHostArtifactReconciliationReady(): boolean;
  handleHostWorkerExit(args: {
    authenticatedHostId: string;
    pluginId: string;
    generation: string;
  }): void;
  handleHostSignal(args: {
    authenticatedHostId: string;
    pluginId: string;
    generation: string;
    signal: string;
    payload: JsonValue;
  }): void;
  getSettings(id: string): Promise<PluginSettingsView | undefined>;
  updateSettings(
    id: string,
    values: Record<string, unknown>,
  ): Promise<PluginSettingsView | undefined>;
  getHttpRoute(
    id: string,
    method: string,
    path: string,
  ): PluginWireLookup<PluginHttpRouteRecord>;
  getWebSocketRoute(
    id: string,
    path: string,
  ): PluginWireLookup<PluginWebSocketRouteRecord>;
  discoverRpc(query: PluginRpcDiscoveryQuery): PublishedPluginRpcMethod[];
  getRpcHandler(id: string, method: string): PluginWireLookup<PluginRpcHandler>;
  waitForPluginStartup(id: string, signal: AbortSignal): Promise<void>;
  isMultiUser(id: string): boolean;
  readThreadBootstrap(
    thread: Thread,
    signal?: AbortSignal,
    callerContext?: Pick<
      ExperimentalPluginRpcHandlerContext,
      "experimental_callerUser" | "callerSurface"
    >,
  ): Promise<
    NonNullable<ThreadWithIncludesResponse["experimental_pluginData"]>
  >;

  resolveRpcCaller(token: string | undefined): PluginRpcCallerResolution;
  invokeHttpRoute(
    owner: LoadedPlugin,
    route: PluginHttpRouteRecord,
    context: Context,
  ): Promise<Response>;
  invokeWebSocketRoute(
    owner: LoadedPlugin,
    route: PluginWebSocketRouteRecord,
    context: ExperimentalPluginWebSocketContext,
    launchingThreadId?: string | null,
  ): Promise<
    | { ok: true; handlers: ExperimentalPluginWebSocketHandlers }
    | { ok: false; error: string }
  >;
  invokeWebSocketEvent(
    owner: LoadedPlugin,
    route: PluginWebSocketRouteRecord,
    event: "open" | "message" | "close" | "error",
    run: () => void | Promise<void>,
  ): Promise<void>;
  invokeRpcHandler(
    owner: LoadedPlugin,
    method: string,
    handler: PluginRpcHandler,
    input: unknown,
    caller: ExperimentalPluginRpcCaller,
    signal: AbortSignal | null,
    callerUser?: ExperimentalPluginRpcCallerUser | null,
    callerSurface?: ExperimentalPluginCallerSurface,
    humanAction?: () => ExperimentalHumanActionContext | null,
    launchingThreadId?: string | null,
  ): Promise<
    { ok: true; result: JsonValue } | { ok: false; error: PluginRpcError }
  >;
  httpToken(
    id: string,
    options?: { rotate?: boolean },
  ): Promise<string | undefined>;
  listCliContributions(): PluginCliContribution[];
  runCliCommand(
    id: string,
    argv: string[],
    ctx: PluginCliContext,
    launchingThreadId?: string | null,
  ): Promise<PluginCliExecutionResult>;
  listSkillRootContributions(): PluginSkillRootContribution[];
  listLoadedPluginVersions(): ReadonlyMap<string, string>;
  isPluginRunning(pluginId: string): boolean;
  listAgentTools(): PluginAgentToolContribution[];
  resolveAgentConfiguration(args: {
    context: Omit<PluginAgentConfigurationContext, "pluginMetadata">;
    skillIdsByPlugin: ReadonlyMap<string, readonly string[]>;
  }): Promise<PluginResolvedAgentConfiguration>;
  resolveProviderEnv(args: {
    providerId: string;
    context: ExperimentalPluginProviderEnvContext;
  }): Promise<PluginResolvedProviderEnv>;
  resolveProviderEnvHealth(args: {
    providerId: string;
    context: ExperimentalPluginProviderEnvHealthContext;
  }): Promise<PluginResolvedProviderEnvHealth | null>;
  resolveProviderModelNotice(args: {
    providerId: string;
    context: ExperimentalPluginProviderModelNoticeContext;
  }): Promise<ExperimentalPluginProviderModelNotice | null>;
  listInstructionContributions(): PluginInstructionContribution[];
  findAgentTool(
    name: string,
  ): { pluginId: string; record: PluginAgentToolRecord } | undefined;
  invokeAgentTool(args: {
    pluginId: string;
    record: PluginAgentToolRecord;
    input: unknown;
    ctx: PluginAgentToolContext;
  }): Promise<ToolCallResponse>;
  listMentionProviderContributions(): PluginMentionProviderContribution[];
  searchMentions(args: {
    trigger: PluginMentionTrigger;
    query: string;
    projectId: string | null;
    threadId: string | null;
  }): Promise<PluginMentionSearchGroup[]>;
  resolveMention(args: {
    pluginId: string;
    itemId: string;
  }): Promise<PluginMentionResolveResult>;
  readLogTail(id: string, tail: number): Promise<string[] | undefined>;
  setSchedulesPaused(paused: boolean): void;
  flushRegistrationOperations(): Promise<void>;
  getMaintenanceActivity(): {
    pluginLoads: number;
    pluginInvocations: number;
    hungServices: number;
  };
  resumeMaintenancePlugins(): Promise<void>;
  suspendPlugins(args: {
    keep(plugin: InstalledPluginRow): boolean;
    strict?: boolean;
  }): Promise<string[]>;
  resumeSuspendedPlugins(): Promise<string[]>;
  listPluginDatabases(): Database.Database[];
  shrinkPluginDatabases(): number;
  sweepDueSchedules(now: number): Promise<void>;
}

const DEFAULT_MENTION_SEARCH_TIMEOUT_MS = 2_000;

const DEFAULT_MENTION_RESOLVE_TIMEOUT_MS = 10_000;

const DEFAULT_PROVIDER_ENV_RESOLVE_TIMEOUT_MS = 5_000;

const DEFAULT_STABILIZATION_WINDOW_MS = 30_000;

const DEFAULT_ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60_000;

const SCHEDULE_SWEEP_BATCH_SIZE = 100;

class PluginRpcBoundaryError extends Error {
  constructor(readonly rpcError: PluginRpcError) {
    super(rpcError.message);
    this.name = "PluginRpcBoundaryError";
  }
}

function throwRpcBoundaryError(error: PluginRpcError): never {
  throw new PluginRpcBoundaryError(error);
}

function normalizeAgentToolResult(
  name: string,
  result: unknown,
): ToolCallResponse {
  if (typeof result === "string") {
    return {
      success: true,
      contentItems: [{ type: "inputText", text: result }],
    };
  }

  if (
    result !== null &&
    typeof result === "object" &&
    Array.isArray((result as { content?: unknown }).content)
  ) {
    const { content, isError } = result as {
      content: unknown[];
      isError?: unknown;
    };

    const contentItems = content.map((part, index) => {
      const typed = part as {
        type?: unknown;
        text?: unknown;
        data?: unknown;
        mimeType?: unknown;
      };

      if (typed?.type === "text" && typeof typed.text === "string") {
        return { type: "inputText" as const, text: typed.text };
      }

      if (
        typed?.type === "image" &&
        typeof typed.data === "string" &&
        typeof typed.mimeType === "string"
      ) {
        return {
          type: "inputImage" as const,
          imageUrl: `data:${typed.mimeType};base64,${typed.data}`,
        };
      }

      throw new Error(
        `content[${index}] must be { type: "text", text } or { type: "image", data, mimeType }`,
      );
    });

    return { success: isError !== true, contentItems };
  }

  throw new Error(
    `tool "${name}" execute() must return a string or { content: [...], isError? }`,
  );
}

function normalizeMentionSearchItems(
  providerId: string,
  result: unknown,
): PluginMentionSearchItem[] {
  if (!Array.isArray(result)) {
    throw new Error(
      `mention provider "${providerId}" search() must return an array of items`,
    );
  }

  return result.map((item, index) => {
    const typed = item as {
      id?: unknown;
      title?: unknown;
      subtitle?: unknown;
      icon?: unknown;
    } | null;

    if (
      typeof typed?.id !== "string" ||
      typed.id.length === 0 ||
      typeof typed.title !== "string" ||
      typed.title.trim().length === 0 ||
      (typed.subtitle !== undefined && typeof typed.subtitle !== "string") ||
      (typed.icon !== undefined && typeof typed.icon !== "string")
    ) {
      throw new Error(
        `mention provider "${providerId}" items[${index}] must be { id: string, title: string, subtitle?, icon? }`,
      );
    }

    return {
      itemId: `${providerId}:${typed.id}`,
      title: typed.title,
      subtitle:
        typeof typed.subtitle === "string" && typed.subtitle.trim().length > 0
          ? typed.subtitle
          : null,
      icon:
        typeof typed.icon === "string" && typed.icon.trim().length > 0
          ? typed.icon
          : null,
    };
  });
}

export function createPluginService(deps: PluginServiceDeps): PluginService {
  const logger = deps.logger;

  function callerContext(
    user: ExperimentalPluginRpcCallerUser | null,
    surface: ExperimentalPluginCallerSurface,
    signal?: AbortSignal,
    launchingThreadId: string | null = null,
  ) {
    return {
      launchingThreadId,
      user: user === null ? null : { userId: user.userId, role: user.role },
      surface,
      signal,
      membershipGeneration:
        user === null
          ? null
          : (getTeamMember(deps.db, user.userId)?.membershipGeneration ?? null),
    };
  }

  function threadCallerContext(threadId: string) {
    const thread = getThread(deps.db, threadId);

    const member = thread
      ? getTeamMember(deps.db, thread.ownerUserId)
      : undefined;

    return callerContext(
      member ??
        (thread?.ownerUserId === "local-owner"
          ? { userId: "local-owner", role: "owner" }
          : null),
      "agent",
      undefined,
      threadId,
    );
  }

  const installHandlerTimeoutMs = deps.installHandlerTimeoutMs ?? 30_000;

  async function runInstallHandlers(id: string): Promise<void> {
    const plugin = loaded.get(id);

    if (plugin === undefined) return;
    const handlers = [...plugin.handle.installHandlers];

    if (handlers.length === 0) return;

    const run = (async () => {
      for (const handler of handlers) {
        await invokeWrapped(plugin, "install handler", () => handler());
      }
    })();

    if (!(await settledWithin(run, installHandlerTimeoutMs))) {
      logger.warn(
        `[plugin:${id}] install handlers were still running after ${installHandlerTimeoutMs / 1000}s; the install finished without waiting for them`,
      );
    }
  }

  const bundledPlugins =
    deps.bundledPlugins ?? listBundledPluginRegistrations();

  const officialPluginIds: ReadonlySet<string> = new Set(
    bundledPlugins.map((plugin) => plugin.pluginId),
  );

  function isOrphanedBuiltinRow(row: InstalledPluginRow): boolean {
    return (
      row.sourceKind === "builtin" &&
      !bundledPlugins.some((bundled) => bundled.name === row.sourceBuiltinName)
    );
  }

  function removalRefusalForRow(row: InstalledPluginRow): string | null {
    if (row.sourceKind !== "builtin") return null;

    const bundled = bundledPlugins.find(
      (plugin) => plugin.name === row.sourceBuiltinName,
    );

    const removable =
      bundled === undefined
        ? row.provenance !== "builtin"
        : isRemovableBundledPlugin(bundled);

    return removable
      ? null
      : `"${row.id}" is part of Omnyo core, so it can be disabled but not removed.`;
  }

  function keepsRemovalTombstone(row: InstalledPluginRow): boolean {
    return (
      row.sourceKind === "builtin" ||
      bundledPlugins.some(
        (plugin) => plugin.autoInstall && plugin.pluginId === row.id,
      )
    );
  }

  const mentionSearchTimeoutMs =
    deps.mentionSearchTimeoutMs ?? DEFAULT_MENTION_SEARCH_TIMEOUT_MS;

  const mentionResolveTimeoutMs =
    deps.mentionResolveTimeoutMs ?? DEFAULT_MENTION_RESOLVE_TIMEOUT_MS;

  const providerEnvResolveTimeoutMs =
    deps.providerEnvResolveTimeoutMs ?? DEFAULT_PROVIDER_ENV_RESOLVE_TIMEOUT_MS;

  const stabilizationWindowMs =
    deps.stabilizationWindowMs ?? DEFAULT_STABILIZATION_WINDOW_MS;

  const artifactRetentionMs =
    deps.artifactRetentionMs ?? DEFAULT_ARTIFACT_RETENTION_MS;

  const now = deps.now ?? Date.now;

  const marketplaceManifestCache = new Map<
    string,
    { manifestJson: string; manifest: MarketplaceManifest | null }
  >();

  let lastNotifiedProviderRegistrationRevision =
    deps.providerRegistry?.getRegistrationRevision() ?? 0;

  const scheduleStabilizationWindow =
    deps.scheduleStabilizationWindow ??
    ((durationMs: number, onElapsed: () => void) => {
      const timer = setTimeout(onElapsed, durationMs);

      return () => clearTimeout(timer);
    });

  const secretStores = createPluginSecretStores({
    logger,
    vault: deps.vault,
  });

  let schedulesPaused = false;
  let loadPassActive = false;
  let hostArtifactReconciliationReady = false;
  const suspendedPluginIds = new Set<string>();

  const {
    REGISTRATION_MUTATION_KEY,
    getMaintenanceActivity,
    appBundles,
    bindSdk: bindRuntimeSdk,
    resolveRpcCaller,
    resolveRpcCallerUser,
    buildThreadDto,
    builtinSourceWatchers,
    checkCompatibility,
    canReplaceWhenIdle,
    disposeAll,
    disposeOne,
    disposeForReplacement,
    buildQueuedMessageEventEmitter,
    emitThreadEvent,
    getStatus,
    handlerStats,
    handleUncaughtException,
    hungServices,
    hostArtifacts,
    identities,
    invokeOwned,
    invokeWrapped,
    isSafeModeExemptRow,
    isSuppressedBySafeMode,
    listPluginHooks,
    listPluginEnvironmentCompositions,
    listPluginEnvironmentProviders,
    getPluginEnvironmentProvider,
    listPluginMachineProviders,
    listPluginServerAccessProviders,
    listPluginEventSources,
    getPluginMachineProvider,
    isPackagedBuiltinEntry,
    abortLoad,
    loadAll,
    loaded,
    loadOne,
    brandingAssets,
    purgePluginState,
    safeModeActivationRefusal,
    setDevBuildProblem,
    setLoadHold,
    heldDetail,
    setStatus,
    sourceKind,
    stabilizingPluginIds,
    statuses,
    statusListeners,
    wireLookup,
    withArtifactLock,
    withLifecycleLock,
    teamBots,
    withPluginOperationLock,
  } = createPluginRuntime({
    deps,
    includedBuiltinNames: new Set(
      bundledPlugins
        .filter((plugin) => plugin.autoInstall)
        .map((plugin) => plugin.name),
    ),
    machineEnrollments: deps.machineEnrollments ?? null,
    secretStores,
    settingsChanged: notifyPluginsChanged,
    async afterDeferredLifecycle() {
      await syncCliSkill();
      notifyPluginsChanged();
    },
  });

  function completeHostArtifactReconciliation(): void {
    for (const pluginId of listPluginHostGenerationIds(deps.db)) {
      if (!loaded.has(pluginId) || hostArtifacts.get(pluginId) === undefined) {
        deletePluginHostGeneration(deps.db, pluginId);
      }
    }

    hostArtifactReconciliationReady = true;
  }

  function sortedLoadedPlugins(): Array<[string, LoadedPlugin]> {
    return [...loaded.entries()].sort(([a], [b]) => a.localeCompare(b));
  }

  const subsystem = {
    deps,
    bundledPlugins,
    now,
    artifactRetentionMs,
    stabilizationWindowMs,
    scheduleStabilizationWindow,
    stabilizingPluginIds,
    statuses,
    statusListeners,
    registrationMutationKey: REGISTRATION_MUTATION_KEY,
    withArtifactLock,
    withLifecycleLock,
    withPluginOperationLock,
    disposeOne,
    disposeForReplacement,
    loadOne,
    checkCompatibility,
    sourceKind,
    isPackagedBuiltinEntry,
    safeModeActivationRefusal,
    syncCliSkill,
    notifyPluginsChanged,
    list,
    runInstallHandlers,
  } as PluginSubsystemContext;

  subsystem.registration = createPluginRegistration(subsystem);
  subsystem.activation = createPluginActivation(subsystem);
  subsystem.artifacts = createManagedPluginArtifacts(subsystem);

  const {
    backfillNormalizedPluginRegistrations,
    installBuiltinSource,
    installPathSource,
    reconcileBundled,
    rebindInstalledPath,
    refuseBuiltinShadow,
    relocatePathSources,
  } = subsystem.registration;

  const { recoverIncompletePluginRollbacks, runArtifactGc } =
    subsystem.activation;

  const managedPluginArtifacts = subsystem.artifacts;
  const { installGitSource, installNpmSource } = managedPluginArtifacts;

  const pluginUpdates = createPluginUpdates(
    subsystem,
    (row) =>
      hostArtifactReconciliationReady &&
      !loadPassActive &&
      !suspendedPluginIds.has(row.id) &&
      canReplaceWhenIdle(row),
  );

  function resolveAgentToolPresentation(
    pluginId: string,
    record: PluginAgentToolRecord,
  ): ThreadEventItemPresentation {
    return fillPluginPresentation({
      declared: record.presentation,
      brandingIcon: loaded.get(pluginId)?.manifest.branding.icon,
      label: {
        pending: `Running ${record.name}`,
        completed: `Ran ${record.name}`,
      },
    });
  }

  function findLoadedTheme(
    themeId: string,
  ): PluginManifest["themes"][number] | undefined {
    for (const [pluginId, plugin] of loaded) {
      const theme = plugin.manifest.themes.find(
        (entry) => formatPluginThemeId(pluginId, entry.id) === themeId,
      );

      if (theme) return theme;
    }

    return undefined;
  }

  function brandingAssetSetFor(id: string): PluginBrandingAssetSet | undefined {
    return loaded.has(id)
      ? brandingAssets.get(id)
      : identities.get(id)?.brandingAssets;
  }

  function assetPayload(asset: PluginBrandingAssetSnapshot): {
    bytes: Uint8Array;
    contentType: string;
    hash: string;
  } {
    return {
      bytes: asset.bytes,
      contentType: asset.contentType,
      hash: asset.hash,
    };
  }

  function toToolContribution(
    pluginId: string,
    record: PluginAgentToolRecord,
    inputSchema: unknown = record.inputSchema,
  ): PluginAgentToolContribution {
    return {
      pluginId,
      tool: {
        name: record.name,
        description: record.description,
        inputSchema,
        presentation: resolveAgentToolPresentation(pluginId, record),
      },
      instructions: record.instructions,
    };
  }

  function snapshotAgentTools() {
    const seen = new Set<string>(RESERVED_AGENT_TOOL_NAMES);

    return sortedLoadedPlugins().map(([pluginId, plugin]) => {
      const records = plugin.handle.agentTools.filter(({ name }) => {
        if (seen.has(name)) return false;
        seen.add(name);

        return true;
      });

      return {
        pluginId,
        plugin,
        provider: plugin.handle.agentConfigurationProvider,
        records,
      };
    });
  }

  function cliContributions(): PluginCliContribution[] {
    const contributions: PluginCliContribution[] = [];

    for (const [id, plugin] of [...loaded.entries()]) {
      const registration = plugin.handle.cli.registration;

      if (!registration) continue;
      contributions.push({
        pluginId: id,
        name: registration.name,
        summary: registration.summary,
        commands: registration.commands.map((command) => ({ ...command })),
        rendersHelp: registration.rendersHelp,
      });
    }

    return contributions.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  }

  async function syncCliSkill(): Promise<void> {
    try {
      await syncPluginCommandsSkill(deps.dataDir, cliContributions());
    } catch (error) {
      logger.warn(
        `failed to sync the plugin-commands skill: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function notifyPluginsChanged(): void {
    invalidateThreadContextCatalogs();
    const changes: SystemChangeKind[] = ["plugins-changed"];

    const providerRegistrationRevision =
      deps.providerRegistry?.getRegistrationRevision();

    if (
      providerRegistrationRevision !== undefined &&
      providerRegistrationRevision !== lastNotifiedProviderRegistrationRevision
    ) {
      lastNotifiedProviderRegistrationRevision = providerRegistrationRevision;
      changes.push("provider-registrations-changed");
    }

    deps.hub.notifySystem(changes, { kind: "all" });
  }

  function compactPath(path: string): string {
    const home = homedir();

    return path === home
      ? "~"
      : path.startsWith(`${home}/`)
        ? `~/${path.slice(home.length + 1)}`
        : path;
  }

  function updateTrackingForRow(row: InstalledPluginRow): string {
    return (row.sourceKind === "npm" && row.sourceNpmSpecKind !== "exact") ||
      (row.sourceKind === "git" &&
        (row.sourceGitRefKind === "branch" || row.sourceGitRange !== null))
      ? "tracks compatible"
      : "pinned";
  }

  function sourceDisplayForRow(row: InstalledPluginRow): string {
    if (row.sourceKind === "path") {
      return `path · ${compactPath(row.sourcePath ?? row.rootDir)}`;
    }

    if (row.sourceKind === "builtin") return `builtin · ${row.id}`;

    if (row.sourceKind === "npm") {
      return `npm · ${row.sourceNpmPackage ?? row.id} · ${updateTrackingForRow(row)}`;
    }

    const range = row.sourceGitRange === null ? "" : ` · ${row.sourceGitRange}`;

    return `git · ${row.sourceGitUrl ?? row.source}${range} · ${updateTrackingForRow(row)}`;
  }

  function updateStateForRow(
    row: InstalledPluginRow,
  ): InstalledPlugin["updateState"] {
    let persisted: PluginUpdateCheckEntry | undefined;

    if (row.updateStatusDetail !== null) {
      try {
        const parsed = pluginUpdateCheckEntrySchema.safeParse(
          JSON.parse(row.updateStatusDetail),
        );

        if (parsed.success && parsed.data.id === row.id)
          persisted = parsed.data;
      } catch {}
    }

    const failure =
      row.lastFailureVersion !== null &&
      row.lastFailureAt !== null &&
      row.lastFailureDetail !== null
        ? {
            version: row.lastFailureVersion,
            at: row.lastFailureAt,
            detail: row.lastFailureDetail,
          }
        : undefined;

    return {
      ...(persisted === undefined ? {} : { outcome: persisted.outcome }),
      ...(persisted?.outcome === "unavailable"
        ? { detail: persisted.detail }
        : {}),
      ...(row.availableCompatibleVersion === null
        ? {}
        : { availableVersion: row.availableCompatibleVersion }),
      ...(row.newestIncompatibleVersion === null
        ? {}
        : { blockedVersion: row.newestIncompatibleVersion }),
      ...(persisted?.blocked === undefined
        ? {}
        : { blockedReasons: persisted.blocked.reasons }),
      ...(row.lastUpdateCheckAt === null
        ? {}
        : { lastCheckAt: row.lastUpdateCheckAt }),
      ...(failure === undefined ? {} : { lastFailure: failure }),
    };
  }

  function capabilitySummary(
    manifest: PluginManifest | undefined,
    loadedPlugin: LoadedPlugin | undefined,
  ): PluginCapabilitySummary {
    const capabilities: PluginCapabilitySummary = [];

    if (manifest !== undefined) {
      for (const skillName of manifest.skillNames) {
        capabilities.push({
          kind: "skill",
          id: skillName,
          label: skillName,
          detail: "Skill this plugin adds to your agents",
        });
      }

      for (const theme of manifest.themes) {
        capabilities.push({
          kind: "theme",
          id: theme.id,
          label: theme.name,
          detail: theme.description,
        });
      }
    }

    for (const tool of loadedPlugin?.handle.agentTools ?? []) {
      capabilities.push({
        kind: "agent-tool",
        id: tool.name,
        label: tool.name,
        detail: tool.description,
      });
    }

    for (const provider of loadedPlugin?.handle.mentionProviders ?? []) {
      capabilities.push({
        kind: "thread-integration",
        id: `mention:${provider.id}`,
        label: provider.label,
        detail: `Mentions with ${provider.triggers.join(", ")}`,
      });
    }

    return capabilities;
  }

  function getThreadWorkContributorStates(): ReadonlyMap<string, boolean> {
    const rows = deps.db
      .select({ id: installedPlugins.id, enabled: installedPlugins.enabled })
      .from(installedPlugins)
      .all();

    return new Map(
      rows.map((row) => [
        row.id,
        row.enabled && getStatus(row).status === "running",
      ]),
    );
  }

  function consolidatedInto(id: string): string | undefined {
    return consolidatedPluginOwner(id, (successor) => {
      const active = loaded.get(successor);
      const row = getInstalledPlugin(deps.db, successor);

      if (
        active === undefined ||
        row === undefined ||
        appBundles.get(successor)?.state.bundle?.compatible !== true ||
        !isOmnyoConsolidationSource(
          successor,
          row.source,
          active.manifest.repositoryUrl,
        )
      )
        return undefined;

      return active.manifest.version;
    });
  }

  function list(): InstalledPlugin[] {
    const scheduleRows = listPluginSchedules(deps.db);
    const rows = listInstalledPlugins(deps.db);
    const catalogData = installedCatalogData(rows);

    return rows
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((row) => {
        const runtime = getStatus(row);
        const stats = handlerStats.get(row.id);
        const loadedPlugin = loaded.get(row.id);
        const cliRegistration = loadedPlugin?.handle.cli.registration;

        const identity =
          loadedPlugin === undefined ? identities.get(row.id) : undefined;

        const brandingSet = brandingAssetSetFor(row.id);
        const successor = consolidatedInto(row.id);

        const catalogMetadata = catalogData.metadataByPluginId.get(row.id) ?? {
          screenshots: [],
          collections: [],
        };

        return {
          id: row.id,
          source: row.source,
          rootDir: row.rootDir,
          version: loadedPlugin?.manifest.version ?? row.version,
          provenance: row.provenance,
          ...(row.catalogEntryId === null
            ? {}
            : { catalogEntryId: row.catalogEntryId }),
          ...(row.catalogMarketplaceName === null
            ? {}
            : { catalogMarketplaceName: row.catalogMarketplaceName }),
          publisherLabel: pluginPublisherLabel({
            sourceKind: row.sourceKind,
            provenance: row.provenance,
            catalogMarketplaceName: row.catalogMarketplaceName,
            labels: catalogData.publisherLabels,
          }),
          official: pluginIsOfficial({
            pluginId: row.id,
            sourceKind: row.sourceKind,
            provenance: row.provenance,
            catalogMarketplaceName: row.catalogMarketplaceName,
            officialPluginIds,
          }),
          isOrphanedBuiltin: isOrphanedBuiltinRow(row),
          removable: removalRefusalForRow(row) === null,
          sourceDisplay: sourceDisplayForRow(row),
          updateState: updateStateForRow(row),
          enabled: row.enabled,
          ...(successor === undefined ? {} : { consolidatedInto: successor }),
          description:
            loadedPlugin?.manifest.description ??
            identity?.manifest.description ??
            null,
          name: loadedPlugin?.manifest.name ?? identity?.manifest.name ?? null,
          shortName:
            loadedPlugin?.manifest.shortName ??
            identity?.manifest.shortName ??
            null,
          author:
            loadedPlugin?.manifest.author ?? identity?.manifest.author ?? null,
          repositoryUrl:
            loadedPlugin?.manifest.repositoryUrl ??
            identity?.manifest.repositoryUrl ??
            null,
          ...catalogMetadata,
          icon:
            loadedPlugin?.manifest.branding.icon ??
            identity?.manifest.branding.icon ??
            null,
          iconUrl: brandingSet?.compactIcon?.url ?? null,
          status: runtime.status,
          statusDetail: runtime.detail,
          handlerStats: stats
            ? { ...stats }
            : { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
          services: (loadedPlugin?.services ?? []).map((service) => ({
            name: service.record.name,
            state: servicePublicState(service),
          })),
          schedules: scheduleRows
            .filter((schedule) => schedule.pluginId === row.id)
            .map((schedule) => ({
              name: schedule.name,
              cron: schedule.cron,
              nextRunAt: schedule.nextRunAt,
              lastRunAt: schedule.lastRunAt,
              lastStatus: schedule.lastStatus,
              lastError: schedule.lastError,
            })),
          cliCommand: cliRegistration
            ? { name: cliRegistration.name, summary: cliRegistration.summary }
            : null,
          capabilities: capabilitySummary(
            loadedPlugin?.manifest ?? identity?.manifest,
            loadedPlugin,
          ),
          hasSettings:
            loadedPlugin !== undefined &&
            Object.keys(loadedPlugin.handle.settings.descriptors).length > 0,
          app:
            successor === undefined
              ? (appBundles.get(row.id)?.state ?? {
                  hasApp: false,
                  bundle: null,
                })
              : { hasApp: false, bundle: null },
          logoUrl: brandingSet?.logo?.url ?? null,
          logoDarkUrl: brandingSet?.logoDark?.url ?? null,
          providerIds:
            loadedPlugin?.handle
              .listProviderDeclarations()
              .map((declaration) => declaration.id) ?? [],

          icons: Object.fromEntries(
            [...(brandingSet?.icons ?? [])].map(([name, asset]) => [
              name,
              asset.url,
            ]),
          ),
        };
      });
  }

  type InstalledCatalogMetadata = Pick<
    InstalledPlugin,
    | "categoryId"
    | "category"
    | "screenshots"
    | "collections"
    | "publishedAt"
    | "updatedAt"
  >;

  function cachedMarketplaceManifest(
    marketplace: PluginMarketplaceRow,
  ): MarketplaceManifest | null {
    const cached = marketplaceManifestCache.get(marketplace.name);

    if (cached?.manifestJson === marketplace.manifestJson) {
      return cached.manifest;
    }

    let manifest: MarketplaceManifest | null = null;

    try {
      manifest = parseStoredMarketplaceManifest(marketplace, (message) =>
        logger.warn(message),
      );
    } catch (error) {
      logger.warn(
        `failed to read the stored "${marketplace.name}" marketplace catalog: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    marketplaceManifestCache.set(marketplace.name, {
      manifestJson: marketplace.manifestJson,
      manifest,
    });

    return manifest;
  }

  function installedCatalogData(rows: readonly InstalledPluginRow[]): {
    metadataByPluginId: ReadonlyMap<string, InstalledCatalogMetadata>;
    publisherLabels: ReadonlyMap<string, string>;
  } {
    const rowsByMarketplace = new Map<string, InstalledPluginRow[]>();
    const marketplaceNamesInUse = new Set<string>();

    for (const row of rows) {
      if (row.catalogMarketplaceName === null) continue;
      marketplaceNamesInUse.add(row.catalogMarketplaceName);

      if (row.catalogEntryId === null) continue;

      const marketplaceRows =
        rowsByMarketplace.get(row.catalogMarketplaceName) ?? [];

      marketplaceRows.push(row);
      rowsByMarketplace.set(row.catalogMarketplaceName, marketplaceRows);
    }

    const metadataByPluginId = new Map<string, InstalledCatalogMetadata>();
    const publisherLabels = new Map<string, string>();

    if (marketplaceNamesInUse.size === 0) {
      marketplaceManifestCache.clear();

      return { metadataByPluginId, publisherLabels };
    }

    const marketplaces = listPluginMarketplaces(deps.db);

    const marketplaceByName = new Map(
      marketplaces.map((marketplace) => [marketplace.name, marketplace]),
    );

    const marketplaceNames = new Set(marketplaceByName.keys());

    for (const name of marketplaceManifestCache.keys()) {
      if (!marketplaceNames.has(name)) marketplaceManifestCache.delete(name);
    }

    for (const marketplaceName of marketplaceNamesInUse) {
      const marketplace = marketplaceByName.get(marketplaceName);

      if (marketplace === undefined) continue;
      const manifest = cachedMarketplaceManifest(marketplace);
      publisherLabels.set(
        marketplaceName,
        marketplacePublisherLabel({
          marketplaceName,
          displayName: manifest?.displayName ?? marketplaceName,
        }),
      );

      if (manifest === null) continue;
      const marketplaceRows = rowsByMarketplace.get(marketplaceName) ?? [];

      const entriesById = new Map<
        string,
        MarketplaceManifest["plugins"][number]
      >();

      for (const entry of manifest.plugins) {
        entriesById.set(entry.id, entry);

        if (isBundledMarketplaceEntry(entry)) {
          entriesById.set(entry.source.bundled.plugin, entry);
        }
      }

      for (const row of marketplaceRows) {
        const entry = entriesById.get(row.catalogEntryId ?? "");

        if (entry === undefined) continue;

        try {
          metadataByPluginId.set(row.id, {
            ...catalogEntryMetadata({
              manifest,
              entry,
              base: marketplaceRowIconBase(marketplace),
              warn: (message) => logger.warn(message),
            }),
            collections: marketplaceEntryCollections(manifest, entry.id),
          });
        } catch (error) {
          logger.warn(
            `failed to read catalog metadata for plugin "${row.id}" from marketplace "${marketplace.name}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    return { metadataByPluginId, publisherLabels };
  }

  function pluginProviderCatalog(
    row: InstalledPluginRow,
  ): Array<{ id: string; displayName: string }> {
    const manifest =
      loaded.get(row.id)?.manifest ?? identities.get(row.id)?.manifest;

    const catalog = new Map(
      (manifest?.providerCatalog ?? []).map((provider) => [
        provider.id,
        provider,
      ]),
    );

    if (!row.enabled) {
      for (const provider of getDisabledPluginProviderCatalog(deps.db, row.id))
        catalog.set(provider.id, provider);
    }

    return [...catalog.values()];
  }

  function pluginProviderIds(row: InstalledPluginRow): Set<string> {
    return new Set([
      ...pluginProviderCatalog(row).map((provider) => provider.id),
      ...(loaded
        .get(row.id)
        ?.handle.listProviderDeclarations()
        .map((declaration) => declaration.id) ?? []),
    ]);
  }

  async function deleteRemovedPluginData(
    row: InstalledPluginRow,
    providerIds: ReadonlySet<string>,
  ): Promise<void> {
    deps.onPluginUnregistered?.(row.id);
    forgetPluginProviders(deps.db, row.id, providerIds);

    forgetMutableRoot(row.rootDir);
    deletePluginSchedules(deps.db, row.id);
    deleteAllPluginSettings(deps.db, row.id);
    await rm(pluginSecretsDir(deps.dataDir, row.id), {
      recursive: true,
      force: true,
    });
  }

  async function removeUnbundledBuiltins(): Promise<void> {
    for (const row of listInstalledPlugins(deps.db)) {
      if (!isOrphanedBuiltinRow(row)) continue;
      await deleteRemovedPluginData(row, pluginProviderIds(row));
      deleteInstalledPlugin(deps.db, row.id);
      logger.info(
        `plugin ${row.id} removed because Omnyo no longer bundles ${row.source}; its settings, secrets, and schedules were deleted`,
      );
    }
  }

  return {
    fenceTeamBotMembership(memberId, membershipGeneration) {
      teamBots?.fenceWorkspace(memberId, membershipGeneration);
    },
    removalRefusal(id) {
      const row = getInstalledPlugin(deps.db, id);

      return row === undefined ? null : removalRefusalForRow(row);
    },

    listThemes() {
      return [...loaded.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([pluginId, plugin]) =>
          plugin.manifest.themes.map((theme) => ({
            id: formatPluginThemeId(pluginId, theme.id),
            pluginId,
            name: theme.name,
            description: theme.description,
          })),
        );
    },

    async readThemeCss(themeId) {
      const theme = findLoadedTheme(themeId);

      if (!theme) return null;

      try {
        const css = await readFile(theme.cssPath, "utf8");

        return css.length <= CUSTOM_THEME_CSS_MAX_LENGTH ? css : null;
      } catch {
        return null;
      }
    },

    readThemeCodeTheme(themeId) {
      const theme = findLoadedTheme(themeId);

      if (!theme) return null;

      return readPluginThemeCodeTheme(
        themeId,
        theme.codeTheme ?? undefined,
        theme.codeThemePaths,
      );
    },

    events: {
      emitEnvironmentRemoved(removal) {
        emitThreadEvent("experimental_environment.removed", () => ({
          removal,
        }));
      },
      emitThreadEvents(threadId, batch) {
        emitThreadEvent(
          "experimental_thread.events",
          (effectiveBatch) => {
            const thread = getThread(deps.db, threadId);

            return thread === null
              ? null
              : {
                  thread: buildThreadDto(thread),
                  sequence: getLatestThreadSequence(deps.db, { threadId }),
                  ...(effectiveBatch === undefined
                    ? {}
                    : {
                        experimental_eventTypes: effectiveBatch.eventTypes,
                        experimental_coveredSequence:
                          effectiveBatch.coveredSequence,
                      }),
                };
          },
          { threadId, batch },
        );
      },
      emitTerminalInput(terminal) {
        emitThreadEvent("experimental_terminal.input", () => ({ terminal }));
      },
      emitHostDeleted(host) {
        emitThreadEvent("experimental_host.deleted", () => ({
          host: toHostRecord(host, "disconnected", null),
        }));
      },
      emitHostConnected(hostId) {
        emitThreadEvent("experimental_host.connected", () => {
          const host = getHost(deps.db, hostId);

          return host === null
            ? null
            : { host: toHostRecord(host, "connected", null) };
        });
      },
      emitHostDisconnected(hostId) {
        emitThreadEvent("experimental_host.disconnected", () => {
          const host = getHost(deps.db, hostId);

          return host === null
            ? null
            : { host: toHostRecord(host, "disconnected", null) };
        });
      },
      emitPreviewChanged(
        payload: PluginThreadEventPayloads["experimental_preview.changed"],
      ) {
        emitThreadEvent("experimental_preview.changed", () => payload);
      },
      emitThreadCreated(thread) {
        emitThreadEvent("thread.created", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadActive(thread) {
        emitThreadEvent("thread.active", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadIdle(thread) {
        emitThreadEvent("thread.idle", () => ({
          thread: buildThreadDto(thread),
          lastAssistantText: getLastThreadOutput(deps.db, thread.id),
        }));
      },
      emitThreadFailed(thread) {
        const error = loadFailedTurnErrorMessage(deps.db, thread.id);
        emitThreadEvent("thread.failed", () => ({
          thread: buildThreadDto(thread),
          error,
        }));
      },
      emitThreadArchived(thread) {
        emitThreadEvent("thread.archived", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadUnarchived(thread) {
        emitThreadEvent("thread.unarchived", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadMaintenance(thread, phase, outcome) {
        emitThreadEvent("experimental_thread.maintenance", () => ({
          thread: buildThreadDto(thread),
          phase,
          outcome,
        }));
      },
      emitThreadParentChanged(thread, previousParentThreadId) {
        emitThreadEvent("experimental_thread.parentChanged", () => ({
          thread: buildThreadDto(thread),
          previousParentThreadId,
        }));
      },
      emitThreadCompacted(threadId, sequence) {
        emitThreadEvent("experimental_thread.compacted", () => {
          const thread = getThread(deps.db, threadId);

          return thread === null
            ? null
            : {
                thread: buildThreadDto(thread),
                sequence,
              };
        });
      },
      emitThreadDeleted(thread) {
        emitThreadEvent("thread.deleted", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitInteractionPending(thread, interaction) {
        emitThreadEvent("interaction.pending", () => ({
          thread: buildThreadDto(thread),
          interaction,
        }));
      },
      emitMessageQueued: buildQueuedMessageEventEmitter("message.queued"),
      emitMessageDispatched:
        buildQueuedMessageEventEmitter("message.dispatched"),
      emitMessageCancelled: buildQueuedMessageEventEmitter("message.cancelled"),
      emitTurnFailed(threadId) {
        emitThreadEvent("turn.failed", () =>
          buildTurnFailedEvent(deps.db, threadId),
        );
      },
    },

    hooks: {
      listHooks: listPluginHooks,
      invokeHook: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
    },

    environmentProviders: {
      listEnvironmentCompositions: listPluginEnvironmentCompositions,
      listEnvironmentProviders: listPluginEnvironmentProviders,
      getEnvironmentProvider: getPluginEnvironmentProvider,
      invokeProvider: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
    },

    eventSources: {
      list: listPluginEventSources,
      invoke: invokeOwned,
    },

    serverAccessProviders: {
      list: listPluginServerAccessProviders,
      invoke: async (record, run) => {
        const outcome = await invokeOwned(record, "server access", run);

        if (!outcome.ok) throw new Error("Server access provider failed");

        return outcome.value;
      },
    },

    machineProviders: {
      listMachineProviders: listPluginMachineProviders,
      getMachineProvider: getPluginMachineProvider,
      invokeProvider: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
    },

    bindSdk: bindRuntimeSdk,
    consolidatedInto,

    reconcileFrozenBoot() {
      if (loaded.size !== 0 || getMaintenanceActivity().pluginLoads !== 0) {
        throw new Error(
          "Cannot reconcile a frozen boot after plugins have started",
        );
      }

      completeHostArtifactReconciliation();
    },

    async start(options) {
      hostArtifactReconciliationReady = false;
      setLoadHold(options?.hold ?? null);
      loadPassActive = true;

      try {
        await backfillNormalizedPluginRegistrations();
        await withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
          for (const artifact of listPendingGitPluginArtifacts(deps.db)) {
            await withArtifactLock(artifact.path, () =>
              recoverInterruptedGitPluginPromotion(artifact.path),
            );
          }

          await recoverIncompletePluginRollbacks();
        });
        await reconcileBundled();
        await removeUnbundledBuiltins();
        await loadAll();
      } finally {
        loadPassActive = false;
      }

      await withPluginOperationLock(REGISTRATION_MUTATION_KEY, runArtifactGc);

      if (deps.watchBuiltinPluginSources) {
        for (const bundled of bundledPlugins) {
          const row = listInstalledPlugins(deps.db).find(
            (candidate) =>
              candidate.sourceKind === "builtin" &&
              candidate.sourceBuiltinName === bundled.name,
          );

          if (row === undefined) continue;

          const loop = createPluginDevLoop({
            pluginId: row.id,
            targets: async () => {
              const manifest = await readPluginManifest(bundled.rootDir);
              const hasApp = manifest.appEntry !== undefined;
              const hasHost = manifest.hostEntry !== undefined;

              if (!hasApp) setDevBuildProblem(row.id, "frontend", null);

              if (!hasHost) setDevBuildProblem(row.id, "host", null);

              return { hasApp, hasHost };
            },
            buildApp: async () => {
              try {
                await buildPluginApp(
                  bundled.rootDir,
                  deps.appVersion,
                  await getPluginBuildToolchain(deps),
                );
                setDevBuildProblem(row.id, "frontend", null);
                notifyPluginsChanged();
              } catch (error) {
                setDevBuildProblem(
                  row.id,
                  "frontend",
                  error instanceof Error ? error.message : String(error),
                );
                notifyPluginsChanged();
                throw error;
              }
            },
            buildHost: async () => {
              try {
                await buildPluginHost(
                  bundled.rootDir,
                  deps.appVersion,
                  await getPluginBuildToolchain(deps),
                );
                setDevBuildProblem(row.id, "host", null);
                notifyPluginsChanged();
              } catch (error) {
                setDevBuildProblem(
                  row.id,
                  "host",
                  error instanceof Error ? error.message : String(error),
                );
                notifyPluginsChanged();
                throw error;
              }
            },
            reloadPlugin: async () => {
              const problem = await withLifecycleLock(row.id, async () => {
                const current = getInstalledPlugin(deps.db, row.id);

                if (current === undefined) return null;
                await disposeForReplacement(row.id);

                return loadOne(current);
              });

              await syncCliSkill();
              notifyPluginsChanged();

              if (problem !== null) throw new Error(problem);
            },
            log: (message) => logger.info(`plugin ${row.id}: ${message}`),
          });

          const watcher = watch(
            bundled.rootDir,
            { recursive: true },
            (_event, filename) => {
              dispatchPluginSourceWatchChange(loop.handleChange, filename);
            },
          );

          superviseBuiltinPluginSourceWatcher({
            watcher,
            onClose: () => loop.dispose(),
            onError: (error) =>
              logger.warn(
                `plugin ${row.id}: source watcher failed; hot reload is off until the server restarts: ${error.message}`,
              ),
          });
          builtinSourceWatchers.push(watcher);
        }
      }

      await syncCliSkill();
      completeHostArtifactReconciliation();
      notifyPluginsChanged();
    },

    async stop() {
      hostArtifactReconciliationReady = false;

      for (const watcher of builtinSourceWatchers.splice(0)) watcher.close();
      await disposeAll();
      await syncCliSkill();
      notifyPluginsChanged();
    },

    handleUncaughtException,

    list,
    getThreadWorkContributorStates,
    getDisplayName(id) {
      return (
        loaded.get(id)?.manifest.name ?? identities.get(id)?.manifest.name ?? id
      );
    },
    providerCatalog() {
      return listInstalledPlugins(deps.db).flatMap((row) =>
        pluginProviderCatalog(row).map((provider) => ({
          ...provider,
          pluginId: row.id,
        })),
      );
    },

    async install(source, selection) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const parsed = parsePluginSource(source);

        if (parsed.kind === "git") {
          return installGitSource(parsed, source, selection);
        }

        if (parsed.kind === "path") {
          return installPathSource(parsed.path, selection);
        }

        if (selection.kind !== "root") {
          throw new Error(
            `install refused: ${selection.kind === "entry" ? "--plugin" : "--subdirectory"} applies to git: and path: sources only`,
          );
        }

        if (parsed.kind === "builtin") return installBuiltinSource(parsed);
        refuseBuiltinShadow(derivePluginId(parsed.name));

        return installNpmSource(parsed, source);
      });
    },

    async installOfficialPlugin(name) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const bundled = bundledPlugins.find((plugin) => plugin.name === name);

        if (bundled === undefined) {
          throw new Error(`unknown official plugin "${name}"`);
        }

        return installBuiltinSource({ kind: "builtin", name });
      });
    },

    async installCatalogPlugin(entry) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const parsed = parsePluginSource(entry.source);

        const context: InstallContext = {
          provenance: {
            kind: "catalog",
            marketplace: entry.marketplace,
            entryId: entry.entryId,
          },
          expectedPluginId: entry.pluginId,
          ...(entry.npmRegistry === undefined
            ? {}
            : { npmRegistry: entry.npmRegistry }),
          ...(entry.expectedGitCommit === undefined
            ? {}
            : { expectedGitCommit: entry.expectedGitCommit }),
          ...(entry.expectedNpmVersion === undefined
            ? {}
            : { expectedNpmVersion: entry.expectedNpmVersion }),
          ...(entry.expectedNpmIntegrity === undefined
            ? {}
            : { expectedNpmIntegrity: entry.expectedNpmIntegrity }),
        };

        if (parsed.kind === "git") {
          return installGitSource(
            parsed,
            entry.source,
            entry.selection,
            context,
          );
        }

        if (parsed.kind === "npm") {
          if (entry.selection.kind !== "root") {
            throw new Error(
              `catalog entry "${entry.entryId}" selects a subdirectory of an npm package`,
            );
          }

          refuseBuiltinShadow(derivePluginId(parsed.name));

          return installNpmSource(parsed, entry.source, context);
        }

        throw new Error(
          `catalog entry "${entry.entryId}" has an unsupported source "${entry.source}"`,
        );
      });
    },

    resolveCatalogNpmSource: (args) =>
      managedPluginArtifacts.resolveNpmCandidateForPlan(args),

    rebindInstalledPath: (pluginId, path) =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        rebindInstalledPath(pluginId, path),
      ),
    relocatePathSources: (args) =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        relocatePathSources(args),
      ),
    installPath: (path) =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        installPathSource(path, ROOT_PLUGIN_SOURCE_SELECTION),
      ),

    ...pluginUpdates,

    async remove(id) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const row = getInstalledPlugin(deps.db, id);
        const providerIds = row ? pluginProviderIds(row) : new Set<string>();
        await withLifecycleLock(id, () => disposeOne(id, "stop"));
        purgePluginState(id);

        const removed = row
          ? keepsRemovalTombstone(row)
            ? markInstalledPluginRemoved(deps.db, id)
            : deleteInstalledPlugin(deps.db, id)
          : false;

        if (removed && row) {
          await deleteRemovedPluginData(row, providerIds);
          logger.info(
            `plugin ${id} removed from ${row.source}; its settings, secrets, and schedules were deleted`,
          );

          const managedDir =
            row.activeArtifactId === null && row.sourceKind === "git"
              ? row.rootDir
              : row.activeArtifactId === null &&
                  row.sourceKind === "npm" &&
                  row.sourceNpmPackage !== null &&
                  row.sourceNpmRequestedSpec !== null
                ? npmInstallPrefix(
                    deps.dataDir,
                    row.sourceNpmPackage,
                    row.sourceNpmRequestedSpec || "latest",
                  )
                : undefined;

          if (managedDir !== undefined) {
            await rm(managedDir, { recursive: true, force: true });
          }

          await removeUnusedPluginArtifacts({
            db: deps.db,
            dataDir: deps.dataDir,
            pluginId: id,
            warn: (message) => logger.warn(message),
          });
        }

        await syncCliSkill();
        notifyPluginsChanged();

        return removed;
      });
    },

    pruneCache({ dryRun, maxItems, maxBytes }) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        prunePluginCache({
          db: deps.db,
          dataDir: deps.dataDir,
          dryRun,
          maxItems,
          maxBytes,
          warn: (message) => logger.warn(message),
        }),
      );
    },

    async setEnabled(id, enabled) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const applyEnabled = async (
          pluginId: string,
          nextEnabled: boolean,
        ): Promise<boolean> => {
          const plugin = loaded.get(pluginId);

          if (!nextEnabled && plugin !== undefined) {
            setDisabledPluginProviderCatalog(
              deps.db,
              pluginId,
              plugin.handle
                .listProviderDeclarations()
                .map(({ id, displayName }) => ({ id, displayName })),
            );
          }

          if (!setInstalledPluginEnabled(deps.db, pluginId, nextEnabled)) {
            return false;
          }

          if (nextEnabled) {
            const row = getInstalledPlugin(deps.db, pluginId);

            if (row) {
              await withLifecycleLock(pluginId, () => loadOne(row));
            }
          } else {
            await withLifecycleLock(pluginId, async () => {
              await disposeOne(pluginId, "stop");

              if ((hungServices.get(pluginId)?.size ?? 0) === 0) {
                setStatus(pluginId, "disabled");
              }
            });
            deps.onPluginUnregistered?.(pluginId);
          }

          return true;
        };

        if (getInstalledPlugin(deps.db, id) === undefined) return undefined;

        if (!(await applyEnabled(id, enabled))) return undefined;

        await syncCliSkill();
        notifyPluginsChanged();

        return list().find((p) => p.id === id);
      });
    },

    getSafeMode() {
      return getPluginSafeMode(deps.db);
    },

    async setSafeMode(enabled) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        if (getPluginSafeMode(deps.db) === enabled) {
          return { enabled, problems: [] };
        }

        setPluginSafeMode(deps.db, enabled);

        const rows = listInstalledPlugins(deps.db)
          .filter((row) => row.enabled && !isSafeModeExemptRow(row))
          .sort((a, b) => a.id.localeCompare(b.id));

        if (enabled) {
          for (const row of rows) abortLoad(row.id, PLUGIN_SAFE_MODE_DETAIL);
        }

        const problems: string[] = [];

        for (const row of rows) {
          if ((await heldDetail(row)) !== null) continue;
          const problem = await withLifecycleLock(row.id, () => loadOne(row));

          if (problem !== null) {
            problems.push(`plugin "${row.id}" did not start: ${problem}`);
          }

          if (enabled) deps.onPluginUnregistered?.(row.id);
        }

        await syncCliSkill();
        notifyPluginsChanged();

        return { enabled, problems };
      });
    },

    async reload(id) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const conflict = pluginRestartConflict(deps.db);

        if (conflict) throw conflict;

        const rows = listInstalledPlugins(deps.db).filter(
          (row) => id === undefined || row.id === id,
        );

        const failures: string[] = [];

        for (const row of rows.sort((a, b) => a.id.localeCompare(b.id))) {
          if (
            id !== undefined &&
            row.sourceKind === "path" &&
            row.sourcePath !== null &&
            row.activeArtifactId !== null &&
            row.rootDir !== row.sourcePath
          ) {
            const sourcePath = row.sourcePath;

            try {
              await installPathSource(sourcePath, ROOT_PLUGIN_SOURCE_SELECTION);
            } catch (error) {
              failures.push(
                `plugin "${row.id}" could not load from ${sourcePath}: ${error instanceof Error ? error.message : String(error)}; it keeps running its verified snapshot`,
              );
            }

            continue;
          }

          const problem = await withLifecycleLock(row.id, () => loadOne(row));

          if (problem !== null) {
            failures.push(`plugin "${row.id}" reload failed: ${problem}`);
          } else if (isSuppressedBySafeMode(row)) {
            failures.push(
              `plugin "${row.id}" was not reloaded: plugin safe mode is on`,
            );
          }
        }

        await syncCliSkill();
        notifyPluginsChanged();
        const plugins = list();

        return failures.length === 0
          ? { ok: true, plugins }
          : { ok: false, error: failures.join("; "), plugins };
      });
    },

    getApi(id) {
      return loaded.get(id)?.handle.api;
    },

    isPluginExpectedToRun(id) {
      if (loaded.has(id) || suspendedPluginIds.has(id)) return true;

      if (!loadPassActive) return false;
      const row = getInstalledPlugin(deps.db, id);

      return row !== undefined && getStatus(row).status === "starting";
    },

    getThreadBootstrapAssetUrls() {
      return getPluginThreadBootstrapAssetUrls(
        [...loaded].filter(([id]) => consolidatedInto(id) === undefined),
        appBundles,
      );
    },

    getAppAsset(id, kind) {
      if (!loaded.has(id)) return undefined;
      const assets = appBundles.get(id)?.assets;

      if (!assets) return undefined;
      const path = kind === "js" ? assets.jsPath : assets.cssPath;

      if (path === null) return undefined;

      return { path, hash: assets.hash };
    },

    getAppAssetByHash(hash, kind) {
      for (const [id, snapshot] of appBundles) {
        if (!loaded.has(id) || snapshot.assets?.hash !== hash) continue;

        const path =
          kind === "js" ? snapshot.assets.jsPath : snapshot.assets.cssPath;

        if (path !== null) return { pluginId: id, path, hash };
      }

      return undefined;
    },

    getBrandingAsset(id, variant) {
      const set = brandingAssetSetFor(id);

      const asset =
        variant === "icon"
          ? set?.compactIcon
          : variant === "logo-dark"
            ? set?.logoDark
            : set?.logo;

      if (!asset) return undefined;

      return assetPayload(asset);
    },

    getIconAsset(id, name) {
      const asset = brandingAssetSetFor(id)?.icons.get(name);

      if (!asset) return undefined;

      return assetPayload(asset);
    },

    listHostArtifactGenerations() {
      return [...hostArtifacts.entries()]
        .filter(([id]) => loaded.has(id))
        .map(([pluginId, artifact]) => ({
          pluginId,
          generation: artifact.generation,
        }))
        .sort((a, b) => a.pluginId.localeCompare(b.pluginId));
    },

    isHostArtifactReconciliationReady() {
      return hostArtifactReconciliationReady;
    },

    handleHostWorkerExit(args) {
      const plugin = loaded.get(args.pluginId);
      const artifact = hostArtifacts.get(args.pluginId);

      if (
        plugin === undefined ||
        artifact === undefined ||
        artifact.generation !== args.generation
      ) {
        return;
      }

      for (const handler of [...plugin.handle.hostWorkerExitHandlers]) {
        void invokeWrapped(plugin, "host worker exit", async () =>
          handler({ hostId: args.authenticatedHostId }),
        );
      }
    },

    handleHostSignal(args) {
      const plugin = loaded.get(args.pluginId);
      const artifact = hostArtifacts.get(args.pluginId);

      if (
        plugin === undefined ||
        artifact === undefined ||
        artifact.generation !== args.generation
      ) {
        return;
      }

      const subscriptions = plugin.handle.hostSignalHandlers.filter(
        (subscription) => subscription.signal === args.signal,
      );

      for (const subscription of subscriptions) {
        void invokeWrapped(plugin, `host signal ${args.signal}`, async () => {
          const result = await subscription.payloadSchema["~standard"].validate(
            args.payload,
          );

          if (result.issues !== undefined) {
            throw new Error(
              `host signal payload validation failed: ${result.issues
                .map((issue) => issue.message)
                .join("; ")}`,
            );
          }

          await subscription.handler({
            hostId: args.authenticatedHostId,
            payload: result.value,
          });
        });
      }
    },

    async getSettings(id) {
      const plugin = loaded.get(id);

      if (!plugin) return undefined;

      return buildPluginSettingsView({
        db: deps.db,
        secrets: secretStores.forPlugin(id),
        pluginId: id,
        descriptors: plugin.handle.settings.descriptors,
      });
    },

    async updateSettings(id, values) {
      const plugin = loaded.get(id);

      if (!plugin) return undefined;

      const storeArgs = {
        db: deps.db,
        secrets: secretStores.forPlugin(id),
        pluginId: id,
        descriptors: plugin.handle.settings.descriptors,
      };

      const errors = validateSettingsUpdate(storeArgs.descriptors, values);

      if (errors.length > 0) {
        throw new PluginSettingsValidationError(errors.join("; "));
      }

      const prev = await readPluginSettingsValues(storeArgs);
      await writePluginSettingsUpdate({ ...storeArgs, values });
      const next = await readPluginSettingsValues(storeArgs);

      if (JSON.stringify(next) !== JSON.stringify(prev)) {
        for (const listener of plugin.handle.settings.listeners) {
          try {
            listener(next, prev);
          } catch (error) {
            logger.warn(
              `plugin ${id} settings onChange listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }

        deps.onSettingsChanged?.(id);
        notifyPluginsChanged();

        if (statuses.get(id)?.status === "needs-configuration") {
          const row = getInstalledPlugin(deps.db, id);

          if (row) {
            await withLifecycleLock(id, async () => {
              await disposeForReplacement(id);
              await loadOne(row);
            });
            notifyPluginsChanged();
          }
        }
      }

      return buildPluginSettingsView(storeArgs);
    },

    getHttpRoute(id, method, path) {
      const normalizedMethod = method.toUpperCase();

      const webhook = signedPluginWebhook(
        normalizedMethod,
        `/api/v1/plugins/${id}/http${path}`,
      );

      return wireLookup(id, (plugin) => {
        if (webhook?.builtin) {
          const row = getInstalledPlugin(deps.db, id);

          if (
            row?.sourceKind !== "builtin" ||
            row.sourceBuiltinName !== webhook.builtin ||
            !row.enabled ||
            row.removedAt !== null ||
            !plugin.handle.api.experimental_connectorReady?.()
          )
            return undefined;
        }

        return plugin.handle.httpRoutes.find(
          (route) =>
            route.method === normalizedMethod &&
            route.path === (webhook?.handler ?? path) &&
            (route.path !== "/webhooks/:hookId" ||
              id !== "automations" ||
              webhook !== null),
        );
      });
    },

    getWebSocketRoute(id, path) {
      return wireLookup(id, (plugin) =>
        plugin.handle.websocketRoutes.find((route) => route.path === path),
      );
    },

    discoverRpc(query) {
      return [...loaded.entries()]
        .flatMap(([pluginId, plugin]) => {
          if (query.pluginId !== undefined && query.pluginId !== pluginId)
            return [];

          return [...plugin.handle.rpcHandlers.values()].flatMap(
            ({ publication }) => {
              if (
                publication === null ||
                (query.method !== undefined &&
                  publication.method !== query.method)
              )
                return [];

              return [
                { pluginId, displayName: plugin.manifest.name, ...publication },
              ];
            },
          );
        })
        .sort(
          (a, b) =>
            a.pluginId.localeCompare(b.pluginId) ||
            a.method.localeCompare(b.method),
        );
    },

    getRpcHandler(id, method) {
      return wireLookup(id, (plugin) => plugin.handle.rpcHandlers.get(method));
    },

    async waitForPluginStartup(id, signal) {
      const row = getInstalledPlugin(deps.db, id);

      if (!row || getStatus(row).status !== "starting" || signal.aborted)
        return;

      await new Promise<void>((resolve) => {
        const listeners = statusListeners.get(id) ?? new Set<typeof onStatus>();

        function finish(): void {
          signal.removeEventListener("abort", finish);
          listeners.delete(onStatus);

          if (listeners.size === 0) statusListeners.delete(id);
          resolve();
        }

        function onStatus(status: PluginRuntimeStatus): void {
          if (status !== "starting") finish();
        }

        listeners.add(onStatus);
        statusListeners.set(id, listeners);
        signal.addEventListener("abort", finish, { once: true });
      });
    },

    isMultiUser(id) {
      return loaded.get(id)?.manifest.multiUser === true;
    },

    readThreadBootstrap(thread, signal, callerContext) {
      return readPluginThreadBootstrap(
        deps,
        loaded,
        thread,
        this.invokeRpcHandler,
        signal,
        callerContext,
      );
    },

    resolveRpcCaller,

    async invokeHttpRoute(owner, route, context) {
      const outcome = await invokeWrapped(
        owner,
        `http ${route.method} ${route.path}`,
        async () => {
          const response = await runWithPluginSdkCaller(
            callerContext(
              experimental_getHttpCallerUser(context),
              experimental_getHttpCallerSurface(context),
              context.req.raw.signal,
              getLaunchingThreadId(context),
            ),
            () => route.handler(context),
          );

          return adoptHttpRouteResponse(response);
        },
        context.req.raw.signal,
      );

      if (outcome.ok) return outcome.value;

      return context.json(
        { ok: false, error: `plugin route failed: ${outcome.error}` },
        500,
      );
    },

    async invokeWebSocketRoute(owner, route, context, launchingThreadId) {
      const sdkCaller = callerContext(
        context.experimental_callerUser,
        context.callerSurface,
        undefined,
        launchingThreadId,
      );

      const outcome = await invokeWrapped(
        owner,
        `websocket ${route.path} connect`,
        () => {
          const handlers = runWithPluginSdkCaller(sdkCaller, () =>
            route.handler(context),
          );

          if (
            typeof handlers !== "object" ||
            handlers === null ||
            Array.isArray(handlers)
          ) {
            throw new Error("websocket route handler must return an object");
          }

          for (const name of [
            "onOpen",
            "onMessage",
            "onClose",
            "onError",
          ] as const) {
            const callback = handlers[name];

            if (callback !== undefined && typeof callback !== "function") {
              throw new Error(
                `websocket route handler ${name} must be a function`,
              );
            }
          }

          function bindCallback<Args extends unknown[], Result>(
            callback: (...args: Args) => Result,
          ) {
            return (...args: Args): Result =>
              runWithPluginSdkCaller(sdkCaller, () =>
                callback.apply(handlers, args),
              );
          }

          const bound: ExperimentalPluginWebSocketHandlers = {};

          if (handlers.onOpen) bound.onOpen = bindCallback(handlers.onOpen);

          if (handlers.onMessage)
            bound.onMessage = bindCallback(handlers.onMessage);

          if (handlers.onClose) bound.onClose = bindCallback(handlers.onClose);

          if (handlers.onError) bound.onError = bindCallback(handlers.onError);

          return bound;
        },
      );

      return outcome.ok
        ? { ok: true, handlers: outcome.value }
        : { ok: false, error: outcome.error };
    },

    async invokeWebSocketEvent(owner, route, event, run) {
      await invokeWrapped(owner, `websocket ${route.path} ${event}`, () =>
        run(),
      );
    },

    async invokeRpcHandler(
      owner,
      method,
      handler,
      input,
      caller,
      signal,
      callerUser = null,
      callerSurface = "cli",
      humanAction,
      launchingThreadId,
    ) {
      const resolvedUser = resolveRpcCallerUser(caller, callerUser);

      const user =
        resolvedUser === null
          ? null
          : { userId: resolvedUser.userId, role: resolvedUser.role };

      const surface = caller.kind === "plugin" ? "plugin" : callerSurface;

      const unattendedOwnerPlugin =
        caller.kind === "plugin" &&
        user === null &&
        callerUser?.userId === "local-owner" &&
        callerUser.role === "owner";

      const sdkCaller = unattendedOwnerPlugin
        ? null
        : callerContext(user, surface, undefined, launchingThreadId);

      const passiveWait =
        owner.pluginId === "omnyo-account" &&
        method === "omnyo-account.v1.waitForStatusChange";

      const outcome = await invokeWrapped(
        owner,
        `rpc ${method}`,
        async (invocationSignal) => {
          const maintenance =
            unattendedOwnerPlugin && owner.pluginId === "account-pool"
              ? maintenanceCaller(
                  owner.pluginId,
                  method,
                  caller,
                  owner.handle.api.experimental_botSources,
                )
              : null;

          const runHandler = async () => {
            const parsedInput = await validateRpcValue(
              handler.inputSchema,
              input,
              "input",
              throwRpcBoundaryError,
            );

            const result = await handler.handler(parsedInput, {
              experimental_caller: caller,
              get experimental_maintenanceCaller() {
                return maintenance &&
                  !invocationSignal.aborted &&
                  loaded.get(owner.pluginId) === owner &&
                  !owner.stopping.signal.aborted &&
                  !stabilizingPluginIds.has(owner.pluginId)
                  ? maintenance()
                  : null;
              },
              get experimental_humanActionContext() {
                return caller.kind === "client" &&
                  !invocationSignal.aborted &&
                  loaded.get(owner.pluginId) === owner &&
                  !owner.stopping.signal.aborted &&
                  !stabilizingPluginIds.has(owner.pluginId)
                  ? (humanAction?.() ?? null)
                  : null;
              },
              callerSurface: surface,
              experimental_callerUser: user,
              experimental_signal: invocationSignal,
            });

            const parsedOutput = await validateRpcValue(
              handler.outputSchema,
              result,
              "output",
              throwRpcBoundaryError,
            );

            return normalizeRpcJsonResult(parsedOutput, throwRpcBoundaryError);
          };

          return sdkCaller === null
            ? runWithoutPluginSdkCaller(runHandler)
            : runWithPluginSdkCaller(
                { ...sdkCaller, signal: invocationSignal },
                runHandler,
              );
        },
        signal ?? undefined,
        passiveWait ? { passiveWait: true } : undefined,
      );

      if (outcome.ok) return { ok: true, result: outcome.value };

      if (outcome.cause instanceof PluginRpcBoundaryError) {
        return { ok: false, error: outcome.cause.rpcError };
      }

      return {
        ok: false,
        error: { code: "handler_error", message: outcome.error },
      };
    },

    async httpToken(id, options) {
      if (!getInstalledPlugin(deps.db, id)) return undefined;

      return secretStores
        .forPlugin(id)
        .httpToken({ rotate: options?.rotate === true });
    },

    listCliContributions() {
      return cliContributions();
    },

    async runCliCommand(id, argv, ctx, launchingThreadId) {
      const fail = (stderr: string) =>
        enforcePluginCliOutputLimit(
          { exitCode: 1, stdout: "", stderr },
          argv.includes("--json"),
        );

      const plugin = loaded.get(id);

      if (!plugin) {
        const row = getInstalledPlugin(deps.db, id);

        if (!row) return fail(`unknown plugin "${id}"`);
        const { status, detail } = getStatus(row);

        return fail(
          `plugin "${id}" is not running (status: ${status}${detail ? ` — ${detail}` : ""})`,
        );
      }

      const registration = plugin.handle.cli.registration;

      if (!registration) {
        return fail(`plugin "${id}" registers no CLI command`);
      }

      if (ctx.experimental_copyHandoff) {
        const row = getInstalledPlugin(deps.db, id);

        if (
          id !== "environment-temporary-copy" ||
          row?.sourceKind !== "builtin" ||
          row.sourceBuiltinName !== id ||
          !row.enabled ||
          row.removedAt !== null ||
          !registration.experimental_supportsCopyHandoff
        )
          return fail(
            "The built-in Temporary Copy plugin must support scoped handoff.",
          );
      }

      const outcome = await invokeWrapped(
        plugin,
        `cli ${registration.name}`,
        async (signal) => {
          const result = await runWithPluginSdkCaller(
            callerContext(
              ctx.experimental_callerUser ?? null,
              ctx.callerSurface ?? "cli",
              signal,
              launchingThreadId,
            ),
            () => registration.run(argv, { ...ctx, signal }),
          );

          if (typeof result?.exitCode !== "number") {
            throw new Error(
              "cli run() must return { exitCode: number, stdout?, stderr? }",
            );
          }

          return enforcePluginCliOutputLimit(
            {
              exitCode: result.exitCode,
              stdout: typeof result.stdout === "string" ? result.stdout : "",
              stderr: typeof result.stderr === "string" ? result.stderr : "",
            },
            argv.includes("--json"),
          );
        },
        ctx.signal,
      );

      if (outcome.ok) return outcome.value;

      return fail(`omnyo ${registration.name} failed: ${outcome.error}`);
    },

    listSkillRootContributions() {
      return sortedLoadedPlugins().flatMap(([pluginId, plugin]) =>
        plugin.manifest.skillsRootPaths.map((rootPath) => ({
          pluginId,
          rootPath,
        })),
      );
    },

    listLoadedPluginVersions() {
      const versions = new Map<string, string>();

      for (const [pluginId, plugin] of sortedLoadedPlugins()) {
        versions.set(pluginId, plugin.manifest.version);
      }

      return versions;
    },

    isPluginRunning(pluginId) {
      if (!loaded.has(pluginId)) {
        return false;
      }

      const status = statuses.get(pluginId)?.status;

      return status === "running" || status === "needs-configuration";
    },

    listAgentTools() {
      const tools: PluginAgentToolContribution[] = [];

      for (const { pluginId, records } of snapshotAgentTools()) {
        for (const record of records) {
          tools.push(toToolContribution(pluginId, record));
        }
      }

      return tools;
    },

    async resolveAgentConfiguration({ context, skillIdsByPlugin }) {
      const plugins = snapshotAgentTools();
      const tools: PluginAgentToolContribution[] = [];
      const selectedSkillIdsByPlugin = new Map<string, ReadonlySet<string>>();
      const dynamicInstructions: Array<{ pluginId: string; text: string }> = [];

      const configuringPluginIds = plugins
        .filter(({ provider }) => provider !== null)
        .map(({ pluginId }) => pluginId);

      const metadataByPluginId = new Map<string, JsonObject>();

      for (const row of listThreadPluginMetadataRows(
        deps.db,
        context.thread.id,
        configuringPluginIds,
      )) {
        const metadata = parsePersistedPluginMetadata(row.metadataJson);

        if (metadata === undefined) {
          logger.warn(
            `Ignoring corrupt plugin metadata for thread ${context.thread.id}, plugin ${row.pluginId}`,
          );
        }

        metadataByPluginId.set(row.pluginId, metadata ?? {});
      }

      for (const { pluginId, plugin, provider, records } of plugins) {
        if (provider === null) {
          for (const record of records) {
            tools.push(toToolContribution(pluginId, record));
          }

          continue;
        }

        const knownSkillIds = new Set(skillIdsByPlugin.get(pluginId) ?? []);
        const knownToolIds = new Set(records.map((record) => record.name));

        const outcome = await invokeWrapped(plugin, "agent configure", () =>
          runWithPluginSdkCaller(threadCallerContext(context.thread.id), () =>
            normalizePluginAgentConfiguration({
              knownSkillIds,
              knownToolIds,
              pluginId,
              value: provider({
                ...context,
                pluginMetadata: deepFreezePluginMetadata(
                  pluginId === "omnyo--composer-predictions"
                    ? {
                        ...metadataByPluginId.get(pluginId),
                        archiveRequestContext: archiveRequestContext(
                          deps.db,
                          context.thread.id,
                        ),
                      }
                    : (metadataByPluginId.get(pluginId) ?? {}),
                ),
              }),
            }),
          ),
        );

        if (!outcome.ok) {
          selectedSkillIdsByPlugin.set(pluginId, new Set());
          continue;
        }

        const selectedTools = new Set(outcome.value.toolIds);
        const parameterOverrides = outcome.value.toolParameterOverrides;

        for (const record of records) {
          if (!selectedTools.has(record.name)) continue;
          tools.push(
            toToolContribution(
              pluginId,
              record,
              parameterOverrides.get(record.name),
            ),
          );
        }

        selectedSkillIdsByPlugin.set(pluginId, new Set(outcome.value.skillIds));

        if (outcome.value.instructions !== null) {
          dynamicInstructions.push({
            pluginId,
            text: outcome.value.instructions,
          });
        }
      }

      return { tools, selectedSkillIdsByPlugin, dynamicInstructions };
    },

    async resolveProviderEnv({ providerId, context }) {
      const entries: PluginResolvedProviderEnv["entries"] = [];
      const ownerByName = new Map<string, string>();

      for (const [pluginId, plugin] of loaded) {
        const resolve = plugin.handle.providerEnvResolvers.get(providerId);

        if (resolve === undefined) continue;

        const attempt = () =>
          invokeWrapped(
            plugin,
            `provider environment for ${providerId}`,
            async () =>
              raceTimeout(
                Promise.resolve(resolve(context)).then((value) =>
                  validatePluginProviderEnvEntries(value),
                ),
                providerEnvResolveTimeoutMs,
                `timed out after ${providerEnvResolveTimeoutMs}ms`,
              ),
          );

        const first = await attempt();
        const outcome = first.ok ? first : await attempt();

        if (!outcome.ok) {
          throw new ApiError(
            503,
            "provider_environment_unavailable",
            `Plugin ${pluginId} could not prepare the ${providerId} environment. Try again when the plugin is ready.`,
            { details: { pluginId, providerId }, retryable: true },
          );
        }

        for (const entry of outcome.value) {
          const earlierPluginId = ownerByName.get(entry.name);

          if (earlierPluginId !== undefined) {
            logger.error(
              {
                providerId,
                name: entry.name,
                winnerPluginId: earlierPluginId,
                loserPluginId: pluginId,
              },
              "Plugin provider environment conflict; later contribution dropped",
            );
            continue;
          }

          ownerByName.set(entry.name, pluginId);
          entries.push({ ...entry, source: { plugin: pluginId } });
        }
      }

      return { entries };
    },

    async resolveProviderEnvHealth({ providerId, context }) {
      for (const plugin of loaded.values()) {
        if (!plugin.handle.providerEnvResolvers.has(providerId)) continue;

        const resolve =
          plugin.handle.providerEnvHealthResolvers.get(providerId);

        if (resolve === undefined) continue;

        const outcome = await invokeWrapped(
          plugin,
          `provider environment health for ${providerId}`,
          async () => {
            const value = await raceTimeout(
              Promise.resolve(resolve(context)),
              providerEnvResolveTimeoutMs,
              `timed out after ${providerEnvResolveTimeoutMs}ms`,
            );

            if (value === null) return null;

            if (value.label.trim().length === 0) {
              throw new Error("label must not be empty");
            }

            if (value.statusMessage.trim().length === 0) {
              throw new Error("statusMessage must not be empty");
            }

            return value;
          },
        );

        if (outcome.ok && outcome.value !== null) return outcome.value;
      }

      return null;
    },

    async resolveProviderModelNotice({ providerId, context }) {
      for (const plugin of loaded.values()) {
        const resolve =
          plugin.handle.providerModelNoticeResolvers.get(providerId);

        if (resolve === undefined) continue;

        const outcome = await invokeWrapped(
          plugin,
          `provider model notice for ${providerId}`,
          async () => {
            const value = await raceTimeout(
              Promise.resolve(resolve(context)),
              providerEnvResolveTimeoutMs,
              `timed out after ${providerEnvResolveTimeoutMs}ms`,
            );

            if (value === null) return null;

            if (value.message.trim().length === 0) {
              throw new Error("message must not be empty");
            }

            return value;
          },
        );

        if (outcome.ok && outcome.value !== null) return outcome.value;
      }

      return null;
    },

    listInstructionContributions() {
      const out: PluginInstructionContribution[] = [];

      for (const [id, plugin] of [...loaded.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const provider = plugin.handle.instructionProvider;

        if (provider === null) continue;
        out.push({ pluginId: id, provider });
      }

      return out;
    },

    findAgentTool(name) {
      if (RESERVED_AGENT_TOOL_NAMES.includes(name)) return undefined;

      for (const [pluginId, plugin] of sortedLoadedPlugins()) {
        const record = plugin.handle.agentTools.find(
          (tool) => tool.name === name,
        );

        if (record !== undefined) return { pluginId, record };
      }

      return undefined;
    },

    async invokeAgentTool({ pluginId, record, input, ctx }) {
      const owner = loaded.get(pluginId);

      const handoff =
        pluginId === "automations" && record.name === "omnyo_bot_handoff";

      const protectionScope = invokingToolScope(
        deps.db,
        ctx,
        record.name,
        handoff ? owner?.handle.handoffPolicy : undefined,
      );

      if (handoff && !protectionScope) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: "A protected team conversation is required.",
            },
          ],
        };
      }

      if (owner === undefined || !owner.handle.agentTools.includes(record)) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: `Tool "${record.name}" failed: plugin "${pluginId}" was reloaded or disabled`,
            },
          ],
        };
      }

      const parsed = record.parse(input);

      if (!parsed.ok) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: `Invalid arguments for tool "${record.name}": ${parsed.error}`,
            },
          ],
        };
      }

      const outcome = await invokeWrapped(
        owner,
        `tool ${record.name}`,
        async () => {
          const result = await runWithPluginSdkCaller(
            { ...threadCallerContext(ctx.threadId), signal: ctx.signal },
            () => record.execute(parsed.value, { ...ctx, protectionScope }),
          );

          return normalizeAgentToolResult(record.name, result);
        },
      );

      if (outcome.ok) return outcome.value;

      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: `Tool "${record.name}" failed: ${outcome.error}`,
          },
        ],
      };
    },

    listMentionProviderContributions() {
      const contributions: PluginMentionProviderContribution[] = [];

      for (const [id, plugin] of [...loaded.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        for (const record of plugin.handle.mentionProviders) {
          contributions.push({
            pluginId: id,
            id: record.id,
            label: record.label,
            triggers: record.triggers,
          });
        }
      }

      return contributions;
    },

    async searchMentions(args) {
      const entries = sortedLoadedPlugins();

      if (entries.length === 0) return [];
      const tasks: Array<Promise<PluginMentionSearchGroup | null>> = [];

      for (const [id, plugin] of entries) {
        for (const record of [...plugin.handle.mentionProviders]) {
          if (!record.triggers.includes(args.trigger)) continue;
          tasks.push(
            (async () => {
              const outcome = await invokeWrapped(
                plugin,
                `mention search ${record.id}`,
                async () => {
                  const result = await record.search(
                    { ...args },
                    plugin.stopping.signal,
                    mentionSearchTimeoutMs,
                  );

                  return normalizeMentionSearchItems(record.id, result);
                },
              );

              if (!outcome.ok || outcome.value.length === 0) return null;

              return {
                pluginId: id,
                providerId: record.id,
                label: record.label,
                items: outcome.value,
              };
            })(),
          );
        }
      }

      return (await Promise.all(tasks)).filter(
        (group): group is PluginMentionSearchGroup => group !== null,
      );
    },

    async resolveMention({ pluginId, itemId }) {
      const separatorIndex = itemId.indexOf(":");

      const providerId =
        separatorIndex > 0 ? itemId.slice(0, separatorIndex) : "";

      const providerItemId =
        separatorIndex > 0 ? itemId.slice(separatorIndex + 1) : "";

      if (providerId.length === 0 || providerItemId.length === 0) {
        return {
          ok: false,
          error: `malformed plugin mention item id ${JSON.stringify(itemId)}`,
        };
      }

      const lookup = wireLookup(pluginId, (plugin) =>
        plugin.handle.mentionProviders.find(
          (record) => record.id === providerId,
        ),
      );

      if (lookup.outcome !== "found") {
        return {
          ok: false,
          error: formatWireLookupFailure(
            lookup,
            pluginId,
            `plugin "${pluginId}" has no mention provider "${providerId}"`,
          ).error,
        };
      }

      const provider = lookup.value;

      const outcome = await invokeWrapped(
        lookup.owner,
        `mention resolve ${providerId}`,
        async () => {
          const resolvePromise = (async () =>
            provider.resolve(providerItemId))();

          resolvePromise.catch(() => {});

          const result: unknown = await raceTimeout(
            resolvePromise,
            mentionResolveTimeoutMs,
            `timed out after ${mentionResolveTimeoutMs}ms`,
          );

          const record = result as {
            context?: unknown;
            experimental_images?: unknown;
          } | null;

          const context = record?.context;

          if (typeof context !== "string" || context.trim().length === 0) {
            throw new Error(
              `mention provider "${providerId}" resolve() must return { context: string }`,
            );
          }

          const rawImages = record?.experimental_images ?? [];

          if (!Array.isArray(rawImages) || rawImages.length > 50) {
            throw new Error(
              `mention provider "${providerId}" resolve() experimental_images must be an array with at most 50 items`,
            );
          }

          const images = rawImages.map((image, index) => {
            if (typeof image !== "object" || image === null) {
              throw new Error(
                `mention provider "${providerId}" resolve() experimental_images[${index}] must be an object`,
              );
            }

            const candidate = image as Record<string, unknown>;
            const type = candidate.type;
            const key = type === "image" ? "url" : "path";

            if (
              (type !== "image" && type !== "localImage") ||
              typeof candidate[key] !== "string" ||
              candidate[key].trim().length === 0 ||
              (candidate.context !== undefined &&
                typeof candidate.context !== "string")
            ) {
              throw new Error(
                `mention provider "${providerId}" resolve() experimental_images[${index}] is invalid`,
              );
            }

            return type === "image"
              ? {
                  type: "image" as const,
                  url: candidate.url as string,
                  ...(candidate.context === undefined
                    ? {}
                    : { context: candidate.context as string }),
                }
              : {
                  type: "localImage" as const,
                  path: candidate.path as string,
                  ...(candidate.context === undefined
                    ? {}
                    : { context: candidate.context as string }),
                };
          });

          return { context, images };
        },
      );

      if (outcome.ok) return { ok: true, ...outcome.value };

      return { ok: false, error: outcome.error };
    },

    async readLogTail(id, tail) {
      if (!getInstalledPlugin(deps.db, id)) return undefined;

      return readPluginLogTail(deps.dataDir, id, tail);
    },

    getMaintenanceActivity,
    flushRegistrationOperations: () =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => undefined),
    async resumeMaintenancePlugins() {
      hostArtifactReconciliationReady = false;
      await reconcileBundled("resume");
      await removeUnbundledBuiltins();
      await loadAll();
      completeHostArtifactReconciliation();
    },
    setSchedulesPaused(paused) {
      schedulesPaused = paused;
    },

    async suspendPlugins(args) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const suspended: string[] = [];

        const rows = listInstalledPlugins(deps.db).sort((left, right) =>
          left.id.localeCompare(right.id),
        );

        for (const row of rows) {
          if (!row.enabled || args.keep(row)) continue;
          await withLifecycleLock(row.id, async () => {
            await disposeOne(row.id, "stop", args.strict ?? false);
            setStatus(
              row.id,
              "disabled",
              "Paused while the server moves to another machine",
            );
          });
          suspendedPluginIds.add(row.id);
          suspended.push(row.id);
        }

        if (suspended.length > 0) {
          await syncCliSkill();
          notifyPluginsChanged();
        }

        return suspended;
      });
    },

    async resumeSuspendedPlugins() {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const ids = [...suspendedPluginIds].sort();
        suspendedPluginIds.clear();
        const resumed: string[] = [];

        for (const id of ids) {
          const row = getInstalledPlugin(deps.db, id);

          if (row === undefined) continue;
          const problem = await withLifecycleLock(id, () => loadOne(row));

          if (problem !== null) {
            logger.warn(
              `plugin ${id} did not resume after a server move: ${problem}`,
            );
          }

          resumed.push(id);
        }

        if (ids.length > 0) {
          await syncCliSkill();
          notifyPluginsChanged();
        }

        return resumed;
      });
    },

    listPluginDatabases() {
      const databases: Database.Database[] = [];

      for (const plugin of loaded.values()) {
        databases.push(...plugin.handle.databaseHandles);
      }

      return databases;
    },

    shrinkPluginDatabases() {
      let shrunk = 0;

      for (const plugin of loaded.values()) {
        for (const database of plugin.handle.databaseHandles) {
          if (!database.open) continue;

          try {
            database.pragma("shrink_memory");
            shrunk += 1;
          } catch {}
        }
      }

      return shrunk;
    },

    async sweepDueSchedules(now) {
      if (schedulesPaused || loaded.size === 0) return;

      const due = listDuePluginSchedules(deps.db, {
        now,
        limit: SCHEDULE_SWEEP_BATCH_SIZE,
      });

      for (const row of due) {
        const owner = loaded.get(row.pluginId);

        const schedule = owner?.handle.schedules.find(
          (record) => record.name === row.name,
        );

        if (owner === undefined || schedule === undefined) continue;
        let newNextRunAt: number;

        try {
          newNextRunAt = nextCronRunAt(schedule.cron, now);
        } catch (error) {
          logger.warn(
            `[plugin:${row.pluginId}] schedule ${row.name} has an invalid cron: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          continue;
        }

        const claimed = claimPluginScheduledRun(deps.db, {
          pluginId: row.pluginId,
          name: row.name,
          expectedNextRunAt: row.nextRunAt,
          newNextRunAt,
          now,
        });

        if (!claimed) continue;

        const outcome = await invokeWrapped(owner, `schedule ${row.name}`, () =>
          schedule.fn(),
        );

        recordPluginScheduleResult(deps.db, {
          pluginId: row.pluginId,
          name: row.name,
          status: outcome.ok ? "ok" : "error",
          error: outcome.ok ? null : outcome.error,
          now: Date.now(),
        });
      }
    },
  };
}
