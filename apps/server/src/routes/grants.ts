import {
  appendAuditEvent,
  createResourceGrant,
  getResourceGrant,
  getTeamMember,
  listAuditEvents,
  listResourceGrants,
  LOCAL_OWNER_USER_ID,
  revokeResourceGrant,
  updateResourceGrantPermission,
  type DbTransaction,
  type ResourceGrantRow,
} from "@omnyo/db";
import {
  grantSummarySchema,
  publicApiRoutes,
  resourceGrantAuditDetailSchema,
  sharedResourceKindSchema,
  typedRoutes,
  type PublicApiSchema,
  type ResourceVisibilityResponse,
  type ResourceGrantAuditDetail,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  assertNotMachineGate,
  assertNotThreadCaller,
  getRequestAuthSource,
  getRequestPrincipal,
  type RequestPrincipal,
  type GateAuthHeaderReader,
} from "../request-context.js";
import {
  resolveResource,
  resourceAccessAllowed,
  type ResourceKind,
} from "../services/authz/index.js";
import type { AppDeps } from "../types.js";
import { ALL_USERS_AUDIENCE } from "../ws/audience.js";

type GrantDeps = Pick<AppDeps, "db" | "hub">;

type Resource = { kind: ResourceKind; id: string };

type ResourceParameters = { kind: string; id: string };

type CallerContext = Parameters<typeof getRequestPrincipal>[0] &
  GateAuthHeaderReader;

function resourceFromParameters(params: ResourceParameters): Resource {
  const kind = sharedResourceKindSchema.safeParse(params.kind);

  if (!kind.success)
    throw new ApiError(400, "invalid_request", "Unsupported resource kind");

  return { kind: kind.data, id: params.id };
}

function assertActivePrincipal(
  deps: GrantDeps,
  principal: RequestPrincipal,
): void {
  const member = getTeamMember(deps.db, principal.userId);

  if (
    !(principal.userId === LOCAL_OWNER_USER_ID && principal.role === "owner") &&
    (!member || member.role !== principal.role)
  )
    throw new ApiError(403, "forbidden", "Active team membership required");
}

function humanPrincipal(
  context: CallerContext,
  deps: GrantDeps,
  action: string,
  params: ResourceParameters,
): RequestPrincipal {
  const principal = getRequestPrincipal(context);

  try {
    assertNotMachineGate(context, "manage resource sharing");
    assertNotThreadCaller(context, "manage resource sharing");

    if (getRequestAuthSource(context) === "daemon-run")
      throw new ApiError(
        403,
        "forbidden",
        "Run credentials cannot manage resource sharing",
      );
    assertActivePrincipal(deps, principal);

    return principal;
  } catch (error) {
    const kind = sharedResourceKindSchema.safeParse(params.kind);

    if (kind.success && error instanceof ApiError)
      audit(
        deps.db,
        principal,
        { kind: kind.data, id: params.id },
        action,
        "deny",
      );
    throw error;
  }
}

function audit(
  db: GrantDeps["db"] | DbTransaction,
  principal: RequestPrincipal,
  resource: Resource,
  action: string,
  outcome: "allow" | "deny" = "allow",
  detail?: ResourceGrantAuditDetail,
): void {
  appendAuditEvent(db, {
    actorUserId: principal.userId,
    actorRole: principal.role,
    resourceKind: resource.kind,
    resourceId: resource.id,
    action,
    outcome,
    ...(detail === undefined
      ? {}
      : {
          detailJson: JSON.stringify(
            resourceGrantAuditDetailSchema.parse(detail),
          ),
        }),
  });
}

function requireResourceOwner(
  deps: GrantDeps,
  principal: RequestPrincipal,
  resource: Resource,
): void {
  const resolved = resolveResource(deps.db, {
    ...resource,
    principal,
    action: "view",
  });

  if (!resolved || resolved.ownerUserId !== principal.userId) {
    throw new ApiError(
      403,
      "forbidden",
      "Only the resource owner can manage sharing",
    );
  }
}

function assertGrantPermission(
  resource: Resource,
  permission: ResourceGrantRow["permission"],
): void {
  if (resource.kind === "thread" && permission === "use")
    throw new ApiError(
      400,
      "invalid_request",
      "Chats support viewer, commenter and editor access only",
    );
}

function decodeAuditDetail(
  action: string,
  detailJson: string,
): ResourceGrantAuditDetail | null {
  if (
    ![
      "sharing.grant",
      "sharing.update",
      "sharing.revoke",
      "sharing.visibility",
    ].includes(action)
  )
    return null;
  let detail: unknown;

  try {
    detail = JSON.parse(detailJson);
  } catch {
    return null;
  }

  const parsed = resourceGrantAuditDetailSchema.safeParse(detail);

  return parsed.success ? parsed.data : null;
}

function assertSubject(
  deps: GrantDeps,
  grant: Pick<
    ResourceGrantRow,
    "subjectType" | "subjectId" | "membershipGeneration"
  >,
): void {
  if (grant.subjectType === "workspace") {
    if (grant.subjectId !== "default" || grant.membershipGeneration !== 0)
      throw new ApiError(400, "invalid_request", "Invalid workspace grant");

    return;
  }

  const member = getTeamMember(deps.db, grant.subjectId);

  const generation =
    member?.membershipGeneration ??
    (grant.subjectId === LOCAL_OWNER_USER_ID ? 0 : null);

  if (generation === null)
    throw new ApiError(
      409,
      "membership_changed",
      "The recipient is no longer an active team member",
    );

  if (generation !== grant.membershipGeneration)
    throw new ApiError(
      409,
      "membership_changed",
      "The recipient's membership changed; refresh the team",
    );
}

function activeGrants(deps: GrantDeps, resource: Resource): ResourceGrantRow[] {
  return listResourceGrants(deps.db, {
    resourceKind: resource.kind,
    resourceId: resource.id,
  }).filter(
    (grant) =>
      grant.subjectType === "workspace" ||
      (getTeamMember(deps.db, grant.subjectId)?.membershipGeneration ??
        (grant.subjectId === LOCAL_OWNER_USER_ID ? 0 : null)) ===
        grant.membershipGeneration,
  );
}

function visibility(
  deps: GrantDeps,
  resource: Resource,
  principal: RequestPrincipal,
  canManage: boolean,
): ResourceVisibilityResponse {
  const grants = activeGrants(deps, resource);

  return {
    visibility: grants.some((grant) => grant.subjectType === "workspace")
      ? "workspace"
      : grants.length
        ? "restricted"
        : "private",
    canManage,
    effectivePermission: canManage
      ? "owner"
      : ((["edit", "comment", "view", "use"] as const).find((action) =>
          resourceAccessAllowed(deps.db, { ...resource, principal, action }),
        ) ?? null),
  };
}

function audited<T>(
  deps: GrantDeps,
  principal: RequestPrincipal,
  resource: Resource,
  action: string,
  work: (
    tx: DbTransaction,
    changed: (
      grant: ResourceGrantRow,
      operation: ResourceGrantAuditDetail["grants"][number]["operation"],
    ) => void,
  ) => T,
): T {
  try {
    return deps.db.transaction((tx) => {
      assertActivePrincipal(deps, principal);
      const grants: ResourceGrantAuditDetail["grants"] = [];

      const result = work(tx, (grant, operation) => {
        grants.push({
          grantId: grant.id,
          subjectType: grant.subjectType,
          subjectId: grant.subjectId,
          membershipGeneration: grant.membershipGeneration,
          permission: grant.permission,
          operation,
        });
      });

      audit(
        tx,
        principal,
        resource,
        action,
        "allow",
        grants.length ? { grants } : undefined,
      );

      return result;
    });
  } catch (error) {
    if (error instanceof ApiError && error.status < 500)
      audit(deps.db, principal, resource, action, "deny");
    throw error;
  }
}

function changed(deps: GrantDeps, resource: Resource): void {
  deps.hub.evictResourceSubscribers(resource.kind, resource.id);
  deps.hub.notifySystem(["team-changed"], ALL_USERS_AUDIENCE);
}

export function registerGrantRoutes(app: Hono, deps: GrantDeps): void {
  const { get, post, patch, put, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.sharing;

  get(routes.grants, (context) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.list",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());

    const grants = audited(deps, principal, resource, "sharing.list", () => {
      requireResourceOwner(deps, principal, resource);

      return activeGrants(deps, resource).map((grant) =>
        grantSummarySchema.parse(grant),
      );
    });

    return context.json({ grants });
  });
  get(routes.audit, (context, query) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.audit",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());

    const events = audited(deps, principal, resource, "sharing.audit", () => {
      requireResourceOwner(deps, principal, resource);

      return listAuditEvents(deps.db, {
        resourceKind: resource.kind,
        resourceId: resource.id,
        ...query,
      }).map(({ detailJson, ...event }) => ({
        ...event,
        detail: decodeAuditDetail(event.action, detailJson),
      }));
    });

    return context.json({ events });
  });
  get(routes.visibility, (context) => {
    const principal = getRequestPrincipal(context);
    const resource = resourceFromParameters(context.req.param());

    const result = audited(
      deps,
      principal,
      resource,
      "sharing.visibility.read",
      () => {
        if (
          !resourceAccessAllowed(deps.db, {
            ...resource,
            principal,
            action: "view",
          })
        )
          throw new ApiError(403, "forbidden", "Resource access denied");

        const owner =
          resolveResource(deps.db, { ...resource, principal, action: "view" })
            ?.ownerUserId === principal.userId;

        return visibility(deps, resource, principal, owner);
      },
    );

    return context.json(result);
  });
  post(routes.createGrant, (context, payload) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.grant",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());

    const membershipGeneration =
      payload.subjectType === "user" ? payload.expectedMembershipGeneration : 0;

    const subject = {
      subjectType: payload.subjectType,
      subjectId: payload.subjectId,
      membershipGeneration,
    };

    const grant = audited(
      deps,
      principal,
      resource,
      "sharing.grant",
      (tx, recordChange) => {
        requireResourceOwner(deps, principal, resource);
        assertGrantPermission(resource, payload.permission);
        assertSubject(deps, subject);

        const existing = listResourceGrants(tx, {
          resourceKind: resource.kind,
          resourceId: resource.id,
        }).find(
          (row) =>
            row.subjectType === subject.subjectType &&
            row.subjectId === subject.subjectId &&
            row.membershipGeneration === membershipGeneration,
        );

        const saved = existing
          ? updateResourceGrantPermission(tx, {
              id: existing.id,
              membershipGeneration,
              permission: payload.permission,
            })
          : createResourceGrant(tx, {
              resourceKind: resource.kind,
              resourceId: resource.id,
              ...subject,
              permission: payload.permission,
              grantedByUserId: principal.userId,
            });

        if (!saved)
          throw new ApiError(
            409,
            "grant_changed",
            "Grant changed; refresh sharing",
          );

        recordChange(saved, existing ? "updated" : "granted");

        return saved;
      },
    );

    changed(deps, resource);

    return context.json({ grant: grantSummarySchema.parse(grant) });
  });
  patch(routes.updateGrant, (context, payload) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.update",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());

    const grant = audited(
      deps,
      principal,
      resource,
      "sharing.update",
      (tx, recordChange) => {
        requireResourceOwner(deps, principal, resource);
        const existing = getResourceGrant(tx, context.req.param("grantId"));

        if (
          !existing ||
          existing.resourceKind !== resource.kind ||
          existing.resourceId !== resource.id ||
          existing.revokedAt !== null
        )
          throw new ApiError(404, "not_found", "Grant not found");

        if (
          existing.membershipGeneration !== payload.expectedMembershipGeneration
        )
          throw new ApiError(
            409,
            "membership_changed",
            "Grant membership changed",
          );
        assertGrantPermission(resource, payload.permission);
        assertSubject(deps, existing);

        const saved = updateResourceGrantPermission(tx, {
          id: existing.id,
          membershipGeneration: existing.membershipGeneration,
          permission: payload.permission,
        });

        if (!saved)
          throw new ApiError(
            409,
            "grant_changed",
            "Grant changed; refresh sharing",
          );

        recordChange(saved, "updated");

        return saved;
      },
    );

    changed(deps, resource);

    return context.json({ grant: grantSummarySchema.parse(grant) });
  });
  del(routes.revokeGrant, (context, payload) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.revoke",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());
    audited(deps, principal, resource, "sharing.revoke", (tx, recordChange) => {
      requireResourceOwner(deps, principal, resource);
      const existing = getResourceGrant(tx, context.req.param("grantId"));

      if (
        !existing ||
        existing.resourceKind !== resource.kind ||
        existing.resourceId !== resource.id
      )
        throw new ApiError(404, "not_found", "Grant not found");

      if (
        existing.membershipGeneration !== payload.expectedMembershipGeneration
      )
        throw new ApiError(
          409,
          "membership_changed",
          "Grant membership changed",
        );

      if (
        revokeResourceGrant(tx, {
          id: existing.id,
          membershipGeneration: existing.membershipGeneration,
        })
      )
        recordChange(existing, "revoked");
    });
    changed(deps, resource);

    return context.json({ ok: true as const });
  });
  put(routes.updateVisibility, (context, payload) => {
    const principal = humanPrincipal(
      context,
      deps,
      "sharing.visibility",
      context.req.param(),
    );

    const resource = resourceFromParameters(context.req.param());
    audited(
      deps,
      principal,
      resource,
      "sharing.visibility",
      (tx, recordChange) => {
        requireResourceOwner(deps, principal, resource);

        if (payload.visibility === "workspace")
          assertGrantPermission(resource, payload.permission);

        const grants = listResourceGrants(tx, {
          resourceKind: resource.kind,
          resourceId: resource.id,
        });

        for (const grant of grants) {
          if (
            payload.visibility === "private" ||
            grant.subjectType === "workspace"
          )
            if (
              revokeResourceGrant(tx, {
                id: grant.id,
                membershipGeneration: grant.membershipGeneration,
              })
            )
              recordChange(grant, "revoked");
        }

        if (payload.visibility === "workspace") {
          const grant = createResourceGrant(tx, {
            resourceKind: resource.kind,
            resourceId: resource.id,
            subjectType: "workspace",
            subjectId: "default",
            membershipGeneration: 0,
            permission: payload.permission,
            grantedByUserId: principal.userId,
          });

          recordChange(grant, "granted");
        }
      },
    );
    changed(deps, resource);

    return context.json(visibility(deps, resource, principal, true));
  });
}
