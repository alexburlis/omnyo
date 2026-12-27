import { getEnvironment, getThread } from "@omnyo/db";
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
import { withMachineAccess } from "../services/hosts/machine-access.js";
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
  post(routes.register, async (context, payload) => {
    const thread = getThread(deps.db, payload.threadId);

    const environment = thread?.environmentId
      ? getEnvironment(deps.db, thread.environmentId)
      : undefined;

    const run = async () =>
      context.json(
        registerPreview(deps, payload, getRequestPrincipal(context).userId),
        201,
      );

    if (environment?.hostId !== undefined) {
      return withMachineAccess(
        context,
        deps,
        environment.hostId,
        "command",
        "register previews",
        `register preview ${payload.url}`,
        run,
      );
    }

    return run();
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
    const preview = requirePreview(deps, previewId, ownerUserId);

    return withMachineAccess(
      context,
      deps,
      preview.hostId,
      "inspect",
      "inspect previews",
      `inspect preview ${previewId}`,
      async () =>
        context.json(await previewStatus(deps, previewId, ownerUserId)),
    );
  });
  post(routes.restart, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const previewId = context.req.param("previewId");
    const preview = requirePreview(deps, previewId, ownerUserId);

    const actingThreadId =
      getVerifiedCallerThreadId(context)?.trim() ||
      payload.threadId?.trim() ||
      null;

    return withMachineAccess(
      context,
      deps,
      preview.hostId,
      "command",
      "restart previews",
      `restart preview ${previewId}`,
      async () =>
        context.json(
          await restartPreview(
            deps,
            previewId,
            payload.requestId,
            actingThreadId,
            ownerUserId,
            { force: payload.force === true },
          ),
        ),
    );
  });
  del(routes.remove, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const previewId = context.req.param("previewId");
    const preview = requirePreview(deps, previewId, ownerUserId);

    return withMachineAccess(
      context,
      deps,
      preview.hostId,
      "command",
      "remove previews",
      `remove preview ${previewId}`,
      async () =>
        context.json(await removePreview(deps, previewId, ownerUserId)),
    );
  });
}
