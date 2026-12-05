import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  gitHubAppRepositoriesSchema,
  gitHubCustomAppSchema,
} from "@omnyo/server-contract/github-app";
import { GitHubAppError } from "@omnyo/server-contract/github-app-issuer";
import { z } from "zod";
import { ApiError } from "../errors.js";
import {
  assertNotThreadCaller,
  getRequestAuthSource,
  requireWorkspaceManager,
} from "../request-context.js";
import type { GitHubAppIntegration } from "../services/github-app/provider.js";

export function registerGitHubAppRoutes(
  parent: Hono,
  integration: GitHubAppIntegration,
) {
  const app = new Hono();
  app.onError((err, c) => {
    if (err instanceof ApiError) return err.toResponse();

    if (err instanceof GitHubAppError)
      return c.json({ code: err.code, message: err.code }, err.status);

    return c.json(
      {
        code: "github_app_unavailable",
        message: "GitHub App connection unavailable",
      },
      502,
    );
  });
  app.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    const source = getRequestAuthSource(c);

    if (source !== "local-owner" && source !== "gate-session")
      throw new ApiError(403, "forbidden", "A workspace session is required");
    requireWorkspaceManager(c, "manage GitHub integrations");
    assertNotThreadCaller(c, "manage GitHub integrations");

    if (c.req.path.endsWith("/custom") && source !== "local-owner")
      throw new ApiError(
        403,
        "forbidden",
        "Configure custom GitHub App credentials directly on the local server",
      );

    await next();
  });
  app.use("*", bodyLimit({ maxSize: 64 * 1024 }));
  app.get("/status", async (c) => c.json(await integration.status()));
  app.post("/install", async (c) => {
    const input = z
      .object({ repositories: gitHubAppRepositoriesSchema })
      .strict()
      .safeParse(await c.req.json().catch(() => null));

    if (!input.success)
      throw new ApiError(
        400,
        "invalid_repositories",
        "Select one or more GitHub repositories",
      );

    return c.json({
      url: await integration.installUrl(input.data.repositories),
    });
  });
  app.put("/custom", async (c) => {
    const input = gitHubCustomAppSchema.safeParse(
      await c.req.json().catch(() => null),
    );

    if (!input.success)
      throw new ApiError(
        400,
        "invalid_github_app",
        "Invalid custom GitHub App configuration",
      );
    await integration.configure(input.data);

    return c.body(null, 204);
  });
  app.delete("/custom", async (c) => {
    await integration.remove();

    return c.body(null, 204);
  });
  app.post("/reconcile", async (c) => c.json(await integration.status(true)));
  parent.route("/github-app", app);
}
