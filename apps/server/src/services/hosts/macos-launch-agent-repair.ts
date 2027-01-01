import { and, eq } from "drizzle-orm";
import {
  appSettingsValues,
  listRunningThreads,
  type DbConnection,
} from "@omnyo/db";
import type {
  HostMacosLaunchAgentRepairRequest,
  HostMacosLaunchAgentRepairResponse,
  HostMacosPermissionsResponse,
} from "@omnyo/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type {
  AppDeps,
  ServerAppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { audienceForHost } from "../../ws/audience.js";
import {
  isHostUpdateDraining,
  reserveServiceRestartDrain,
} from "../system/server-update-drain.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { intendedThreadHostId } from "../threads/dispatch-attempt.js";
import { filterRunningThreadsByHost } from "../threads/thread-runtime-display.js";
import { callHostOnlineRpcForWork } from "./online-rpc.js";
import { isServerMachineHost, resolvePrimaryHostId } from "./primary-host.js";

const IDLE_REPAIR_POLL_MS = 5_000;

const DETACHED_RESTART_EXIT_TIMEOUT_MS = 60_000;

const PENDING_COORDINATOR_REPAIR = "macos.pendingCoordinatorRepair";

type RepairDeps = LoggedPendingInteractionWorkSessionDeps &
  Pick<ServerAppDeps, "appUpdate">;

function countBlockers(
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

type Repair =
  | { kind: "queued" }
  | { kind: "draining"; release: () => void }
  | {
      kind: "restarting";
      release: () => void;
      session: string | null;
      deadline: ReturnType<typeof setTimeout>;
    };

interface Repairs {
  hosts: Map<string, Repair>;
  inFlight: Set<string>;
  poll?: ReturnType<typeof setInterval>;
}

const repairs = new WeakMap<DbConnection, Repairs>();

function stateFor(db: DbConnection): Repairs {
  let state = repairs.get(db);

  if (!state) {
    state = { hosts: new Map(), inFlight: new Set() };
    repairs.set(db, state);
  }

  return state;
}

function notify(deps: RepairDeps, hostId: string) {
  deps.hub.notifyHost(
    hostId,
    ["macos-permissions-changed"],
    audienceForHost(deps.db, hostId),
  );
}

export function isMacosLaunchAgentRepairPending(
  db: DbConnection,
  hostId: string,
) {
  const repair = repairs.get(db)?.hosts.get(hostId);

  return repair !== undefined && repair.kind !== "restarting";
}

export function getMacosLaunchAgentRepairStatus(
  deps: RepairDeps,
  hostId: string,
): HostMacosPermissionsResponse["launchAgentRepair"] {
  const pendingWhenIdle = isMacosLaunchAgentRepairPending(deps.db, hostId);

  return {
    activeThreadCount: countBlockers(deps, hostId),
    pendingWhenIdle,
    ...(pendingWhenIdle && {
      queue: {
        scope: isServerMachineHost(deps, hostId) ? "coordinator" : "machine",
        paused: repairs.get(deps.db)?.hosts.get(hostId)?.kind === "draining",
      },
    }),
  };
}

function forgetRequest(db: DbConnection, hostId: string) {
  db.delete(appSettingsValues)
    .where(
      and(
        eq(appSettingsValues.key, PENDING_COORDINATOR_REPAIR),
        eq(appSettingsValues.value, hostId),
      ),
    )
    .run();
}

function release(repair: Repair) {
  if (repair.kind === "restarting") clearTimeout(repair.deadline);

  if (repair.kind !== "queued") repair.release();
}

export function clearPendingMacosLaunchAgentRepair(
  db: DbConnection,
  hostId: string,
): void {
  const state = stateFor(db);
  const repair = state.hosts.get(hostId);

  if (!repair) return;

  if (repair.kind !== "restarting") forgetRequest(db, hostId);
  state.hosts.delete(hostId);
  release(repair);

  if (!state.hosts.size) {
    clearInterval(state.poll);
    delete state.poll;
  }
}

function resumeQueuedTurns(deps: RepairDeps) {
  requestQueuedMessageDispatch(deps, {
    kind: "idle-recovery",
    now: Date.now(),
  });
}

function finish(deps: RepairDeps, hostId: string) {
  const held = repairs.get(deps.db)?.hosts.get(hostId);
  clearPendingMacosLaunchAgentRepair(deps.db, hostId);

  if (held && held.kind !== "queued") resumeQueuedTurns(deps);
  notify(deps, hostId);
}

export function stopMacosLaunchAgentRepairs(db: DbConnection) {
  const state = repairs.get(db);

  if (!state) return;
  clearInterval(state.poll);

  for (const repair of state.hosts.values()) release(repair);
  state.hosts.clear();
  repairs.delete(db);
}

function watch(deps: RepairDeps, hostId: string, repair: Repair) {
  const state = stateFor(deps.db);
  state.hosts.set(hostId, repair);

  if (!state.poll) {
    state.poll = setInterval(() => {
      for (const id of state.hosts.keys())
        void maybeRunPendingMacosLaunchAgentRepair(deps, id);
    }, IDLE_REPAIR_POLL_MS);
    state.poll.unref();
  }

  notify(deps, hostId);
}

export function resumeMacosLaunchAgentRepair(deps: RepairDeps): void {
  const request = deps.db
    .select()
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, PENDING_COORDINATOR_REPAIR))
    .get();

  if (
    request &&
    request.value === resolvePrimaryHostId(deps) &&
    !stateFor(deps.db).hosts.has(request.value)
  )
    watch(deps, request.value, { kind: "queued" });
}

export function scheduleMacosLaunchAgentRepairWhenIdle(
  deps: RepairDeps,
  hostId: string,
): void {
  if (stateFor(deps.db).hosts.has(hostId)) return;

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

  watch(deps, hostId, { kind: "queued" });
}

export async function requestMacosLaunchAgentRepair(
  deps: RepairDeps,
  hostId: string,
  mode: HostMacosLaunchAgentRepairRequest["mode"] | "pending",
): Promise<HostMacosLaunchAgentRepairResponse | null> {
  const state = stateFor(deps.db);
  const current = state.hosts.get(hostId);

  if (state.inFlight.has(hostId) || current?.kind === "restarting") {
    if (mode === "pending") return null;
    throw new ApiError(
      409,
      "macos_repair_in_progress",
      "This machine is already repairing its background service.",
    );
  }

  if (mode === "cancel") {
    finish(deps, hostId);

    return {
      status: "cancelled",
      launchAgentRepair: getMacosLaunchAgentRepairStatus(deps, hostId),
    };
  }

  const coordinator = isServerMachineHost(deps, hostId);

  if (mode === "drain") {
    if (!current)
      throw new ApiError(
        409,
        "macos_repair_not_pending",
        "The service restart is no longer queued.",
      );

    if (current.kind === "queued") {
      if (
        !deps.hub.hasDaemonForHost(hostId) ||
        isHostUpdateDraining(deps, hostId)
      )
        return null;

      const release = reserveServiceRestartDrain(
        deps.db,
        coordinator ? null : hostId,
      );

      watch(deps, hostId, { kind: "draining", release });
    }

    return {
      status: "draining",
      launchAgentRepair: getMacosLaunchAgentRepairStatus(deps, hostId),
    };
  }

  if (mode === "pending" && (!current || countBlockers(deps, hostId) > 0))
    return null;
  state.inFlight.add(hostId);
  let releaseRestart: (() => void) | undefined;
  let releaseHandoff: (() => void) | undefined;

  try {
    const reservation = coordinator
      ? await deps.appUpdate.tryReserveServiceRestart()
      : null;

    if (reservation?.kind === "reserved") releaseRestart = reservation.release;

    if (
      reservation?.kind === "restarting" ||
      (reservation?.kind === "updating" && mode === "now")
    )
      return null;

    if (repairs.get(deps.db) !== state || state.hosts.get(hostId) !== current)
      return null;
    const activeThreadCount = countBlockers(deps, hostId);

    const restart =
      mode === "now" ||
      (activeThreadCount === 0 && reservation?.kind !== "updating");

    if (mode === "pending" && !restart) return null;

    if (!restart) {
      releaseRestart?.();
      releaseRestart = undefined;
    } else if (current?.kind !== "draining") {
      if (isHostUpdateDraining(deps, hostId)) return null;
      releaseHandoff = reserveServiceRestartDrain(
        deps.db,
        coordinator ? null : hostId,
      );
    }

    const session = deps.hub.getDaemonSessionIdForHost(hostId);

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "host.macos_permissions.repair_launch_agent", restart },
    });

    if (repairs.get(deps.db) !== state) return null;

    if (result.status === "restarting") {
      if (current) forgetRequest(deps.db, hostId);
      const releaseReservation = releaseRestart;

      const releaseTurns =
        current?.kind === "draining" ? current.release : releaseHandoff;

      const deadline = setTimeout(
        () => finish(deps, hostId),
        DETACHED_RESTART_EXIT_TIMEOUT_MS,
      );

      deadline.unref();
      watch(deps, hostId, {
        kind: "restarting",
        session,
        deadline,
        release: () => {
          releaseReservation?.();
          releaseTurns?.();
        },
      });
      releaseRestart = undefined;
      releaseHandoff = undefined;
    } else if (result.status === "plist_updated") {
      scheduleMacosLaunchAgentRepairWhenIdle(deps, hostId);
    } else finish(deps, hostId);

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
    state.inFlight.delete(hostId);

    if (releaseHandoff) {
      releaseHandoff();

      if (repairs.get(deps.db) === state) resumeQueuedTurns(deps);
    }
  }
}

export async function maybeRunPendingMacosLaunchAgentRepair(
  deps: RepairDeps,
  hostId: string,
): Promise<boolean> {
  const state = repairs.get(deps.db);
  const repair = state?.hosts.get(hostId);

  if (!state || !repair || state.inFlight.has(hostId)) return false;
  const session = deps.hub.getDaemonSessionIdForHost(hostId);

  if (repair.kind === "restarting") {
    if (session && session !== repair.session) finish(deps, hostId);

    return false;
  }

  if (!session) {
    if (repair.kind === "draining") finish(deps, hostId);

    return false;
  }

  try {
    return (
      (await requestMacosLaunchAgentRepair(deps, hostId, "pending")) !== null
    );
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "runtime_update_held")
      return false;

    if (state.hosts.get(hostId) === repair) finish(deps, hostId);
    deps.logger.error(
      { err: error, hostId },
      "Scheduled macOS LaunchAgent TCC repair failed",
    );

    return false;
  }
}
