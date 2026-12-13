import {
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findServerByCredential } from "../account/api.js";
import {
  SERVER_CREDENTIAL_HEADER,
  serverCredentialFromHeaders,
  sha256HexSync,
} from "../connect-db/index.js";
import { openRelayDatabase, type RelayDatabase } from "../db.js";
import { sourceMigrationDirectories } from "../migrations.js";
import {
  createAppJwt,
  githubAppConfigFromEnv,
  OPERATION_PERMISSIONS,
} from "./client.js";
import { createGitHubAppRoutes } from "./routes.js";
import { createSetup } from "./store.js";

const BASE = "/api/v1/github-app";

const ORIGIN = "https://relay.example";

const T0 = Date.UTC(2026, 10, 1);

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });

let database: RelayDatabase;

let app: ReturnType<typeof createGitHubAppRoutes>;

let credential: string;

let token: string;

let secret: string;

let env: NodeJS.ProcessEnv;

let clock: number;

let githubCalls: number;

let removed: Set<string>;

let suspended: boolean;

let beforeMint: (() => Promise<void>) | undefined;

let beforeVerify: (() => Promise<void>) | undefined;

let repositoryId: number;

let deniedStatus: number | undefined;

let organizationAdmin: boolean;

let personalInstallation: boolean;

let userVerifyAuthorization: string | undefined;

let tokenResolver:
  | ((input: { userId: string; accountId: string }) => Promise<string | null>)
  | undefined;

let minted: Array<{
  repositories: string[];
  permissions: Record<string, string>;
}>;

beforeEach(() => {
  database = openRelayDatabase(":memory:", sourceMigrationDirectories());
  clock = T0;
  githubCalls = 0;
  credential = randomBytes(32).toString("hex");
  token = randomBytes(32).toString("hex");
  secret = randomBytes(32).toString("hex");
  env = {
    GITHUB_APP_ID: "7",
    GITHUB_APP_SLUG: "sample-app",
    GITHUB_APP_PRIVATE_KEY: pair.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    GITHUB_APP_WEBHOOK_SECRET: secret,
  };
  removed = new Set();
  suspended = false;
  beforeMint = undefined;
  beforeVerify = undefined;
  repositoryId = 901;
  deniedStatus = undefined;
  organizationAdmin = false;
  personalInstallation = false;
  userVerifyAuthorization = undefined;
  tokenResolver = undefined;
  minted = [];

  for (const user of ["owner", "admin", "member"]) {
    database.db.run(
      sql`INSERT INTO user (id, name, email, created_at, updated_at) VALUES (${user}, ${user}, ${`${user}@example.invalid`}, ${T0}, ${T0})`,
    );
    database.db.run(
      sql`INSERT INTO account (id, account_id, provider_id, user_id, access_token, created_at, updated_at) VALUES (${user}, ${user === "owner" ? "101" : user === "admin" ? "102" : "103"}, 'github', ${user}, ${randomBytes(32).toString("hex")}, ${T0}, ${T0})`,
    );
  }

  database.db.run(
    sql`INSERT INTO server (id, user_id, name, subdomain, credential_hash, created_at) VALUES ('workspace', 'owner', 'Workspace', 'workspace', ${sha256HexSync(credential)}, ${T0})`,
  );
  database.db.run(
    sql`INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, joined_at) VALUES ('workspace', 'admin', 'admin', 'owner', ${T0}), ('workspace', 'member', 'member', 'owner', ${T0})`,
  );
  app = createGitHubAppRoutes({
    db: database.db,
    appUrl: ORIGIN,
    now: () => clock,
    env,
    auth: {
      handler: async () =>
        Response.json({ url: "https://github.com/login/oauth/authorize" }),
      getProviderAccessToken: async (accountInput) => {
        if (tokenResolver) return tokenResolver(accountInput);

        return (
          database.db.get<{ access_token: string | null }>(
            sql`SELECT access_token FROM account WHERE id = ${accountInput.accountId} AND user_id = ${accountInput.userId}`,
          )?.access_token ?? null
        );
      },
      resolveSession: async (headers) => {
        const user = headers.get("x-test-user");

        if (!user) return null;

        return {
          session: {
            id: "session",
            userId: user,
            expiresAt: new Date(clock + 60_000),
            updatedAt: new Date(clock),
          },
          user: {
            id: user,
            name: user,
            email: `${user}@example.invalid`,
            image: null,
            githubLogin: user,
          },
          setCookies: [],
        };
      },
    },
    authenticateServer: async (c) => {
      const srv = await findServerByCredential(
        database.db,
        serverCredentialFromHeaders(c.req.raw.headers),
      );

      return srv
        ? { srv }
        : {
            response: Response.json({ error: "unauthorized" }, { status: 401 }),
          };
    },
    fetch: async (input, init) => {
      githubCalls++;
      const path = new URL(String(input)).pathname;

      const installation = {
        id: 501,
        app_id: 7,
        app_slug: "sample-app",
        account: {
          id: personalInstallation ? 101 : 801,
          login: "sample-org",
          type: personalInstallation ? "User" : "Organization",
        },
        suspended_at: suspended ? new Date(clock).toISOString() : null,
      };

      if (path === "/user") {
        userVerifyAuthorization =
          new Headers(init?.headers).get("authorization") ?? undefined;
        await beforeVerify?.();

        return Response.json({ id: 101 });
      }

      if (path === "/app/installations/501") return Response.json(installation);

      if (path === "/user/memberships/orgs/sample-org")
        return organizationAdmin
          ? Response.json({
              state: "active",
              role: "admin",
              organization: { id: 801 },
            })
          : new Response(null, { status: 403 });

      if (path.startsWith("/repos/"))
        return deniedStatus !== undefined
          ? new Response(null, { status: deniedStatus })
          : removed.has(path.slice(7, -13))
            ? new Response(null, { status: 404 })
            : Response.json(installation);

      if (path === "/app/installations/501/access_tokens") {
        const body = JSON.parse(String(init?.body));
        minted.push(body);

        if (body.permissions.contents) await beforeMint?.();

        return Response.json({
          token,
          expires_at: new Date(clock + 3_600_000).toISOString(),
          permissions: body.permissions,
          repositories: body.repositories.map((name: string) => ({
            id: repositoryId,
            full_name: `sample-org/${name}`,
          })),
        });
      }

      throw new Error(`Unexpected endpoint ${path}`);
    },
  });
});

afterEach(() => database.close());

function hit(path: string, body?: unknown, user?: string) {
  return app.request(`${ORIGIN}${BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      [SERVER_CREDENTIAL_HEADER]: credential,
      ...(user ? { "x-test-user": user } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function delivery(
  event = "installation",
  extra: Record<string, unknown> = {},
  senderId = 101,
  deliveryId = randomUUID(),
) {
  const body = JSON.stringify({
    action: "created",
    installation: {
      id: 501,
      app_id: 7,
      account: { id: 801, login: "sample-org" },
      created_at: new Date(clock).toISOString(),
    },
    repositories: [{ id: 901, full_name: "sample-org/project" }],
    sender: { id: senderId },
    ...extra,
  });

  return app.request(`${ORIGIN}${BASE}/webhook`, {
    method: "POST",
    headers: {
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      "content-type": "application/json",
    },
    body,
  });
}

async function setup() {
  const response = await hit(
    "/install/start",
    { serverId: "workspace", repositories: ["sample-org/project"] },
    "owner",
  );

  expect(response.status).toBe(200);
  const value = await response.json();

  return value.state as string;
}

async function connect() {
  const state = await setup();
  expect((await delivery()).status).toBe(202);
  expect(
    (
      await hit(
        `/callback?state=${state}&installation_id=501`,
        undefined,
        "owner",
      )
    ).status,
  ).toBe(200);
  expect(await (await hit("/status")).json()).toMatchObject({
    connected: true,
    repositories: ["sample-org/project"],
  });
}

describe("GitHub App relay", () => {
  it("signs RS256 JWTs using runtime keys and bounded timestamps", () => {
    const config = githubAppConfigFromEnv(env);
    expect(config).not.toBeNull();

    if (!config) throw new Error("missing config");
    const parts = createAppJwt(config, clock).split(".");
    expect(
      JSON.parse(Buffer.from(parts[0] ?? "", "base64url").toString()),
    ).toEqual({ alg: "RS256", typ: "JWT" });
    expect(
      JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString()),
    ).toEqual({ iss: "7", iat: clock / 1000 - 60, exp: clock / 1000 + 540 });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(parts.slice(0, 2).join(".")),
        pair.publicKey,
        Buffer.from(parts[2] ?? "", "base64url"),
      ),
    ).toBe(true);
  });

  it("requires a signed installer proof independently of callback parameters", async () => {
    const state = await setup();
    await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: false,
    });
    await delivery("installation", {}, 102);
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: false,
    });
  });

  it("joins a delayed signed event to the pending callback durably", async () => {
    const state = await setup();
    await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );
    await delivery();
    expect(await (await hit("/reconcile", {})).json()).toMatchObject({
      connected: true,
    });
  });

  it("recovers a missed installation event using verified organization administration", async () => {
    organizationAdmin = true;
    const state = await setup();
    expect(
      (
        await hit(
          `/callback?state=${state}&installation_id=501`,
          undefined,
          "owner",
        )
      ).status,
    ).toBe(200);
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: true,
      repositories: ["sample-org/project"],
    });
    const next = await setup();
    expect(
      (
        await hit(
          `/callback?state=${next}&installation_id=501`,
          undefined,
          "owner",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "clone",
          runId: "run-one",
        })
      ).status,
    ).toBe(200);
  });

  it("recovers a missed installation event for the verified personal GitHub owner", async () => {
    personalInstallation = true;
    const state = await setup();
    expect(
      (
        await hit(
          `/callback?state=${state}&installation_id=501`,
          undefined,
          "owner",
        )
      ).status,
    ).toBe(200);
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: true,
    });
  });

  it("rejects stale installations, another user's nonce, and members", async () => {
    const state = await setup();
    expect(
      (
        await hit(
          `/callback?state=${state}&installation_id=501`,
          undefined,
          "admin",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await hit(
          "/install/start",
          { serverId: "workspace", repositories: ["sample-org/project"] },
          "member",
        )
      ).status,
    ).toBe(403);
    await delivery("installation", {
      installation: {
        id: 501,
        app_id: 7,
        account: { id: 801, login: "sample-org" },
        created_at: new Date(T0 - 60_000).toISOString(),
      },
    });
    await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: false,
    });
  });

  it("rejects forged webhooks and deduplicates signed delivery IDs", async () => {
    expect((await hit("/webhook", {})).status).toBe(401);
    const id = randomUUID();
    expect((await delivery("installation", {}, 101, id)).status).toBe(202);
    expect(await (await delivery("installation", {}, 101, id)).json()).toEqual({
      accepted: true,
      duplicate: true,
    });
    expect(
      (await delivery("installation", { action: "deleted" }, 101, id)).status,
    ).toBe(409);
    expect(
      database.db.get<{ count: number }>(
        sql`SELECT count(*) AS count FROM github_app_delivery`,
      )?.count,
    ).toBe(1);
  });

  it("pins discovery to the installed GitHub App and immutable repository", async () => {
    await connect();

    const response = await hit("/token", {
      repository: "sample-org/project",
      operation: "discovery",
      runId: "github-mentions",
    });

    expect(response.status).toBe(200);
    const { appId, installationId, repositoryId } = await response.json();
    expect({ appId, installationId, repositoryId }).toEqual({
      appId: "7",
      installationId: 501,
      repositoryId: 901,
    });
    expect(minted.at(-1)?.permissions).toEqual(OPERATION_PERMISSIONS.discovery);
  });

  it("issues only an explicitly scoped repository and operation with an audit record", async () => {
    await connect();

    const response = await hit("/token", {
      repository: "sample-org/project",
      operation: "pr-read",
      runId: "run-one",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      token,
      expiresAt: new Date(clock + 3_600_000).toISOString(),
      appId: "7",
      appSlug: "sample-app",
      installationId: 501,
      repositoryId: 901,
    });
    expect(minted.at(-1)).toEqual({
      repositories: ["project"],
      permissions: OPERATION_PERMISSIONS["pr-read"],
    });
    expect(
      database.db.get(
        sql`SELECT 1 FROM github_app_token_issuance WHERE run_id = 'run-one' AND repository = 'sample-org/project'`,
      ),
    ).toBeDefined();
    expect(
      (
        await hit("/token", {
          repository: "sample-org/other",
          operation: "publish",
          runId: "run-one",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "admin",
          runId: "run-one",
        })
      ).status,
    ).toBe(400);
  });

  it("denies revoked server credentials and a revocation arriving during mint", async () => {
    await connect();
    beforeMint = async () => {
      await delivery("installation", { action: "deleted" });
    };

    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "clone",
          runId: "run-one",
        })
      ).status,
    ).toBe(409);
    expect(
      database.db.get<{ count: number }>(
        sql`SELECT count(*) AS count FROM github_app_token_issuance`,
      )?.count,
    ).toBe(0);
    database.db.run(
      sql`UPDATE server SET revoked_at = ${clock} WHERE id = 'workspace'`,
    );
    expect((await hit("/status")).status).toBe(401);
  });

  it("prunes removed repositories and requires setup to grant them again", async () => {
    await connect();
    removed.add("sample-org/project");
    expect(await (await hit("/reconcile", {})).json()).toMatchObject({
      repositories: [],
    });
    removed.clear();
    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "clone",
          runId: "run-one",
        })
      ).status,
    ).toBe(403);
  });

  it("keeps status cheap and permission failures recoverable", async () => {
    await connect();
    const before = minted.length;
    expect((await hit("/status")).status).toBe(200);
    expect(minted.length).toBe(before);
    deniedStatus = 403;
    expect((await hit("/reconcile", {})).status).toBe(403);
    deniedStatus = undefined;
    expect(await (await hit("/status")).json()).toMatchObject({
      repositories: ["sample-org/project"],
    });
    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "clone",
          runId: "run-one",
        })
      ).status,
    ).toBe(200);
  });

  it("rejects a new repository under an old authorized name", async () => {
    await connect();
    repositoryId = 902;
    expect(await (await hit("/reconcile", {})).json()).toMatchObject({
      repositories: [],
    });
    expect(
      (
        await hit("/token", {
          repository: "sample-org/project",
          operation: "clone",
          runId: "run-one",
        })
      ).status,
    ).toBe(403);
  });

  it("rejects nonce replacement and expiration during identity verification", async () => {
    const state = await setup();
    await delivery();
    beforeVerify = async () => {
      createSetup(database.db, {
        serverId: "workspace",
        userId: "owner",
        githubUserId: 101,
        repositories: ["sample-org/project"],
        now: clock,
      });
    };

    await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: false,
    });
    beforeVerify = undefined;
    const next = await setup();
    beforeVerify = async () => {
      clock += 16 * 60_000;
    };

    expect(
      (
        await hit(
          `/callback?state=${next}&installation_id=501`,
          undefined,
          "owner",
        )
      ).status,
    ).toBe(400);
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: false,
    });
  });

  it("caps streamed webhook bytes before parsing", async () => {
    const response = await app.request(`${ORIGIN}${BASE}/webhook`, {
      method: "POST",
      headers: { "content-length": "1" },
      body: new Uint8Array(512 * 1024 + 1),
    });

    expect(response.status).toBe(413);
    expect(
      database.db.get<{ count: number }>(
        sql`SELECT count(*) AS count FROM github_app_delivery`,
      )?.count,
    ).toBe(0);
  });

  it("carries bounded hints without forwarding content or rechecking a quiet stream", async () => {
    await connect();
    const repo = { id: 901, full_name: "sample-org/project" };
    const first = await (await hit("/events")).json();
    expect(first.reconcileRequired).toBe(true);

    const cursor = new URLSearchParams({
      after: String(first.nextCursor),
      streamId: first.streamId,
      scopeId: first.scopeId,
      highWater: String(first.highWater),
    });

    const calls = githubCalls;
    const quiet = await (await hit("/events?" + cursor)).json();
    expect(quiet).toMatchObject({
      events: [],
      nextCursor: 1,
      highWater: 1,
      reconcileRequired: false,
    });
    expect(
      (
        await delivery("workflow_run", {
          repository: repo,
          workflow_run: { id: 55, run_attempt: 3 },
          pad: "x".repeat(450_000),
        })
      ).status,
    ).toBe(202);

    const mention = {
      repository: repo,
      issue: { number: 7 },
      comment: { id: 24, body: "private text" },
    };

    const deliveryId = randomUUID();
    expect(
      (await delivery("issue_comment", mention, 101, deliveryId)).status,
    ).toBe(202);
    expect(
      await (await delivery("issue_comment", mention, 101, deliveryId)).json(),
    ).toMatchObject({ duplicate: true });
    expect(
      (
        await delivery(
          "issue_comment",
          { ...mention, comment: { id: 24, body: "changed" } },
          101,
          deliveryId,
        )
      ).status,
    ).toBe(409);
    await delivery("pull_request_review_comment", {
      repository: repo,
      pull_request: { number: 7, head: { sha: "a".repeat(40) } },
      comment: { id: 25, pull_request_review_id: 17 },
    });
    await delivery("pull_request_review", {
      repository: repo,
      pull_request: { number: 7, head: { sha: "a".repeat(40) } },
      review: { id: 18 },
    });
    await delivery("issue_comment", {
      ...mention,
      repository: { ...repo, id: 999 },
    });
    const page = await (await hit("/events?" + cursor)).json();
    expect(page.nextCursor).toBe(6);
    expect(page.events).toMatchObject([
      { sequence: 2, workflowRunId: 55, runAttempt: 3 },
      { sequence: 3, commentId: 24, number: 7 },
      { sequence: 4, commentId: 25, reviewId: 17 },
      { sequence: 5, reviewId: 18 },
    ]);
    expect(JSON.stringify(page)).not.toContain("private text");
    expect(githubCalls).toBe(calls);
    clock = page.verifiedUntil;
    deniedStatus = 403;
    expect((await hit("/events?" + cursor)).status).toBe(403);
    expect(githubCalls).toBeGreaterThan(calls);
    deniedStatus = undefined;
    expect(await (await hit("/events?" + cursor)).json()).toMatchObject({
      reconcileRequired: true,
    });
  });

  it("preserves discarded positions across empty history and rotates a lost counter", async () => {
    await connect();
    const saved = await (await hit("/events")).json();

    const cursor = new URLSearchParams({
      after: "1",
      streamId: saved.streamId,
      scopeId: saved.scopeId,
      highWater: "1",
    });

    const payload = {
      repository: { id: 901, full_name: "sample-org/project" },
      issue: { number: 8 },
      comment: { id: 12 },
    };

    await delivery("issue_comment", payload);
    database.db.run(sql`DELETE FROM github_app_delivery`);
    await delivery("issue_comment", payload);
    const gap = await (await hit("/events?" + cursor)).json();
    expect(gap).toMatchObject({
      streamId: saved.streamId,
      reconcileRequired: true,
      highWater: 3,
      nextCursor: 3,
      events: [{ sequence: 3 }],
    });
    database.db.run(sql`DELETE FROM github_app_stream`);
    cursor.set("after", "3");
    cursor.set("highWater", "3");
    const reset = await (await hit("/events?" + cursor)).json();
    expect(reset.streamId).not.toBe(saved.streamId);
    expect(reset.reconcileRequired).toBe(true);
    await delivery("issue_comment", payload);
    expect(
      await (await hit("/events?after=3&streamId=" + reset.streamId)).json(),
    ).toMatchObject({ nextCursor: 4, events: [{ sequence: 4 }] });
  });

  it("invalidates verification on changes, permission events, suspension and removal", async () => {
    await connect();
    await hit("/events");
    const calls = githubCalls;
    database.db.run(sql`UPDATE github_app_connection SET revision=revision+1`);
    await hit("/events");
    expect(githubCalls).toBeGreaterThan(calls);
    await delivery("installation", { action: "new_permissions_accepted" });
    deniedStatus = 403;
    expect((await hit("/events")).status).toBe(403);
    deniedStatus = undefined;
    expect((await hit("/events")).status).toBe(200);
    await delivery("installation", { action: "suspend" });
    expect((await hit("/events")).status).toBe(403);
    await delivery("installation", { action: "unsuspend" });
    expect((await hit("/events")).status).toBe(200);
    await delivery("installation_repositories", {
      repositories_removed: [{ full_name: "sample-org/project" }],
    });
    expect((await hit("/events")).status).toBe(403);
  });

  it("offers existing authenticated account linking for email managers", async () => {
    database.db.run(sql`DELETE FROM account WHERE user_id = 'owner'`);

    const response = await hit(
      "/install?serverId=workspace&repositories=sample-org/project",
      undefined,
      "owner",
    );

    expect(await response.text()).toContain("Verify with GitHub");

    const linked = await app.request(`${ORIGIN}${BASE}/identity/start`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        "x-test-user": "owner",
      },
      body: new URLSearchParams({
        serverId: "workspace",
        repositories: "sample-org/project",
      }),
    });

    expect(linked.status).toBe(303);
    expect(linked.headers.get("location")).toBe(
      "https://github.com/login/oauth/authorize",
    );
  });

  it("filters durable signals to the workspace repository allowlist", async () => {
    await connect();
    await delivery("pull_request", {
      repository: { full_name: "sample-org/project" },
      pull_request: { number: 4, head: { sha: "a".repeat(40) } },
    });
    await delivery("issues", {
      repository: { full_name: "sample-org/other" },
      number: 9,
    });
    const response = await (await hit("/events?after=1")).json();
    expect(response.events).toEqual([
      {
        sequence: 2,
        event: "pull_request",
        action: "created",
        repository: "sample-org/project",
        number: 4,
        headSha: "a".repeat(40),
      },
    ]);
    expect(response.nextCursor).toBe(3);
    expect(response.reconcileRequired).toBe(true);
  });

  it("sends same-origin Referrer-Policy on install pages and no-referrer elsewhere", async () => {
    const linkedInstall = await hit(
      "/install?serverId=workspace&repositories=sample-org/project",
      undefined,
      "owner",
    );

    expect(linkedInstall.status).toBe(200);
    expect(linkedInstall.headers.get("referrer-policy")).toBe("same-origin");

    database.db.run(sql`DELETE FROM account WHERE user_id = 'owner'`);

    const verifyInstall = await hit(
      "/install?serverId=workspace&repositories=sample-org/project",
      undefined,
      "owner",
    );

    expect(verifyInstall.status).toBe(200);
    expect(verifyInstall.headers.get("referrer-policy")).toBe("same-origin");

    database.db.run(
      sql`INSERT INTO account (id, account_id, provider_id, user_id, access_token, created_at, updated_at) VALUES ('owner-2', '101', 'github', 'owner', ${randomBytes(32).toString("hex")}, ${T0}, ${T0})`,
    );

    const statusResponse = await hit("/status");
    expect(statusResponse.status).toBe(200);
    expect(statusResponse.headers.get("referrer-policy")).toBe("no-referrer");

    const state = await setup();
    expect((await delivery()).status).toBe(202);

    const callbackResponse = await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );

    expect(callbackResponse.status).toBe(200);
    expect(callbackResponse.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("decrypts Better Auth OAuth tokens via getProviderAccessToken during install setup", async () => {
    database.db.run(
      sql`UPDATE account SET access_token = 'encrypted-ciphertext' WHERE user_id = 'owner'`,
    );

    const calls: Array<{ userId: string; accountId: string }> = [];

    tokenResolver = async (accountInput) => {
      calls.push(accountInput);

      return "decrypted-github-token";
    };

    const response = await hit(
      "/install/start",
      { serverId: "workspace", repositories: ["sample-org/project"] },
      "owner",
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual([{ userId: "owner", accountId: "owner" }]);
    expect(userVerifyAuthorization).toBe("Bearer decrypted-github-token");
  });

  it("falls back to GitHub API verification when installation webhook has empty repositories", async () => {
    personalInstallation = true;
    const state = await setup();
    expect(
      (
        await delivery("installation", {
          installation: {
            id: 501,
            app_id: 7,
            account: { id: 101, login: "sample-org" },
            created_at: new Date(clock).toISOString(),
          },
          repositories: [],
        })
      ).status,
    ).toBe(202);

    const callbackResponse = await hit(
      `/callback?state=${state}&installation_id=501`,
      undefined,
      "owner",
    );

    expect(callbackResponse.status).toBe(200);
    expect(await (await hit("/status")).json()).toMatchObject({
      connected: true,
      repositories: ["sample-org/project"],
    });
  });

  function browse(path: string, user?: string) {
    return app.request(`${ORIGIN}${BASE}${path}`, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        ...(user ? { "x-test-user": user } : {}),
      },
    });
  }

  it("renders the install pages with a same-origin referrer meta and a scrollable repository list", async () => {
    const repositories = [
      "sample-org/project",
      "sample-org/api",
      "sample-org/web",
    ];

    const install = await browse(
      `/install?serverId=workspace&repositories=${repositories.join(",")}`,
      "owner",
    );

    expect(install.status).toBe(200);
    expect(install.headers.get("referrer-policy")).toBe("same-origin");
    const html = await install.text();
    expect(html).toContain('<meta name="referrer" content="same-origin">');
    expect(html).toContain("<h1>Connect GitHub App</h1>");
    expect(html).toContain('<span class="count">3 repositories</span>');
    expect(html).toContain('<ul class="repo-list" tabindex="0"');
    expect(html).toContain(
      '<span class="repo-owner">sample-org/</span><span class="repo-repo">api</span>',
    );
    expect(html).toContain('action="/api/v1/github-app/install/start"');
    expect(html).toContain(
      'name="repositories" value="sample-org/api,sample-org/project,sample-org/web"',
    );

    database.db.run(sql`DELETE FROM account WHERE user_id = 'owner'`);

    const verify = await browse(
      "/install?serverId=workspace&repositories=sample-org/project",
      "owner",
    );

    expect(verify.status).toBe(200);
    expect(verify.headers.get("referrer-policy")).toBe("same-origin");
    const verifyHtml = await verify.text();
    expect(verifyHtml).toContain(
      '<meta name="referrer" content="same-origin">',
    );
    expect(verifyHtml).toContain("Verify with GitHub");
    expect(verifyHtml).toContain('action="/api/v1/github-app/identity/start"');
  });

  it("renders the connected callback page with a no-referrer meta", async () => {
    const state = await setup();
    expect((await delivery()).status).toBe(202);

    const callback = await browse(
      `/callback?state=${state}&installation_id=501`,
      "owner",
    );

    expect(callback.status).toBe(200);
    expect(callback.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await callback.text();
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain("GitHub App connected");
    expect(html).toContain('href="/dashboard"');
  });

  it("answers browser visits to failed pages with an HTML page and API callers with JSON", async () => {
    const invalid = await browse("/install?serverId=workspace", "owner");

    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("content-type")).toContain("text/html");
    expect(invalid.headers.get("referrer-policy")).toBe("same-origin");
    expect(invalid.headers.get("cache-control")).toBe("no-store");
    const invalidHtml = await invalid.text();
    expect(invalidHtml).toContain(
      '<meta name="referrer" content="same-origin">',
    );
    expect(invalidHtml).toContain("This setup link is incomplete");
    expect(invalidHtml).toContain('href="/dashboard"');

    const signedOut = await browse("/callback?state=abc&installation_id=501");

    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("referrer-policy")).toBe("no-referrer");
    const signedOutHtml = await signedOut.text();
    expect(signedOutHtml).toContain(
      '<meta name="referrer" content="no-referrer">',
    );
    expect(signedOutHtml).toContain("Sign in to continue");

    const staleState = await browse(
      "/callback?state=unknown&installation_id=501",
      "owner",
    );

    expect(staleState.status).toBe(400);
    expect(await staleState.text()).toContain("<!doctype html>");

    const api = await hit("/install?serverId=workspace", undefined, "owner");

    expect(api.status).toBe(400);
    expect(await api.json()).toEqual({ error: "invalid-request" });

    const post = await app.request(`${ORIGIN}${BASE}/install/start`, {
      method: "POST",
      headers: {
        accept: "text/html",
        origin: ORIGIN,
        "content-type": "application/json",
        "x-test-user": "member",
      },
      body: JSON.stringify({
        serverId: "workspace",
        repositories: ["sample-org/project"],
      }),
    });

    expect(post.status).toBe(403);
    expect(await post.json()).toEqual({ error: "forbidden" });
  });
});
