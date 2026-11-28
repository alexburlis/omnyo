import { join, resolve } from "node:path";
import {
  resolveCurrentDevInstanceConfig,
  toDevProcessEnv,
  type DevInstanceConfig,
} from "@omnyo/config/runtime";
import { runScriptProcess } from "../lib/process-helpers.js";
import { repoRoot, runMainIfEntrypoint } from "../lib/script-entry.js";
import {
  checkPortAvailable,
  LOOPBACK_HOST,
  resolveExistingRepoRoot,
} from "../lib/script-helpers.js";

interface DesktopCommand {
  args: string[];
  command: string;
  cwd: string;
}

export type DesktopLaunchMode = "prod" | "worktree";

export function resolveDesktopPackageTask(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "package";

  if (platform === "linux") return "package:linux";

  if (platform === "win32") return "package:win";
  throw new Error(
    `[desktop] Packaging is supported on macOS, Linux, and Windows, not ${platform}.`,
  );
}

export function createDesktopPackageCommand(
  platform: NodeJS.Platform,
): DesktopCommand {
  return {
    args: [
      "exec",
      "turbo",
      "run",
      resolveDesktopPackageTask(platform),
      "--filter=@omnyo/desktop",
      "--output-logs=new-only",
    ],
    command: "pnpm",
    cwd: repoRoot,
  };
}

export function createDesktopRunCommand(): DesktopCommand {
  return {
    args: [
      resolve(repoRoot, "apps", "desktop", "scripts", "run-packaged-app.mjs"),
    ],
    command: process.execPath,
    cwd: join(repoRoot, "apps", "desktop"),
  };
}

export function resolveDesktopLaunchMode(args: string[]): DesktopLaunchMode {
  if (args.length === 0) {
    return "prod";
  }

  if (args.length === 1 && args[0] === "--worktree") {
    return "worktree";
  }

  throw new Error(
    `[desktop] Unknown arguments: ${args.join(" ")}. Expected no arguments or --worktree.`,
  );
}

export function resolveDesktopUserDataDir(
  baseEnv: NodeJS.ProcessEnv,
  config: DevInstanceConfig,
): string {
  const rawUserDataDir = baseEnv.OMNYO_DESKTOP_USER_DATA_DIR?.trim();

  if (rawUserDataDir === undefined || rawUserDataDir.length === 0) {
    return join(config.dataDir, "desktop");
  }

  return resolve(rawUserDataDir);
}

export function toDesktopLaunchProcessEnv(args: {
  baseEnv: NodeJS.ProcessEnv;
  config: DevInstanceConfig;
  mode: DesktopLaunchMode;
}): NodeJS.ProcessEnv {
  const { baseEnv } = args;

  if (args.mode === "prod") {
    return {
      ...baseEnv,
      OMNYO_DESKTOP_OPEN_DEVTOOLS: baseEnv.OMNYO_DESKTOP_OPEN_DEVTOOLS ?? "0",
      NODE_ENV: "production",
    };
  }

  const env = toDevProcessEnv({
    baseEnv,
    config: args.config,
  });

  delete env.OMNYO_DEV_APP_PORT;
  env.OMNYO_DESKTOP_OPEN_DEVTOOLS = baseEnv.OMNYO_DESKTOP_OPEN_DEVTOOLS ?? "0";
  env.OMNYO_DESKTOP_USER_DATA_DIR = resolveDesktopUserDataDir(
    baseEnv,
    args.config,
  );
  env.OMNYO_SENTRY_DSN = "";
  env.OMNYO_TELEMETRY = "false";
  env.NODE_ENV = "production";

  return env;
}

function formatConfig(
  config: DevInstanceConfig,
  mode: DesktopLaunchMode,
  desktopUserDataDir: string | undefined,
): string {
  const prefix = mode === "worktree" ? "[desktop:worktree]" : "[desktop]";

  if (mode === "prod") {
    return `${prefix} Packaged desktop app with its installed data directory and ports`;
  }

  if (desktopUserDataDir === undefined) {
    throw new Error(
      "[desktop:worktree] Electron user data directory is missing",
    );
  }

  return [
    `${prefix} Instance ${config.instanceId}`,
    `${prefix} Data dir ${config.dataDir}`,
    `${prefix} Electron user data ${desktopUserDataDir}`,
    `${prefix} Server ${config.serverUrl}`,
    `${prefix} Host daemon http://${LOOPBACK_HOST}:${config.ports.hostDaemonPort}`,
  ].join("\n");
}

async function assertWorktreePortsAvailable(
  config: DevInstanceConfig,
): Promise<void> {
  await Promise.all(
    [
      { label: "server", port: config.ports.serverPort },
      { label: "host-daemon", port: config.ports.hostDaemonPort },
    ].map((check) => checkPortAvailable(check, "[desktop:worktree]")),
  );
}

async function main(): Promise<void> {
  const mode = resolveDesktopLaunchMode(process.argv.slice(2));
  const resolvedRepoRoot = await resolveExistingRepoRoot(repoRoot);
  const config = resolveCurrentDevInstanceConfig(resolvedRepoRoot);

  if (mode === "worktree") {
    await assertWorktreePortsAvailable(config);
  }

  const env = toDesktopLaunchProcessEnv({
    baseEnv: process.env,
    config,
    mode,
  });

  process.stdout.write(
    `${formatConfig(config, mode, env.OMNYO_DESKTOP_USER_DATA_DIR)}\n`,
  );
  const packageCommand = createDesktopPackageCommand(process.platform);

  const packageExitCode = await runScriptProcess({
    args: packageCommand.args,
    command: packageCommand.command,
    cwd: packageCommand.cwd,
    env,
    stdio: "inherit",
  });

  if (packageExitCode !== 0) {
    process.exitCode = packageExitCode;

    return;
  }

  const runCommand = createDesktopRunCommand();
  process.exitCode = await runScriptProcess({
    args: runCommand.args,
    command: runCommand.command,
    cwd: runCommand.cwd,
    env,
    stdio: "inherit",
  });
}

runMainIfEntrypoint(import.meta.url, main);
