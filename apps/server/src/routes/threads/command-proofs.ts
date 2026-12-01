import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../../errors.js";
import { getRequestPrincipal } from "../../request-context.js";
import { requirePublicThread } from "../../services/lib/entity-lookup.js";
import type { AppDeps } from "../../types.js";
import { lookupCommandProofs } from "../../services/threads/command-proofs.js";

export function registerThreadCommandProofRoutes(
  app: Hono,
  deps: Pick<AppDeps, "db">,
): void {
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  post(publicApiRoutes.threads.commandProofs, (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    return context.json(lookupCommandProofs(deps.db, thread.id, input));
  });
}
