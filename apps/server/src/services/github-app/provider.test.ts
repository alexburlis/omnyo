import { generateKeyPairSync, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { OPERATION_PERMISSIONS } from "@omnyo/server-contract/github-app-issuer";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listServerOwnedEntries } from "@omnyo/server-archive";
import {
  createIntegration,
  createServerGitHubAppIntegration,
} from "./provider.js";
import { openSecretVault } from "../secret-storage/index.js";
import { registerGitHubAppRoutes } from "../../routes/github-app.js";
import {
  setRequestPrincipal,
  setRequestAuthSource,
  type RequestAuthSource,
} from "../../request-context.js";
import { ApiError } from "../../errors.js";

const random = () => randomBytes(32).toString("base64url");

function storage() {
  let blob: string | undefined;

  return {
    custom: async () => blob,
    save: async (value: string) => {
      blob = value;
    },
    remove: async () => {
      blob = undefined;
    },
    credential: vi.fn(async (): Promise<string | undefined> => undefined),
    personal: vi.fn(async () => true),
    audit: vi.fn(),
  };
}

const request = {
  repository: "sample/repo",
  operation: "pr-read",
  runId: "refresh-123",
} as const;

const dirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("workspace GitHub App custody", () => {
  it("restricts token operations to the built-in consumers and an authenticated relay origin", async () => {
    const store = storage();
    const integration = createIntegration(store);
    expect(integration.forPlugin("tasks", "path:tasks")).toBeUndefined();
    expect(integration.forPlugin("connect", "builtin:connect")).toBeUndefined();
    const consumer = integration.forPlugin("tasks", "builtin:tasks")!;
    expect(await consumer.status()).toMatchObject({
      mode: "none",
      personalFallbackAllowed: true,
    });
    await expect(
      consumer.issue({ ...request, operation: "publish" }),
    ).rejects.toThrow("denied");
    const relayCredential = random();
    const token = random();
    store.credential.mockResolvedValue(
      JSON.stringify({
        baseUrl: "https://omnyo.link",
        serverId: "s",
        credential: relayCredential,
      }),
    );

    const fetchMock = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.origin).toBe("https://omnyo.link");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("x-omnyo-connect-machine")).toBe(
        relayCredential,
      );

      if (url.pathname.endsWith("token")) {
        expect(JSON.parse(String(init.body))).toEqual(request);

        return Response.json({
          token,
          expiresAt: new Date(Date.now() + 3500000).toISOString(),
          appId: "123",
          appSlug: "demo",
        });
      }

      return Response.json({
        connected: true,
        repositories: [request.repository],
        appSlug: "demo",
      });
    });

    const hosted = createIntegration(
      store,
      fetchMock as unknown as typeof fetch,
    );

    const reader = hosted.forPlugin("tasks", "builtin:tasks")!;
    expect(await reader.status()).toMatchObject({
      mode: "relay",
      personalFallbackAllowed: false,
    });
    expect((await reader.issue(request)).token).toBe(token);
    expect(store.audit).toHaveBeenCalledWith("tasks", request);
    expect(
      new URL(await hosted.installUrl([request.repository])).searchParams.get(
        "serverId",
      ),
    ).toBe("s");
    store.credential.mockResolvedValue(
      JSON.stringify({
        baseUrl: "https://example.invalid",
        serverId: "s",
        credential: relayCredential,
      }),
    );
    hosted.clearTokenCache();
    await expect(reader.issue(request)).rejects.toThrow(
      "untrusted-relay-origin",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("limits the machine issuer to a fresh, audited read grant for one repository", async () => {
    expect(OPERATION_PERMISSIONS.clone).toEqual({
      metadata: "read",
      contents: "read",
    });
    const store = storage();
    store.credential.mockResolvedValue(
      JSON.stringify({
        baseUrl: "https://omnyo.link",
        serverId: "s",
        credential: random(),
      }),
    );
    const token = random();

    const provider = createIntegration(store, async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        repository: request.repository,
        operation: "clone",
        runId: expect.any(String),
      });

      return Response.json({
        token,
        expiresAt: new Date(Date.now() + 3500000).toISOString(),
        appId: "123",
        appSlug: "demo",
      });
    });

    expect(await provider.issueReadToken(request.repository)).toBe(token);
    expect(store.audit).toHaveBeenCalledWith("machine-git", {
      repository: request.repository,
      operation: "clone",
      runId: expect.any(String),
    });
    expect(JSON.stringify(store.audit.mock.calls)).not.toContain(token);
  });

  it("rejects expired, overlong and disconnected in-flight machine grants without auditing a success", async () => {
    const store = storage();

    const account = JSON.stringify({
      baseUrl: "https://omnyo.link",
      serverId: "s",
      credential: random(),
    });

    const grant = { token: random(), appId: "123", appSlug: "demo" };

    for (const ttl of [-1, 120 * 60_000, 30 * 60_000]) {
      store.credential.mockResolvedValue(account);

      const provider = createIntegration(store, async () => {
        if (ttl === 30 * 60_000) store.credential.mockResolvedValue(undefined);

        return Response.json({
          ...grant,
          expiresAt: new Date(Date.now() + ttl).toISOString(),
        });
      });

      await expect(provider.issueReadToken(request.repository)).rejects.toThrow(
        ttl === 30 * 60_000 ? "configuration-changed" : "expiry-invalid",
      );
    }

    expect(store.audit).not.toHaveBeenCalled();
  });

  it("accepts only live, ordered wakes for the built-in GitHub plugin and rechecks the account", async () => {
    const store = storage();

    const credential = () =>
      JSON.stringify({
        serverId: "s",
        baseUrl: "https://omnyo.link",
        credential: random(),
      });

    store.credential.mockResolvedValue(credential());

    const cursor = {
      after: 2,
      highWater: 4,
      streamId: "7:501:" + "a".repeat(32),
      scopeId: "b".repeat(64),
    };

    const page = {
      ...cursor,
      nextCursor: 4,
      verifiedUntil: Date.now() + 30_000,
      reconcileRequired: false,
      events: [
        {
          sequence: 3,
          event: "issue_comment",
          action: "edited",
          repository: "sample/repo",
          number: 3,
          commentId: 9,
        },
      ],
    };

    const response = () => {
      const { after: _after, ...body } = page;

      return Response.json(body);
    };

    const transport = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        expect(init?.method).toBe("GET");
        expect(url.pathname).toBe("/api/v1/github-app/events");
        expect(url.searchParams.get("after")).toBe("2");

        return response();
      },
    );

    const integration = createIntegration(store, transport as typeof fetch);
    expect(
      integration.forPlugin("tasks", "builtin:tasks")?.events,
    ).toBeUndefined();

    const reader = integration.forPlugin(
      "workspace-github",
      "builtin:workspace-github",
    )!;

    expect(await reader.events!(cursor)).toMatchObject({
      nextCursor: 4,
      events: [{ commentId: 9 }],
    });
    page.events[0]!.sequence = 2;
    await expect(reader.events!(cursor)).rejects.toThrow();
    page.events[0]!.sequence = 3;
    page.verifiedUntil = Date.now() - 1;
    await expect(reader.events!(cursor)).rejects.toThrow();
    page.verifiedUntil = Date.now() + 30_000;
    transport.mockImplementationOnce(async () => {
      store.credential.mockResolvedValue(credential());

      return response();
    });
    await expect(reader.events!(cursor)).rejects.toThrow("changed");
  });

  it("seals a custom RSA key outside the server archive and pins the repository identity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-github-vault-"));
    dirs.push(dir);

    const vault = await openSecretVault(dir, {
      platform: "linux",
      env: { OMNYO_VAULT_KEY_STORE: "key-file" },
    });

    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

    const config = {
      appId: "123",
      appSlug: "demo",
      installationId: 98,
      repositories: [request.repository],
      privateKey: privateKey
        .export({ format: "pem", type: "pkcs8" })
        .toString(),
    };

    const repo = { id: 45, full_name: request.repository };

    const installation = {
      id: 98,
      app_id: 123,
      app_slug: "demo",
      account: { id: 23, login: "sample", type: "Organization" },
      suspended_at: null,
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        expect(new URL(url).origin).toBe("https://api.github.com");

        if (!init.body) return Response.json(installation);
        const scope = JSON.parse(String(init.body));
        expect(scope.repositories).toEqual(["repo"]);

        return Response.json({
          token: random(),
          expires_at: new Date(Date.now() + 3500000).toISOString(),
          permissions: scope.permissions,
          repositories: [repo],
        });
      }),
    );

    const deps = {
      vault,
      logger: { info: vi.fn(), warn: vi.fn() },
      db: undefined,
    };

    const integration = createServerGitHubAppIntegration(
      deps as unknown as Parameters<typeof createServerGitHubAppIntegration>[0],
    );

    await integration.configure(config);
    const file = "github-custom-app.sealed";
    const sealed = await readFile(join(dir, file), "utf8");
    expect(sealed).not.toContain(config.privateKey.slice(50, 90));
    expect(JSON.parse(vault.open(sealed)).privateKey).toBe(config.privateKey);
    expect(
      (await listServerOwnedEntries(dir)).entries.some(
        (entry) => entry.path === file,
      ),
    ).toBe(false);
    expect(await integration.status(true)).toMatchObject({
      connected: true,
      mode: "custom",
      personalFallbackAllowed: false,
    });

    const provider = integration.forPlugin(
      "workspace-github",
      "builtin:workspace-github",
    )!;

    await expect(
      provider.issue({ ...request, repository: "sample/other" }),
    ).rejects.toThrow("denied");
    expect(await provider.issue(request)).toMatchObject({
      appId: "123",
      appSlug: "demo",
    });
    await expect(
      integration.issueReadToken(request.repository),
    ).resolves.toEqual(expect.any(String));
    await expect(integration.issueReadToken("sample/other")).rejects.toThrow(
      "denied",
    );
    repo.id++;
    integration.clearTokenCache();
    await expect(
      integration.issueReadToken(request.repository),
    ).rejects.toThrow("scope-mismatch");
    await expect(provider.issue(request)).rejects.toThrow("scope-mismatch");
    await integration.remove();
    await expect(readFile(join(dir, file))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("exposes management to owners and admins but never returns tokens to an HTTP caller", async () => {
    const integration = createIntegration(storage());
    const app = new Hono();
    let role: "owner" | "admin" | "member" = "member";
    let source: RequestAuthSource = "gate-session";
    app.use("*", (c, next) => {
      setRequestPrincipal(c, { userId: "actor", role, relayUserId: "actor" });
      setRequestAuthSource(c, source);

      return next();
    });
    app.onError((err, c) =>
      err instanceof ApiError ? err.toResponse() : c.json({}, 500),
    );
    registerGitHubAppRoutes(app, integration);
    expect((await app.request("/github-app/status")).status).toBe(403);
    role = "admin";
    expect((await app.request("/github-app/status")).status).toBe(200);
    expect(
      (await app.request("/github-app/custom", { method: "PUT" })).status,
    ).toBe(403);
    expect(
      (await app.request("/github-app/token", { method: "POST" })).status,
    ).toBe(404);

    const install = await app.request("/github-app/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repositories: [request.repository] }),
    });

    expect(install.status).toBe(409);
    expect(await install.json()).toMatchObject({
      code: "connect-account-required",
    });
    source = "daemon-run";
    role = "owner";
    expect((await app.request("/github-app/status")).status).toBe(403);
  });

  it("caches issued installation tokens, deduplicates concurrent requests, and clears on invalidation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-29T08:00:00Z"));
    const customSpy = vi.fn(async (): Promise<string | undefined> => undefined);
    const store = { ...storage(), custom: customSpy };
    store.credential.mockResolvedValue(
      JSON.stringify({
        baseUrl: "https://omnyo.link",
        serverId: "s",
        credential: random(),
      }),
    );

    let tokenCalls = 0;
    let statusCalls = 0;
    const token = random();

    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("token")) {
        tokenCalls += 1;

        return Response.json({
          token,
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          appId: "123",
          appSlug: "demo",
        });
      }

      statusCalls += 1;

      return Response.json({
        connected: true,
        repositories: [request.repository],
        appSlug: "demo",
      });
    });

    try {
      const integration = createIntegration(store, transport as typeof fetch);

      await Promise.all([integration.status(), integration.status()]);
      expect(statusCalls).toBe(1);
      expect(customSpy).toHaveBeenCalledTimes(1);
      expect(store.credential).toHaveBeenCalledTimes(1);

      const [first, second] = await Promise.all([
        integration.issueReadToken(request.repository),
        integration.issueReadToken(request.repository),
      ]);

      expect(first).toBe(token);
      expect(second).toBe(token);
      expect(tokenCalls).toBe(1);
      expect(store.audit).toHaveBeenCalledTimes(1);

      const customAfterMint = customSpy.mock.calls.length;
      const credentialAfterMint = store.credential.mock.calls.length;

      expect(await integration.issueReadToken(request.repository)).toBe(token);
      expect(tokenCalls).toBe(1);
      expect(store.audit).toHaveBeenCalledTimes(1);
      expect(customSpy).toHaveBeenCalledTimes(customAfterMint);
      expect(store.credential).toHaveBeenCalledTimes(credentialAfterMint);

      vi.advanceTimersByTime(60_001);
      expect(await integration.issueReadToken(request.repository)).toBe(token);
      expect(tokenCalls).toBe(1);
      expect(store.audit).toHaveBeenCalledTimes(1);
      expect(customSpy).toHaveBeenCalledTimes(customAfterMint + 1);
      expect(store.credential).toHaveBeenCalledTimes(credentialAfterMint + 1);

      integration.clearTokenCache();
      await integration.status();
      await integration.issueReadToken(request.repository);
      expect(statusCalls).toBe(2);
      expect(tokenCalls).toBe(2);
      expect(store.audit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
