import { EditCoordination } from "./edit-coordination.js";
import { ExpectedCommandDispatchError } from "./command-errors.js";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  createAgentRuntime,
  HostProviderBridgePool,
  type AgentRuntime,
  type AgentRuntimeOptions,
  type AgentRuntimeSkillRoot,
  type AgentRuntimeProcessExitInfo,
  type ReapedIdleProviderSession,
  type RuntimeOpenBackgroundWork,
} from "@omnyo/agent-runtime";
import type { Logger } from "@omnyo/config/logger-runtime";
import { sliceUtf16Tail } from "@omnyo/domain/text-utils";
import type {
  RetainedProviderSession,
  PendingInteractionCreate,
  PendingInteractionResolution,
  ThreadEvent,
} from "@omnyo/domain";
import { threadScope, turnScope } from "@omnyo/domain";
import type {
  HostHousekeepingStatus,
  HostDaemonActiveThread,
  HostDaemonContributedEnvEntry,
  HostDaemonLoadedEnvironment,
  HostDaemonInjectedSkillSource,
} from "@omnyo/host-daemon-contract";
import type {
  DataDirSkillsWatchError,
  HostWatcher,
  InjectedSkillsObservedChange,
} from "./watcher/index.js";
import {
  WorkspaceError,
  type HostWorkspace,
  type ProvisionWorkspaceArgs,
} from "./workspace/index.js";
import {
  cleanupInjectedSkillStagingDirs,
  releaseIdleSkillAttachments,
  releaseThreadSkillAttachments,
  EMPTY_SKILL_CATALOG_HASH,
  stageInjectedSkillSources,
  type InjectedSkillsLogger,
} from "./injected-skills.js";
import {
  createProviderInstallationGate,
  PROVIDER_INSTALLATION_GATE_TTL_MS,
  type ProviderInstallationGate,
} from "./provider-installation-gate.js";
import type { FetchSkillTree } from "./skill-trees.js";
import { userExecutableProcessOptions } from "./user-executable-env.js";
import type { WorkerUpdateScope } from "./server-move/service.js";
import { runSetupScript } from "./environment-lifecycle-script.js";
import { runInSerialLane } from "./serial-lane.js";
import {
  collectIsolatedLocalSkillSource,
  provisionIsolatedWorkspace,
} from "./workspace-read-client.js";

type StopWatching = () => void | Promise<void>;

const STOP_WATCHING: StopWatching = () => undefined;

const PROVIDER_MAINTENANCE_WORKSPACE_DIR = "provider-maintenance-workspace";

const PROVIDER_MAINTENANCE_IDLE_TIMEOUT_MS = 60_000;

const PROVIDER_PROCESS_EXIT_DETAIL_MAX_LENGTH = 4000;

const WORKSPACE_IDENTITY_DRAIN_TIMEOUT_MS = 10_000;

interface RuntimeSkillConfig {
  catalogHash: string;
  skillRoots: readonly AgentRuntimeSkillRoot[];
}

interface CreateEntryArgs extends Omit<
  EnsureEnvironmentArgs,
  "injectedSkillSources" | "targetThreadId"
> {
  provisionSignal: AbortSignal;
  skillConfig: RuntimeSkillConfig | null;
}

interface EnsureCompatibleEntryArgs {
  entry: RuntimeEntry;
  skillConfig: RuntimeSkillConfig | null;
  targetThreadId?: string;
}

interface ReplaceEntryForSkillCatalogArgs {
  entry: RuntimeEntry;
  skillConfig: RuntimeSkillConfig;
  targetThreadId?: string;
}

interface SkillCatalogConflictErrorArgs {
  environmentId: string;
  activeCatalogHash: string | null;
  requestedCatalogHash: string;
}

export class SkillCatalogConflictError extends Error {
  constructor(args: SkillCatalogConflictErrorArgs) {
    super(
      `Daemon bug: a command targeting no thread carried injected skill sources into busy environment ${args.environmentId} (active catalog ${args.activeCatalogHash ?? "none"}, requested ${args.requestedCatalogHash})`,
    );
    this.name = "SkillCatalogConflictError";
  }
}

function formatProviderProcessExitStatus(
  info: AgentRuntimeProcessExitInfo,
): string {
  if (info.signal) {
    return `signal ${info.signal}`;
  }

  if (info.code !== null) {
    return `code ${info.code}`;
  }

  return "unknown status";
}

function buildProviderProcessExitMessage(
  info: AgentRuntimeProcessExitInfo,
): string {
  return `Provider "${info.providerId}" exited unexpectedly with ${formatProviderProcessExitStatus(info)}`;
}

function buildProviderProcessExitDetail(
  info: AgentRuntimeProcessExitInfo,
): string | undefined {
  if (!info.stderr) {
    return undefined;
  }

  return `stderr:\n${sliceUtf16Tail(info.stderr, PROVIDER_PROCESS_EXIT_DETAIL_MAX_LENGTH)}`;
}

export interface RuntimeEntry {
  environmentId: string;
  runtime: AgentRuntime;
  sessionSkillCatalogHashes: Map<string, string>;
  shellEnvGeneration: number;
  skillCatalogHash: string | null;
  skillRoots: readonly AgentRuntimeSkillRoot[];
  retainedSkillCatalogHashes: Set<string>;
  workspace: HostWorkspace;
  path: string;
  terminals: Set<string>;
}

interface InjectedSkillsChangedNotification {
  changedPaths: string[];
  sourceType: InjectedSkillsObservedChange["sourceType"];
}

export interface EnsureEnvironmentArgs {
  validateCheckout?: (actualPath: string) => Promise<void>;
  environmentId: string;
  injectedSkillSources?: readonly HostDaemonInjectedSkillSource[];
  setupScriptTimeoutMs?: number | null;
  setupContributedEnv?: readonly HostDaemonContributedEnvEntry[];
  targetThreadId?: string;
  workspacePath?: string;
  provision?: ProvisionWorkspaceArgs;
}

interface CancelEnvironmentProvisionArgs {
  environmentId: string;
}

interface CancelEnvironmentProvisionResult {
  aborted: boolean;
}

interface RefreshEnvironmentWorkspaceArgs {
  environmentId: string;
  provision: ProvisionWorkspaceArgs;
  workspacePath: string;
}

export interface RuntimeManagerOptions {
  bindCliSession?: AgentRuntimeOptions["bindCliSession"];
  hasPendingInteractiveRequest?: (threadId: string) => boolean;
  workspaceUnscopedWriterActivity?: () => number;
  workspaceIdentityDrainTimeoutMs?: number;
  bridgeBundleDir?: AgentRuntimeOptions["bridgeBundleDir"];
  containProviderProcess?: AgentRuntimeOptions["containProviderProcess"];
  createRuntime?: (options: AgentRuntimeOptions) => AgentRuntime;
  poolProviderBridges?: boolean;
  dataDir?: string;
  dataDirSkillsRootPath?: string | null;
  fetchSkillTree?: FetchSkillTree;
  hostWatcher?: HostWatcher;
  logger?: Pick<Logger, "debug" | "warn">;
  provisionWorkspace?: (
    options: ProvisionWorkspaceArgs,
  ) => Promise<HostWorkspace>;
  providerMaintenanceIdleTimeoutMs?: number;
  shellEnv?: AgentRuntimeOptions["shellEnv"];
  applyMachineEnvironment?: (
    shell: NonNullable<AgentRuntimeOptions["shellEnv"]>,
  ) => NonNullable<AgentRuntimeOptions["shellEnv"]>;
  onEvent?: (args: { environmentId: string; event: ThreadEvent }) => void;
  threadStorageRootPath?: string | null;
  resolveManagedScratchRootPath?: () => Promise<string | null>;
  onInjectedSkillsChanged?: (args: InjectedSkillsChangedNotification) => void;
  onDataDirSkillsWatchError?: (args: {
    error: DataDirSkillsWatchError;
  }) => void;
  onInteractiveRequest?: (
    request: PendingInteractionCreate,
  ) => Promise<PendingInteractionResolution>;
  onToolCall?: AgentRuntimeOptions["onToolCall"];
  onToolImageReady?: AgentRuntimeOptions["onToolImageReady"];
  onStderr?: AgentRuntimeOptions["onStderr"];
  onProcessExit?: AgentRuntimeOptions["onProcessExit"];
  onThreadDetached?: AgentRuntimeOptions["onThreadDetached"];
}

export interface RuntimeManagerReapIdleProviderSessionsArgs {
  idleForMs: number;
  nowMs: number;
}

interface RuntimeManagerReapedIdleProviderSession extends ReapedIdleProviderSession {
  environmentId: string;
}

export interface RuntimeManagerReapIdleProviderSessionsResult {
  reapedSessions: RuntimeManagerReapedIdleProviderSession[];
  retainedSessions: Array<RetainedProviderSession & { environmentId: string }>;
}

interface ReleaseThreadFromOtherEnvironmentsArgs {
  activeTurn: "interrupt" | "keep";
  environmentId: string;
  forceForUpdate?: true;
  threadId: string;
}

interface ReleaseThreadFromOtherEnvironmentsResult {
  activeTurnEnvironmentIds: string[];
  providerCheckpointId: string | null;
  releasedEnvironmentIds: string[];
}

interface RuntimeWorkspaceWriteRootsArgs {
  managedScratchRootPath?: string | null | undefined;
  threadStorageRootPath: string | null | undefined;
  workspaceRoots: readonly string[];
}

interface TrackedEntryWriteRoots {
  managedScratchRootPath: string | null;
  workspaceRoots: readonly string[];
}

interface PendingEnvironmentProvision {
  abortController: AbortController;
  done: Promise<unknown>;
}

interface PendingProviderMaintenanceRuntime {
  generation: number;
  promise: Promise<AgentRuntime>;
}

function shellEnvEquals(
  left: NonNullable<AgentRuntimeOptions["shellEnv"]>,
  right: NonNullable<AgentRuntimeOptions["shellEnv"]>,
): boolean {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);

  if (leftEntries.length !== rightEntries.length) {
    return false;
  }

  return leftEntries.every(([key, value]) => right[key] === value);
}

function providerProcessEnvFromShellEnv(
  shellEnv: NonNullable<AgentRuntimeOptions["shellEnv"]>,
): Record<string, string> | null {
  const env: Record<string, string> = {};

  if (shellEnv.PATH) {
    env.PATH = shellEnv.PATH;
  }

  const recordDir = process.env.OMNYO_PROVIDER_BRIDGE_RECORD_DIR;

  if (recordDir) {
    env.OMNYO_PROVIDER_BRIDGE_RECORD_DIR = recordDir;
  }

  return Object.keys(env).length > 0 ? env : null;
}

export class RuntimeManager {
  readonly edits = new EditCoordination();
  forkForSharedRun(args: {
    dataDir: string;
    workspacePath: string;
    bridgeBundleDir: string;
    shellEnv: NonNullable<AgentRuntimeOptions["shellEnv"]>;
    createRuntime: NonNullable<RuntimeManagerOptions["createRuntime"]>;
  }): RuntimeManager {
    const unavailable = async (): Promise<never> => {
      throw new Error(
        "Shared workspace operations require the run's contained process",
      );
    };

    const workspace: HostWorkspace = {
      path: args.workspacePath,
      isGitRepo: true,
      isWorktree: false,
      getDefaultBranch: unavailable,
      getCurrentBranch: unavailable,
      getHeadSha: unavailable,
      getLocalStateFingerprint: unavailable,
      getSharedGitRefsFingerprint: unavailable,
      getAdditionalWorkspaceWriteRoots: async () => [],
      getStatus: unavailable,
      getDiff: unavailable,
      diffFiles: unavailable,
      diffPatch: unavailable,
      getPullRequest: unavailable,
      runPullRequestAction: unavailable,
      commit: unavailable,
    };

    return new RuntimeManager({
      ...this.options,
      bindCliSession: undefined,
      dataDir: args.dataDir,
      dataDirSkillsRootPath: null,
      hostWatcher: undefined,
      fetchSkillTree: undefined,
      applyMachineEnvironment: undefined,
      threadStorageRootPath: args.dataDir,
      resolveManagedScratchRootPath: undefined,
      bridgeBundleDir: args.bridgeBundleDir,
      shellEnv: args.shellEnv,
      createRuntime: args.createRuntime,
      poolProviderBridges: false,
      provisionWorkspace: async (provision) => {
        if (provision.path !== args.workspacePath)
          throw new Error("Shared runtime workspace cannot change");

        return workspace;
      },
    });
  }
  private housekeepingStatus: HostHousekeepingStatus = { status: "not-run" };

  getHousekeepingStatus(): HostHousekeepingStatus {
    return this.housekeepingStatus;
  }

  recordHousekeepingStatus(status: HostHousekeepingStatus): void {
    this.housekeepingStatus = status;
  }

  private readonly createRuntime;
  private readonly hostBridgePool: HostProviderBridgePool | null;
  private readonly hostWatcher;
  private readonly provisionWorkspace;
  private baseShellEnv;
  private shellEnvGeneration = 0;
  getDirectAccessActivityCount(): number {
    return (
      this.entries.size +
      this.pendingEntries.size +
      this.pendingEnvironmentEnsures.size +
      this.pendingEnvironmentShutdowns.size +
      this.pendingEnvironmentProvisions.size +
      this.pendingWorkspaceRefreshes.size +
      this.threadControlTails.size
    );
  }
  getProviderExecutionActivityCount(
    scope: WorkerUpdateScope = "runtime",
  ): number {
    const maintenance = this.providerMaintenanceRuntime;

    return (
      [...this.entries.values()].filter((entry) =>
        this.entryHasActiveRuntimeWork(entry, scope),
      ).length +
      this.pendingEntries.size +
      this.pendingEnvironmentEnsures.size +
      this.pendingEnvironmentShutdowns.size +
      this.pendingEnvironmentProvisions.size +
      this.pendingWorkspaceRefreshes.size +
      this.threadControlTails.size +
      this.inFlightThreadCommandsByEnvironmentId.size +
      Number(
        maintenance !== null &&
          (maintenance.getLiveThreadIds().length > 0 ||
            maintenance.hasOpenBackgroundWork()),
      )
    );
  }
  getProviderMaintenanceActivityCount(): number {
    return (
      this.providerMaintenanceActiveRequests +
      Number(this.pendingProviderMaintenanceRuntime !== null)
    );
  }
  getRuntimeUpdateActivityCount(scope: WorkerUpdateScope = "runtime"): number {
    return (
      this.getProviderExecutionActivityCount(scope) +
      this.getProviderMaintenanceActivityCount()
    );
  }
  private readonly workspaceIdentityAdmissions = new Set<string>();
  private readonly workspaceCommands = new Map<
    symbol,
    {
      paths: readonly string[];
      unscopedWriter: boolean;
      admitted: boolean;
      done: Promise<void>;
    }
  >();
  private readonly entries = new Map<string, RuntimeEntry>();
  private readonly entryWriteRootsByEnvironmentId = new Map<
    string,
    TrackedEntryWriteRoots
  >();
  private readonly pendingEntries = new Map<string, Promise<RuntimeEntry>>();
  private readonly pendingEnvironmentEnsures = new Map<
    string,
    Promise<RuntimeEntry>
  >();
  private readonly pendingEnvironmentShutdowns = new Map<
    string,
    Promise<void>
  >();
  private readonly pendingCatalogHashes = new Map<string, string>();
  private readonly threadCatalogRevisions = new Map<string, string>();
  private readonly pendingEnvironmentProvisions = new Map<
    string,
    PendingEnvironmentProvision
  >();
  private readonly pendingWorkspaceRefreshes = new Map<
    string,
    Promise<HostWorkspace>
  >();
  private readonly inFlightThreadCommandsByEnvironmentId = new Map<
    string,
    Map<string, number>
  >();
  private readonly inFlightThreadCommandCompletionsByEnvironmentId = new Map<
    string,
    Map<string, Set<Promise<void>>>
  >();
  private readonly threadControlTails = new Map<string, Promise<void>>();
  private providerMaintenanceRuntime: AgentRuntime | null = null;
  private pendingProviderMaintenanceRuntime: PendingProviderMaintenanceRuntime | null =
    null;
  private providerMaintenanceRuntimeGeneration = 0;
  private readonly pendingMaintenanceShutdowns = new Set<Promise<void>>();
  private providerMaintenanceActiveRequests = 0;
  private providerMaintenanceIdleTimer: ReturnType<typeof setTimeout> | null =
    null;
  readonly providerInstallationGate: ProviderInstallationGate;
  private stopWatchingDataDirSkillsRoot: StopWatching = STOP_WATCHING;

  constructor(private readonly options: RuntimeManagerOptions = {}) {
    this.createRuntime = options.createRuntime ?? createAgentRuntime;
    this.hostBridgePool =
      options.poolProviderBridges !== false &&
      options.createRuntime === undefined &&
      !process.env.OMNYO_AGENT_ISOLATION_MODE &&
      options.dataDir !== undefined
        ? new HostProviderBridgePool({
            onStderr: options.onStderr,
            workspacePath: path.join(
              options.dataDir,
              "provider-maintenance-workspace",
            ),
          })
        : null;
    this.hostWatcher = options.hostWatcher;
    this.provisionWorkspace =
      options.provisionWorkspace ?? provisionIsolatedWorkspace;
    this.baseShellEnv = { ...(options.shellEnv ?? {}) };
    this.providerInstallationGate = createProviderInstallationGate({
      ttlMs: PROVIDER_INSTALLATION_GATE_TTL_MS,
    });
    this.ensureDataDirSkillsWatcher();
  }

  private deleteRuntimeEntry(environmentId: string): void {
    const entry = this.entries.get(environmentId);
    entry?.sessionSkillCatalogHashes.clear();
    this.entries.delete(environmentId);
    this.entryWriteRootsByEnvironmentId.delete(environmentId);
  }

  private async resolveManagedScratchRootPath(): Promise<string | null> {
    if (!this.options.resolveManagedScratchRootPath) {
      return null;
    }

    try {
      return await this.options.resolveManagedScratchRootPath();
    } catch (error) {
      this.options.logger?.warn(
        { err: error },
        "Failed to resolve managed scratch root path",
      );

      return null;
    }
  }

  private async syncManagedScratchWriteRoot(
    entry: RuntimeEntry,
  ): Promise<void> {
    if (!this.options.resolveManagedScratchRootPath) {
      return;
    }

    const tracked = this.entryWriteRootsByEnvironmentId.get(
      entry.environmentId,
    );

    if (!tracked) {
      return;
    }

    const nextManagedScratchRootPath =
      await this.resolveManagedScratchRootPath();

    if (nextManagedScratchRootPath === tracked.managedScratchRootPath) {
      return;
    }

    tracked.managedScratchRootPath = nextManagedScratchRootPath;
    entry.runtime.updateAdditionalWorkspaceWriteRoots(
      this.runtimeWorkspaceWriteRoots({
        managedScratchRootPath: nextManagedScratchRootPath,
        threadStorageRootPath: this.options.threadStorageRootPath,
        workspaceRoots: tracked.workspaceRoots,
      }),
    );
  }

  private runtimeWorkspaceWriteRoots(
    args: RuntimeWorkspaceWriteRootsArgs,
  ): string[] {
    const roots = [...args.workspaceRoots];

    if (args.threadStorageRootPath) {
      roots.push(args.threadStorageRootPath);
    }

    if (args.managedScratchRootPath) {
      roots.push(args.managedScratchRootPath);
    }

    return [...new Set(roots)];
  }

  private workspacePathsOverlap(left: string, right: string): boolean {
    const normalize = (value: string) =>
      process.platform === "win32"
        ? path.resolve(value).toLowerCase()
        : path.resolve(value);

    const first = normalize(left);
    const second = normalize(right);

    const contained = (relative: string) =>
      relative === "" ||
      (!path.isAbsolute(relative) &&
        relative !== ".." &&
        !relative.startsWith(".." + path.sep));

    return (
      contained(path.relative(first, second)) ||
      contained(path.relative(second, first))
    );
  }

  private async workspaceCommandRealPath(target: string): Promise<string> {
    try {
      return await realpath(target);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
      const parent = path.dirname(target);

      if (parent === target) throw error;

      return path.join(
        await this.workspaceCommandRealPath(parent),
        path.basename(target),
      );
    }
  }

  async runWorkspaceCommand<T>(
    args: { paths: readonly string[]; unscopedWriter: boolean },
    work: () => Promise<T>,
  ): Promise<T> {
    const token = Symbol();
    let finish!: () => void;

    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const activity = { ...args, admitted: false, done };
    this.workspaceCommands.set(token, activity);

    try {
      if (this.workspaceIdentityAdmissions.size > 0) {
        const targets = await Promise.all(
          args.paths.map((target) => this.workspaceCommandRealPath(target)),
        );

        if (
          args.unscopedWriter ||
          [...this.workspaceIdentityAdmissions].some((root) =>
            targets.some((target) => this.workspacePathsOverlap(root, target)),
          )
        )
          throw new ExpectedCommandDispatchError(
            "workspace_identity_busy",
            "Workspace identity preparation has closed writer admission",
          );
      }

      activity.admitted = true;

      return await work();
    } finally {
      this.workspaceCommands.delete(token);
      finish();
    }
  }

  private async overlappingWorkspaceCommands(
    root: string,
  ): Promise<Promise<void>[]> {
    const commands = [...this.workspaceCommands].filter(
      ([, activity]) => activity.admitted && !activity.unscopedWriter,
    );

    const blockers: Promise<void>[] = [];

    for (let start = 0; start < commands.length; start += 8) {
      await Promise.all(
        commands.slice(start, start + 8).map(async ([token, activity]) => {
          const targets = await Promise.all(
            activity.paths.map((target) =>
              this.workspaceCommandRealPath(target),
            ),
          );

          if (
            this.workspaceCommands.has(token) &&
            targets.some((target) => this.workspacePathsOverlap(root, target))
          )
            blockers.push(activity.done);
        }),
      );
    }

    return blockers;
  }

  private workspaceIdentityDrainableWork(): Promise<unknown>[] {
    return [
      ...this.pendingEntries.values(),
      ...this.pendingEnvironmentEnsures.values(),
      ...this.pendingEnvironmentShutdowns.values(),
      ...[...this.pendingEnvironmentProvisions.values()].map(
        (pending) => pending.done,
      ),
      ...this.pendingWorkspaceRefreshes.values(),
      ...[...this.workspaceCommands.values()]
        .filter((activity) => activity.admitted && activity.unscopedWriter)
        .map((activity) => activity.done),
    ];
  }

  private async drainWorkspaceIdentityBlockers(root: string): Promise<void> {
    const awaited = new Set<Promise<unknown>>();
    let timedOut = false;
    let expire!: () => void;

    const expired = new Promise<void>((resolve) => {
      expire = resolve;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      expire();
    }, this.options.workspaceIdentityDrainTimeoutMs ?? WORKSPACE_IDENTITY_DRAIN_TIMEOUT_MS);

    try {
      while (!timedOut) {
        const overlapping = await this.overlappingWorkspaceCommands(root);

        const work = [
          ...this.workspaceIdentityDrainableWork(),
          ...overlapping,
        ].filter((pending) => !awaited.has(pending));

        if (work.length === 0) return;

        for (const pending of work) awaited.add(pending);
        await Promise.race([Promise.allSettled(work), expired]);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private assertNoOverlappingWorkspaceIdentityAdmission(root: string): void {
    if (
      [...this.workspaceIdentityAdmissions].some((held) =>
        this.workspacePathsOverlap(held, root),
      )
    )
      throw new ExpectedCommandDispatchError(
        "workspace_identity_busy",
        "Workspace identity preparation is already active",
      );
  }

  async withWorkspaceIdentityAdmission<T>(
    workspacePath: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const root = await realpath(workspacePath);

    this.assertNoOverlappingWorkspaceIdentityAdmission(root);
    await this.drainWorkspaceIdentityBlockers(root);
    this.assertNoOverlappingWorkspaceIdentityAdmission(root);
    this.workspaceIdentityAdmissions.add(root);

    try {
      if ((this.options.workspaceUnscopedWriterActivity?.() ?? 0) > 0)
        throw new ExpectedCommandDispatchError(
          "workspace_identity_busy",
          "Terminal work prevents workspace identity preparation",
        );

      if (
        this.pendingEntries.size > 0 ||
        this.pendingEnvironmentEnsures.size > 0 ||
        this.pendingEnvironmentShutdowns.size > 0 ||
        this.pendingEnvironmentProvisions.size > 0 ||
        this.pendingWorkspaceRefreshes.size > 0
      )
        throw new ExpectedCommandDispatchError(
          "workspace_identity_busy",
          "Pending workspace provisioning prevents identity preparation",
        );

      const entries = [...this.entries.values()].filter((entry) =>
        this.entryHasActiveEnvironmentWork(entry),
      );

      for (let start = 0; start < entries.length; start += 8) {
        const targets = await Promise.all(
          entries
            .slice(start, start + 8)
            .map((entry) => this.workspaceCommandRealPath(entry.path)),
        );

        if (targets.some((target) => this.workspacePathsOverlap(root, target)))
          throw new ExpectedCommandDispatchError(
            "workspace_identity_busy",
            "Workspace identity preparation requires its runtime and terminals to be idle",
          );
      }

      if (
        [...this.workspaceCommands.values()].some(
          (activity) => activity.admitted && activity.unscopedWriter,
        )
      )
        throw new ExpectedCommandDispatchError(
          "workspace_identity_busy",
          "Unscoped plugin work prevents workspace identity preparation",
        );

      if ((await this.overlappingWorkspaceCommands(root)).length > 0)
        throw new ExpectedCommandDispatchError(
          "workspace_identity_busy",
          "Workspace commands are still active",
        );

      return await work();
    } finally {
      this.workspaceIdentityAdmissions.delete(root);
    }
  }

  get(environmentId: string): RuntimeEntry | undefined {
    return this.entries.get(environmentId);
  }

  async getOrAwait(environmentId: string): Promise<RuntimeEntry | undefined> {
    const existing = this.entries.get(environmentId);

    if (existing) {
      return existing;
    }

    const pending = this.pendingEntries.get(environmentId);

    if (pending) {
      return pending;
    }

    return undefined;
  }

  private enqueueThreadControl<T>(
    threadId: string,
    work: () => T | PromiseLike<T>,
  ): Promise<T> {
    return runInSerialLane(this.threadControlTails, threadId, work);
  }

  async releaseThreadFromOtherEnvironments(
    args: ReleaseThreadFromOtherEnvironmentsArgs,
  ): Promise<ReleaseThreadFromOtherEnvironmentsResult> {
    await this.waitForThreadCommandsInOtherEnvironments(args);

    return this.enqueueThreadControl(args.threadId, () =>
      this.releaseThreadFromOtherEnvironmentsOnce(args),
    );
  }

  private async waitForThreadCommandsInOtherEnvironments(args: {
    environmentId: string;
    threadId: string;
  }): Promise<void> {
    for (;;) {
      const inFlightOldCommands = [
        ...this.inFlightThreadCommandCompletionsByEnvironmentId.entries(),
      ].flatMap(([environmentId, commandsByThreadId]) =>
        environmentId === args.environmentId
          ? []
          : [...(commandsByThreadId.get(args.threadId) ?? [])],
      );

      if (inFlightOldCommands.length === 0) {
        return;
      }

      await Promise.all(inFlightOldCommands);
    }
  }

  private async releaseThreadFromOtherEnvironmentsOnce(
    args: ReleaseThreadFromOtherEnvironmentsArgs,
  ): Promise<ReleaseThreadFromOtherEnvironmentsResult> {
    const staleEntries = [...this.entries.values()].filter(
      (entry) =>
        entry.environmentId !== args.environmentId &&
        entry.runtime.hasThread(args.threadId),
    );

    const keptEntries =
      args.activeTurn === "interrupt"
        ? []
        : staleEntries.filter(
            (entry) => entry.runtime.getActiveTurnId(args.threadId) !== null,
          );

    const releasedEntries = staleEntries.filter(
      (entry) => !keptEntries.includes(entry),
    );

    const stopResults = await Promise.all(
      releasedEntries.map((entry) =>
        entry.runtime.stopThread({
          threadId: args.threadId,
          ...(args.forceForUpdate
            ? { forceForUpdate: args.forceForUpdate }
            : {}),
        }),
      ),
    );

    const providerCheckpointIds = new Set(
      stopResults.flatMap((result) =>
        result.providerCheckpointId === null
          ? []
          : [result.providerCheckpointId],
      ),
    );

    return {
      activeTurnEnvironmentIds: keptEntries.map((entry) => entry.environmentId),
      providerCheckpointId:
        providerCheckpointIds.size === 1
          ? (providerCheckpointIds.values().next().value ?? null)
          : null,
      releasedEnvironmentIds: releasedEntries.map(
        (entry) => entry.environmentId,
      ),
    };
  }

  listThreadOwnerEntries(threadId: string): RuntimeEntry[] {
    return [...this.entries.values()].filter((entry) =>
      entry.runtime.hasThread(threadId),
    );
  }

  markTerminalActive(environmentId: string, terminalId: string): void {
    this.entries.get(environmentId)?.terminals.add(terminalId);
  }

  markTerminalInactive(environmentId: string, terminalId: string): void {
    this.entries.get(environmentId)?.terminals.delete(terminalId);
  }

  async retainEnvironmentForThreadCommand(
    environmentId: string,
    threadId: string,
  ): Promise<() => void> {
    return this.enqueueThreadControl(threadId, () => {
      const commandsByThreadId =
        this.inFlightThreadCommandsByEnvironmentId.get(environmentId) ??
        new Map<string, number>();

      commandsByThreadId.set(
        threadId,
        (commandsByThreadId.get(threadId) ?? 0) + 1,
      );
      this.inFlightThreadCommandsByEnvironmentId.set(
        environmentId,
        commandsByThreadId,
      );

      let resolveCompletion!: () => void;

      const completion = new Promise<void>((resolve) => {
        resolveCompletion = resolve;
      });

      const completionsByThreadId =
        this.inFlightThreadCommandCompletionsByEnvironmentId.get(
          environmentId,
        ) ?? new Map<string, Set<Promise<void>>>();

      const completions =
        completionsByThreadId.get(threadId) ?? new Set<Promise<void>>();

      completions.add(completion);
      completionsByThreadId.set(threadId, completions);
      this.inFlightThreadCommandCompletionsByEnvironmentId.set(
        environmentId,
        completionsByThreadId,
      );

      let released = false;

      return () => {
        if (released) {
          return;
        }

        released = true;

        const activeCommands =
          this.inFlightThreadCommandsByEnvironmentId.get(environmentId);

        if (activeCommands) {
          const count = activeCommands.get(threadId) ?? 0;

          if (count <= 1) {
            activeCommands.delete(threadId);
          } else {
            activeCommands.set(threadId, count - 1);
          }

          if (activeCommands.size === 0) {
            this.inFlightThreadCommandsByEnvironmentId.delete(environmentId);
          }
        }

        const activeCompletions =
          this.inFlightThreadCommandCompletionsByEnvironmentId.get(
            environmentId,
          );

        const threadCompletions = activeCompletions?.get(threadId);
        threadCompletions?.delete(completion);

        if (threadCompletions?.size === 0) {
          activeCompletions?.delete(threadId);
        }

        if (activeCompletions?.size === 0) {
          this.inFlightThreadCommandCompletionsByEnvironmentId.delete(
            environmentId,
          );
        }

        resolveCompletion();
      };
    });
  }

  listActiveThreads(): HostDaemonActiveThread[] {
    const activeThreads: HostDaemonActiveThread[] = [];

    for (const entry of this.entries.values()) {
      for (const threadId of entry.runtime.getLiveThreadIds()) {
        activeThreads.push({
          threadId,
        });
      }
    }

    return activeThreads;
  }

  listOpenBackgroundWork(): RuntimeOpenBackgroundWork[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.runtime.listOpenBackgroundWork(),
    );
  }

  listLoadedEnvironments(): HostDaemonLoadedEnvironment[] {
    return [...this.entries.keys()].map((environmentId) => ({
      environmentId,
    }));
  }

  async reapIdleProviderSessions(
    args: RuntimeManagerReapIdleProviderSessionsArgs,
  ): Promise<RuntimeManagerReapIdleProviderSessionsResult> {
    const reapedSessions: RuntimeManagerReapedIdleProviderSession[] = [];

    const retainedSessions: RuntimeManagerReapIdleProviderSessionsResult["retainedSessions"] =
      [];

    for (const entry of this.entries.values()) {
      const result = await entry.runtime.reapIdleProviderSessions({
        ...args,
        ...(args.idleForMs > 120_000 && {
          idleLimitMsByProvider: { codex: 120_000 },
        }),
        runThreadExclusive: (threadId, work) =>
          this.enqueueThreadControl(threadId, () => {
            if (this.options.hasPendingInteractiveRequest?.(threadId)) {
              retainedSessions.push({
                environmentId: entry.environmentId,
                threadId,
                providerId: null,
                processId: null,
                reason: "pending-answer",
                idleForMs: null,
              });

              return null;
            }

            if (this.entryHasInFlightThreadCommand(entry, threadId)) {
              retainedSessions.push({
                environmentId: entry.environmentId,
                threadId,
                providerId: null,
                processId: null,
                reason: "command-in-flight",
                idleForMs: null,
              });

              return null;
            }

            return work();
          }),
      });

      for (const session of result.retainedSessions) {
        retainedSessions.push({
          ...session,
          environmentId: entry.environmentId,
        });
      }

      for (const session of result.reapedSessions) {
        reapedSessions.push({
          ...session,
          environmentId: entry.environmentId,
        });
      }
    }

    return { reapedSessions, retainedSessions };
  }

  getShellEnv(): NonNullable<AgentRuntimeOptions["shellEnv"]> {
    return (
      this.options.applyMachineEnvironment?.(this.baseShellEnv) ?? {
        ...this.baseShellEnv,
      }
    );
  }

  async replaceBaseShellEnv(
    shellEnv: NonNullable<AgentRuntimeOptions["shellEnv"]>,
  ): Promise<void> {
    if (shellEnvEquals(this.baseShellEnv, shellEnv)) {
      return;
    }

    this.baseShellEnv = { ...shellEnv };
    this.shellEnvGeneration += 1;
    this.providerInstallationGate.clear();
    await Promise.all([
      ...this.pendingMaintenanceShutdowns,
      this.shutdownProviderMaintenanceRuntime(),
    ]);
    await this.evictIdleRuntimeEntries();
  }

  private getInjectedSkillsLogger(): InjectedSkillsLogger | undefined {
    return this.options.logger;
  }

  private async resolveRuntimeSkillConfig(
    args: EnsureEnvironmentArgs,
  ): Promise<RuntimeSkillConfig | null> {
    if (args.injectedSkillSources === undefined) {
      return null;
    }

    if (args.injectedSkillSources.length === 0) {
      return {
        catalogHash: EMPTY_SKILL_CATALOG_HASH,
        skillRoots: [],
      };
    }

    if (!this.options.dataDir) {
      throw new Error("Runtime skill staging requires a host dataDir");
    }

    return stageInjectedSkillSources({
      dataDir: this.options.dataDir,
      collectLocalTree: collectIsolatedLocalSkillSource,
      useLocalSkillTreeMemo: true,
      injectedSkillSources: args.injectedSkillSources,
      ...(this.options.fetchSkillTree !== undefined
        ? { fetchSkillTree: this.options.fetchSkillTree }
        : {}),
      logger: this.getInjectedSkillsLogger(),
    });
  }

  private entryHasActiveRuntimeWork(
    entry: RuntimeEntry,
    scope: WorkerUpdateScope = "runtime",
  ): boolean {
    return (
      (scope === "runtime" && entry.terminals.size > 0) ||
      entry.runtime.getLiveThreadIds().length > 0 ||
      entry.runtime.hasOpenBackgroundWork()
    );
  }

  private hasInFlightThreadCommand(
    entry: RuntimeEntry,
    excludingThreadId?: string,
  ): boolean {
    const commandsByThreadId = this.inFlightThreadCommandsByEnvironmentId.get(
      entry.environmentId,
    );

    if (!commandsByThreadId) {
      return false;
    }

    return [...commandsByThreadId.keys()].some(
      (threadId) => threadId !== excludingThreadId,
    );
  }

  private entryHasInFlightThreadCommand(
    entry: RuntimeEntry,
    threadId: string,
  ): boolean {
    return (
      this.inFlightThreadCommandsByEnvironmentId
        .get(entry.environmentId)
        ?.has(threadId) ?? false
    );
  }

  private entryHasActiveEnvironmentWork(entry: RuntimeEntry): boolean {
    return (
      this.entryHasActiveRuntimeWork(entry) ||
      this.hasInFlightThreadCommand(entry)
    );
  }

  private async cleanupUnusedInjectedSkillStagingDirs(
    pendingCatalogHashes: readonly string[],
  ): Promise<void> {
    if (!this.options.dataDir) {
      return;
    }

    try {
      releaseIdleSkillAttachments(
        this.options.dataDir,
        new Set(this.listActiveThreads().map((t) => t.threadId)),
        this.getInjectedSkillsLogger(),
      );
      await cleanupInjectedSkillStagingDirs({
        dataDir: this.options.dataDir,
        keepCatalogHashes: [
          ...pendingCatalogHashes,
          ...this.pendingCatalogHashes.values(),
          ...[...this.entries.values()].flatMap((entry) => [
            ...entry.retainedSkillCatalogHashes,
            ...entry.sessionSkillCatalogHashes.values(),
          ]),
        ],
        logger: this.getInjectedSkillsLogger(),
      });
    } catch (error) {
      this.options.logger?.warn(
        {
          reason:
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : "Unable to clean injected skill staging directories",
        },
        "Failed to clean injected skill staging directories",
      );
    }
  }

  private trackEntryShutdown(entry: RuntimeEntry): Promise<void> {
    const previous = this.pendingEnvironmentShutdowns.get(entry.environmentId);

    const shutdown = (
      previous ? previous.catch(() => undefined) : Promise.resolve()
    ).then(() => entry.runtime.shutdown());

    const tracked = shutdown.finally(() => {
      if (
        this.pendingEnvironmentShutdowns.get(entry.environmentId) === tracked
      ) {
        this.pendingEnvironmentShutdowns.delete(entry.environmentId);
      }
    });

    this.pendingEnvironmentShutdowns.set(entry.environmentId, tracked);

    return tracked;
  }

  private async replaceEntryForSkillCatalog(
    args: ReplaceEntryForSkillCatalogArgs,
  ): Promise<void> {
    if (
      this.entryHasActiveRuntimeWork(args.entry) ||
      this.hasInFlightThreadCommand(args.entry, args.targetThreadId)
    ) {
      throw new SkillCatalogConflictError({
        environmentId: args.entry.environmentId,
        activeCatalogHash: args.entry.skillCatalogHash,
        requestedCatalogHash: args.skillConfig.catalogHash,
      });
    }

    this.deleteRuntimeEntry(args.entry.environmentId);
    await this.trackEntryShutdown(args.entry);
    await this.cleanupUnusedInjectedSkillStagingDirs([
      args.skillConfig.catalogHash,
    ]);
  }

  private async applySkillCatalogInPlace(
    entry: RuntimeEntry,
    skillConfig: RuntimeSkillConfig,
  ): Promise<boolean> {
    const result = await entry.runtime.reconfigureSkillRoots({
      skillRoots: skillConfig.skillRoots,
    });

    if (!result.appliedToEveryProvider) {
      return false;
    }

    const previousCatalogHash = entry.skillCatalogHash;
    entry.retainedSkillCatalogHashes.clear();

    if (previousCatalogHash !== null) {
      entry.retainedSkillCatalogHashes.add(previousCatalogHash);
    }

    entry.retainedSkillCatalogHashes.add(skillConfig.catalogHash);
    entry.skillCatalogHash = skillConfig.catalogHash;
    entry.skillRoots = skillConfig.skillRoots;
    await this.cleanupUnusedInjectedSkillStagingDirs([skillConfig.catalogHash]);

    return true;
  }

  private async ensureCompatibleEntry(
    args: EnsureCompatibleEntryArgs,
  ): Promise<RuntimeEntry | null> {
    if (
      args.entry.shellEnvGeneration !== this.shellEnvGeneration &&
      !this.entryHasActiveRuntimeWork(args.entry) &&
      !this.hasInFlightThreadCommand(args.entry, args.targetThreadId)
    ) {
      this.deleteRuntimeEntry(args.entry.environmentId);
      await this.trackEntryShutdown(args.entry);
      await this.cleanupUnusedInjectedSkillStagingDirs(
        args.skillConfig ? [args.skillConfig.catalogHash] : [],
      );

      return null;
    }

    if (
      args.skillConfig === null ||
      args.entry.skillCatalogHash === args.skillConfig.catalogHash ||
      (args.entry.skillCatalogHash === null &&
        args.skillConfig.skillRoots.length === 0)
    ) {
      await this.syncManagedScratchWriteRoot(args.entry);

      return args.entry;
    }

    if (await this.applySkillCatalogInPlace(args.entry, args.skillConfig)) {
      await this.syncManagedScratchWriteRoot(args.entry);

      return args.entry;
    }

    if (
      args.targetThreadId !== undefined &&
      (this.entryHasActiveRuntimeWork(args.entry) ||
        this.hasInFlightThreadCommand(args.entry, args.targetThreadId))
    ) {
      await this.syncManagedScratchWriteRoot(args.entry);
      args.entry.retainedSkillCatalogHashes.add(args.skillConfig.catalogHash);

      return {
        ...args.entry,
        skillCatalogHash: args.skillConfig.catalogHash,
        skillRoots: args.skillConfig.skillRoots,
      };
    }

    await this.replaceEntryForSkillCatalog({
      entry: args.entry,
      skillConfig: args.skillConfig,
      ...(args.targetThreadId !== undefined
        ? { targetThreadId: args.targetThreadId }
        : {}),
    });

    return null;
  }

  async invalidateProviderMaintenanceRuntime(): Promise<void> {
    this.providerInstallationGate.clear();

    try {
      await Promise.all([
        ...this.pendingMaintenanceShutdowns,
        this.shutdownProviderMaintenanceRuntime(),
      ]);
    } catch (error) {
      this.options.logger?.warn(
        { err: error },
        "Failed to shut down provider maintenance runtime during invalidation",
      );
    }
  }

  private async shutdownProviderMaintenanceRuntime(): Promise<void> {
    this.clearProviderMaintenanceIdleTimer();
    const existingRuntime = this.providerMaintenanceRuntime;
    const pendingRuntime = this.pendingProviderMaintenanceRuntime;
    this.providerMaintenanceRuntimeGeneration += 1;
    this.providerMaintenanceRuntime = null;

    if (this.pendingProviderMaintenanceRuntime === pendingRuntime) {
      this.pendingProviderMaintenanceRuntime = null;
    }

    const stopped = (async () => {
      const resolvedPendingRuntime = pendingRuntime
        ? await pendingRuntime.promise.catch(() => null)
        : null;

      if (
        resolvedPendingRuntime &&
        this.providerMaintenanceRuntime === resolvedPendingRuntime
      ) {
        this.providerMaintenanceRuntime = null;
      }

      const runtimes = [...new Set([existingRuntime, resolvedPendingRuntime])];
      await Promise.all(
        runtimes.map((runtime) => runtime?.shutdown() ?? Promise.resolve()),
      );
    })();

    this.pendingMaintenanceShutdowns.add(stopped);

    try {
      await stopped;
    } finally {
      this.pendingMaintenanceShutdowns.delete(stopped);
    }
  }

  private clearProviderMaintenanceIdleTimer(): void {
    if (this.providerMaintenanceIdleTimer === null) return;
    clearTimeout(this.providerMaintenanceIdleTimer);
    this.providerMaintenanceIdleTimer = null;
  }

  private scheduleProviderMaintenanceIdleShutdown(): void {
    this.clearProviderMaintenanceIdleTimer();

    if (
      this.providerMaintenanceActiveRequests > 0 ||
      (this.providerMaintenanceRuntime === null &&
        this.pendingProviderMaintenanceRuntime === null)
    ) {
      return;
    }

    const timeoutMs =
      this.options.providerMaintenanceIdleTimeoutMs ??
      PROVIDER_MAINTENANCE_IDLE_TIMEOUT_MS;

    this.providerMaintenanceIdleTimer = setTimeout(() => {
      this.providerMaintenanceIdleTimer = null;

      if (this.providerMaintenanceActiveRequests > 0) return;
      void this.shutdownProviderMaintenanceRuntime().catch((error) => {
        this.options.logger?.warn(
          { err: error },
          "Failed to shut down idle provider maintenance runtime",
        );
      });
    }, timeoutMs);
    this.providerMaintenanceIdleTimer.unref();
  }

  private async evictIdleRuntimeEntries(): Promise<void> {
    const idleEntries = [...this.entries.values()].filter(
      (entry) => !this.entryHasActiveEnvironmentWork(entry),
    );

    for (const entry of idleEntries) {
      this.deleteRuntimeEntry(entry.environmentId);
    }

    await Promise.all(
      idleEntries.map((entry) => this.trackEntryShutdown(entry)),
    );
    await this.cleanupUnusedInjectedSkillStagingDirs([]);
  }

  async ensureProviderMaintenanceRuntime(args: {
    dataDir: string;
  }): Promise<AgentRuntime> {
    if (this.providerMaintenanceRuntime) {
      return this.providerMaintenanceRuntime;
    }

    if (this.pendingProviderMaintenanceRuntime) {
      return this.pendingProviderMaintenanceRuntime.promise;
    }

    const generation = this.providerMaintenanceRuntimeGeneration;
    let pendingRuntime!: PendingProviderMaintenanceRuntime;

    const promise = Promise.resolve()
      .then(() => this.createProviderMaintenanceRuntime(args))
      .then((runtime) => {
        if (
          this.pendingProviderMaintenanceRuntime === pendingRuntime &&
          this.providerMaintenanceRuntimeGeneration === generation
        ) {
          this.providerMaintenanceRuntime = runtime;
        }

        return runtime;
      })
      .finally(() => {
        if (this.pendingProviderMaintenanceRuntime === pendingRuntime) {
          this.pendingProviderMaintenanceRuntime = null;
        }
      });

    pendingRuntime = {
      generation,
      promise,
    };
    this.pendingProviderMaintenanceRuntime = pendingRuntime;

    return promise;
  }

  async withProviderMaintenanceRuntime<TResult>(
    args: { dataDir: string },
    request: (runtime: AgentRuntime) => Promise<TResult>,
  ): Promise<TResult> {
    this.clearProviderMaintenanceIdleTimer();
    this.providerMaintenanceActiveRequests += 1;

    try {
      const runtime = await this.ensureProviderMaintenanceRuntime(args);

      return await request(runtime);
    } finally {
      this.providerMaintenanceActiveRequests -= 1;

      if (this.providerMaintenanceActiveRequests === 0) {
        this.scheduleProviderMaintenanceIdleShutdown();
      }
    }
  }

  async ensureEnvironment(args: EnsureEnvironmentArgs): Promise<RuntimeEntry> {
    const pending = this.pendingEnvironmentEnsures.get(args.environmentId);

    if (pending) {
      await pending;

      return this.ensureEnvironment(args);
    }

    const pendingShutdown = this.pendingEnvironmentShutdowns.get(
      args.environmentId,
    );

    if (pendingShutdown) {
      await pendingShutdown.catch(() => undefined);

      return this.ensureEnvironment(args);
    }

    const ensure = this.ensureEnvironmentOnce(args).finally(() => {
      if (this.pendingEnvironmentEnsures.get(args.environmentId) === ensure) {
        this.pendingEnvironmentEnsures.delete(args.environmentId);
      }
    });

    this.pendingEnvironmentEnsures.set(args.environmentId, ensure);

    return ensure;
  }

  private async ensureEnvironmentOnce(
    args: EnsureEnvironmentArgs,
  ): Promise<RuntimeEntry> {
    const skillConfig = await this.resolveRuntimeSkillConfig(args);
    const existing = this.entries.get(args.environmentId);

    if (existing) {
      const compatible = await this.ensureCompatibleEntry({
        entry: existing,
        skillConfig,
        ...(args.targetThreadId !== undefined
          ? { targetThreadId: args.targetThreadId }
          : {}),
      });

      if (compatible) {
        return compatible;
      }
    }

    const pending = this.pendingEntries.get(args.environmentId);

    if (pending) {
      const entry = await pending;

      const compatible = await this.ensureCompatibleEntry({
        entry,
        skillConfig,
        ...(args.targetThreadId !== undefined
          ? { targetThreadId: args.targetThreadId }
          : {}),
      });

      if (compatible) {
        return compatible;
      }
    }

    const pendingProvision = this.createPendingEnvironmentProvision(
      args.environmentId,
    );

    const creation = Promise.resolve()
      .then(() =>
        this.createEntry({
          ...args,
          provisionSignal: pendingProvision.abortController.signal,
          skillConfig,
        }),
      )
      .then((entry) => {
        this.entries.set(args.environmentId, entry);

        return entry;
      })
      .finally(() => {
        this.pendingEntries.delete(args.environmentId);
        this.pendingCatalogHashes.delete(args.environmentId);
        this.clearPendingEnvironmentProvision(
          args.environmentId,
          pendingProvision,
        );
      });

    pendingProvision.done = creation;
    this.pendingEntries.set(args.environmentId, creation);

    if (skillConfig !== null) {
      this.pendingCatalogHashes.set(
        args.environmentId,
        skillConfig.catalogHash,
      );
    }

    return creation;
  }

  async refreshEnvironmentWorkspace(
    args: RefreshEnvironmentWorkspaceArgs,
  ): Promise<HostWorkspace> {
    const pending = this.pendingWorkspaceRefreshes.get(args.environmentId);

    if (pending) {
      return pending;
    }

    const refresh = this.refreshEnvironmentWorkspaceOnce(args).finally(() => {
      if (this.pendingWorkspaceRefreshes.get(args.environmentId) === refresh) {
        this.pendingWorkspaceRefreshes.delete(args.environmentId);
      }
    });

    this.pendingWorkspaceRefreshes.set(args.environmentId, refresh);

    return refresh;
  }

  private async refreshEnvironmentWorkspaceOnce(
    args: RefreshEnvironmentWorkspaceArgs,
  ): Promise<HostWorkspace> {
    const entry = await this.getOrAwait(args.environmentId);

    if (entry && entry.path !== args.workspacePath) {
      throw new Error(
        `Cannot refresh environment ${args.environmentId} at ${args.workspacePath}; it is bound to ${entry.path}`,
      );
    }

    const workspace = await this.provisionHostWorkspace(args.provision);

    if (workspace.path !== args.workspacePath) {
      throw new Error(
        `Workspace refresh for ${args.environmentId} returned ${workspace.path}, not ${args.workspacePath}`,
      );
    }

    if (entry) {
      entry.workspace = workspace;
    }

    return workspace;
  }

  async cancelEnvironmentProvision(
    args: CancelEnvironmentProvisionArgs,
  ): Promise<CancelEnvironmentProvisionResult> {
    const pending = this.pendingEnvironmentProvisions.get(args.environmentId);

    if (!pending) {
      return { aborted: false };
    }

    pending.abortController.abort(
      new WorkspaceError(
        "provision_cancelled",
        "Environment provisioning was cancelled",
      ),
    );

    return { aborted: true };
  }

  private createPendingEnvironmentProvision(
    environmentId: string,
  ): PendingEnvironmentProvision {
    const pending: PendingEnvironmentProvision = {
      abortController: new AbortController(),
      done: Promise.resolve(),
    };

    this.pendingEnvironmentProvisions.set(environmentId, pending);

    return pending;
  }

  private clearPendingEnvironmentProvision(
    environmentId: string,
    pending: PendingEnvironmentProvision,
  ): void {
    if (this.pendingEnvironmentProvisions.get(environmentId) === pending) {
      this.pendingEnvironmentProvisions.delete(environmentId);
    }
  }

  private async shutDownEntry(
    environmentId: string,
  ): Promise<RuntimeEntry | undefined> {
    const existing = this.entries.get(environmentId);
    const pending = this.pendingEntries.get(environmentId);
    let entry = existing;

    if (!entry && pending) {
      try {
        entry = await pending;
      } catch {
        entry = undefined;
      }
    }

    if (!entry) {
      return undefined;
    }

    this.deleteRuntimeEntry(environmentId);
    await this.trackEntryShutdown(entry);

    return entry;
  }

  async forgetEnvironment(environmentId: string): Promise<void> {
    const entry = await this.shutDownEntry(environmentId);

    if (!entry) {
      return;
    }

    await this.cleanupUnusedInjectedSkillStagingDirs([]);
  }

  async shutdownAll(): Promise<void> {
    for (const pending of this.pendingEnvironmentProvisions.values()) {
      pending.abortController.abort();
    }

    await Promise.allSettled([
      ...[...this.pendingEnvironmentProvisions.values()].map(
        (pending) => pending.done,
      ),
      ...this.pendingEnvironmentEnsures.values(),
      ...this.pendingWorkspaceRefreshes.values(),
    ]);

    const entries = [...this.entries.values()];

    for (const pending of this.pendingEntries.values()) {
      try {
        entries.push(await pending);
      } catch {}
    }

    this.entries.clear();
    this.entryWriteRootsByEnvironmentId.clear();
    this.pendingEntries.clear();

    await Promise.allSettled([
      ...this.pendingEnvironmentShutdowns.values(),
      ...entries.map((entry) => this.trackEntryShutdown(entry)),
    ]);
    await this.hostBridgePool?.shutdown();

    await Promise.all([
      ...this.pendingMaintenanceShutdowns,
      this.shutdownProviderMaintenanceRuntime(),
    ]);
    await this.stopWatchingDataDirSkillsRoot();
    this.stopWatchingDataDirSkillsRoot = STOP_WATCHING;
    await this.cleanupUnusedInjectedSkillStagingDirs([]);
  }

  private buildUnexpectedProviderExitEvents(
    info: AgentRuntimeProcessExitInfo,
  ): ThreadEvent[] {
    const message = buildProviderProcessExitMessage(info);
    const detail = buildProviderProcessExitDetail(info);
    const events: ThreadEvent[] = [];

    for (const thread of info.threads) {
      if (thread.activeTurnId === null) {
        if (thread.pendingTurnStart) {
          events.push({
            type: "system/error",
            threadId: thread.threadId,
            scope: threadScope(),
            code: "provider_process_exited",
            message,
            ...(thread.pendingRequestId === undefined
              ? {}
              : { requestId: thread.pendingRequestId }),
            ...(detail ? { detail } : {}),
          });
        }

        continue;
      }

      if (thread.providerThreadId === null) {
        continue;
      }

      events.push({
        type: "turn/completed",
        threadId: thread.threadId,
        providerThreadId: thread.providerThreadId,
        scope: turnScope(thread.activeTurnId),
        status: "failed",
        error: { message },
      });
      events.push({
        type: "system/error",
        threadId: thread.threadId,
        scope: turnScope(thread.activeTurnId),
        code: "provider_process_exited",
        message,
        ...(detail ? { detail } : {}),
      });
    }

    return events;
  }

  private async createProviderMaintenanceRuntime(args: {
    dataDir: string;
  }): Promise<AgentRuntime> {
    const workspacePath = path.join(
      args.dataDir,
      PROVIDER_MAINTENANCE_WORKSPACE_DIR,
    );

    await mkdir(workspacePath, { recursive: true });

    let runtime: AgentRuntime | null = null;
    const shellEnv = this.getShellEnv();
    const providerProcessEnv = providerProcessEnvFromShellEnv(shellEnv);
    runtime = this.createRuntime({
      workspacePath,
      additionalWorkspaceWriteRoots: [],
      ...(providerProcessEnv ? { env: providerProcessEnv } : {}),
      shellEnv,
      threadStorageRootPath: this.options.threadStorageRootPath ?? undefined,
      bridgeBundleDir: this.options.bridgeBundleDir,
      containProviderProcess: this.options.containProviderProcess,
      onEvent: (event) => {
        this.options.onStderr?.(
          `Dropping provider maintenance event ${event.type}; no environment owns provider-only maintenance commands.`,
          event.threadId,
        );
      },
      onToolCall:
        this.options.onToolCall ??
        (async () => ({
          contentItems: [],
          success: true,
        })),
      onInteractiveRequest: this.options.onInteractiveRequest,
      onThreadDetached: this.options.onThreadDetached,
      onStderr: this.options.onStderr,
      onProcessExit: (info) => {
        if (
          runtime &&
          this.providerMaintenanceRuntime === runtime &&
          runtime.listRunningProviders().length === 0
        ) {
          this.providerMaintenanceRuntime = null;
        }

        this.options.onProcessExit?.(info);
      },
    });

    return runtime;
  }

  private async createEntry(args: CreateEntryArgs): Promise<RuntimeEntry> {
    const provision =
      args.provision ??
      (args.workspacePath ? { path: args.workspacePath } : null);

    if (!provision) {
      throw new Error(
        `Missing workspace path for environment ${args.environmentId}`,
      );
    }

    if (args.validateCheckout) await args.validateCheckout(provision.path);

    if (args.setupScriptTimeoutMs != null) {
      await runSetupScript({
        workspacePath: provision.path,
        timeoutMs: args.setupScriptTimeoutMs,
        contributedEnv: args.setupContributedEnv,
        shellPath: this.getShellEnv().PATH,
        signal: args.provisionSignal,
        onProgress: provision.onProgress,
      });
    }

    const workspace = await this.provisionHostWorkspace({
      ...provision,
      signal: args.provisionSignal,
    });

    if (args.validateCheckout) await args.validateCheckout(workspace.path);

    const [workspaceWriteRoots, managedScratchRootPath] = await Promise.all([
      workspace.getAdditionalWorkspaceWriteRoots(),
      this.resolveManagedScratchRootPath(),
    ]);

    const repository = workspace.isWorktree
      ? (workspaceWriteRoots.find(
          (root) => path.basename(root) === "objects",
        ) ?? null)
      : workspace.isGitRepo
        ? path.join(workspace.path, ".git", "objects")
        : null;

    const additionalWorkspaceWriteRoots = this.runtimeWorkspaceWriteRoots({
      managedScratchRootPath,
      threadStorageRootPath: this.options.threadStorageRootPath,
      workspaceRoots: workspaceWriteRoots,
    });

    let runtime: AgentRuntime | null = null;
    const sessionSkillCatalogHashes = new Map<string, string>();
    const shellEnv = this.getShellEnv();
    const shellEnvGeneration = this.shellEnvGeneration;
    const providerProcessEnv = providerProcessEnvFromShellEnv(shellEnv);
    runtime = this.createRuntime({
      workspacePath: workspace.path,
      bindCliSession: this.options.bindCliSession,
      additionalWorkspaceWriteRoots,
      ...(args.skillConfig ? { skillRoots: args.skillConfig.skillRoots } : {}),
      ...(providerProcessEnv ? { env: providerProcessEnv } : {}),
      shellEnv,
      shellEnvGeneration,
      confinementKey: this.options.containProviderProcess
        ? "contained"
        : "none",
      ...(this.hostBridgePool !== null
        ? { hostBridgePool: this.hostBridgePool }
        : {}),
      threadStorageRootPath: this.options.threadStorageRootPath ?? undefined,
      bridgeBundleDir: this.options.bridgeBundleDir,
      containProviderProcess: this.options.containProviderProcess,
      onEvent: (event) => {
        this.edits.observe(args.environmentId, repository, event);
        this.options.onEvent?.({
          environmentId: args.environmentId,
          event,
        });
      },
      onToolCall:
        this.options.onToolCall ??
        (async () => ({
          contentItems: [],
          success: true,
        })),
      onInteractiveRequest: this.options.onInteractiveRequest,
      onToolImageReady: this.options.onToolImageReady,
      onThreadAttached: ({ threadId }) => {
        const activeHash =
          this.entries.get(args.environmentId)?.skillCatalogHash ??
          args.skillConfig?.catalogHash ??
          null;

        if (activeHash !== null) {
          sessionSkillCatalogHashes.set(threadId, activeHash);
        }
      },
      onThreadDetached: (info) => {
        if (this.options.dataDir)
          releaseThreadSkillAttachments(
            this.options.dataDir,
            info.threadId,
            this.getInjectedSkillsLogger(),
          );

        if (sessionSkillCatalogHashes.delete(info.threadId)) {
          void this.cleanupUnusedInjectedSkillStagingDirs([]);
        }

        this.options.onThreadDetached?.(info);
      },
      onStderr: this.options.onStderr,
      onProviderRecovery: (hint) => {
        this.options.logger?.debug(
          {
            environmentId: args.environmentId,
            providerId: hint.providerId,
            threadId: hint.threadId,
            kind: hint.kind,
            retryable: hint.retryable,
            message: hint.message,
          },
          "Provider bridge raised a recovery hint",
        );
      },
      onProcessExit: (info) => {
        let releasedHash = false;

        for (const thread of info.threads) {
          if (this.options.dataDir)
            releaseThreadSkillAttachments(
              this.options.dataDir,
              thread.threadId,
              this.getInjectedSkillsLogger(),
            );

          if (sessionSkillCatalogHashes.delete(thread.threadId)) {
            releasedHash = true;
          }
        }

        if (releasedHash) {
          void this.cleanupUnusedInjectedSkillStagingDirs([]);
        }

        if (!info.expected) {
          for (const event of this.buildUnexpectedProviderExitEvents(info)) {
            this.options.onEvent?.({
              environmentId: args.environmentId,
              event,
            });
          }
        }

        const current = this.entries.get(args.environmentId);

        if (
          !info.expected &&
          current?.runtime === runtime &&
          runtime.listRunningProviders().length === 0
        ) {
          this.deleteRuntimeEntry(args.environmentId);
        }

        this.options.onProcessExit?.(info);
      },
    });

    this.entryWriteRootsByEnvironmentId.set(args.environmentId, {
      workspaceRoots: workspaceWriteRoots,
      managedScratchRootPath,
    });

    return {
      environmentId: args.environmentId,
      runtime,
      sessionSkillCatalogHashes,
      shellEnvGeneration,
      skillCatalogHash: args.skillConfig?.catalogHash ?? null,
      skillRoots: args.skillConfig?.skillRoots ?? [],
      retainedSkillCatalogHashes: new Set(
        args.skillConfig ? [args.skillConfig.catalogHash] : [],
      ),
      terminals: new Set<string>(),
      workspace,
      path: workspace.path,
    };
  }

  setThreadCatalogRevision(
    threadId: string,
    catalogRevision: string | undefined,
  ): void {
    if (catalogRevision === undefined) {
      this.threadCatalogRevisions.delete(threadId);
    } else {
      this.threadCatalogRevisions.set(threadId, catalogRevision);
    }
  }

  getThreadCatalogRevision(threadId: string): string | undefined {
    return this.threadCatalogRevisions.get(threadId);
  }

  clearThreadCatalogRevision(threadId: string): void {
    this.threadCatalogRevisions.delete(threadId);
  }

  private provisionHostWorkspace(
    provision: ProvisionWorkspaceArgs,
  ): Promise<HostWorkspace> {
    return this.provisionWorkspace({
      ...provision,
      ...userExecutableProcessOptions(this.getShellEnv()),
    });
  }

  private ensureDataDirSkillsWatcher(): void {
    if (
      !this.hostWatcher?.watchDataDirSkillsRoot ||
      this.stopWatchingDataDirSkillsRoot !== STOP_WATCHING
    ) {
      return;
    }

    const dataDirSkillsRootPath = this.options.dataDirSkillsRootPath;

    if (!dataDirSkillsRootPath) {
      return;
    }

    this.stopWatchingDataDirSkillsRoot =
      this.hostWatcher.watchDataDirSkillsRoot({
        dataDirSkillsRootPath,
        onChange: (event) => {
          this.options.onInjectedSkillsChanged?.({
            changedPaths: event.changedPaths,
            sourceType: event.sourceType,
          });
        },
        onWatchError: (error) => {
          this.options.onDataDirSkillsWatchError?.({
            error,
          });
        },
      });
  }
}
