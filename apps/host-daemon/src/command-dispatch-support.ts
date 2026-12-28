import type { AntigravityLogin } from "./antigravity-login.js";
import type { AgentProcessContainment } from "./agent-process-containment.js";
import type { SharedAgentExecution } from "./shared-agent-execution.js";
import type { IsolatedFilesystemMutator } from "./workspace-read-client.js";
import type { WorkspaceReadCoalescer } from "./workspace-read-coalescer.js";
import type { CommandMetadataCatalog } from "./command-metadata.js";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "./command-errors.js";

export {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "./command-errors.js";

import type { DesktopBrowserBroker } from "./desktop-browser-broker.js";
import type { ManagedPreviewManager } from "./previews/managed-preview-manager.js";
import type { PreviewHostTransport } from "./previews/preview-transport.js";
import type { TerminalManager } from "./terminals/terminal-manager.js";
import {
  CompetingTurnError,
  type AgentRuntimeBridgeLaunch,
} from "@omnyo/agent-runtime";
import type { AvailableModel } from "@omnyo/domain";
import type { EventSink } from "./event-sink.js";
import {
  COMPETING_TURN_ERROR_CODE,
  type EnvironmentHookProgressMessage,
  type HostDaemonCommand,
  type ProviderHealthResult,
  type ProviderUsageResult,
  type HostDaemonBridgeLaunch,
  type HostDaemonContributedEnvEntry,
  type HostDaemonInjectedSkillSource,
  type HostDaemonOnlineRpcCommand,
  type HostDaemonConnectTunnelIdentity,
  type WorkspaceContext,
} from "@omnyo/host-daemon-contract";
import { BRIDGE_JSON_RPC_ERRORS } from "@omnyo/provider-bridge-protocol";
import type {
  ProviderInstallationCommand,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
} from "@omnyo/provider-bridge-protocol";
import { ensurePluginProcessDataDir } from "@omnyo/process-utils";
import type { InteractiveResolveCommandInput } from "./interactive-request-registry.js";
import type { RuntimeManager, RuntimeEntry } from "./runtime-manager.js";
import type { FetchProjectAttachment } from "./project-attachments.js";
import type { FetchSkillTree } from "./skill-trees.js";
import type { HostDaemonLogger } from "./logger.js";
import type {
  ServerMoveService,
  WorkerUpdateScope,
} from "./server-move/service.js";
import {
  ensureCachedPluginHostArtifact,
  type FetchPluginHostArtifact,
} from "./plugin-host-artifact-cache.js";

type DispatchCommand = HostDaemonCommand | HostDaemonOnlineRpcCommand;

export type CommandOf<TType extends DispatchCommand["type"]> = Extract<
  DispatchCommand,
  { type: TType }
>;

export interface CommandDispatchOptions {
  antigravityLogin?: Pick<AntigravityLogin, "handle">;
  sharedExecution?: SharedAgentExecution;
  sharedRun?: ReturnType<SharedAgentExecution["require"]>;
  managedPreviews?: ManagedPreviewManager;
  terminals?: Pick<TerminalManager, "foreground">;
  previewTransport?: PreviewHostTransport;
  agentProcessContainment?: AgentProcessContainment;
  commandMetadata?: Pick<CommandMetadataCatalog, "list">;
  filesystemMutator?: Pick<
    IsolatedFilesystemMutator,
    "execute" | "replaceDirectory"
  >;
  emitEnvironmentHookProgress?: (
    message: EnvironmentHookProgressMessage,
  ) => void;
  desktopBrowserBroker?: DesktopBrowserBroker;
  dataDir: string;
  logger: Pick<HostDaemonLogger, "debug" | "warn">;
  pendingImages?: import("./image-reuse.js").PendingImageIndex;
  fetchProjectAttachment: FetchProjectAttachment;
  fetchSkillTree?: FetchSkillTree;
  fetchPluginHostArtifact?: FetchPluginHostArtifact;
  runtimeManager: RuntimeManager;
  workspaceReads: WorkspaceReadCoalescer;
  eventSink: Pick<EventSink, "emit" | "flush">;
  listModels: (args: {
    selectedModel?: string;
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
    contributedEnv: readonly HostDaemonContributedEnvEntry[];
  }) => Promise<{
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  }>;
  providerHealth: (args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
    contributedEnv?: readonly HostDaemonContributedEnvEntry[];
  }) => Promise<ProviderHealthResult>;
  providerUsage: (args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
    contributedEnv?: readonly HostDaemonContributedEnvEntry[];
  }) => Promise<ProviderUsageResult>;
  providerInstallationStatus: (args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
    requirement?: "thread_rewind";
    checkUpdates?: boolean;
  }) => Promise<ProviderInstallationStatus>;
  providerInstallationRun: (args: {
    providerId: string;
    action: "install" | "update";
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
  }) => Promise<ProviderInstallationRunResult>;
  streamProviderInstallation?: (args: {
    providerId: string;
    plan: ProviderInstallationCommand;
    env?: NodeJS.ProcessEnv;
  }) => ReadableStream<Uint8Array>;
  refreshShellEnv: (args: {
    allowStale: boolean;
    force?: boolean;
  }) => Promise<void>;
  resolveInteractiveRequest?: (
    request: InteractiveResolveCommandInput,
  ) => Promise<void>;
  ensureConnectTunnelIdentity?: () => Promise<HostDaemonConnectTunnelIdentity>;
  serverMove?: ServerMoveService;
  macosWorkerSetup?:
    | import("./macos-worker-setup.js").MacosWorkerSetup
    | undefined;
  runtimeUpdateOwnCommands?: number;
  runtimeUpdatePluginBlockers?: () => string[];
  closeRuntimeUpdatePluginLeases?: (
    pluginIds: readonly string[],
  ) => Promise<string[]>;
  threadStorageRootPath: string;
}

export function isExpectedCommandDispatchError(
  error: unknown,
): error is ExpectedCommandDispatchError {
  return error instanceof ExpectedCommandDispatchError;
}

const EXPECTED_ONLINE_RPC_FAILURE_CODES = new Set([
  "file_too_large",
  "provision_cancelled",
  "windows_job_timeout",
]);

export function isExpectedOnlineRpcFailureError(error: unknown): boolean {
  return (
    isExpectedCommandDispatchError(error) ||
    EXPECTED_ONLINE_RPC_FAILURE_CODES.has(getErrorCode(error))
  );
}

const MISSING_EXECUTABLE_PATTERN = /\bENOENT\b/;

const SPAWN_PATTERN = /\bspawn\b/;

export async function resolveRuntimeBridgeLaunch(
  bridgeLaunch: HostDaemonBridgeLaunch,
  options: Pick<
    CommandDispatchOptions,
    | "dataDir"
    | "fetchPluginHostArtifact"
    | "logger"
    | "sharedExecution"
    | "sharedRun"
  >,
): Promise<AgentRuntimeBridgeLaunch> {
  const capabilities = {
    ...bridgeLaunch.capabilities,
    permissionModes: [...bridgeLaunch.capabilities.permissionModes],
  };

  const providerOptions = { ...bridgeLaunch.providerOptions };
  const envPassthrough = [...bridgeLaunch.envPassthrough];

  const dataDir = await ensurePluginProcessDataDir({
    daemonDataDir: options.dataDir,
    pluginId: bridgeLaunch.pluginId,
    kind: "bridge-data",
  });

  if (options.fetchPluginHostArtifact === undefined) {
    throw new CommandDispatchError(
      "provider_bridge_unavailable",
      "This daemon has no plugin host artifact fetcher configured",
    );
  }

  const artifactPath = await ensureCachedPluginHostArtifact({
    dataDir: options.dataDir,
    pluginId: bridgeLaunch.pluginId,
    fetchArtifact: options.fetchPluginHostArtifact,
    digest: bridgeLaunch.source.digest,
    byteLength: bridgeLaunch.source.byteLength,
    logger: options.logger,
  });

  const resolved: AgentRuntimeBridgeLaunch = {
    pluginId: bridgeLaunch.pluginId,
    dataDir,
    source: {
      kind: "artifact",
      digest: bridgeLaunch.source.digest,
      artifactPath,
    },
    capabilities,
    providerOptions,
    envPassthrough,
  };

  return options.sharedRun !== undefined &&
    options.sharedExecution !== undefined
    ? options.sharedExecution.bridge(options.sharedRun, resolved)
    : resolved;
}

export function getErrorCode(error: unknown): string {
  if (error instanceof CommandDispatchError) {
    return error.code;
  }

  if (error instanceof CompetingTurnError) {
    return COMPETING_TURN_ERROR_CODE;
  }

  if (isBridgeMissingExecutableError(error)) {
    return "missing_executable";
  }

  if (isStructuredSpawnMissingExecutableError(error)) {
    return "missing_executable";
  }

  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }

  if (isMessageOnlySpawnMissingExecutableError(error)) {
    return "missing_executable";
  }

  return "command_failed";
}

function isBridgeMissingExecutableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE
  );
}

function isStructuredSpawnMissingExecutableError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return (
    "code" in error &&
    error.code === "ENOENT" &&
    "syscall" in error &&
    typeof error.syscall === "string" &&
    error.syscall.startsWith("spawn")
  );
}

function isMessageOnlySpawnMissingExecutableError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return (
    MISSING_EXECUTABLE_PATTERN.test(error.message) &&
    SPAWN_PATTERN.test(error.message)
  );
}

export async function requireWorkspaceEnvironment(
  args: {
    environmentId: string;
    injectedSkillSources?: readonly HostDaemonInjectedSkillSource[];
    targetThreadId?: string;
    workspaceContext: WorkspaceContext;
  },
  runtimeManager: RuntimeManager,
): Promise<RuntimeEntry> {
  const existing = await runtimeManager.getOrAwait(args.environmentId);

  if (existing) {
    if (existing.path !== args.workspaceContext.workspacePath) {
      await runtimeManager.forgetEnvironment(args.environmentId);
      throw new ExpectedCommandDispatchError(
        "workspace_type_mismatch",
        `Loaded environment ${args.environmentId} is bound to ${existing.path}, not ${args.workspaceContext.workspacePath}`,
      );
    }
  }

  return runtimeManager.ensureEnvironment({
    environmentId: args.environmentId,
    ...(args.injectedSkillSources !== undefined
      ? { injectedSkillSources: args.injectedSkillSources }
      : {}),
    ...(args.targetThreadId !== undefined
      ? { targetThreadId: args.targetThreadId }
      : {}),
    workspacePath: args.workspaceContext.workspacePath,
  });
}

export function requireServerMove(
  options: CommandDispatchOptions,
): ServerMoveService {
  if (!options.serverMove) {
    throw new Error("Server move is unavailable on this daemon");
  }

  return options.serverMove;
}

export function runtimeUpdateBusyMessage(
  admission: ServerMoveService,
  ownCommands: number,
  ownerId: string | null,
  pluginIds: string[],
  scope: WorkerUpdateScope = "runtime",
): string {
  const status = admission.runtimeUpdateStatus(scope);

  const blockers = [
    ...(status.held && status.holdOwner !== ownerId
      ? ["another update holds admission"]
      : []),
    ...(status.directProbe ? ["direct probe"] : []),
    ...(status.activation ? ["server activation"] : []),
    ...(status.activity === null
      ? ["activity unknown"]
      : Object.entries(status.activity).flatMap(([kind, count]) => {
          if (count === undefined) return [];

          if (!Number.isSafeInteger(count) || count < 0)
            return [`${kind} invalid`];

          if (
            scope === "provider" &&
            (kind === "terminals" ||
              kind === "previews" ||
              kind === "pluginHosts")
          )
            return [];

          const busy = kind === "commands" ? count - ownCommands : count;

          if (busy <= 0) return [];

          return kind === "pluginHosts" && pluginIds.length > 0
            ? [`${kind} ${String(busy)} (${pluginIds.join(", ")})`]
            : [`${kind} ${String(busy)}`];
        })),
  ];

  return blockers.length === 0
    ? `Worker activity prevents a ${scope} update`
    : `Worker activity prevents a ${scope} update: ${blockers.join(", ")}`;
}
