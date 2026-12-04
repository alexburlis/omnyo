import { delimiter, dirname } from "node:path";
import {
  LOCAL_AUTH_TOKEN_HEADER,
  readLocalAuthTokenSync,
} from "@omnyo/config/local-auth";
import {
  serverHealthResponseSchema,
  type ServerMoveHealth,
} from "@omnyo/host-daemon-contract";
import { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";
import { z } from "zod";
import { maintenanceStatusSchema } from "@omnyo/server-contract";
import type { FetchFn } from "../server-client.js";
import { CommandDispatchError } from "../command-dispatch-support.js";
import type { DetachedProcessSpawner } from "./service-manager.js";

export const SERVER_MOVE_START_FAILED = "server_move_start_failed";

const HEALTH_REQUEST_TIMEOUT_MS = 2_000;

const PROCESS_POLL_INTERVAL_MS = 100;

const pendingVerificationSchema = z.object({
  moveId: z.string(),
  verified: z.boolean(),
  message: z.string().nullable(),
});

export interface PendingServerLaunchRequest {
  omnyoServerEntry: string;
  dataDir: string;
  serverPort: number;
  bindHost: string | null;
  hostDaemonPort: number | null;
  env: NodeJS.ProcessEnv;
  logPath: string;
}

export type PendingServerLauncher = (
  request: PendingServerLaunchRequest,
) => Promise<number>;

export interface WaitForPendingServerArgs {
  dataDir?: string;
  fetchFn: FetchFn;
  localServerUrl: string;
  moveId: string;
  pid: number;
  logPath: string;
  timeoutMs: number;
  pollIntervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  signal: AbortSignal;
}

export interface StopProcessGroupArgs {
  pid: number;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  verifyOwner: () => Promise<void>;
}

export function createPendingServerEnv(
  env: NodeJS.ProcessEnv,
  hostDaemonPort: number | null,
): NodeJS.ProcessEnv {
  const sanitized = sanitizeInheritedChildProcessEnv({ env });
  const executableDirectory = dirname(process.execPath);

  return {
    ...sanitized,
    PATH:
      sanitized.PATH === undefined
        ? executableDirectory
        : `${executableDirectory}${delimiter}${sanitized.PATH}`,
    ...(hostDaemonPort === null
      ? {}
      : { OMNYO_HOST_DAEMON_PORT: String(hostDaemonPort) }),
  };
}

export function createDefaultPendingServerLauncher(
  spawnDetached: DetachedProcessSpawner,
): PendingServerLauncher {
  return (request) =>
    spawnDetached({
      command: process.execPath,
      args: [
        request.omnyoServerEntry,
        "--data-dir",
        request.dataDir,
        "--server-port",
        String(request.serverPort),
        ...(request.hostDaemonPort === null
          ? []
          : ["--host-daemon-port", String(request.hostDaemonPort)]),
        ...(request.bindHost === null
          ? []
          : ["--server-bind-host", request.bindHost]),
      ],
      env: request.env,
      logPath: request.logPath,
    });
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);

      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EPERM") {
        return true;
      }
    }
  }

  return false;
}

export function isProcessGroupAlive(pid: number): boolean {
  return signalProcessGroup(pid, 0);
}

export async function stopProcessGroup(
  args: StopProcessGroupArgs,
): Promise<void> {
  await args.verifyOwner();

  if (!signalProcessGroup(args.pid, "SIGTERM")) {
    return;
  }

  const deadline = args.now() + args.timeoutMs;

  while (args.now() < deadline) {
    if (!isProcessGroupAlive(args.pid)) {
      return;
    }

    await args.sleep(PROCESS_POLL_INTERVAL_MS);
  }

  await args.verifyOwner();
  signalProcessGroup(args.pid, "SIGKILL");
  const killDeadline = args.now() + 2_000;

  while (args.now() < killDeadline && isProcessGroupAlive(args.pid)) {
    await args.sleep(PROCESS_POLL_INTERVAL_MS);
  }

  if (isProcessGroupAlive(args.pid))
    throw new Error("Pending process death could not be proved");
}

interface FetchJsonArgs {
  fetchFn: FetchFn;
  headers?: Record<string, string>;
  url: string;
  signal: AbortSignal;
  timeoutMs: number;
}

async function fetchJson(args: FetchJsonArgs): Promise<unknown> {
  const response = await args.fetchFn(args.url, {
    method: "GET",
    ...(args.headers && Object.keys(args.headers).length > 0
      ? { headers: args.headers }
      : {}),
    signal: AbortSignal.any([args.signal, AbortSignal.timeout(args.timeoutMs)]),
  });

  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }

  return response.json();
}

function baseUrl(url: string): string {
  return url.replace(/\/+$/u, "");
}

function readPendingServerLocalAuthHeaders(args: {
  dataDir?: string;
  serverUrl: string;
}): Record<string, string> {
  if (args.dataDir === undefined) {
    return {};
  }

  const token = readLocalAuthTokenSync({
    dataDir: args.dataDir,
    serverUrl: args.serverUrl,
  });

  if (token === null) {
    return {};
  }

  return { [LOCAL_AUTH_TOKEN_HEADER]: token };
}

interface ReadServerMoveHealthArgs {
  dataDir?: string;
  fetchFn: FetchFn;
  serverUrl: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export async function readServerMoveHealth(
  args: ReadServerMoveHealthArgs,
): Promise<ServerMoveHealth | null> {
  const health = serverHealthResponseSchema.parse(
    await fetchJson({
      fetchFn: args.fetchFn,
      url: `${baseUrl(args.serverUrl)}/health`,
      signal: args.signal,
      timeoutMs: args.timeoutMs,
    }),
  );

  return health.serverMove ?? null;
}

export async function readPendingServerMoveId(
  args: ReadServerMoveHealthArgs,
): Promise<string | null> {
  return (await readServerMoveHealth(args))?.moveId ?? null;
}

export async function readPendingServerRuntime(args: ReadServerMoveHealthArgs) {
  return maintenanceStatusSchema.parse(
    await fetchJson({
      fetchFn: args.fetchFn,
      headers: readPendingServerLocalAuthHeaders(args),
      url: `${baseUrl(args.serverUrl)}/api/v1/server/maintenance`,
      signal: args.signal,
      timeoutMs: args.timeoutMs,
    }),
  ).runtime;
}

export async function waitForPendingServer(
  args: WaitForPendingServerArgs,
): Promise<void> {
  const deadline = args.now() + args.timeoutMs;
  let lastMessage = "The server did not answer yet";

  while (args.now() < deadline) {
    args.signal.throwIfAborted();

    if (!isProcessGroupAlive(args.pid)) {
      throw new CommandDispatchError(
        SERVER_MOVE_START_FAILED,
        `The imported server exited before it became ready. See ${args.logPath}`,
      );
    }

    try {
      const moveId = await readPendingServerMoveId({
        fetchFn: args.fetchFn,
        serverUrl: args.localServerUrl,
        signal: args.signal,
        timeoutMs: HEALTH_REQUEST_TIMEOUT_MS,
      });

      if (moveId !== args.moveId) {
        lastMessage =
          moveId === null
            ? "The server at the target port is not in pending move mode"
            : `The server at the target port belongs to move ${moveId}`;
      } else {
        const verification = pendingVerificationSchema.parse(
          await fetchJson({
            fetchFn: args.fetchFn,
            headers: readPendingServerLocalAuthHeaders({
              dataDir: args.dataDir,
              serverUrl: args.localServerUrl,
            }),
            url: `${baseUrl(args.localServerUrl)}/internal/server-move/pending`,
            signal: args.signal,
            timeoutMs: HEALTH_REQUEST_TIMEOUT_MS,
          }),
        );

        if (verification.moveId === args.moveId && verification.verified) {
          return;
        }

        lastMessage =
          verification.message ?? "The imported server is not verified yet";
      }
    } catch (error) {
      args.signal.throwIfAborted();
      lastMessage = error instanceof Error ? error.message : String(error);
    }

    await args.sleep(args.pollIntervalMs);
  }

  throw new CommandDispatchError(
    SERVER_MOVE_START_FAILED,
    `The imported server did not become ready within ${Math.round(args.timeoutMs / 1000)}s: ${lastMessage}. See ${args.logPath}`,
  );
}
