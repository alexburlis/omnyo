import { generateKeyPairSync, randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { gitHubAppTokenRequestSchema } from "../src/github-app.js";
import {
  GitHubAppClient,
  OPERATION_PERMISSIONS,
} from "../src/github-app-issuer.js";

it("pins retention to one repository with read-only refs and PRs", async () => {
  const { operation, repository } = gitHubAppTokenRequestSchema.parse({
    repository: "owner/repo",
    operation: "git-retention-read",
    runId: "workspace-github-retention",
  });

  const permissions = {
    metadata: "read",
    contents: "read",
    pull_requests: "read",
  };

  const now = Date.now();

  const client = new GitHubAppClient(
    {
      appId: "7",
      appSlug: "sample-app",
      privateKey: generateKeyPairSync("rsa", { modulusLength: 2048 })
        .privateKey,
    },
    () => now,
    async (_, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        repositories: ["repo"],
        permissions,
      });

      return Response.json({
        token: randomBytes(32).toString("hex"),
        expires_at: new Date(now + 3_600_000).toISOString(),
        repositories: [{ id: 901, full_name: repository }],
        permissions,
      });
    },
  );

  await client.issue(501, repository, operation, 901);
  expect(OPERATION_PERMISSIONS.discovery).not.toHaveProperty("contents");
  expect(OPERATION_PERMISSIONS["pr-read"]).not.toHaveProperty("contents");
  await expect(client.issue(501, repository, operation, 902)).rejects.toThrow();
});
