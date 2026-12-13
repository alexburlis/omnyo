import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import {
  assertNotMachineGate,
  assertNotThreadCaller,
  requireOwnerRole,
  getRequestAuthSource,
} from "../request-context.js";
import { repositoryAction } from "../services/environments/repository-members.js";

export function registerRepositoryMemberRoutes(app: Hono, deps: AppDeps) {
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.environments;
  post(routes.repositories, async (context, action) => {
    const purpose = "manage repository members";
    const owner = requireOwnerRole(context, purpose);
    assertNotMachineGate(context, purpose, { forbidAuthorization: true });
    assertNotThreadCaller(context, purpose);

    if (getRequestAuthSource(context) === "daemon-run")
      throw new ApiError(
        403,
        "forbidden",
        "Use the owner app to manage repositories.",
      );

    context.header("Cache-Control", "private, no-store");

    return context.json(
      await repositoryAction(
        deps,
        context.req.param("id"),
        owner.userId,
        action,
        context.req.raw.signal,
      ),
    );
  });
}
