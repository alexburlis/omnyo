import type { Hono } from "hono";
import { ApiError } from "../errors.js";

export function registerSkillsRegistryRoutes(app: Hono): void {
  app.post("/skills-registry/installed", (context) =>
    context.json({ installed: false }),
  );

  app.all("/skills-registry", disabled);
  app.all("/skills-registry/*", disabled);
}

function disabled(): never {
  throw new ApiError(
    403,
    "skills_registry_disabled",
    "The skills.sh registry is disabled.",
  );
}
