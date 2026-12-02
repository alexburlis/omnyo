import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const MAX_STDIO_LOG_BYTES = 10 * 1024 * 1024;

interface SpawnLoggedProcessArgs {
  args: string[];
  command: string;
  env: NodeJS.ProcessEnv;
  ipc?: boolean;
  logDir: string;
  logName: "server" | "host-daemon";
  qosClamp?: "utility";
}

const TASKPOLICY_PATH = "/usr/sbin/taskpolicy";

export function managedProcessQosClamp(
  processName: "server" | "daemon",
): SpawnLoggedProcessArgs["qosClamp"] {
  return processName === "daemon" ? "utility" : undefined;
}

export function resolveLoggedProcessLaunch(
  args: Pick<SpawnLoggedProcessArgs, "args" | "command" | "qosClamp">,
  platform: NodeJS.Platform = process.platform,
): { args: string[]; command: string } {
  return args.qosClamp !== undefined && platform === "darwin"
    ? {
        command: TASKPOLICY_PATH,
        args: ["-c", args.qosClamp, args.command, ...args.args],
      }
    : { command: args.command, args: args.args };
}

function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function keepLastBytes(path: string, maxBytes: number): void {
  const size = fileSize(path);

  if (size <= maxBytes) return;

  const tail = Buffer.alloc(maxBytes);
  const fd = openSync(path, "r");
  let bytesRead: number;

  try {
    bytesRead = readSync(fd, tail, 0, maxBytes, size - maxBytes);
  } finally {
    closeSync(fd);
  }

  writeFileSync(path, tail.subarray(0, bytesRead), { mode: 0o600 });
}

export function spawnLoggedProcess(args: SpawnLoggedProcessArgs): ChildProcess {
  mkdirSync(args.logDir, { recursive: true });
  const logPath = join(args.logDir, `${args.logName}-stdio.log`);
  const previousLogPath = join(args.logDir, `${args.logName}-stdio.1.log`);

  if (fileSize(logPath) > MAX_STDIO_LOG_BYTES) {
    renameSync(logPath, previousLogPath);
  }

  keepLastBytes(previousLogPath, MAX_STDIO_LOG_BYTES);

  const fd = openSync(logPath, "a", 0o600);

  const launch = resolveLoggedProcessLaunch(args);

  try {
    return spawn(launch.command, launch.args, {
      cwd: process.cwd(),
      env: args.env,
      stdio: args.ipc === true ? ["ignore", fd, fd, "ipc"] : ["ignore", fd, fd],
    });
  } finally {
    closeSync(fd);
  }
}
