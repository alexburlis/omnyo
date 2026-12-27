import type { EnvironmentRemoval } from "@omnyo/domain";
import type { PluginThreadEventPayloads } from "@omnyo/plugin-sdk";
import type { MachineEnrollmentService } from "../machines/machine-services.js";
import type { AiServiceRegistry } from "../ai/ai-service-registry.js";
import type { DbConnection, HostRow, InstalledPluginRow } from "@omnyo/db";
import type { SecretVault } from "../secret-storage/index.js";
import type {
  DynamicTool,
  PendingInteraction,
  Thread,
  ThreadQueuedMessage,
} from "@omnyo/domain";
import type {
  HostDaemonConnectTunnelIdentity,
  HostDaemonContributedEnvEntry,
} from "@omnyo/host-daemon-contract";
import type {
  InstalledPlugin,
  PluginApplyUpdateResult,
  PluginRuntimeStatus,
} from "@omnyo/server-contract";
import type { SafeModeActivationRefusalArgs } from "./plugin-runtime.js";
import type { createPluginActivation } from "./plugin-activation.js";
import type { createPluginRegistration } from "./plugin-registration.js";
import type { createManagedPluginArtifacts } from "./managed-plugin-artifacts.js";
import type { ServerLogger } from "../../types.js";
import type { TelemetryService } from "../system/telemetry.js";
import type { NotificationHub } from "../../ws/hub.js";
import type { BundledPluginRegistration } from "./builtin-registry.js";
import type { PluginManifest } from "./manifest.js";
import type {
  PluginApiHandle,
  PluginBackgroundServiceRecord,
  PluginMentionTrigger,
} from "./plugin-api.js";
import type { HostSharedPortCoordinator } from "../../ws/host-shared-ports.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import type { PluginHostArtifactRegistry } from "./plugin-host-artifact-registry.js";

export type PluginServiceState = "running" | "backoff" | "stopped";

export type ServiceRuntimePhase =
  | { kind: "stopped" }
  | {
      kind: "running";
      controller: AbortController;
      current: Promise<void>;
      startedAt: number;
    }
  | {
      kind: "backoff";
      timer: NodeJS.Timeout;
    }
  | {
      kind: "disposed";
      stopping: Promise<void> | null;
    };

export interface ServiceRuntime {
  record: PluginBackgroundServiceRecord;
  phase: ServiceRuntimePhase;
  consecutiveCrashes: number;
}

export function servicePublicState(
  service: ServiceRuntime,
): PluginServiceState {
  return service.phase.kind === "disposed" ? "stopped" : service.phase.kind;
}

export interface LoadedPlugin {
  pluginId: string;
  manifest: PluginManifest;
  handle: PluginApiHandle;
  services: ServiceRuntime[];
  moduleRootUrls: Set<string>;
  hostArtifact: PluginHostArtifactSnapshot | null;
  stopping: AbortController;
  released: AbortController;
  invocations: Set<Promise<void>>;
}

export interface PluginHostArtifactSnapshot {
  path: string;
  byteLength: number;
  digest: string;
  generation: string;
}

export interface PluginServiceDeps {
  botWorkspace?: () => string;
  teamBotExecution?: import("../threads/team-bot-coordinator.js").TeamBotExecution;
  privateAskDeps?: import("../../types.js").LoggedPendingInteractionWorkSessionDeps &
    Pick<import("../../types.js").AppDeps, "workerQuestions">;
  githubApp?: import("../github-app/provider.js").GitHubAppIntegration;
  machineEnrollments?: MachineEnrollmentService;
  db: DbConnection;
  sharedPorts?: Pick<
    HostSharedPortCoordinator,
    | "declareSharedPorts"
    | "validateSharedPortDeclaration"
    | "replaceDeclarationsForOwner"
    | "clearDeclarationsForOwner"
  >;
  ensureSharedPortTunnel?: (
    hostId: string,
  ) => Promise<HostDaemonConnectTunnelIdentity>;
  providerRegistry?: ProviderRegistryService;
  pluginHostArtifacts?: PluginHostArtifactRegistry;
  aiServices: AiServiceRegistry;
  onSettingsChanged?: (pluginId: string) => void;

  onPluginUnregistered?: (pluginId: string) => void;

  requestQueueDrain?: () => void;

  hub: Pick<
    NotificationHub,
    "getDaemonSessionIdForHost" | "notifyPluginSignal" | "notifySystem"
  > &
    Partial<Pick<NotificationHub, "onChangedMessage">>;
  logger: ServerLogger;
  telemetry: TelemetryService;
  pendingInteractions?: Pick<
    import("../interactions/pending-interactions.js").PendingInteractionLifecycle,
    | "requestPluginInteraction"
    | "interruptPluginInteractions"
    | "interruptOwnedPluginInteractions"
    | "setPluginDirectory"
  >;
  getAppUrl?: () => string | null;
  localAuthToken?: string;
  dataDir: string;
  vault: SecretVault;
  appVersion: string;
  appCommit?: string | null;
  bundledPlugins?: readonly BundledPluginRegistration[];
  watchBuiltinPluginSources?: boolean;
  loadTimeoutMs?: number;
  preparationTimeoutMs?: number;

  installHandlerTimeoutMs?: number;
  serviceStopTimeoutMs?: number;
  serviceRestartBaseMs?: number;
  mentionSearchTimeoutMs?: number;
  mentionResolveTimeoutMs?: number;
  providerEnvResolveTimeoutMs?: number;
  stabilizationWindowMs?: number;
  artifactRetentionMs?: number;
  now?: () => number;
  scheduleStabilizationWindow?: (
    durationMs: number,
    onElapsed: () => void,
  ) => () => void;
  scheduleUpdateCheck?: (
    delayMs: number,
    onElapsed: () => Promise<void>,
  ) => () => void;
  afterPluginRollbackStateRestored?: (args: {
    pluginId: string;
    snapshotId: string;
  }) => Promise<void>;
  afterArtifactPromoted?: (args: {
    pluginId: string;
    artifactId: string;
    path: string;
  }) => Promise<void>;
  onArtifactMaterialize?: (args: { path: string }) => void;
  callPluginHost?: (args: {
    pluginId: string;
    contract: import("@omnyo/plugin-sdk").PluginRpcContract;
    method: string;
    input: unknown;
    hostId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    artifact: PluginHostArtifactSnapshot;
  }) => Promise<unknown>;
  disposePluginHost?: (args: {
    pluginId: string;
    generation: string;
  }) => Promise<void>;
}

export interface PluginAgentToolContribution {
  pluginId: string;
  tool: DynamicTool;
  instructions: string | null;
}

export interface PluginInstructionContribution {
  pluginId: string;
  provider: (ctx: { threadId: string; projectId: string }) => string | null;
}

export interface PluginResolvedAgentConfiguration {
  tools: PluginAgentToolContribution[];
  selectedSkillIdsByPlugin: ReadonlyMap<string, ReadonlySet<string>>;
  dynamicInstructions: Array<{ pluginId: string; text: string }>;
}

export interface PluginResolvedProviderEnv {
  entries: HostDaemonContributedEnvEntry[];
}

export interface PluginResolvedProviderEnvHealth {
  label: string;
  statusMessage: string;
}

export interface PluginMentionProviderContribution {
  pluginId: string;
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
}

export interface PluginMentionSearchItem {
  itemId: string;
  title: string;
  subtitle: string | null;
  icon: string | null;
}

export interface PluginMentionSearchGroup {
  pluginId: string;
  providerId: string;
  label: string;
  items: PluginMentionSearchItem[];
}

export type PluginMentionResolveResult =
  | {
      ok: true;
      context: string;
      images: Array<
        | { type: "image"; url: string; context?: string }
        | { type: "localImage"; path: string; context?: string }
      >;
    }
  | { ok: false; error: string };

export interface PluginThreadEventEmitter {
  emitEnvironmentRemoved(removal: EnvironmentRemoval): void;
  emitThreadEvents(
    threadId: string,
    batch?: import("@omnyo/plugin-sdk/internal/host-policy").PluginThreadEventBatch,
  ): void;
  emitTerminalInput(
    terminal: import("@omnyo/server-contract").TerminalSession,
  ): void;
  emitHostDeleted(host: HostRow): void;
  emitHostConnected(hostId: string): void;
  emitHostDisconnected(hostId: string): void;
  emitPreviewChanged(
    payload: PluginThreadEventPayloads["experimental_preview.changed"],
  ): void;
  emitThreadCreated(thread: Thread): void;
  emitThreadActive(thread: Thread): void;
  emitThreadIdle(thread: Thread): void;
  emitThreadFailed(thread: Thread): void;
  emitThreadArchived(thread: Thread): void;
  emitThreadUnarchived(thread: Thread): void;
  emitThreadParentChanged(
    thread: Thread,
    previousParentThreadId: string | null,
  ): void;
  emitThreadCompacted(threadId: string, sequence: number): void;
  emitThreadMaintenance(
    thread: Thread,
    phase: PluginThreadEventPayloads["experimental_thread.maintenance"]["phase"],
    outcome: PluginThreadEventPayloads["experimental_thread.maintenance"]["outcome"],
  ): void;
  emitThreadDeleted(thread: Thread): void;
  emitInteractionPending(thread: Thread, interaction: PendingInteraction): void;

  emitMessageQueued(entry: ThreadQueuedMessage): void;
  emitMessageDispatched(entry: ThreadQueuedMessage): void;
  emitMessageCancelled(entry: ThreadQueuedMessage): void;

  emitTurnFailed(threadId: string): void;
}

export type PluginWireLookup<T> =
  | { outcome: "unknown-plugin" }
  | {
      outcome: "not-running";
      status: PluginRuntimeStatus;
      detail: string | null;
    }
  | { outcome: "not-found" }
  | { outcome: "found"; value: T; owner: LoadedPlugin };

export type PluginWireLookupFailure = Exclude<
  PluginWireLookup<unknown>,
  { outcome: "found" }
>;

export function formatWireLookupFailure(
  lookup: PluginWireLookupFailure,
  pluginId: string,
  notFoundMessage: string,
): { status: 404 | 503; error: string } {
  if (lookup.outcome === "unknown-plugin") {
    return { status: 404, error: `unknown plugin "${pluginId}"` };
  }

  if (lookup.outcome === "not-running") {
    const detail = lookup.detail ? ` — ${lookup.detail}` : "";

    return {
      status: 503,
      error: `plugin "${pluginId}" is not running (status: ${lookup.status}${detail})`,
    };
  }

  return { status: 404, error: notFoundMessage };
}

export interface PluginSubsystemContext {
  deps: PluginServiceDeps;
  bundledPlugins: readonly BundledPluginRegistration[];
  now: () => number;
  artifactRetentionMs: number;
  stabilizationWindowMs: number;
  scheduleStabilizationWindow: (
    durationMs: number,
    onElapsed: () => void,
  ) => () => void;
  stabilizingPluginIds: Set<string>;
  statuses: Map<string, { status: PluginRuntimeStatus; detail: string | null }>;
  statusListeners: Map<
    string,
    Set<(status: PluginRuntimeStatus, detail: string | null) => void>
  >;
  registrationMutationKey: string;
  withArtifactLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  withLifecycleLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  withPluginOperationLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  disposeOne: (id: string) => Promise<void>;
  disposeForReplacement: (id: string) => Promise<void>;
  loadOne: (row: InstalledPluginRow) => Promise<string | null>;
  checkCompatibility: (manifest: PluginManifest) => string | undefined;
  sourceKind: (source: string) => "path" | "git" | "npm" | "builtin";
  isPackagedBuiltinEntry: (args: {
    kind: "path" | "git" | "npm" | "builtin";
    manifest: PluginManifest;
    rootDir: string;
    artifact: "app" | "server" | "host";
  }) => boolean;
  safeModeActivationRefusal: (
    args: SafeModeActivationRefusalArgs,
  ) => string | null;
  syncCliSkill: () => Promise<void>;
  notifyPluginsChanged: () => void;
  list: () => InstalledPlugin[];
  runInstallHandlers: (id: string) => Promise<void>;
  registration: ReturnType<typeof createPluginRegistration>;
  activation: ReturnType<typeof createPluginActivation>;
  artifacts: ReturnType<typeof createManagedPluginArtifacts>;
}

export type PluginApplyUpdateOutcome =
  | { ok: true; result: PluginApplyUpdateResult }
  | { ok: false; error: string };
