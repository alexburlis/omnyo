import { ApiError } from "../../errors.js";
import {
  isRequestPrincipal,
  type RequestPrincipal,
} from "../../request-context.js";

export type ResourceKind = "project" | "thread" | "environment" | "host";

export type ResourceAction = "view" | "comment" | "edit" | "use";

export interface ResourceIdentity {
  kind: ResourceKind;
  id: string;
  ownerUserId: string | null;
}

export interface AccessGrant {
  resourceKind: string;
  resourceId: string;
  subjectType: "user" | "workspace";
  subjectId: string;
  permission: ResourceAction;
  membershipGeneration: number;
  revokedAt: number | null;
}

export interface ResourceAccessInput {
  principal: RequestPrincipal | null | undefined;
  resource: ResourceIdentity;
  action: ResourceAction;
  grants: readonly AccessGrant[];
  membershipGeneration: number | null;
  workspaceId?: string;
}

function permits(permission: ResourceAction, action: ResourceAction): boolean {
  switch (permission) {
    case "view":
      return action === "view";
    case "comment":
      return action === "view" || action === "comment";
    case "edit":
      return action !== "use";
    case "use":
      return action === "use";
  }
}

export function canAccessResource(input: ResourceAccessInput): boolean {
  const { principal, resource } = input;

  if (
    !isRequestPrincipal(principal) ||
    !["view", "comment", "edit", "use"].includes(input.action)
  ) {
    return false;
  }

  if (resource.ownerUserId === principal.userId) {
    return true;
  }

  if (
    input.membershipGeneration === null ||
    !Number.isSafeInteger(input.membershipGeneration) ||
    input.membershipGeneration < 0
  ) {
    return false;
  }

  return input.grants.some(
    (grant) =>
      grant.revokedAt === null &&
      grant.resourceKind === resource.kind &&
      grant.resourceId === resource.id &&
      permits(grant.permission, input.action) &&
      (grant.subjectType === "user"
        ? grant.subjectId === principal.userId &&
          grant.membershipGeneration === input.membershipGeneration
        : grant.subjectType === "workspace" &&
          grant.subjectId === (input.workspaceId ?? "default") &&
          grant.membershipGeneration === 0),
  );
}

export function assertAccess(input: ResourceAccessInput): void {
  if (!canAccessResource(input)) {
    throw new ApiError(403, "forbidden", "Resource access denied");
  }
}
