import { and, eq } from "drizzle-orm";
import {
  appSettingsValues,
  listRunningThreads,
  type DbConnection,
} from "@omnyo/db";
import type { ThreadEvent } from "@omnyo/domain";
import type {
  HostDaemonEventEnvelope,
  HostDaemonRpcCommand,
  MacosPermissionCaughtIssue,
  MacosPermissionCaughtSource,
  MacosPermissionKind,
  MacosPermissionsStatus,
} from "@omnyo/host-daemon-contract";
import type { HostMacosLaunchAgentRepairResponse } from "@omnyo/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type { AppDeps, ServerAppDeps, WorkSessionDeps } from "../../types.js";
import { audienceForHost } from "../../ws/audience.js";
import { intendedThreadHostId } from "../threads/dispatch-attempt.js";
import { filterRunningThreadsByHost } from "../threads/thread-runtime-display.js";
import { callHostOnlineRpcForWork } from "./online-rpc.js";
import { isServerMachineHost, resolvePrimaryHostId } from "./primary-host.js";

const CAUGHT_ISSUE_TTL_MS = 24 * 60 * 60 * 1000;

const IDLE_REPAIR_POLL_MS = 5_000;

const DETACHED_RESTART_EXIT_TIMEOUT_MS = 60_000;

const PENDING_COORDINATOR_REPAIR = "macos.pendingCoordinatorRepair";

type RepairDeps = WorkSessionDeps & Pick<ServerAppDeps, "appUpdate">;

const MAX_TARGET_PATH_LENGTH = 120;

const IGNORED_SEARCH_OR_TEST_COMMAND_PATTERN =
  /^\s*(?:sudo\s+)?(?:\/[^\s]+\/)?(?:rg|grep|egrep|fgrep|ag|ack|vitest|jest|pytest|playwright)\b|^\s*(?:\/[^\s]+\/)?(?:git\s+(?:diff|log|show|grep)|cargo\s+test|(?:pnpm|npm|yarn|bun)\b.*\btest\b)/u;

const GENUINE_OS_STDERR_PATTERN =
  /(?:^|\n)\s*(?:cp|mv|ls|cat|head|tail|find|stat|open|rm|mkdir|sqlite3|osascript|python3?|node|sh|zsh|bash|tar|ditto|xattr):[^\n]*(?:Operation not permitted|Permission denied|not allowed assistive access|Not authorized to send Apple events)|E(?:PERM|ACCES):\s*(?:operation not permitted|permission denied)/imu;

const AUTOMATION_PATTERN =
  /Not authorized to send Apple events|errAEEventNotPermitted|\(-1743\)|kTCCServiceAppleEvents/iu;

const ACCESSIBILITY_PATTERN =
  /not allowed assistive access|kAXErrorAPIDisabled|AXIsProcessTrusted.*false|Accessibility permission.*denied|\(-1719\)|\(-25211\)/iu;

const SCREEN_RECORDING_PATTERN =
  /screen recording permission|not permitted to capture screen|could not create image from display|kTCCServiceScreenCapture|(?:SCShareableContent|CGWindowListCreateImage|ScreenCaptureKit).*(?:denied|not permitted|-3801)/iu;

const MICROPHONE_PATTERN =
  /microphone permission.*denied|not authorized to access the microphone|kTCCServiceMicrophone|AVCaptureDevice.*microphone.*denied/iu;

const PERMISSION_DENIED_SIGNAL_PATTERN =
  /Operation not permitted|Permission denied|\bEPERM\b|\bEACCES\b|unable to open database|needsFullDiskAccess/iu;

const FDA_PROTECTED_PATH_PATTERN =
  /((?:~|\/Users\/[^/\s"'`]+)\/Library\/(?:Containers|Group Containers|Safari|Mail|Messages|Calendars|Cookies|Suggestions)(?:\/[^\s"'`:)]*)?|\/Library\/Application Support\/com\.apple\.TCC(?:\/[^\s"'`:)]*)?|(?:~|\/Users\/[^/\s"'`]+)\/Library\/Application Support\/(?:MobileSync|CallHistoryDB)(?:\/[^\s"'`:)]*)?)/u;

const USER_PROTECTED_FOLDER_PATH_PATTERN =
  /((?:~|\/Users\/[^/\s"'`]+)\/(?:Desktop|Documents|Downloads)(?:\/[^\s"'`:)]*)?|(?:~|\/Users\/[^/\s"'`]+)\/Library\/Mobile Documents(?:\/[^\s"'`:)]*)?|\/Volumes\/[^/\s"'`:)]+(?:\/[^\s"'`:)]*)?)/u;

const PATH_HINT_KEYS = [
  "path",
  "dirPath",
  "directory",
  "workspacePath",
  "sourcePath",
  "targetPath",
  "filePath",
  "cwd",
] as const;

export interface ClassifyMacosPermissionFailureInput {
  text: string;
  pathHint?: string | null;
  command?: string | null;
  errorCode?: string | null;
  source: MacosPermissionCaughtSource;
}

export interface ClassifiedMacosPermissionFailure {
  permission: MacosPermissionKind;
  summary: string;
  detail: string;
  targetPath: string | null;
}

interface MacosPermissionCatcherState {
  caughtByHost: Map<
    string,
    Map<MacosPermissionKind, MacosPermissionCaughtIssue>
  >;
  pendingRepairHosts: Set<string>;
  repairingHosts: Set<string>;
  pendingRepairTimer: ReturnType<typeof setInterval> | null;
}

const stateByDb = new WeakMap<DbConnection, MacosPermissionCatcherState>();

function getCatcherState(db: DbConnection): MacosPermissionCatcherState {
  let state = stateByDb.get(db);

  if (state === undefined) {
    state = {
      caughtByHost: new Map(),
      pendingRepairHosts: new Set(),
      repairingHosts: new Set(),
      pendingRepairTimer: null,
    };
    stateByDb.set(db, state);
  }

  return state;
}

export function normalizeMacosTargetPath(
  rawPath: string | null | undefined,
): string | null {
  if (!rawPath) {
    return null;
  }

  const trimmed = rawPath
    .trim()
    .replace(/^["'`]+|["'`:.,;]+$/gu, "")
    .replace(/^["'`]+|["'`]+$/gu, "")
    .replace(/(?<=.)\/+$/u, "");

  if (!trimmed) {
    return null;
  }

  const homeNormalized = trimmed.replace(/^\/Users\/[^/]+(?=\/|$)/u, "~");

  if (homeNormalized.length <= MAX_TARGET_PATH_LENGTH) {
    return homeNormalized;
  }

  const suffixLength = MAX_TARGET_PATH_LENGTH - 3;

  return `...${homeNormalized.slice(homeNormalized.length - suffixLength)}`;
}

function shouldSkipCommandNoise(
  command: string | null | undefined,
  text: string,
): boolean {
  if (!command) {
    return false;
  }

  if (!IGNORED_SEARCH_OR_TEST_COMMAND_PATTERN.test(command)) {
    return false;
  }

  return !GENUINE_OS_STDERR_PATTERN.test(text);
}

export function classifyMacosPermissionFailure(
  input: ClassifyMacosPermissionFailureInput,
): ClassifiedMacosPermissionFailure | null {
  const combinedText = [input.text, input.pathHint ?? "", input.command ?? ""]
    .filter((part) => part.length > 0)
    .join("\n");

  if (!combinedText) {
    return null;
  }

  if (
    input.source === "command" &&
    shouldSkipCommandNoise(input.command, input.text)
  ) {
    return null;
  }

  if (AUTOMATION_PATTERN.test(input.text)) {
    return {
      permission: "automation",
      summary: "Automation permission blocked",
      detail:
        "macOS denied Apple Events / Automation control for a command or tool.",
      targetPath: normalizeMacosTargetPath(input.pathHint),
    };
  }

  if (ACCESSIBILITY_PATTERN.test(input.text)) {
    return {
      permission: "accessibility",
      summary: "Accessibility permission blocked",
      detail:
        "macOS denied Accessibility access required to inspect or drive UI elements.",
      targetPath: normalizeMacosTargetPath(input.pathHint),
    };
  }

  if (SCREEN_RECORDING_PATTERN.test(input.text)) {
    return {
      permission: "screenRecording",
      summary: "Screen Recording permission blocked",
      detail:
        "macOS denied Screen Recording access while capturing display content.",
      targetPath: normalizeMacosTargetPath(input.pathHint),
    };
  }

  if (MICROPHONE_PATTERN.test(input.text)) {
    return {
      permission: "microphone",
      summary: "Microphone permission blocked",
      detail: "macOS denied Microphone access requested by a command or tool.",
      targetPath: normalizeMacosTargetPath(input.pathHint),
    };
  }

  const hasDeniedSignal =
    input.errorCode === "EPERM" ||
    input.errorCode === "EACCES" ||
    PERMISSION_DENIED_SIGNAL_PATTERN.test(input.text);

  if (!hasDeniedSignal) {
    return null;
  }

  const fdaMatch = FDA_PROTECTED_PATH_PATTERN.exec(combinedText);

  if (fdaMatch) {
    const targetPath = normalizeMacosTargetPath(input.pathHint ?? fdaMatch[1]);

    return {
      permission: "fullDiskAccess",
      summary: "Full Disk Access blocked",
      detail:
        targetPath !== null
          ? `Blocked accessing protected path ${targetPath}.`
          : "macOS blocked access to a Full Disk Access protected folder.",
      targetPath,
    };
  }

  const userFolderMatch = USER_PROTECTED_FOLDER_PATH_PATTERN.exec(combinedText);

  if (userFolderMatch) {
    const targetPath = normalizeMacosTargetPath(
      input.pathHint ?? userFolderMatch[1],
    );

    return {
      permission: "filesAndFolders",
      summary: "Files and Folders access blocked",
      detail:
        targetPath !== null
          ? `Blocked accessing protected folder ${targetPath}.`
          : "macOS blocked access to a protected Desktop, Documents, Downloads, or iCloud folder.",
      targetPath,
    };
  }

  return null;
}

function pruneExpiredIssues(
  issuesByKind: Map<MacosPermissionKind, MacosPermissionCaughtIssue>,
  nowMs: number,
): boolean {
  let removed = false;

  for (const [kind, issue] of issuesByKind) {
    const detectedMs = Date.parse(issue.detectedAt);

    if (Number.isNaN(detectedMs) || nowMs - detectedMs > CAUGHT_ISSUE_TTL_MS) {
      issuesByKind.delete(kind);
      removed = true;
    }
  }

  return removed;
}

export type MacosPermissionCatcherEmitDeps = Pick<AppDeps, "db" | "hub">;

function recordCaughtPermissionIssue(
  deps: MacosPermissionCatcherEmitDeps,
  args: {
    hostId: string;
    source: MacosPermissionCaughtSource;
    threadId: string | null;
    classified: ClassifiedMacosPermissionFailure;
    now: Date;
  },
): void {
  const state = getCatcherState(deps.db);
  let byKind = state.caughtByHost.get(args.hostId);

  if (byKind === undefined) {
    byKind = new Map();
    state.caughtByHost.set(args.hostId, byKind);
  }

  pruneExpiredIssues(byKind, args.now.getTime());

  const previous = byKind.get(args.classified.permission);
  const existing = previous?.threadId === args.threadId ? previous : undefined;

  byKind.set(args.classified.permission, {
    permission: args.classified.permission,
    source: args.source,
    summary: args.classified.summary,
    detail: args.classified.detail,
    targetPath: args.classified.targetPath ?? existing?.targetPath ?? null,
    threadId: args.threadId,
    detectedAt: args.now.toISOString(),
    occurrenceCount: (existing?.occurrenceCount ?? 0) + 1,
  });

  deps.hub.notifyHost(
    args.hostId,
    ["macos-permissions-changed"],
    audienceForHost(deps.db, args.hostId),
  );
}

function extractFailedResultText(result: unknown): string {
  if (typeof result === "string") {
    return result;
  }

  if (result === null || typeof result !== "object") {
    return "";
  }

  try {
    return JSON.stringify(result);
  } catch {
    return "";
  }
}

function extractFailureFromEvent(event: ThreadEvent): {
  source: MacosPermissionCaughtSource;
  text: string;
  command: string | null;
  pathHint: string | null;
  errorCode: string | null;
  threadId: string | null;
} | null {
  switch (event.type) {
    case "item/completed": {
      const item = event.item;

      if (
        item.type === "commandExecution" &&
        (item.status === "failed" || (item.exitCode ?? 0) !== 0)
      ) {
        return {
          source: "command",
          text: item.aggregatedOutput ?? "",
          command: item.command,
          pathHint: null,
          errorCode: null,
          threadId: event.threadId,
        };
      }

      if (
        item.type === "toolCall" &&
        (item.status === "failed" || Boolean(item.error))
      ) {
        const text = [item.error ?? "", extractFailedResultText(item.result)]
          .filter((part) => part.length > 0)
          .join("\n");

        return text.length > 0
          ? {
              source: "tool",
              text,
              command: null,
              pathHint: null,
              errorCode: null,
              threadId: event.threadId,
            }
          : null;
      }

      if (
        item.type === "fileChange" &&
        (item.status === "failed" || Boolean(item.error))
      ) {
        const firstPath = item.changes[0]?.path ?? null;

        return item.error
          ? {
              source: "tool",
              text: item.error,
              command: null,
              pathHint: firstPath,
              errorCode: null,
              threadId: event.threadId,
            }
          : null;
      }

      return null;
    }

    case "provider/error": {
      const text = [event.message, event.detail ?? ""]
        .filter((part) => part.length > 0)
        .join("\n");

      return text.length > 0
        ? {
            source: "error",
            text,
            command: null,
            pathHint: null,
            errorCode: null,
            threadId: event.threadId,
          }
        : null;
    }

    case "system/error": {
      const text = [event.message, event.detail ?? ""]
        .filter((part) => part.length > 0)
        .join("\n");

      return text.length > 0
        ? {
            source: "error",
            text,
            command: null,
            pathHint: null,
            errorCode: event.commandErrorCode ?? null,
            threadId: event.threadId,
          }
        : null;
    }

    default:
      return null;
  }
}

export function observeDaemonEventsForMacosPermissions(
  deps: MacosPermissionCatcherEmitDeps,
  args: {
    hostId: string;
    events: readonly HostDaemonEventEnvelope[];
    now?: Date;
  },
): void {
  if (deps.hub.getDaemonPlatformForHost(args.hostId) !== "darwin") {
    return;
  }

  const now = args.now ?? new Date();

  for (const envelope of args.events) {
    const extracted = extractFailureFromEvent(envelope.event);

    if (extracted === null) {
      continue;
    }

    const classified = classifyMacosPermissionFailure({
      source: extracted.source,
      text: extracted.text,
      command: extracted.command,
      pathHint: extracted.pathHint,
      errorCode: extracted.errorCode,
    });

    if (classified === null) {
      continue;
    }

    recordCaughtPermissionIssue(deps, {
      hostId: args.hostId,
      source: extracted.source,
      threadId: extracted.threadId,
      classified,
      now,
    });
  }
}

function extractCommandPathHint(command: HostDaemonRpcCommand): string | null {
  for (const key of PATH_HINT_KEYS) {
    const value = Reflect.get(command, key);

    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }

  return null;
}

export function observeHostRpcErrorForMacosPermissions(
  deps: MacosPermissionCatcherEmitDeps,
  args: {
    hostId: string;
    command: HostDaemonRpcCommand;
    errorCode: string;
    errorMessage: string;
    now?: Date;
  },
): void {
  if (deps.hub.getDaemonPlatformForHost(args.hostId) !== "darwin") {
    return;
  }

  const looksLikePermissionFailure =
    args.errorCode === "EPERM" ||
    args.errorCode === "EACCES" ||
    PERMISSION_DENIED_SIGNAL_PATTERN.test(args.errorMessage) ||
    AUTOMATION_PATTERN.test(args.errorMessage) ||
    ACCESSIBILITY_PATTERN.test(args.errorMessage) ||
    SCREEN_RECORDING_PATTERN.test(args.errorMessage) ||
    MICROPHONE_PATTERN.test(args.errorMessage);

  if (!looksLikePermissionFailure) {
    return;
  }

  const classified = classifyMacosPermissionFailure({
    source: "host_rpc",
    text: args.errorMessage,
    pathHint: extractCommandPathHint(args.command),
    errorCode: args.errorCode,
  });

  if (classified === null) {
    return;
  }

  recordCaughtPermissionIssue(deps, {
    hostId: args.hostId,
    source: "host_rpc",
    threadId: null,
    classified,
    now: args.now ?? new Date(),
  });
}

export function reconcileCaughtMacosPermissions(
  db: DbConnection,
  hostId: string,
  status: Pick<
    MacosPermissionsStatus,
    "platform" | "fullDiskAccess" | "screenRecording"
  >,
  now: Date = new Date(),
): MacosPermissionCaughtIssue[] {
  const state = getCatcherState(db);
  const byKind = state.caughtByHost.get(hostId);

  if (byKind === undefined || byKind.size === 0) {
    return [];
  }

  if (status.platform !== "darwin") {
    state.caughtByHost.delete(hostId);

    return [];
  }

  pruneExpiredIssues(byKind, now.getTime());

  if (status.fullDiskAccess.status === "granted") {
    byKind.delete("fullDiskAccess");
    byKind.delete("filesAndFolders");
  }

  if (status.screenRecording?.status === "granted") {
    byKind.delete("screenRecording");
  }

  if (byKind.size === 0) {
    state.caughtByHost.delete(hostId);

    return [];
  }

  return [...byKind.values()].sort((left, right) =>
    right.detectedAt.localeCompare(left.detectedAt),
  );
}

export function dismissCaughtMacosPermission(
  deps: MacosPermissionCatcherEmitDeps,
  args: {
    hostId: string;
    permission?: MacosPermissionKind | undefined;
  },
): number {
  const state = getCatcherState(deps.db);
  const byKind = state.caughtByHost.get(args.hostId);

  if (byKind === undefined || byKind.size === 0) {
    return 0;
  }

  let dismissed = 0;

  if (args.permission !== undefined) {
    if (byKind.delete(args.permission)) {
      dismissed = 1;
    }

    if (byKind.size === 0) {
      state.caughtByHost.delete(args.hostId);
    }
  } else {
    dismissed = byKind.size;
    state.caughtByHost.delete(args.hostId);
  }

  if (dismissed > 0) {
    deps.hub.notifyHost(
      args.hostId,
      ["macos-permissions-changed"],
      audienceForHost(deps.db, args.hostId),
    );
  }

  return dismissed;
}

export function countBlockingActiveThreadsForMacosRepair(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  hostId: string,
): number {
  const rows = listRunningThreads(deps.db);

  if (isServerMachineHost(deps, hostId)) {
    return filterRunningThreadsByHost(deps, rows).length;
  }

  return rows.filter(
    (row) => (row.hostId ?? intendedThreadHostId(deps, row.id)) === hostId,
  ).length;
}

export function isMacosLaunchAgentRepairPending(
  db: DbConnection,
  hostId: string,
): boolean {
  return getCatcherState(db).pendingRepairHosts.has(hostId);
}

function maybeStopIdleRepairTimer(state: MacosPermissionCatcherState): void {
  if (
    state.pendingRepairHosts.size === 0 &&
    state.pendingRepairTimer !== null
  ) {
    clearInterval(state.pendingRepairTimer);
    state.pendingRepairTimer = null;
  }
}

export function clearPendingMacosLaunchAgentRepair(
  db: DbConnection,
  hostId: string,
): void {
  const state = getCatcherState(db);

  if (!state.pendingRepairHosts.has(hostId)) return;
  db.delete(appSettingsValues)
    .where(
      and(
        eq(appSettingsValues.key, PENDING_COORDINATOR_REPAIR),
        eq(appSettingsValues.value, hostId),
      ),
    )
    .run();
  state.pendingRepairHosts.delete(hostId);
  maybeStopIdleRepairTimer(state);
}

export function resumeMacosLaunchAgentRepair(deps: RepairDeps): void {
  const request = deps.db
    .select()
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, PENDING_COORDINATOR_REPAIR))
    .get();

  if (request && request.value === resolvePrimaryHostId(deps))
    watchPendingRepair(deps, request.value);
}

export function stopMacosLaunchAgentRepairs(db: DbConnection): void {
  const state = getCatcherState(db);
  state.pendingRepairHosts.clear();
  maybeStopIdleRepairTimer(state);
}

export function scheduleMacosLaunchAgentRepairWhenIdle(
  deps: RepairDeps,
  hostId: string,
): void {
  if (isServerMachineHost(deps, hostId)) {
    const row = {
      key: PENDING_COORDINATOR_REPAIR,
      value: hostId,
      updatedAt: Date.now(),
    };

    deps.db
      .insert(appSettingsValues)
      .values(row)
      .onConflictDoUpdate({ target: appSettingsValues.key, set: row })
      .run();
  }

  watchPendingRepair(deps, hostId);
}

function watchPendingRepair(deps: RepairDeps, hostId: string): void {
  const state = getCatcherState(deps.db);
  state.pendingRepairHosts.add(hostId);

  if (state.pendingRepairTimer === null) {
    state.pendingRepairTimer = setInterval(() => {
      for (const pendingHostId of state.pendingRepairHosts) {
        void maybeRunPendingMacosLaunchAgentRepair(deps, pendingHostId);
      }
    }, IDLE_REPAIR_POLL_MS);
    state.pendingRepairTimer.unref();
  }

  deps.hub.notifyHost(
    hostId,
    ["macos-permissions-changed"],
    audienceForHost(deps.db, hostId),
  );
}

export async function requestMacosLaunchAgentRepair(
  deps: RepairDeps,
  hostId: string,
  mode: "auto" | "now" | "pending",
): Promise<HostMacosLaunchAgentRepairResponse | null> {
  const state = getCatcherState(deps.db);

  if (state.repairingHosts.has(hostId)) {
    if (mode === "pending") return null;
    throw new ApiError(
      409,
      "macos_repair_in_progress",
      "This machine is already repairing its background service.",
    );
  }

  state.repairingHosts.add(hostId);
  let releaseRestart: (() => void) | undefined;

  try {
    const reservation = isServerMachineHost(deps, hostId)
      ? await deps.appUpdate.tryReserveServiceRestart()
      : null;

    if (reservation?.kind === "restarting") return null;

    if (reservation?.kind === "updating" && mode === "now") return null;

    if (reservation?.kind === "reserved") releaseRestart = reservation.release;

    const activeThreadCount = countBlockingActiveThreadsForMacosRepair(
      deps,
      hostId,
    );

    const restart =
      mode === "now" ||
      (activeThreadCount === 0 && reservation?.kind !== "updating");

    if (
      mode === "pending" &&
      (!restart || !state.pendingRepairHosts.has(hostId))
    )
      return null;

    if (!restart) {
      releaseRestart?.();
      releaseRestart = undefined;
    }

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "host.macos_permissions.repair_launch_agent", restart },
    });

    if (result.status === "restarting" && releaseRestart) {
      setTimeout(releaseRestart, DETACHED_RESTART_EXIT_TIMEOUT_MS).unref();
      releaseRestart = undefined;
    }

    if (result.status === "plist_updated") {
      scheduleMacosLaunchAgentRepairWhenIdle(deps, hostId);
    } else {
      clearPendingMacosLaunchAgentRepair(deps.db, hostId);
      deps.hub.notifyHost(
        hostId,
        ["macos-permissions-changed"],
        audienceForHost(deps.db, hostId),
      );
    }

    return {
      status:
        result.status === "plist_updated"
          ? "scheduled_when_idle"
          : result.status,
      activeThreadCount,
      plistPath: result.plistPath,
      label: result.label,
      appBundlePath: result.appBundlePath,
    };
  } finally {
    releaseRestart?.();
    state.repairingHosts.delete(hostId);
  }
}

export async function maybeRunPendingMacosLaunchAgentRepair(
  deps: RepairDeps,
  hostId: string,
): Promise<boolean> {
  if (
    !isMacosLaunchAgentRepairPending(deps.db, hostId) ||
    !deps.hub.hasDaemonForHost(hostId)
  )
    return false;

  try {
    const result = await requestMacosLaunchAgentRepair(deps, hostId, "pending");

    return result !== null;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.body.code === "runtime_update_held"
    ) {
      return false;
    }

    clearPendingMacosLaunchAgentRepair(deps.db, hostId);
    deps.logger.error(
      { err: error, hostId },
      "Scheduled macOS LaunchAgent TCC repair failed",
    );
    deps.hub.notifyHost(
      hostId,
      ["macos-permissions-changed"],
      audienceForHost(deps.db, hostId),
    );

    return false;
  }
}
