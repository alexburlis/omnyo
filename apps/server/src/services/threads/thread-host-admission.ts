import { assertOrdinaryThread } from "./bot-guard.js";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { HostDaemonRpcCommand } from "@omnyo/host-daemon-contract";
import {
  getEnvironment,
  getHost,
  getSessionById,
  getThread,
  isProtectedNativeSession,
  listActiveResourceGrants,
  teamMembers,
  LOCAL_OWNER_USER_ID,
  type DbQueryConnection,
  type EnvironmentRow,
  type HostRow,
} from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { canAccessResource, type ResourceIdentity } from "../authz/policy.js";
import { assertRepositoryWorkspace } from "../environments/repository-placement.js";
import { readPrimaryHostIdFromDataDir } from "../hosts/primary-host-id.js";

type Config = Pick<AppDeps["config"], "dataDir">;

type IsolationMode = "full" | "sandboxed" | "dedicated-user" | "vm";

export interface HostIsolationSource {
  getDaemonSessionIdForHost(hostId: string): string | null;
  getVerifiedDaemonIsolation(sessionId: string): IsolationMode | null;
}

export function verifiedHostSession(
  db: DbQueryConnection,
  hostId: string,
  hub?: HostIsolationSource,
) {
  const sessionId = hub?.getDaemonSessionIdForHost(hostId);

  if (!sessionId) return null;
  const mode = hub?.getVerifiedDaemonIsolation(sessionId);

  if (!mode || mode === "full") return null;
  const session = getSessionById(db, { sessionId });

  if (
    session?.hostId !== hostId ||
    session.status !== "active" ||
    session.leaseExpiresAt <= Date.now()
  )
    return null;

  return { mode, sessionId };
}

function hasUse(
  db: DbQueryConnection,
  resource: ResourceIdentity,
  userId: string,
) {
  const member = db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId))
    .get();

  if (!member) return false;

  return canAccessResource({
    resource,
    principal: member,
    action: "use",
    membershipGeneration: member.membershipGeneration,
    grants: [
      ...listActiveResourceGrants(db, {
        resourceKind: resource.kind,
        resourceId: resource.id,
        subjectType: "user",
        subjectId: userId,
        membershipGeneration: member.membershipGeneration,
      }),
      ...listActiveResourceGrants(db, {
        resourceKind: resource.kind,
        resourceId: resource.id,
        subjectType: "workspace",
        subjectId: "default",
        membershipGeneration: 0,
      }),
    ],
  });
}

function checkExecution(
  db: DbQueryConnection,
  host: HostRow,
  userId: string | undefined,
  config?: Config,
  hub?: HostIsolationSource,
  ownerOnly = false,
) {
  if (host.destroyedAt !== null || host.phase === "destroyed") {
    throw new ApiError(404, "host_not_found", "Host not found");
  }

  if (host.phase === "removing") {
    throw new ApiError(
      409,
      "machine_removing",
      "Machine removal has begun; this thread is read-only",
    );
  }

  if (!userId) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "Execution requires a thread owner",
    );
  }

  if (host.executionEnabled !== 1) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "This host is not enabled for agent execution",
    );
  }

  if (host.ownerUserId !== userId) {
    const isolation = ownerOnly ? null : verifiedHostSession(db, host.id, hub);

    if (
      !isolation ||
      !hasUse(
        db,
        { kind: "host", id: host.id, ownerUserId: host.ownerUserId },
        userId,
      )
    )
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "Shared execution requires machine use permission and verified isolation",
      );

    return isolation;
  }

  if (
    userId !== LOCAL_OWNER_USER_ID &&
    config &&
    readPrimaryHostIdFromDataDir(config) === host.id
  ) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "The server machine only runs owner threads",
    );
  }
}

export function assertSharedSourceUse(
  db: DbQueryConnection,
  environmentId: string,
  userId: string,
) {
  if (
    !hasUse(
      db,
      { kind: "environment", id: environmentId, ownerUserId: null },
      userId,
    )
  )
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "Shared execution requires use permission for the source environment",
    );
}

const sharedWorkspace = z.object({
  kind: z.literal("shared-run-workspace"),
  sourceEnvironmentId: z.string().min(1),
  threadId: z.string().min(1),
  actorUserId: z.string().min(1),
});

export function isSharedRunWorkspace(
  resource: EnvironmentRow["resource"],
): boolean {
  return (
    resource !== null &&
    typeof resource === "object" &&
    !Array.isArray(resource) &&
    resource.kind === "shared-run-workspace"
  );
}

export function sharedSourceEnvironmentId(
  environment: EnvironmentRow,
  threadId: string | undefined,
  actorUserId: string,
) {
  const parsed = sharedWorkspace.safeParse(environment.resource);

  if (!parsed.success) {
    if (isSharedRunWorkspace(environment.resource))
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "Invalid shared workspace binding",
      );

    return environment.id;
  }

  if (
    parsed.data.threadId !== threadId ||
    parsed.data.actorUserId !== actorUserId
  )
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "This workspace belongs to another run",
    );

  return parsed.data.sourceEnvironmentId;
}

export function assertHostAllowsExecutionForUser(
  deps: {
    db: DbQueryConnection;
    config: Config;
    hub?: HostIsolationSource;
  },
  args: { hostId: string; ownerUserId: string; ownerOnly?: boolean },
) {
  const host = getHost(deps.db, args.hostId);

  if (!host) throw new ApiError(404, "host_not_found", "Host not found");

  return checkExecution(
    deps.db,
    host,
    args.ownerUserId,
    deps.config,
    deps.hub,
    args.ownerOnly,
  );
}

export function assertThreadHostAcceptsWork(
  db: DbQueryConnection,
  thread: Pick<Thread, "environmentId"> & { id?: string; ownerUserId?: string },
  config?: Config,
  hub?: HostIsolationSource,
): void {
  if (thread.environmentId === null) return;
  const environment = getEnvironment(db, thread.environmentId);

  if (!environment) return;
  assertRepositoryWorkspace(db, environment.id);
  const host = getHost(db, environment.hostId);

  if (!host) throw new ApiError(404, "host_not_found", "Host not found");

  const userId =
    thread.ownerUserId ??
    (thread.id ? getThread(db, thread.id)?.ownerUserId : undefined);

  const shared = checkExecution(db, host, userId, config, hub);

  if (shared && userId)
    assertSharedSourceUse(
      db,
      sharedSourceEnvironmentId(environment, thread.id, userId),
      userId,
    );
}

export function assertSharedCommandAdmission(
  db: DbQueryConnection,
  hub: HostIsolationSource,
  hostId: string,
  command: HostDaemonRpcCommand,
): void {
  if (
    command.type !== "thread.start" &&
    command.type !== "turn.submit" &&
    command.type !== "thread.rewind.prepare" &&
    command.type !== "shared.run.prepare"
  )
    return;

  const context =
    command.type === "turn.submit"
      ? command.resumeContext.executionContext
      : command.executionContext;

  const threadId =
    command.type === "shared.run.prepare"
      ? command.executionContext.threadId
      : command.threadId;

  const source =
    command.type === "thread.start"
      ? command.fork?.sourceProviderThreadId
      : command.type === "turn.submit"
        ? command.resumeContext.providerThreadId
        : command.type === "thread.rewind.prepare"
          ? command.sourceProviderThreadId
          : undefined;

  const providerId =
    command.type === "turn.submit"
      ? command.resumeContext.providerId
      : command.type === "shared.run.prepare"
        ? undefined
        : command.providerId;

  assertOrdinaryThread(
    db,
    threadId,
    !!source &&
      !!providerId &&
      isProtectedNativeSession(db, providerId, source),
  );
  const thread = getThread(db, threadId);

  const targetId =
    command.type === "shared.run.prepare"
      ? command.executionContext.sourceEnvironmentId
      : command.environmentId;

  if (targetId) assertRepositoryWorkspace(db, targetId);

  if (thread?.environmentId && thread.environmentId !== targetId)
    assertRepositoryWorkspace(db, thread.environmentId);
  const host = getHost(db, hostId);

  if (!context) {
    if (host && thread && host.ownerUserId !== thread.ownerUserId)
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "Shared commands require a verified run context",
      );

    return;
  }

  const environment = thread?.environmentId
    ? getEnvironment(db, thread.environmentId)
    : null;

  if (
    !host ||
    !thread ||
    !environment ||
    environment.hostId !== hostId ||
    context.threadId !== threadId ||
    context.runId !==
      sharedRunId(context.sessionId, threadId, thread.ownerUserId) ||
    context.actorUserId !== thread.ownerUserId ||
    context.expiresAt <= Date.now() ||
    sharedSourceEnvironmentId(environment, threadId, thread.ownerUserId) !==
      context.sourceEnvironmentId ||
    (command.type !== "shared.run.prepare" &&
      command.environmentId !== environment.id)
  )
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "The shared command no longer matches this thread",
    );

  const live = checkExecution(db, host, thread.ownerUserId, undefined, hub);

  if (
    live?.sessionId !== context.sessionId ||
    live.mode !== context.isolationMode
  )
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "The shared command belongs to a different host session",
    );
  assertSharedSourceUse(db, context.sourceEnvironmentId, thread.ownerUserId);
}

export function sharedRunId(
  sessionId: string,
  threadId: string,
  actorUserId: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([sessionId, threadId, actorUserId]))
    .digest("hex");
}
