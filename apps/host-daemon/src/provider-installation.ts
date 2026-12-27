import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { PassThrough, type Readable } from "node:stream";
import { spawn as spawnProcess } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import semver from "semver";
import type {
  ProviderInstallationCommand,
  ProviderInstallationStatus,
  ProviderInstallationVerification,
} from "@omnyo/provider-bridge-protocol";
import {
  providerCliInstallEventSchema,
  type HostDaemonOnlineRpcResult,
  type ProviderCliInstallEvent,
  type ProviderInstallationOperation,
} from "@omnyo/host-daemon-contract";
import { spawn as spawnPty } from "node-pty";
import {
  createProcessStop,
  omitNpmScriptPolicyEnv,
  resolveExecutable,
  resolveWorkloadQosLaunch,
  sanitizeInheritedChildProcessEnv,
} from "@omnyo/process-utils";
import {
  ExpectedCommandDispatchError,
  getErrorCode,
  requireServerMove,
  resolveRuntimeBridgeLaunch,
  runtimeUpdateBusyMessage,
  type CommandDispatchOptions,
  type CommandOf,
} from "./command-dispatch-support.js";
import type { HostDaemonLogger } from "./logger.js";
import type { ServerMoveService } from "./server-move/service.js";
import { ensureNodePtySpawnHelperExecutable } from "./terminals/terminal-manager.js";

const nodePtyLogger: HostDaemonLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export interface ProviderInstallationProcess {
  stdout: Readable;
  stderr: Readable;
  kill(signal: NodeJS.Signals): boolean | Promise<void>;
  onError(listener: (error: Error) => void): void;
  onClose(
    listener: (exitCode: number | null, signal: NodeJS.Signals | null) => void,
  ): void;
}

export interface ProviderInstallationProcessSpawner {
  spawn(args: {
    command: string;
    args: string[];
    env?: NodeJS.ProcessEnv;
  }): ProviderInstallationProcess;
}

let activeProviderId: string | null = null;

export class ProviderInstallationInProgressError extends Error {
  readonly providerId: string;

  constructor(providerId: string) {
    super(`Provider installation already running for ${providerId}`);
    this.name = "ProviderInstallationInProgressError";
    this.providerId = providerId;
  }
}

const WINDOWS_BATCH_META_PATTERN = /([()[\]%!^"\x60<>&|;, *?])/gu;

function escapeWindowsBatchArgument(argument: string): string {
  let escaped = argument.replace(/(?=(\\+?)?)\1"/gu, '$1$1\\"');
  escaped = escaped.replace(/(?=(\\+?)?)\1$/gu, "$1$1");
  escaped = `"${escaped}"`;

  return escaped
    .replace(WINDOWS_BATCH_META_PATTERN, "^$1")
    .replace(WINDOWS_BATCH_META_PATTERN, "^$1");
}

export interface ManagedToolsDirs {
  toolsDir: string;
  toolsBinDir: string;
  npmPrefix: string;
  npmBinDir: string;
}

export function resolveManagedToolsDirs(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): ManagedToolsDirs {
  const toolsDir = path.join(dataDir, "tools");
  const toolsBinDir = path.join(toolsDir, "bin");
  const npmPrefix = path.join(toolsDir, "npm");

  return {
    toolsDir,
    toolsBinDir,
    npmPrefix,
    npmBinDir: platform === "win32" ? npmPrefix : path.join(npmPrefix, "bin"),
  };
}

function isNpmCommandName(command: string): boolean {
  const base = path.basename(command).toLowerCase();

  return base === "npm" || base === "npm.cmd" || base === "npm.exe";
}

export interface PrivateNpmInvocation {
  command: string;
  args: string[];
}

export function resolvePrivateNpmInvocation(
  command: string,
  args: readonly string[],
  options: {
    execPath?: string;
    platform?: NodeJS.Platform;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    pathExists?: (candidate: string) => boolean;
  } = {},
): PrivateNpmInvocation | null {
  if (!isNpmCommandName(command)) return null;

  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const nodeDir = path.dirname(execPath);
  const checkExists = options.pathExists ?? existsSync;

  const npmCliCandidates =
    platform === "win32"
      ? [path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js")]
      : [
          path.join(
            nodeDir,
            "..",
            "lib",
            "node_modules",
            "npm",
            "bin",
            "npm-cli.js",
          ),
          path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
        ];

  for (const candidate of npmCliCandidates) {
    if (checkExists(candidate)) {
      return { command: execPath, args: [candidate, ...args] };
    }
  }

  const directCandidates =
    platform === "win32"
      ? [path.join(nodeDir, "npm.cmd"), path.join(nodeDir, "npm")]
      : [path.join(nodeDir, "npm")];

  for (const candidate of directCandidates) {
    if (checkExists(candidate)) {
      return { command: candidate, args: [...args] };
    }
  }

  const fallback = resolveExecutable(command, {
    cwd: options.cwd ?? homedir(),
    env: options.env ?? process.env,
  });

  return fallback === undefined ? null : { command: fallback, args: [...args] };
}

export function withPrivateNpmPrefix(
  plan: ProviderInstallationCommand,
  dataDir: string | undefined,
  platform: NodeJS.Platform = process.platform,
): ProviderInstallationCommand {
  if (!dataDir || !isNpmCommandName(plan.command)) return plan;

  const isGlobalInstall =
    plan.args.includes("install") &&
    (plan.args.includes("-g") || plan.args.includes("--global"));

  const hasPrefix = plan.args.some(
    (arg) => arg === "--prefix" || arg.startsWith("--prefix="),
  );

  if (!isGlobalInstall || hasPrefix) return plan;

  const { npmPrefix } = resolveManagedToolsDirs(dataDir, platform);

  const globalIndex = plan.args.findIndex(
    (arg) => arg === "-g" || arg === "--global",
  );

  const nextArgs = [
    ...plan.args.slice(0, globalIndex + 1),
    "--prefix",
    npmPrefix,
    ...plan.args.slice(globalIndex + 1),
  ];

  const quotedPrefix = /^[A-Za-z0-9_./:@+-]+$/u.test(npmPrefix)
    ? npmPrefix
    : `'${npmPrefix.replace(/'/gu, "'\\''")}'`;

  return {
    command: plan.command,
    args: nextArgs,
    displayCommand: `${plan.displayCommand} --prefix ${quotedPrefix}`,
  };
}

function spawnPipeProcess(args: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  verbatimArguments?: boolean;
}): ProviderInstallationProcess {
  const child = spawnProcess(args.command, args.args, {
    cwd: args.cwd,
    env: args.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    ...(args.verbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });

  const stop = createProcessStop(child);

  return {
    stdout: child.stdout,
    stderr: child.stderr,
    async kill() {
      const result = await stop();

      if (result.treeTermination !== "confirmed") {
        throw new Error("Provider updater process tree did not stop");
      }
    },
    onError(listener) {
      child.on("error", listener);
    },
    onClose(listener) {
      child.on("close", listener);
    },
  };
}

function createProviderInstallationProcessSpawner(
  logger: Pick<HostDaemonLogger, "warn"> = nodePtyLogger,
): ProviderInstallationProcessSpawner {
  return {
    spawn(args) {
      const cwd = homedir();
      const env = omitNpmScriptPolicyEnv(args.env ?? process.env);

      const npmInvocation = resolvePrivateNpmInvocation(
        args.command,
        args.args,
        { cwd, env },
      );

      let command: string;
      let spawnArgs: string[];

      if (npmInvocation !== null) {
        command = npmInvocation.command;
        spawnArgs = npmInvocation.args;
      } else {
        const resolved = resolveExecutable(args.command, { cwd, env });

        if (resolved === undefined) {
          if (isNpmCommandName(args.command)) {
            throw new Error(
              "Node.js / npm is required to install this provider CLI. Install Node.js and try again.",
            );
          }

          throw new Error(`Executable not found: ${args.command}`);
        }

        command = resolved;
        spawnArgs = args.args;
      }

      if (process.platform === "win32") {
        const isBatchCommand = /\.(?:cmd|bat)$/iu.test(command);
        let launchCommand = command;
        let launchArgs = spawnArgs;

        if (isBatchCommand) {
          const interpreterKey = Object.keys(env)
            .sort()
            .find((key) => key.toUpperCase() === "COMSPEC");

          const interpreter = env[interpreterKey ?? "ComSpec"];

          if (!interpreter) {
            throw new Error("Windows command interpreter is unavailable");
          }

          const batchCommand = [
            command.replace(WINDOWS_BATCH_META_PATTERN, "^$1"),
            ...spawnArgs.map(escapeWindowsBatchArgument),
          ].join(" ");

          launchCommand = interpreter;
          launchArgs = ["/d", "/v:off", "/s", "/c", `"${batchCommand}"`];
        }

        return spawnPipeProcess({
          command: launchCommand,
          args: launchArgs,
          cwd,
          env,
          verbatimArguments: isBatchCommand,
        });
      }

      const launch = resolveWorkloadQosLaunch({
        command,
        args: spawnArgs,
        cwd,
        env,
      });

      try {
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        ensureNodePtySpawnHelperExecutable(nodePtyLogger);

        const pty = spawnPty(launch.command, launch.args, {
          cols: 120,
          cwd,
          env,
          name: "xterm-256color",
          rows: 30,
        });

        pty.onData((data) => stdout.write(data));
        pty.onExit(() => {
          stdout.end();
          stderr.end();
        });

        return {
          stdout,
          stderr,
          kill(signal) {
            pty.kill(signal);

            return true;
          },
          onError(listener) {
            void listener;
          },
          onClose(listener) {
            pty.onExit((event) => listener(event.exitCode, null));
          },
        };
      } catch (error) {
        logger.warn(
          { err: error, command: launch.command },
          "PTY unavailable for provider installation; falling back to piped process",
        );

        return spawnPipeProcess({
          command: launch.command,
          args: launch.args,
          cwd,
          env,
        });
      }
    },
  };
}

export function streamProviderInstallation(args: {
  providerId: string;
  plan: ProviderInstallationCommand;
  env?: NodeJS.ProcessEnv;
  logger?: Pick<HostDaemonLogger, "warn">;
  processSpawner?: ProviderInstallationProcessSpawner;
}): ReadableStream<Uint8Array> {
  if (activeProviderId !== null) {
    throw new ProviderInstallationInProgressError(activeProviderId);
  }

  activeProviderId = args.providerId;
  let closed = false;
  let child: ProviderInstallationProcess | null = null;

  const release = () => {
    if (activeProviderId === args.providerId) activeProviderId = null;
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();

      const write = (event: ProviderCliInstallEvent) => {
        if (closed) return;
        const parsed = providerCliInstallEventSchema.parse(event);
        controller.enqueue(encoder.encode(`${JSON.stringify(parsed)}\n`));
      };

      const close = () => {
        if (closed) return;
        closed = true;
        release();
        controller.close();
      };

      write({
        type: "started",
        provider: args.providerId,
        command: args.plan.displayCommand,
      });

      try {
        const processArgs: Parameters<
          ProviderInstallationProcessSpawner["spawn"]
        >[0] = {
          command: args.plan.command,
          args: [...args.plan.args],
        };

        if (args.env !== undefined) processArgs.env = args.env;

        child = (
          args.processSpawner ??
          createProviderInstallationProcessSpawner(args.logger)
        ).spawn(processArgs);
      } catch (error) {
        write({
          type: "error",
          provider: args.providerId,
          message: error instanceof Error ? error.message : String(error),
        });
        close();

        return;
      }

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (text: string) =>
        write({
          type: "output",
          provider: args.providerId,
          stream: "stdout",
          text,
        }),
      );
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (text: string) =>
        write({
          type: "output",
          provider: args.providerId,
          stream: "stderr",
          text,
        }),
      );
      child.onError((error) => {
        write({
          type: "error",
          provider: args.providerId,
          message: error.message,
        });
        close();
      });
      child.onClose((exitCode, signal) => {
        write({
          type: "completed",
          provider: args.providerId,
          exitCode,
          signal,
          success: exitCode === 0,
        });
        close();
      });
    },
    async cancel() {
      closed = true;
      await child?.kill("SIGTERM");
      release();
    },
  });
}

export function providerCliEnvFromShellEnv(
  shellEnv: NodeJS.ProcessEnv,
  dataDir?: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...shellEnv };

  const sanitized = omitNpmScriptPolicyEnv(
    sanitizeInheritedChildProcessEnv({
      env: mergedEnv,
      ...(shellEnv.PATH === undefined ? {} : { shellPath: shellEnv.PATH }),
    }),
  );

  if (dataDir) {
    const tools = resolveManagedToolsDirs(dataDir, platform);
    const delimiter = platform === "win32" ? ";" : ":";

    const existing = sanitized.PATH
      ? sanitized.PATH.split(delimiter).filter(Boolean)
      : [];

    const ordered: string[] = [];

    for (const entry of [tools.toolsBinDir, tools.npmBinDir, ...existing]) {
      if (!ordered.includes(entry)) ordered.push(entry);
    }

    sanitized.PATH = ordered.join(delimiter);
    sanitized.NPM_CONFIG_PREFIX = tools.npmPrefix;
  }

  delete sanitized.ELECTRON_RUN_AS_NODE;
  delete sanitized.CLAUDECODE;
  delete sanitized.CLAUDE_CODE_ENTRYPOINT;

  return sanitized;
}

function handleProviderCliInstallEventLine(
  line: string,
  events: ProviderCliInstallEvent[],
  onEvent?: (event: ProviderCliInstallEvent) => void,
): void {
  const trimmedLine = line.trim();

  if (trimmedLine.length === 0) {
    return;
  }

  const event = providerCliInstallEventSchema.parse(JSON.parse(trimmedLine));
  events.push(event);
  onEvent?.(event);
}

function collectProviderCliInstallEventLines(
  buffer: string,
  events: ProviderCliInstallEvent[],
  onEvent?: (event: ProviderCliInstallEvent) => void,
): string {
  const lines = buffer.split(/\r?\n/u);
  const lastLine = lines.pop();

  for (const line of lines) {
    handleProviderCliInstallEventLine(line, events, onEvent);
  }

  return lastLine ?? "";
}

async function readProviderCliInstallEvents(
  stream: ReadableStream<Uint8Array>,
  onEvent?: (event: ProviderCliInstallEvent) => void,
): Promise<ProviderCliInstallEvent[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events: ProviderCliInstallEvent[] = [];
  let buffer = "";

  while (true) {
    const result = await reader.read();

    if (result.done) {
      break;
    }

    buffer += decoder.decode(result.value, { stream: true });
    buffer = collectProviderCliInstallEventLines(buffer, events, onEvent);
  }

  buffer += decoder.decode();
  handleProviderCliInstallEventLine(buffer, events, onEvent);

  return events;
}

function failProviderInstallationVerification(args: {
  providerId: string;
  events: ProviderCliInstallEvent[];
  message: string;
}): ProviderCliInstallEvent[] {
  const verifiedEvents = [...args.events];

  const completedIndex = verifiedEvents.findIndex(
    (event) => event.type === "completed" && event.success,
  );

  const completedEvent = verifiedEvents[completedIndex];

  if (completedEvent?.type !== "completed") {
    return args.events;
  }

  verifiedEvents[completedIndex] = { ...completedEvent, success: false };
  verifiedEvents.splice(completedIndex, 0, {
    type: "error",
    provider: args.providerId,
    code: "provider_installation_verification_failed",
    message: args.message,
  });

  return verifiedEvents;
}

function installationVerificationPassed(
  verification: ProviderInstallationVerification,
  status: ProviderInstallationStatus,
): boolean {
  switch (verification.kind) {
    case "installed":
      return status.installed;
    case "version_at_least": {
      const actual =
        status.currentVersion === null
          ? null
          : semver.valid(status.currentVersion);

      const expected = semver.valid(verification.version);

      return (
        actual !== null && expected !== null && semver.gte(actual, expected)
      );
    }

    case "version_changed": {
      const actual = status.currentVersion;

      if (actual === null) return false;

      const parsedActual = semver.valid(actual);
      const parsedPrevious = semver.valid(verification.previousVersion);

      return parsedActual !== null && parsedPrevious !== null
        ? semver.gt(parsedActual, parsedPrevious)
        : actual !== verification.previousVersion;
    }
  }

  return false;
}

const providerInstallLocks = new WeakMap<
  ServerMoveService,
  Map<string, string>
>();

const npmPrefixLocks = new WeakMap<ServerMoveService, Map<string, string>>();

function tryAcquireMapLock(
  store: WeakMap<ServerMoveService, Map<string, string>>,
  admission: ServerMoveService,
  key: string,
  ownerId: string,
): boolean {
  let locks = store.get(admission);

  if (locks === undefined) {
    locks = new Map();
    store.set(admission, locks);
  }

  const existing = locks.get(key);

  if (existing !== undefined && existing !== ownerId) return false;
  locks.set(key, ownerId);

  return true;
}

function releaseMapLock(
  store: WeakMap<ServerMoveService, Map<string, string>>,
  admission: ServerMoveService,
  key: string,
  ownerId: string,
): void {
  const locks = store.get(admission);

  if (locks?.get(key) === ownerId) {
    locks.delete(key);
  }
}

function tryAcquireProviderInstallLock(
  admission: ServerMoveService,
  providerId: string,
  ownerId: string,
): boolean {
  return tryAcquireMapLock(
    providerInstallLocks,
    admission,
    providerId,
    ownerId,
  );
}

function releaseProviderInstallLock(
  admission: ServerMoveService,
  providerId: string,
  ownerId: string,
): void {
  releaseMapLock(providerInstallLocks, admission, providerId, ownerId);
}

function tryAcquireNpmPrefixLock(
  admission: ServerMoveService,
  npmPrefix: string,
  ownerId: string,
): boolean {
  return tryAcquireMapLock(
    npmPrefixLocks,
    admission,
    path.resolve(npmPrefix),
    ownerId,
  );
}

function releaseNpmPrefixLock(
  admission: ServerMoveService,
  npmPrefix: string,
  ownerId: string,
): void {
  releaseMapLock(npmPrefixLocks, admission, path.resolve(npmPrefix), ownerId);
}

function assertRuntimeAllowsProviderInstall(
  admission: ServerMoveService,
): void {
  const status = admission.runtimeUpdateStatus("runtime");

  if (
    (status.held && status.scope === "runtime") ||
    status.activation ||
    status.directProbe
  ) {
    throw new ExpectedCommandDispatchError(
      "runtime_update_busy",
      status.activation
        ? "Worker admission is held for a server move activation"
        : status.directProbe
          ? "Worker admission is held for direct access handoff"
          : "Worker admission is held for a private runtime update",
    );
  }
}

function isProviderInstallLockHeld(
  admission: ServerMoveService,
  providerId: string,
  ownerId: string,
): boolean {
  return providerInstallLocks.get(admission)?.get(providerId) === ownerId;
}

type ProviderInstallationAdmission =
  | { kind: "install-lock"; providerId: string; ownerId: string }
  | { kind: "provider-hold"; ownerId: string };

function releaseProviderInstallationAdmission(
  admission: ServerMoveService,
  held: ProviderInstallationAdmission,
): void {
  if (held.kind === "install-lock") {
    releaseProviderInstallLock(admission, held.providerId, held.ownerId);

    return;
  }

  admission.releaseRuntimeUpdateHold(held.ownerId);
}

export async function runProviderInstallationOnHost(
  command: CommandOf<"provider.installation.run">,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResult<"provider.installation.run">> {
  const admission = requireServerMove(options);
  const ownerId = randomUUID();
  let held: ProviderInstallationAdmission;

  if (command.action === "install") {
    assertRuntimeAllowsProviderInstall(admission);

    if (
      !tryAcquireProviderInstallLock(admission, command.providerId, ownerId)
    ) {
      throw new ExpectedCommandDispatchError(
        "runtime_update_busy",
        `Provider installation already running for ${command.providerId}`,
      );
    }

    held = { kind: "install-lock", providerId: command.providerId, ownerId };
  } else {
    const ownCommands = options.runtimeUpdateOwnCommands ?? 0;

    let acquired = admission.tryAcquireProviderUpdateHold(
      ownCommands,
      ownerId,
      command.providerId,
    );

    if (
      !acquired &&
      !admission.runtimeUpdateStatus("provider", command.providerId).held &&
      admission.tryReserveProviderUpdateDrain(
        ownCommands,
        ownerId,
        15_000,
        command.providerId,
      )
    ) {
      const deadline = Date.now() + 15_000;

      try {
        while (!acquired && Date.now() < deadline) {
          await sleep(100);
          acquired = admission.tryAcquireProviderUpdateHold(
            ownCommands,
            ownerId,
            command.providerId,
          );
        }
      } finally {
        if (!acquired) admission.releaseProviderUpdateDrainReservation(ownerId);
      }
    }

    if (!acquired) {
      throw new ExpectedCommandDispatchError(
        "runtime_update_busy",
        runtimeUpdateBusyMessage(
          admission,
          ownCommands,
          ownerId,
          [],
          "provider",
        ),
      );
    }

    held = { kind: "provider-hold", ownerId };
  }

  try {
    return await executeProviderInstallationOnHost(command, options);
  } finally {
    releaseProviderInstallationAdmission(admission, held);
  }
}

async function executeProviderInstallationOnHost(
  command:
    | CommandOf<"provider.installation.run">
    | CommandOf<"provider.installation.start">,
  options: CommandDispatchOptions,
  callbacks?: {
    onVerifying: () => void;
    onEvent: (event: ProviderCliInstallEvent) => void;
  },
): Promise<HostDaemonOnlineRpcResult<"provider.installation.run">> {
  try {
    const env = providerCliEnvFromShellEnv(
      options.runtimeManager.getShellEnv(),
      options.dataDir,
    );

    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );

    const maintenanceArgs = {
      providerId: command.providerId,
      bridgeLaunch,
    };

    const run = await options.providerInstallationRun({
      ...maintenanceArgs,
      action: command.action,
    });

    if (!run.available) {
      return {
        events: [
          {
            type: "error",
            provider: command.providerId,
            code: "provider_installation_unavailable",
            message: run.message,
          },
        ],
      };
    }

    const plan = withPrivateNpmPrefix(run.command, options.dataDir);
    const admission = options.serverMove;
    const lockOwnerId = randomUUID();
    let lockedNpmPrefix: string | null = null;

    if (options.dataDir && isNpmCommandName(plan.command)) {
      const npmPrefix = resolveManagedToolsDirs(options.dataDir).npmPrefix;

      if (
        admission !== undefined &&
        !tryAcquireNpmPrefixLock(admission, npmPrefix, lockOwnerId)
      ) {
        return {
          events: [
            {
              type: "error",
              provider: command.providerId,
              code: "provider_installation_in_progress",
              message: `Another npm installation is currently modifying ${npmPrefix}. Wait for it to finish, then retry.`,
            },
          ],
        };
      }

      lockedNpmPrefix = admission !== undefined ? npmPrefix : null;
    }

    const stream =
      options.streamProviderInstallation ?? streamProviderInstallation;

    let events: ProviderCliInstallEvent[];

    try {
      if (lockedNpmPrefix !== null) {
        mkdirSync(lockedNpmPrefix, { recursive: true });
      } else if (options.dataDir && isNpmCommandName(plan.command)) {
        mkdirSync(resolveManagedToolsDirs(options.dataDir).npmPrefix, {
          recursive: true,
        });
      }

      events = await readProviderCliInstallEvents(
        stream({
          providerId: command.providerId,
          plan,
          env,
          logger: options.logger,
        }),
        callbacks?.onEvent,
      );
    } finally {
      if (lockedNpmPrefix !== null && admission !== undefined) {
        releaseNpmPrefixLock(admission, lockedNpmPrefix, lockOwnerId);
      }
    }

    if (events.some((event) => event.type === "completed" && event.success)) {
      callbacks?.onVerifying();

      await options.refreshShellEnv({ allowStale: false, force: true });
      await options.runtimeManager.invalidateProviderMaintenanceRuntime();

      try {
        const status = await options.providerInstallationStatus({
          ...maintenanceArgs,
          checkUpdates: false,
        });

        if (!installationVerificationPassed(run.verification, status)) {
          events = failProviderInstallationVerification({
            providerId: command.providerId,
            events,
            message: `${command.providerId} ${command.action} exited successfully, but the provider could not verify the installed result.`,
          });
        }
      } catch {
        events = failProviderInstallationVerification({
          providerId: command.providerId,
          events,
          message: `${command.providerId} ${command.action} exited successfully, but its installation status could not be verified.`,
        });
      }
    }

    return { events };
  } catch (error) {
    if (error instanceof ProviderInstallationInProgressError) {
      return {
        events: [
          {
            type: "error",
            provider: command.providerId,
            code: "provider_installation_in_progress",
            message: error.message,
          },
        ],
      };
    }

    throw error;
  }
}

interface ProviderInstallationOperationEntry {
  command: CommandOf<"provider.installation.start">;
  operation: ProviderInstallationOperation;
}

const providerInstallationOperations = new WeakMap<
  ServerMoveService,
  Map<string, ProviderInstallationOperationEntry>
>();

const PROVIDER_INSTALLATION_OPERATION_MAX_ENTRIES = 32;

function installationOperationSnapshot(
  operation: ProviderInstallationOperation,
): ProviderInstallationOperation {
  return {
    ...operation,
    events: operation.events
      .filter(
        (event) =>
          event.type !== "completed" ||
          operation.state === "completed" ||
          operation.state === "failed",
      )
      .map((event) => ({ ...event })),
  };
}

async function settleProviderInstallationOperation(args: {
  entry: ProviderInstallationOperationEntry;
  options: CommandDispatchOptions;
  admission: ServerMoveService;
  held: ProviderInstallationAdmission;
}): Promise<void> {
  const { entry, options, admission, held } = args;
  const { command, operation } = entry;
  let state: "completed" | "failed" = "failed";

  try {
    const result = await executeProviderInstallationOnHost(command, options, {
      onVerifying: () => {
        operation.state = "verifying";
      },
      onEvent: (event) => {
        operation.events.push(event);
      },
    });

    operation.events = result.events;
    state = result.events.some(
      (event) => event.type === "completed" && event.success,
    )
      ? "completed"
      : "failed";
  } catch (error) {
    operation.events = operation.events.map((event) =>
      event.type === "completed" ? { ...event, success: false } : event,
    );
    operation.events.push({
      type: "error",
      provider: command.providerId,
      code: getErrorCode(error),
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    try {
      releaseProviderInstallationAdmission(admission, held);
    } catch (error) {
      state = "failed";
      operation.events = operation.events.map((event) =>
        event.type === "completed" ? { ...event, success: false } : event,
      );
      operation.events.push({
        type: "error",
        provider: command.providerId,
        code: getErrorCode(error),
        message: error instanceof Error ? error.message : String(error),
      });
      options.logger.warn(
        { err: error, operationId: command.operationId },
        "Provider installation admission could not be released",
      );
    }

    operation.state = state;
  }
}

export async function startProviderInstallationOnHost(
  command: CommandOf<"provider.installation.start">,
  options: CommandDispatchOptions,
): Promise<ProviderInstallationOperation> {
  const admission = requireServerMove(options);
  let operations = providerInstallationOperations.get(admission);

  if (operations === undefined) {
    operations = new Map();
    providerInstallationOperations.set(admission, operations);
  }

  const previous = operations.get(command.operationId);

  if (previous !== undefined) {
    if (!isDeepStrictEqual(previous.command, command)) {
      throw new ExpectedCommandDispatchError(
        "provider_installation_operation_conflict",
        "Installation operation already exists with different inputs",
      );
    }

    return installationOperationSnapshot(previous.operation);
  }

  let held: ProviderInstallationAdmission;

  if (command.action === "install") {
    assertRuntimeAllowsProviderInstall(admission);

    if (
      !tryAcquireProviderInstallLock(
        admission,
        command.providerId,
        command.operationId,
      )
    ) {
      throw new ExpectedCommandDispatchError(
        "runtime_update_busy",
        `Provider installation already running for ${command.providerId}`,
      );
    }

    held = {
      kind: "install-lock",
      providerId: command.providerId,
      ownerId: command.operationId,
    };
  } else {
    const ownCommands = options.runtimeUpdateOwnCommands ?? 0;

    if (
      admission.runtimeUpdateStatus("provider", command.providerId).held ||
      !admission.tryAcquireProviderUpdateHold(
        ownCommands,
        command.operationId,
        command.providerId,
      )
    ) {
      if (!admission.runtimeUpdateStatus("provider", command.providerId).held) {
        admission.tryReserveProviderUpdateDrain(
          ownCommands,
          command.operationId,
          undefined,
          command.providerId,
        );
      }

      throw new ExpectedCommandDispatchError(
        "runtime_update_busy",
        runtimeUpdateBusyMessage(
          admission,
          ownCommands,
          command.operationId,
          [],
          "provider",
        ),
      );
    }

    held = { kind: "provider-hold", ownerId: command.operationId };
  }

  for (const [operationId, entry] of operations) {
    if (operations.size < PROVIDER_INSTALLATION_OPERATION_MAX_ENTRIES) break;

    if (
      entry.operation.state === "completed" ||
      entry.operation.state === "failed"
    ) {
      operations.delete(operationId);
    }
  }

  const entry: ProviderInstallationOperationEntry = {
    command,
    operation: {
      operationId: command.operationId,
      providerId: command.providerId,
      action: command.action,
      state: "installing",
      events: [],
    },
  };

  operations.set(command.operationId, entry);
  void settleProviderInstallationOperation({
    entry,
    options,
    admission,
    held,
  });

  return installationOperationSnapshot(entry.operation);
}

export async function getProviderInstallationOnHost(
  command: CommandOf<"provider.installation.get">,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResult<"provider.installation.get">> {
  const admission = requireServerMove(options);

  const entry = providerInstallationOperations
    .get(admission)
    ?.get(command.operationId);

  if (entry?.command.action === "install") {
    const held = isProviderInstallLockHeld(
      admission,
      entry.command.providerId,
      entry.command.operationId,
    );

    return {
      operation: installationOperationSnapshot(entry.operation),
      held,
      holdOwner: held ? entry.command.operationId : null,
    };
  }

  const { held, holdOwner } = admission.runtimeUpdateStatus();

  return {
    operation:
      entry === undefined
        ? null
        : installationOperationSnapshot(entry.operation),
    held,
    holdOwner,
  };
}
