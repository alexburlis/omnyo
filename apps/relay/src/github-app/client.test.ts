import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubAppClient, OPERATION_PERMISSIONS } from "./client.js";

const now = Date.UTC(2026, 10, 1);

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const config = { appId: "7", appSlug: "sample-app", privateKey };

const opaque = randomBytes(32).toString("hex");

function tokenResponse(overrides: Record<string, unknown> = {}) {
  return {
    token: opaque,
    expires_at: new Date(now + 3_600_000).toISOString(),
    permissions: OPERATION_PERMISSIONS.clone,
    repositories: [{ id: 901, full_name: "sample-org/project" }],
    ...overrides,
  };
}

describe("GitHub App issuer boundaries", () => {
  it.each([
    ["expired token", { expires_at: new Date(now).toISOString() }],
    ["invalid time", { expires_at: "invalid" }],
    [
      "excessive lifetime",
      { expires_at: new Date(now + 24 * 3_600_000).toISOString() },
    ],
    [
      "unexpected permission",
      {
        permissions: {
          ...OPERATION_PERMISSIONS.clone,
          administration: "write",
        },
      },
    ],
    ["missing permission", { permissions: { metadata: "read" } }],
    [
      "different repository",
      { repositories: [{ id: 901, full_name: "sample-org/other" }] },
    ],
    [
      "replacement repository",
      { repositories: [{ id: 902, full_name: "sample-org/project" }] },
    ],
    [
      "additional repository",
      {
        repositories: [
          { id: 901, full_name: "sample-org/project" },
          { id: 902, full_name: "sample-org/other" },
        ],
      },
    ],
  ])("rejects %s", async (_, overrides) => {
    const client = new GitHubAppClient(
      config,
      () => now,
      async () => Response.json(tokenResponse(overrides)),
    );

    await expect(
      client.issue(501, "sample-org/project", "clone", 901),
    ).rejects.toThrow();
  });

  it("discovers the exact repository ID using only metadata permission", async () => {
    let requested: unknown;

    const client = new GitHubAppClient(
      config,
      () => now,
      async (_, init) => {
        requested = JSON.parse(String(init?.body));

        return Response.json(
          tokenResponse({ permissions: { metadata: "read" } }),
        );
      },
    );

    expect(await client.identifyRepository(501, "sample-org/project")).toBe(
      901,
    );
    expect(requested).toEqual({
      repositories: ["project"],
      permissions: { metadata: "read" },
    });
  });

  it.each([
    { id: 502, app_id: 7, app_slug: "sample-app" },
    { id: 501, app_id: 8, app_slug: "sample-app" },
    { id: 501, app_id: 7, app_slug: "other-app" },
  ])("rejects mismatched installation identity", async (identity) => {
    const client = new GitHubAppClient(
      config,
      () => now,
      async () =>
        Response.json({
          ...identity,
          account: { id: 801, login: "sample-org" },
          suspended_at: null,
        }),
    );

    await expect(client.installation(501)).rejects.toThrow(
      "github-installation-mismatch",
    );
  });

  it("keeps rate limiting distinct from a revoked repository", async () => {
    const client = new GitHubAppClient(
      config,
      () => now,
      async () =>
        new Response(null, {
          status: 403,
          headers: { "x-ratelimit-remaining": "0" },
        }),
    );

    await expect(
      client.repository(501, "sample-org/project"),
    ).rejects.toMatchObject({ code: "github-rate-limited", status: 429 });
  });
});
