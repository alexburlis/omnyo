import { getEnvironment, getThread } from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  assertHostAllowedForCaller,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
} from "../request-context.js";
import type { AppDeps } from "../types.js";
import {
  registerPreview,
  listPreviews,
  publicPreview,
  requirePreview,
  previewStatus,
  removePreview,
  restartPreview,
} from "../services/previews/managed-previews.js";

export function registerPreviewRoutes(app: Hono, deps: AppDeps): void {
  const { get, post, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.previews;
  post(routes.register, (context, payload) => {
    const thread = getThread(deps.db, payload.threadId);

    const environment = thread?.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : undefined;

    if (environment?.hostId !== undefined) {
      assertHostAllowedForCaller(
        context,
        environment.hostId,
        "register previews",
      );
    }

    return context.json(
      registerPreview(deps, payload, getRequestPrincipal(context).userId),
      201,
    );
  });
  get(routes.list, (context, query) =>
    context.json(
      listPreviews(deps, query.threadId, getRequestPrincipal(context).userId),
    ),
  );
  get(routes.get, (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    const preview = requirePreview(
      deps,
      context.req.param("previewId"),
      ownerUserId,
    );

    return context.json(publicPreview(deps, preview));
  });
  get(routes.status, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const previewId = context.req.param("previewId");

    assertHostAllowedForCaller(
      context,
      requirePreview(deps, previewId, ownerUserId).hostId,
      "inspect previews",
    );

    return context.json(await previewStatus(deps, previewId, ownerUserId));
  });
  post(routes.restart, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const previewId = context.req.param("previewId");

    assertHostAllowedForCaller(
      context,
      requirePreview(deps, previewId, ownerUserId).hostId,
      "restart previews",
    );

    const actingThreadId =
      getVerifiedCallerThreadId(context)?.trim() ||
      payload.threadId?.trim() ||
      null;

    return context.json(
      await restartPreview(
        deps,
        previewId,
        payload.requestId,
        actingThreadId,
        ownerUserId,
        { force: payload.force === true },
      ),
    );
  });
  del(routes.remove, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const previewId = context.req.param("previewId");

    assertHostAllowedForCaller(
      context,
      requirePreview(deps, previewId, ownerUserId).hostId,
      "remove previews",
    );

    return context.json(await removePreview(deps, previewId, ownerUserId));
  });
}
