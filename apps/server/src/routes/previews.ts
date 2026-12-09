import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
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
  post(routes.register, (context, payload) =>
    context.json(
      registerPreview(deps, payload, getRequestPrincipal(context).userId),
      201,
    ),
  );
  get(routes.list, (context, query) =>
    context.json(
      listPreviews(deps, query.threadId, getRequestPrincipal(context).userId),
    ),
  );
  get(routes.get, (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    return context.json(
      publicPreview(
        deps,
        requirePreview(deps, context.req.param("previewId"), ownerUserId),
      ),
    );
  });
  get(routes.status, async (context) =>
    context.json(
      await previewStatus(
        deps,
        context.req.param("previewId"),
        getRequestPrincipal(context).userId,
      ),
    ),
  );
  post(routes.restart, async (context, payload) => {
    const actingThreadId =
      getVerifiedCallerThreadId(context)?.trim() ||
      payload.threadId?.trim() ||
      null;

    return context.json(
      await restartPreview(
        deps,
        context.req.param("previewId"),
        payload.requestId,
        actingThreadId,
        getRequestPrincipal(context).userId,
        { force: payload.force === true },
      ),
    );
  });
  del(routes.remove, async (context) =>
    context.json(
      await removePreview(
        deps,
        context.req.param("previewId"),
        getRequestPrincipal(context).userId,
      ),
    ),
  );
}
