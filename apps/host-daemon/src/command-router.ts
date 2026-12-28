import {
  providerFailureMetadataSchema,
  type ProviderFailureMetadata,
} from "@omnyo/domain";
import path from "node:path";
import { IsolatedFilesystemMutator } from "./workspace-read-client.js";
import type {
  HostDaemonCommand,
  HostDaemonOnlineRpcRequestMessage,
  HostDaemonOnlineRpcResponseMessage,
  HostDaemonOnlineRpcResultForCommand,
  HostDaemonOnlineRpcCommand,
  HostDaemonCommandResultForCommand,
  HostDaemonRpcCommand,
  HostDaemonRpcResultForCommand,
  HostDaemonCommandEnvironmentLane,
} from "@omnyo/host-daemon-contract";
import { performance } from "node:perf_hooks";
import {
  hostDaemonEnvironmentLaneForCommand,
  hostDaemonOnlineRpcResponseMessageSchema,
  isHostDaemonCommand,
  parseHostDaemonCommandResultForCommand,
  parseHostDaemonOnlineRpcResultForCommand,
  shouldFlushEventsBeforeReportingCommandResult,
} from "@omnyo/host-daemon-contract";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
  getErrorCode,
  type CommandDispatchOptions,
} from "./command-dispatch.js";
import { isExpectedOnlineRpcFailureError } from "./command-dispatch-support.js";
import { roundDurationMs } from "@omnyo/process-utils";
import type { HostDaemonLogger } from "./logger.js";
import type { EventSink } from "./event-sink.js";
import { RuntimeManager } from "./runtime-manager.js";
import type { PluginHostManager } from "./plugin-host-manager.js";
import {
  extractCommandProviderId,
  isProviderMaintenanceProbeCommand,
  isProviderUpdateConflictingCommand,
} from "./server-move/provider-update-scope.js";
import type { WorkerUpdateScope } from "./server-move/service.js";
import { runInSerialLane } from "./serial-lane.js";
import {
  markTurnSubmitTraceSpan,
  runWithTurnSubmitTrace,
} from "./turn-submit-trace.js";

type CommandRouterLogger = Pick<HostDaemonLogger, "debug" | "warn">;

type EnvironmentLaneMode = HostDaemonCommandEnvironmentLane;

interface ReadWriteLaneState {
  tail: Promise<void>;
  writeTail: Promise<void>;
}

interface ReadWriteLaneArgs<T> {
  key: string;
  lanes: Map<string, ReadWriteLaneState>;
  mode: EnvironmentLaneMode;
  work: () => Promise<T>;
}

interface ReadWriteLaneIdleArgs {
  key: string;
  lanes: Map<string, ReadWriteLaneState>;
  state: ReadWriteLaneState;
  tail: Promise<void>;
}

type CommandRouterTask = Promise<HostDaemonCommandResultForCommand>;

export interface CommandRouterOptions {
  antigravityLogin?: CommandDispatchOptions["antigravityLogin"];
  sharedExecution?: CommandDispatchOptions["sharedExecution"];
  managedPreviews?: CommandDispatchOptions["managedPreviews"];
  terminals?: CommandDispatchOptions["terminals"];
  previewTransport?: CommandDispatchOptions["previewTransport"];
  agentProcessContainment?: CommandDispatchOptions["agentProcessContainment"];
  commandMetadata?: CommandDispatchOptions["commandMetadata"];
  emitEnvironmentHookProgress?: CommandDispatchOptions["emitEnvironmentHookProgress"];
  desktopBrowserBroker?: CommandDispatchOptions["desktopBrowserBroker"];
  dataDir: CommandDispatchOptions["dataDir"];
  pendingImages?: CommandDispatchOptions["pendingImages"];
  fetchProjectAttachment: CommandDispatchOptions["fetchProjectAttachment"];
  fetchSkillTree?: CommandDispatchOptions["fetchSkillTree"];
  fetchPluginHostArtifact?: CommandDispatchOptions["fetchPluginHostArtifact"];
  runtimeManager: RuntimeManager;
  workspaceReads: CommandDispatchOptions["workspaceReads"];
  eventSink: CommandDispatchOptions["eventSink"] &
    Pick<EventSink, "markThrough">;
  listModels: CommandDispatchOptions["listModels"];
  providerHealth: CommandDispatchOptions["providerHealth"];
  providerUsage: CommandDispatchOptions["providerUsage"];
  providerInstallationStatus: CommandDispatchOptions["providerInstallationStatus"];
  providerInstallationRun: CommandDispatchOptions["providerInstallationRun"];
  streamProviderInstallation?: CommandDispatchOptions["streamProviderInstallation"];
  refreshShellEnv: CommandDispatchOptions["refreshShellEnv"];
  resolveInteractiveRequest?: CommandDispatchOptions["resolveInteractiveRequest"];
  pluginHostManager?: PluginHostManager;
  ensureConnectTunnelIdentity?: CommandDispatchOptions["ensureConnectTunnelIdentity"];
  serverMove?: CommandDispatchOptions["serverMove"];
  macosWorkerSetup?: CommandDispatchOptions["macosWorkerSetup"];
  threadStorageRootPath: string;
  logger: CommandRouterLogger;
}

const HOST_COMMAND_LIFECYCLE_LOG_THRESHOLD_MS = 1_000;

const THREAD_LANE_COMMAND_TYPES: ReadonlySet<HostDaemonCommand["type"]> =
  new Set([
    "thread.start",
    "turn.submit",
    "thread.archive",
    "interactive.resolve",
    "thread.stop",
    "thread.storage.delete",
    "thread.plan.cancel",
    "thread.speed.set",
    "thread.goal.clear",
  ]);

function settledVoid(promise: Promise<unknown>): Promise<void> {
  return promise.then(
    () => undefined,
    () => undefined,
  );
}

function elapsedMs(startedAtMs: number): number {
  return performance.now() - startedAtMs;
}

function providerFailureMetadata(error: unknown): ProviderFailureMetadata {
  let cause = error;

  for (let depth = 0; depth < 6 && cause instanceof Error; depth++) {
    const parsed = providerFailureMetadataSchema.safeParse(cause).data;

    if (parsed?.errorInfo !== undefined || parsed?.rateLimits !== undefined)
      return parsed;
    cause = cause.cause;
  }

  return {};
}

export class CommandRouter {
  private readonly logger;
  private readonly filesystemMutator: IsolatedFilesystemMutator;
  private activeCommands = 0;
  private activeProviderUpdateCommands = 0;
  private activeProviderMaintenanceCommands = 0;
  private activeUnscopedProviderUpdateCommands = 0;
  private activeUnscopedProviderMaintenanceCommands = 0;
  private readonly activeProviderUpdateCommandsByProvider = new Map<
    string,
    number
  >();
  private readonly activeProviderMaintenanceCommandsByProvider = new Map<
    string,
    number
  >();
  private adjustProviderCount(
    counts: Map<string, number>,
    providerId: string,
    delta: 1 | -1,
  ): void {
    const next = (counts.get(providerId) ?? 0) + delta;

    if (next <= 0) counts.delete(providerId);
    else counts.set(providerId, next);
  }
  getDirectAccessActivityCount(): number {
    return this.activeCommands;
  }
  getRuntimeUpdateActivityCount(
    scope: WorkerUpdateScope = "runtime",
    providerId?: string | null,
  ): number {
    if (scope !== "provider") return this.activeCommands;

    if (!providerId) return this.activeProviderUpdateCommands;

    return (
      (this.activeProviderUpdateCommandsByProvider.get(providerId) ?? 0) +
      this.activeUnscopedProviderUpdateCommands
    );
  }
  getProviderExecutionCommandCount(providerId?: string | null): number {
    if (!providerId) {
      return Math.max(
        0,
        this.activeProviderUpdateCommands -
          this.activeProviderMaintenanceCommands,
      );
    }

    const scopedExecution = Math.max(
      0,
      (this.activeProviderUpdateCommandsByProvider.get(providerId) ?? 0) -
        (this.activeProviderMaintenanceCommandsByProvider.get(providerId) ?? 0),
    );

    const unscopedExecution = Math.max(
      0,
      this.activeUnscopedProviderUpdateCommands -
        this.activeUnscopedProviderMaintenanceCommands,
    );

    return scopedExecution + unscopedExecution;
  }
  private readonly environmentLanes = new Map<string, ReadWriteLaneState>();
  private readonly threadUnarchiveBarriers = new Map<string, Promise<void>>();
  private readonly threadLaneTails = new Map<string, Promise<void>>();
  private readonly threadTurnLaneTails = new Map<string, Promise<void>>();

  constructor(private readonly options: CommandRouterOptions) {
    this.logger = options.logger;
    this.filesystemMutator = new IsolatedFilesystemMutator({
      dataDir: options.dataDir,
    });
  }

  shutdownFilesystemMutations(): Promise<void> {
    return this.filesystemMutator.dispose();
  }

  async handleOnlineRpcRequest(
    message: HostDaemonOnlineRpcRequestMessage,
  ): Promise<HostDaemonOnlineRpcResponseMessage> {
    const handlerStartedAtMs = performance.now();

    const tracked =
      !message.command.type.startsWith("server_access.") ||
      message.command.type === "server_access.prove_current_primary";

    const trackedForProviderUpdate = isProviderUpdateConflictingCommand(
      message.command.type,
    );

    const trackedForProviderMaintenance = isProviderMaintenanceProbeCommand(
      message.command.type,
    );

    const commandProviderId = extractCommandProviderId(message.command);

    if (tracked) this.activeCommands++;

    if (trackedForProviderUpdate) {
      this.activeProviderUpdateCommands++;

      if (commandProviderId) {
        this.adjustProviderCount(
          this.activeProviderUpdateCommandsByProvider,
          commandProviderId,
          1,
        );
      } else {
        this.activeUnscopedProviderUpdateCommands++;
      }
    }

    if (trackedForProviderMaintenance) {
      this.activeProviderMaintenanceCommands++;

      if (commandProviderId) {
        this.adjustProviderCount(
          this.activeProviderMaintenanceCommandsByProvider,
          commandProviderId,
          1,
        );
      } else {
        this.activeUnscopedProviderMaintenanceCommands++;
      }
    }

    try {
      const result = await runWithTurnSubmitTrace(message.command, () =>
        this.executeHostRpcCommand(message.command),
      );

      this.logOnlineRpc({
        commandType: message.command.type,
        handlerMs: elapsedMs(handlerStartedAtMs),
        ok: true,
      });

      return hostDaemonOnlineRpcResponseMessageSchema.parse({
        type: "host-rpc.response",
        requestId: message.requestId,
        commandType: message.command.type,
        ok: true,
        result,
        ...this.eventsThroughStamp(message.command),
      });
    } catch (error) {
      const errorCode = getErrorCode(error);
      const failure = providerFailureMetadata(error);

      const expectedFailure =
        isExpectedOnlineRpcFailureError(error) ||
        failure.errorInfo?.category === "rate-limit";

      if (!expectedFailure) {
        this.logger.warn(
          {
            type: message.command.type,
            ...(message.command.type === "plugin.host.call"
              ? {
                  pluginId: message.command.pluginId,
                  method: message.command.method,
                }
              : {}),
            err: error,
          },
          "online host RPC failed",
        );
      }

      this.logOnlineRpc({
        commandType: message.command.type,
        errorCode,
        handlerMs: elapsedMs(handlerStartedAtMs),
        ok: false,
      });

      return {
        type: "host-rpc.response",
        requestId: message.requestId,
        commandType: message.command.type,
        ok: false,
        errorCode,
        errorMessage: error instanceof Error ? error.message : String(error),
        ...failure,
        expectedFailure,
        ...this.eventsThroughStamp(message.command),
      };
    } finally {
      if (tracked) this.activeCommands--;

      if (trackedForProviderUpdate) {
        this.activeProviderUpdateCommands--;

        if (commandProviderId) {
          this.adjustProviderCount(
            this.activeProviderUpdateCommandsByProvider,
            commandProviderId,
            -1,
          );
        } else {
          this.activeUnscopedProviderUpdateCommands--;
        }
      }

      if (trackedForProviderMaintenance) {
        this.activeProviderMaintenanceCommands--;

        if (commandProviderId) {
          this.adjustProviderCount(
            this.activeProviderMaintenanceCommandsByProvider,
            commandProviderId,
            -1,
          );
        } else {
          this.activeUnscopedProviderMaintenanceCommands--;
        }
      }
    }
  }

  private eventsThroughStamp(command: HostDaemonRpcCommand): {
    eventsThrough?: number;
  } {
    if (
      !isHostDaemonCommand(command) ||
      !shouldFlushEventsBeforeReportingCommandResult(command)
    ) {
      return {};
    }

    return { eventsThrough: this.options.eventSink.markThrough() };
  }

  private executeHostRpcCommand(
    command: HostDaemonRpcCommand,
  ): Promise<HostDaemonRpcResultForCommand> {
    this.options.serverMove?.assertDirectAccessAdmission(
      command.type,
      extractCommandProviderId(command),
    );

    const execute = (): Promise<HostDaemonRpcResultForCommand> =>
      isHostDaemonCommand(command)
        ? this.executeLiveDaemonCommand(command)
        : this.executeOnlineRpcCommand(command);

    if (command.type === "host.prepare_workspace_identity_v1") return execute();
    const paths: string[] = [];

    if ("workspaceContext" in command && command.workspaceContext !== undefined)
      paths.push(command.workspaceContext.workspacePath);

    if (
      "environmentId" in command &&
      typeof command.environmentId === "string"
    ) {
      const entry = this.options.runtimeManager.get(command.environmentId);

      if (entry) paths.push(entry.path);
    }

    for (const key of [
      "cwd",
      "rootPath",
      "path",
      "filePath",
      "sourcePath",
      "destinationPath",
      "targetPath",
      "workingDirectory",
      "workspacePath",
    ]) {
      const value: unknown = Reflect.get(command, key);

      if (typeof value === "string" && path.isAbsolute(value))
        paths.push(value);
    }

    return this.options.runtimeManager.runWorkspaceCommand(
      {
        paths,
        unscopedWriter:
          command.type === "plugin.host.call" && paths.length === 0,
      },
      execute,
    );
  }

  private executeOnlineRpcCommand(
    command: HostDaemonOnlineRpcCommand,
  ): Promise<HostDaemonOnlineRpcResultForCommand> {
    this.options.serverMove?.assertDirectAccessAdmission(
      command.type,
      extractCommandProviderId(command),
    );

    if (
      command.type === "plugin.host.call" ||
      command.type === "plugin.host.cancel" ||
      command.type === "plugin.host.dispose"
    ) {
      const manager = this.options.pluginHostManager;

      if (!manager) {
        return Promise.reject(new Error("host plugin runtime is unavailable"));
      }

      if (command.type === "plugin.host.call") {
        return manager.call(command);
      }

      if (command.type === "plugin.host.cancel") {
        return Promise.resolve(manager.cancel(command));
      }

      return manager.dispose(command);
    }

    const environmentLaneMode = hostDaemonEnvironmentLaneForCommand(command);

    const result =
      environmentLaneMode && "environmentId" in command
        ? this.runInEnvironmentLane(
            command.environmentId,
            environmentLaneMode,
            () => {
              this.options.serverMove?.assertDirectAccessAdmission(
                command.type,
                extractCommandProviderId(command),
              );

              return dispatchOnlineRpcCommand(
                command,
                this.createDispatchOptions(),
              );
            },
          )
        : dispatchOnlineRpcCommand(command, this.createDispatchOptions());

    return result.then((value) =>
      parseHostDaemonOnlineRpcResultForCommand(command, value),
    );
  }

  private executeLiveDaemonCommand(
    command: HostDaemonCommand,
  ): Promise<HostDaemonCommandResultForCommand> {
    const environmentLaneMode = hostDaemonEnvironmentLaneForCommand(command);
    const threadLaneKey = this.resolveThreadLaneKey(command);

    const task = this.runAfterThreadUnarchiveBarrier(command, () =>
      this.runInThreadTurnLane(command, () =>
        this.runInExecutionLanes(
          command,
          environmentLaneMode,
          threadLaneKey,
          () => this.executeLiveDaemonCommandBody(command),
        ),
      ),
    );

    this.registerThreadUnarchiveBarrier(command, task);

    return task;
  }

  private async executeLiveDaemonCommandBody(
    command: HostDaemonCommand,
  ): Promise<HostDaemonCommandResultForCommand> {
    this.options.serverMove?.assertDirectAccessAdmission(
      command.type,
      extractCommandProviderId(command),
    );
    markTurnSubmitTraceSpan("lanes.entered");
    const result = await dispatchCommand(command, this.createDispatchOptions());
    markTurnSubmitTraceSpan("handler.finished");

    return parseHostDaemonCommandResultForCommand(command, result);
  }

  private runInEnvironmentLane<T>(
    environmentId: string,
    mode: EnvironmentLaneMode,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.runInReadWriteLane({
      key: environmentId,
      lanes: this.environmentLanes,
      mode,
      work,
    });
  }

  private runInExecutionLanes<T>(
    command: HostDaemonCommand,
    environmentLaneMode: EnvironmentLaneMode | null,
    threadLaneKey: string | null,
    work: () => Promise<T>,
  ): Promise<T> {
    const threadWork =
      threadLaneKey === null
        ? work
        : () => runInSerialLane(this.threadLaneTails, threadLaneKey, work);

    if (!environmentLaneMode) {
      return threadWork();
    }

    if (!("environmentId" in command) || !command.environmentId) {
      throw new Error(`Command ${command.type} is missing environmentId`);
    }

    return this.runInEnvironmentLane(
      command.environmentId,
      environmentLaneMode,
      threadWork,
    );
  }

  private runInThreadTurnLane<T>(
    command: HostDaemonCommand,
    work: () => Promise<T>,
  ): Promise<T> {
    if (command.type !== "thread.start" && command.type !== "turn.submit") {
      return work();
    }

    return runInSerialLane(this.threadTurnLaneTails, command.threadId, work);
  }

  private createDispatchOptions(): CommandDispatchOptions {
    return {
      managedPreviews: this.options.managedPreviews,
      terminals: this.options.terminals,
      previewTransport: this.options.previewTransport,
      pendingImages: this.options.pendingImages,
      fetchProjectAttachment: this.options.fetchProjectAttachment,
      fetchSkillTree: this.options.fetchSkillTree,
      fetchPluginHostArtifact: this.options.fetchPluginHostArtifact,
      runtimeManager: this.options.runtimeManager,
      workspaceReads: this.options.workspaceReads,
      desktopBrowserBroker: this.options.desktopBrowserBroker,
      dataDir: this.options.dataDir,
      eventSink: this.options.eventSink,
      antigravityLogin: this.options.antigravityLogin,
      listModels: this.options.listModels,
      providerHealth: this.options.providerHealth,
      providerUsage: this.options.providerUsage,
      providerInstallationStatus: this.options.providerInstallationStatus,
      providerInstallationRun: this.options.providerInstallationRun,
      ...(this.options.streamProviderInstallation !== undefined
        ? {
            streamProviderInstallation: this.options.streamProviderInstallation,
          }
        : {}),
      refreshShellEnv: this.options.refreshShellEnv,
      emitEnvironmentHookProgress: this.options.emitEnvironmentHookProgress,
      resolveInteractiveRequest: this.options.resolveInteractiveRequest,
      ensureConnectTunnelIdentity: this.options.ensureConnectTunnelIdentity,
      serverMove: this.options.serverMove,
      macosWorkerSetup: this.options.macosWorkerSetup,
      runtimeUpdateOwnCommands: 1,
      runtimeUpdatePluginBlockers: () =>
        (this.options.pluginHostManager?.getRuntimeUpdateBlockers() ?? []).map(
          (blocker) => blocker.pluginId,
        ),
      closeRuntimeUpdatePluginLeases: async (pluginIds) =>
        (await this.options.pluginHostManager?.closeLeasedWorkers(pluginIds)) ??
        [],
      threadStorageRootPath: this.options.threadStorageRootPath,
      agentProcessContainment: this.options.agentProcessContainment,
      sharedExecution: this.options.sharedExecution,
      commandMetadata: this.options.commandMetadata,
      filesystemMutator: this.filesystemMutator,
      logger: this.options.logger,
    };
  }

  private logOnlineRpc(args: {
    commandType: HostDaemonRpcCommand["type"];
    errorCode?: string;
    handlerMs: number;
    ok: boolean;
  }): void {
    const shouldLog =
      args.handlerMs >= HOST_COMMAND_LIFECYCLE_LOG_THRESHOLD_MS || !args.ok;

    if (!shouldLog) {
      return;
    }

    this.logger.debug?.(
      {
        commandType: args.commandType,
        ...(args.errorCode ? { errorCode: args.errorCode } : {}),
        handlerMs: roundDurationMs(args.handlerMs),
        ok: args.ok,
      },
      "Online host RPC",
    );
  }

  private getOrCreateReadWriteLane(
    key: string,
    lanes: Map<string, ReadWriteLaneState>,
  ): ReadWriteLaneState {
    const existing = lanes.get(key);

    if (existing) {
      return existing;
    }

    const resolved = Promise.resolve();

    const state: ReadWriteLaneState = {
      tail: resolved,
      writeTail: resolved,
    };

    lanes.set(key, state);

    return state;
  }

  private async runAfterThreadUnarchiveBarrier<T>(
    command: HostDaemonCommand,
    work: () => Promise<T>,
  ): Promise<T> {
    if (command.type === "turn.submit" || command.type === "thread.start") {
      const barrier = this.threadUnarchiveBarriers.get(command.threadId);

      if (barrier) {
        await barrier;
      }
    }

    return work();
  }

  private registerThreadUnarchiveBarrier(
    command: HostDaemonCommand,
    task: CommandRouterTask,
  ): void {
    if (command.type !== "thread.unarchive") {
      return;
    }

    const { threadId } = command;
    const barrier = settledVoid(task);

    this.threadUnarchiveBarriers.set(threadId, barrier);
    void barrier.then(() => {
      if (this.threadUnarchiveBarriers.get(threadId) === barrier) {
        this.threadUnarchiveBarriers.delete(threadId);
      }
    });
  }

  private runInReadWriteLane<T>({
    key,
    lanes,
    mode,
    work,
  }: ReadWriteLaneArgs<T>): Promise<T> {
    const state = this.getOrCreateReadWriteLane(key, lanes);

    if (mode === "read") {
      const next = state.writeTail.catch(() => undefined).then(work);
      const done = settledVoid(next);
      const tail = settledVoid(Promise.all([state.tail, done]));
      state.tail = tail;
      this.deleteReadWriteLaneWhenIdle({ key, lanes, state, tail });

      return next;
    }

    const next = state.tail.catch(() => undefined).then(work);
    const done = settledVoid(next);
    state.tail = done;
    state.writeTail = done;
    this.deleteReadWriteLaneWhenIdle({ key, lanes, state, tail: done });

    return next;
  }

  private deleteReadWriteLaneWhenIdle({
    key,
    lanes,
    state,
    tail,
  }: ReadWriteLaneIdleArgs): void {
    void tail.then(() => {
      if (lanes.get(key) === state && state.tail === tail) {
        lanes.delete(key);
      }
    });
  }

  private resolveThreadLaneKey(command: HostDaemonCommand): string | null {
    if (
      !THREAD_LANE_COMMAND_TYPES.has(command.type) ||
      !("environmentId" in command) ||
      !("threadId" in command)
    ) {
      return null;
    }

    return `${command.environmentId}\0thread:${command.threadId}`;
  }
}
