import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  beginTeamMemberRemoval,
  createConnection,
  createProject,
  createResourceGrant,
  createThread,
  events,
  getThreadComment,
  listAuditEvents,
  listThreadComments,
  migrate,
  noopNotifier,
  revokeResourceGrant,
  upsertHost,
  upsertTeamMember,
  type DbConnection,
} from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
} from "@omnyo/domain";
import { seedEvent } from "../helpers/seed.js";
import { ApiError } from "../../src/errors.js";
import {
  setRequestPrincipal,
  type RequestPrincipal,
} from "../../src/request-context.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { registerThreadCommentRoutes } from "../../src/routes/threads/comments.js";

describe("thread comments HTTP", () => {
  let db: DbConnection;
  let app: Hono;
  let principal: RequestPrincipal;
  let threadId: string;
  let otherThreadId: string;
  let grant: ReturnType<typeof createResourceGrant>;
  let hub: NotificationHub;
  beforeEach(() => {
    db = createConnection(":memory:");
    migrate(db);
    const host = upsertHost(db, noopNotifier, { name: "Fixture" });

    const { project } = createProject(db, noopNotifier, {
      name: "Fixture",
      source: { type: "local_path", hostId: host.id, path: "/fixture" },
    });

    threadId = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
    }).id;
    otherThreadId = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
    }).id;

    const member = upsertTeamMember(db, {
      userId: "member",
      role: "member",
      displayName: "Member",
      handle: "member",
    });

    grant = createResourceGrant(db, {
      resourceKind: "thread",
      resourceId: threadId,
      subjectType: "user",
      subjectId: member.userId,
      membershipGeneration: member.membershipGeneration,
      permission: "comment",
      grantedByUserId: "local-owner",
    });
    principal = { userId: "member", role: "member" };
    hub = new NotificationHub();
    vi.spyOn(hub, "notifyThreadCommentsChanged");
    app = new Hono();
    app.use("*", async (context, next) => {
      setRequestPrincipal(context, principal);
      await next();
    });
    app.onError((error, context) =>
      error instanceof ApiError
        ? error.toResponse()
        : context.json({ error: error.message }, 500),
    );
    registerThreadCommentRoutes(app, { db, hub });
  });
  afterEach(() => db.$client.close());

  const request = (app: Hono, path: string, method = "GET", body?: unknown) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  it("creates, lists, edits, deletes and safely retries comments outside executable history", async () => {
    const payload = { id: "comment_client_id", body: "Review this assumption" };

    const response = await request(
      app,
      `/threads/${threadId}/comments`,
      "POST",
      payload,
    );

    expect(response.status).toBe(200);
    const { comment } = await response.json();
    expect(comment).toMatchObject({
      authorUserId: "member",
      body: payload.body,
      anchorMessageId: null,
    });
    expect(
      (await request(app, `/threads/${threadId}/comments`, "POST", payload))
        .status,
    ).toBe(200);
    expect(listThreadComments(db, threadId)).toHaveLength(1);
    expect(
      listAuditEvents(db, { resourceId: threadId }).filter(
        (event) => event.action === "comment.create",
      ),
    ).toHaveLength(1);
    expect(
      (await (await request(app, `/threads/${threadId}/comments`)).json())
        .comments,
    ).toHaveLength(1);
    expect(
      (
        await request(
          app,
          `/threads/${threadId}/comments/${comment.id}`,
          "PATCH",
          { body: "Updated comment" },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          app,
          `/threads/${threadId}/comments/${comment.id}`,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect(listThreadComments(db, threadId)).toEqual([]);
    expect(getThreadComment(db, threadId, comment.id)).toMatchObject({
      body: "[deleted]",
      deletedAt: expect.any(Number),
    });
    expect(db.select().from(events).all()).toEqual([]);
    expect(hub.notifyThreadCommentsChanged).toHaveBeenCalledWith(threadId);
  });

  it("validates owner item anchors against actual messages in the same thread", async () => {
    principal = { userId: "local-owner", role: "owner" };

    for (const [id, target, itemKind] of [
      ["own-message", threadId, "agentMessage"],
      ["foreign-message", otherThreadId, "userMessage"],
      ["own-tool", threadId, "toolCall"],
    ] as const) {
      db.insert(events)
        .values({
          id,
          threadId: target,
          scopeKind: "thread",
          sequence: id === "own-tool" ? 2 : 1,
          type: "item/completed",
          itemId: id,
          itemKind,
          createdAt: 1,
        })
        .run();
    }

    expect(
      (
        await request(app, `/threads/${threadId}/comments`, "POST", {
          body: "A valid annotation",
          anchorMessageId: "own-message",
        })
      ).status,
    ).toBe(200);

    for (const anchorMessageId of ["foreign-message", "own-tool", "missing"])
      expect(
        (
          await request(app, `/threads/${threadId}/comments`, "POST", {
            body: "Invalid annotation",
            anchorMessageId,
          })
        ).status,
      ).toBe(400);
    expect(listThreadComments(db, threadId)).toHaveLength(1);
  });

  it("anchors shared visible messages by sequence without revealing hidden events or native IDs", async () => {
    const requestId = encodeClientTurnRequestIdNumber({ value: 1 });
    const scope = turnScope("shared-turn");
    seedEvent(
      { db, hub },
      {
        threadId,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId,
          input: [{ type: "text", text: "Visible question" }],
          target: { kind: "new-turn" },
          execution: {
            model: "model",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: { method: "turn/start", params: {} },
          source: "tell",
        },
      },
    );
    seedEvent(
      { db, hub },
      {
        threadId,
        providerThreadId: "shared-provider",
        sequence: 2,
        type: "turn/started",
        scope,
        data: {},
      },
    );
    seedEvent(
      { db, hub },
      {
        threadId,
        sequence: 3,
        providerThreadId: "shared-provider",
        type: "turn/input/accepted",
        scope,
        data: { clientRequestId: requestId },
      },
    );
    seedEvent(
      { db, hub },
      {
        threadId,
        sequence: 4,
        providerThreadId: "shared-provider",
        type: "item/completed",
        scope,
        data: {
          item: {
            type: "agentMessage",
            id: "visible-answer",
            text: "Visible answer",
          },
        },
      },
    );
    seedEvent(
      { db, hub },
      {
        threadId,
        sequence: 5,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "Hidden internal message" },
      },
    );

    for (const anchorMessageId of ["seq:1", "seq:4"]) {
      const response = await request(
        app,
        `/threads/${threadId}/comments`,
        "POST",
        { body: "Visible annotation", anchorMessageId },
      );

      expect(response.status).toBe(200);
      expect((await response.json()).comment.anchorMessageId).toBe(
        anchorMessageId,
      );
    }

    for (const anchorMessageId of [
      "seq:2",
      "seq:5",
      "seq:999",
      "seq:04",
      "seq:-1",
      "visible-answer",
      "missing-native-id",
    ]) {
      expect(
        (
          await request(app, `/threads/${threadId}/comments`, "POST", {
            body: "Not visible",
            anchorMessageId,
          })
        ).status,
      ).toBe(400);
    }

    expect(listThreadComments(db, threadId)).toHaveLength(2);
  });

  it("limits writes to commenters, protects authorship, and lets the owner moderate deletion", async () => {
    const { comment } = await (
      await request(app, `/threads/${threadId}/comments`, "POST", {
        body: "Author's comment",
      })
    ).json();

    principal = { userId: "local-owner", role: "owner" };
    expect(
      (
        await request(
          app,
          `/threads/${threadId}/comments/${comment.id}`,
          "PATCH",
          { body: "Overwrite" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await request(
          app,
          `/threads/${otherThreadId}/comments/${comment.id}`,
          "DELETE",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          app,
          `/threads/${threadId}/comments/${comment.id}`,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    principal = { userId: "member", role: "member" };
    revokeResourceGrant(db, {
      id: grant.id,
      membershipGeneration: grant.membershipGeneration,
    });
    createResourceGrant(db, { ...grant, id: "view-only", permission: "view" });
    expect((await request(app, `/threads/${threadId}/comments`)).status).toBe(
      200,
    );
    expect(
      (
        await request(app, `/threads/${threadId}/comments`, "POST", {
          body: "Viewer cannot comment",
        })
      ).status,
    ).toBe(404);
  });

  it("blocks revoked and removal-pending users, including creators, and never notifies failed writes", async () => {
    db.$client
      .prepare("UPDATE threads SET owner_user_id = ? WHERE id = ?")
      .run("member", threadId);
    beginTeamMemberRemoval(db, "member");
    expect((await request(app, `/threads/${threadId}/comments`)).status).toBe(
      403,
    );
    expect(
      (
        await request(app, `/threads/${threadId}/comments`, "POST", {
          body: "No access",
        })
      ).status,
    ).toBe(403);
    expect(hub.notifyThreadCommentsChanged).not.toHaveBeenCalled();
  });

  it("keeps editor replies out of execution history and denies replies to commenters", async () => {
    expect(
      (
        await request(app, `/threads/${threadId}/replies`, "POST", {
          body: "Commenter reply",
        })
      ).status,
    ).toBe(404);
    db.$client
      .prepare("UPDATE resource_grants SET permission = 'edit' WHERE id = ?")
      .run(grant.id);

    const response = await request(
      app,
      `/threads/${threadId}/replies`,
      "POST",
      { id: "reply_client_id", body: "Editor reply" },
    );

    expect(response.status).toBe(200);
    const { comment } = await response.json();
    expect(comment).toMatchObject({
      kind: "reply",
      authorUserId: "member",
      body: "Editor reply",
    });
    expect(listThreadComments(db, threadId)).toHaveLength(1);
    expect(db.select().from(events).all()).toEqual([]);
    expect(
      listAuditEvents(db, { resourceId: threadId }).some(
        (event) => event.action === "reply.create",
      ),
    ).toBe(true);
    db.$client
      .prepare("UPDATE resource_grants SET permission = 'comment' WHERE id = ?")
      .run(grant.id);
    expect(
      (
        await request(
          app,
          `/threads/${threadId}/comments/${comment.id}`,
          "PATCH",
          { body: "Demoted reply" },
        )
      ).status,
    ).toBe(403);
  });

  it("rolls back comment changes when the audit write fails", async () => {
    db.$client.exec(
      "CREATE TRIGGER reject_comment_audit BEFORE INSERT ON audit_events WHEN NEW.action = 'comment.create' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END",
    );
    expect(
      (
        await request(app, `/threads/${threadId}/comments`, "POST", {
          body: "Not persisted",
        })
      ).status,
    ).toBe(500);
    expect(listThreadComments(db, threadId)).toEqual([]);
    expect(hub.notifyThreadCommentsChanged).not.toHaveBeenCalled();
  });
});
