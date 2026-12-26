import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Context, Hono } from "hono";
import { getRequestCallerSurface } from "../caller-surface.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import { ApiError } from "../errors.js";
import { getRequestAuthSource, requireOwnerRole } from "../request-context.js";
import {
  authorizeAutomaticAccess,
  authorizeAutomation,
  decideMachineAccess,
  machineAccessState,
  revokeMachineAccess,
  setCrossProjectCommands,
} from "../services/hosts/machine-access.js";
import type { AppDeps } from "../types.js";

export function registerMachineAccessRoutes(app: Hono, deps: AppDeps) {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.machineAccess;

  function owner(context: Pick<Context<{}>, "get" | "req" | "header">) {
    const principal = requireOwnerRole(context, "manage machine access");
    const auth = getRequestAuthSource(context);

    if (
      getRequestCallerSurface(context) !== "app" ||
      (auth !== "local-owner" && auth !== "gate-session")
    )
      throw new ApiError(
        403,
        "forbidden",
        "Only the signed-in owner can manage machine access in Omnyo.",
      );

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem)
      throw new ApiError(problem.status, "forbidden_origin", problem.error);
    context.header("Cache-Control", "no-store");

    return principal.userId;
  }

  get(routes.list, (context, query) =>
    context.json(
      machineAccessState(deps, owner(context), query?.pending === "true"),
    ),
  );
  post(routes.crossProject, (context, input) => {
    setCrossProjectCommands(deps, owner(context), input);

    return context.json({ ok: true as const });
  });
  post(routes.decide, (context, { id, decision }) => {
    decideMachineAccess(deps, owner(context), id, decision);

    return context.json({ ok: true as const });
  });
  post(routes.automatic, (context, { targetHostId }) => {
    authorizeAutomaticAccess(deps, owner(context), targetHostId);

    return context.json({ ok: true as const });
  });
  post(routes.authorize, (context, input) => {
    authorizeAutomation(deps, owner(context), input);

    return context.json({ ok: true as const });
  });
  post(routes.revoke, (context, { id }) => {
    revokeMachineAccess(deps, owner(context), id);

    return context.json({ ok: true as const });
  });
}
