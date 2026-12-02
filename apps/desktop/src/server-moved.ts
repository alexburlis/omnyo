import { watch as watchDirectory } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readAppRuntimeFile } from "@omnyo/config/app-runtime-file";
import {
  formatAppConfigPath,
  parseAppManagedConfig,
} from "@omnyo/config/managed-app-config";
import { isProcessRunning } from "@omnyo/config/verified-process-stop";
import type { ConnectCredential } from "@omnyo/connect-client";
import { SERVER_MOVED_ERROR_CODE } from "@omnyo/host-daemon-contract";
import {
  readServerMovedFile,
  SERVER_MOVED_FILE_NAME,
  type ServerMovedFile,
} from "@omnyo/server-archive";
import { z } from "zod";
import type { ServerProbeFetch } from "./server-probe.js";
import {
  BUILTIN_SERVER_NAME,
  normalizeCustomServerUrl,
  type ConnectServerRef,
  type ServerTargetFs,
  type ServerTargetStore,
} from "./server-target.js";

export const SERVER_MOVE_NOTICE_FILE_NAME = "server-move-notice.json";

export const SERVER_MOVED_WATCH_DEBOUNCE_MS = 500;

export const SERVER_MOVED_POLL_INTERVAL_MS = 2_000;

export const SERVER_MOVE_DESTINATION_TIMEOUT_MS = 60_000;

export const SERVER_MOVE_DESTINATION_INTERVAL_MS = 1_000;

export const SERVER_MOVE_COMMIT_TIMEOUT_MS = 120_000;

export const SERVER_MOVE_COMMIT_INTERVAL_MS = 1_000;

const CONNECT_MACHINE_CREDENTIAL_HEADER = "x-omnyo-connect-machine";

const SERVER_MOVED_STATUS = 410;

const DESTINATION_REQUEST_TIMEOUT_MS = 1_000;

export type ServerMovedTarget =
  | { kind: "connect"; server: ConnectServerRef }
  | { kind: "custom"; url: string };

export interface DesktopServerMove {
  moveId: string;
  oldCopyKept: boolean;
  target: ServerMovedTarget;
  toHostName: string;
}

export interface ServerMovedNotice {
  detail: string;
  message: string;
}

type ResolveServerMovedTargetResult =
  | { ok: true; target: ServerMovedTarget }
  | { ok: false; reason: string };

interface ReadServerMovedLockArgs {
  dataDir: string;
  logWarning(message: string): void;
}

export interface ServerMoveNoticeStore {
  hasShown(moveId: string): Promise<boolean>;
  markShown(moveId: string): Promise<void>;
}

interface CreateServerMoveNoticeStoreArgs {
  fs?: ServerTargetFs;
  storagePath: string;
}

interface ApplyServerMoveArgs {
  move: DesktopServerMove;
  noticeStore: ServerMoveNoticeStore;
  showNotice(notice: ServerMovedNotice): void;
  targetStore: Pick<
    ServerTargetStore,
    "getTarget" | "setConnectServer" | "setCustomServerUrl"
  >;
}

interface ApplyServerMoveResult {
  noticeShown: boolean;
  switched: boolean;
}

interface EnsureServerMovedRuntimeArgs {
  hasLocalRuntime(): boolean;
  machineServiceConnected: boolean;
  isLocalAddressFree(): Promise<boolean>;
  logInfo(message: string): void;
  localServerUrl: string;
  startLocalRuntime(): Promise<void>;
}

type EnsureServerMovedRuntimeResult =
  | "external"
  | "kept"
  | "service"
  | "started";

interface ServerMovedWatcherHandle {
  close(): void;
  on(event: "error", listener: (error: Error) => void): unknown;
}

type WatchServerMovedDirectory = (
  dataDir: string,
  listener: (eventType: string, filename: string | null) => void,
) => ServerMovedWatcherHandle;

type ScheduleServerMovedCheck = (
  callback: () => void,
  delayMs: number,
) => () => void;

interface CreateServerMovedWatcherArgs {
  confirmMove(
    move: DesktopServerMove,
    isCancelled: () => boolean,
  ): Promise<boolean>;
  dataDir: string;
  debounceMs: number;
  logWarning(message: string): void;
  onMove(move: DesktopServerMove): void;
  pollIntervalMs: number;
  schedule?: ScheduleServerMovedCheck;
  watch?: WatchServerMovedDirectory;
}

export interface ServerMovedWatcher {
  start(): void;
  stop(): void;
}

export type LocalServerMoveProbe =
  | "answered"
  | "moved"
  | "refused"
  | "unanswered";

interface ProbeLocalServerMoveArgs {
  fetchImpl?: ServerProbeFetch;
  serverUrl: string;
  timeoutMs: number;
}

interface HasLiveOmnyoAppLauncherArgs {
  dataDir: string;
  isRunning?: (pid: number) => boolean;
}

export type ServerMoveCommitResult =
  | "cancelled"
  | "committed"
  | "timed-out"
  | "withdrawn";

interface WaitForCommittedServerMoveArgs {
  dataDir: string;
  hasLiveLocalLauncher(): Promise<boolean>;
  intervalMs: number;
  isCancelled(): boolean;
  logWarning(message: string): void;
  move: DesktopServerMove;
  now?: () => number;
  probeLocalServer(): Promise<LocalServerMoveProbe>;
  sleep?: (delayMs: number) => Promise<void>;
  timeoutMs: number;
}

interface ReadServerMovedConnectCredentialArgs {
  dataDir: string;
  logWarning(message: string): void;
  move: DesktopServerMove;
  remoteServerUrl: string;
}

interface WaitForServerMoveDestinationArgs {
  fetchImpl: ServerProbeFetch;
  intervalMs: number;
  isCancelled(): boolean;
  now?: () => number;
  serverUrl: string;
  sleep?: (delayMs: number) => Promise<void>;
  timeoutMs: number;
}

const serverMoveNoticeFileSchema = z
  .object({
    moveId: z.string().min(1),
  })
  .strict();

const serverMovedResponseSchema = z
  .object({
    code: z.literal(SERVER_MOVED_ERROR_CODE),
  })
  .passthrough();

const connectionRefusedErrorSchema = z
  .object({
    code: z.literal("ECONNREFUSED"),
  })
  .passthrough();

const serverMoveDestinationHealthSchema = z
  .object({
    ok: z.literal(true),
    serverMove: z
      .object({
        state: z.string(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const defaultNoticeFs: ServerTargetFs = {
  mkdir,
  readFile,
  writeFile,
};

const scheduleWithTimer: ScheduleServerMovedCheck = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);

  return () => {
    clearTimeout(timer);
  };
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isConnectionRefused(error: unknown): boolean {
  if (connectionRefusedErrorSchema.safeParse(error).success) {
    return true;
  }

  return (
    error instanceof Error &&
    (connectionRefusedErrorSchema.safeParse(error.cause).success ||
      error.message.includes("ERR_CONNECTION_REFUSED"))
  );
}

async function sleepFor(delayMs: number): Promise<void> {
  await new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, delayMs);
  });
}

export function resolveServerMovedTarget(
  file: ServerMovedFile,
): ResolveServerMovedTargetResult {
  const url = normalizeCustomServerUrl(file.serverUrl);

  if (url === null) {
    return {
      ok: false,
      reason: `serverUrl ${JSON.stringify(file.serverUrl)} is not an http(s) URL`,
    };
  }

  if (file.mode === "direct") {
    return { ok: true, target: { kind: "custom", url } };
  }

  if (file.connectHandle === null) {
    return { ok: false, reason: "an Omnyo Connect move has no connectHandle" };
  }

  return {
    ok: true,
    target: {
      kind: "connect",
      server: { handle: file.connectHandle, name: file.toHostName, url },
    },
  };
}

export async function readServerMovedLock(
  args: ReadServerMovedLockArgs,
): Promise<DesktopServerMove | null> {
  const lockPath = join(args.dataDir, SERVER_MOVED_FILE_NAME);
  let file: ServerMovedFile | null;

  try {
    file = await readServerMovedFile(args.dataDir);
  } catch (error) {
    args.logWarning(`[desktop] ignoring ${lockPath}: ${errorMessage(error)}`);

    return null;
  }

  if (file === null) {
    return null;
  }

  const resolved = resolveServerMovedTarget(file);

  if (!resolved.ok) {
    args.logWarning(`[desktop] ignoring ${lockPath}: ${resolved.reason}`);

    return null;
  }

  return {
    moveId: file.moveId,
    oldCopyKept: file.oldCopyEntries.length > 0,
    target: resolved.target,
    toHostName: file.toHostName,
  };
}

export function formatServerMovedNotice(
  move: DesktopServerMove,
): ServerMovedNotice {
  return {
    detail: "Omnyo now opens there. This computer stays connected.",
    message: `Your Omnyo server moved to ${move.toHostName}`,
  };
}

export function createServerMoveNoticeStore(
  args: CreateServerMoveNoticeStoreArgs,
): ServerMoveNoticeStore {
  const fsImpl = args.fs ?? defaultNoticeFs;

  async function readShownMoveId(): Promise<string | null> {
    let raw: string;

    try {
      raw = await fsImpl.readFile(args.storagePath, "utf8");
    } catch {
      return null;
    }

    try {
      const parsed = serverMoveNoticeFileSchema.safeParse(JSON.parse(raw));

      return parsed.success ? parsed.data.moveId : null;
    } catch {
      return null;
    }
  }

  return {
    async hasShown(moveId) {
      return (await readShownMoveId()) === moveId;
    },
    async markShown(moveId) {
      await fsImpl.mkdir(dirname(args.storagePath), { recursive: true });
      await fsImpl.writeFile(
        args.storagePath,
        `${JSON.stringify({ moveId }, null, 2)}\n`,
        "utf8",
      );
    },
  };
}

export async function openServerMoveTarget(args: {
  move: DesktopServerMove;
  targetStore: Pick<
    ServerTargetStore,
    "setConnectServer" | "setCustomServerUrl"
  >;
}): Promise<void> {
  if (args.move.target.kind === "connect") {
    await args.targetStore.setConnectServer(args.move.target.server);
  } else {
    await args.targetStore.setCustomServerUrl(args.move.target.url);
  }
}

export async function applyServerMove(
  args: ApplyServerMoveArgs,
): Promise<ApplyServerMoveResult> {
  const alreadyNoticed = await args.noticeStore.hasShown(args.move.moveId);

  const switched =
    !alreadyNoticed || args.targetStore.getTarget().kind === "builtin";

  if (switched) {
    await openServerMoveTarget({
      move: args.move,
      targetStore: args.targetStore,
    });
  }

  if (alreadyNoticed) {
    return { noticeShown: false, switched };
  }

  await args.noticeStore.markShown(args.move.moveId);
  args.showNotice(formatServerMovedNotice(args.move));

  return { noticeShown: true, switched };
}

export async function ensureServerMovedRuntime(
  args: EnsureServerMovedRuntimeArgs,
): Promise<EnsureServerMovedRuntimeResult> {
  if (args.hasLocalRuntime()) {
    return "kept";
  }

  if (args.machineServiceConnected) {
    return "service";
  }

  if (!(await args.isLocalAddressFree())) {
    args.logInfo(
      `[desktop] another Omnyo process answers at ${args.localServerUrl}; not starting a machine runtime from this app`,
    );

    return "external";
  }

  await args.startLocalRuntime();

  return "started";
}

export function createServerMovedWatcher(
  args: CreateServerMovedWatcherArgs,
): ServerMovedWatcher {
  const watch: WatchServerMovedDirectory =
    args.watch ?? ((dataDir, listener) => watchDirectory(dataDir, listener));

  const schedule = args.schedule ?? scheduleWithTimer;

  type WatchMode =
    | { kind: "stopped"; generation: number }
    | {
        kind: "watching";
        generation: number;
        watcher: ServerMovedWatcherHandle;
        cancelDebouncedCheck: (() => void) | null;
      }
    | {
        kind: "polling";
        generation: number;
        cancelDebouncedCheck: (() => void) | null;
        cancelPoll: (() => void) | null;
      };

  type CheckActivity = "idle" | "checking" | "recheck-queued";

  let mode: WatchMode = { kind: "stopped", generation: 0 };
  let checkActivity: CheckActivity = "idle";
  let deliveredMoveId: string | null = null;

  function currentMode(): WatchMode {
    return mode;
  }

  function currentCheckActivity(): CheckActivity {
    return checkActivity;
  }

  async function readCommittedMove(
    checkGeneration: number,
  ): Promise<DesktopServerMove | null> {
    const move = await readServerMovedLock({
      dataDir: args.dataDir,
      logWarning: args.logWarning,
    });

    if (
      checkGeneration !== currentMode().generation ||
      move === null ||
      move.moveId === deliveredMoveId
    ) {
      return null;
    }

    const committed = await args.confirmMove(
      move,
      () => checkGeneration !== currentMode().generation,
    );

    return committed && checkGeneration === currentMode().generation
      ? move
      : null;
  }

  async function checkLock(): Promise<void> {
    if (checkActivity !== "idle") {
      checkActivity = "recheck-queued";

      return;
    }

    checkActivity = "checking";
    let move: DesktopServerMove | null;

    try {
      move = await readCommittedMove(mode.generation);
    } catch (error) {
      checkActivity = "idle";
      throw error;
    }

    const recheckRequested = currentCheckActivity() === "recheck-queued";
    checkActivity = "idle";

    if (move !== null) {
      deliveredMoveId = move.moveId;
      args.onMove(move);

      return;
    }

    if (recheckRequested && currentMode().kind !== "stopped") {
      scheduleCheck();
    }
  }

  function scheduleCheck(): void {
    const current = currentMode();

    if (current.kind === "stopped") {
      return;
    }

    current.cancelDebouncedCheck?.();

    const cancel = schedule(() => {
      const latest = currentMode();

      if (
        latest.kind !== "stopped" &&
        latest.generation === current.generation
      ) {
        mode = { ...latest, cancelDebouncedCheck: null };
      }

      void checkLock();
    }, args.debounceMs);

    mode = { ...current, cancelDebouncedCheck: cancel };
  }

  function schedulePoll(): void {
    const current = currentMode();

    if (current.kind !== "polling") {
      return;
    }

    const pollGeneration = current.generation;

    const cancel = schedule(() => {
      const latest = currentMode();

      if (latest.kind === "polling" && latest.generation === pollGeneration) {
        mode = { ...latest, cancelPoll: null };
      }

      void checkLock().then(() => {
        if (currentMode().generation === pollGeneration) {
          schedulePoll();
        }
      });
    }, args.pollIntervalMs);

    mode = { ...current, cancelPoll: cancel };
  }

  function fallBackToPolling(reason: string): void {
    const current = currentMode();

    if (current.kind === "stopped") {
      return;
    }

    if (current.kind === "watching") {
      current.watcher.close();
    } else {
      current.cancelPoll?.();
    }

    mode = {
      kind: "polling",
      generation: current.generation,
      cancelDebouncedCheck: current.cancelDebouncedCheck,
      cancelPoll: null,
    };
    args.logWarning(
      `[desktop] ${reason}; checking ${join(args.dataDir, SERVER_MOVED_FILE_NAME)} every ${args.pollIntervalMs}ms instead`,
    );
    schedulePoll();
  }

  function startWatching(startGeneration: number): void {
    try {
      const handle = watch(args.dataDir, (_eventType, filename) => {
        if (filename !== null && filename !== SERVER_MOVED_FILE_NAME) {
          return;
        }

        scheduleCheck();
      });

      mode = {
        kind: "watching",
        generation: startGeneration,
        watcher: handle,
        cancelDebouncedCheck: null,
      };
      handle.on("error", (error) => {
        if (currentMode().generation !== startGeneration) {
          return;
        }

        fallBackToPolling(
          `stopped watching ${args.dataDir} for a server move: ${errorMessage(error)}`,
        );
      });
    } catch (error) {
      mode = {
        kind: "polling",
        generation: startGeneration,
        cancelDebouncedCheck: null,
        cancelPoll: null,
      };
      fallBackToPolling(
        `could not watch ${args.dataDir} for a server move: ${errorMessage(error)}`,
      );
    }
  }

  return {
    start() {
      if (mode.kind !== "stopped") {
        return;
      }

      const nextGeneration = mode.generation + 1;
      startWatching(nextGeneration);
      scheduleCheck();
    },
    stop() {
      if (mode.kind === "stopped") {
        return;
      }

      mode.cancelDebouncedCheck?.();

      if (mode.kind === "watching") {
        mode.watcher.close();
      } else {
        mode.cancelPoll?.();
      }

      checkActivity = "idle";
      mode = { kind: "stopped", generation: mode.generation + 1 };
    },
  };
}

export async function probeLocalServerMove(
  args: ProbeLocalServerMoveArgs,
): Promise<LocalServerMoveProbe> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch;
  let response: Response;

  try {
    response = await fetchImpl(new URL("/health", args.serverUrl).toString(), {
      signal: AbortSignal.timeout(args.timeoutMs),
    });
  } catch (error) {
    return isConnectionRefused(error) ? "refused" : "unanswered";
  }

  if (response.status !== SERVER_MOVED_STATUS) {
    await response.body?.cancel().catch(() => undefined);

    return "answered";
  }

  try {
    return serverMovedResponseSchema.safeParse(await response.json()).success
      ? "moved"
      : "answered";
  } catch {
    return "answered";
  }
}

export async function hasLiveOmnyoAppLauncher(
  args: HasLiveOmnyoAppLauncherArgs,
): Promise<boolean> {
  const runtimeFile = await readAppRuntimeFile(args.dataDir);
  const isRunning = args.isRunning ?? isProcessRunning;

  return runtimeFile !== null && isRunning(runtimeFile.pid);
}

export async function waitForCommittedServerMove(
  args: WaitForCommittedServerMoveArgs,
): Promise<ServerMoveCommitResult> {
  const now = args.now ?? Date.now;
  const sleep = args.sleep ?? sleepFor;
  const deadline = now() + args.timeoutMs;

  while (!args.isCancelled()) {
    const current = await readServerMovedLock({
      dataDir: args.dataDir,
      logWarning: args.logWarning,
    });

    if (current === null || current.moveId !== args.move.moveId) {
      return "withdrawn";
    }

    const probe = await args.probeLocalServer();

    if (
      probe === "moved" ||
      (probe === "refused" && !(await args.hasLiveLocalLauncher()))
    ) {
      return "committed";
    }

    if (now() >= deadline) {
      return "timed-out";
    }

    await sleep(args.intervalMs);
  }

  return "cancelled";
}

export async function readServerMovedConnectCredential(
  args: ReadServerMovedConnectCredentialArgs,
): Promise<ConnectCredential | null> {
  if (
    args.move.target.kind !== "connect" ||
    normalizeCustomServerUrl(args.remoteServerUrl) !==
      args.move.target.server.url
  ) {
    return null;
  }

  const configPath = formatAppConfigPath(args.dataDir);
  let raw: string;

  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    args.logWarning(
      `[desktop] could not read ${configPath} for this computer's Omnyo Connect access: ${errorMessage(error)}`,
    );

    return null;
  }

  let config: ReturnType<typeof parseAppManagedConfig>;

  try {
    config = parseAppManagedConfig(JSON.parse(raw));
  } catch (error) {
    args.logWarning(
      `[desktop] ignoring ${configPath} for Omnyo Connect access: ${errorMessage(error)}`,
    );

    return null;
  }

  const credential =
    config.serverHeaders?.[CONNECT_MACHINE_CREDENTIAL_HEADER]?.trim() ?? "";

  if (
    credential.length === 0 ||
    config.serverUrl === undefined ||
    normalizeCustomServerUrl(config.serverUrl) !== args.move.target.server.url
  ) {
    return null;
  }

  return {
    credential,
    handle: args.move.target.server.handle,
    serverUrl: args.move.target.server.url,
  };
}

async function isServerMoveDestinationReady(
  fetchImpl: ServerProbeFetch,
  healthUrl: string,
): Promise<boolean> {
  try {
    const response = await fetchImpl(healthUrl, {
      signal: AbortSignal.timeout(DESTINATION_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      return false;
    }

    const parsed = serverMoveDestinationHealthSchema.safeParse(
      await response.json(),
    );

    return parsed.success && parsed.data.serverMove?.state !== "pending";
  } catch {
    return false;
  }
}

export async function waitForServerMoveDestination(
  args: WaitForServerMoveDestinationArgs,
): Promise<boolean> {
  const now = args.now ?? Date.now;
  const sleep = args.sleep ?? sleepFor;
  const deadline = now() + args.timeoutMs;
  const healthUrl = new URL("/health", args.serverUrl).toString();

  while (!args.isCancelled()) {
    if (await isServerMoveDestinationReady(args.fetchImpl, healthUrl)) {
      return true;
    }

    if (now() >= deadline) {
      return false;
    }

    await sleep(args.intervalMs);
  }

  return false;
}

export interface DesktopServerMoveCoordinatorOptions {
  applyTarget: () => Promise<void>;
  fetchImpl: ServerProbeFetch;
  getDataDir: () => string | null;
  getGeneration: () => number;
  getLocalMove: () => DesktopServerMove | null;
  getLocalServerUrl: () => string;
  getTargetKind: () => "builtin" | "custom" | "connect" | undefined;
  hasSpawnedRuntime: () => boolean;
  isQuitting: () => boolean;
  logInfo: (message: string) => void;
  logWarning: (message: string) => void;
  onActivateMove: (move: DesktopServerMove) => Promise<void>;
  onClearLocalMove: () => void;
  onSyncNow: () => void;
  probeTimeoutMs: number;
}

export interface DesktopServerMoveCoordinator {
  activateIfLocked(): Promise<void>;
  confirmMove(
    move: DesktopServerMove,
    timeoutMs: number,
    isCancelled: () => boolean,
  ): Promise<boolean>;
  readCommittedMove(): Promise<DesktopServerMove | null>;
  startWatcher(): void;
  stopWatcher(): void;
}

export function createDesktopServerMoveCoordinator(
  options: DesktopServerMoveCoordinatorOptions,
): DesktopServerMoveCoordinator {
  let watcher: ServerMovedWatcher | null = null;

  async function confirmMove(
    move: DesktopServerMove,
    timeoutMs: number,
    isCancelled: () => boolean,
  ): Promise<boolean> {
    const dataDir = options.getDataDir();

    if (dataDir === null) {
      return false;
    }

    const localServerUrl = options.getLocalServerUrl();

    const result = await waitForCommittedServerMove({
      dataDir,
      hasLiveLocalLauncher: async () =>
        options.hasSpawnedRuntime() ||
        (await hasLiveOmnyoAppLauncher({ dataDir })),
      intervalMs: SERVER_MOVE_COMMIT_INTERVAL_MS,
      isCancelled: () => options.isQuitting() || isCancelled(),
      logWarning: options.logWarning,
      move,
      probeLocalServer: () =>
        probeLocalServerMove({
          serverUrl: localServerUrl,
          timeoutMs: options.probeTimeoutMs,
        }),
      timeoutMs,
    });

    if (result === "withdrawn") {
      options.logInfo(
        `[desktop] server move ${move.moveId} was withdrawn before it finished; staying on ${BUILTIN_SERVER_NAME}`,
      );
    } else if (result === "timed-out" && timeoutMs > 0) {
      options.logWarning(
        `[desktop] server move ${move.moveId} is locked, but ${localServerUrl} did not report server_moved within ${timeoutMs}ms; staying on ${BUILTIN_SERVER_NAME}`,
      );
    }

    return result === "committed";
  }

  async function readCommittedMove(): Promise<DesktopServerMove | null> {
    const dataDir = options.getDataDir();

    if (dataDir === null) {
      return null;
    }

    const move = await readServerMovedLock({
      dataDir,
      logWarning: options.logWarning,
    });

    if (move === null || !(await confirmMove(move, 0, () => false))) {
      return null;
    }

    return move;
  }

  async function activateIfLocked(): Promise<void> {
    const move = await readCommittedMove();

    if (move === null) {
      options.onClearLocalMove();

      return;
    }

    await options.onActivateMove(move);
  }

  function stopWatcher(): void {
    watcher?.stop();
    watcher = null;
  }

  async function handleWatchedMove(move: DesktopServerMove): Promise<void> {
    if (
      options.getLocalMove() !== null ||
      options.getTargetKind() !== "builtin"
    ) {
      stopWatcher();

      return;
    }

    try {
      await options.onActivateMove(move);
    } catch (error) {
      options.logWarning(
        `[desktop] could not switch to the moved Omnyo server: ${errorMessage(error)}`,
      );

      return;
    }

    const generation = options.getGeneration();

    if (move.target.kind === "custom") {
      await waitForServerMoveDestination({
        fetchImpl: options.fetchImpl,
        intervalMs: SERVER_MOVE_DESTINATION_INTERVAL_MS,
        isCancelled: () =>
          options.isQuitting() || options.getGeneration() !== generation,
        serverUrl: move.target.url,
        timeoutMs: SERVER_MOVE_DESTINATION_TIMEOUT_MS,
      });
    }

    if (options.isQuitting() || options.getGeneration() !== generation) {
      return;
    }

    await options.applyTarget();
    options.onSyncNow();
  }

  function startWatcher(): void {
    const dataDir = options.getDataDir();

    if (
      watcher !== null ||
      options.getLocalMove() !== null ||
      dataDir === null
    ) {
      return;
    }

    watcher = createServerMovedWatcher({
      confirmMove: (move, isCancelled) =>
        confirmMove(move, SERVER_MOVE_COMMIT_TIMEOUT_MS, isCancelled),
      dataDir,
      debounceMs: SERVER_MOVED_WATCH_DEBOUNCE_MS,
      logWarning: options.logWarning,
      onMove(move) {
        void handleWatchedMove(move);
      },
      pollIntervalMs: SERVER_MOVED_POLL_INTERVAL_MS,
    });
    watcher.start();
  }

  return {
    activateIfLocked,
    confirmMove,
    readCommittedMove,
    startWatcher,
    stopWatcher,
  };
}
