import {
  defineRoute,
  deleteRoute,
  getRoute,
  jsonRequest,
  jsonResponse,
  patchRoute,
  postRoute,
  queryRequest,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  createGrantRequestSchema,
  updateGrantRequestSchema,
  revokeGrantQuerySchema,
  updateResourceVisibilitySchema,
  resourceAuditQuerySchema,
  createThreadCommentSchema,
  updateThreadCommentSchema,
  type ResourceGrantsResponse,
  type ResourceGrantSummary,
  type ResourceVisibilityResponse,
  type ResourceAuditResponse,
  type ThreadCommentsResponse,
  type ThreadComment,
} from "../sharing.js";

export const sharingRoutes = {
  grants: getRoute("/grants/:kind/:id", jsonResponse<ResourceGrantsResponse>()),
  createGrant: postRoute(
    "/grants/:kind/:id",
    jsonRequest(createGrantRequestSchema),
    jsonResponse<{ grant: ResourceGrantSummary }>(),
  ),
  updateGrant: patchRoute(
    "/grants/:kind/:id/:grantId",
    jsonRequest(updateGrantRequestSchema),
    jsonResponse<{ grant: ResourceGrantSummary }>(),
  ),
  revokeGrant: deleteRoute(
    "/grants/:kind/:id/:grantId",
    queryRequest(revokeGrantQuerySchema),
    jsonResponse<{ ok: true }>(),
  ),
  visibility: getRoute(
    "/grants/:kind/:id/visibility",
    jsonResponse<ResourceVisibilityResponse>(),
  ),
  updateVisibility: defineRoute({
    path: "/grants/:kind/:id/visibility",
    method: "put",
    request: jsonRequest(updateResourceVisibilitySchema),
    response: jsonResponse<ResourceVisibilityResponse>(),
  }),
  audit: getRoute(
    "/grants/:kind/:id/audit",
    queryRequest(resourceAuditQuerySchema),
    jsonResponse<ResourceAuditResponse>(),
  ),
  comments: getRoute(
    "/threads/:id/comments",
    jsonResponse<ThreadCommentsResponse>(),
  ),
  createComment: postRoute(
    "/threads/:id/comments",
    jsonRequest(createThreadCommentSchema),
    jsonResponse<{ comment: ThreadComment }>(),
  ),
  createReply: postRoute(
    "/threads/:id/replies",
    jsonRequest(createThreadCommentSchema),
    jsonResponse<{ comment: ThreadComment }>(),
  ),
  updateComment: patchRoute(
    "/threads/:id/comments/:commentId",
    jsonRequest(updateThreadCommentSchema),
    jsonResponse<{ comment: ThreadComment }>(),
  ),
  deleteComment: deleteRoute(
    "/threads/:id/comments/:commentId",
    jsonResponse<{ ok: true }>(),
  ),
};
