import { join } from "node:path";
import {
  getAppSettings,
  setAppSettings,
  setProjectGitRemoteUrlIfMissing,
} from "@omnyo/db";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  setCallerHostScope,
  setRequestAuthSource,
  setRequestPrincipal,
  type RequestAuthSource,
  type RequestPrincipal,
} from "../../src/request-context.js";
import {
  OP_CONNECT_BROKER_CONFIG_FILE,
  registerBrokerRoutes,
} from "../../src/routes/broker.js";
import { registerMachineGitProvider } from "../../src/services/machines/git-credentials.js";
import { writeSecretFile } from "../../src/services/secret-storage/index.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("coordinator credential broker routes", () => {
  it("fails closed when unconfigured and enforces owner, sandbox, vault, and thread allowlists on /api/v1/broker/op/*", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "worker-a",
        name: "Worker A",
        platform: "darwin",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      setProjectGitRemoteUrlIfMissing(
        harness.db,
        harness.hub,
        project.id,
        "https://github.com/octocat/private.git",
      );

      const env = seedEnvironment(harness.deps, {
        projectId: project.id,
        hostId: host.id,
        path: "/work/repo",
      });

      const allowedThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: env.id,
      });

      const deniedThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: env.id,
      });

      const connectToken = "op_connect_fixture_secret_token";

      const requestedPaths: string[] = [];

      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );

        requestedPaths.push(url.pathname);

        if (url.pathname === "/op-connect/v1/vaults") {
          return new Response(
            JSON.stringify([
              { id: "vault-allowed", name: "Agent" },
              { id: "vault-private", name: "Private" },
            ]),
            { headers: { "content-type": "application/json" } },
          );
        }

        if (
          url.pathname === "/op-connect/v1/vaults/vault-allowed/items/item-1"
        ) {
          return new Response(
            JSON.stringify({ id: "item-1", title: "Deploy Token" }),
            { headers: { "content-type": "application/json" } },
          );
        }

        if (url.pathname === "/op-connect/v1/vaults/vault-allowed/items/leak") {
          return new Response(JSON.stringify({ value: connectToken }), {
            headers: { "content-type": "application/json" },
          });
        }

        return new Response("not found", { status: 404 });
      });

      const app = new Hono();

      let principal: RequestPrincipal = {
        userId: "local-owner",
        role: "owner",
      };

      let authSource: RequestAuthSource = "daemon-machine";
      let scopeHostId: string | null = host.id;

      app.use("*", async (c, next) => {
        setRequestPrincipal(c, principal);
        setRequestAuthSource(c, authSource);

        if (scopeHostId !== null) {
          setCallerHostScope(c, {
            source: "machine",
            allowedHostIds: new Set([scopeHostId]),
          });
        }

        await next();
      });

      const githubStub = {
        status: vi.fn(async () => ({
          mode: "none" as const,
          connected: false,
          appSlug: null,
          repositories: [],
          personalFallbackAllowed: false,
        })),
        issueReadToken: vi.fn(async () => "ghs_read_token"),
        issueScopedToken: vi.fn(async () => ({
          token: "ghs_scoped_token",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        })),
        installUrl: vi.fn(async () => "https://example.test/install"),
        configure: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
        clearTokenCache: vi.fn(),
        forPlugin: () => undefined,
      };

      const api = new Hono();
      registerBrokerRoutes(api, harness.deps, githubStub, { fetchImpl });
      app.route("/api/v1", api);

      const disabledRes = await app.request("/api/v1/broker/op/v1/vaults");
      expect(disabledRes.status).toBe(403);
      expect(await disabledRes.json()).toMatchObject({
        code: "op_broker_disabled",
      });

      const ghDisabled = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/private",
          operation: "clone",
          projectId: project.id,
        }),
      });

      expect(ghDisabled.status).toBe(403);
      expect(await ghDisabled.json()).toMatchObject({
        code: "github_broker_disabled",
      });

      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        machineGitCredentialsEnabled: true,
      });
      registerMachineGitProvider(harness.db, githubStub);

      const ghAllowed = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/private",
          operation: "pr-read",
          projectId: project.id,
        }),
      });

      expect(ghAllowed.status).toBe(200);
      expect(ghAllowed.headers.get("cache-control")).toBe("no-store");
      expect(await ghAllowed.json()).toMatchObject({
        token: "ghs_scoped_token",
        repository: "octocat/private",
        operation: "pr-read",
      });

      const ghWrongRepo = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/other",
          operation: "pr-read",
          projectId: project.id,
        }),
      });

      expect(ghWrongRepo.status).toBe(403);

      const { project: unboundProject } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Unbound Project",
      });

      const ghUnboundProject = await app.request(
        "/api/v1/broker/github-token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repository: "octocat/private",
            operation: "publish",
            projectId: unboundProject.id,
          }),
        },
      );

      expect(ghUnboundProject.status).toBe(403);

      const ghMerge = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/private",
          operation: "merge",
        }),
      });

      expect(ghMerge.status).toBe(400);

      const ghWriteNoProject = await app.request(
        "/api/v1/broker/github-token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repository: "octocat/private",
            operation: "publish",
          }),
        },
      );

      expect(ghWriteNoProject.status).toBe(403);

      const ghWriteWithProject = await app.request(
        "/api/v1/broker/github-token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            repository: "octocat/private",
            operation: "publish",
            projectId: project.id,
          }),
        },
      );

      expect(ghWriteWithProject.status).toBe(200);

      scopeHostId = null;
      authSource = "gate-machine";

      const ghGateNoHost = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/private",
          operation: "clone",
          projectId: project.id,
        }),
      });

      expect(ghGateNoHost.status).toBe(403);
      scopeHostId = host.id;
      authSource = "daemon-machine";

      await writeSecretFile(
        harness.deps.vault,
        join(harness.deps.vault.dataDir, OP_CONNECT_BROKER_CONFIG_FILE),
        JSON.stringify({
          enabled: true,
          connectUrl: "http://127.0.0.1:8080/op-connect",
          connectToken,
          allowedVaultIds: ["vault-allowed"],
          allowedThreadIds: [allowedThread.id],
        }),
      );

      const noThreadOpRes = await app.request("/api/v1/broker/op/v1/vaults");
      expect(noThreadOpRes.status).toBe(403);
      expect(await noThreadOpRes.json()).toMatchObject({
        code: "op_broker_thread_forbidden",
      });

      const deniedThreadRes = await app.request("/api/v1/broker/op/v1/vaults", {
        headers: { [INBOX_CALLER_THREAD_HEADER]: deniedThread.id },
      });

      expect(deniedThreadRes.status).toBe(403);
      expect(await deniedThreadRes.json()).toMatchObject({
        code: "op_broker_thread_forbidden",
      });

      const vaultsRes = await app.request("/api/v1/broker/op/v1/vaults", {
        headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id },
      });

      expect(vaultsRes.status).toBe(200);
      expect(await vaultsRes.json()).toEqual([
        { id: "vault-allowed", name: "Agent" },
      ]);
      expect(requestedPaths).toContain("/op-connect/v1/vaults");

      const otherVaultRes = await app.request(
        "/api/v1/broker/op/v1/vaults/vault-private/items",
        { headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id } },
      );

      expect(otherVaultRes.status).toBe(403);
      expect(await otherVaultRes.json()).toMatchObject({
        code: "op_broker_vault_forbidden",
      });

      const itemRes = await app.request(
        "/api/v1/broker/op/v1/vaults/vault-allowed/items/item-1",
        { headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id } },
      );

      expect(itemRes.status).toBe(200);
      expect(itemRes.headers.get("cache-control")).toBe("no-store");
      expect(await itemRes.json()).toEqual({
        id: "item-1",
        title: "Deploy Token",
      });

      const leakRes = await app.request(
        "/api/v1/broker/op/v1/vaults/vault-allowed/items/leak",
        { headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id } },
      );

      expect(leakRes.status).toBe(502);

      const writeRes = await app.request(
        "/api/v1/broker/op/v1/vaults/vault-allowed/items",
        {
          method: "POST",
          headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id },
        },
      );

      expect(writeRes.status).toBe(405);

      const traversalRes = await app.request(
        "/api/v1/broker/op/v1/vaults/vault-allowed%2f..%2fvault-private/items",
        { headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id } },
      );

      expect(traversalRes.status).toBe(403);

      principal = {
        userId: "member-1",
        role: "member",
        relayUserId: "member-1",
      };

      const memberRes = await app.request("/api/v1/broker/op/v1/vaults", {
        headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id },
      });

      expect(memberRes.status).toBe(403);
      principal = { userId: "local-owner", role: "owner" };

      const sandboxSpy = vi
        .spyOn(harness.deps.hub, "getVerifiedDaemonIsolation")
        .mockImplementation((id) => (id === session.id ? "sandboxed" : null));

      try {
        const sandboxRes = await app.request("/api/v1/broker/op/v1/vaults", {
          headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id },
        });

        expect(sandboxRes.status).toBe(403);
        expect(await sandboxRes.json()).toMatchObject({
          code: "broker_sandbox_forbidden",
        });
      } finally {
        sandboxSpy.mockRestore();
      }

      const disconnectedSpy = vi
        .spyOn(harness.deps.hub, "getDaemonSessionIdForHost")
        .mockReturnValue(null);

      try {
        const disconnectedOp = await app.request(
          "/api/v1/broker/op/v1/vaults",
          {
            headers: { [INBOX_CALLER_THREAD_HEADER]: allowedThread.id },
          },
        );

        expect(disconnectedOp.status).toBe(403);

        const disconnectedGh = await app.request(
          "/api/v1/broker/github-token",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              repository: "octocat/private",
              operation: "clone",
            }),
          },
        );

        expect(disconnectedGh.status).toBe(403);
      } finally {
        disconnectedSpy.mockRestore();
      }

      authSource = "daemon-run";

      const runRes = await app.request("/api/v1/broker/github-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repository: "octocat/private",
          operation: "clone",
        }),
      });

      expect(runRes.status).toBe(403);
      scopeHostId = null;
    });
  });
});
