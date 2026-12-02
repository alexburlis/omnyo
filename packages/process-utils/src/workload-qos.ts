import type { ForkOptions } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { resolveExecutable } from "./resolve-executable.js";

export type WorkloadQosClamp = "utility";

export const TASKPOLICY_PATH = "/usr/sbin/taskpolicy";

let defaultWorkloadQosClamp: WorkloadQosClamp | undefined;

let cachedTaskpolicyPresent: boolean | undefined;

export function setDefaultWorkloadQosClamp(
  clamp: WorkloadQosClamp | undefined,
): void {
  defaultWorkloadQosClamp = clamp;
}

export function getDefaultWorkloadQosClamp(): WorkloadQosClamp | undefined {
  return defaultWorkloadQosClamp;
}

function defaultHasTaskpolicy(): boolean {
  cachedTaskpolicyPresent ??= existsSync(TASKPOLICY_PATH);

  return cachedTaskpolicyPresent;
}

function isRunnablePath(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

function resolveLaunchCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (command.includes("/")) {
    const candidate = isAbsolute(command) ? command : resolve(cwd, command);

    if (!existsSync(candidate) || !isRunnablePath(candidate)) {
      return undefined;
    }

    return candidate;
  }

  return resolveExecutable(command, { cwd, env });
}

export function resolveWorkloadQosLaunch(
  args: {
    command: string;
    args: readonly string[];
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    qosClamp?: WorkloadQosClamp | null;
    hasTaskpolicy?: () => boolean;
  },
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  const effectiveClamp =
    args.qosClamp === null
      ? undefined
      : (args.qosClamp ?? defaultWorkloadQosClamp);

  if (
    platform !== "darwin" ||
    effectiveClamp !== "utility" ||
    args.command === TASKPOLICY_PATH ||
    !(args.hasTaskpolicy ?? defaultHasTaskpolicy)()
  ) {
    return { command: args.command, args: [...args.args] };
  }

  const resolvedCommand = resolveLaunchCommand(
    args.command,
    args.cwd ?? process.cwd(),
    args.env ?? process.env,
  );

  if (resolvedCommand === undefined) {
    return { command: args.command, args: [...args.args] };
  }

  return {
    command: TASKPOLICY_PATH,
    args: ["-c", effectiveClamp, resolvedCommand, ...args.args],
  };
}

export function resolveWorkloadQosForkOptions<TOptions extends ForkOptions>(
  options: TOptions,
  qosClamp?: WorkloadQosClamp | null,
  platform: NodeJS.Platform = process.platform,
  hasTaskpolicy: () => boolean = defaultHasTaskpolicy,
): TOptions & Pick<ForkOptions, "execPath" | "execArgv"> {
  const effectiveClamp =
    qosClamp === null ? undefined : (qosClamp ?? defaultWorkloadQosClamp);

  if (
    platform !== "darwin" ||
    effectiveClamp !== "utility" ||
    !hasTaskpolicy()
  ) {
    return options;
  }

  const targetExecPath = options.execPath ?? process.execPath;
  const baseExecArgv = options.execArgv ?? process.execArgv;

  return {
    ...options,
    execPath: TASKPOLICY_PATH,
    execArgv: ["-c", effectiveClamp, targetExecPath, ...baseExecArgv],
  };
}
