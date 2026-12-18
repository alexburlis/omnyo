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

interface LaunchOptions {
  command: string;
  args: readonly string[];
  qosClamp?: WorkloadQosClamp | null;
  hasTaskpolicy?: () => boolean;
}

interface Launch {
  command: string;
  args: string[];
}

function shouldApplyUtilityClamp(
  options: LaunchOptions,
  platform: NodeJS.Platform,
): boolean {
  return (
    platform === "darwin" &&
    options.qosClamp !== null &&
    (options.qosClamp ?? defaultWorkloadQosClamp) === "utility" &&
    options.command !== TASKPOLICY_PATH &&
    (options.hasTaskpolicy ?? defaultHasTaskpolicy)()
  );
}

const UTILITY_TASKPOLICY_ARGS = ["-c", "utility"] as const;

export function resolveWorkloadQosLaunchForAbsolutePath(
  options: LaunchOptions,
  platform: NodeJS.Platform = process.platform,
): Launch {
  const { command, args } = options;

  if (!isAbsolute(command)) {
    throw new Error("Host executable must be an absolute path");
  }

  if (!shouldApplyUtilityClamp(options, platform) || !isRunnablePath(command)) {
    return { command, args: [...args] };
  }

  return {
    command: TASKPOLICY_PATH,
    args: [...UTILITY_TASKPOLICY_ARGS, command, ...args],
  };
}

export function resolveWorkloadQosLaunch(
  options: LaunchOptions & { cwd?: string; env?: NodeJS.ProcessEnv },
  platform: NodeJS.Platform = process.platform,
): Launch {
  const { command, args } = options;

  if (!shouldApplyUtilityClamp(options, platform)) {
    return { command, args: [...args] };
  }

  const executable = resolveLaunchCommand(
    command,
    options.cwd ?? process.cwd(),
    options.env ?? process.env,
  );

  if (executable === undefined) {
    return { command, args: [...args] };
  }

  return {
    command: TASKPOLICY_PATH,
    args: [...UTILITY_TASKPOLICY_ARGS, executable, ...args],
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
    execArgv: [...UTILITY_TASKPOLICY_ARGS, targetExecPath, ...baseExecArgv],
  };
}
