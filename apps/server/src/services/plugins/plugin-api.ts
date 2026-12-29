import {
  createTeamHandoffPort,
  teamHandoffPolicy,
} from "../interactions/team-handoff-port.js";
import { BUNDLED_MARKETPLACE_NAME } from "../plugin-catalog/bundled-marketplace-paths.js";
import { builtinPluginSource } from "./builtin-registry.js";
import { bindAgentAutomations } from "./active-agent-automation.js";
import { createClientTurnRequestId } from "../threads/thread-events.js";
import { BotLedger } from "../threads/bot-ledger.js";
import { ApiError } from "../../errors.js";
import { closedBotSubmissions } from "../threads/bot-guard.js";
import { workAssignmentCore } from "../threads/work-assignments.js";
import { diagnosticRunningReadFetch } from "../system/running-read-diagnostics.js";
import { isPerformanceDiagnosticsEnabled } from "../system/performance-diagnostics.js";
import {
  createNodeOmnyoSdk,
  createRequestTimeoutFetch,
  DEFAULT_CORE_REQUEST_TIMEOUT_MS,
} from "@omnyo/sdk";
import { INBOX_CALLER_PLUGIN_HEADER } from "@omnyo/domain";
import {
  environmentCompositionSchema,
  createThreadEventFilter,
  validateEventSourceDeclaration,
  validatePluginErrorReport,
  validateServerAccessProviderDeclaration,
  type NormalizedPluginEnvironmentComposition,
  type NormalizedPluginInteractionRequest,
  type PluginThreadEventFilter,
} from "@omnyo/plugin-sdk/internal/host-policy";
import { captureProcessError } from "@omnyo/process-utils/error-reporting";
import { createMachineBootstrapApi } from "../machines/bootstrap.js";
import type { MachineEnrollments } from "../machines/enrollments.js";
import {
  listServerAccessProviders,
  requestEnvironmentProviderRecheck,
  requestServerAccessRecheck,
} from "./plugin-extension-bridge.js";
import { detachActivePluginToolCallForUserInput } from "./plugin-tool-calls.js";
import { fillPluginPresentation } from "./plugin-presentation.js";
import { mkdirSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { getTunnelProof, TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CronExpressionParser } from "cron-parser";
import {
  deletePluginKvValue,
  getInstalledPlugin,
  getPluginArtifact,
  nativeSessionExclusions,
  getPluginKvValue,
  getSingleThreadSpawnRequest,
  getHost,
  isPrivateBotThread,
  getThread,
  getTeamMember,
  listPluginKvKeys,
  listTeamMembers,
  setPluginKvValue,
  type DbConnection,
} from "@omnyo/db";
import type { ThreadEventItemPresentation } from "@omnyo/domain";
import type {
  PluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginRowPresentation,
  PluginSdk,
  PluginAgentToolResult,
  PluginAgents,
  PluginBackground,
  PluginCli,
  PluginCliCommandInfo,
  PluginCliContext,
  PluginCliResult,
  PluginEnvironments,
  PluginHooks,
  PluginHookHandler,
  PluginHookName,
  PluginEvents,
  PluginHttp,
  PluginHttpHandler,
  PluginHttpRouteAuthMode,
  PluginWebSocketAuthMode,
  PluginHosts,
  PluginKvStorage,
  PluginLogger,
  PluginMentionProviderRegistration,
  PluginMentionTrigger,
  PluginMachines,
  PluginAiServices,
  PluginProviderDeclaration,
  ExperimentalPluginProviderEnvContext,
  ExperimentalPluginProviderEnvEntry,
  ExperimentalPluginProviderEnvHealth,
  ExperimentalPluginProviderEnvHealthContext,
  ExperimentalPluginProviderModelNotice,
  ExperimentalPluginProviderModelNoticeContext,
  ExperimentalPluginWebSocket,
  ExperimentalPluginWebSocketHandler,
  PluginProviders,
  PluginRealtime,
  PluginRealtimePublishOptions,
  PluginRpc,
  PluginSecrets,
  PluginServerApi,
  PluginSettingDescriptors,
  PluginSettingValue,
  PluginSettings,
  PluginSettingsValues,
  PluginStatusApi,
  PluginStorage,
  PluginThreadEventHandler,
  PluginThreadEventName,
  PluginUi,
  StandardSchemaV1,
  PluginRpcContract,
  ExperimentalPluginRpcHandlerContext,
  ExperimentalPluginRpcCallerUser,
  ExperimentalPluginCallerSurface,
} from "@omnyo/plugin-sdk";
import {
  KV_VALUE_MAX_BYTES,
  normalizeAgentToolRegistration,
  normalizeCliRegistration,
  normalizeHttpRouteRegistration,
  normalizeInteractionRequest,
  normalizeMentionProviderRegistration,
  normalizeRealtimePayload,
  normalizeRpcRegistration,
  publishRpcMethod,
  normalizeWebSocketRouteRegistration,
  pluginCliCollisionWarning,
  registerSettingDescriptors,
  runPluginStorageMigrations,
  isStandardSchema,
  aiServiceAlreadyRegisteredMessage,
  registerPluginHook,
  validateBackgroundServiceRegistration,
  validatePluginEnvironmentProviderDeclaration,
  validatePluginMachineProviderDeclaration,
  providerAlreadyRegisteredMessage,
  providerIconRefusalMessage,
  undeclaredIconProblem,
  validateProviderEnvContribution,
  validateScheduleRegistration,
  validateSettingsUpdate,
  validatePluginAiServiceDeclaration,
  validatePluginProviderDeclaration,
} from "@omnyo/plugin-sdk/internal/host-policy";
import type {
  NormalizedPluginAiService,
  NormalizedPluginEnvironmentProvider,
  NormalizedPluginMachineProvider,
  NormalizedPluginProviderDeclaration,
} from "@omnyo/plugin-sdk/internal/host-policy";
import { LOCAL_AUTH_TOKEN_HEADER } from "@omnyo/config/local-auth";
import type {
  OmnyoSdk,
  ThreadForkArgs,
  PluginThreadMetadataListArgs,
  ThreadPluginMetadataArgs,
  ThreadPluginMetadataUpdateArgs,
  ThreadSpawnArgs,
} from "@omnyo/sdk";
import {
  PLUGIN_RPC_CALLER_HEADER,
  type PluginRpcCallerCredential,
} from "./plugin-rpc-caller.js";
import type { ServerLogger } from "../../types.js";
import type { PluginInteractionResult } from "../interactions/pending-interactions.js";
import { createBoundedMentionSearch } from "./plugin-mention-search.js";
import { appendPluginLogLine } from "./plugin-log.js";
import {
  readPluginSettingsValues,
  sealLegacySecretSettings,
  writePluginSettingsUpdate,
} from "./plugin-settings.js";
import type { PluginSecretStore } from "./plugin-secrets.js";

export interface PluginSdkCallerContext {
  readonly user: ExperimentalPluginRpcCallerUser | null;
  readonly surface: ExperimentalPluginCallerSurface;
  readonly launchingThreadId?: string | null;
  readonly membershipGeneration: number | null;
  readonly signal?: AbortSignal;
}

const sdkCallerContext = new AsyncLocalStorage<PluginSdkCallerContext>();

const activeSdkCallers = new WeakSet<PluginSdkCallerContext>();

export function runWithPluginSdkCaller<T>(
  context: PluginSdkCallerContext,
  run: () => T,
): T;
export function runWithPluginSdkCaller(
  context: PluginSdkCallerContext,
  run: () => unknown,
): unknown {
  const caller = Object.freeze({
    user:
      context.user === null
        ? null
        : Object.freeze({
            userId: context.user.userId,
            role: context.user.role,
          }),
    surface: context.surface,
    launchingThreadId: context.launchingThreadId ?? null,
    membershipGeneration: context.membershipGeneration,
    signal: context.signal,
  });

  activeSdkCallers.add(caller);

  return sdkCallerContext.run(caller, () => {
    try {
      const result = run();

      if (result instanceof Promise)
        return result.finally(() => activeSdkCallers.delete(caller));
      activeSdkCallers.delete(caller);

      return result;
    } catch (error) {
      activeSdkCallers.delete(caller);
      throw error;
    }
  });
}

export function runWithoutPluginSdkCaller<T>(run: () => T): T {
  return sdkCallerContext.exit(run);
}

export function hasActivePluginSdkCaller(): boolean {
  return sdkCallerContext.getStore() !== undefined;
}

export type {
  PluginApi,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginCliCommandInfo,
  PluginCliContext,
  PluginMentionTrigger,
  PluginThreadEventName,
  PluginThreadEventPayloads,
} from "@omnyo/plugin-sdk";

export class PluginContextStaleError extends Error {
  constructor(readonly pluginId: string) {
    super(
      `plugin "${pluginId}" used a stale API handle — it was reloaded or disabled; ` +
        `re-entry happens via a fresh factory call`,
    );
    this.name = "PluginContextStaleError";
  }
}

export function isNeedsConfigurationError(error: unknown): error is Error {
  return error instanceof Error && error.name === "NeedsConfigurationError";
}

export type PluginHookRecords = {
  [K in PluginHookName]: PluginHookHandler<K> | null;
};

type PluginThreadEventHandlers = {
  [E in PluginThreadEventName]: Array<PluginThreadEventHandler<E>>;
};

export interface PluginHttpRouteRecord {
  method: string;
  path: string;
  auth: PluginHttpRouteAuthMode;
  handler: PluginHttpHandler;
}

export interface PluginWebSocketRouteRecord {
  path: string;
  auth: PluginWebSocketAuthMode;
  handler: ExperimentalPluginWebSocketHandler;
  active: boolean;
  sockets: Set<ExperimentalPluginWebSocket>;
}

export interface PluginRpcHandler {
  threadBootstrap: boolean;
  dispatchReadiness: boolean;
  publication: ReturnType<typeof publishRpcMethod>;
  inputSchema: StandardSchemaV1;
  outputSchema: StandardSchemaV1;
  handler: (
    input: unknown,
    context: ExperimentalPluginRpcHandlerContext,
  ) => unknown;
}

export interface PluginAgentToolRecord {
  name: string;
  description: string;
  presentation: PluginRowPresentation | null;
  instructions: string | null;
  inputSchema: unknown;
  parse(
    input: unknown,
  ): { ok: true; value: unknown } | { ok: false; error: string };
  execute(
    params: unknown,
    ctx: PluginAgentToolContext,
  ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
}

interface PluginMentionProviderRecord {
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
  search: ReturnType<typeof createBoundedMentionSearch>;
  resolve: PluginMentionProviderRegistration["resolve"];
}

export interface PluginBackgroundServiceRecord {
  name: string;
  start: (signal: AbortSignal) => void | Promise<void>;
  experimental_stopTimeoutMs: number | null;
}

interface PluginScheduleRecord {
  name: string;
  cron: string;
  fn: () => void | Promise<void>;
}

interface PluginCliRegistrationRecord {
  experimental_supportsCopyHandoff?: boolean;
  name: string;
  summary: string;
  commands: PluginCliCommandInfo[];
  rendersHelp: boolean;
  run: (
    argv: string[],
    ctx: PluginCliContext,
  ) => PluginCliResult | Promise<PluginCliResult>;
}

type PluginSettingsListener = (
  next: Record<string, PluginSettingValue | undefined>,
  prev: Record<string, PluginSettingValue | undefined>,
) => void;

export interface PluginApiHandle {
  handoffPolicy?: import("../threads/bot-ledger.js").ResolveBotPolicy;
  api: PluginApi;
  disposeHooks: Array<() => void | Promise<void>>;

  installHandlers: Array<() => void | Promise<void>>;
  settings: {
    descriptors: PluginSettingDescriptors;
    listeners: PluginSettingsListener[];
  };
  databaseHandles: Database.Database[];
  threadEventHandlers: PluginThreadEventHandlers;
  threadEventFilters: WeakMap<object, PluginThreadEventFilter>;

  hooks: PluginHookRecords;
  environmentCompositions: Map<string, NormalizedPluginEnvironmentComposition>;
  environmentProviders: Map<string, NormalizedPluginEnvironmentProvider>;
  machineProviders: Map<string, NormalizedPluginMachineProvider>;
  serverAccessProviders: Map<
    string,
    import("@omnyo/plugin-sdk").ServerAccessProviderDeclaration
  >;
  eventSources: Map<
    string,
    import("@omnyo/plugin-sdk").PluginEventSourceDeclaration
  >;

  httpRoutes: PluginHttpRouteRecord[];
  websocketRoutes: PluginWebSocketRouteRecord[];
  rpcHandlers: Map<string, PluginRpcHandler>;
  hostWorkerExitHandlers: PluginHostWorkerExitHandler[];
  hostSignalHandlers: PluginHostSignalHandler[];
  backgroundServices: PluginBackgroundServiceRecord[];
  schedules: PluginScheduleRecord[];
  cli: { registration: PluginCliRegistrationRecord | null };
  agentTools: PluginAgentToolRecord[];
  listProviderDeclarations(): NormalizedPluginProviderDeclaration[];
  providerEnvResolvers: ReadonlyMap<string, PluginProviderEnvResolver>;
  providerEnvHealthResolvers: ReadonlyMap<
    string,
    PluginProviderEnvHealthResolver
  >;
  providerModelNoticeResolvers: ReadonlyMap<
    string,
    PluginProviderModelNoticeResolver
  >;
  agentConfigurationProvider: PluginAgentConfigurationProvider | null;
  instructionProvider: PluginInstructionProvider | null;
  mentionProviders: PluginMentionProviderRecord[];
  activate(): void;
  closeWebSockets(): void;
  invalidate(): void;
}

type PluginHostWorkerExitHandler = (event: {
  hostId: string;
}) => void | Promise<void>;

interface PluginHostSignalHandler {
  signal: string;
  payloadSchema: StandardSchemaV1;
  handler: (event: {
    hostId: string;
    payload: unknown;
  }) => void | Promise<void>;
}

type PluginInstructionProvider = (ctx: {
  threadId: string;
  projectId: string;
}) => string | null;

type PluginAgentConfigurationProvider = (
  context: PluginAgentConfigurationContext,
) => PluginAgentConfiguration;

export type PluginProviderEnvResolver = (
  context: ExperimentalPluginProviderEnvContext,
) =>
  | readonly ExperimentalPluginProviderEnvEntry[]
  | Promise<readonly ExperimentalPluginProviderEnvEntry[]>;

export type PluginProviderEnvHealthResolver = (
  context: ExperimentalPluginProviderEnvHealthContext,
) =>
  | ExperimentalPluginProviderEnvHealth
  | null
  | Promise<ExperimentalPluginProviderEnvHealth | null>;

export type PluginProviderModelNoticeResolver = (
  context: ExperimentalPluginProviderModelNoticeContext,
) =>
  | ExperimentalPluginProviderModelNotice
  | null
  | Promise<ExperimentalPluginProviderModelNotice | null>;

function withPluginThreadAttribution<
  TArgs extends ThreadForkArgs | ThreadSpawnArgs,
>(args: TArgs, pluginId: string): TArgs {
  const claimsHome =
    "experimental_pluginHome" in args && args.experimental_pluginHome === true;

  const attribution: Pick<ThreadSpawnArgs, "origin" | "originPluginId"> =
    args.pluginMetadata !== undefined || claimsHome
      ? { origin: "plugin", originPluginId: pluginId }
      : args.origin === undefined || args.origin === "plugin"
        ? { origin: "plugin", originPluginId: args.originPluginId ?? pluginId }
        : { origin: args.origin };

  return { ...args, ...attribution };
}

export function isolateInProcessPluginFetch(
  inProcessFetch: typeof fetch,
): typeof fetch {
  return (input, init) =>
    runWithoutPluginSdkCaller(() => inProcessFetch(input, init));
}

function createPluginIdentifiedSdk(args: {
  assertLive(): void;
  db: DbConnection;
  logger: ServerLogger;
  sdk: OmnyoSdk;
  baseUrl: string;
  localAuthToken?: string;
  inProcessFetch?: typeof fetch;
  callerToken: string;
  pluginId: string;
  getCaller(): PluginSdkCallerContext | undefined;
  issueSdkCaller(
    user: ExperimentalPluginRpcCallerUser,
    membershipGeneration: number | null,
    launchingThreadId: string | null,
  ): PluginRpcCallerCredential;
}): OmnyoSdk {
  const isolatedInProcessFetch =
    args.inProcessFetch === undefined
      ? undefined
      : isolateInProcessPluginFetch(args.inProcessFetch);

  const timeoutFetch = diagnosticRunningReadFetch(
    createRequestTimeoutFetch({
      timeoutMs: DEFAULT_CORE_REQUEST_TIMEOUT_MS,
      ...(isolatedInProcessFetch === undefined
        ? {}
        : { fetch: isolatedInProcessFetch }),
    }),
    () => isPerformanceDiagnosticsEnabled(args.db),
    args.logger,
  );

  const rpcFetch = createRequestTimeoutFetch({
    timeoutMs: 5 * 60_000,
    ...(isolatedInProcessFetch === undefined
      ? {}
      : { fetch: isolatedInProcessFetch }),
  });

  const identified = createNodeOmnyoSdk({
    baseUrl: args.baseUrl,
    ...(args.localAuthToken === undefined
      ? {}
      : { localAuthToken: args.localAuthToken }),
    fetch: async (input, init) => {
      args.assertLive();
      const caller = args.getCaller();

      const target = new URL(
        input instanceof Request ? input.url : String(input),
      );

      const requestFetch = /^\/api\/v1\/plugins\/[^/]+\/rpc\//u.test(
        target.pathname,
      )
        ? rpcFetch
        : timeoutFetch;

      const headers = new Headers(init?.headers);

      headers.delete("cookie");
      headers.delete("x-omnyo-gate-app-binding");
      headers.set(INBOX_CALLER_PLUGIN_HEADER, args.pluginId);
      headers.set(PLUGIN_RPC_CALLER_HEADER, args.callerToken);

      if (caller !== undefined) {
        if (caller.user === null) {
          throw new Error("Plugin SDK requires an authenticated caller");
        }

        const origin = new URL(args.baseUrl);

        if (
          target.origin !== origin.origin ||
          !["http:", "https:"].includes(origin.protocol) ||
          !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
          target.username !== "" ||
          target.password !== ""
        ) {
          throw new Error(
            "Caller-scoped SDK requires the server loopback origin",
          );
        }

        const proof = getTunnelProof(args.baseUrl);

        if (!proof)
          throw new Error("Caller-scoped SDK authentication is unavailable");

        for (const name of [...headers.keys()]) {
          if (
            name.startsWith("x-omnyo-gate-") ||
            name === LOCAL_AUTH_TOKEN_HEADER ||
            name === "authorization"
          ) {
            headers.delete(name);
          }
        }

        headers.set(TUNNEL_PROOF_HEADER, proof);
        headers.set("x-omnyo-gate-auth", "session");

        if (caller.user.role !== "owner")
          headers.set("x-omnyo-gate-user-id", caller.user.userId);
        headers.set("x-omnyo-gate-user-role", caller.user.role);

        const credential = args.issueSdkCaller(
          caller.user,
          caller.membershipGeneration,
          caller.launchingThreadId ?? null,
        );

        headers.set(PLUGIN_RPC_CALLER_HEADER, credential.token);

        try {
          const response = await requestFetch(input, {
            ...init,
            headers,
            redirect: "manual",
            signal:
              caller.signal === undefined
                ? init?.signal
                : init?.signal
                  ? AbortSignal.any([caller.signal, init.signal])
                  : caller.signal,
          });

          if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel();
            throw new Error("Caller-scoped SDK does not follow redirects");
          }

          return response;
        } finally {
          credential.revoke();
        }
      }

      if (
        args.localAuthToken !== undefined &&
        !headers.has(LOCAL_AUTH_TOKEN_HEADER)
      ) {
        headers.set(LOCAL_AUTH_TOKEN_HEADER, args.localAuthToken);
      }

      return requestFetch(input, { ...init, headers });
    },
    websocket: () => {
      throw new Error("Plugin SDK WebSocket transport is unavailable");
    },
  });

  return {
    ...identified,
    subscribe(input) {
      args.assertLive();

      if (args.getCaller() !== undefined) {
        throw new Error("Caller-scoped SDK subscriptions are unavailable");
      }

      return args.sdk.subscribe(input);
    },
    experimental_desktopBrowsers: {
      ...identified.experimental_desktopBrowsers,
      subscribe(input) {
        args.assertLive();

        if (args.getCaller() !== undefined) {
          throw new Error("Caller-scoped SDK subscriptions are unavailable");
        }

        return identified.experimental_desktopBrowsers.subscribe(input);
      },
    },
  };
}

function wrapSdkForPlugin(
  sdk: OmnyoSdk,
  pluginId: string,
  assertLive: () => void,
  forCaller: PluginSdk["forCaller"],
): PluginSdk {
  return {
    ...sdk,
    forCaller,
    plugins: {
      ...sdk.plugins,
      callRpc(args) {
        assertLive();

        return sdk.plugins.callRpc(args);
      },
    },
    threads: {
      ...sdk.threads,
      send(args) {
        return sdk.threads.send({
          ...args,
          messageSource: { kind: "plugin", pluginId },
        });
      },
      experimental_listStartMachines(args) {
        return sdk.threads.experimental_listStartMachines({
          ...args,
          pluginId,
        });
      },
      experimental_moveStart(args) {
        return sdk.threads.experimental_moveStart({
          ...args,
          initiator: { kind: "plugin", pluginId },
        });
      },
      experimental_importNative(args) {
        return sdk.threads.experimental_importNative({
          ...args,
          origin: "plugin",
          originPluginId: pluginId,
        });
      },
      queuedMessages: {
        ...sdk.threads.queuedMessages,
        create(args) {
          return sdk.threads.queuedMessages.create({
            ...args,
            messageSource: { kind: "plugin", pluginId },
          });
        },
      },
      async getPluginMetadata(
        args: Omit<ThreadPluginMetadataArgs, "pluginId"> & {
          pluginId?: string;
        },
      ) {
        return sdk.threads.getPluginMetadata({
          ...args,
          pluginId: args.pluginId ?? pluginId,
        });
      },
      async experimental_listPluginMetadata(
        args: Omit<PluginThreadMetadataListArgs, "pluginId"> & {
          pluginId?: string;
        },
      ) {
        return sdk.threads.experimental_listPluginMetadata({
          ...args,
          pluginId: args.pluginId ?? pluginId,
        });
      },
      async updatePluginMetadata(
        args: Omit<ThreadPluginMetadataUpdateArgs, "pluginId"> & {
          pluginId?: string;
        },
      ) {
        return sdk.threads.updatePluginMetadata({
          ...args,
          pluginId: args.pluginId ?? pluginId,
        });
      },
      fork(args: ThreadForkArgs) {
        return sdk.threads.fork(withPluginThreadAttribution(args, pluginId));
      },
      spawn(args: ThreadSpawnArgs) {
        return sdk.threads.spawn(withPluginThreadAttribution(args, pluginId));
      },
    },
  };
}

function createStagedRegistrations<
  TDeclaration,
  TNormalized extends { id: string },
  TBinding,
>(options: {
  validate: (declaration: TDeclaration) => TNormalized;
  bind: (id: string) => TBinding;
  isTaken?: (id: string) => boolean;
  registerLive: (
    declaration: TNormalized,
    binding: TBinding,
  ) => { dispose(): void };
  alreadyRegisteredMessage: (id: string) => string;
  assertLive: () => void;
  isActivated: () => boolean;
  disposeHooks: Array<() => void | Promise<void>>;
}): {
  register(declaration: TDeclaration): { dispose(): void };
  flush(): void;
  values(): TNormalized[];
} {
  const entries = new Map<
    string,
    {
      declaration: TNormalized;
      binding: TBinding;
      disposer: { dispose(): void } | null;
      disposed: boolean;
    }
  >();

  return {
    register(declaration) {
      options.assertLive();
      const normalized = options.validate(declaration);
      const binding = options.bind(normalized.id);

      if (entries.has(normalized.id)) {
        throw new Error(options.alreadyRegisteredMessage(normalized.id));
      }

      const entry = {
        declaration: normalized,
        binding,
        disposer: null as { dispose(): void } | null,
        disposed: false,
      };

      if (options.isActivated()) {
        entry.disposer = options.registerLive(normalized, binding);
      } else if (options.isTaken?.(normalized.id) === true) {
        throw new Error(options.alreadyRegisteredMessage(normalized.id));
      }

      entries.set(normalized.id, entry);

      const dispose = (): void => {
        if (entry.disposed) return;
        entry.disposed = true;
        entry.disposer?.dispose();

        if (entries.get(normalized.id) === entry) {
          entries.delete(normalized.id);
        }
      };

      options.disposeHooks.push(dispose);

      return { dispose };
    },
    flush() {
      for (const entry of entries.values()) {
        if (!entry.disposed && entry.disposer === null) {
          entry.disposer = options.registerLive(
            entry.declaration,
            entry.binding,
          );
        }
      }
    },
    values() {
      return [...entries.values()].map((entry) => entry.declaration);
    },
  };
}

const PLUGIN_HOST_CALL_MAX_TIMEOUT_MS = 30 * 60_000;

export function createPluginApi(options: {
  teamPoolRoute?: import("../threads/team-bot-coordinator.js").TeamBotExecution["poolRoute"];
  teamHandoffs?:
    | import("../interactions/team-handoff-port.js").TeamHandoffExecution
    | undefined;
  teamBots?:
    | ReturnType<
        typeof import("../threads/team-bot-coordinator.js").createTeamBotCoordinator
      >
    | undefined;
  botSources?: PluginApi["experimental_botSources"];
  investigations?:
    | ReturnType<
        typeof import("../threads/pr-investigation-service.js").createInvestigationService
      >
    | undefined;
  privateAsk?:
    | ReturnType<
        typeof import("../threads/private-ask.js").createPrivateAskRuntime
      >
    | undefined;
  verifiedBuild?: () => string | null;
  connectorReady?: () => boolean;
  githubApp?: import("../github-app/provider.js").GitHubAppTokenProvider;
  pluginId: string;
  logger: ServerLogger;
  db: DbConnection;
  dataDir: string;
  secrets: PluginSecretStore;
  getSdk: () => OmnyoSdk | undefined;
  getMachineEnrollments: () => MachineEnrollments;
  getAppUrl: () => string | null;
  getLoopbackBaseUrl: () => string | undefined;
  getLocalAuthToken?: () => string | undefined;
  getInProcessFetch?: () => typeof fetch | undefined;

  rpcCaller: PluginRpcCallerCredential;
  issueSdkCaller(
    user: ExperimentalPluginRpcCallerUser,
    membershipGeneration: number | null,
    launchingThreadId: string | null,
  ): PluginRpcCallerCredential;
  publishSignal: (
    channel: string,
    payload: unknown,
    options?: PluginRealtimePublishOptions,
  ) => void;
  settingsChanged: () => void;
  reportNeedsConfiguration: (message: string) => void;
  isAgentToolNameTaken: (name: string) => string | undefined;
  isEnvironmentProviderIdTaken: (id: string) => string | undefined;
  isEventSourceFamilyTaken: (family: string) => string | undefined;
  isMachineProviderIdTaken: (id: string) => string | undefined;
  reportAgentToolProblem: (message: string) => void;

  requestQueueDrain: () => void;

  declaredIconNames: ReadonlySet<string>;
  brandingIcon: string | undefined;
  requestInteraction: (
    args: Omit<NormalizedPluginInteractionRequest, "presentation"> & {
      presentation: ThreadEventItemPresentation;
      signal?: AbortSignal;
    },
  ) => Promise<PluginInteractionResult>;
  ensureSharedPortTunnel: PluginHosts["ensureSharedPortTunnel"];
  validateSharedPortDeclaration: (
    hostId: string,
    ports: readonly number[],
  ) => readonly number[];
  declareSharedPorts: PluginHosts["declareSharedPorts"];
  replaceDeclaredSharedPorts: (
    declarations: readonly {
      hostId: string;
      ports: readonly number[];
    }[],
  ) => void;
  callPluginHost: (args: {
    contract: PluginRpcContract;
    method: string;
    input: unknown;
    hostId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<unknown>;
  registerProvider: (declaration: NormalizedPluginProviderDeclaration) => {
    dispose(): void;
  };
  registerAiService: (declaration: NormalizedPluginAiService) => {
    dispose(): void;
  };
  isProviderIdTaken: (providerId: string) => boolean;
  assertProviderRegistrable: (providerId: string) => void;
}): PluginApiHandle {
  const {
    pluginId,
    logger,
    db,
    dataDir,
    secrets,
    getSdk,
    getAppUrl,
    getLoopbackBaseUrl,
    getLocalAuthToken,
    getInProcessFetch,
    rpcCaller,
    publishSignal,
    settingsChanged,
    reportNeedsConfiguration,
    isAgentToolNameTaken,
    reportAgentToolProblem,
    requestQueueDrain,
    declaredIconNames,
    brandingIcon,
    requestInteraction,
    ensureSharedPortTunnel,
    validateSharedPortDeclaration,
    declareSharedPorts,
    replaceDeclaredSharedPorts,
    callPluginHost,
    registerProvider,
    registerAiService,
    isProviderIdTaken,
    assertProviderRegistrable,
  } = options;

  let lifecyclePhase: "pending" | "active" | "invalidated" = "pending";
  let wrappedSdk: PluginSdk | undefined;
  const sdkDelegations = new Set<PluginRpcCallerCredential>();

  function issueSdkCaller(
    user: ExperimentalPluginRpcCallerUser,
    membershipGeneration: number | null,
    launchingThreadId: string | null,
  ): PluginRpcCallerCredential {
    const credential = options.issueSdkCaller(
      user,
      membershipGeneration,
      launchingThreadId,
    );

    const tracked = {
      token: credential.token,
      revoke() {
        sdkDelegations.delete(tracked);
        credential.revoke();
      },
    };

    sdkDelegations.add(tracked);

    return tracked;
  }

  function checkedCaller(
    bound?: PluginSdkCallerContext,
  ): PluginSdkCallerContext | undefined {
    const active = sdkCallerContext.getStore();

    if (bound && active !== bound)
      throw new Error("Caller-scoped SDK requires its active invocation");
    const caller = bound ?? active;

    if (caller && !activeSdkCallers.has(caller))
      throw new Error("Caller-scoped SDK invocation has ended");
    caller?.signal?.throwIfAborted();

    if (!caller || caller.user === null) return caller;

    if (caller.user.role === "owner") {
      if (caller.user.userId !== "local-owner")
        throw new Error("Invalid SDK owner identity");

      return caller;
    }

    const member = getTeamMember(db, caller.user.userId);

    if (
      !member ||
      member.role !== caller.user.role ||
      caller.membershipGeneration !== member.membershipGeneration
    ) {
      throw new Error("Caller-scoped SDK membership is no longer active");
    }

    return caller;
  }

  function makeSdk(bound?: PluginSdkCallerContext): PluginSdk {
    const sdk = getSdk();
    const baseUrl = getLoopbackBaseUrl();
    const localAuthToken = getLocalAuthToken?.();
    const inProcessFetch = getInProcessFetch?.();

    if (!sdk || baseUrl === undefined) {
      throw new Error(
        "api.sdk is not available until the server is listening — " +
          "use it inside handlers, services, or timers, not at factory load time",
      );
    }

    return wrapSdkForPlugin(
      createPluginIdentifiedSdk({
        assertLive,
        sdk,
        baseUrl,
        ...(localAuthToken === undefined ? {} : { localAuthToken }),
        ...(inProcessFetch === undefined ? {} : { inProcessFetch }),
        pluginId,
        callerToken: rpcCaller.token,
        db,
        logger,
        getCaller: () => checkedCaller(bound),
        issueSdkCaller,
      }),
      pluginId,
      assertLive,
      (user) => {
        assertLive();
        const caller = checkedCaller(bound);

        if (
          !caller?.user ||
          caller.user.userId !== user.userId ||
          caller.user.role !== user.role
        ) {
          throw new Error("forCaller requires the active authenticated caller");
        }

        return makeSdk(caller);
      },
    );
  }

  let pendingNeedsConfiguration: string | null = null;
  const pendingAgentToolProblems: string[] = [];
  const pendingSharedPorts = new Map<string, readonly number[]>();
  const disposeHooks: Array<() => void | Promise<void>> = [];
  const installHandlers: Array<() => void | Promise<void>> = [];

  const settingsRecord: PluginApiHandle["settings"] = {
    descriptors: {},
    listeners: [],
  };

  const databaseHandles: Database.Database[] = [];

  const threadEventHandlers: PluginThreadEventHandlers = {
    "experimental_thread.events": [],
    "experimental_thread.parentChanged": [],
    "experimental_thread.compacted": [],
    "experimental_thread.maintenance": [],
    "experimental_terminal.input": [],
    "experimental_host.deleted": [],
    "experimental_host.connected": [],
    "experimental_host.disconnected": [],
    "experimental_preview.changed": [],
    "experimental_environment.removed": [],
    "thread.created": [],
    "thread.active": [],
    "thread.idle": [],
    "thread.failed": [],
    "thread.archived": [],
    "thread.deleted": [],
    "interaction.pending": [],
    "message.queued": [],
    "message.dispatched": [],
    "turn.failed": [],
    "message.cancelled": [],
    "thread.unarchived": [],
  };

  const threadEventFilters = new WeakMap<object, PluginThreadEventFilter>();

  const hooks: PluginHookRecords = {
    "message.dispatch": null,
  };

  const environmentCompositions = new Map<
    string,
    NormalizedPluginEnvironmentComposition
  >();

  const environmentProviders = new Map<
    string,
    NormalizedPluginEnvironmentProvider
  >();

  const machineProviders = new Map<string, NormalizedPluginMachineProvider>();

  const serverAccessProviders = new Map<
    string,
    import("@omnyo/plugin-sdk").ServerAccessProviderDeclaration
  >();

  const eventSources = new Map<
    string,
    import("@omnyo/plugin-sdk").PluginEventSourceDeclaration
  >();

  const httpRoutes: PluginHttpRouteRecord[] = [];
  const websocketRoutes: PluginWebSocketRouteRecord[] = [];
  const rpcHandlers = new Map<string, PluginRpcHandler>();
  const hostWorkerExitHandlers: PluginHostWorkerExitHandler[] = [];
  const hostSignalHandlers: PluginHostSignalHandler[] = [];
  const backgroundServices: PluginBackgroundServiceRecord[] = [];
  const schedules: PluginScheduleRecord[] = [];

  let staleError: PluginContextStaleError | undefined;

  function stale(): PluginContextStaleError {
    staleError ??= new PluginContextStaleError(pluginId);

    return staleError;
  }

  function assertLive(): void {
    if (lifecyclePhase === "invalidated") throw stale();
  }

  function isActive(): boolean {
    return lifecyclePhase === "active";
  }

  const prefix = `[plugin:${pluginId}]`;

  function emitLog(
    level: "debug" | "info" | "warn" | "error",
    message: string,
  ): void {
    logger[level](`${prefix} ${message}`);
    appendPluginLogLine(dataDir, pluginId, level, message);
  }

  const log: PluginLogger = {
    debug: (message) => emitLog("debug", message),
    info: (message) => emitLog("info", message),
    warn: (message) => emitLog("warn", message),
    error: (message) => emitLog("error", message),
  };

  async function requestInput(
    request: Parameters<PluginUi["requestInput"]>[0],
    requestOptions?: Parameters<PluginUi["requestInput"]>[1],
  ) {
    assertLive();
    const normalized = normalizeInteractionRequest(request);
    const glyph = normalized.presentation?.icon?.glyph;

    const iconProblem =
      glyph === undefined
        ? null
        : undeclaredIconProblem(pluginId, declaredIconNames, glyph);

    if (iconProblem !== null) {
      throw new Error(`ui.requestInput presentation.icon ${iconProblem}`);
    }

    const pending = requestInteraction({
      ...normalized,
      presentation: fillPluginPresentation({
        declared: normalized.presentation,
        brandingIcon,
        label: {
          pending: `Waiting for ${normalized.title}`,
          completed: `Submitted ${normalized.title}`,
        },
      }),
      signal: requestOptions?.signal,
    });

    if (!requestOptions?.signal?.aborted) {
      detachActivePluginToolCallForUserInput();
    }

    return pending;
  }

  const kv: PluginKvStorage = {
    async get(key) {
      assertLive();
      const raw = getPluginKvValue(db, pluginId, key);

      if (raw === undefined) return undefined;

      return JSON.parse(raw);
    },
    async set(key, value) {
      assertLive();
      const json = JSON.stringify(value);

      if (json === undefined) {
        throw new Error(`kv value for "${key}" is not JSON-serializable`);
      }

      const bytes = Buffer.byteLength(json, "utf8");

      if (bytes > KV_VALUE_MAX_BYTES) {
        throw new Error(
          `kv value for "${key}" is ${bytes} bytes; the limit is ${KV_VALUE_MAX_BYTES} (256KB). ` +
            `Store large data in storage.database() instead.`,
        );
      }

      setPluginKvValue(db, pluginId, key, json);
    },
    async delete(key) {
      assertLive();
      deletePluginKvValue(db, pluginId, key);
    },
    async list(kvPrefix) {
      assertLive();

      return listPluginKvKeys(db, pluginId, kvPrefix);
    },
  };

  const experimental_secrets: PluginSecrets = {
    async get(name) {
      assertLive();
      await secrets.sealLegacyTreeOnce();

      return secrets.get(name);
    },
    async set(name, value) {
      assertLive();
      await secrets.sealLegacyTreeOnce();
      await secrets.set(name, value);
    },
    async delete(name) {
      assertLive();
      await secrets.sealLegacyTreeOnce();
      await secrets.delete(name);
    },
    async list(secretPrefix) {
      assertLive();
      await secrets.sealLegacyTreeOnce();

      return secrets.list(secretPrefix);
    },
  };

  let databaseHandle: Database.Database | undefined;
  let stopDatabaseCheckpoint: (() => void) | undefined;

  const stopCheckpointTimer = () => {
    const stop = stopDatabaseCheckpoint;
    stopDatabaseCheckpoint = undefined;
    stop?.();
  };

  const storage: PluginStorage = {
    kv,
    database() {
      assertLive();

      if (databaseHandle?.open) return databaseHandle;

      stopCheckpointTimer();

      if (databaseHandle) {
        const index = databaseHandles.indexOf(databaseHandle);

        if (index !== -1) databaseHandles.splice(index, 1);
      }

      const dir = join(dataDir, "plugins", pluginId);
      mkdirSync(dir, { recursive: true });
      const database = new Database(join(dir, "data.db"));
      database.pragma("auto_vacuum = INCREMENTAL");
      database.pragma("journal_mode = WAL");
      database.pragma("synchronous = NORMAL");
      database.pragma("cache_size = -4096");
      database.pragma("mmap_size = 16777216");
      database.pragma("wal_autocheckpoint = 0");
      database.pragma("journal_size_limit = 67108864");
      database.pragma("busy_timeout = 5000");

      const checkpointTimer = setInterval(() => {
        if (!database.open) {
          stopCheckpointTimer();

          return;
        }

        try {
          database.pragma("wal_checkpoint(PASSIVE)");
        } catch {}
      }, 30_000);

      checkpointTimer.unref?.();
      stopDatabaseCheckpoint = () => {
        clearInterval(checkpointTimer);
      };

      databaseHandle = database;
      databaseHandles.push(database);

      return database;
    },
    migrate(database, statements) {
      assertLive();
      runPluginStorageMigrations(database, statements);
    },
  };

  const settings: PluginSettings = {
    define(descriptors) {
      assertLive();

      const validated = registerSettingDescriptors(
        settingsRecord.descriptors,
        descriptors as Record<string, unknown>,
      );

      void sealLegacySecretSettings({ secrets, descriptors: validated });

      type Values = PluginSettingsValues<typeof descriptors>;

      return {
        async get() {
          assertLive();

          return (await readPluginSettingsValues({
            db,
            secrets,
            pluginId,
            descriptors: validated,
          })) as Values;
        },
        async experimental_set(values) {
          assertLive();
          const rawValues: Record<string, unknown> = {};

          for (const [key, value] of Object.entries(values)) {
            rawValues[key] = value;
          }

          const errors = validateSettingsUpdate(validated, rawValues);

          if (errors.length > 0) {
            throw new Error(errors.join("; "));
          }

          const storeArgs = {
            db,
            secrets,
            pluginId,
            descriptors: settingsRecord.descriptors,
          };

          const prev = await readPluginSettingsValues(storeArgs);
          await writePluginSettingsUpdate({ ...storeArgs, values: rawValues });
          const next = await readPluginSettingsValues(storeArgs);

          if (JSON.stringify(next) !== JSON.stringify(prev)) {
            for (const listener of settingsRecord.listeners) {
              try {
                listener(next, prev);
              } catch (error) {
                emitLog(
                  "warn",
                  `settings onChange listener failed: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }

            if (isActive()) settingsChanged();
          }

          return (await readPluginSettingsValues({
            db,
            secrets,
            pluginId,
            descriptors: validated,
          })) as Values;
        },
        onChange(listener) {
          assertLive();
          settingsRecord.listeners.push(listener as PluginSettingsListener);
        },
      };
    },
  };

  const http: PluginHttp = {
    route(method, path, handler, opts) {
      assertLive();

      const route = normalizeHttpRouteRegistration(
        method,
        path,
        handler,
        opts,
        httpRoutes,
      );

      httpRoutes.push({ ...route, handler });
    },
    experimental_websocket(path, handler, opts) {
      assertLive();

      const route = normalizeWebSocketRouteRegistration(
        path,
        handler,
        opts,
        websocketRoutes,
      );

      websocketRoutes.push({
        ...route,
        handler,
        active: true,
        sockets: new Set(),
      });
    },
  };

  const rpc: PluginRpc = {
    register(contract, handlers, options) {
      assertLive();

      for (const [name, record] of normalizeRpcRegistration(
        contract,
        handlers,
        rpcHandlers,
        options,
      )) {
        rpcHandlers.set(name, record);
      }
    },
  };

  const realtime: PluginRealtime = {
    publish(channel, payload, options) {
      assertLive();
      publishSignal(
        channel,
        normalizeRealtimePayload(channel, payload),
        options,
      );
    },
  };

  const background: PluginBackground = {
    service(name, service) {
      assertLive();
      backgroundServices.push(
        validateBackgroundServiceRegistration(
          name,
          service,
          backgroundServices,
        ),
      );
    },
    schedule(name, cron, fn) {
      assertLive();
      schedules.push(
        validateScheduleRegistration(
          name,
          cron,
          fn,
          schedules,
          (expression) => {
            CronExpressionParser.parse(expression);
          },
        ),
      );
    },
  };

  const agentTools: PluginAgentToolRecord[] = [];

  const providerRegistrations = createStagedRegistrations({
    validate: (declaration: PluginProviderDeclaration) => {
      const normalized = validatePluginProviderDeclaration(declaration);

      const problem =
        normalized.icon === undefined
          ? null
          : undeclaredIconProblem(pluginId, declaredIconNames, normalized.icon);

      if (problem !== null) {
        throw new Error(providerIconRefusalMessage(normalized.id, problem));
      }

      return normalized;
    },
    bind: assertProviderRegistrable,
    isTaken: isProviderIdTaken,
    registerLive: registerProvider,
    alreadyRegisteredMessage: providerAlreadyRegisteredMessage,
    assertLive,
    isActivated: isActive,
    disposeHooks,
  });

  const providerEnvResolvers = new Map<string, PluginProviderEnvResolver>();

  const providerEnvHealthResolvers = new Map<
    string,
    PluginProviderEnvHealthResolver
  >();

  const providerModelNoticeResolvers = new Map<
    string,
    PluginProviderModelNoticeResolver
  >();

  let agentConfigurationProvider: PluginAgentConfigurationProvider | null =
    null;

  let instructionProvider: PluginInstructionProvider | null = null;

  const agents: PluginAgents = {
    configure(provider) {
      assertLive();

      if (agentConfigurationProvider !== null) {
        throw new Error("agent configuration is already registered");
      }

      if (typeof provider !== "function") {
        throw new Error(
          "configure requires a provider function (context) => ({ tools, skills, instructions? })",
        );
      }

      agentConfigurationProvider = provider;
    },
    contributeInstructions(provider) {
      assertLive();

      if (instructionProvider !== null) {
        throw new Error("agent instructions are already registered");
      }

      if (typeof provider !== "function") {
        throw new Error(
          "contributeInstructions requires a provider function (ctx) => string | null",
        );
      }

      instructionProvider = provider;
    },
    registerTool(tool: {
      name: string;
      description: string;
      instructions?: string;
      presentation?: PluginRowPresentation;
      parameters: unknown;
      execute(
        params: never,
        ctx: PluginAgentToolContext,
      ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    }) {
      assertLive();

      const record = normalizeAgentToolRegistration({
        pluginId,
        declaredIconNames,
        tool,
      });

      const owner = isAgentToolNameTaken(record.name);

      if (owner !== undefined) {
        const problem = `tool "${record.name}" is already registered by plugin "${owner}" — not registered`;

        if (isActive()) reportAgentToolProblem(problem);
        else pendingAgentToolProblems.push(problem);

        return;
      }

      if (agentTools.some((existing) => existing.name === record.name)) {
        throw new Error(`tool "${record.name}" is already registered`);
      }

      agentTools.push(record);
    },
  };

  const mentionProviders: PluginMentionProviderRecord[] = [];

  const ui: PluginUi = {
    requestInput,
    registerMentionProvider(provider) {
      assertLive();

      const record = normalizeMentionProviderRegistration(
        provider,
        mentionProviders,
      );

      mentionProviders.push({
        ...record,
        search: createBoundedMentionSearch(record.search),
      });
    },
  };

  const cliRecord: PluginApiHandle["cli"] = { registration: null };

  const cli: PluginCli = {
    register(registration) {
      assertLive();
      cliRecord.registration = normalizeCliRegistration(
        registration,
        cliRecord.registration !== null,
      );
    },
  };

  const status: PluginStatusApi = {
    needsConfiguration(message) {
      assertLive();

      const normalized =
        typeof message === "string" && message.length > 0
          ? message
          : "needs configuration";

      if (isActive()) reportNeedsConfiguration(normalized);
      else pendingNeedsConfiguration = normalized;
    },
  };

  const githubApp = options.githubApp;

  const server: PluginServerApi = {
    ...(githubApp && {
      experimental_githubApp: {
        ...(githubApp.events && {
          events: async (
            cursor: import("@omnyo/server-contract").GitHubWakeCursor | null,
          ) => {
            assertLive();
            const page = await githubApp.events!(cursor);
            assertLive();

            return page;
          },
        }),
        status: () => {
          assertLive();

          return githubApp.status();
        },
        issue: async (
          request: import("@omnyo/server-contract").GitHubAppTokenRequest,
        ) => {
          assertLive();
          const grant = await githubApp.issue(request);
          assertLive();

          return grant;
        },
      },
    }),
    get experimental_appUrl(): string | null {
      assertLive();

      return getAppUrl();
    },
    get loopbackBaseUrl(): string {
      assertLive();
      const baseUrl = getLoopbackBaseUrl();

      if (baseUrl === undefined) {
        throw new Error(
          "api.server.loopbackBaseUrl is not available until the server is listening — " +
            "use it inside handlers, services, or timers, not at factory load time",
        );
      }

      return baseUrl;
    },
    get experimental_dataDir(): string {
      assertLive();

      return dataDir;
    },
  };

  const hosts: PluginHosts = {
    experimental_client({ contract, experimental_signals }) {
      assertLive();

      return {
        async call(method, input, callOptions) {
          assertLive();

          if (!isActive()) {
            throw new Error(
              "host plugin calls are unavailable during factory registration; call from a handler, service, or timer",
            );
          }

          if (typeof method !== "string" || contract[method] === undefined) {
            throw new Error(`unknown host rpc method "${String(method)}"`);
          }

          if (
            typeof callOptions !== "object" ||
            callOptions === null ||
            typeof callOptions.hostId !== "string" ||
            callOptions.hostId.length === 0
          ) {
            throw new Error(`host rpc method "${method}" requires a host id`);
          }

          const caller = checkedCaller();

          if (
            caller !== undefined &&
            (caller.user === null ||
              getHost(db, callOptions.hostId)?.ownerUserId !==
                caller.user.userId)
          ) {
            throw new Error(
              "Plugin host RPC requires the authenticated host owner",
            );
          }

          return callPluginHost({
            contract,
            method,
            input,
            hostId: callOptions.hostId,
            ...(callOptions.signal === undefined
              ? {}
              : { signal: callOptions.signal }),
            ...(callOptions.timeoutMs === undefined
              ? {}
              : {
                  timeoutMs: Math.min(
                    Math.max(1_000, Math.floor(callOptions.timeoutMs)),
                    PLUGIN_HOST_CALL_MAX_TIMEOUT_MS,
                  ),
                }),
          });
        },
        experimental_onWorkerExit(handler) {
          assertLive();

          if (typeof handler !== "function") {
            throw new Error("host worker exit subscription requires a handler");
          }

          hostWorkerExitHandlers.push(handler);
          let subscribed = true;

          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostWorkerExitHandlers.indexOf(handler);

            if (index >= 0) hostWorkerExitHandlers.splice(index, 1);
          };
        },
        experimental_onSignal(signal, handler) {
          assertLive();
          const descriptor = experimental_signals?.[signal];

          if (
            typeof signal !== "string" ||
            signal.length === 0 ||
            typeof descriptor !== "object" ||
            descriptor === null ||
            !isStandardSchema(descriptor.payload)
          ) {
            throw new Error(`unknown host signal "${String(signal)}"`);
          }

          if (typeof handler !== "function") {
            throw new Error("host signal subscription requires a handler");
          }

          const record: PluginHostSignalHandler = {
            signal,
            payloadSchema: descriptor.payload,
            handler,
          };

          hostSignalHandlers.push(record);
          let subscribed = true;

          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostSignalHandlers.indexOf(record);

            if (index >= 0) hostSignalHandlers.splice(index, 1);
          };
        },
      };
    },
    ensureSharedPortTunnel(hostId) {
      assertLive();

      return ensureSharedPortTunnel(hostId);
    },
    declareSharedPorts(hostId, ports) {
      assertLive();

      if (isActive()) declareSharedPorts(hostId, ports);
      else {
        pendingSharedPorts.set(
          hostId,
          validateSharedPortDeclaration(hostId, ports),
        );
      }
    },
  };

  const events: PluginEvents = {
    on(event, handler, options) {
      assertLive();
      const handlers = threadEventHandlers[event];

      if (handlers === undefined) {
        throw new Error(
          `unknown event "${String(event)}" — supported events: ${Object.keys(
            threadEventHandlers,
          ).join(", ")}`,
        );
      }

      if (options === undefined) {
        handlers.push(handler);
      } else {
        if (event !== "experimental_thread.events") {
          throw new Error(
            "Event type filters require experimental_thread.events",
          );
        }

        const subscription: typeof handler = (payload) => handler(payload);
        threadEventFilters.set(
          subscription,
          createThreadEventFilter(options.experimental_eventTypes),
        );
        handlers.push(subscription);
      }
    },
  };

  const experimental_hooks: PluginHooks = {
    on(hook, handler) {
      registerPluginHook(hooks, assertLive, hook, handler);
    },
    async recheck(hook) {
      assertLive();

      void hook;

      requestQueueDrain();
    },
  };

  const providers: PluginProviders = {
    register: providerRegistrations.register,
    experimental_contributeEnv(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment contribution",
        providerId,
        resolve,
        providerEnvResolvers,
      );
      providerEnvResolvers.set(providerId, resolve);
    },
    experimental_contributeEnvHealth(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment health contribution",
        providerId,
        resolve,
        providerEnvHealthResolvers,
      );
      providerEnvHealthResolvers.set(providerId, resolve);
    },
    experimental_contributeModelNotice(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider model notice contribution",
        providerId,
        resolve,
        providerModelNoticeResolvers,
      );
      providerModelNoticeResolvers.set(providerId, resolve);
    },
  };

  const experimental_environments: PluginEnvironments = {
    register(
      declaration:
        | import("@omnyo/plugin-sdk").PluginEnvironmentProviderDeclaration
        | NormalizedPluginEnvironmentComposition,
    ) {
      assertLive();

      if ("machineProviderId" in declaration) {
        const composition = environmentCompositionSchema.parse(declaration);

        const problem =
          composition.icon === null
            ? null
            : undeclaredIconProblem(
                pluginId,
                declaredIconNames,
                composition.icon,
              );

        if (problem !== null)
          throw new Error(providerIconRefusalMessage(composition.id, problem));
        const owner = options.isEnvironmentProviderIdTaken(composition.id);

        if (owner !== undefined)
          throw new Error(
            `environment provider "${composition.id}" is already registered by plugin "${owner}"`,
          );

        if (environmentProviders.has(composition.id))
          throw new Error(
            "Environment ID is already registered as a concrete provider",
          );
        environmentCompositions.set(composition.id, composition);

        return;
      }

      if (environmentCompositions.has(declaration.id))
        throw new Error(
          "Environment ID is already registered as a composition",
        );

      const provider =
        validatePluginEnvironmentProviderDeclaration(declaration);

      const problem =
        provider.icon === null
          ? null
          : undeclaredIconProblem(pluginId, declaredIconNames, provider.icon);

      if (problem !== null)
        throw new Error(providerIconRefusalMessage(provider.id, problem));
      const owner = options.isEnvironmentProviderIdTaken(provider.id);

      if (owner !== undefined) {
        throw new Error(
          `environment provider "${provider.id}" is already registered by plugin "${owner}"`,
        );
      }

      environmentProviders.set(provider.id, provider);
    },
    async recheck() {
      assertLive();
      requestEnvironmentProviderRecheck(options.pluginId);
    },
  };

  const experimental_eventSources: import("@omnyo/plugin-sdk").PluginEventSources =
    {
      register(source) {
        assertLive();
        validateEventSourceDeclaration(source);

        const owner = eventSources.has(source.family)
          ? pluginId
          : options.isEventSourceFamilyTaken(source.family);

        if (owner !== undefined)
          throw new Error(
            `event source "${source.family}" is already registered by plugin "${owner}"`,
          );

        eventSources.set(source.family, source);
      },
    };

  const experimental_serverAccess: import("@omnyo/plugin-sdk").PluginServerAccess =
    {
      register(declaration) {
        assertLive();
        validateServerAccessProviderDeclaration(declaration);

        if (
          serverAccessProviders.has(declaration.id) ||
          listServerAccessProviders().some(
            (entry) =>
              entry.provider.id === declaration.id &&
              entry.pluginId !== pluginId,
          )
        ) {
          throw new Error(
            `Server access provider "${declaration.id}" is already registered`,
          );
        }

        serverAccessProviders.set(declaration.id, declaration);
      },
      recheck() {
        assertLive();
        requestServerAccessRecheck(options.pluginId);
      },
    };

  const enrollmentApi: MachineEnrollments = {
    clearPending(key) {
      assertLive();
      options.getMachineEnrollments().clearPending(key);
    },
    prepare(request) {
      assertLive();

      return options.getMachineEnrollments().prepare(request);
    },
    waitForConnection(request) {
      assertLive();

      return options.getMachineEnrollments().waitForConnection(request);
    },
  };

  const experimental_machines: PluginMachines = {
    ...createMachineBootstrapApi(enrollmentApi),
    async getResource(hostId) {
      assertLive();

      return getHost(db, hostId)?.resource ?? null;
    },
    register(declaration) {
      assertLive();
      const provider = validatePluginMachineProviderDeclaration(declaration);

      const problem = undeclaredIconProblem(
        pluginId,
        declaredIconNames,
        provider.icon,
      );

      if (problem !== null) {
        throw new Error(providerIconRefusalMessage(provider.id, problem));
      }

      const owner = options.isMachineProviderIdTaken(provider.id);

      if (owner !== undefined) {
        throw new Error(
          `machine provider "${provider.id}" is already registered by plugin "${owner}"`,
        );
      }

      machineProviders.set(provider.id, provider);
    },
  };

  const aiServiceRegistrations = createStagedRegistrations({
    validate: validatePluginAiServiceDeclaration,
    bind: () => null,
    registerLive: (declaration) => registerAiService(declaration),
    alreadyRegisteredMessage: aiServiceAlreadyRegisteredMessage,
    assertLive,
    isActivated: isActive,
    disposeHooks,
  });

  const experimental_aiServices: PluginAiServices = {
    register: aiServiceRegistrations.register,
  };

  function verifiedRegistration(expected: string) {
    assertLive();
    const current = getInstalledPlugin(db, pluginId);
    const build = options.verifiedBuild?.();

    if (
      !isActive() ||
      !build ||
      !current?.enabled ||
      pluginId !== expected ||
      current.sourceKind !== "builtin" ||
      !current.sourceBuiltinName ||
      current.source !== builtinPluginSource(current.sourceBuiltinName) ||
      (current.provenance !== "builtin" &&
        !(
          current.provenance === "catalog" &&
          current.catalogMarketplaceName === BUNDLED_MARKETPLACE_NAME &&
          current.catalogEntryId === current.sourceBuiltinName
        ))
    )
      throw new ApiError(
        403,
        "bot_policy_hold",
        "Verified plugin and caller required",
      );

    if (current.activeArtifactId !== null) {
      const artifact = getPluginArtifact(db, current.activeArtifactId);

      if (
        artifact?.pluginId !== pluginId ||
        artifact.sourceKind !== "builtin" ||
        artifact.validationResult !== "valid" ||
        !artifact.contentHash
      )
        throw new ApiError(
          403,
          "bot_policy_hold",
          "Plugin build could not be verified",
        );
    }

    return { current, build };
  }

  let botOwnerBound = false;

  function verifiedTeamBuild() {
    return isActive() && options.verifiedBuild?.()
      ? verifiedRegistration(pluginId).build
      : null;
  }

  function verifiedCaller(expected: string) {
    const { current, build } = verifiedRegistration(expected);
    const caller = checkedCaller();

    if (!caller?.user)
      throw new ApiError(403, "bot_policy_hold", "Verified caller required");

    return {
      userId: caller.user.userId,
      actor: JSON.stringify([
        pluginId,
        caller.user.userId,
        current.activeArtifactId,
        current.installedAt,
        build,
        caller.membershipGeneration,
      ]),
    };
  }

  const botLedger = new BotLedger(db, () => ({
    kind: "held",
    reason: "Protected execution unavailable",
  }));

  const { botSources } = options;
  let activateInvestigation: (() => void) | undefined;
  let activateWork: (() => void) | undefined;
  let activateAutomations: (() => void) | undefined;

  const api: PluginApi = {
    ...(options.investigations &&
      ["automations", "tasks", "workspace-github"].includes(pluginId) && {
        experimental_investigations: options.investigations.bind(
          pluginId,
          () => api,
          () => verifiedRegistration(pluginId),
          () => verifiedCaller(pluginId),
          (activate) => {
            assertLive();

            if (isActive() || activateInvestigation)
              throw new Error(
                "Register investigations once during initialization.",
              );
            activateInvestigation = activate;
          },
        ),
      }),
    ...(botSources && {
      experimental_botSources: {
        ...(botSources.registerLunaSource && {
          registerLunaSource(read) {
            assertLive();

            if (isActive())
              throw new Error("Register Luna sources during setup.");
            botSources.registerLunaSource!(read);
          },
        }),
        ...(botSources.luna && {
          luna: {
            workspace: botSources.luna.workspace,
            inspect(project, source, ctx) {
              const caller = checkedCaller();

              if (
                caller?.surface !== "app" ||
                caller.user?.role !== "owner" ||
                caller.signal !== ctx.experimental_signal ||
                caller.user.userId !== ctx.experimental_callerUser?.userId ||
                !options.verifiedBuild?.()
              )
                return null;

              return botSources.luna!.inspect(project, source, ctx);
            },
          },
        }),
        ...(botSources.maintenanceMemory && {
          maintenanceMemory: botSources.maintenanceMemory,
        }),
        ...(botSources.workers && { workers: botSources.workers }),
        ...(botSources.suggestions && { suggestions: botSources.suggestions }),
        ...(botSources.evidence && { evidence: botSources.evidence }),
        ...(botSources.registerWorkProfiles && {
          registerWorkProfiles(read) {
            assertLive();

            if (isActive())
              throw new Error("Work profiles must register during setup.");
            botSources.registerWorkProfiles!(read);
          },
        }),
        ...(botSources.registerWorkFindings && {
          registerWorkFindings(issuer) {
            assertLive();

            if (isActive())
              throw new Error("Work findings must register during setup.");
            botSources.registerWorkFindings!(issuer);
          },
        }),
        ...(botSources.workPublication && {
          workPublication: botSources.workPublication,
        }),
        registerPrivatePool(pool) {
          assertLive();

          if (isActive() || !botSources.registerPrivatePool)
            throw new Error(
              "Register the private account owner during initialization.",
            );
          botSources.registerPrivatePool(pool);
        },
        registerGrantVerifier(verify) {
          assertLive();

          if (isActive() || !botSources.registerGrantVerifier)
            throw new Error(
              "Register the bot grant owner during initialization.",
            );
          botSources.registerGrantVerifier(verify);
        },
        ...(botSources.githubWatch && {
          githubWatch: {
            grants(principal, repo, number, operation) {
              assertLive();

              return isActive()
                ? botSources.githubWatch!.grants(
                    principal,
                    repo,
                    number,
                    operation,
                  )
                : [];
            },
            current(grant) {
              assertLive();

              return isActive() && botSources.githubWatch!.current(grant);
            },
          },
        }),
        ...(botSources.learningRegistration && {
          learningRegistration() {
            verifiedRegistration("automations");

            return botSources.learningRegistration!();
          },
        }),
        ...(botSources.knowledge && {
          knowledge: {
            ready: () => isActive() && botSources.knowledge!.ready(),
            assignments(workspaceId, principalId, assignmentId) {
              verifiedRegistration("memory");

              return botSources.knowledge!.assignments(
                workspaceId,
                principalId,
                assignmentId,
              );
            },
            protectedThread(id) {
              verifiedRegistration("memory");

              return botSources.knowledge!.protectedThread(id);
            },
            request(id) {
              verifiedRegistration("memory");

              return botSources.knowledge!.request(id);
            },
            privateCheck(key) {
              verifiedRegistration("memory");

              return botSources.knowledge!.privateCheck?.(key) ?? null;
            },
            registerReflection(owner) {
              assertLive();

              if (
                isActive() ||
                pluginId !== "memory" ||
                !botSources.knowledge!.registerReflection
              )
                throw new Error("Register Memory during initialization.");
              botSources.knowledge!.registerReflection(owner);
            },
            registerPrivateRecall(...handlers) {
              assertLive();

              if (isActive() || pluginId !== "memory")
                throw new Error("Register Memory during initialization.");
              botSources.knowledge!.registerPrivateRecall(...handlers);
            },
            readerOwner(call) {
              verifiedRegistration("memory");

              return botSources.knowledge!.readerOwner(call);
            },
            selection(owner, projectId, span) {
              verifiedRegistration("memory");

              return (
                botSources.knowledge!.selection?.(owner, projectId, span) ??
                null
              );
            },
          },
        }),
        registerReader(reader, watch, knowledge) {
          assertLive();

          if (isActive())
            throw new Error(
              "Register the bot read owner during initialization.",
            );
          botSources.registerReader(reader, watch, knowledge);
        },
        read(request) {
          assertLive();

          if (!isActive())
            throw new Error("Bot reads require an active plugin.");

          return botSources.read(request);
        },
        checkScope(scope) {
          assertLive();

          return isActive() ? botSources.checkScope(scope) : "host-unavailable";
        },
        activeGrantSession(principalId, sessionId) {
          assertLive();

          return (
            isActive() && botSources.activeGrantSession(principalId, sessionId)
          );
        },
        register(adapter) {
          assertLive();

          if (isActive())
            throw new Error("Register bot sources during initialization.");
          botSources.register(adapter);
        },
        inspect(id, minimumVersion) {
          assertLive();

          if (!isActive())
            throw new Error("Bot sources require an active plugin.");

          return botSources.inspect(id, minimumVersion);
        },
      },
    }),
    ...(pluginId === "account-pool"
      ? {
          experimental_botRoute(sessionId: string) {
            assertLive();

            const route =
              options.teamPoolRoute?.(sessionId) ??
              options.privateAsk?.route(sessionId) ??
              botLedger.poolRoute(sessionId);

            if (route) verifiedRegistration("account-pool");

            return route;
          },
        }
      : {}),
    ...(pluginId === "automations"
      ? {
          experimental_agentAutomations: {
            createRequestId: createClientTurnRequestId,
            spawnRequestId(threadId) {
              assertLive();

              if (!isActive() || !options.verifiedBuild?.()) return null;

              if (getThread(db, threadId)?.originPluginId !== "automations")
                return null;

              return (
                getSingleThreadSpawnRequest(db, threadId)?.requestId ?? null
              );
            },
            register(reader) {
              assertLive();

              if (isActive() || activateAutomations)
                throw new Error(
                  "Register automation identities once during initialization.",
                );
              activateAutomations = () => {
                disposeHooks.push(
                  bindAgentAutomations(db, () =>
                    isActive() &&
                    options.verifiedBuild?.() &&
                    verifiedRegistration("automations").current
                      .sourceBuiltinName === "automations"
                      ? reader
                      : null,
                  ),
                );
              };
            },
          },
          experimental_botRuns: {
            list(projectId: string | null) {
              if (checkedCaller()?.user?.role !== "owner") return [];

              return botLedger.status(
                verifiedCaller("automations").actor,
                projectId,
              );
            },
            pause(requestId: string) {
              if (checkedCaller()?.user?.role !== "owner")
                throw new ApiError(
                  403,
                  "bot_policy_hold",
                  "Open Bots to pause a run",
                );
              botLedger.pause(
                requestId,
                (id) => {
                  if (options.privateAsk?.stop(id)) return;
                  throw new ApiError(
                    409,
                    "bot_policy_hold",
                    "Stop requested. The host has not confirmed it.",
                  );
                },
                verifiedCaller("automations").actor,
              );
            },
          },
          experimental_botSubmissions:
            options.privateAsk?.bind(
              () => {
                const active = checkedCaller();

                if (active?.surface !== "app" || active.user?.role !== "owner")
                  throw new Error("Open private Ask from the owner app.");

                return verifiedCaller("automations");
              },
              undefined,
              (userId, sessionId) => {
                const { current, build } = verifiedRegistration("automations");

                if (!botSources?.activeGrantSession(userId, sessionId))
                  throw new Error("Review the original schedule grant.");

                return {
                  userId,
                  actor: JSON.stringify([
                    pluginId,
                    userId,
                    current.activeArtifactId,
                    current.installedAt,
                    build,
                    "schedule",
                    sessionId,
                  ]),
                };
              },
            ) ??
            closedBotSubmissions(
              botLedger,
              () => verifiedCaller("automations").actor,
            ),
        }
      : {}),
    ...(pluginId === "omnyo--chat-importer"
      ? {
          experimental_nativeExclusions(hostId: string) {
            const { userId } = verifiedCaller("omnyo--chat-importer");

            if (getHost(db, hostId)?.ownerUserId !== userId)
              throw new ApiError(
                403,
                "host_execution_forbidden",
                "Host owner required",
              );

            return [...nativeSessionExclusions(db, hostId, userId)];
          },
        }
      : {}),
    pluginId,
    experimental_connectorReady: () =>
      isActive() && options.connectorReady?.() === true,
    log,
    experimental_reportError(error, report) {
      assertLive();
      const valid = validatePluginErrorReport(error, report);
      captureProcessError(valid.error, {
        level: "error",
        stage: "plugin",
        ...(valid.experimental_diagnostic === undefined
          ? {}
          : {
              diagnostic: {
                operation: "plugin" as const,
                dependency: "plugin" as const,
                ...valid.experimental_diagnostic,
              },
            }),
        tags: {
          plugin: pluginId,
          operation: valid.operation,
          code: valid.code,
        },
        fingerprint: ["plugin", pluginId, valid.operation, valid.code],
      });
    },
    settings,
    storage,
    http,
    rpc,
    realtime,
    background,
    cli,
    agents,
    providers,
    ui,
    events,
    experimental_hooks,
    experimental_environments,
    experimental_machines,
    experimental_serverAccess,
    experimental_eventSources,
    experimental_secrets,
    status,
    server,
    hosts,
    experimental_team: {
      ...(options.teamBots &&
        pluginId === "memory" && {
          registerBotMemory(facts: import("@omnyo/plugin-sdk").TeamFacts) {
            assertLive();

            if (isActive() || botOwnerBound)
              throw new Error("Invalid Team memory owner.");
            botOwnerBound = true;

            return options.teamBots!.registerMemory(verifiedTeamBuild, facts);
          },
        }),
      ...(options.teamBots &&
        pluginId === "team-chat" && {
          bots: options.teamBots.forChat(verifiedTeamBuild),
        }),
      ...(options.teamBots &&
        pluginId === "automations" && {
          ...(options.teamHandoffs && {
            protectedHandoffs: createTeamHandoffPort(
              db,
              options.teamHandoffs,
              options.teamBots.handoffPeer,
              verifiedTeamBuild,
            ),
          }),
          registerBotOwner(owner: import("@omnyo/plugin-sdk").TeamBotOwner) {
            assertLive();

            if (isActive() || botOwnerBound)
              throw new Error("Invalid Team Chat grant owner.");
            botOwnerBound = true;

            return options.teamBots!.register(verifiedTeamBuild, owner);
          },
        }),
      ...(botSources?.workPublication && pluginId === "tasks"
        ? {
            workAssignments: workAssignmentCore(
              options.db,
              () => {
                assertLive();

                if (isActive()) verifiedRegistration("tasks");
              },
              (run) => {
                assertLive();

                if (isActive() || activateWork)
                  throw new Error("Register Work during setup.");
                activateWork = run;
              },
            ),
          }
        : {}),
      threadKind(threadId) {
        assertLive();
        const thread = getThread(options.db, threadId);

        if (!thread || thread.deletedAt !== null) return null;

        return isPrivateBotThread(options.db, threadId)
          ? "protected"
          : "ordinary";
      },
      listMembers() {
        assertLive();

        return listTeamMembers(options.db).map((row) => ({
          userId: row.userId,
          membershipGeneration: row.membershipGeneration,
          role: row.role,
          displayName: row.displayName,
          handle: row.handle,
          avatarUrl: row.avatarUrl,
          githubLogin: row.githubLogin,
        }));
      },
      getThreadOwnerUserId(threadId) {
        assertLive();

        const thread = getThread(options.db, threadId);

        if (thread?.protectionDigest || thread?.protectionScopeJson) {
          if (
            pluginId !== "account-pool" ||
            options.privateAsk?.route(threadId)?.kind !== "included"
          )
            return null;
          verifiedRegistration("account-pool");
        }

        return thread?.ownerUserId ?? null;
      },
    },
    experimental_aiServices,
    get sdk(): PluginSdk {
      assertLive();
      const caller = sdkCallerContext.getStore();

      if (caller !== undefined) return makeSdk(checkedCaller(caller));
      wrappedSdk ??= makeSdk();

      return wrappedSdk;
    },
    onDispose(hook) {
      assertLive();
      disposeHooks.push(hook);
    },
    onInstall(handler) {
      assertLive();

      if (typeof handler !== "function") {
        throw new Error("onInstall expects a function");
      }

      installHandlers.push(handler);
    },
  };

  return {
    api,
    ...(options.teamBots &&
      pluginId === "automations" &&
      options.teamHandoffs && {
        handoffPolicy: teamHandoffPolicy(
          options.teamHandoffs,
          options.teamBots.handoffPeer,
          verifiedTeamBuild,
        ),
      }),
    disposeHooks,
    installHandlers,
    settings: settingsRecord,
    databaseHandles,
    threadEventHandlers,
    threadEventFilters,
    hooks,
    environmentCompositions,
    environmentProviders,
    machineProviders,
    serverAccessProviders,
    eventSources,
    httpRoutes,
    websocketRoutes,
    rpcHandlers,
    hostWorkerExitHandlers,
    hostSignalHandlers,
    backgroundServices,
    schedules,
    cli: cliRecord,
    agentTools,
    listProviderDeclarations: providerRegistrations.values,
    providerEnvResolvers,
    providerEnvHealthResolvers,
    providerModelNoticeResolvers,
    get agentConfigurationProvider() {
      return agentConfigurationProvider;
    },
    get instructionProvider() {
      return instructionProvider;
    },
    mentionProviders,
    activate() {
      assertLive();

      if (lifecyclePhase === "active") return;
      replaceDeclaredSharedPorts(
        [...pendingSharedPorts].map(([hostId, ports]) => ({ hostId, ports })),
      );
      providerRegistrations.flush();
      aiServiceRegistrations.flush();
      lifecyclePhase = "active";
      activateAutomations?.();
      activateWork?.();
      activateInvestigation?.();

      const cliWarning = cliRecord.registration
        ? pluginCliCollisionWarning(pluginId, cliRecord.registration.name)
        : null;

      if (cliWarning) emitLog("warn", cliWarning);
      pendingSharedPorts.clear();

      for (const problem of pendingAgentToolProblems) {
        reportAgentToolProblem(problem);
      }

      pendingAgentToolProblems.length = 0;

      if (pendingNeedsConfiguration !== null) {
        reportNeedsConfiguration(pendingNeedsConfiguration);
        pendingNeedsConfiguration = null;
      }
    },
    closeWebSockets() {
      for (const route of websocketRoutes) {
        route.active = false;

        for (const socket of route.sockets) {
          try {
            socket.close(1012, "Plugin reloaded or disabled");
          } catch (error) {
            emitLog(
              "warn",
              `websocket ${route.path} close failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    },
    invalidate() {
      lifecyclePhase = "invalidated";
      stopCheckpointTimer();
      pendingNeedsConfiguration = null;
      pendingAgentToolProblems.length = 0;
      pendingSharedPorts.clear();
      rpcCaller.revoke();

      for (const delegation of sdkDelegations) delegation.revoke();
    },
  };
}
