import {
  typedRoutes,
  publicApiRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { assertNotMachineGate } from "../request-context.js";
import { ApiError } from "../errors.js";
import type { WebUpdateService } from "../services/system/web-update.js";

export function registerWebUpdateRoutes(app: Hono, service: WebUpdateService) {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.system;

  const authorize = (context: Parameters<typeof assertNotMachineGate>[0]) => {
    assertNotMachineGate(context, "publish the web interface", {
      code: "forbidden",
    });
  };

  get(routes.webAssets, async (context) => {
    const manifest = await service.assetManifest();

    if (manifest === null)
      throw new ApiError(
        404,
        "not_found",
        "This server is not serving a built web interface.",
      );

    const etag = `"${manifest.generation}"`;
    context.header("cache-control", "no-cache");
    context.header("etag", etag);

    if (context.req.header("if-none-match") === etag)
      return context.body(null, 304);

    return context.json(manifest);
  });

  get(routes.webUpdateStatus, async (context) => {
    authorize(context);

    return context.json(await service.status());
  });
  post(routes.webUpdateBegin, async (context, input) => {
    authorize(context);

    return context.json(await service.begin(input, context.req.raw.signal));
  });
  post(routes.webUpdateUpload, async (context, input) => {
    authorize(context);

    return context.json(await service.upload(input));
  });
  post(routes.webUpdateUploadBatch, async (context, input) => {
    authorize(context);

    return context.json(await service.uploadBatch(input));
  });
  post(routes.webUpdateApply, async (context, input) => {
    authorize(context);

    return context.json(await service.apply(input));
  });
  post(routes.webUpdateAbort, async (context, input) => {
    authorize(context);

    return context.json(await service.abort(input.uploadId));
  });
  post(routes.webUpdateRollback, async (context, input) => {
    authorize(context);

    return context.json(await service.rollback(input));
  });
}
