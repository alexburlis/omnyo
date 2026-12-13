import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  createResourceGrant,
  listTeamMembers,
  resourceGrants,
  revokeResourceGrant,
  type DbConnection,
  type DbTransaction,
} from "@omnyo/db";
import type { Host, HostSharing, HostSharingAudience } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { RequestPrincipal } from "../../request-context.js";
import { recordAuditEvent } from "../authz/index.js";
import {
  verifiedHostSession,
  type HostIsolationSource,
} from "../threads/thread-host-admission.js";

const WORKSPACE_SUBJECT_ID = "default";

interface HostSharingDeps {
  db: DbConnection;
  hub: HostIsolationSource;
}

export function activeUseGrants(
  db: DbConnection | DbTransaction,
  hostIds: readonly string[],
) {
  if (hostIds.length === 0) return [];

  return db
    .select()
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.resourceKind, "host"),
        inArray(resourceGrants.resourceId, [...hostIds]),
        eq(resourceGrants.permission, "use"),
        isNull(resourceGrants.revokedAt),
      ),
    )
    .all();
}

function memberGenerations(
  db: DbConnection | DbTransaction,
): Map<string, number> {
  return new Map(
    listTeamMembers(db as DbConnection).map((member) => [
      member.userId,
      member.membershipGeneration,
    ]),
  );
}

export function withHostsSharing(
  deps: HostSharingDeps,
  hosts: readonly Host[],
): Host[] {
  const shareable = hosts.filter((host) => host.type === "persistent");

  if (shareable.length === 0) return [...hosts];

  const generations = memberGenerations(deps.db);
  const workspaceHostIds = new Set<string>();
  const userIdsByHostId = new Map<string, Set<string>>();

  for (const grant of activeUseGrants(
    deps.db,
    shareable.map((host) => host.id),
  )) {
    if (grant.subjectType === "workspace") {
      if (
        grant.subjectId === WORKSPACE_SUBJECT_ID &&
        grant.membershipGeneration === 0
      )
        workspaceHostIds.add(grant.resourceId);
    } else if (
      generations.get(grant.subjectId) === grant.membershipGeneration
    ) {
      const userIds = userIdsByHostId.get(grant.resourceId) ?? new Set();
      userIds.add(grant.subjectId);
      userIdsByHostId.set(grant.resourceId, userIds);
    }
  }

  return hosts.map((host) => {
    if (host.type !== "persistent") return host;

    const userIds = [...(userIdsByHostId.get(host.id) ?? [])].sort();

    const audience: HostSharingAudience = workspaceHostIds.has(host.id)
      ? "workspace"
      : userIds.length > 0
        ? "restricted"
        : "personal";

    const sharing: HostSharing = {
      sandboxed: verifiedHostSession(deps.db, host.id, deps.hub) !== null,
      audience,
      allowedUserIds: audience === "restricted" ? userIds : [],
    };

    return { ...host, sharing };
  });
}

export function withHostSharing(deps: HostSharingDeps, host: Host): Host {
  return withHostsSharing(deps, [host])[0] ?? host;
}

export function setHostSharing(
  deps: Pick<HostSharingDeps, "db">,
  input: {
    hostId: string;
    hostOwnerUserId: string;
    audience: HostSharingAudience;
    allowedUserIds: readonly string[];
    principal: RequestPrincipal;
  },
): void {
  const generations = memberGenerations(deps.db);

  const targetUserIds =
    input.audience === "restricted"
      ? [...new Set(input.allowedUserIds)].filter(
          (userId) => userId !== input.hostOwnerUserId,
        )
      : [];

  if (input.audience === "restricted") {
    if (targetUserIds.length === 0)
      throw new ApiError(
        400,
        "invalid_request",
        "Choose at least one teammate, or keep this machine private.",
      );

    if (targetUserIds.some((userId) => !generations.has(userId)))
      throw new ApiError(
        400,
        "invalid_request",
        "One of the chosen teammates is no longer on this team.",
      );
  }

  deps.db.transaction((transaction) => {
    const kept = new Set<string>();

    for (const grant of activeUseGrants(transaction, [input.hostId])) {
      const key =
        grant.subjectType === "workspace"
          ? "workspace"
          : `user:${grant.subjectId}`;

      const wanted =
        grant.subjectType === "workspace"
          ? input.audience === "workspace" &&
            grant.subjectId === WORKSPACE_SUBJECT_ID &&
            grant.membershipGeneration === 0
          : targetUserIds.includes(grant.subjectId) &&
            generations.get(grant.subjectId) === grant.membershipGeneration;

      if (wanted && !kept.has(key)) {
        kept.add(key);
      } else {
        revokeResourceGrant(transaction, {
          id: grant.id,
          membershipGeneration: grant.membershipGeneration,
        });
      }
    }

    if (input.audience === "workspace" && !kept.has("workspace"))
      createResourceGrant(transaction, {
        resourceKind: "host",
        resourceId: input.hostId,
        subjectType: "workspace",
        subjectId: WORKSPACE_SUBJECT_ID,
        permission: "use",
        grantedByUserId: input.principal.userId,
        membershipGeneration: 0,
      });

    for (const userId of targetUserIds) {
      if (kept.has(`user:${userId}`)) continue;

      createResourceGrant(transaction, {
        resourceKind: "host",
        resourceId: input.hostId,
        subjectType: "user",
        subjectId: userId,
        permission: "use",
        grantedByUserId: input.principal.userId,
        membershipGeneration: generations.get(userId) ?? 0,
      });
    }
  });

  recordAuditEvent(deps.db, {
    principal: input.principal,
    kind: "host",
    id: input.hostId,
    action: "host.sharing.update",
    outcome: "allow",
  });
}
