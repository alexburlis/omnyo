import { execFile, spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import semver from "semver";
import {
  APP_UPDATE_MODE_ENV_NAME,
  APP_UPDATE_PASSIVE_MODE,
  APP_UPDATE_RESTART_EXIT_CODE,
  APP_UPDATE_SHIM_PROTOCOL_ENV_NAME,
  APP_UPDATE_SHIM_PROTOCOL_VERSION,
  AppUpdateStateUnreadableError,
  formatAppUpdateStatePath,
  readAppUpdateBootstrapStateFile,
  type AppUpdateBootstrapState,
  type NpmAppRevision,
} from "@omnyo/config/app-update";
import { terminateChildProcess } from "@omnyo/config/child-process-exit";
import {
  isUsableNpmRevision,
  readPackageVersion,
} from "./app-update/npm-revision.js";
import { selectNpmRevision } from "./app-update/npm-shim.js";
import { isPrivateServerUpdateEnabled } from "./app-update/private-revision.js";
import { isPublicServerUpdateEnabled } from "./app-update/public-revision.js";
import {
  acquireShimLock,
  toShimExitCode,
  type AcquireShimLock,
  type LauncherUpdateMode,
  type ShimLock,
} from "./app-update/shim-support.js";

export const APP_UPDATE_BOOTSTRAP_ENTRY_ENV_NAME =
  "OMNYO_APP_UPDATE_BOOTSTRAP_ENTRY";

const LAUNCHER_MAX_OLD_SPACE_MB = 96;

const COORDINATOR_SUBCOMMANDS = new Set([
  "client",
  "host-daemon",
  "server",
  "status",
  "stop",
]);

export type LaunchdSupervisorState =
  | { phase: "starting" }
  | { phase: "running"; childPid: number | null }
  | { phase: "stopping"; signal: NodeJS.Signals }
  | { phase: "exited"; exitCode: number; signal: NodeJS.Signals | null };

export interface ParsedLaunchdSupervisorArgs {
  caffeinateOnAC: boolean;
  command: string;
  args: string[];
}

export interface RunLaunchdSupervisorArgs {
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  pid?: number;
  caffeinateBinary?: string;
  acquireLock?: AcquireShimLock;
  probeNodeAbi?: (
    command: string,
    env: NodeJS.ProcessEnv,
  ) => Promise<string> | string;
  isUsable?: (revision: NpmAppRevision) => boolean;
  onStateChange?: (state: LaunchdSupervisorState) => void;
  onSignal?: (signal: NodeJS.Signals) => void;
}

export interface LaunchdSupervisorResult {
  exitCode: number;
  signal: NodeJS.Signals | null;
}

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = [
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
];

export function parseLaunchdSupervisorArgs(
  argv: readonly string[],
): ParsedLaunchdSupervisorArgs {
  const separatorIndex = argv.indexOf("--");

  if (separatorIndex === -1) {
    throw new Error(
      "launchd-supervisor requires `-- <command> [args...]` separator",
    );
  }

  let caffeinateOnAC = false;

  for (let index = 0; index < separatorIndex; index += 1) {
    const arg = argv[index] ?? "";

    if (arg === "--caffeinate-s") {
      caffeinateOnAC = true;
      continue;
    }

    throw new Error(`Unknown launchd-supervisor option: ${arg}`);
  }

  const commandArgs = argv.slice(separatorIndex + 1);
  const command = commandArgs[0];

  if (!command) {
    throw new Error("launchd-supervisor requires a target command after `--`");
  }

  return {
    caffeinateOnAC,
    command,
    args: commandArgs.slice(1),
  };
}

export function createSupervisedChildEnv(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  return childEnv;
}

function withLauncherHeapLimit(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): string[] {
  if (
    /--max-old-space-size(?:=|\s)/u.test(env.NODE_OPTIONS ?? "") ||
    args.some((arg) => arg.startsWith("--max-old-space-size"))
  ) {
    return [...args];
  }

  return [`--max-old-space-size=${LAUNCHER_MAX_OLD_SPACE_MB}`, ...args];
}

function extractDataDirArg(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";

    if (arg === "--data-dir") {
      const value = args[index + 1];

      return value && value.length > 0 ? value : null;
    }

    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length);

      return value.length > 0 ? value : null;
    }
  }

  return null;
}

interface CoordinatorLaunchTarget {
  bootstrapEntryPath: string;
  bundled: NpmAppRevision;
  dataDir: string;
  restArgs: string[];
  updateMode: "private" | "public";
}

function resolveCoordinatorLaunchTarget(
  parsed: ParsedLaunchdSupervisorArgs,
  env: NodeJS.ProcessEnv,
): CoordinatorLaunchTarget | null {
  if (env[APP_UPDATE_SHIM_PROTOCOL_ENV_NAME]) {
    return null;
  }

  if (!/^node(?:\.exe)?$/iu.test(basename(parsed.command))) {
    return null;
  }

  const entryPath = parsed.args[0];

  if (!entryPath || basename(entryPath) !== "omnyo-app.js") {
    return null;
  }

  const restArgs = parsed.args.slice(1);

  if (
    restArgs.some(
      (arg) =>
        arg === "--bundled" ||
        arg === "--no-in-app-updates" ||
        COORDINATOR_SUBCOMMANDS.has(arg),
    )
  ) {
    return null;
  }

  const dataDir = extractDataDirArg(restArgs);

  if (dataDir === null) {
    return null;
  }

  const updateMode = isPublicServerUpdateEnabled({ dataDir })
    ? "public"
    : isPrivateServerUpdateEnabled({ dataDir })
      ? "private"
      : null;

  if (updateMode === null) {
    return null;
  }

  const packageRoot = resolve(dirname(entryPath), "..");
  const version = readPackageVersion(packageRoot);

  if (version === null) {
    return null;
  }

  return {
    bootstrapEntryPath: entryPath,
    bundled: {
      kind: "npm",
      packageRoot,
      version,
    },
    dataDir,
    restArgs,
    updateMode,
  };
}

const execFileAsync = promisify(execFile);

async function defaultProbeNodeAbi(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await execFileAsync(
    command,
    ["-p", "process.versions.modules"],
    {
      encoding: "utf8",
      env,
      timeout: 5_000,
    },
  );

  return stdout.trim();
}

function resolveRealPathOrSelf(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

export function isDirectExecution(
  moduleUrl: string,
  argv1: string | undefined,
): boolean {
  if (!argv1) {
    return false;
  }

  return (
    resolveRealPathOrSelf(fileURLToPath(moduleUrl)) ===
    resolveRealPathOrSelf(argv1)
  );
}

function stopAuxiliaryProcess(auxiliary: ChildProcess | null): Promise<void> {
  if (auxiliary === null) {
    return Promise.resolve();
  }

  return terminateChildProcess({
    childProcess: auxiliary,
    killTimeoutMs: 500,
    signal: "SIGTERM",
    timeoutMs: 500,
  });
}

function startCaffeinateCompanion(args: {
  caffeinateBinary: string;
  env: NodeJS.ProcessEnv;
  supervisorPid: number;
}): ChildProcess {
  const companion = spawn(
    args.caffeinateBinary,
    ["-s", "-w", String(args.supervisorPid)],
    {
      env: args.env,
      stdio: "ignore",
    },
  );

  companion.on("error", () => undefined);

  return companion;
}

async function runSupervisedChild(args: {
  command: string;
  commandArgs: string[];
  env: NodeJS.ProcessEnv;
  transition: (next: LaunchdSupervisorState) => void;
  setActiveChild: (child: ChildProcess | null) => void;
  isStopping: () => boolean;
}): Promise<LaunchdSupervisorResult> {
  const child = spawn(args.command, args.commandArgs, {
    env: args.env,
    stdio: "inherit",
  });

  args.setActiveChild(child);

  if (child.pid !== undefined) {
    args.transition({ phase: "running", childPid: child.pid });
  } else {
    child.once("spawn", () => {
      if (!args.isStopping()) {
        args.transition({ phase: "running", childPid: child.pid ?? null });
      }
    });
  }

  try {
    return await new Promise<LaunchdSupervisorResult>(
      (resolvePromise, rejectPromise) => {
        let settled = false;

        child.once("error", (error) => {
          if (settled) {
            return;
          }

          settled = true;
          rejectPromise(error);
        });

        child.once("exit", (code, signal) => {
          if (settled) {
            return;
          }

          settled = true;
          resolvePromise({
            exitCode: code ?? (signal ? 128 : 1),
            signal,
          });
        });
      },
    );
  } finally {
    args.setActiveChild(null);
  }
}

export async function runLaunchdSupervisor(
  args: RunLaunchdSupervisorArgs,
): Promise<LaunchdSupervisorResult> {
  const parsed = parseLaunchdSupervisorArgs(args.argv);
  const childEnv = createSupervisedChildEnv(args.env ?? process.env);
  const platform = args.platform ?? process.platform;
  const supervisorPid = args.pid ?? process.pid;

  let state: LaunchdSupervisorState = { phase: "starting" };
  let activeChild: ChildProcess | null = null;
  let shuttingDown = false;
  let shimLock: ShimLock | null = null;

  const transition = (next: LaunchdSupervisorState) => {
    state = next;
    args.onStateChange?.(next);
  };

  transition(state);

  const caffeinateProcess =
    parsed.caffeinateOnAC && platform === "darwin"
      ? startCaffeinateCompanion({
          caffeinateBinary: args.caffeinateBinary ?? "/usr/bin/caffeinate",
          env: childEnv,
          supervisorPid,
        })
      : null;

  const signalHandlers = new Map<NodeJS.Signals, () => void>();

  for (const signal of FORWARDED_SIGNALS) {
    const handler = () => {
      args.onSignal?.(signal);

      if (state.phase === "stopping" || state.phase === "exited") {
        return;
      }

      shuttingDown = true;
      transition({ phase: "stopping", signal });

      try {
        activeChild?.kill(signal);
      } catch {
        return;
      }
    };

    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }

  try {
    const coordinator = resolveCoordinatorLaunchTarget(parsed, childEnv);
    let result: LaunchdSupervisorResult;

    if (coordinator === null) {
      const commandArgs =
        parsed.args[0] !== undefined &&
        basename(parsed.args[0]) === "omnyo-app.js"
          ? withLauncherHeapLimit(parsed.args, childEnv)
          : parsed.args;

      result = await runSupervisedChild({
        command: parsed.command,
        commandArgs,
        env: childEnv,
        transition,
        setActiveChild: (child) => {
          activeChild = child;
        },
        isStopping: () =>
          state.phase === "stopping" || state.phase === "exited",
      });
    } else {
      const probeAbi = args.probeNodeAbi ?? defaultProbeNodeAbi;
      const isUsable = args.isUsable ?? isUsableNpmRevision;
      const nodeAbi = await probeAbi(parsed.command, childEnv);
      let lastLaunchedVersion: string | null = null;

      shimLock = await (args.acquireLock ?? acquireShimLock)(
        coordinator.dataDir,
      );

      const selectRevision = (
        updateState: AppUpdateBootstrapState | null,
      ): NpmAppRevision => {
        if (updateState === null) {
          throw new AppUpdateStateUnreadableError(
            formatAppUpdateStatePath(coordinator.dataDir),
          );
        }

        return selectNpmRevision({
          bundled: coordinator.bundled,
          current: updateState.current,
          isUsable,
          nodeAbi,
        }).revision;
      };

      const launchRevision = async (
        revision: NpmAppRevision,
        mode: LauncherUpdateMode,
      ): Promise<LaunchdSupervisorResult> => {
        if (semver.valid(revision.version) === null) {
          throw new Error(
            "Refusing to launch omnyo-app with an invalid runtime version.",
          );
        }

        if (
          lastLaunchedVersion !== null &&
          semver.compareBuild(revision.version, lastLaunchedVersion) < 0
        ) {
          throw new Error(
            `Refusing to downgrade omnyo-app ${lastLaunchedVersion} to ${revision.version} during restart. Restore the selected runtime to ${lastLaunchedVersion} or newer before restarting.`,
          );
        }

        lastLaunchedVersion = revision.version;

        const entry = join(revision.packageRoot, "dist", "omnyo-app.js");

        const revisionEnv: NodeJS.ProcessEnv = {
          ...childEnv,
          [APP_UPDATE_MODE_ENV_NAME]: mode,
          [APP_UPDATE_SHIM_PROTOCOL_ENV_NAME]: String(
            APP_UPDATE_SHIM_PROTOCOL_VERSION,
          ),
          [APP_UPDATE_BOOTSTRAP_ENTRY_ENV_NAME]: coordinator.bootstrapEntryPath,
        };

        return runSupervisedChild({
          command: parsed.command,
          commandArgs: withLauncherHeapLimit(
            [entry, ...coordinator.restArgs],
            revisionEnv,
          ),
          env: revisionEnv,
          transition,
          setActiveChild: (child) => {
            activeChild = child;
          },
          isStopping: () =>
            state.phase === "stopping" || state.phase === "exited",
        });
      };

      const initialState = await readAppUpdateBootstrapStateFile(
        coordinator.dataDir,
      );

      let nextRevision = selectRevision(initialState);

      if (shimLock === null || initialState === null) {
        result = await launchRevision(nextRevision, APP_UPDATE_PASSIVE_MODE);
      } else {
        for (;;) {
          result = await launchRevision(nextRevision, coordinator.updateMode);

          if (result.exitCode !== APP_UPDATE_RESTART_EXIT_CODE) {
            break;
          }

          if (shuttingDown) {
            result = {
              exitCode: toShimExitCode({ code: 0, signal: null }),
              signal: null,
            };
            break;
          }

          nextRevision = selectRevision(
            await readAppUpdateBootstrapStateFile(coordinator.dataDir),
          );
        }
      }
    }

    transition({
      phase: "exited",
      exitCode: result.exitCode,
      signal: result.signal,
    });

    return result;
  } catch (error) {
    transition({ phase: "exited", exitCode: 1, signal: null });
    throw error;
  } finally {
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }

    await shimLock?.release();
    await stopAuxiliaryProcess(caffeinateProcess);
  }
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  void runLaunchdSupervisor({ argv: process.argv.slice(2) }).then(
    (result) => {
      process.exitCode = result.exitCode;
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    },
  );
}
