import {
  isPrivateBotThread,
  isPrivateEnvironment,
  getEnvironment,
  getHost,
  getNonDestroyedHost,
  getProject,
  getSessionById,
  getThread,
  listPublicHosts,
  type HostDaemonSessionRow,
} from "@omnyo/db";
import type { EnvironmentRow, HostRow } from "@omnyo/db";
import { PERSONAL_PROJECT_ID, type Host, type HostType } from "@omnyo/domain";
import type { DbConnection } from "@omnyo/db";
import type { NotificationHub } from "../../ws/hub.js";
import { ApiError } from "../../errors.js";
import { assertMemberPlacement } from "../environments/repository-placement.js";
import {
  resourceAccessAllowed,
  type EntityAccess,
  type ResourceKind,
} from "../authz/index.js";
import {
  destroyedHostUnavailableDetails,
  destroyedThreadEnvironmentDetails,
  inactiveHostUnavailableDetails,
  throwEnvironmentNotReady,
  throwHostUnavailable,
  throwProjectUnavailable,
  throwThreadEnvironmentUnavailable,
  threadEnvironmentUnavailableDetails,
} from "./lifecycle-api-errors.js";

type ProjectRow = NonNullable<ReturnType<typeof getProject>>;

type ThreadRow = NonNullable<ReturnType<typeof getThread>>;

type StandardProject = ProjectRow & { kind: "standard" };

function matchesAccess(
  db: DbConnection,
  access: EntityAccess | undefined,
  kind: ResourceKind,
  id: string,
  ownerUserId: string,
): boolean {
  if (access === undefined) return true;

  if (typeof access === "string") return access === ownerUserId;

  return resourceAccessAllowed(db, { ...access, kind, id });
}

type HostLookupHub = Pick<
  NotificationHub,
  | "getDaemonSessionIdForHost"
  | "getDaemonSessionRuntimeVersion"
  | "getDaemonPlatformForHost"
> &
  Partial<Pick<NotificationHub, "supportsManagedFiles">>;

interface HostLookupDeps {
  db: DbConnection;
  hub: HostLookupHub;
}

interface ThreadEnvironmentLookupResult {
  environment: EnvironmentRow;
  thread: ThreadRow;
}

export function findHostDataDir(
  deps: HostLookupDeps,
  hostId: string,
): string | null {
  return getOpenDaemonSessionForHost(deps, hostId)?.dataDir ?? null;
}

function getOpenDaemonSessionForHost(
  deps: HostLookupDeps,
  hostId: string,
): HostDaemonSessionRow | null {
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  if (!sessionId) {
    return null;
  }

  const session = getSessionById(deps.db, { sessionId });

  if (!session || session.hostId !== hostId || session.status !== "active") {
    return null;
  }

  return session;
}

export function isHostConnected(deps: HostLookupDeps, hostId: string): boolean {
  return getOpenDaemonSessionForHost(deps, hostId) !== null;
}

export function toHostWithStatus(deps: HostLookupDeps, row: HostRow): Host {
  const session = getOpenDaemonSessionForHost(deps, row.id);

  if (session === null) return toHostRecord(row, "disconnected", null);

  const host = toHostRecord(
    row,
    "connected",
    deps.hub.getDaemonSessionRuntimeVersion(session.id),
  );

  const platform = deps.hub.getDaemonPlatformForHost(row.id);

  if (
    platform === "darwin" &&
    process.platform === "darwin" &&
    process.env.OMNYO_DISABLE_LAN !== "1" &&
    deps.hub.supportsManagedFiles?.(session.id)
  )
    return { ...host, platform, managedFiles: true };

  return platform && platform !== "unknown" ? { ...host, platform } : host;
}

export function toHostRecord(
  row: HostRow,
  status: Host["status"],
  runtimeVersion: string | null,
): Host {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status,
    machineProviderId: row.machineProviderId,
    platform: row.platform ?? undefined,
    lifecycle: {
      phase: row.phase,
      suspendedAt: row.suspendedAt,
      message: row.statusMessage,
      pendingLog: row.pendingLog,
      teardown:
        row.teardownStatus === null
          ? null
          : {
              status: row.teardownStatus,
              attempt: row.teardownAttempt,
            },
    },
    maxPermissionMode: row.maxPermissionMode,
    availability: row.availability,
    executionEnabled: row.executionEnabled !== 0,
    lastSeenAt: row.lastSeenAt,
    lastRejectedProtocolVersion: row.lastRejectedProtocolVersion,
    runtimeVersion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function throwHostNotFound(): never {
  throw new ApiError(404, "host_not_found", "Host not found");
}

function isStandardProject(project: ProjectRow): project is StandardProject {
  return project.kind === "standard";
}

export function listPublicHostsWithStatus(
  deps: HostLookupDeps,
  options?: {
    includeCreating?: boolean;
    ownerUserId?: string;
    type?: HostType;
  },
): Host[] {
  return listPublicHosts(deps.db, options).map((row) =>
    toHostWithStatus(deps, row),
  );
}

export function requireNonDestroyedHostWithStatus(
  deps: HostLookupDeps,
  hostId: string,
  ownerUserId?: EntityAccess,
): Host {
  const host = getHost(deps.db, hostId);

  if (
    !host ||
    !matchesAccess(deps.db, ownerUserId, "host", hostId, host.ownerUserId)
  ) {
    throwHostNotFound();
  }

  if (host.destroyedAt !== null) {
    throwHostUnavailable(
      404,
      "Host is unavailable",
      destroyedHostUnavailableDetails(host.destroyedAt),
    );
  }

  return toHostWithStatus(deps, host);
}

export function getNonDestroyedHostWithStatus(
  deps: HostLookupDeps,
  hostId: string,
  ownerUserId?: EntityAccess,
): Host | null {
  const host = getNonDestroyedHost(deps.db, hostId);

  if (
    !host ||
    !matchesAccess(deps.db, ownerUserId, "host", hostId, host.ownerUserId)
  ) {
    return null;
  }

  return toHostWithStatus(deps, host);
}

export function requireConnectedHostSession(
  deps: HostLookupDeps,
  hostId: string,
  ownerUserId?: EntityAccess,
) {
  const host = getHost(deps.db, hostId);

  if (
    !host ||
    !matchesAccess(deps.db, ownerUserId, "host", hostId, host.ownerUserId)
  ) {
    throwHostNotFound();
  }

  if (host.destroyedAt !== null) {
    throwHostUnavailable(
      404,
      "Host is unavailable",
      destroyedHostUnavailableDetails(host.destroyedAt),
    );
  }

  const session = getOpenDaemonSessionForHost(deps, hostId);

  const details = inactiveHostUnavailableDetails(
    session ? "connected" : "disconnected",
    host,
  );

  if (details.reason === "suspended") {
    throwHostUnavailable(502, "Host is suspended", details);
  }

  if (!session) {
    throwHostUnavailable(502, "Host is not connected", details);
  }

  return session;
}

export function requireProject(
  db: DbConnection,
  projectId: string,
  ownerUserId?: EntityAccess,
): ProjectRow {
  const project = getProject(db, projectId);

  if (
    !project ||
    (project.id !== PERSONAL_PROJECT_ID &&
      !matchesAccess(
        db,
        ownerUserId,
        "project",
        projectId,
        project.ownerUserId,
      ))
  ) {
    throw new ApiError(404, "project_not_found", "Project not found");
  }

  return project;
}

export function requirePublicProject(
  db: DbConnection,
  projectId: string,
  ownerUserId?: EntityAccess,
): ProjectRow {
  const project = requireProject(db, projectId, ownerUserId);

  if (project.deletedAt !== null) {
    throwProjectUnavailable({
      reason: "pending_deletion",
      deletedAt: project.deletedAt,
    });
  }

  return project;
}

export function requirePublicStandardProject(
  db: DbConnection,
  projectId: string,
  ownerUserId?: EntityAccess,
): StandardProject {
  const project = requirePublicProject(db, projectId, ownerUserId);

  if (!isStandardProject(project)) {
    throw new ApiError(404, "project_not_found", "Project not found");
  }

  return project;
}

function requireThread(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadRow {
  const thread = getThread(db, threadId);

  if (
    !thread ||
    (ownerUserId !== undefined && isPrivateBotThread(db, threadId)) ||
    !matchesAccess(db, ownerUserId, "thread", threadId, thread.ownerUserId)
  ) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }

  return thread;
}

export function requirePublicThread(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadRow {
  const thread = requireThread(db, threadId, ownerUserId);
  const project = getProject(db, thread.projectId);

  if (thread.deletedAt !== null || project?.deletedAt !== null) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }

  return thread;
}

export function requireEnvironment(
  db: DbConnection,
  environmentId: string,
  ownerUserId?: EntityAccess,
): EnvironmentRow {
  const environment = getEnvironment(db, environmentId);

  if (!environment || isPrivateEnvironment(environmentId)) {
    throw new ApiError(404, "environment_not_found", "Environment not found");
  }

  if (ownerUserId !== undefined && typeof ownerUserId !== "string") {
    if (
      !resourceAccessAllowed(db, {
        ...ownerUserId,
        kind: "environment",
        id: environmentId,
      })
    ) {
      throw new ApiError(404, "environment_not_found", "Environment not found");
    }
  } else if (ownerUserId !== undefined) {
    const host = getHost(db, environment.hostId);

    const project =
      environment.projectId === PERSONAL_PROJECT_ID
        ? null
        : getProject(db, environment.projectId);

    if (
      host?.ownerUserId !== ownerUserId ||
      (environment.projectId !== PERSONAL_PROJECT_ID &&
        project?.ownerUserId !== ownerUserId)
    ) {
      throw new ApiError(404, "environment_not_found", "Environment not found");
    }
  }

  return environment;
}

export function requireReadyEnvironment(
  db: DbConnection,
  environmentId: string,
  ownerUserId?: EntityAccess,
  purpose: "workspace" | "repository-management" = "workspace",
): EnvironmentRow & { path: string; status: "ready" } {
  const environment = requireEnvironment(db, environmentId, ownerUserId);
  assertMemberPlacement(db, environment, purpose);

  if (environment.status !== "ready" || !environment.path) {
    throwEnvironmentNotReady(environment);
  }

  return {
    ...environment,
    path: environment.path,
    status: "ready",
  };
}

function requireEnvironmentForThread(
  db: DbConnection,
  thread: ThreadRow,
  access?: EntityAccess,
): EnvironmentRow {
  if (!thread.environmentId) {
    throwThreadEnvironmentUnavailable(
      threadEnvironmentUnavailableDetails("never_attached", null),
    );
  }

  return requireEnvironment(
    db,
    thread.environmentId,
    typeof access === "object" ? access : undefined,
  );
}

function ensureThreadEnvironmentAvailable(environment: EnvironmentRow): void {
  const unavailableDetails = destroyedThreadEnvironmentDetails(environment);

  if (unavailableDetails) {
    throwThreadEnvironmentUnavailable(unavailableDetails);
  }
}

export function requireThreadEnvironmentAllowingDestroyed(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadEnvironmentLookupResult {
  const thread = requireThread(db, threadId, ownerUserId);

  return {
    thread,
    environment: requireEnvironmentForThread(db, thread, ownerUserId),
  };
}

export function requireThreadEnvironment(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadEnvironmentLookupResult {
  const result = requireThreadEnvironmentAllowingDestroyed(
    db,
    threadId,
    ownerUserId,
  );

  ensureThreadEnvironmentAvailable(result.environment);

  return result;
}

function requirePublicThreadEnvironmentAllowingDestroyed(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadEnvironmentLookupResult {
  const thread = requirePublicThread(db, threadId, ownerUserId);

  return {
    thread,
    environment: requireEnvironmentForThread(db, thread, ownerUserId),
  };
}

export function requirePublicThreadEnvironment(
  db: DbConnection,
  threadId: string,
  ownerUserId?: EntityAccess,
): ThreadEnvironmentLookupResult {
  const result = requirePublicThreadEnvironmentAllowingDestroyed(
    db,
    threadId,
    ownerUserId,
  );

  ensureThreadEnvironmentAvailable(result.environment);

  return result;
}
