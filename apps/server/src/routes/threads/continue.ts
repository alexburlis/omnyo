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
} from "../../request-context.js";
import type { AppDeps } from "../../types.js";
import { createThreadContinuationFromRequest } from "../../services/threads/thread-continue-in-own-chat.js";
import { toThreadResponseFromThread } from "../../services/threads/thread-runtime-display.js";
import { requestInboxActor } from "../inbox.js";

export function registerThreadContinueRoutes(app: Hono, deps: AppDeps): void {
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  post(publicApiRoutes.threads.continueInOwnChat, async (context, request) => {
    assertNotMachineGate(context, "continue a shared chat");
    assertNotThreadCaller(context, "continue a shared chat");

    if (getRequestAuthSource(context) === "daemon-run")
      throw new ApiError(
        403,
        "forbidden",
        "Run credentials cannot continue a shared chat",
      );

    const thread = await createThreadContinuationFromRequest(deps, {
      sourceThreadId: context.req.param("id"),
      principal: getRequestPrincipal(context),
      actor: requestInboxActor(context),
      request,
    });

    return context.json(toThreadResponseFromThread(deps, { thread }), 201);
  });
}
