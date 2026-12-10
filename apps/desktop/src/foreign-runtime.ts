import {
  readAppRuntimeFile,
  stopRecordedAppRuntime,
  type AppRuntimeFile,
} from "@omnyo/config/app-runtime-file";
import type { VerifiedProcessOps } from "@omnyo/config/verified-process-stop";

export interface ForeignRuntimeDetails {
  dataDir: string;
  entryPath: string;
  pid: number;
  startedAt: string;
  surface: string;
  version: string;
}

interface ReadForeignRuntimeDetailsArgs {
  dataDir: string | null;
  serverUrl: string;
}

interface StopForeignRuntimeArgs {
  details: ForeignRuntimeDetails;
  killTimeoutMs: number;
  processOps?: VerifiedProcessOps;
  timeoutMs: number;
}

type StopForeignRuntimeResult =
  | { kind: "not-running" }
  | { kind: "replaced" }
  | { kind: "still-running"; pid: number }
  | { kind: "stopped" }
  | { kind: "unverified"; pid: number };

function matchesProbedServer(
  runtimeFile: AppRuntimeFile,
  serverUrl: string,
): boolean {
  try {
    return new URL(runtimeFile.serverUrl).host === new URL(serverUrl).host;
  } catch {
    return false;
  }
}

export async function readForeignRuntimeDetails(
  args: ReadForeignRuntimeDetailsArgs,
): Promise<ForeignRuntimeDetails | null> {
  if (args.dataDir === null) {
    return null;
  }

  const runtimeFile = await readAppRuntimeFile(args.dataDir);

  if (runtimeFile === null) {
    return null;
  }

  if (!matchesProbedServer(runtimeFile, args.serverUrl)) {
    return null;
  }

  return {
    dataDir: args.dataDir,
    entryPath: runtimeFile.entryPath,
    pid: runtimeFile.pid,
    startedAt: runtimeFile.startedAt,
    surface: runtimeFile.surface,
    version: runtimeFile.version,
  };
}

export async function stopForeignRuntime(
  args: StopForeignRuntimeArgs,
): Promise<StopForeignRuntimeResult> {
  const result = await stopRecordedAppRuntime({
    clearOnNotRunning: false,
    dataDir: args.details.dataDir,
    expectedPid: args.details.pid,
    expectedStartedAt: args.details.startedAt,
    killTimeoutMs: args.killTimeoutMs,
    ...(args.processOps === undefined ? {} : { processOps: args.processOps }),
    timeoutMs: args.timeoutMs,
  });

  if (result.kind === "not-found") {
    return { kind: "replaced" };
  }

  if (result.kind === "replaced") {
    return { kind: "replaced" };
  }

  if (result.kind === "unverified") {
    return { kind: "unverified", pid: result.pid };
  }

  if (result.kind === "still-running") {
    return { kind: "still-running", pid: result.pid };
  }

  if (result.kind === "not-running") {
    return { kind: "not-running" };
  }

  return { kind: "stopped" };
}
