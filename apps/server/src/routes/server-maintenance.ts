import type { Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import { ApiError } from "../errors.js";
import { getGateAuthKind } from "../request-context.js";
import type { ServerMaintenance } from "../services/maintenance/server-maintenance.js";

export function registerServerMaintenanceRoutes(
  app: Hono,
  maintenance: ServerMaintenance,
): void {
  app.use("/server/maintenance", async (context, next) => {
    if (
      getGateAuthKind(context) === "machine" ||
      context.req.header("authorization") !== undefined
    )
      throw new ApiError(
        403,
        "machine_host_management_forbidden",
        "Machine credentials cannot control server maintenance",
      );
    await next();
  });
  app.use("/server/maintenance/*", async (context, next) => {
    if (
      getGateAuthKind(context) === "machine" ||
      context.req.header("authorization") !== undefined
    )
      throw new ApiError(
        403,
        "machine_host_management_forbidden",
        "Machine credentials cannot control server maintenance",
      );
    await next();
  });

  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  get(publicApiRoutes.server.maintenanceStatus, (context) =>
    context.json(maintenance.status()),
  );
  get(publicApiRoutes.server.runtimeIdentity, (context) =>
    context.json({ runtimeId: maintenance.getRuntimeId() }),
  );
  post(publicApiRoutes.server.maintenanceAcquire, async (context, input) =>
    context.json(await maintenance.acquire(input)),
  );
  post(publicApiRoutes.server.maintenancePrepare, async (context, input) =>
    context.json(await maintenance.prepare(input)),
  );
  post(publicApiRoutes.server.maintenanceRelease, async (context, input) =>
    context.json(await maintenance.release(input)),
  );
}
