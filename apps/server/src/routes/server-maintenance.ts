import type { Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import { ApiError } from "../errors.js";
import { assertNotMachineGate } from "../request-context.js";
import type { ServerMaintenance } from "../services/maintenance/server-maintenance.js";

export function registerServerMaintenanceRoutes(
  app: Hono,
  maintenance: ServerMaintenance,
): void {
  const guard = async (
    context: Parameters<typeof assertNotMachineGate>[0],
    next: () => Promise<void>,
  ) => {
    assertNotMachineGate(context, "control server maintenance", {
      forbidAuthorization: true,
    });
    await next();
  };

  app.use("/server/maintenance", guard);
  app.use("/server/maintenance/*", guard);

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
