import { operationEnvironment } from "../operation-environment.js";
import { accessSync, chmodSync, constants, existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import { z } from "zod";
import path from "node:path";
import { promisify } from "node:util";
import { spawn as spawnPty } from "node-pty";
import type { TerminalSessionCloseReason } from "@omnyo/domain";
import type {
  HostDaemonDaemonWsMessage,
  TerminalForegroundResult,
} from "@omnyo/host-daemon-contract";
import {
  HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS,
  HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_BYTES,
  HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_CHUNKS,
} from "@omnyo/host-daemon-contract/protocol";
import {
  killProcessGroup,
  resolveWorkloadQosLaunch,
  sanitizeInheritedChildProcessEnv,
} from "@omnyo/process-utils";
import { displayWidth, truncateToWidth } from "@omnyo/domain/text-utils";
import type { HostDaemonServerTerminalMessage } from "../server-connection-support.js";
import type { HostDaemonLogger } from "../logger.js";
import { RuntimeManager } from "../runtime-manager.js";
import { runtimeErrorLogFields } from "../error-utils.js";
import { requireResolvedWorkspaceForCommand } from "../workspace-resolution.js";
import { ExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { supportsManagedCommands } from "../host-platform.js";
import {
  spawnManagedCommand,
  type ManagedCommandExit,
} from "./managed-command.js";
import type {
  ManagedCommandReceipts,
  TerminalExit,
} from "./managed-command-receipts.js";
import {
  resolvePosixTerminalShell,
  resolveWindowsTerminalShell,
  terminalShellArgs,
  terminalShellTitle,
} from "./terminal-shell.js";

const MAX_OUTPUT_CHUNK_BYTES = 64 * 1024;

const DEFAULT_OUTPUT_BATCH_DELAY_MS = 4;

const OUTPUT_STREAM_PAUSE_BYTES = 1024 * 1024;

const OUTPUT_STREAM_RESUME_BYTES = 512 * 1024;

const PAUSED_PROCESS_EXIT_POLL_MS = 50;

const DEFAULT_TERMINAL_CLOSE_GRACE_PERIOD_MS = 2_000;

const DEFAULT_MAX_EXITED_TERMINALS = 32;

const DEFAULT_MAX_EXITED_SCROLLBACK_BYTES = 16 * 1024 * 1024;

const PRIMARY_DEVICE_ATTRIBUTES_QUERY_PATTERN = /\u001b\[(?:0)?c/g;

const PRIMARY_DEVICE_ATTRIBUTES_RESPONSE = "\u001b[?1;2c";

const MAX_PRIMARY_DEVICE_ATTRIBUTES_REPLIES_PER_CHUNK = 8;

const NODE_PTY_NATIVE_DIRS: readonly string[] = [
  path.join("build", "Release"),
  path.join("build", "Debug"),
  path.join("prebuilds", `${process.platform}-${process.arch}`),
];

const NODE_PTY_NATIVE_RELATIVE_ROOTS: readonly string[] = ["..", "."];

const NODE_PTY_SPAWN_HELPER_MISSING_MESSAGE =
  "no node-pty spawn-helper found at known paths";

const requireForNodePty = createRequire(import.meta.url);

let nodePtySpawnHelperChecked = false;

export interface TerminalPtyDisposable {
  dispose(): void;
}

export type TerminalPtyExit = { exitCode: number } | ManagedCommandExit;

export interface TerminalPtyProcess {
  stopManaged?(): Promise<ManagedCommandExit>;
  dispose(): void;
  foreground(): Promise<TerminalForegroundResult>;
  hasExited(): boolean;
  kill(signal?: NodeJS.Signals): void;
  onData(listener: (data: string) => void): TerminalPtyDisposable;
  onExit(listener: (event: TerminalPtyExit) => void): TerminalPtyDisposable;
  pause(): void;
  resize(cols: number, rows: number): void;
  resume(): void;
  write(data: Buffer | string): void;
}

export interface SpawnTerminalPtyArgs {
  args: string[];
  cols: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
  file: string;
  logger: HostDaemonLogger;
  rows: number;
}

export interface TerminalPtyAdapter {
  spawn(args: SpawnTerminalPtyArgs): TerminalPtyProcess;
}

export type ResolveTerminalShell = () => Promise<string>;

type TerminalOpenMessage = Extract<
  HostDaemonServerTerminalMessage,
  { type: "terminal.open" }
>;

type TerminalAttachMessage = Extract<
  HostDaemonServerTerminalMessage,
  { type: "terminal.attach" }
>;

export interface TerminalManagerOptions {
  authorizeOpen?: (message: TerminalOpenMessage) => Promise<void>;
  managedCommandReceipts?: ManagedCommandReceipts;
  closeGracePeriodMs?: number;
  exitedRetentionMs?: number;
  logger: HostDaemonLogger;
  maxExitedScrollbackBytes?: number;
  maxExitedTerminals?: number;
  maxRetainedExitedScrollbackBytes?: number;
  maxRetainedExitedTerminals?: number;
  ptyAdapter?: TerminalPtyAdapter;
  resolveShell?: ResolveTerminalShell;
  runtimeManager: RuntimeManager;
  sendMessage: (message: HostDaemonDaemonWsMessage) => boolean;
}

interface ScrollbackEntry {
  byteLength: number;
  chunk: Extract<
    HostDaemonDaemonWsMessage,
    { type: "terminal.output" }
  >["chunk"];
}

interface ExitedTerminalSession {
  expiryTimeout: ReturnType<typeof setTimeout> | null;
  nextSeq: number;
  scrollback: ScrollbackEntry[];
  scrollbackBytes: number;
  terminalId: string;
}

interface UnacknowledgedOutputChunk {
  byteLength: number;
  seq: number;
}

interface TerminalOutputStream {
  acknowledgedNextSeq: number;
  pausedExitPoll: ReturnType<typeof setInterval> | null;
  unacknowledgedBytes: number;
  unacknowledgedChunks: UnacknowledgedOutputChunk[];
}

const SHELL_STARTUP_LIMIT_MS = 3_000;

const SHELL_STARTUP_MAX_BYTES = 256 * 1024;

type ShellStartup =
  | { kind: "waiting"; deadline: number }
  | {
      kind: "buffering";
      timer: ReturnType<typeof setTimeout>;
      chunks: Buffer[];
      bytes: number;
    };

interface TerminalSession {
  startup: ShellStartup | null;
  closeReason: TerminalSessionCloseReason | null;
  closeTimeout: ReturnType<typeof setTimeout> | null;
  cols: number;
  disposables: TerminalPtyDisposable[];
  environmentId: string | null;
  lastOutputFlushAt: number;
  nextSeq: number;
  outputBuffers: Buffer[];
  outputBytes: number;
  outputStream: TerminalOutputStream | null;
  outputFlushCancel: (() => void) | null;
  pendingPrimaryDeviceAttributesQuery: PendingPrimaryDeviceAttributesQuery;
  pty: TerminalPtyProcess;
  rows: number;
  scrollback: ScrollbackEntry[];
  scrollbackBytes: number;
  terminalId: string;
}

type PendingPrimaryDeviceAttributesQuery =
  | ""
  | "\u001b"
  | "\u001b["
  | "\u001b[0";

interface PrimaryDeviceAttributesQueryResult {
  output: string;
  pendingQuery: PendingPrimaryDeviceAttributesQuery;
  queryCount: number;
}

interface SendTerminalErrorArgs {
  notStarted?: true;
  code: string;
  message: string;
  requestId: string;
  terminalId: string;
}

interface CloseTerminalArgs {
  reason: TerminalSessionCloseReason;
  terminalId: string;
}

interface ShutdownTerminalArgs {
  reason: TerminalSessionCloseReason;
  terminalId: string;
}

interface BuildTerminalEnvArgs {
  shellEnv: NodeJS.ProcessEnv;
  terminalId: string;
}

interface ResizeTerminalArgs {
  cols: number;
  rows: number;
  terminalId: string;
}

interface ResolvedTerminalOpenTarget {
  cwd: string;
  environmentId: string | null;
}

interface FinishTerminalSessionArgs {
  managed?: ManagedCommandExit;
  closeReason: TerminalSessionCloseReason;
  exitCode: number | null;
  session: TerminalSession;
}

interface SendTerminalReplayArgs {
  message: TerminalAttachMessage;
  nextSeq: number;
  scrollback: readonly ScrollbackEntry[];
}

type TerminalOperation = () => Promise<void> | void;

interface RunTerminalOperationArgs {
  operation: TerminalOperation;
  terminalId: string;
}

interface RunTerminalOperationAfterPreviousArgs {
  operation: TerminalOperation;
  previousOperation: Promise<void> | undefined;
}

interface TerminalOperationCompletion {
  promise: Promise<void>;
  resolve: () => void;
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

const execFileAsync = promisify(execFile);

const FOREGROUND_PS_TIMEOUT_MS = 2_000;

const FOREGROUND_COMMAND_MAX_LENGTH = 200;

async function readPs(args: string[]): Promise<string> {
  const launch = resolveWorkloadQosLaunch({
    command: "ps",
    args,
  });

  const { stdout } = await execFileAsync(launch.command, launch.args, {
    timeout: FOREGROUND_PS_TIMEOUT_MS,
  });

  return stdout.trim();
}

export async function readShellForeground(
  shellPid: number,
): Promise<TerminalForegroundResult> {
  if (process.platform === "win32") return { state: "unknown" };

  const groups = (await readPs(["-o", "pgid=,tpgid=", "-p", String(shellPid)]))
    .split(/\s+/u)
    .map(Number);

  const [shellGroup, foregroundGroup] = groups;

  if (
    groups.length !== 2 ||
    !Number.isSafeInteger(shellGroup) ||
    !Number.isSafeInteger(foregroundGroup) ||
    foregroundGroup === undefined ||
    foregroundGroup <= 0
  ) {
    return { state: "unknown" };
  }

  if (foregroundGroup === shellGroup) return { state: "idle" };

  const command = await readPs([
    "-o",
    "command=",
    "-p",
    String(foregroundGroup),
  ]).catch(() => "");

  return {
    state: "busy",
    command:
      command === "" ? null : command.slice(0, FOREGROUND_COMMAND_MAX_LENGTH),
  };
}

function disposeNodePty(pty: ReturnType<typeof spawnPty>): void {
  const destroy = z
    .function({ input: [], output: z.void() })
    .parse("destroy" in pty ? pty.destroy : undefined);

  destroy.call(pty);
}

export const nodePtyAdapter: TerminalPtyAdapter = {
  spawn(args) {
    ensureNodePtySpawnHelperExecutable(args.logger);

    const launch = resolveWorkloadQosLaunch({
      command: args.file,
      args: args.args,
      cwd: args.cwd,
      env: args.env,
    });

    const pty = spawnPty(launch.command, launch.args, {
      cols: args.cols,
      cwd: args.cwd,
      env: args.env,
      name: "xterm-256color",
      rows: args.rows,
    });

    let windowsPtyClosed = false;

    const closeWindowsPty = () => {
      if (windowsPtyClosed) {
        return;
      }

      windowsPtyClosed = true;
      pty.kill();
    };

    return {
      dispose: () => {
        if (process.platform === "win32") {
          closeWindowsPty();

          return;
        }

        disposeNodePty(pty);
      },
      kill: (signal) => {
        if (process.platform === "win32") {
          closeWindowsPty();

          return;
        }

        killProcessGroup({
          child: { pid: pty.pid, kill: (groupSignal) => pty.kill(groupSignal) },
          signal: signal ?? "SIGHUP",
        });
      },
      foreground: () => readShellForeground(pty.pid),
      hasExited: () => !processIsRunning(pty.pid),
      onData: (listener) => pty.onData(listener),
      onExit: (listener) =>
        pty.onExit((event) =>
          listener({
            exitCode: event.exitCode,
          }),
        ),
      pause: () => pty.pause(),
      resize: (cols, rows) => pty.resize(cols, rows),
      resume: () => pty.resume(),
      write: (data) => pty.write(data),
    };
  },
};

interface ResolveNodePtySpawnHelperPathArgs {
  packageDirectory: string;
}

interface EnsureNodePtySpawnHelperExecutableInPackageArgs {
  logger: HostDaemonLogger;
  packageDirectory: string;
}

type NodePtySpawnHelperPathList = string[];

function resolveNodePtySpawnHelperCandidatePaths(
  args: ResolveNodePtySpawnHelperPathArgs,
): NodePtySpawnHelperPathList {
  const helperPaths: string[] = [];

  for (const nativeDir of NODE_PTY_NATIVE_DIRS) {
    for (const relativeRoot of NODE_PTY_NATIVE_RELATIVE_ROOTS) {
      const nativeModuleDir = path.resolve(
        args.packageDirectory,
        "lib",
        relativeRoot,
        nativeDir,
      );

      helperPaths.push(path.join(nativeModuleDir, "spawn-helper"));
    }
  }

  return helperPaths;
}

export function resolveNodePtySpawnHelperPaths(
  args: ResolveNodePtySpawnHelperPathArgs,
): NodePtySpawnHelperPathList {
  return resolveNodePtySpawnHelperCandidatePaths(args).filter((helperPath) =>
    existsSync(helperPath),
  );
}

function pathIsExecutableSync(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

export function ensureNodePtySpawnHelpersExecutableInPackage(
  args: EnsureNodePtySpawnHelperExecutableInPackageArgs,
): void {
  const helperPaths = resolveNodePtySpawnHelperPaths({
    packageDirectory: args.packageDirectory,
  });

  if (helperPaths.length === 0) {
    args.logger.warn({
      component: "terminal-manager",
      msg: NODE_PTY_SPAWN_HELPER_MISSING_MESSAGE,
      searched: resolveNodePtySpawnHelperCandidatePaths({
        packageDirectory: args.packageDirectory,
      }),
    });

    return;
  }

  for (const helperPath of helperPaths) {
    if (!pathIsExecutableSync(helperPath)) {
      chmodSync(helperPath, 0o755);
    }

    if (!pathIsExecutableSync(helperPath)) {
      throw new Error(`node-pty spawn-helper is not executable: ${helperPath}`);
    }
  }
}

export function ensureNodePtySpawnHelperExecutable(
  logger: HostDaemonLogger,
): void {
  if (nodePtySpawnHelperChecked || process.platform !== "darwin") {
    return;
  }

  nodePtySpawnHelperChecked = true;

  const packageJsonPath = requireForNodePty.resolve("node-pty/package.json");
  ensureNodePtySpawnHelpersExecutableInPackage({
    logger,
    packageDirectory: path.dirname(packageJsonPath),
  });
}

async function pathIsExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

export async function resolveDefaultTerminalShell(): Promise<string> {
  if (process.platform === "win32") {
    return resolveWindowsTerminalShell({
      env: process.env,
      fileExists: pathIsExecutable,
    });
  }

  return resolvePosixTerminalShell({
    env: process.env,
    fileExists: pathIsExecutable,
  });
}

function buildTerminalEnv(args: BuildTerminalEnvArgs): NodeJS.ProcessEnv {
  const env = {
    ...sanitizeInheritedChildProcessEnv({ env: process.env }),
    ...args.shellEnv,
  };

  delete env.OMNYO_TERMINAL_SESSION_ID;

  return {
    ...env,
    OMNYO_TERMINAL_SESSION_ID: args.terminalId,
    COLORTERM: "truecolor",
    DISABLE_AUTO_TITLE: "true",
    FORCE_HYPERLINK: "1",
    PROMPT_EOL_MARK: "",
    TERM: "xterm-256color",
  };
}

function terminalTitleFromCommand(command: string): string {
  const normalized = command.trim().replace(/\s+/g, " ");

  if (displayWidth(normalized) <= 80) {
    return normalized;
  }

  return `${truncateToWidth(normalized, 77)}...`;
}

function terminalTitleForStart(
  message: TerminalOpenMessage,
  shell: string,
): string {
  switch (message.start.mode) {
    case "shell":
      return terminalShellTitle(shell);
    case "command":
      return terminalTitleFromCommand(message.start.command);
    case "argv":
      return message.start.timeoutMs !== undefined
        ? "Managed command"
        : terminalTitleFromCommand(message.start.argv.join(" "));
  }
}

async function requireTerminalCwd(cwd: string | null): Promise<string> {
  const resolvedCwd = cwd ?? os.homedir();

  if (!path.isAbsolute(resolvedCwd)) {
    throw new Error("Terminal cwd must be an absolute path");
  }

  const info = await stat(resolvedCwd);

  if (!info.isDirectory()) {
    throw new Error(`Terminal cwd is not a directory: ${resolvedCwd}`);
  }

  return resolvedCwd;
}

function createTerminalOperationCompletion(): TerminalOperationCompletion {
  let resolveCompletion: () => void = () => {
    throw new Error("Terminal operation completion resolver was not set");
  };

  const promise = new Promise<void>((resolve) => {
    resolveCompletion = resolve;
  });

  return { promise, resolve: resolveCompletion };
}

function consumePrimaryDeviceAttributesQueries(
  pendingQuery: PendingPrimaryDeviceAttributesQuery,
  data: string,
): PrimaryDeviceAttributesQueryResult {
  const input = pendingQuery + data;

  const nextPendingQuery: PendingPrimaryDeviceAttributesQuery = input.endsWith(
    "\u001b[0",
  )
    ? "\u001b[0"
    : input.endsWith("\u001b[")
      ? "\u001b["
      : input.endsWith("\u001b")
        ? "\u001b"
        : "";

  const completeInput = input.slice(0, input.length - nextPendingQuery.length);
  let queryCount = 0;

  const output = completeInput.replace(
    PRIMARY_DEVICE_ATTRIBUTES_QUERY_PATTERN,
    () => {
      queryCount += 1;

      return "";
    },
  );

  return {
    output,
    pendingQuery: nextPendingQuery,
    queryCount,
  };
}

export class TerminalManager {
  private readonly managedTerminalIds = new Set<string>();
  private readonly openingCommands = new Map<string, AbortController>();

  async recoverCommandExits(): Promise<void> {
    await this.options.managedCommandReceipts?.replay((exit) => {
      this.managedTerminalIds.add(exit.terminalId);
      this.options.sendMessage(exit);
    });
  }
  private readonly closeGracePeriodMs: number;
  private readonly exitedRetentionMs: number;
  private readonly maxExitedScrollbackBytes: number;
  private readonly maxExitedTerminals: number;
  private readonly maxRetainedExitedScrollbackBytes: number;
  private readonly maxRetainedExitedTerminals: number;
  private readonly ptyAdapter: TerminalPtyAdapter;
  private readonly resolveShell: ResolveTerminalShell;
  getDirectAccessActivityCount(): number {
    return (
      this.sessions.size +
      this.openingTerminalIds.size +
      this.terminalOperations.size
    );
  }
  private readonly terminalOperations = new Map<string, Promise<void>>();
  private readonly openingTerminalIds = new Set<string>();
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly exitedSessions = new Map<string, ExitedTerminalSession>();
  private readonly retainedTerminalIds = new Set<string>();

  constructor(private readonly options: TerminalManagerOptions) {
    this.closeGracePeriodMs =
      options.closeGracePeriodMs ?? DEFAULT_TERMINAL_CLOSE_GRACE_PERIOD_MS;
    this.exitedRetentionMs =
      options.exitedRetentionMs ?? HOST_DAEMON_TERMINAL_EXIT_RETENTION_MS;
    this.maxExitedScrollbackBytes =
      options.maxExitedScrollbackBytes ?? DEFAULT_MAX_EXITED_SCROLLBACK_BYTES;
    this.maxExitedTerminals =
      options.maxExitedTerminals ?? DEFAULT_MAX_EXITED_TERMINALS;
    this.maxRetainedExitedScrollbackBytes =
      options.maxRetainedExitedScrollbackBytes ??
      Math.max(this.maxExitedScrollbackBytes * 4, 64 * 1024 * 1024);
    this.maxRetainedExitedTerminals =
      options.maxRetainedExitedTerminals ??
      Math.max(this.maxExitedTerminals * 4, 128);
    this.ptyAdapter = options.ptyAdapter ?? nodePtyAdapter;
    this.resolveShell = options.resolveShell ?? resolveDefaultTerminalShell;
  }

  dispose(): void {
    this.releaseOutputStreams();

    for (const terminalId of [...this.exitedSessions.keys()]) {
      this.forgetExitedSession(terminalId);
    }

    this.retainedTerminalIds.clear();
  }

  setRetainedTerminals(terminalIds: readonly string[]): void {
    const next = new Set(terminalIds);

    for (const id of next) {
      if (!this.retainedTerminalIds.has(id)) {
        const exited = this.exitedSessions.get(id);

        if (
          exited?.expiryTimeout !== null &&
          exited?.expiryTimeout !== undefined
        ) {
          clearTimeout(exited.expiryTimeout);
          exited.expiryTimeout = null;
        }
      }
    }

    const removed: string[] = [];

    for (const id of this.retainedTerminalIds) {
      if (!next.has(id)) removed.push(id);
    }

    this.retainedTerminalIds.clear();

    for (const id of next) this.retainedTerminalIds.add(id);

    for (const id of removed) {
      const exited = this.exitedSessions.get(id);

      if (!exited) continue;

      if (this.maxExitedTerminals < 1 || this.exitedRetentionMs <= 0) {
        this.forgetExitedSession(id);
        continue;
      }

      this.exitedSessions.delete(id);
      this.exitedSessions.set(id, exited);

      if (exited.expiryTimeout !== null) {
        clearTimeout(exited.expiryTimeout);
      }

      const expiryTimeout = setTimeout(() => {
        exited.expiryTimeout = null;
        this.forgetExitedSession(exited.terminalId);
      }, this.exitedRetentionMs);

      expiryTimeout.unref();
      exited.expiryTimeout = expiryTimeout;
    }

    this.evictExitedSessions();
  }

  releaseOutputStreams(): void {
    for (const session of this.sessions.values()) {
      this.stopOutputStream(session);
    }
  }

  async handleMessage(message: HostDaemonServerTerminalMessage): Promise<void> {
    if (message.type === "terminal.close")
      this.openingCommands.get(message.terminalId)?.abort();

    if (
      message.type === "terminal.attach" &&
      !this.sessions.has(message.terminalId)
    ) {
      const exited = this.exitedSessions.get(message.terminalId);

      if (exited !== undefined) {
        this.sendTerminalReplay({
          message,
          nextSeq: exited.nextSeq,
          scrollback: exited.scrollback,
        });

        return;
      }
    }

    await this.runTerminalOperation({
      operation: () => this.handleSerializedMessage(message),
      terminalId: message.terminalId,
    });
  }

  private async handleSerializedMessage(
    message: HostDaemonServerTerminalMessage,
  ): Promise<void> {
    switch (message.type) {
      case "terminal.open":
        await this.openTerminal(message);

        return;
      case "terminal.attach":
        this.attachTerminal(message);

        return;
      case "terminal.input":
        this.writeTerminalInput(message.terminalId, message.dataBase64);

        return;
      case "terminal.resize":
        this.resizeTerminal({
          cols: message.cols,
          rows: message.rows,
          terminalId: message.terminalId,
        });

        return;
      case "terminal.close":
        await this.closeTerminal({
          reason: message.reason,
          terminalId: message.terminalId,
        });

        return;
      case "terminal.stream":
        this.setOutputStream(message.terminalId, message.enabled);

        return;
      case "terminal.ack":
        this.acknowledgeOutput(message.terminalId, message.nextSeq);

        return;
    }
  }

  async shutdownAll(
    reason: TerminalSessionCloseReason = "daemon-disconnect",
  ): Promise<void> {
    for (const controller of this.openingCommands.values()) controller.abort();

    const terminalIds = new Set([
      ...this.sessions.keys(),
      ...this.openingTerminalIds,
      ...this.terminalOperations.keys(),
    ]);

    await Promise.all(
      [...terminalIds].map((terminalId) =>
        this.runTerminalOperation({
          operation: () => this.shutdownTerminal({ reason, terminalId }),
          terminalId,
        }),
      ),
    );
  }

  private async openTerminal(message: TerminalOpenMessage): Promise<void> {
    const managed =
      message.start.mode === "argv" && message.start.timeoutMs !== undefined;

    if (
      this.managedTerminalIds.has(message.terminalId) ||
      this.sessions.has(message.terminalId)
    ) {
      this.sendTerminalError({
        code: "terminal_exists",
        message: managed
          ? "Managed command was already dispatched"
          : "Terminal session is already open",
        requestId: message.requestId,
        terminalId: message.terminalId,
      });

      return;
    }

    if (managed) {
      this.managedTerminalIds.add(message.terminalId);
      this.openingCommands.set(message.terminalId, new AbortController());
    }

    try {
      if (this.options.authorizeOpen) await this.options.authorizeOpen(message);
      await this.options.runtimeManager.runWorkspaceCommand(
        { paths: [], unscopedWriter: true },
        () => this.openTerminalAdmitted(message),
      );
    } catch (error) {
      if (
        !(error instanceof ExpectedCommandDispatchError) ||
        ![
          "workspace_identity_busy",
          "runtime_update_held",
          "direct_access_held",
          "shared_execution_unavailable",
        ].includes(error.code)
      )
        throw error;
      await this.rejectOpen({
        code: error.code,
        ...(managed ? { notStarted: true } : {}),
        message:
          error.code === "workspace_identity_busy"
            ? "Workspace setup is in progress. Try again shortly."
            : error.message,
        requestId: message.requestId,
        terminalId: message.terminalId,
      });
    } finally {
      this.openingCommands.delete(message.terminalId);
    }
  }

  private async openTerminalAdmitted(
    message: TerminalOpenMessage,
  ): Promise<void> {
    this.openingTerminalIds.add(message.terminalId);

    const signal = this.openingCommands.get(message.terminalId)?.signal;
    let launched: TerminalPtyProcess | undefined;

    try {
      if (signal && !supportsManagedCommands()) {
        await this.rejectOpen({
          code: "terminal_containment_unsupported",
          message: "Managed commands require process containment",
          requestId: message.requestId,
          terminalId: message.terminalId,
          notStarted: true,
        });

        return;
      }

      const target = await this.resolveTerminalOpenTarget(message);
      signal?.throwIfAborted();

      const env = operationEnvironment(
        message.contributedEnv,
        buildTerminalEnv({
          shellEnv: this.options.runtimeManager.getShellEnv(),
          terminalId: message.terminalId,
        }),
      );

      let shell: string;
      let pty: TerminalPtyProcess;

      if (
        message.start.mode === "argv" &&
        message.start.timeoutMs !== undefined
      ) {
        const [command, ...args] = message.start.argv;

        if (!command || message.start.argv.some((arg) => arg.includes("\0")))
          throw new Error("Invalid command arguments");
        shell = command;
        pty = await spawnManagedCommand({
          request: { command, args, cwd: target.cwd, env },
          logger: this.options.logger,
          timeoutMs: message.start.timeoutMs,
          gracePeriodMs: this.closeGracePeriodMs,
          cancelled: () => signal?.aborted === true,
        });
        launched = pty;
      } else {
        shell = await this.resolveShell();
        pty = this.ptyAdapter.spawn({
          args: terminalShellArgs({ shell, start: message.start }),
          cols: message.cols,
          cwd: target.cwd,
          env,
          file: shell,
          logger: this.options.logger,
          rows: message.rows,
        });
      }

      const session: TerminalSession = {
        startup:
          message.start.mode === "shell"
            ? {
                kind: "waiting",
                deadline: performance.now() + SHELL_STARTUP_LIMIT_MS,
              }
            : null,
        closeReason: null,
        closeTimeout: null,
        cols: message.cols,
        disposables: [],
        environmentId: target.environmentId,
        lastOutputFlushAt: 0,
        nextSeq: 0,
        outputBuffers: [],
        outputBytes: 0,
        outputStream: null,
        outputFlushCancel: null,
        pendingPrimaryDeviceAttributesQuery: "",
        pty,
        rows: message.rows,
        scrollback: [],
        scrollbackBytes: 0,
        terminalId: message.terminalId,
      };

      this.sessions.set(message.terminalId, session);

      if (target.environmentId !== null) {
        this.options.runtimeManager.markTerminalActive(
          target.environmentId,
          message.terminalId,
        );
      }

      session.disposables.push(
        pty.onData((data) => {
          if (pty.stopManaged) this.bufferTerminalOutput(session, data);
          else this.handleTerminalOutput(session, data);
        }),
        pty.onExit((event) => {
          void this.runTerminalOperation({
            operation: () =>
              this.finishTerminalSession({
                closeReason: session.closeReason ?? "process-exit",
                exitCode: event.exitCode,
                ...("treeTermination" in event ? { managed: event } : {}),
                session,
              }),
            terminalId: session.terminalId,
          }).catch((error) => {
            this.options.logger.warn(
              {
                terminalId: session.terminalId,
                ...runtimeErrorLogFields(error),
              },
              "Terminal exit handler failed",
            );
          });
        }),
      );
      this.options.sendMessage({
        type: "terminal.opened",
        requestId: message.requestId,
        terminalId: message.terminalId,
        shell,
        title: terminalTitleForStart(message, shell),
        initialCwd: target.cwd,
        cols: message.cols,
        rows: message.rows,
      });
    } catch (error) {
      if (launched?.stopManaged) {
        const result = await launched.stopManaged();
        const session = this.sessions.get(message.terminalId);

        if (session)
          await this.finishTerminalSession({
            closeReason: "open-timeout",
            exitCode: null,
            managed: result,
            session,
          });

        return;
      }

      const code =
        error instanceof ExpectedCommandDispatchError &&
        error.code === "workspace_type_mismatch"
          ? error.code
          : "terminal_open_failed";

      await this.rejectOpen({
        code,
        ...(signal ? { notStarted: true } : {}),
        message: error instanceof Error ? error.message : String(error),
        requestId: message.requestId,
        terminalId: message.terminalId,
      });
    } finally {
      this.openingTerminalIds.delete(message.terminalId);
    }
  }

  private async resolveTerminalOpenTarget(
    message: TerminalOpenMessage,
  ): Promise<ResolvedTerminalOpenTarget> {
    switch (message.target.kind) {
      case "workspace": {
        const entry = await requireResolvedWorkspaceForCommand({
          environmentId: message.target.environmentId,
          runtimeManager: this.options.runtimeManager,
          workspaceContext: message.target.workspaceContext,
        });

        return {
          cwd: entry.path,
          environmentId: message.target.environmentId,
        };
      }

      case "host_path":
        return {
          cwd: await requireTerminalCwd(message.target.cwd),
          environmentId: null,
        };
    }
  }

  private attachTerminal(message: TerminalAttachMessage): void {
    const session = this.sessions.get(message.terminalId);

    if (session) {
      this.flushTerminalOutput(session);
      this.sendTerminalReplay({
        message,
        nextSeq: session.nextSeq,
        scrollback: session.scrollback,
      });

      return;
    }

    const exited = this.exitedSessions.get(message.terminalId);

    if (exited) {
      this.sendTerminalReplay({
        message,
        nextSeq: exited.nextSeq,
        scrollback: exited.scrollback,
      });

      return;
    }

    this.sendTerminalError({
      code: "terminal_not_found",
      message: "Terminal session is not open",
      requestId: message.requestId,
      terminalId: message.terminalId,
    });
  }

  private sendTerminalReplay(args: SendTerminalReplayArgs): void {
    // INVARIANT: Chunks are ordered by sequence. Keep the last eligible chunk intact.
    let first = args.scrollback.length;
    let bytes = 0;

    const earliest = Math.max(0, first - (args.message.limitChunks ?? first));

    while (first > earliest) {
      const entry = args.scrollback[first - 1]!;

      if (entry.chunk.seq < args.message.sinceSeq) break;

      if (
        first < args.scrollback.length &&
        bytes + entry.byteLength > args.message.tailBytes
      )
        break;
      bytes += entry.byteLength;
      first--;
    }

    const chunks = args.scrollback.slice(first).map((entry) => entry.chunk);
    this.options.sendMessage({
      type: "terminal.replay",
      requestId: args.message.requestId,
      terminalId: args.message.terminalId,
      chunks,
      replayStartSeq: chunks[0]?.seq ?? args.nextSeq,
      nextSeq: args.nextSeq,
    });
  }

  async foreground(terminalId: string): Promise<TerminalForegroundResult> {
    const session = this.sessions.get(terminalId);

    if (!session || session.closeReason !== null) return { state: "idle" };

    if (session.startup?.kind === "buffering") return { state: "unknown" };

    return session.pty.foreground();
  }

  private writeTerminalInput(terminalId: string, dataBase64: string): void {
    const session = this.sessions.get(terminalId);

    if (!session) {
      return;
    }

    if (session.closeReason !== null) return;
    const input = Buffer.from(dataBase64, "base64");

    if (input.length === 0) return;

    if (session.startup !== null) {
      if (input.length === 1 && input[0] === 3) {
        this.finishShellStartup(session, "discard");
      } else {
        if (session.startup.kind === "waiting") {
          const remaining = session.startup.deadline - performance.now();

          if (remaining > 0) {
            const timer = setTimeout(
              () => this.finishShellStartup(session, "flush"),
              remaining,
            );

            timer.unref();
            session.startup = {
              kind: "buffering",
              timer,
              chunks: [],
              bytes: 0,
            };
          }
        }

        const startup = session.startup;

        if (
          startup.kind === "buffering" &&
          startup.bytes + input.length <= SHELL_STARTUP_MAX_BYTES
        ) {
          startup.chunks.push(input);
          startup.bytes += input.length;

          return;
        }

        this.finishShellStartup(session, "flush");
      }
    }

    session.pty.write(input);
  }

  private finishShellStartup(
    session: TerminalSession,
    action: "discard" | "flush",
  ): void {
    const startup = session.startup;
    session.startup = null;

    if (startup?.kind !== "buffering") return;
    clearTimeout(startup.timer);

    if (
      action === "flush" &&
      this.sessions.get(session.terminalId) === session &&
      session.closeReason === null &&
      !session.pty.hasExited()
    ) {
      session.pty.write(Buffer.concat(startup.chunks, startup.bytes));
    }
  }

  private resizeTerminal(args: ResizeTerminalArgs): void {
    const session = this.sessions.get(args.terminalId);

    if (!session) {
      return;
    }

    if (session.cols === args.cols && session.rows === args.rows) {
      return;
    }

    session.cols = args.cols;
    session.rows = args.rows;
    session.pty.resize(args.cols, args.rows);
  }

  private async closeTerminal(args: CloseTerminalArgs): Promise<void> {
    const session = this.sessions.get(args.terminalId);

    if (!session) {
      if (this.managedTerminalIds.has(args.terminalId)) return;
      this.options.sendMessage({
        type: "terminal.exited",
        terminalId: args.terminalId,
        exitCode: null,
        closeReason: args.reason,
      });

      return;
    }

    if (session.closeReason !== null) {
      return;
    }

    this.finishShellStartup(session, "discard");
    session.closeReason = args.reason;

    if (session.pty.stopManaged) {
      await this.finishTerminalSession({
        managed: await session.pty.stopManaged(),
        closeReason: args.reason,
        exitCode: null,
        session,
      });

      return;
    }

    session.closeTimeout = setTimeout(() => {
      session.closeTimeout = null;
      void this.runTerminalOperation({
        operation: () => this.forceCloseTerminal(session),
        terminalId: session.terminalId,
      });
    }, this.closeGracePeriodMs);

    try {
      session.pty.kill();
    } catch (error) {
      this.options.logger.warn(
        {
          terminalId: args.terminalId,
          ...runtimeErrorLogFields(error),
        },
        "Failed to kill terminal",
      );
      this.finishTerminalSession({
        closeReason: args.reason,
        exitCode: null,
        session,
      });
    }
  }

  private forceCloseTerminal(session: TerminalSession): void {
    if (this.sessions.get(session.terminalId) !== session) {
      return;
    }

    this.options.logger.warn(
      { terminalId: session.terminalId },
      "Terminal did not exit after close; forcing cleanup",
    );

    try {
      session.pty.kill("SIGKILL");
    } catch (error) {
      this.options.logger.warn(
        {
          terminalId: session.terminalId,
          ...runtimeErrorLogFields(error),
        },
        "Failed to force kill terminal",
      );
    }

    this.finishTerminalSession({
      closeReason: session.closeReason ?? "user",
      exitCode: null,
      session,
    });
  }

  private shutdownTerminal(args: ShutdownTerminalArgs): void | Promise<void> {
    const session = this.sessions.get(args.terminalId);

    if (!session) {
      return;
    }

    this.stopOutputStream(session);

    if (session.pty.stopManaged) return this.closeTerminal(args);

    try {
      session.pty.kill();
    } catch (error) {
      this.options.logger.warn(
        {
          terminalId: session.terminalId,
          ...runtimeErrorLogFields(error),
        },
        "Failed to kill terminal during shutdown",
      );
    }

    this.finishTerminalSession({
      closeReason: args.reason,
      exitCode: null,
      session,
    });
  }

  private handleTerminalOutput(session: TerminalSession, data: string): void {
    if (this.sessions.get(session.terminalId) !== session) {
      return;
    }

    const result = consumePrimaryDeviceAttributesQueries(
      session.pendingPrimaryDeviceAttributesQuery,
      data,
    );

    session.pendingPrimaryDeviceAttributesQuery = result.pendingQuery;

    if (result.queryCount > 0) {
      const replyCount = Math.min(
        result.queryCount,
        MAX_PRIMARY_DEVICE_ATTRIBUTES_REPLIES_PER_CHUNK,
      );

      session.pty.write(PRIMARY_DEVICE_ATTRIBUTES_RESPONSE.repeat(replyCount));
    }

    this.bufferTerminalOutput(session, result.output);

    if (session.startup !== null && result.output.length > 0)
      this.finishShellStartup(session, "flush");
  }

  private bufferTerminalOutput(session: TerminalSession, data: string): void {
    const buffer = Buffer.from(data, "utf8");

    if (buffer.byteLength === 0) {
      return;
    }

    session.outputBuffers.push(buffer);
    session.outputBytes += buffer.byteLength;

    if (session.outputBytes >= MAX_OUTPUT_CHUNK_BYTES) {
      this.flushTerminalOutput(session);

      return;
    }

    if (session.outputFlushCancel !== null) {
      return;
    }

    const flush = () => {
      session.outputFlushCancel = null;
      this.flushTerminalOutput(session);
    };

    if (
      performance.now() - session.lastOutputFlushAt >=
      DEFAULT_OUTPUT_BATCH_DELAY_MS
    ) {
      const immediate = setImmediate(flush);
      session.outputFlushCancel = () => clearImmediate(immediate);

      return;
    }

    const timeout = setTimeout(flush, DEFAULT_OUTPUT_BATCH_DELAY_MS);
    session.outputFlushCancel = () => clearTimeout(timeout);
  }

  private flushTerminalOutput(session: TerminalSession): void {
    if (session.outputFlushCancel !== null) {
      session.outputFlushCancel();
      session.outputFlushCancel = null;
    }

    if (
      this.sessions.get(session.terminalId) !== session ||
      session.outputBytes === 0
    ) {
      session.outputBuffers = [];
      session.outputBytes = 0;

      return;
    }

    const buffer = Buffer.concat(session.outputBuffers, session.outputBytes);
    session.outputBuffers = [];
    session.outputBytes = 0;
    session.lastOutputFlushAt = performance.now();

    for (
      let offset = 0;
      offset < buffer.byteLength;
      offset += MAX_OUTPUT_CHUNK_BYTES
    ) {
      const dataBuffer = buffer.subarray(
        offset,
        Math.min(offset + MAX_OUTPUT_CHUNK_BYTES, buffer.byteLength),
      );

      const chunk = {
        seq: session.nextSeq,
        dataBase64: dataBuffer.toString("base64"),
      };

      session.nextSeq += 1;

      const entry: ScrollbackEntry = {
        byteLength: dataBuffer.byteLength,
        chunk,
      };

      session.scrollback.push(entry);
      session.scrollbackBytes += entry.byteLength;
      this.pruneScrollback(session);

      if (session.outputStream === null) {
        continue;
      }

      this.recordUnacknowledgedOutput(session, session.outputStream, entry);
      this.options.sendMessage({
        type: "terminal.output",
        terminalId: session.terminalId,
        chunk,
      });
    }
  }

  private setOutputStream(terminalId: string, enabled: boolean): void {
    const session = this.sessions.get(terminalId);

    if (!session) {
      return;
    }

    if (!enabled) {
      this.stopOutputStream(session);

      return;
    }

    if (session.outputStream !== null || session.closeReason !== null) {
      return;
    }

    session.outputStream = {
      acknowledgedNextSeq: session.nextSeq,
      pausedExitPoll: null,
      unacknowledgedBytes: 0,
      unacknowledgedChunks: [],
    };
  }

  private acknowledgeOutput(terminalId: string, nextSeq: number): void {
    const session = this.sessions.get(terminalId);
    const flow = session?.outputStream;

    if (!session || !flow || nextSeq <= flow.acknowledgedNextSeq) {
      return;
    }

    flow.acknowledgedNextSeq = nextSeq;
    let acknowledgedChunks = 0;

    for (const chunk of flow.unacknowledgedChunks) {
      if (chunk.seq >= nextSeq) {
        break;
      }

      flow.unacknowledgedBytes -= chunk.byteLength;
      acknowledgedChunks += 1;
    }

    flow.unacknowledgedChunks.splice(0, acknowledgedChunks);

    if (
      flow.pausedExitPoll !== null &&
      flow.unacknowledgedBytes <= OUTPUT_STREAM_RESUME_BYTES
    ) {
      this.resumeOutput(session, flow);
    }
  }

  private recordUnacknowledgedOutput(
    session: TerminalSession,
    flow: TerminalOutputStream,
    entry: ScrollbackEntry,
  ): void {
    flow.unacknowledgedChunks.push({
      byteLength: entry.byteLength,
      seq: entry.chunk.seq,
    });
    flow.unacknowledgedBytes += entry.byteLength;

    if (
      flow.pausedExitPoll !== null ||
      flow.unacknowledgedBytes <= OUTPUT_STREAM_PAUSE_BYTES ||
      session.pty.hasExited()
    ) {
      return;
    }

    session.pty.pause();
    flow.pausedExitPoll = setInterval(() => {
      if (session.pty.hasExited()) {
        this.resumeOutput(session, flow);
      }
    }, PAUSED_PROCESS_EXIT_POLL_MS);
  }

  private resumeOutput(
    session: TerminalSession,
    flow: TerminalOutputStream,
  ): void {
    if (flow.pausedExitPoll === null) {
      return;
    }

    clearInterval(flow.pausedExitPoll);
    flow.pausedExitPoll = null;
    session.pty.resume();
  }

  private stopOutputStream(session: TerminalSession): void {
    const flow = session.outputStream;

    if (flow === null) {
      return;
    }

    session.outputStream = null;
    this.resumeOutput(session, flow);
  }

  private pruneScrollback(session: TerminalSession): void {
    while (
      session.scrollbackBytes > HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_BYTES ||
      session.scrollback.length > HOST_DAEMON_TERMINAL_SCROLLBACK_MAX_CHUNKS
    ) {
      const removed = session.scrollback.shift();

      if (!removed) {
        return;
      }

      session.scrollbackBytes -= removed.byteLength;
    }
  }

  private async finishTerminalSession(
    args: FinishTerminalSessionArgs,
  ): Promise<void> {
    if (this.sessions.get(args.session.terminalId) !== args.session) {
      return;
    }

    if (args.session.pendingPrimaryDeviceAttributesQuery.length > 0) {
      this.bufferTerminalOutput(
        args.session,
        args.session.pendingPrimaryDeviceAttributesQuery,
      );
      args.session.pendingPrimaryDeviceAttributesQuery = "";
    }

    this.finishShellStartup(args.session, "discard");
    this.flushTerminalOutput(args.session);
    this.stopOutputStream(args.session);

    if (args.session.closeTimeout !== null) {
      clearTimeout(args.session.closeTimeout);
      args.session.closeTimeout = null;
    }

    this.sessions.delete(args.session.terminalId);
    this.retainExitedSession(args.session);

    if (args.session.environmentId !== null) {
      this.options.runtimeManager.markTerminalInactive(
        args.session.environmentId,
        args.session.terminalId,
      );
    }

    for (const disposable of args.session.disposables) {
      disposable.dispose();
    }

    try {
      args.session.pty.dispose();
    } catch (error) {
      this.options.logger.warn(
        {
          terminalId: args.session.terminalId,
          ...runtimeErrorLogFields(error),
        },
        "Failed to dispose terminal PTY",
      );
    }

    const exit: TerminalExit = {
      type: "terminal.exited",
      terminalId: args.session.terminalId,
      exitCode: args.exitCode,
      closeReason: args.closeReason,
    };

    await this.sendExit(exit, args.managed);
  }

  private async rejectOpen(args: SendTerminalErrorArgs): Promise<void> {
    this.sendTerminalError(args);

    if (args.notStarted)
      await this.sendExit(
        {
          type: "terminal.exited",
          terminalId: args.terminalId,
          exitCode: null,
          closeReason: "open-timeout",
        },
        { treeTermination: "confirmed", timedOut: false, exitCode: null },
      );
  }

  private async sendExit(
    exit: TerminalExit,
    managed?: ManagedCommandExit,
  ): Promise<void> {
    if (managed) {
      exit.treeTermination = managed.treeTermination;
      exit.timedOut = managed.timedOut;
      exit.daemonInstanceId = this.options.managedCommandReceipts?.instanceId;
      exit.exitedAt = Date.now();
      await this.options.managedCommandReceipts?.save(exit);
    }

    this.options.sendMessage(exit);
  }

  private retainExitedSession(session: TerminalSession): void {
    const retained = this.retainedTerminalIds.has(session.terminalId);

    if (
      !retained &&
      (this.maxExitedTerminals < 1 || this.exitedRetentionMs <= 0)
    ) {
      return;
    }

    this.forgetExitedSession(session.terminalId);

    const exited: ExitedTerminalSession = {
      expiryTimeout: null,
      nextSeq: session.nextSeq,
      scrollback: session.scrollback,
      scrollbackBytes: session.scrollbackBytes,
      terminalId: session.terminalId,
    };

    if (!retained) {
      const expiryTimeout = setTimeout(() => {
        exited.expiryTimeout = null;
        this.forgetExitedSession(exited.terminalId);
      }, this.exitedRetentionMs);

      expiryTimeout.unref();
      exited.expiryTimeout = expiryTimeout;
    }

    this.exitedSessions.set(exited.terminalId, exited);
    this.evictExitedSessions();
  }

  private evictExitedSessions(): void {
    let unretainedCount = 0;
    let unretainedBytes = 0;
    let retainedCount = 0;
    let retainedBytes = 0;

    for (const [id, exited] of this.exitedSessions) {
      if (this.retainedTerminalIds.has(id)) {
        retainedCount += 1;
        retainedBytes += exited.scrollbackBytes;
      } else {
        unretainedCount += 1;
        unretainedBytes += exited.scrollbackBytes;
      }
    }

    if (
      unretainedCount > this.maxExitedTerminals ||
      (unretainedCount > 1 && unretainedBytes > this.maxExitedScrollbackBytes)
    ) {
      for (const [id, exited] of [...this.exitedSessions]) {
        if (this.retainedTerminalIds.has(id)) continue;

        if (
          unretainedCount <= this.maxExitedTerminals &&
          (unretainedCount <= 1 ||
            unretainedBytes <= this.maxExitedScrollbackBytes)
        ) {
          break;
        }

        unretainedCount -= 1;
        unretainedBytes -= exited.scrollbackBytes;
        this.forgetExitedSession(id);
      }
    }

    if (
      retainedCount > this.maxRetainedExitedTerminals ||
      (retainedCount > 1 &&
        retainedBytes > this.maxRetainedExitedScrollbackBytes)
    ) {
      for (const [id, exited] of [...this.exitedSessions]) {
        if (!this.retainedTerminalIds.has(id)) continue;

        if (
          retainedCount <= this.maxRetainedExitedTerminals &&
          (retainedCount <= 1 ||
            retainedBytes <= this.maxRetainedExitedScrollbackBytes)
        ) {
          break;
        }

        retainedCount -= 1;
        retainedBytes -= exited.scrollbackBytes;
        this.forgetExitedSession(id);
      }
    }
  }

  private forgetExitedSession(terminalId: string): void {
    const exited = this.exitedSessions.get(terminalId);

    if (!exited) {
      return;
    }

    if (exited.expiryTimeout !== null) {
      clearTimeout(exited.expiryTimeout);
      exited.expiryTimeout = null;
    }

    this.exitedSessions.delete(terminalId);
  }

  private sendTerminalError(args: SendTerminalErrorArgs): void {
    this.options.sendMessage({
      type: "terminal.error",
      ...(args.notStarted ? { notStarted: true } : {}),
      requestId: args.requestId,
      terminalId: args.terminalId,
      code: args.code,
      message: args.message,
    });
  }

  private runTerminalOperation(args: RunTerminalOperationArgs): Promise<void> {
    const previousOperation = this.terminalOperations.get(args.terminalId);
    const completion = createTerminalOperationCompletion();
    this.terminalOperations.set(args.terminalId, completion.promise);

    const operation = this.runTerminalOperationAfterPrevious({
      operation: args.operation,
      previousOperation,
    });

    void operation.then(
      () => {
        completion.resolve();
      },
      () => {
        completion.resolve();
      },
    );
    void completion.promise.then(() => {
      if (this.terminalOperations.get(args.terminalId) === completion.promise) {
        this.terminalOperations.delete(args.terminalId);
      }
    });

    return operation;
  }

  private async runTerminalOperationAfterPrevious(
    args: RunTerminalOperationAfterPreviousArgs,
  ): Promise<void> {
    if (args.previousOperation) {
      await args.previousOperation;
    }

    await args.operation();
  }
}
