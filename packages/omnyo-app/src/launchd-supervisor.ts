import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  if (
    auxiliary === null ||
    auxiliary.exitCode !== null ||
    auxiliary.signalCode !== null
  ) {
    return Promise.resolve();
  }

  return new Promise<void>((resolvePromise) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(killTimer);
      resolvePromise();
    };

    const killTimer = setTimeout(() => {
      try {
        auxiliary.kill("SIGKILL");
      } catch {
        finish();
      }
    }, 500);

    auxiliary.once("exit", finish);
    auxiliary.once("error", finish);

    try {
      auxiliary.kill("SIGTERM");
    } catch {
      finish();
    }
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

export async function runLaunchdSupervisor(
  args: RunLaunchdSupervisorArgs,
): Promise<LaunchdSupervisorResult> {
  const parsed = parseLaunchdSupervisorArgs(args.argv);
  const childEnv = createSupervisedChildEnv(args.env ?? process.env);
  const platform = args.platform ?? process.platform;
  const supervisorPid = args.pid ?? process.pid;

  let state: LaunchdSupervisorState = { phase: "starting" };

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

  let child: ChildProcess;

  try {
    child = spawn(parsed.command, parsed.args, {
      env: childEnv,
      stdio: "inherit",
    });
  } catch (error) {
    await stopAuxiliaryProcess(caffeinateProcess);
    transition({ phase: "exited", exitCode: 1, signal: null });
    throw error;
  }

  if (child.pid !== undefined) {
    transition({ phase: "running", childPid: child.pid });
  } else {
    child.once("spawn", () => {
      if (state.phase === "starting") {
        transition({ phase: "running", childPid: child.pid ?? null });
      }
    });
  }

  const signalHandlers = new Map<NodeJS.Signals, () => void>();

  for (const signal of FORWARDED_SIGNALS) {
    const handler = () => {
      args.onSignal?.(signal);

      if (state.phase === "stopping" || state.phase === "exited") {
        return;
      }

      transition({ phase: "stopping", signal });

      try {
        child.kill(signal);
      } catch {
        return;
      }
    };

    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }

  try {
    const result = await new Promise<LaunchdSupervisorResult>(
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
