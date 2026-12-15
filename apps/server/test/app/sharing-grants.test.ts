import {
  resourceAccessAllowed,
  listGrantedResourceIds,
} from "../../src/services/authz/index.js";
import { assertRetirableThreads } from "../../src/services/threads/thread-read-access.js";
import { mayReceiveThreadCallback } from "@omnyo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  appendAuditEvent,
  beginTeamMemberRemoval,
  createEnvironment,
  completeTeamMemberRemoval,
  createConnection,
  createProject,
  createThread,
  getResourceGrant,
  countThreads,
  listThreadMentionRowsByIds,
  listThreadsWithPendingInteractionState,
  getTeamMember,
  listAuditEvents,
  listTeamMembers,
  syncRelayTeamRoster,
  listResourceGrants,
  migrate,
  noopNotifier,
  upsertHost,
  upsertTeamMember,
  type DbConnection,
} from "@omnyo/db";
import { ApiError } from "../../src/errors.js";
import {
  setRequestAuthSource,
  setRequestPrincipal,
  type RequestPrincipal,
} from "../../src/request-context.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { registerGrantRoutes } from "../../src/routes/grants.js";

describe("resource sharing HTTP", () => {
  let db: DbConnection;
  let app: Hono;
  let principal: RequestPrincipal;
  let threadId: string;
  let otherThreadId: string;
  let hostId: string;
  let environmentId: string;
  let memberGeneration: number;
  let hub: NotificationHub;
  let requestSource: "local-owner" | "daemon-run";

  beforeEach(() => {
    db = createConnection(":memory:");
    migrate(db);

    const host = upsertHost(db, noopNotifier, { name: "Fixture" });

    const { project } = createProject(db, noopNotifier, {
      name: "Fixture",
      source: { type: "local_path", hostId: host.id, path: "/fixture" },
    });

    hostId = host.id;
    environmentId = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: host.id,
      path: "/fixture",
      providerOwnsPath: false,
    }).id;

    threadId = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
      ownerUserId: "creator",
    }).id;

    otherThreadId = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
      ownerUserId: "creator",
    }).id;

    for (const userId of ["creator", "member", "admin"])
      upsertTeamMember(db, {
        userId,
        role: userId === "admin" ? "admin" : "member",
        displayName: userId,
        handle: userId,
      });
    memberGeneration = getTeamMember(db, "member")!.membershipGeneration;
    principal = { userId: "creator", role: "member" };
    requestSource = "local-owner";
    hub = new NotificationHub();
    vi.spyOn(hub, "evictResourceSubscribers");
    vi.spyOn(hub, "notifySystem");
    app = new Hono();
    app.use("*", async (context, next) => {
      setRequestPrincipal(context, principal);
      setRequestAuthSource(context, requestSource);
      await next();
    });
    app.onError((error, context) =>
      error instanceof ApiError
        ? error.toResponse()
        : context.json({ error: error.message }, 500),
    );
    registerGrantRoutes(app, { db, hub });
  });
  afterEach(() => db.$client.close());

  const request = (app: Hono, path: string, method = "GET", body?: unknown) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const userGrant = (generation: number) => ({
    subjectType: "user",
    subjectId: "member",
    expectedMembershipGeneration: generation,
    permission: "comment",
  });

  it("suppresses existing grants, expansion, callbacks and whole-tree cleanup for private homes", async () => {
    const address = "/grants/thread/" + threadId;
    expect(
      (await request(app, address, "POST", userGrant(memberGeneration))).status,
    ).toBe(200);
    const reader = { userId: "member", role: "member" as const };

    const input = {
      principal: reader,
      kind: "thread" as const,
      id: threadId,
      action: "view" as const,
    };

    expect(resourceAccessAllowed(db, input)).toBe(true);
    db.$client
      .prepare(
        "UPDATE threads SET protection_scope_json=?,protection_digest=? WHERE id=?",
      )
      .run('{"audience":"private"}', "scope", threadId);
    expect(resourceAccessAllowed(db, input)).toBe(false);
    expect(listGrantedResourceIds(db, input)).toEqual([]);
    expect(
      listThreadMentionRowsByIds(db, [threadId, otherThreadId], "creator").map(
        (r) => r.id,
      ),
    ).toEqual([otherThreadId]);
    expect(countThreads(db, { ownerUserId: "creator" }).total).toBe(1);
    expect(
      listThreadsWithPendingInteractionState(db, {
        ownerUserId: "creator",
      }).map((row) => row.id),
    ).toEqual([otherThreadId]);
    expect(
      (await request(app, address, "POST", userGrant(memberGeneration))).status,
    ).toBe(403);
    expect(mayReceiveThreadCallback(db, threadId, otherThreadId)).toBe(false);
    expect(() =>
      assertRetirableThreads(db, [{ id: otherThreadId }, { id: threadId }]),
    ).toThrow();
    expect(() =>
      assertRetirableThreads(db, [{ id: otherThreadId }]),
    ).not.toThrow();
  });
  it("restricts management and audit to the resource owner, including against workspace admins", async () => {
    for (const actor of [
      { userId: "admin", role: "admin" },
      { userId: "local-owner", role: "owner" },
    ] satisfies RequestPrincipal[]) {
      principal = actor;

      for (const suffix of ["", "/audit"])
        expect(
          (await request(app, `/grants/thread/${threadId}${suffix}`)).status,
        ).toBe(403);
      expect(
        (
          await request(
            app,
            `/grants/thread/${threadId}`,
            "POST",
            userGrant(memberGeneration),
          )
        ).status,
      ).toBe(403);
    }

    expect(
      listResourceGrants(db, { resourceKind: "thread", resourceId: threadId }),
    ).toEqual([]);
  });

  it("creates, changes and revokes access with audit and post-commit eviction", async () => {
    let observedCommitted = false;
    vi.mocked(hub.evictResourceSubscribers).mockImplementation(() => {
      observedCommitted =
        listResourceGrants(db, { resourceKind: "thread", resourceId: threadId })
          .length === 1;

      return 0;
    });

    const created = await request(
      app,
      `/grants/thread/${threadId}`,
      "POST",
      userGrant(memberGeneration),
    );

    expect(created.status).toBe(200);
    const { grant } = await created.json();
    expect(observedCommitted).toBe(true);
    expect(grant).toMatchObject({
      subjectId: "member",
      permission: "comment",
      membershipGeneration: memberGeneration,
    });
    expect(
      (
        await request(app, `/grants/thread/${threadId}/${grant.id}`, "PATCH", {
          permission: "view",
          expectedMembershipGeneration: memberGeneration,
        })
      ).status,
    ).toBe(200);
    expect(getResourceGrant(db, grant.id)?.permission).toBe("view");
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}/${grant.id}?expectedMembershipGeneration=${memberGeneration}`,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect(getResourceGrant(db, grant.id)?.revokedAt).toEqual(
      expect.any(Number),
    );
    expect(
      listAuditEvents(db, { resourceId: threadId }).map(
        (event) => event.action,
      ),
    ).toEqual(
      expect.arrayContaining([
        "sharing.grant",
        "sharing.update",
        "sharing.revoke",
      ]),
    );
    expect(hub.notifySystem).toHaveBeenCalledWith(["team-changed"], {
      kind: "all",
    });

    const revoked = listAuditEvents(db, { resourceId: threadId }).find(
      (event) => event.action === "sharing.revoke",
    )!;

    expect(JSON.parse(revoked.detailJson)).toEqual({
      grants: [
        {
          grantId: grant.id,
          subjectType: "user",
          subjectId: "member",
          membershipGeneration: memberGeneration,
          permission: "view",
          operation: "revoked",
        },
      ],
    });
  });

  it("rejects stale generations, pending removals, cross-resource grant IDs, and run credentials", async () => {
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}`,
          "POST",
          userGrant(memberGeneration + 1),
        )
      ).status,
    ).toBe(409);

    const created = await (
      await request(
        app,
        `/grants/thread/${threadId}`,
        "POST",
        userGrant(memberGeneration),
      )
    ).json();

    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}/${created.grant.id}`,
          "PATCH",
          {
            permission: "edit",
            expectedMembershipGeneration: memberGeneration + 1,
          },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await request(
          app,
          `/grants/thread/${otherThreadId}/${created.grant.id}`,
          "PATCH",
          {
            permission: "edit",
            expectedMembershipGeneration: memberGeneration,
          },
        )
      ).status,
    ).toBe(404);
    expect(
      listAuditEvents(db, { resourceId: threadId }).some(
        (event) => event.action === "sharing.grant" && event.outcome === "deny",
      ),
    ).toBe(true);
    beginTeamMemberRemoval(db, "member");
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}`,
          "POST",
          userGrant(memberGeneration),
        )
      ).status,
    ).toBe(409);
    completeTeamMemberRemoval(db, "member", memberGeneration);

    syncRelayTeamRoster(db, [
      ...listTeamMembers(db).map((member) => ({
        ...member,
        joinedAt: member.createdAt,
      })),
      {
        userId: "member",
        role: "member",
        displayName: "Member",
        handle: "member",
        githubLogin: null,
        avatarUrl: null,
        joinedAt: Date.now(),
        membershipGeneration: memberGeneration + 1,
      },
    ]);
    const rejoined = getTeamMember(db, "member")!;

    expect(rejoined.membershipGeneration).not.toBe(memberGeneration);
    expect(
      (await (await request(app, `/grants/thread/${threadId}`)).json()).grants,
    ).toEqual([]);
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}/${created.grant.id}`,
          "PATCH",
          {
            permission: "edit",
            expectedMembershipGeneration: memberGeneration,
          },
        )
      ).status,
    ).toBe(409);
    requestSource = "daemon-run";
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}`,
          "POST",
          userGrant(rejoined.membershipGeneration),
        )
      ).status,
    ).toBe(403);
  });

  it("derives visibility from grants, supports the canonical owner recipient, and makes private revoke every grant", async () => {
    expect(
      (
        await (
          await request(app, `/grants/thread/${threadId}/visibility`)
        ).json()
      ).visibility,
    ).toBe("private");
    expect(
      (
        await request(app, `/grants/thread/${threadId}`, "POST", {
          subjectType: "user",
          subjectId: "local-owner",
          expectedMembershipGeneration: 0,
          permission: "view",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await (
          await request(app, `/grants/thread/${threadId}/visibility`)
        ).json()
      ).visibility,
    ).toBe("restricted");
    expect(
      (
        await request(app, `/grants/thread/${threadId}/visibility`, "PUT", {
          visibility: "workspace",
          permission: "view",
        })
      ).status,
    ).toBe(200);
    principal = { userId: "member", role: "member" };
    expect(
      await (
        await request(app, `/grants/thread/${threadId}/visibility`)
      ).json(),
    ).toEqual({
      visibility: "workspace",
      canManage: false,
      effectivePermission: "view",
    });
    principal = { userId: "creator", role: "member" };
    expect(
      (
        await request(app, `/grants/thread/${threadId}/visibility`, "PUT", {
          visibility: "private",
        })
      ).status,
    ).toBe(200);
    expect(
      listResourceGrants(db, { resourceKind: "thread", resourceId: threadId }),
    ).toEqual([]);
    expect(
      listResourceGrants(db, {
        resourceKind: "thread",
        resourceId: threadId,
        includeRevoked: true,
      }),
    ).toHaveLength(2);
  });

  it("rejects thread use grants on every write surface while preserving host and environment use", async () => {
    const path = `/grants/thread/${threadId}`;
    expect(
      (
        await request(app, path, "POST", {
          ...userGrant(memberGeneration),
          permission: "use",
        })
      ).status,
    ).toBe(400);

    const created = await (
      await request(app, path, "POST", userGrant(memberGeneration))
    ).json();

    expect(
      (
        await request(app, `${path}/${created.grant.id}`, "PATCH", {
          permission: "use",
          expectedMembershipGeneration: memberGeneration,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app, `${path}/visibility`, "PUT", {
          visibility: "workspace",
          permission: "use",
        })
      ).status,
    ).toBe(400);
    expect(getResourceGrant(db, created.grant.id)?.permission).toBe("comment");
    expect(
      listResourceGrants(db, { resourceKind: "thread", resourceId: threadId }),
    ).toHaveLength(1);
    principal = { userId: "local-owner", role: "owner" };

    for (const [kind, id] of [
      ["host", hostId],
      ["environment", environmentId],
    ]) {
      expect(
        (
          await request(app, `/grants/${kind}/${id}`, "POST", {
            ...userGrant(memberGeneration),
            permission: "use",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app, `/grants/${kind}/${id}/visibility`, "PUT", {
            visibility: "workspace",
            permission: "use",
          })
        ).status,
      ).toBe(200);
    }
  });

  it("returns only typed grant audit details for individual and bulk mutations", async () => {
    const path = `/grants/thread/${threadId}`;

    const { grant } = await (
      await request(app, path, "POST", userGrant(memberGeneration))
    ).json();

    await request(app, `${path}/${grant.id}`, "PATCH", {
      permission: "edit",
      expectedMembershipGeneration: memberGeneration,
    });
    await request(app, `${path}/visibility`, "PUT", {
      visibility: "workspace",
      permission: "view",
    });

    const workspace = listResourceGrants(db, {
      resourceKind: "thread",
      resourceId: threadId,
    }).find((entry) => entry.subjectType === "workspace")!;

    await request(app, `${path}/visibility`, "PUT", { visibility: "private" });
    appendAuditEvent(db, {
      actorUserId: "creator",
      actorRole: "member",
      resourceKind: "thread",
      resourceId: threadId,
      action: "sharing.grant",
      outcome: "allow",
      detailJson: JSON.stringify({
        grants: [
          {
            grantId: grant.id,
            subjectType: "user",
            subjectId: "member",
            membershipGeneration: memberGeneration,
            permission: "view",
            operation: "granted",
            unexpected: "unexpected-payload",
          },
        ],
      }),
    });
    appendAuditEvent(db, {
      actorUserId: "creator",
      actorRole: "member",
      resourceKind: "thread",
      resourceId: threadId,
      action: "unrelated",
      outcome: "allow",
      detailJson: JSON.stringify({ body: "unexpected-payload" }),
    });
    const response = await request(app, `${path}/audit`);
    const body = await response.text();
    expect(body).not.toContain("unexpected-payload");
    expect(body).not.toContain("detailJson");
    const { events } = JSON.parse(body);
    expect(events).toContainEqual(
      expect.objectContaining({
        action: "sharing.grant",
        detail: {
          grants: [
            {
              grantId: grant.id,
              subjectType: "user",
              subjectId: "member",
              membershipGeneration: memberGeneration,
              permission: "comment",
              operation: "granted",
            },
          ],
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        action: "sharing.update",
        detail: {
          grants: [
            {
              grantId: grant.id,
              subjectType: "user",
              subjectId: "member",
              membershipGeneration: memberGeneration,
              permission: "edit",
              operation: "updated",
            },
          ],
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        action: "sharing.visibility",
        detail: {
          grants: expect.arrayContaining([
            {
              grantId: grant.id,
              subjectType: "user",
              subjectId: "member",
              membershipGeneration: memberGeneration,
              permission: "edit",
              operation: "revoked",
            },
            {
              grantId: workspace.id,
              subjectType: "workspace",
              subjectId: "default",
              membershipGeneration: 0,
              permission: "view",
              operation: "revoked",
            },
          ]),
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ action: "unrelated", detail: null }),
    );
  });

  it("rolls back mutations and does not evict if audit insertion fails", async () => {
    db.$client.exec(
      "CREATE TRIGGER reject_sharing_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END",
    );
    expect(
      (
        await request(
          app,
          `/grants/thread/${threadId}`,
          "POST",
          userGrant(memberGeneration),
        )
      ).status,
    ).toBe(500);
    expect(
      listResourceGrants(db, { resourceKind: "thread", resourceId: threadId }),
    ).toEqual([]);
    expect(hub.evictResourceSubscribers).not.toHaveBeenCalled();
  });
});
