import {
  appendAuditEvent,
  createThreadComment,
  deleteThreadComment,
  getTeamMember,
  getThreadComment,
  listThreadComments,
  LOCAL_OWNER_USER_ID,
  threadHasCommentAnchor,
  updateThreadComment,
} from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../../errors.js";
import {
  assertNotMachineGate,
  assertNotThreadCaller,
  getRequestAuthSource,
  getRequestPrincipal,
  type GateAuthHeaderReader,
} from "../../request-context.js";
import { resourceAccessAllowed } from "../../services/authz/index.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import { sharedThreadCommentAnchorExists } from "../../services/threads/timeline.js";
import type { AppDeps } from "../../types.js";

type CommentDeps = Pick<AppDeps, "db" | "hub">;

type CallerContext = Parameters<typeof getRequestPrincipal>[0] &
  GateAuthHeaderReader;

function commentPrincipal(
  context: CallerContext,
  deps: CommentDeps,
  mutation: boolean,
) {
  if (mutation) {
    assertNotMachineGate(context, "write comments");
    assertNotThreadCaller(context, "write comments");

    if (getRequestAuthSource(context) === "daemon-run")
      throw new ApiError(
        403,
        "forbidden",
        "Run credentials cannot write comments",
      );
  }

  const principal = getRequestPrincipal(context);
  const member = getTeamMember(deps.db, principal.userId);

  if (
    !(principal.userId === LOCAL_OWNER_USER_ID && principal.role === "owner") &&
    (!member || member.role !== principal.role)
  )
    throw new ApiError(403, "forbidden", "Active team membership required");

  return principal;
}

export function registerThreadCommentRoutes(
  app: Hono,
  deps: CommentDeps,
): void {
  const { get, post, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.sharing;
  get(routes.comments, (context) => {
    const principal = commentPrincipal(context, deps, false);

    const thread = requirePublicThread(deps.db, context.req.param("id"), {
      principal,
      action: "view",
    });

    return context.json({ comments: listThreadComments(deps.db, thread.id) });
  });

  function registerCreation(
    route: typeof routes.createComment | typeof routes.createReply,
    kind: "comment" | "reply",
  ) {
    post(route, (context, payload) => {
      const principal = commentPrincipal(context, deps, true);

      const thread = requirePublicThread(deps.db, context.req.param("id"), {
        principal,
        action: kind === "reply" ? "edit" : "comment",
      });

      const comment = deps.db.transaction((tx) => {
        commentPrincipal(context, deps, true);

        if (
          !resourceAccessAllowed(deps.db, {
            kind: "thread",
            id: thread.id,
            principal,
            action: kind === "reply" ? "edit" : "comment",
          })
        )
          throw new ApiError(403, "forbidden", "Resource access denied");
        const anchorMessageId = payload.anchorMessageId ?? null;

        if (
          anchorMessageId !== null &&
          !(thread.ownerUserId === principal.userId &&
          !anchorMessageId.startsWith("seq:")
            ? threadHasCommentAnchor(tx, thread.id, anchorMessageId)
            : sharedThreadCommentAnchorExists(deps.db, thread, anchorMessageId))
        )
          throw new ApiError(
            400,
            "invalid_anchor",
            "The message does not belong to this chat",
          );

        if (payload.id) {
          const existing = getThreadComment(tx, thread.id, payload.id);

          if (existing) {
            if (
              existing.kind === kind &&
              existing.authorUserId === principal.userId &&
              existing.body === payload.body &&
              existing.anchorMessageId === anchorMessageId &&
              existing.deletedAt === null
            )
              return existing;
            throw new ApiError(
              409,
              "comment_conflict",
              "Comment identifier already exists",
            );
          }
        }

        const saved = createThreadComment(tx, {
          ...payload,
          anchorMessageId,
          threadId: thread.id,
          authorUserId: principal.userId,
          kind,
        });

        if (!saved)
          throw new ApiError(
            409,
            "comment_conflict",
            "Comment identifier already exists",
          );
        appendAuditEvent(tx, {
          actorUserId: principal.userId,
          actorRole: principal.role,
          action: kind === "reply" ? "reply.create" : "comment.create",
          resourceKind: "thread",
          resourceId: thread.id,
          outcome: "allow",
        });

        return saved;
      });

      deps.hub.notifyThreadCommentsChanged(thread.id);

      return context.json({ comment });
    });
  }

  registerCreation(routes.createComment, "comment");
  registerCreation(routes.createReply, "reply");
  patch(routes.updateComment, (context, payload) => {
    const principal = commentPrincipal(context, deps, true);

    const thread = requirePublicThread(deps.db, context.req.param("id"), {
      principal,
      action: "comment",
    });

    const comment = deps.db.transaction((tx) => {
      commentPrincipal(context, deps, true);

      if (
        !resourceAccessAllowed(deps.db, {
          kind: "thread",
          id: thread.id,
          principal,
          action: "comment",
        })
      )
        throw new ApiError(403, "forbidden", "Resource access denied");

      const existing = getThreadComment(
        tx,
        thread.id,
        context.req.param("commentId"),
      );

      if (!existing || existing.deletedAt !== null)
        throw new ApiError(404, "not_found", "Comment not found");

      if (
        existing.kind === "reply" &&
        !resourceAccessAllowed(deps.db, {
          kind: "thread",
          id: thread.id,
          principal,
          action: "edit",
        })
      )
        throw new ApiError(
          403,
          "forbidden",
          "Editing a reply requires editor access",
        );

      if (existing.authorUserId !== principal.userId)
        throw new ApiError(
          403,
          "forbidden",
          "Only the author can edit a comment",
        );

      const saved = updateThreadComment(tx, {
        threadId: thread.id,
        id: existing.id,
        body: payload.body,
      });

      if (!saved)
        throw new ApiError(
          409,
          "comment_changed",
          "Comment changed; refresh the chat",
        );
      appendAuditEvent(tx, {
        actorUserId: principal.userId,
        actorRole: principal.role,
        action: existing.kind === "reply" ? "reply.update" : "comment.update",
        resourceKind: "thread",
        resourceId: thread.id,
        outcome: "allow",
      });

      return saved;
    });

    deps.hub.notifyThreadCommentsChanged(thread.id);

    return context.json({ comment });
  });
  del(routes.deleteComment, (context) => {
    const principal = commentPrincipal(context, deps, true);

    const thread = requirePublicThread(deps.db, context.req.param("id"), {
      principal,
      action: "comment",
    });

    deps.db.transaction((tx) => {
      commentPrincipal(context, deps, true);

      if (
        !resourceAccessAllowed(deps.db, {
          kind: "thread",
          id: thread.id,
          principal,
          action: "comment",
        })
      )
        throw new ApiError(403, "forbidden", "Resource access denied");

      const existing = getThreadComment(
        tx,
        thread.id,
        context.req.param("commentId"),
      );

      if (!existing) throw new ApiError(404, "not_found", "Comment not found");

      if (
        existing.authorUserId !== principal.userId &&
        thread.ownerUserId !== principal.userId
      )
        throw new ApiError(
          403,
          "forbidden",
          "Only the author or chat owner can delete a comment",
        );

      if (deleteThreadComment(tx, { threadId: thread.id, id: existing.id }))
        appendAuditEvent(tx, {
          actorUserId: principal.userId,
          actorRole: principal.role,
          action: existing.kind === "reply" ? "reply.delete" : "comment.delete",
          resourceKind: "thread",
          resourceId: thread.id,
          outcome: "allow",
        });
    });
    deps.hub.notifyThreadCommentsChanged(thread.id);

    return context.json({ ok: true as const });
  });
}
