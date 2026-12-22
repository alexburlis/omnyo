import { randomUUID } from "node:crypto";
import { PassThrough, type Readable } from "node:stream";
import { spawn as spawnProcess } from "node:child_process";
import { homedir } from "node:os";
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

function createProviderInstallationProcessSpawner(): ProviderInstallationProcessSpawner {
  return {
    spawn(args) {
      const cwd = homedir();
      const env = args.env ?? process.env;

      const command = resolveExecutable(args.command, { cwd, env });

      if (command === undefined) {
        if (args.command === "npm") {
          throw new Error(
            "Node.js / npm is required to install this provider CLI. Install Node.js and try again.",
          );
        }

        throw new Error(`Executable not found: ${args.command}`);
      }

      if (process.platform === "win32") {
        const isBatchCommand = /\.(?:cmd|bat)$/iu.test(command);
        let launchCommand = command;
        let launchArgs = args.args;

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
            ...args.args.map(escapeWindowsBatchArgument),
          ].join(" ");

          launchCommand = interpreter;
          launchArgs = ["/d", "/v:off", "/s", "/c", `"${batchCommand}"`];
        }

        const child = spawnProcess(launchCommand, launchArgs, {
          cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          windowsVerbatimArguments: isBatchCommand,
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

      const stdout = new PassThrough();
      const stderr = new PassThrough();
      ensureNodePtySpawnHelperExecutable(nodePtyLogger);

      const launch = resolveWorkloadQosLaunch({
        command,
        args: args.args,
        cwd,
        env,
      });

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
    },
  };
}

export function streamProviderInstallation(args: {
  providerId: string;
  plan: ProviderInstallationCommand;
  env?: NodeJS.ProcessEnv;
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
          args.processSpawner ?? createProviderInstallationProcessSpawner()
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

function providerCliEnvFromShellEnv(
  shellEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const sanitized = sanitizeInheritedChildProcessEnv({
    env: { ...process.env, ...shellEnv },
    ...(shellEnv.PATH === undefined ? {} : { shellPath: shellEnv.PATH }),
  });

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

export async function runProviderInstallationOnHost(
  command: CommandOf<"provider.installation.run">,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResult<"provider.installation.run">> {
  const admission = requireServerMove(options);
  const ownCommands = options.runtimeUpdateOwnCommands ?? 0;
  const ownerId = randomUUID();
  let acquired = admission.tryAcquireProviderUpdateHold(ownCommands, ownerId);

  if (
    !acquired &&
    !admission.runtimeUpdateStatus("provider").held &&
    admission.tryReserveProviderUpdateDrain(ownCommands, ownerId, 15_000)
  ) {
    const deadline = Date.now() + 15_000;

    try {
      while (!acquired && Date.now() < deadline) {
        await sleep(100);
        acquired = admission.tryAcquireProviderUpdateHold(ownCommands, ownerId);
      }
    } finally {
      if (!acquired) admission.releaseProviderUpdateDrainReservation(ownerId);
    }
  }

  if (!acquired) {
    throw new ExpectedCommandDispatchError(
      "runtime_update_busy",
      runtimeUpdateBusyMessage(admission, ownCommands, ownerId, [], "provider"),
    );
  }

  try {
    return await executeProviderInstallationOnHost(command, options);
  } finally {
    admission.releaseRuntimeUpdateHold(ownerId);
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

    const stream =
      options.streamProviderInstallation ?? streamProviderInstallation;

    let events = await readProviderCliInstallEvents(
      stream({
        providerId: command.providerId,
        plan: run.command,
        env,
      }),
      callbacks?.onEvent,
    );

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
}): Promise<void> {
  const { entry, options, admission } = args;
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
      admission.releaseRuntimeUpdateHold(command.operationId);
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

  const ownCommands = options.runtimeUpdateOwnCommands ?? 0;

  if (
    admission.runtimeUpdateStatus("provider").held ||
    !admission.tryAcquireProviderUpdateHold(ownCommands, command.operationId)
  ) {
    if (!admission.runtimeUpdateStatus("provider").held) {
      admission.tryReserveProviderUpdateDrain(ownCommands, command.operationId);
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
  void settleProviderInstallationOperation({ entry, options, admission });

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
