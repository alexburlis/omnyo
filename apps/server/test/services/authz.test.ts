import {
  createConnection,
  createProject,
  createResourceGrant,
  createThread,
  listAuditEvents,
  migrate,
  noopNotifier,
  revokeResourceGrant,
  upsertHost,
  upsertTeamMember,
} from "@omnyo/db";
import { describe, expect, it } from "vitest";
import {
  assertAccess,
  assertResourceAccess,
  canAccessResource,
  resourceAccessAllowed,
  type AccessGrant,
  type ResourceAccessInput,
  type ResourceAction,
} from "../../src/services/authz/index.js";
import { requirePublicProject } from "../../src/services/lib/entity-lookup.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { audienceForThread, OWNER_AUDIENCE } from "../../src/ws/audience.js";
import {
  onClientSocketMessage,
  onClientSocketOpen,
} from "../../src/ws/client-protocol.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";

const principal = { userId: "member", role: "member" } as const;

const grant: AccessGrant = {
  resourceKind: "project",
  resourceId: "project",
  subjectType: "user",
  subjectId: principal.userId,
  permission: "view",
  membershipGeneration: 3,
  revokedAt: null,
};

function access(
  permission: ResourceAction,
  action: ResourceAction,
): ResourceAccessInput {
  return {
    principal,
    resource: { kind: "project", id: "project", ownerUserId: "other" },
    action,
    grants: [{ ...grant, permission }],
    membershipGeneration: 3,
  };
}

describe("resource authorization policy", () => {
  it.each([
    ["view", [true, false, false, false]],
    ["comment", [true, true, false, false]],
    ["edit", [true, true, true, false]],
    ["use", [false, false, false, true]],
  ] satisfies [ResourceAction, boolean[]][])(
    "separates %s permissions",
    (permission, expected) => {
      const actions: ResourceAction[] = ["view", "comment", "edit", "use"];
      expect(
        actions.map((action) => canAccessResource(access(permission, action))),
      ).toEqual(expected);
    },
  );

  it("keeps resource ownership separate from workspace role", () => {
    for (const role of ["owner", "admin", "member"] as const) {
      const input = {
        ...access("view", "edit"),
        principal: { userId: "member", role },
      };

      expect(canAccessResource(input)).toBe(false);
      expect(
        canAccessResource({
          ...input,
          resource: { ...input.resource, ownerUserId: "member" },
        }),
      ).toBe(true);
    }
  });

  it("rejects missing identities, revoked or foreign grants, and old membership generations", () => {
    const input = access("edit", "edit");

    for (const patch of [
      { principal: null },
      { membershipGeneration: 4 },
      { membershipGeneration: null },
      { grants: [{ ...grant, permission: "edit" as const, revokedAt: 1 }] },
      {
        grants: [
          { ...grant, permission: "edit" as const, resourceId: "other" },
        ],
      },
      {
        grants: [{ ...grant, permission: "edit" as const, subjectId: "other" }],
      },
    ]) {
      expect(canAccessResource({ ...input, ...patch })).toBe(false);
    }

    expect(() => assertAccess({ ...input, principal: undefined })).toThrow(
      "Resource access denied",
    );
    expect(
      Reflect.apply(canAccessResource, undefined, [
        { ...input, principal: { userId: "member", role: "invalid" } },
      ]),
    ).toBe(false);
    expect(
      Reflect.apply(canAccessResource, undefined, [
        {
          ...input,
          grants: [{ ...grant, permission: "edit", subjectType: "invalid" }],
        },
      ]),
    ).toBe(false);
    expect(
      Reflect.apply(canAccessResource, undefined, [
        { ...input, action: "invalid" },
      ]),
    ).toBe(false);
  });

  it("applies workspace grants only to the workspace and active memberships", () => {
    const input = {
      ...access("edit", "edit"),
      grants: [
        {
          ...grant,
          permission: "edit" as const,
          subjectType: "workspace" as const,
          subjectId: "default",
          membershipGeneration: 0,
        },
      ],
    };

    expect(canAccessResource(input)).toBe(true);
    expect(canAccessResource({ ...input, membershipGeneration: null })).toBe(
      false,
    );
    expect(canAccessResource({ ...input, workspaceId: "other" })).toBe(false);
    expect(
      canAccessResource({
        ...input,
        principal: { userId: "local-owner", role: "admin" },
      }),
    ).toBe(false);
  });
});

it("checks current persisted grants without changing ownership-only lookup callers and records minimal audit events", () => {
  const db = createConnection(":memory:");
  migrate(db);

  try {
    upsertTeamMember(db, {
      ...principal,
      displayName: "Member",
      handle: "member",
      membershipGeneration: 3,
    });
    const host = upsertHost(db, noopNotifier, { name: "Host" });

    const { project } = createProject(db, noopNotifier, {
      name: "Project",
      source: { type: "local_path", hostId: host.id, path: "/project" },
    });

    const created = createResourceGrant(db, {
      ...grant,
      resourceId: project.id,
      grantedByUserId: "local-owner",
    });

    expect(
      requirePublicProject(db, project.id, { principal, action: "view" }).id,
    ).toBe(project.id);
    expect(() =>
      requirePublicProject(db, project.id, principal.userId),
    ).toThrow("Project not found");
    assertResourceAccess(db, {
      principal,
      kind: "project",
      id: project.id,
      action: "view",
    });
    expect(() =>
      assertResourceAccess(db, {
        principal,
        kind: "project",
        id: project.id,
        action: "edit",
      }),
    ).toThrow("Resource access denied");
    expect(
      listAuditEvents(db).map(({ outcome, detailJson }) => ({
        outcome,
        detailJson,
      })),
    ).toEqual(
      expect.arrayContaining([
        { outcome: "allow", detailJson: "{}" },
        { outcome: "deny", detailJson: "{}" },
      ]),
    );
    revokeResourceGrant(db, { id: created.id, membershipGeneration: 3 });
    expect(
      resourceAccessAllowed(db, {
        principal,
        kind: "project",
        id: project.id,
        action: "view",
      }),
    ).toBe(false);
  } finally {
    db.$client.close();
  }
});

it("checks grants again at WebSocket delivery, while owner broadcasts stay owner-only", () => {
  const db = createConnection(":memory:");
  migrate(db);

  try {
    upsertTeamMember(db, {
      ...principal,
      displayName: "Member",
      handle: "member",
      membershipGeneration: 3,
    });
    const host = upsertHost(db, noopNotifier, { name: "Host" });

    const { project } = createProject(db, noopNotifier, {
      name: "Project",
      source: { type: "local_path", hostId: host.id, path: "/project" },
    });

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
    });

    const created = createResourceGrant(db, {
      ...grant,
      resourceKind: "thread",
      resourceId: thread.id,
      grantedByUserId: "local-owner",
    });

    const hub = new NotificationHub();
    hub.setResourceAccessResolver((principal, kind, id) =>
      resourceAccessAllowed(db, { principal, kind, id, action: "view" }),
    );
    const member = createMockHubSocket();
    const owner = createMockHubSocket();
    const admin = createMockHubSocket();
    onClientSocketOpen(hub, member, principal);
    onClientSocketOpen(hub, owner, { userId: "local-owner", role: "owner" });
    onClientSocketOpen(hub, admin, { userId: "admin", role: "admin" });

    const deps = {
      db,
      hub,
      watchInterests: { subscribe() {}, unsubscribe() {}, releaseSocket() {} },
    };

    for (const socket of [member, owner, admin])
      onClientSocketMessage(
        deps,
        socket,
        JSON.stringify({
          type: "subscribe",
          target: { kind: "thread-detail", threadId: thread.id },
        }),
      );
    hub.notifyThread(
      thread.id,
      ["title-changed"],
      audienceForThread(db, thread.id),
    );
    expect(member.messages).toHaveLength(1);
    expect(owner.messages).toHaveLength(1);
    expect(admin.messages).toHaveLength(0);
    hub.notifyThread(thread.id, ["title-changed"], OWNER_AUDIENCE);
    expect(member.messages).toHaveLength(1);
    expect(owner.messages).toHaveLength(2);
    revokeResourceGrant(db, { id: created.id, membershipGeneration: 3 });
    hub.notifyThread(
      thread.id,
      ["title-changed"],
      audienceForThread(db, thread.id),
    );
    expect(member.messages).toHaveLength(1);
    expect(owner.messages).toHaveLength(3);
    const missing = createMockHubSocket();
    Reflect.apply(hub.registerClient, hub, [missing]);
    expect(missing.closed).toEqual([
      { code: 1008, reason: "authentication-required" },
    ]);
    expect(() => hub.getClientPrincipal(missing)).toThrow(
      "Authentication required",
    );
    expect(() => hub.getClientPrincipal(createMockHubSocket())).toThrow(
      "Authentication required",
    );
    Reflect.apply(hub.registerClient, hub, [
      owner,
      { userId: "local-owner", role: "admin" },
    ]);
    expect(hub.getOptionalClientPrincipal(owner)).toBeNull();
    expect(() =>
      Reflect.apply(hub.registerClient, hub, [
        missing,
        { userId: 1, role: "owner" },
      ]),
    ).not.toThrow();
  } finally {
    db.$client.close();
  }
});
