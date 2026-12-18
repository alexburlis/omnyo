import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { resolveWorkloadQosLaunchForAbsolutePath } from "@omnyo/process-utils";
import type { ServiceDefinition } from "./service-definition.js";

const execFileAsync = promisify(execFile);

const SERVICE_COMMAND_TIMEOUT_MS = 30_000;

const SYSTEMCTL_PATHS = [
  "/usr/bin/systemctl",
  "/bin/systemctl",
  "/run/current-system/sw/bin/systemctl",
];

export const LAUNCHD_RESTART_SCRIPT = `
  const { spawnSync } = require("node:child_process");
  const { setTimeout: sleep } = require("node:timers/promises");
  const [domain, plist] = process.argv.slice(1);

  (async () => {
    await sleep(1000);
    spawnSync("/bin/launchctl", ["bootout", domain, plist], { stdio: "ignore" });

    for (let attempt = 0; attempt < 20; attempt++) {
      const result = spawnSync("/bin/launchctl", ["bootstrap", domain, plist], {
        stdio: "inherit",
      });
      if (result.status === 0) return;
      await sleep(1000);
    }

    process.exitCode = 1;
  })().catch((error) => {
    process.stderr.write(String(error));
    process.exitCode = 1;
  });
`;

export type ServerMoveCommandRunner = (
  command: "systemctl",
  args: readonly string[],
) => Promise<void>;

export interface DetachedSpawnRequest {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  logPath: string;
}

export type DetachedProcessSpawner = (
  request: DetachedSpawnRequest,
) => Promise<number>;

export interface RestartServiceArgs {
  definition: ServiceDefinition;
  runCommand: ServerMoveCommandRunner;
  spawnDetached: DetachedProcessSpawner;
  uid: number;
  logPath: string;
}

export const defaultServerMoveCommandRunner: ServerMoveCommandRunner = async (
  _command,
  args,
) => {
  const systemctl = SYSTEMCTL_PATHS.find(existsSync);

  if (systemctl === undefined) throw new Error("Could not locate systemctl");

  await execFileAsync(systemctl, [...args], {
    timeout: SERVICE_COMMAND_TIMEOUT_MS,
  });
};

export const defaultDetachedProcessSpawner: DetachedProcessSpawner = (
  request,
) => {
  mkdirSync(dirname(request.logPath), { recursive: true });
  const fd = openSync(request.logPath, "a", 0o600);

  try {
    const launch = resolveWorkloadQosLaunchForAbsolutePath({
      command: request.command,
      args: request.args,
    });

    const child = spawn(launch.command, launch.args, {
      detached: true,
      env: request.env,
      stdio: ["ignore", fd, fd],
    });

    return new Promise<number>((resolveSpawn, rejectSpawn) => {
      child.once("error", rejectSpawn);
      child.once("spawn", () => {
        child.unref();

        if (child.pid === undefined) {
          rejectSpawn(new Error(`${request.command} did not report a pid`));

          return;
        }

        resolveSpawn(child.pid);
      });
    });
  } finally {
    closeSync(fd);
  }
};

function systemdScopeFlag(definition: ServiceDefinition): string {
  return definition.manager === "systemd-system" ? "--system" : "--user";
}

export async function reloadSystemdService(
  definition: ServiceDefinition,
  runCommand: ServerMoveCommandRunner,
): Promise<void> {
  await runCommand("systemctl", [
    systemdScopeFlag(definition),
    "daemon-reload",
  ]);
}

export async function restartService(args: RestartServiceArgs): Promise<void> {
  if (args.definition.manager === "launchd") {
    await args.spawnDetached({
      command: process.execPath,
      args: [
        "-e",
        LAUNCHD_RESTART_SCRIPT,
        "--",
        `gui/${args.uid}`,
        args.definition.path,
      ],
      env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
      logPath: args.logPath,
    });

    return;
  }

  await reloadSystemdService(args.definition, args.runCommand);
  await args.runCommand("systemctl", [
    systemdScopeFlag(args.definition),
    "restart",
    "--no-block",
    args.definition.unitName,
  ]);
}
