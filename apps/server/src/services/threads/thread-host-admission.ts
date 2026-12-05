import { eq } from "drizzle-orm";
import {
  getEnvironment,
  getHost,
  getThread,
  listActiveResourceGrants,
  teamMembers,
  LOCAL_OWNER_USER_ID,
  type DbQueryConnection,
  type HostRow,
} from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { canAccessResource } from "../authz/policy.js";
import { readPrimaryHostIdFromDataDir } from "../hosts/primary-host-id.js";

type Config = Pick<AppDeps["config"], "dataDir">;

type VerifiedIsolation = (
  hostId: string,
) => "full" | "sandboxed" | "dedicated-user" | "vm" | null;

function hasMachineUse(db: DbQueryConnection, host: HostRow, userId: string) {
  const member = db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId))
    .get();

  if (!member) return false;

  const resource = {
    kind: "host",
    id: host.id,
    ownerUserId: host.ownerUserId,
  } as const;

  return canAccessResource({
    resource,
    principal: member,
    action: "use",
    membershipGeneration: member.membershipGeneration,
    grants: [
      ...listActiveResourceGrants(db, {
        resourceKind: resource.kind,
        resourceId: host.id,
        subjectType: "user",
        subjectId: userId,
        membershipGeneration: member.membershipGeneration,
      }),
      ...listActiveResourceGrants(db, {
        resourceKind: resource.kind,
        resourceId: host.id,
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
  verifiedIsolation?: VerifiedIsolation,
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
    const isolation = verifiedIsolation?.(host.id);

    if (
      (isolation !== "sandboxed" &&
        isolation !== "dedicated-user" &&
        isolation !== "vm") ||
      !hasMachineUse(db, host, userId)
    )
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "Shared execution requires machine use permission and verified isolation",
      );

    return;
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

export function assertHostAllowsExecutionForUser(
  deps: {
    db: DbQueryConnection;
    config: Config;
    verifiedHostIsolation?: VerifiedIsolation;
  },
  args: { hostId: string; ownerUserId: string },
): void {
  const host = getHost(deps.db, args.hostId);

  if (!host) throw new ApiError(404, "host_not_found", "Host not found");
  checkExecution(
    deps.db,
    host,
    args.ownerUserId,
    deps.config,
    deps.verifiedHostIsolation,
  );
}

export function assertThreadHostAcceptsWork(
  db: DbQueryConnection,
  thread: Pick<Thread, "environmentId"> & { id?: string; ownerUserId?: string },
  config?: Config,
  verifiedIsolation?: VerifiedIsolation,
): void {
  if (thread.environmentId === null) return;
  const environment = getEnvironment(db, thread.environmentId);

  if (!environment) return;
  const host = getHost(db, environment.hostId);

  if (!host) throw new ApiError(404, "host_not_found", "Host not found");

  const userId =
    thread.ownerUserId ??
    (thread.id ? getThread(db, thread.id)?.ownerUserId : undefined);

  checkExecution(db, host, userId, config, verifiedIsolation);
}
