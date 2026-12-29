import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  sanitizeInheritedChildProcessEnv,
  spawnManagedProcess,
  type ManagedProcess,
} from "@omnyo/process-utils";
import {
  createProviderForId,
  pickDeclaredBridgeEnv,
  type BridgeProtocolAdapter,
  type CreateBridgeAdapterOptions,
} from "./bridge-protocol-adapter.js";
import {
  bridgeLaunchProcessKey,
  canPoolBridgeLaunchOnHost,
  canReconfigurePooledSkillRoots,
  hostBridgePoolKey,
  providerProcessKey,
} from "./bridge-launch-process-key.js";
import {
  getJsonRpcStringParam,
  ignoredJsonRpcResultSchema,
  parseJsonRpcLine,
  PROVIDER_BRIDGE_RECORD_DIR_ENV,
  PROVIDER_TOOL_CALL_CANCELLED_METHOD,
  readBoundedLines,
  sendJsonRpcError,
  settleJsonRpcResponse,
  type JsonRpcObject,
  type PendingJsonRpcRequest,
  sendJsonRpcRequest,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { RuntimeProviderIdentityState } from "./runtime-thread-identity.js";
import type {
  AgentRuntimeBridgeLaunch,
  AgentRuntimeOptions,
  AgentRuntimeProcessExitThreadState,
  AgentRuntimeSkillRoot,
} from "./types.js";

export interface RuntimeProviderProcess extends ManagedProcess {
  adapter: BridgeProtocolAdapter;
  bridgeLaunchKey: string;
  expectedShutdownExpectations: number;
  exitFinalized: Promise<void>;
  identity: RuntimeProviderIdentityState;
  interactiveRequestScope: string;
  pending: Map<string | number, PendingJsonRpcRequest>;
  poolKey?: string;
  processKey: string;
  providerId: string;
  stderrLineTail: Buffer;
  stderrTail: Buffer;
}

interface RuntimeProviderProcessLineArgs {
  line: string;
  parsedLine?: ReturnType<typeof parseJsonRpcLine>;
  providerProcess: RuntimeProviderProcess;
}

export interface RuntimeProviderThreadDetachment {
  reason: "provider-exited" | "runtime-shutdown";
  threadId: string;
}

interface RuntimeProviderProcessManagerArgs {
  additionalWorkspaceWriteRoots: readonly string[];
  confinementKey?: string;
  createAdapter?: (
    providerId: string,
    options: CreateBridgeAdapterOptions,
  ) => BridgeProtocolAdapter;
  bridgeBundleDir: string | undefined;
  bridgeNodeEnv?: Record<string, string>;
  bridgeNodeExecutablePath?: string;
  captureThreadExitState: (
    threadId: string,
  ) => AgentRuntimeProcessExitThreadState;
  containProviderProcess: AgentRuntimeOptions["containProviderProcess"];
  createProviderIdentityState: (
    providerId: string,
  ) => RuntimeProviderIdentityState;
  env: Record<string, string> | undefined;
  getNextRequestId: () => number;
  handleStdoutLine: (args: RuntimeProviderProcessLineArgs) => void;
  hostBridgePool?: HostProviderBridgePool;
  onProcessExit: AgentRuntimeOptions["onProcessExit"];
  onProviderThreadDetached: (args: RuntimeProviderThreadDetachment) => void;
  onStderr: AgentRuntimeOptions["onStderr"];
  resolveAppThreadIdForProviderThread?: (args: {
    providerState: RuntimeProviderIdentityState;
    providerThreadId: string | undefined;
  }) => string | undefined;
  shellEnvGeneration?: number;
  skillRoots: readonly AgentRuntimeSkillRoot[];
  workspacePath: string;
}

interface EnsureRuntimeProviderArgs {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  skillRoots?: readonly AgentRuntimeSkillRoot[];
  processKey: string;
  providerId: string;
}

interface RequireRuntimeProviderProcessArgs {
  processKey: string;
  providerId: string;
}

interface ShutdownRuntimeProviderArgs {
  processKey: string;
  providerId: string;
  timeoutMs?: number;
}

interface CleanupFailedStartupArgs {
  processKey: string;
  providerId: string;
  providerProcess: RuntimeProviderProcess;
  startupError: Error;
}

interface TerminateProviderProcessArgs {
  providerProcess: RuntimeProviderProcess;
  timeoutMs?: number;
}

export interface RekeyedProviderProcess {
  fromProcessKey: string;
  toProcessKey: string;
}

export interface ReconfigureProviderSkillRootsResult {
  rekeyedProcesses: RekeyedProviderProcess[];
  unappliedProcessCount: number;
}

interface SpawnProviderArgs {
  adapter: BridgeProtocolAdapter;
  bridgeLaunchKey: string;
  cwd: string;
  env: Record<string, string> | undefined;
  onStderr: AgentRuntimeOptions["onStderr"];
  onStdoutLine: (line: string, providerProcess: RuntimeProviderProcess) => void;
  onError: (err: Error, providerProcess: RuntimeProviderProcess) => void;
  onExit: (
    status: ProviderProcessExitStatus,
    providerProcess: RuntimeProviderProcess,
  ) => void;
  poolKey?: string;
  processKey: string;
  providerId: string;
}

interface ProviderProcessExitStatus {
  code: number | null;
  signal: string | null;
}

interface ProviderProcessExitedErrorArgs {
  providerId: string;
  status: ProviderProcessExitStatus;
  stderrTail: Buffer;
}

const PROVIDER_STDERR_TAIL_MAX_BYTES = 4_000;

const PROVIDER_PROCESS_CLOSE_GRACE_MS = 1_000;

const BRIDGE_WORKER_MAX_OLD_SPACE_MB = 256;

class ProviderProcessExitedError extends Error {
  readonly code = "provider_process_exited";

  constructor(args: ProviderProcessExitedErrorArgs) {
    const stderr = formatProviderStderr(args.stderrTail);
    super(
      `Provider "${args.providerId}" exited unexpectedly (${formatProviderProcessExitStatus(args.status)})` +
        (stderr ? `\nstderr: ${stderr}` : ""),
    );
    this.name = "ProviderProcessExitedError";
  }
}

function withBridgeHeapLimitArgs(
  providerId: string,
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): string[] {
  const isNodeCommand =
    command === process.execPath ||
    /^node(?:\.exe)?$/iu.test(basename(command));

  if (
    !isNodeCommand ||
    /--max[-_]old[-_]space[-_]size(?:=|\s)/u.test(env.NODE_OPTIONS ?? "") ||
    args.some((arg) => /^--max[-_]old[-_]space[-_]size/u.test(arg))
  ) {
    return [...args];
  }

  const limits = [`--max-old-space-size=${BRIDGE_WORKER_MAX_OLD_SPACE_MB}`];

  if (
    providerId === "codex" &&
    !/--max[-_]semi[-_]space[-_]size(?:=|\s)/u.test(env.NODE_OPTIONS ?? "") &&
    !args.some((arg) => /^--max[-_]semi[-_]space[-_]size(?:=|$)/u.test(arg))
  ) {
    limits.push("--max-semi-space-size=4");
  }

  return [...limits, ...args];
}

function spawnProviderProcess(args: SpawnProviderArgs): RuntimeProviderProcess {
  const processConfig = args.adapter.process;

  const env: NodeJS.ProcessEnv = {
    ...sanitizeInheritedChildProcessEnv({ env: process.env }),
    ...args.env,
    ...processConfig.env,
  };

  const recordRoot = env[PROVIDER_BRIDGE_RECORD_DIR_ENV];

  if (recordRoot !== undefined && recordRoot !== "") {
    env[PROVIDER_BRIDGE_RECORD_DIR_ENV] = join(recordRoot, args.providerId);
  }

  const managed = spawnManagedProcess({
    command: processConfig.command,
    args: withBridgeHeapLimitArgs(
      args.providerId,
      processConfig.command,
      processConfig.args,
      env,
    ),
    cwd: args.cwd,
    env,
  });

  const { child } = managed;
  let finalizeExit: () => void = () => undefined;

  const exitFinalized = new Promise<void>((resolve) => {
    finalizeExit = resolve;
  });

  const providerProcess: RuntimeProviderProcess = {
    ...managed,
    adapter: args.adapter,
    bridgeLaunchKey: args.bridgeLaunchKey,
    expectedShutdownExpectations: 0,
    exitFinalized,
    interactiveRequestScope: randomUUID(),
    identity: {
      providerId: args.providerId,
      threadIds: new Set(),
    },
    pending: new Map(),
    ...(args.poolKey !== undefined ? { poolKey: args.poolKey } : {}),
    processKey: args.processKey,
    providerId: args.providerId,
    stderrLineTail: Buffer.alloc(0),
    stderrTail: Buffer.alloc(0),
  };

  readBoundedLines({
    input: child.stdout,
    onLine: (line) => {
      args.onStdoutLine(line, providerProcess);
    },
    onOverflow: (bytes) => {
      args.onStderr?.(
        `Discarded an oversized JSON-RPC line (${bytes} bytes) from provider "${args.providerId}".`,
      );
    },
  });

  child.stderr.on("data", (chunk: Buffer) => {
    consumeProviderStderrChunk({
      chunk,
      onLine: args.onStderr,
      providerProcess,
    });
  });
  child.stderr.on("end", () => {
    if (providerProcess.stderrLineTail.length === 0) {
      return;
    }

    args.onStderr?.(decodeStderrLine(providerProcess.stderrLineTail));
    providerProcess.stderrLineTail = Buffer.alloc(0);
  });

  child.on("error", (err) => {
    args.onError(err, providerProcess);
  });

  let exitStatus: ProviderProcessExitStatus | null = null;
  let closeGraceTimer: NodeJS.Timeout | null = null;
  let exitHandled = false;

  const handleExit = (status: ProviderProcessExitStatus): void => {
    if (exitHandled) return;
    exitHandled = true;

    if (closeGraceTimer !== null) {
      clearTimeout(closeGraceTimer);
    }

    try {
      args.onExit(status, providerProcess);
    } finally {
      finalizeExit();
    }
  };

  child.on("exit", (code, signal) => {
    const status = {
      code: code ?? null,
      signal: signal ?? null,
    };

    exitStatus = status;
    closeGraceTimer = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
      handleExit(status);
    }, PROVIDER_PROCESS_CLOSE_GRACE_MS);
    closeGraceTimer.unref();
  });
  child.on("close", (code, signal) => {
    handleExit(
      exitStatus ?? {
        code: code ?? null,
        signal: signal ?? null,
      },
    );
  });

  return providerProcess;
}

interface PooledBridgeOwner {
  captureThreadExitState: (
    threadId: string,
  ) => AgentRuntimeProcessExitThreadState;
  handleStdoutLine: (args: RuntimeProviderProcessLineArgs) => void;
  onProcessExit: AgentRuntimeOptions["onProcessExit"];
  onProviderThreadDetached: (args: RuntimeProviderThreadDetachment) => void;
  onProviderProcessRemoved: (poolKey: string) => void;
  onStderr: AgentRuntimeOptions["onStderr"];
  resolveAppThreadIdForProviderThread?: (args: {
    providerState: RuntimeProviderIdentityState;
    providerThreadId: string | undefined;
  }) => string | undefined;
}

interface SharedBridgeEntry {
  appliedSkillRootsKey: string | null;
  owners: Set<PooledBridgeOwner>;
  ownerSkillRoots: Map<PooledBridgeOwner, readonly AgentRuntimeSkillRoot[]>;
  poolKey: string;
  providerProcess: RuntimeProviderProcess;
  skillRootsSync: Promise<void>;
  threadOwners: Map<string, PooledBridgeOwner>;
}

function mergePooledSkillRoots(
  ownerRoots: Iterable<readonly AgentRuntimeSkillRoot[]>,
): AgentRuntimeSkillRoot[] {
  const merged = new Map<string, AgentRuntimeSkillRoot>();

  for (const roots of ownerRoots) {
    for (const root of roots) {
      const key = `${root.path}\0${root.id}`;
      const existing = merged.get(key);

      if (!existing) {
        merged.set(key, {
          ...root,
          skills: [...root.skills].sort((a, b) => a.name.localeCompare(b.name)),
        });
        continue;
      }

      const skillsByName = new Map(
        existing.skills.map((skill) => [skill.name, skill]),
      );

      for (const skill of root.skills) {
        if (!skillsByName.has(skill.name)) {
          skillsByName.set(skill.name, skill);
        }
      }

      merged.set(key, {
        ...existing,
        skills: [...skillsByName.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      });
    }
  }

  return [...merged.values()].sort(
    (left, right) =>
      left.path.localeCompare(right.path) || left.id.localeCompare(right.id),
  );
}

function skillRootsFingerprint(
  roots: readonly AgentRuntimeSkillRoot[],
): string {
  if (roots.length === 0) return "";

  return createHash("sha256").update(JSON.stringify(roots)).digest("hex");
}

export interface HostProviderBridgePoolOptions {
  createAdapter?: (
    providerId: string,
    options: CreateBridgeAdapterOptions,
  ) => BridgeProtocolAdapter;
  onStderr?: AgentRuntimeOptions["onStderr"];
  workspacePath: string;
}

function extractInboundThreadHints(message: JsonRpcObject): {
  providerThreadId?: string;
  threadId?: string;
} {
  const threadId = getJsonRpcStringParam(message, "threadId");
  const providerThreadId = getJsonRpcStringParam(message, "providerThreadId");

  return {
    ...(threadId !== undefined ? { threadId } : {}),
    ...(providerThreadId !== undefined ? { providerThreadId } : {}),
  };
}

export class HostProviderBridgePool {
  private readonly entries = new Map<string, SharedBridgeEntry>();
  private readonly starting = new Map<string, Promise<SharedBridgeEntry>>();
  private readonly retiring = new Map<string, Promise<void>>();
  private readonly options: HostProviderBridgePoolOptions;
  private nextRequestId = 1;
  private shuttingDown = false;

  constructor(options: HostProviderBridgePoolOptions) {
    this.options = options;
  }

  getNextRequestId = (): number => this.nextRequestId++;

  private ensureNeutralWorkspace(): string {
    mkdirSync(this.options.workspacePath, { recursive: true });

    return this.options.workspacePath;
  }

  async ensureSharedProcess(args: {
    bridgeBundleDir: string | undefined;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    bridgeNodeEnv?: Record<string, string>;
    bridgeNodeExecutablePath?: string;
    containProviderProcess: AgentRuntimeOptions["containProviderProcess"];
    env: Record<string, string> | undefined;
    owner: PooledBridgeOwner;
    poolKey: string;
    processKey: string;
    providerId: string;
    skillRoots: readonly AgentRuntimeSkillRoot[];
  }): Promise<SharedBridgeEntry | null> {
    if (this.shuttingDown) return null;

    const retirement = this.retiring.get(args.poolKey);

    if (retirement !== undefined) {
      await retirement;

      if (this.shuttingDown) return null;
    }

    const attachExistingOwner = async (
      entry: SharedBridgeEntry,
    ): Promise<SharedBridgeEntry> => {
      entry.owners.add(args.owner);

      if (
        canReconfigurePooledSkillRoots(args.bridgeLaunch) &&
        !hasChildProcessExited(entry.providerProcess.child)
      ) {
        await this.syncOwnerSkillRoots({
          poolKey: args.poolKey,
          owner: args.owner,
          skillRoots: args.skillRoots,
          mode: "reconfigure",
          onStderr: args.owner.onStderr,
        });
      } else {
        entry.ownerSkillRoots.set(args.owner, args.skillRoots);
      }

      return entry;
    };

    const inFlight = this.starting.get(args.poolKey);

    if (inFlight !== undefined) {
      return attachExistingOwner(await inFlight);
    }

    const existing = this.entries.get(args.poolKey);

    if (existing !== undefined) {
      if (!hasChildProcessExited(existing.providerProcess.child)) {
        return attachExistingOwner(existing);
      }

      await existing.providerProcess.exitFinalized;

      if (this.shuttingDown) return null;

      const concurrent = this.starting.get(args.poolKey);

      if (concurrent !== undefined) {
        return attachExistingOwner(await concurrent);
      }

      const restarted = this.entries.get(args.poolKey);

      if (restarted !== undefined) {
        return attachExistingOwner(restarted);
      }
    }

    const startPromise = (async (): Promise<SharedBridgeEntry> => {
      const adapterOptions: CreateBridgeAdapterOptions = {
        additionalWorkspaceWriteRoots: [],
        bridgeLaunch: args.bridgeLaunch,
        bridgeBundleDir: args.bridgeBundleDir,
        ...(args.bridgeNodeEnv !== undefined
          ? { bridgeNodeEnv: args.bridgeNodeEnv }
          : {}),
        ...(args.bridgeNodeExecutablePath !== undefined
          ? { bridgeNodeExecutablePath: args.bridgeNodeExecutablePath }
          : {}),
      };

      const adapter = (this.options.createAdapter ?? createProviderForId)(
        args.providerId,
        adapterOptions,
      );

      let entry!: SharedBridgeEntry;

      const providerProcess = spawnProviderProcess({
        adapter,
        bridgeLaunchKey: bridgeLaunchProcessKey(args.bridgeLaunch),
        cwd: this.ensureNeutralWorkspace(),
        env: args.env,
        onStderr: (line) => {
          if (this.shuttingDown || this.entries.get(args.poolKey) !== entry) {
            return;
          }

          (this.options.onStderr ?? args.owner.onStderr)?.(line);
        },
        onStdoutLine: (line, proc) => {
          if (this.shuttingDown || this.entries.get(args.poolKey) !== entry) {
            return;
          }

          this.handleSharedStdoutLine(entry, line, proc);
        },
        onError: (err, proc) => {
          this.handleSharedProcessError(entry, err, proc);
        },
        onExit: (status, proc) => {
          this.handleSharedProcessExit(entry, status, proc);
        },
        poolKey: args.poolKey,
        processKey: args.processKey,
        providerId: args.providerId,
      });

      entry = {
        appliedSkillRootsKey: "",
        owners: new Set([args.owner]),
        ownerSkillRoots: new Map([[args.owner, args.skillRoots]]),
        poolKey: args.poolKey,
        providerProcess,
        skillRootsSync: Promise.resolve(),
        threadOwners: new Map(),
      };

      this.entries.set(args.poolKey, entry);

      try {
        const { pid } = providerProcess.child;

        if (args.containProviderProcess !== undefined) {
          if (pid === undefined) {
            throw new Error(
              `Provider "${args.providerId}" has no process id to contain`,
            );
          }

          await args.containProviderProcess(pid);
        }

        if (hasChildProcessExited(providerProcess.child)) {
          const stderr = formatProviderStderr(
            providerProcess.stderrTail,
          )?.slice(0, 500);

          throw new Error(
            `Provider "${args.providerId}" exited during startup with ${formatChildProcessExitStatus(providerProcess.child)}` +
              (stderr ? `\nstderr: ${stderr}` : ""),
          );
        }

        for (const request of adapter.buildPostInitializeRequests()) {
          try {
            const result = await sendJsonRpcRequest({
              child: providerProcess.child,
              message: request.plan,
              pending: providerProcess.pending,
              getNextId: this.getNextRequestId,
              resultSchema: ignoredJsonRpcResultSchema,
            });

            request.onResult(result);
          } catch (error) {
            if (this.shuttingDown) return entry;

            if (request.required) throw error;
          }
        }

        const initialSkillRoots = mergePooledSkillRoots([args.skillRoots]);

        const skillRootsProbe = adapter.requests.skillsConfigure({
          skillRoots: initialSkillRoots,
        });

        if (skillRootsProbe === null) {
          entry.appliedSkillRootsKey = null;
        } else if (initialSkillRoots.length > 0) {
          await sendJsonRpcRequest({
            child: providerProcess.child,
            message: skillRootsProbe,
            pending: providerProcess.pending,
            getNextId: this.getNextRequestId,
            resultSchema: ignoredJsonRpcResultSchema,
          });
          entry.appliedSkillRootsKey = skillRootsFingerprint(initialSkillRoots);
        }
      } catch (startupError) {
        if (this.entries.get(args.poolKey) === entry) {
          this.entries.delete(args.poolKey);
          providerProcess.expectedShutdownExpectations += 1;

          for (const [, pending] of providerProcess.pending) {
            pending.reject(
              startupError instanceof Error
                ? startupError
                : new Error(String(startupError)),
            );
          }

          providerProcess.pending.clear();
          await terminateProcess({
            onStderr: this.options.onStderr ?? args.owner.onStderr,
            providerProcess,
          });
        }

        throw startupError;
      }

      return entry;
    })();

    this.starting.set(args.poolKey, startPromise);

    try {
      const entry = await startPromise;
      entry.owners.add(args.owner);

      return entry;
    } finally {
      if (this.starting.get(args.poolKey) === startPromise) {
        this.starting.delete(args.poolKey);
      }
    }
  }

  getEntry(poolKey: string): SharedBridgeEntry | undefined {
    return this.entries.get(poolKey);
  }

  hasPoolKeyOrStarting(poolKey: string): boolean {
    return this.entries.has(poolKey) || this.starting.has(poolKey);
  }

  rekeyEntry(oldPoolKey: string, newPoolKey: string): boolean {
    if (
      oldPoolKey === newPoolKey ||
      this.entries.has(newPoolKey) ||
      this.starting.has(newPoolKey)
    ) {
      return false;
    }

    const entry = this.entries.get(oldPoolKey);

    if (!entry) {
      return false;
    }

    this.entries.delete(oldPoolKey);
    entry.poolKey = newPoolKey;
    entry.providerProcess.poolKey = newPoolKey;
    this.entries.set(newPoolKey, entry);

    return true;
  }

  registerThreadOwner(
    poolKey: string,
    threadId: string,
    owner: PooledBridgeOwner,
  ): void {
    const entry = this.entries.get(poolKey);

    if (!entry) return;
    entry.owners.add(owner);
    entry.threadOwners.set(threadId, owner);
  }

  unregisterThreadOwner(
    poolKey: string,
    threadId: string,
    owner: PooledBridgeOwner,
  ): void {
    const entry = this.entries.get(poolKey);

    if (!entry) return;

    if (entry.threadOwners.get(threadId) === owner) {
      entry.threadOwners.delete(threadId);
    }
  }

  hasForeignThreads(poolKey: string, owner: PooledBridgeOwner): boolean {
    const entry = this.entries.get(poolKey);

    if (!entry) return false;

    for (const threadOwner of entry.threadOwners.values()) {
      if (threadOwner !== owner) return true;
    }

    return false;
  }

  ownerThreadCount(poolKey: string, owner: PooledBridgeOwner): number {
    const entry = this.entries.get(poolKey);

    if (!entry) return 0;
    let count = 0;

    for (const threadOwner of entry.threadOwners.values()) {
      if (threadOwner === owner) count += 1;
    }

    return count;
  }

  hasOtherOwners(poolKey: string, owner: PooledBridgeOwner): boolean {
    const entry = this.entries.get(poolKey);

    if (!entry) return false;

    for (const existingOwner of entry.owners) {
      if (existingOwner !== owner) return true;
    }

    return this.hasForeignThreads(poolKey, owner);
  }

  syncOwnerSkillRoots(args: {
    poolKey: string;
    owner: PooledBridgeOwner;
    skillRoots: readonly AgentRuntimeSkillRoot[] | null;
    mode: "configure" | "reconfigure";
    onStderr?: AgentRuntimeOptions["onStderr"];
  }): Promise<boolean> {
    const entry = this.entries.get(args.poolKey);

    if (!entry) return Promise.resolve(false);

    const run = async (): Promise<boolean> => {
      if (args.skillRoots === null) {
        entry.ownerSkillRoots.delete(args.owner);
      } else {
        entry.ownerSkillRoots.set(args.owner, args.skillRoots);
      }

      if (
        this.entries.get(args.poolKey) !== entry ||
        hasChildProcessExited(entry.providerProcess.child)
      ) {
        return false;
      }

      if (entry.appliedSkillRootsKey === null) {
        return false;
      }

      const merged = mergePooledSkillRoots(entry.ownerSkillRoots.values());
      const nextKey = skillRootsFingerprint(merged);

      if (entry.appliedSkillRootsKey === nextKey) {
        return true;
      }

      const message =
        args.mode === "reconfigure"
          ? entry.providerProcess.adapter.requests.skillsReconfigure({
              skillRoots: merged,
            })
          : entry.providerProcess.adapter.requests.skillsConfigure({
              skillRoots: merged,
            });

      if (message === null) {
        return false;
      }

      try {
        await sendJsonRpcRequest({
          child: entry.providerProcess.child,
          message,
          pending: entry.providerProcess.pending,
          getNextId: this.getNextRequestId,
          resultSchema: ignoredJsonRpcResultSchema,
        });
      } catch (error) {
        (args.onStderr ?? this.options.onStderr)?.(
          `Provider "${entry.providerProcess.providerId}" did not apply the changed skill catalog: ${error instanceof Error ? error.message : String(error)}`,
        );

        return false;
      }

      if (this.entries.get(args.poolKey) !== entry) {
        return false;
      }

      entry.appliedSkillRootsKey = nextKey;

      return true;
    };

    const resultPromise = entry.skillRootsSync.then(run, run);
    entry.skillRootsSync = resultPromise.then(
      () => undefined,
      () => undefined,
    );

    return resultPromise;
  }

  detachOwner(poolKey: string, owner: PooledBridgeOwner): void {
    const entry = this.entries.get(poolKey);

    if (!entry) return;

    for (const [threadId, threadOwner] of entry.threadOwners) {
      if (threadOwner === owner) {
        entry.threadOwners.delete(threadId);
        entry.providerProcess.identity.threadIds.delete(threadId);
      }
    }

    entry.owners.delete(owner);
    entry.ownerSkillRoots.delete(owner);
  }

  async releaseOwner(
    poolKey: string,
    owner: PooledBridgeOwner,
    timeoutMs?: number,
  ): Promise<void> {
    const entry = this.entries.get(poolKey);
    this.detachOwner(poolKey, owner);

    if (!entry) return;

    if (entry.owners.size > 0 || entry.threadOwners.size > 0) {
      if (
        entry.appliedSkillRootsKey !== null &&
        !hasChildProcessExited(entry.providerProcess.child)
      ) {
        await this.syncOwnerSkillRoots({
          poolKey,
          owner,
          skillRoots: null,
          mode: "reconfigure",
        });
      }

      return;
    }

    await this.shutdownEntry(entry, timeoutMs);
  }

  async shutdownEntry(
    entry: SharedBridgeEntry,
    timeoutMs?: number,
  ): Promise<void> {
    const existing = this.retiring.get(entry.poolKey);

    if (existing !== undefined) return existing;

    if (this.entries.get(entry.poolKey) !== entry) {
      return;
    }

    if (hasChildProcessExited(entry.providerProcess.child)) {
      await entry.providerProcess.exitFinalized;

      return;
    }

    entry.providerProcess.expectedShutdownExpectations += 1;

    const retirement = terminateProcess({
      onStderr: this.options.onStderr,
      providerProcess: entry.providerProcess,
      timeoutMs,
    }).then(async () => {
      if (hasChildProcessExited(entry.providerProcess.child)) {
        await entry.providerProcess.exitFinalized;
      }
    });

    this.retiring.set(entry.poolKey, retirement);
    await retirement.finally(() => {
      if (this.retiring.get(entry.poolKey) === retirement) {
        this.retiring.delete(entry.poolKey);
      }
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;

    const drainEntries = (): Promise<void>[] => {
      const promises: Promise<void>[] = [];

      for (const [poolKey, entry] of this.entries) {
        promises.push(
          terminateProcess({
            onStderr: this.options.onStderr,
            providerProcess: entry.providerProcess,
          }),
        );

        for (const [, pending] of entry.providerProcess.pending) {
          pending.reject(new Error("Runtime shutting down"));
        }

        entry.providerProcess.pending.clear();

        for (const [threadId, owner] of entry.threadOwners) {
          owner.onProviderThreadDetached({
            reason: "runtime-shutdown",
            threadId,
          });
        }

        for (const owner of entry.owners) {
          owner.onProviderProcessRemoved(poolKey);
        }

        entry.threadOwners.clear();
        entry.owners.clear();
        this.entries.delete(poolKey);
      }

      return promises;
    };

    const promises = drainEntries();
    await Promise.allSettled([
      ...this.starting.values(),
      ...this.retiring.values(),
      ...promises,
    ]);

    const residual = drainEntries();

    if (residual.length > 0) {
      await Promise.allSettled(residual);
    }
  }

  private resolveTargetOwner(
    entry: SharedBridgeEntry,
    message: JsonRpcObject,
  ): PooledBridgeOwner | undefined {
    const hints = extractInboundThreadHints(message);

    if (hints.threadId !== undefined) {
      const direct = entry.threadOwners.get(hints.threadId);

      if (direct !== undefined) return direct;
    }

    const providerLookupId = hints.providerThreadId ?? hints.threadId;

    if (providerLookupId !== undefined) {
      for (const owner of entry.owners) {
        const resolved = owner.resolveAppThreadIdForProviderThread?.({
          providerState: entry.providerProcess.identity,
          providerThreadId: providerLookupId,
        });

        if (resolved !== undefined) {
          return entry.threadOwners.get(resolved) ?? owner;
        }
      }
    }

    if (hints.threadId !== undefined) {
      return undefined;
    }

    if (entry.threadOwners.size === 1) {
      return [...entry.threadOwners.values()][0];
    }

    if (entry.owners.size === 1) {
      return [...entry.owners][0];
    }

    return undefined;
  }

  private handleSharedStdoutLine(
    entry: SharedBridgeEntry,
    line: string,
    providerProcess: RuntimeProviderProcess,
  ): void {
    const parsedLine = parseJsonRpcLine(line);

    if (
      parsedLine.kind === "non_json" ||
      parsedLine.kind === "invalid_json_rpc"
    ) {
      (this.options.onStderr ?? [...entry.owners][0]?.onStderr)?.(line);

      return;
    }

    if (parsedLine.kind === "response") {
      settleJsonRpcResponse({
        id: parsedLine.parsedId,
        pending: providerProcess.pending,
        response: parsedLine.parsed,
      });

      return;
    }

    if (
      parsedLine.kind === "notification" &&
      parsedLine.notificationMethod === PROVIDER_TOOL_CALL_CANCELLED_METHOD
    ) {
      for (const owner of entry.owners) {
        owner.handleStdoutLine({ line, parsedLine, providerProcess });
      }

      return;
    }

    const message: JsonRpcObject =
      parsedLine.kind === "request" ? parsedLine.rawRequest : parsedLine.parsed;

    const owner = this.resolveTargetOwner(entry, message);

    if (owner !== undefined) {
      owner.handleStdoutLine({ line, parsedLine, providerProcess });

      return;
    }

    const logStderr = this.options.onStderr ?? [...entry.owners][0]?.onStderr;

    if (parsedLine.kind === "request") {
      const detail = `No owner matched inbound provider request "${parsedLine.parsedMethod}" on shared "${providerProcess.providerId}" bridge.`;
      logStderr?.(detail);
      sendJsonRpcError({
        child: providerProcess.child,
        id: parsedLine.parsedId,
        message: detail,
      });

      return;
    }

    logStderr?.(
      `Dropping unroutable provider notification "${parsedLine.notificationMethod}" on shared "${providerProcess.providerId}" bridge.`,
    );
  }

  private handleSharedProcessError(
    entry: SharedBridgeEntry,
    err: Error,
    providerProcess: RuntimeProviderProcess,
  ): void {
    if (this.shuttingDown) return;

    if (this.entries.get(entry.poolKey) !== entry) return;

    const expected = consumeExpectedProviderProcessShutdown(providerProcess);
    this.entries.delete(entry.poolKey);

    for (const [, pending] of providerProcess.pending) {
      pending.reject(
        new Error(
          `Provider "${providerProcess.providerId}" failed to start: ${err.message}`,
        ),
      );
    }

    providerProcess.pending.clear();

    const owners = [...entry.owners];
    const threadsByOwner = new Map<PooledBridgeOwner, string[]>();

    for (const [threadId, owner] of entry.threadOwners) {
      const list = threadsByOwner.get(owner) ?? [];
      list.push(threadId);
      threadsByOwner.set(owner, list);
    }

    for (const owner of owners) {
      owner.onProviderProcessRemoved(entry.poolKey);
      const threadIds = threadsByOwner.get(owner) ?? [];

      owner.onProcessExit?.({
        providerId: providerProcess.providerId,
        threads: threadIds.map((threadId) =>
          owner.captureThreadExitState(threadId),
        ),
        code: null,
        expected,
        signal: null,
        stderr: null,
      });
    }
  }

  private handleSharedProcessExit(
    entry: SharedBridgeEntry,
    status: ProviderProcessExitStatus,
    providerProcess: RuntimeProviderProcess,
  ): void {
    if (this.shuttingDown) return;

    if (this.entries.get(entry.poolKey) !== entry) return;

    const expected = consumeExpectedProviderProcessShutdown(providerProcess);
    this.entries.delete(entry.poolKey);

    if (!expected) {
      void terminateProcess({
        onStderr: this.options.onStderr,
        providerProcess,
      }).catch((error: Error) => {
        this.options.onStderr?.(
          `Provider process cleanup failed: ${error.message}`,
        );
      });
    }

    const owners = [...entry.owners];
    const threadsByOwner = new Map<PooledBridgeOwner, string[]>();

    for (const [threadId, owner] of entry.threadOwners) {
      const list = threadsByOwner.get(owner) ?? [];
      list.push(threadId);
      threadsByOwner.set(owner, list);
    }

    for (const owner of owners) {
      owner.onProviderProcessRemoved(entry.poolKey);
      const threadIds = threadsByOwner.get(owner) ?? [];

      const threads = threadIds.map((threadId) =>
        owner.captureThreadExitState(threadId),
      );

      for (const threadId of threadIds) {
        owner.onProviderThreadDetached({
          reason: "provider-exited",
          threadId,
        });
      }

      if (threadIds.length > 0 || !expected) {
        owner.onProcessExit?.({
          providerId: providerProcess.providerId,
          threads,
          code: status.code,
          expected,
          signal: status.signal,
          stderr: formatProviderStderr(providerProcess.stderrTail),
        });
      }
    }

    for (const [, pending] of providerProcess.pending) {
      pending.reject(
        new ProviderProcessExitedError({
          providerId: providerProcess.providerId,
          status,
          stderrTail: providerProcess.stderrTail,
        }),
      );
    }

    providerProcess.pending.clear();
  }
}

export class RuntimeProviderProcessManager {
  private readonly args: RuntimeProviderProcessManagerArgs;
  private readonly processes = new Map<string, RuntimeProviderProcess>();
  private readonly pooledKeysByProcessKey = new Map<string, string>();
  private readonly pooledMetaByProcessKey = new Map<
    string,
    Omit<Parameters<typeof hostBridgePoolKey>[0], "skillRoots">
  >();
  private readonly providerStarting = new Map<string, Promise<void>>();
  private readonly providerRetiring = new Map<string, Promise<void>>();
  private readonly currentProcessKeyByProviderId = new Map<string, string>();
  private readonly poolOwner: PooledBridgeOwner;
  private additionalWorkspaceWriteRoots: readonly string[];
  private skillRoots: readonly AgentRuntimeSkillRoot[];
  private shuttingDown = false;

  constructor(args: RuntimeProviderProcessManagerArgs) {
    this.args = args;
    this.additionalWorkspaceWriteRoots = [
      ...args.additionalWorkspaceWriteRoots,
    ];
    this.skillRoots = args.skillRoots;
    this.poolOwner = {
      captureThreadExitState: args.captureThreadExitState,
      handleStdoutLine: args.handleStdoutLine,
      onProcessExit: args.onProcessExit,
      onProviderThreadDetached: args.onProviderThreadDetached,
      onProviderProcessRemoved: (poolKey) => {
        for (const [processKey, mappedPoolKey] of this.pooledKeysByProcessKey) {
          if (mappedPoolKey === poolKey) {
            this.pooledKeysByProcessKey.delete(processKey);
            this.pooledMetaByProcessKey.delete(processKey);
          }
        }
      },
      onStderr: args.onStderr,
      resolveAppThreadIdForProviderThread:
        args.resolveAppThreadIdForProviderThread,
    };
  }

  getAdditionalWorkspaceWriteRoots(): readonly string[] {
    return this.additionalWorkspaceWriteRoots;
  }

  updateAdditionalWorkspaceWriteRoots(
    additionalWorkspaceWriteRoots: readonly string[],
  ): void {
    this.additionalWorkspaceWriteRoots = [...additionalWorkspaceWriteRoots];
  }

  registerThreadOwner(
    providerProcess: RuntimeProviderProcess,
    threadId: string,
  ): void {
    if (providerProcess.poolKey !== undefined && this.args.hostBridgePool) {
      this.args.hostBridgePool.registerThreadOwner(
        providerProcess.poolKey,
        threadId,
        this.poolOwner,
      );
    }
  }

  registerThreadOwnerForProviderState(
    providerState: RuntimeProviderIdentityState,
    threadId: string,
  ): void {
    const pool = this.args.hostBridgePool;

    if (!pool) return;

    for (const poolKey of this.pooledKeysByProcessKey.values()) {
      const entry = pool.getEntry(poolKey);

      if (entry?.providerProcess.identity === providerState) {
        pool.registerThreadOwner(poolKey, threadId, this.poolOwner);

        return;
      }
    }
  }

  unregisterThreadOwner(
    providerState: RuntimeProviderIdentityState,
    threadId: string,
  ): void {
    const pool = this.args.hostBridgePool;

    if (!pool) return;

    for (const poolKey of this.pooledKeysByProcessKey.values()) {
      const entry = pool.getEntry(poolKey);

      if (entry?.providerProcess.identity === providerState) {
        pool.unregisterThreadOwner(poolKey, threadId, this.poolOwner);

        return;
      }
    }
  }

  canRestartProcessInPlace(providerProcess: RuntimeProviderProcess): boolean {
    if (providerProcess.poolKey === undefined || !this.args.hostBridgePool) {
      return true;
    }

    return !this.args.hostBridgePool.hasForeignThreads(
      providerProcess.poolKey,
      this.poolOwner,
    );
  }

  shouldReleaseIdleProcess(providerProcess: RuntimeProviderProcess): boolean {
    if (providerProcess.poolKey !== undefined && this.args.hostBridgePool) {
      return (
        this.args.hostBridgePool.ownerThreadCount(
          providerProcess.poolKey,
          this.poolOwner,
        ) === 0
      );
    }

    return providerProcess.identity.threadIds.size === 0;
  }

  listOwnedPooledThreads(): Array<{
    poolKey: string;
    processKey: string;
    providerProcess: RuntimeProviderProcess;
    threadId: string;
  }> {
    const pool = this.args.hostBridgePool;

    if (!pool) return [];

    const owned: Array<{
      poolKey: string;
      processKey: string;
      providerProcess: RuntimeProviderProcess;
      threadId: string;
    }> = [];

    const seen = new Set<string>();

    for (const [processKey, poolKey] of this.pooledKeysByProcessKey) {
      const entry = pool.getEntry(poolKey);

      if (!entry || hasChildProcessExited(entry.providerProcess.child)) {
        continue;
      }

      for (const [threadId, owner] of entry.threadOwners) {
        if (owner !== this.poolOwner || seen.has(threadId)) {
          continue;
        }

        seen.add(threadId);
        owned.push({
          poolKey,
          processKey,
          providerProcess: entry.providerProcess,
          threadId,
        });
      }
    }

    return owned;
  }

  private getPooledProcess(
    processKey: string,
  ): RuntimeProviderProcess | undefined {
    const poolKey = this.pooledKeysByProcessKey.get(processKey);

    if (poolKey === undefined || !this.args.hostBridgePool) {
      return undefined;
    }

    return this.args.hostBridgePool.getEntry(poolKey)?.providerProcess;
  }

  private canUseHostPool(bridgeLaunch: AgentRuntimeBridgeLaunch): boolean {
    return (
      this.args.hostBridgePool !== undefined &&
      this.args.createAdapter === undefined &&
      canPoolBridgeLaunchOnHost(bridgeLaunch)
    );
  }

  async reconfigureSkillRoots(
    skillRoots: readonly AgentRuntimeSkillRoot[],
  ): Promise<ReconfigureProviderSkillRootsResult> {
    this.skillRoots = skillRoots;
    const rekeyedProcesses: RekeyedProviderProcess[] = [];
    let unappliedProcessCount = 0;

    for (const [processKey, poolKey] of [...this.pooledKeysByProcessKey]) {
      const pool = this.args.hostBridgePool;
      const entry = pool?.getEntry(poolKey);

      if (!pool || !entry) {
        this.pooledKeysByProcessKey.delete(processKey);
        this.pooledMetaByProcessKey.delete(processKey);
        continue;
      }

      const poolKeyBase = this.pooledMetaByProcessKey.get(processKey);

      if (!poolKeyBase) {
        unappliedProcessCount += 1;
        continue;
      }

      const nextProcessKey = providerProcessKey({
        bridgeLaunchKey: entry.providerProcess.bridgeLaunchKey,
        providerId: entry.providerProcess.providerId,
        skillRoots,
      });

      const nextPoolKey = hostBridgePoolKey({
        ...poolKeyBase,
        skillRoots,
      });

      const poolKeyChanged = nextPoolKey !== poolKey;

      if (nextProcessKey === processKey && !poolKeyChanged) {
        continue;
      }

      if (!poolKeyChanged) {
        const applied = await pool.syncOwnerSkillRoots({
          poolKey,
          owner: this.poolOwner,
          skillRoots,
          mode: "reconfigure",
          onStderr: this.args.onStderr,
        });

        if (!applied) {
          unappliedProcessCount += 1;
          continue;
        }

        this.pooledKeysByProcessKey.delete(processKey);
        this.pooledMetaByProcessKey.delete(processKey);
        this.pooledKeysByProcessKey.set(nextProcessKey, poolKey);
        this.pooledMetaByProcessKey.set(nextProcessKey, poolKeyBase);
        rekeyedProcesses.push({
          fromProcessKey: processKey,
          toProcessKey: nextProcessKey,
        });
        continue;
      }

      if (pool.hasOtherOwners(poolKey, this.poolOwner)) {
        unappliedProcessCount += 1;
        continue;
      }

      if (pool.hasPoolKeyOrStarting(nextPoolKey)) {
        unappliedProcessCount += 1;
        continue;
      }

      const applied = await this.reconfigureProcessSkillRoots({
        getNextRequestId: pool.getNextRequestId,
        providerProcess: entry.providerProcess,
        skillRoots,
      });

      if (!applied || !pool.rekeyEntry(poolKey, nextPoolKey)) {
        unappliedProcessCount += 1;
        continue;
      }

      this.pooledKeysByProcessKey.delete(processKey);
      this.pooledMetaByProcessKey.delete(processKey);
      this.pooledKeysByProcessKey.set(nextProcessKey, nextPoolKey);
      this.pooledMetaByProcessKey.set(nextProcessKey, poolKeyBase);
      rekeyedProcesses.push({
        fromProcessKey: processKey,
        toProcessKey: nextProcessKey,
      });
    }

    for (const [processKey, providerProcess] of [...this.processes]) {
      const nextProcessKey = providerProcessKey({
        bridgeLaunchKey: providerProcess.bridgeLaunchKey,
        providerId: providerProcess.providerId,
        skillRoots,
      });

      if (nextProcessKey === processKey) {
        continue;
      }

      const applied = await this.reconfigureProcessSkillRoots({
        getNextRequestId: this.args.getNextRequestId,
        providerProcess,
        skillRoots,
      });

      if (!applied) {
        unappliedProcessCount += 1;
        continue;
      }

      if (
        this.processes.has(nextProcessKey) ||
        this.providerStarting.has(nextProcessKey)
      ) {
        continue;
      }

      this.processes.delete(processKey);
      providerProcess.processKey = nextProcessKey;
      this.processes.set(nextProcessKey, providerProcess);

      if (
        this.currentProcessKeyByProviderId.get(providerProcess.providerId) ===
        processKey
      ) {
        this.currentProcessKeyByProviderId.set(
          providerProcess.providerId,
          nextProcessKey,
        );
      }

      rekeyedProcesses.push({
        fromProcessKey: processKey,
        toProcessKey: nextProcessKey,
      });
    }

    return { rekeyedProcesses, unappliedProcessCount };
  }

  private async reconfigureProcessSkillRoots(args: {
    getNextRequestId: () => number;
    providerProcess: RuntimeProviderProcess;
    skillRoots: readonly AgentRuntimeSkillRoot[];
  }): Promise<boolean> {
    const { providerProcess } = args;
    const processKey = providerProcess.processKey;

    if (
      hasChildProcessExited(providerProcess.child) ||
      this.providerStarting.has(processKey) ||
      this.providerRetiring.has(processKey)
    ) {
      return false;
    }

    const plan = providerProcess.adapter.requests.skillsReconfigure({
      skillRoots: args.skillRoots,
    });

    if (plan === null) {
      return false;
    }

    try {
      await sendJsonRpcRequest({
        child: providerProcess.child,
        message: plan,
        pending: providerProcess.pending,
        getNextId: args.getNextRequestId,
        resultSchema: ignoredJsonRpcResultSchema,
      });
    } catch (error) {
      this.args.onStderr?.(
        `Provider "${providerProcess.providerId}" did not apply the changed skill catalog: ${error instanceof Error ? error.message : String(error)}`,
      );

      return false;
    }

    if (providerProcess.poolKey !== undefined) {
      return (
        this.args.hostBridgePool?.getEntry(providerProcess.poolKey)
          ?.providerProcess === providerProcess
      );
    }

    return this.processes.get(processKey) === providerProcess;
  }

  async ensureProvider(args: EnsureRuntimeProviderArgs): Promise<void> {
    if (this.shuttingDown) return;

    if (this.canUseHostPool(args.bridgeLaunch) && this.args.hostBridgePool) {
      const skillRoots = args.skillRoots ?? this.skillRoots;

      const resolvedEnvPassthrough = pickDeclaredBridgeEnv(
        process.env,
        args.bridgeLaunch.envPassthrough,
      );

      const poolKeyBase = {
        bridgeBundleDir: this.args.bridgeBundleDir,
        bridgeLaunch: args.bridgeLaunch,
        bridgeNodeEnv: this.args.bridgeNodeEnv,
        bridgeNodeExecutablePath: this.args.bridgeNodeExecutablePath,
        confinementKey: this.args.confinementKey ?? "none",
        env: this.args.env,
        providerId: args.providerId,
        resolvedEnvPassthrough,
        shellEnvGeneration: this.args.shellEnvGeneration ?? 0,
      };

      const poolKey = hostBridgePoolKey({
        ...poolKeyBase,
        skillRoots,
      });

      const entry = await this.args.hostBridgePool.ensureSharedProcess({
        bridgeBundleDir: this.args.bridgeBundleDir,
        bridgeLaunch: args.bridgeLaunch,
        ...(this.args.bridgeNodeEnv !== undefined
          ? { bridgeNodeEnv: this.args.bridgeNodeEnv }
          : {}),
        ...(this.args.bridgeNodeExecutablePath !== undefined
          ? { bridgeNodeExecutablePath: this.args.bridgeNodeExecutablePath }
          : {}),
        containProviderProcess: this.args.containProviderProcess,
        env: this.args.env,
        owner: this.poolOwner,
        poolKey,
        processKey: args.processKey,
        providerId: args.providerId,
        skillRoots,
      });

      if (entry !== null && this.shuttingDown) {
        await this.args.hostBridgePool.releaseOwner(poolKey, this.poolOwner);

        return;
      }

      if (entry !== null) {
        this.pooledKeysByProcessKey.set(args.processKey, poolKey);
        this.pooledMetaByProcessKey.set(args.processKey, poolKeyBase);
        this.currentProcessKeyByProviderId.set(
          args.providerId,
          args.processKey,
        );
      }

      return;
    }

    const retirement = this.providerRetiring.get(args.processKey);

    if (retirement !== undefined) {
      await retirement;

      if (this.shuttingDown) return;
    }

    const existing = this.providerStarting.get(args.processKey);

    if (existing) {
      await existing;

      return;
    }

    const existingProcess = this.processes.get(args.processKey);

    if (existingProcess !== undefined) {
      if (!hasChildProcessExited(existingProcess.child)) return;
      await existingProcess.exitFinalized;

      if (this.shuttingDown) return;

      const concurrentStart = this.providerStarting.get(args.processKey);

      if (concurrentStart !== undefined) {
        await concurrentStart;

        return;
      }

      if (this.processes.has(args.processKey)) return;
    }

    const startPromise = (async () => {
      const adapter = this.getAdapter(args.providerId, args.bridgeLaunch);

      const providerProcess = this.spawnProvider({
        adapter,
        bridgeLaunchKey: bridgeLaunchProcessKey(args.bridgeLaunch),
        processKey: args.processKey,
        providerId: args.providerId,
      });

      try {
        const { pid } = providerProcess.child;

        if (this.args.containProviderProcess !== undefined) {
          if (pid === undefined) {
            throw new Error(
              `Provider "${args.providerId}" has no process id to contain`,
            );
          }

          await this.args.containProviderProcess(pid);
        }

        if (hasChildProcessExited(providerProcess.child)) {
          const stderr = formatProviderStderr(
            providerProcess.stderrTail,
          )?.slice(0, 500);

          throw new Error(
            `Provider "${args.providerId}" exited during startup with ${formatChildProcessExitStatus(providerProcess.child)}` +
              (stderr ? `\nstderr: ${stderr}` : ""),
          );
        }

        for (const request of adapter.buildPostInitializeRequests()) {
          try {
            const result = await sendJsonRpcRequest({
              child: providerProcess.child,
              message: request.plan,
              pending: providerProcess.pending,
              getNextId: this.args.getNextRequestId,
              resultSchema: ignoredJsonRpcResultSchema,
            });

            request.onResult(result);
          } catch (error) {
            if (this.shuttingDown) return;

            if (request.required) throw error;
          }
        }

        const skillRoots = args.skillRoots ?? this.skillRoots;

        if (skillRoots.length > 0) {
          const skillRootsCmd = adapter.requests.skillsConfigure({
            skillRoots,
          });

          if (skillRootsCmd !== null) {
            await sendJsonRpcRequest({
              child: providerProcess.child,
              message: skillRootsCmd,
              pending: providerProcess.pending,
              getNextId: this.args.getNextRequestId,
              resultSchema: ignoredJsonRpcResultSchema,
            });
          }
        }
      } catch (startupError) {
        if (this.shuttingDown) return;
        await this.cleanupFailedStartup({
          processKey: args.processKey,
          providerId: args.providerId,
          providerProcess,
          startupError:
            startupError instanceof Error
              ? startupError
              : new Error(String(startupError)),
        });
        throw startupError;
      }
    })();

    this.providerStarting.set(args.processKey, startPromise);

    try {
      await startPromise;
    } finally {
      if (this.providerStarting.get(args.processKey) === startPromise) {
        this.providerStarting.delete(args.processKey);
      }
    }

    await this.retireStaleBridgeProcesses(args);
  }

  private async retireStaleBridgeProcesses(
    args: EnsureRuntimeProviderArgs,
  ): Promise<void> {
    this.currentProcessKeyByProviderId.set(args.providerId, args.processKey);
    const bridgeLaunchKey = bridgeLaunchProcessKey(args.bridgeLaunch);

    const staleKeys = [...this.processes.entries()]
      .filter(
        ([processKey, providerProcess]) =>
          processKey !== args.processKey &&
          providerProcess.providerId === args.providerId &&
          providerProcess.bridgeLaunchKey !== bridgeLaunchKey &&
          providerProcess.identity.threadIds.size === 0,
      )
      .map(([processKey]) => processKey);

    for (const processKey of staleKeys) {
      await this.shutdownProvider({ processKey, providerId: args.providerId });
    }
  }

  requireProviderProcess(
    args: RequireRuntimeProviderProcessArgs,
  ): RuntimeProviderProcess {
    const providerProcess =
      this.getPooledProcess(args.processKey) ??
      this.processes.get(args.processKey);

    if (!providerProcess) {
      throw new Error(`Provider "${args.providerId}" is not running`);
    }

    if (hasChildProcessExited(providerProcess.child)) {
      throw new Error(
        `Provider "${args.providerId}" has exited (${formatChildProcessExitStatus(providerProcess.child)})`,
      );
    }

    return providerProcess;
  }

  listRunningProviders(): string[] {
    const running = new Set<string>();

    for (const proc of this.processes.values()) {
      if (!hasChildProcessExited(proc.child)) {
        running.add(proc.providerId);
      }
    }

    if (this.args.hostBridgePool) {
      for (const poolKey of this.pooledKeysByProcessKey.values()) {
        const entry = this.args.hostBridgePool.getEntry(poolKey);

        if (entry && !hasChildProcessExited(entry.providerProcess.child)) {
          running.add(entry.providerProcess.providerId);
        }
      }
    }

    return [...running];
  }

  async terminateForUpdate(
    providerProcess: RuntimeProviderProcess,
  ): Promise<void> {
    await this.terminateProviderProcess({ providerProcess });

    if (!hasChildProcessExited(providerProcess.child)) {
      throw new Error(
        `Provider "${providerProcess.providerId}" did not exit for update`,
      );
    }

    await providerProcess.exitFinalized;
  }

  async shutdownProvider(args: ShutdownRuntimeProviderArgs): Promise<void> {
    const poolKey = this.pooledKeysByProcessKey.get(args.processKey);

    if (poolKey !== undefined && this.args.hostBridgePool) {
      this.pooledKeysByProcessKey.delete(args.processKey);
      this.pooledMetaByProcessKey.delete(args.processKey);
      await this.args.hostBridgePool.releaseOwner(
        poolKey,
        this.poolOwner,
        args.timeoutMs,
      );

      return;
    }

    const existingRetirement = this.providerRetiring.get(args.processKey);

    if (existingRetirement !== undefined) return existingRetirement;

    const providerProcess = this.processes.get(args.processKey);

    if (!providerProcess) {
      return;
    }

    if (hasChildProcessExited(providerProcess.child)) {
      await providerProcess.exitFinalized;

      return;
    }

    providerProcess.expectedShutdownExpectations += 1;

    const retirement = this.terminateProviderProcess({
      providerProcess,
      timeoutMs: args.timeoutMs,
    }).then(async () => {
      if (hasChildProcessExited(providerProcess.child)) {
        await providerProcess.exitFinalized;
      }
    });

    this.providerRetiring.set(args.processKey, retirement);
    await retirement.finally(() => {
      if (this.providerRetiring.get(args.processKey) === retirement) {
        this.providerRetiring.delete(args.processKey);
      }
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;

    const poolReleases: Promise<void>[] = [];

    if (this.args.hostBridgePool) {
      for (const [processKey, poolKey] of [...this.pooledKeysByProcessKey]) {
        this.pooledKeysByProcessKey.delete(processKey);
        this.pooledMetaByProcessKey.delete(processKey);
        const entry = this.args.hostBridgePool.getEntry(poolKey);

        if (entry) {
          for (const [threadId, owner] of [...entry.threadOwners]) {
            if (owner === this.poolOwner) {
              this.args.onProviderThreadDetached({
                reason: "runtime-shutdown",
                threadId,
              });
            }
          }
        }

        poolReleases.push(
          this.args.hostBridgePool.releaseOwner(poolKey, this.poolOwner),
        );
      }
    }

    const drainLiveProcesses = (): Promise<void>[] => {
      const promises: Promise<void>[] = [];

      for (const [processKey, providerProcess] of this.processes) {
        promises.push(this.terminateProviderProcess({ providerProcess }));

        for (const [, pending] of providerProcess.pending) {
          pending.reject(new Error("Runtime shutting down"));
        }

        providerProcess.pending.clear();

        for (const threadId of providerProcess.identity.threadIds) {
          this.args.onProviderThreadDetached({
            reason: "runtime-shutdown",
            threadId,
          });
        }

        this.processes.delete(processKey);
      }

      return promises;
    };

    const shutdownPromises = drainLiveProcesses();

    await Promise.allSettled([
      ...poolReleases,
      ...this.providerStarting.values(),
      ...this.providerRetiring.values(),
      ...shutdownPromises,
    ]);

    const residualPromises = drainLiveProcesses();

    if (residualPromises.length > 0) {
      await Promise.allSettled(residualPromises);
    }
  }

  private getAdapter(
    providerId: string,
    bridgeLaunch: AgentRuntimeBridgeLaunch,
  ): BridgeProtocolAdapter {
    const adapterOptions = {
      additionalWorkspaceWriteRoots: this.additionalWorkspaceWriteRoots,
      getAdditionalWorkspaceWriteRoots: () =>
        this.additionalWorkspaceWriteRoots,
      bridgeLaunch,
      bridgeBundleDir: this.args.bridgeBundleDir,
      ...(this.args.bridgeNodeEnv !== undefined
        ? { bridgeNodeEnv: this.args.bridgeNodeEnv }
        : {}),
      ...(this.args.bridgeNodeExecutablePath !== undefined
        ? { bridgeNodeExecutablePath: this.args.bridgeNodeExecutablePath }
        : {}),
    };

    return (this.args.createAdapter ?? createProviderForId)(
      providerId,
      adapterOptions,
    );
  }

  private spawnProvider(
    args: Pick<
      SpawnProviderArgs,
      "adapter" | "bridgeLaunchKey" | "processKey" | "providerId"
    >,
  ): RuntimeProviderProcess {
    const providerProcess = spawnProviderProcess({
      adapter: args.adapter,
      bridgeLaunchKey: args.bridgeLaunchKey,
      cwd: this.args.workspacePath,
      env: this.args.env,
      onStderr: (line) => {
        if (
          this.shuttingDown ||
          !this.isCurrentProviderProcess({ providerProcess })
        ) {
          return;
        }

        this.args.onStderr?.(line);
      },
      onStdoutLine: (line, proc) => {
        if (
          this.shuttingDown ||
          !this.isCurrentProviderProcess({ providerProcess: proc })
        ) {
          return;
        }

        this.args.handleStdoutLine({
          line,
          providerProcess: proc,
        });
      },
      onError: (err, proc) => {
        this.handleProviderProcessError({
          err,
          providerId: args.providerId,
          providerProcess: proc,
        });
      },
      onExit: (status, proc) => {
        this.handleProviderProcessExit({
          code: status.code,
          providerId: args.providerId,
          providerProcess: proc,
          signal: status.signal,
        });
      },
      processKey: args.processKey,
      providerId: args.providerId,
    });

    providerProcess.identity = this.args.createProviderIdentityState(
      args.providerId,
    );

    this.processes.set(args.processKey, providerProcess);

    return providerProcess;
  }

  private async cleanupFailedStartup(
    args: CleanupFailedStartupArgs,
  ): Promise<void> {
    if (this.processes.get(args.processKey) !== args.providerProcess) {
      return;
    }

    this.processes.delete(args.processKey);
    args.providerProcess.expectedShutdownExpectations += 1;

    for (const [, pending] of args.providerProcess.pending) {
      pending.reject(args.startupError);
    }

    args.providerProcess.pending.clear();

    await this.terminateProviderProcess({
      providerProcess: args.providerProcess,
    });
  }

  private async terminateProviderProcess(
    args: TerminateProviderProcessArgs,
  ): Promise<void> {
    await terminateProcess({
      onStderr: this.args.onStderr,
      providerProcess: args.providerProcess,
      timeoutMs: args.timeoutMs,
    });
  }

  private handleProviderProcessError(args: ProviderProcessErrorArgs): void {
    if (this.shuttingDown) return;

    if (!this.isCurrentProviderProcess(args)) return;

    const expected = consumeExpectedProviderProcessShutdown(
      args.providerProcess,
    );

    this.processes.delete(args.providerProcess.processKey);
    const message = args.err.message;

    for (const [, pending] of args.providerProcess.pending) {
      pending.reject(
        new Error(`Provider "${args.providerId}" failed to start: ${message}`),
      );
    }

    args.providerProcess.pending.clear();

    this.args.onProcessExit?.({
      providerId: args.providerId,
      threads: [...args.providerProcess.identity.threadIds].map((threadId) =>
        this.args.captureThreadExitState(threadId),
      ),
      code: null,
      expected,
      signal: null,
      stderr: null,
    });
  }

  private handleProviderProcessExit(args: ProviderProcessExitArgs): void {
    if (this.shuttingDown) return;

    if (!this.isCurrentProviderProcess(args)) return;

    const expected = consumeExpectedProviderProcessShutdown(
      args.providerProcess,
    );

    this.processes.delete(args.providerProcess.processKey);

    if (!expected) {
      void this.terminateProviderProcess({
        providerProcess: args.providerProcess,
      }).catch((error: Error) => {
        this.args.onStderr?.(
          `Provider process cleanup failed: ${error.message}`,
        );
      });
    }

    const threadIds = [...args.providerProcess.identity.threadIds];

    const threads = threadIds.map((threadId) =>
      this.args.captureThreadExitState(threadId),
    );

    for (const threadId of threadIds) {
      this.args.onProviderThreadDetached({
        reason: "provider-exited",
        threadId,
      });
    }

    for (const [, pending] of args.providerProcess.pending) {
      pending.reject(
        new ProviderProcessExitedError({
          providerId: args.providerId,
          status: { code: args.code, signal: args.signal },
          stderrTail: args.providerProcess.stderrTail,
        }),
      );
    }

    args.providerProcess.pending.clear();

    this.args.onProcessExit?.({
      providerId: args.providerId,
      threads,
      code: args.code,
      expected,
      signal: args.signal,
      stderr: formatProviderStderr(args.providerProcess.stderrTail),
    });
  }

  private isCurrentProviderProcess(
    args: Pick<ProviderProcessExitArgs, "providerProcess">,
  ): boolean {
    return (
      this.processes.get(args.providerProcess.processKey) ===
      args.providerProcess
    );
  }
}

async function terminateProcess(args: {
  onStderr: AgentRuntimeOptions["onStderr"];
  providerProcess: RuntimeProviderProcess;
  timeoutMs?: number;
}): Promise<void> {
  const result = await args.providerProcess.stop({
    gracePeriodMs: args.timeoutMs ?? 5000,
  });

  if (result.treeTermination === "unverified") {
    args.onStderr?.(
      "Provider process exited, but descendant cleanup could not be confirmed",
    );
  }
}

export function hasChildProcessExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function getChildProcessExitStatus(
  child: ChildProcess,
): ProviderProcessExitStatus {
  return { code: child.exitCode, signal: child.signalCode };
}

function formatChildProcessExitStatus(child: ChildProcess): string {
  return formatProviderProcessExitStatus(getChildProcessExitStatus(child));
}

function formatProviderProcessExitStatus(
  status: ProviderProcessExitStatus,
): string {
  if (status.code !== null) {
    return `code ${status.code}`;
  }

  if (status.signal !== null) {
    return `signal ${status.signal}`;
  }

  return "unknown status";
}

function formatProviderStderr(stderrTail: Buffer): string | null {
  const stderr = stderrTail.toString("utf8").trim();

  if (stderr.length === 0) {
    return null;
  }

  return stderr;
}

function appendBoundedStderrBytes(current: Buffer, chunk: Buffer): Buffer {
  if (chunk.length >= PROVIDER_STDERR_TAIL_MAX_BYTES) {
    return Buffer.from(
      chunk.subarray(chunk.length - PROVIDER_STDERR_TAIL_MAX_BYTES),
    );
  }

  const currentBytesToKeep = Math.min(
    current.length,
    PROVIDER_STDERR_TAIL_MAX_BYTES - chunk.length,
  );

  return Buffer.concat([
    current.subarray(current.length - currentBytesToKeep),
    chunk,
  ]);
}

function decodeStderrLine(line: Buffer): string {
  const end = line.at(-1) === 0x0d ? line.length - 1 : line.length;

  return line.toString("utf8", 0, end);
}

function consumeProviderStderrChunk(args: {
  chunk: Buffer;
  onLine: AgentRuntimeOptions["onStderr"];
  providerProcess: RuntimeProviderProcess;
}): void {
  args.providerProcess.stderrTail = appendBoundedStderrBytes(
    args.providerProcess.stderrTail,
    args.chunk,
  );

  let offset = 0;
  let newline = args.chunk.indexOf(0x0a, offset);

  while (newline !== -1) {
    args.providerProcess.stderrLineTail = appendBoundedStderrBytes(
      args.providerProcess.stderrLineTail,
      args.chunk.subarray(offset, newline),
    );
    args.onLine?.(decodeStderrLine(args.providerProcess.stderrLineTail));
    args.providerProcess.stderrLineTail = Buffer.alloc(0);
    offset = newline + 1;
    newline = args.chunk.indexOf(0x0a, offset);
  }

  if (offset < args.chunk.length) {
    args.providerProcess.stderrLineTail = appendBoundedStderrBytes(
      args.providerProcess.stderrLineTail,
      args.chunk.subarray(offset),
    );
  }
}

function consumeExpectedProviderProcessShutdown(
  providerProcess: RuntimeProviderProcess,
): boolean {
  const expected = providerProcess.expectedShutdownExpectations > 0;
  providerProcess.expectedShutdownExpectations = 0;

  return expected;
}

interface ProviderProcessErrorArgs {
  err: Error;
  providerId: string;
  providerProcess: RuntimeProviderProcess;
}

interface ProviderProcessExitArgs {
  code: number | null;
  providerId: string;
  providerProcess: RuntimeProviderProcess;
  signal: string | null;
}
