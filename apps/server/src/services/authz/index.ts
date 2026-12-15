import {
  appendAuditEvent,
  getEnvironment,
  getHost,
  getProject,
  isPrivateBotThread,
  isPrivateEnvironment,
  getTeamMember,
  getThread,
  LOCAL_OWNER_USER_ID,
  listActiveResourceGrants,
  listResourceGrantsForSubject,
  type DbConnection,
} from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { RequestPrincipal } from "../../request-context.js";
import {
  canAccessResource,
  type ResourceAction,
  type ResourceIdentity,
  type ResourceKind,
} from "./policy.js";

export {
  canManageIntegrations,
  canManageMachines,
  canManageMembers,
  canRemoveTeamMember,
  isPrivilegedWorkspaceRole,
  isWorkspaceOwner,
} from "../../request-context.js";

export { assertAccess, canAccessResource } from "./policy.js";

export type {
  AccessGrant,
  ResourceAccessInput,
  ResourceAction,
  ResourceIdentity,
  ResourceKind,
} from "./policy.js";

export interface ResourceAccessRequest {
  principal: RequestPrincipal;
  kind: ResourceKind;
  id: string;
  action: ResourceAction;
}

export type EntityAccess =
  | string
  | Pick<ResourceAccessRequest, "principal" | "action">;

export function resolveResource(
  db: DbConnection,
  input: ResourceAccessRequest,
): ResourceIdentity | null {
  switch (input.kind) {
    case "project": {
      const row = getProject(db, input.id);

      return row
        ? { kind: input.kind, id: input.id, ownerUserId: row.ownerUserId }
        : null;
    }

    case "thread": {
      if (isPrivateBotThread(db, input.id)) return null;
      const row = getThread(db, input.id);

      return row
        ? { kind: input.kind, id: input.id, ownerUserId: row.ownerUserId }
        : null;
    }

    case "host": {
      const row = getHost(db, input.id);

      return row
        ? { kind: input.kind, id: input.id, ownerUserId: row.ownerUserId }
        : null;
    }

    case "environment": {
      if (isPrivateEnvironment(input.id)) return null;
      const row = getEnvironment(db, input.id);

      if (!row) return null;
      const host = getHost(db, row.hostId);
      const project = getProject(db, row.projectId);

      const owned =
        host?.ownerUserId === input.principal.userId &&
        (row.projectId === PERSONAL_PROJECT_ID ||
          project?.ownerUserId === input.principal.userId);

      return {
        kind: input.kind,
        id: input.id,
        ownerUserId: owned ? input.principal.userId : null,
      };
    }
  }
}

function currentMembershipGeneration(
  db: DbConnection,
  principal: RequestPrincipal,
): number | null {
  const member = getTeamMember(db, principal.userId);

  if (member) return member.membershipGeneration;

  return principal.role === "owner" && principal.userId === LOCAL_OWNER_USER_ID
    ? 0
    : null;
}

export function resourceAccessAllowed(
  db: DbConnection,
  input: ResourceAccessRequest,
): boolean {
  const resource = resolveResource(db, input);

  if (!resource) return false;

  if (
    canAccessResource({
      principal: input.principal,
      resource,
      action: input.action,
      grants: [],
      membershipGeneration: null,
    })
  )
    return true;

  const membershipGeneration = currentMembershipGeneration(db, input.principal);

  const grants =
    membershipGeneration === null
      ? []
      : [
          ...listActiveResourceGrants(db, {
            resourceKind: input.kind,
            resourceId: input.id,
            subjectType: "user",
            subjectId: input.principal.userId,
            membershipGeneration,
          }),
          ...listActiveResourceGrants(db, {
            resourceKind: input.kind,
            resourceId: input.id,
            subjectType: "workspace",
            subjectId: "default",
            membershipGeneration: 0,
          }),
        ];

  return canAccessResource({
    principal: input.principal,
    resource,
    action: input.action,
    membershipGeneration,
    grants,
  });
}

export function listGrantedResourceIds(
  db: DbConnection,
  input: Pick<ResourceAccessRequest, "principal" | "kind" | "action">,
): string[] {
  const membershipGeneration = currentMembershipGeneration(db, input.principal);

  if (membershipGeneration === null) return [];

  const grants = [
    ...listResourceGrantsForSubject(db, {
      subjectType: "user",
      subjectId: input.principal.userId,
      membershipGeneration,
      resourceKind: input.kind,
    }),
    ...listResourceGrantsForSubject(db, {
      subjectType: "workspace",
      subjectId: "default",
      membershipGeneration: 0,
      resourceKind: input.kind,
    }),
  ];

  return [
    ...new Set(
      grants
        .filter(
          (grant) =>
            (input.kind !== "thread" ||
              !isPrivateBotThread(db, grant.resourceId)) &&
            (input.kind !== "environment" ||
              !isPrivateEnvironment(grant.resourceId)) &&
            canAccessResource({
              principal: input.principal,
              action: input.action,
              resource: {
                kind: input.kind,
                id: grant.resourceId,
                ownerUserId: null,
              },
              grants: [grant],
              membershipGeneration,
            }),
        )
        .map((grant) => grant.resourceId),
    ),
  ];
}

export function recordAuditEvent(
  db: DbConnection,
  input: {
    principal: RequestPrincipal;
    kind: string;
    id: string;
    action: string;
    outcome: "allow" | "deny" | "error";
  },
): void {
  appendAuditEvent(db, {
    actorUserId: input.principal.userId,
    actorRole: input.principal.role,
    action: input.action,
    resourceKind: input.kind,
    resourceId: input.id,
    outcome: input.outcome,
  });
}

export function assertResourceAccess(
  db: DbConnection,
  input: ResourceAccessRequest,
): void {
  const allowed = resourceAccessAllowed(db, input);
  recordAuditEvent(db, { ...input, outcome: allowed ? "allow" : "deny" });

  if (!allowed) {
    throw new ApiError(403, "forbidden", "Resource access denied");
  }
}
