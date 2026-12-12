import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCleanupStack,
  createFakePluginHost,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { isAllowedBaseUrl, resolveDefaultBaseUrl } from "@omnyo/connect-client";
import {
  ADOPT_CONNECT_CREDENTIAL_METHOD,
  CONFIRM_REFUSED_CREDENTIAL_METHOD,
  CONNECT_CREDENTIAL_METHOD,
  FETCH_METHOD,
  STATUS_METHOD,
  WAIT_FOR_STATUS_CHANGE_METHOD,
  type AccountStatus,
  type LoginView,
} from "./contract.js";
import { createOmnyoAccountPlugin } from "./plugin.js";
import {
  CREDENTIAL_KV_KEY,
  CREDENTIAL_SECRET_NAME,
  PROFILE_KV_KEY,
  REVISION_KV_KEY,
} from "./store.js";
import { StubGetOmnyo } from "./testing/stub-getomnyo.js";

const FAST_TIMING = {
  minIntervalMs: 0,
  maxIntervalMs: 2_000,
  slowDownStepMs: 150,
  marginMs: 0,
};

const TEST_OPTIONS = {
  timing: FAST_TIMING,
  allowedBaseUrl: (origin: string) => origin.startsWith("http://127.0.0.1:"),
};

const AS_CONNECT = {
  experimental_caller: { kind: "plugin", pluginId: "connect" },
} as const;

let stub: StubGetOmnyo;

const cleanups = createCleanupStack();

beforeEach(async () => {
  stub = await StubGetOmnyo.start();
});

afterEach(async () => {
  await cleanups.run();
  await stub.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const rpc = (
  host: FakePluginHost,
  method: string,
  input?: unknown,
  options?: Parameters<FakePluginHost["harness"]["callRpc"]>[2],
) => host.harness.callRpc(method, input, options);

const cli = (host: FakePluginHost, args: string[]) => host.harness.runCli(args);

async function loadAccount(
  seed?: (host: FakePluginHost) => Promise<void>,
): Promise<FakePluginHost> {
  const host = createFakePluginHost({ pluginId: "omnyo-account" });
  cleanups.add(() => host.harness.dispose());
  await seed?.(host);
  await createOmnyoAccountPlugin(TEST_OPTIONS)(host.api);

  return host;
}

async function storedCredential(host: FakePluginHost): Promise<unknown> {
  const value = await host.api.experimental_secrets.get(CREDENTIAL_SECRET_NAME);

  return value === undefined ? undefined : JSON.parse(value);
}

async function status(host: FakePluginHost): Promise<AccountStatus> {
  return (await rpc(host, STATUS_METHOD, {})) as AccountStatus;
}

async function signInWithCode(host: FakePluginHost): Promise<AccountStatus> {
  stub.issueRedeemCode("ABCD-EFGH");

  return (await rpc(host, "redeemCode", {
    code: "ABCD-EFGH",
    baseUrl: stub.apexUrl,
  })) as AccountStatus;
}

async function seedSignedIn(
  host: FakePluginHost,
  profile: { name?: string } = {},
): Promise<string> {
  const credential = stub.issueCredential();
  await host.api.storage.kv.set(CREDENTIAL_KV_KEY, {
    baseUrl: stub.apexUrl,
    serverUrl: stub.gateUrl,
    serverId: "srv_1",
    credential,
  });
  await host.api.storage.kv.set(PROFILE_KV_KEY, {
    userId: "usr_1",
    githubLogin: "sawyerhood",
    name: profile.name ?? "Sawyer Hood",
    avatarUrl: null,
    handle: "sawyer",
    serverId: "srv_1",
    serverLabel: "sawyer-desktop",
    serverUrl: stub.gateUrl,
  });

  return credential;
}

async function waitForLogin(
  host: FakePluginHost,
  loginId: string,
  state: LoginView["state"],
): Promise<LoginView> {
  let view: LoginView | null = null;
  await vi.waitFor(
    async () => {
      const result = (await rpc(host, "login.poll", {
        loginId,
      })) as { login: LoginView | null };

      view = result.login;
      expect(view?.state).toBe(state);
    },
    { timeout: 5_000 },
  );

  return view!;
}

describe("base URL", () => {
  it("uses the worktree-local Cloud only in development", () => {
    expect(resolveDefaultBaseUrl({})).toBe("https://omnyo.link");
    expect(
      resolveDefaultBaseUrl({
        NODE_ENV: "production",
        OMNYO_DEV_CONNECT_BASE_URL: "http://omnyo.localhost:59329",
      }),
    ).toBe("https://omnyo.link");
    expect(
      resolveDefaultBaseUrl({
        NODE_ENV: "development",
        OMNYO_DEV_CONNECT_BASE_URL: "http://omnyo.localhost:59329/",
      }),
    ).toBe("http://omnyo.localhost:59329");
    expect(
      resolveDefaultBaseUrl({
        NODE_ENV: "development",
        OMNYO_DEV_CONNECT_BASE_URL: "https://stg.omnyo.link",
      }),
    ).toBe("https://stg.omnyo.link");

    for (const value of [
      "https://omnyo.localhost:59329",
      "http://evil.test:59329",
      "http://omnyo.localhost",
      "http://omnyo.localhost:1/path",
      "http://stg.omnyo.link",
      "https://stg.omnyo.link.evil.test",
      "https://stg.omnyo.link/link",
    ]) {
      expect(() =>
        resolveDefaultBaseUrl({
          NODE_ENV: "development",
          OMNYO_DEV_CONNECT_BASE_URL: value,
        }),
      ).toThrow("OMNYO_DEV_CONNECT_BASE_URL");
    }
  });
});

describe("Omnyo account sign-in", () => {
  it("starts signed out and answers fetch with a local 401", async () => {
    const host = await loadAccount();
    const initial = await status(host);
    expect(initial).toEqual({
      state: "signed-out",
      revision: expect.any(Number),
      account: null,
    });
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        {
          target: "api",
          method: "GET",
          path: "/api/connect/servers",
          body: null,
        },
        AS_CONNECT,
      ),
    ).resolves.toEqual({ status: 401, body: { error: "signed-out" } });
    expect(stub.requests).toEqual([]);
  });

  it("signs in with a pasted code and stores the credential, never returning it", async () => {
    const host = await loadAccount();
    const before = await status(host);
    const after = await signInWithCode(host);

    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after).toMatchObject({
      state: "signed-in",
      account: {
        userId: "usr_1",
        githubLogin: "sawyerhood",
        name: "Sawyer Hood",
        handle: "sawyer",
        serverId: "srv_1",
        serverLabel: "sawyer-desktop",
        serverUrl: stub.gateUrl,
        baseUrl: stub.apexUrl,
      },
    });

    const stored = (await storedCredential(host)) as {
      credential: string;
      serverUrl: string;
    };

    expect(stored.credential).toMatch(/^bbcred_/u);
    expect(stored.serverUrl).toBe(stub.gateUrl);
    expect(JSON.stringify(after)).not.toContain(stored.credential);
    const me = stub.requestsTo("/api/account/me")[0]!;
    expect(me.authorization).toBe(`Bearer ${stored.credential}`);
    expect(me.machineHeader).toBe(stored.credential);
    expect(
      host.harness.realtimeSignals.some(
        (signal) =>
          signal.channel === "account" &&
          (signal.payload as { status: AccountStatus }).status.state ===
            "signed-in",
      ),
    ).toBe(true);
    expect(
      host.harness.logEntries.some((entry) =>
        entry.message.includes(stored.credential),
      ),
    ).toBe(false);
  });

  it("maps redeem failures to typed codes without storing anything", async () => {
    const host = await loadAccount();
    stub.issueRedeemCode("USED-CODE");
    await rpc(host, "redeemCode", {
      code: "USED-CODE",
      baseUrl: stub.apexUrl,
    });
    await rpc(host, "signOut", null);
    stub.issueRedeemCode("OLD1-CODE", { expired: true });

    await expect(
      rpc(host, "redeemCode", {
        code: "USED-CODE",
        baseUrl: stub.apexUrl,
      }),
    ).rejects.toThrow("already_used");
    await expect(
      rpc(host, "redeemCode", {
        code: "OLD1-CODE",
        baseUrl: stub.apexUrl,
      }),
    ).rejects.toThrow("expired_code");
    await expect(
      rpc(host, "redeemCode", {
        code: "NOPE-NOPE",
        baseUrl: stub.apexUrl,
      }),
    ).rejects.toThrow("invalid_code");
    expect(await storedCredential(host)).toBeUndefined();
  });

  it("signs in through a browser link once omnyo.link approves it", async () => {
    const host = await loadAccount();

    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    expect(view).toMatchObject({
      state: "pending",
      verificationUrl: `${stub.apexUrl}/link?code=${view.userCode}`,
    });
    expect(JSON.stringify(view)).not.toContain("dev_");
    const start = stub.requestsTo("/api/account/link/start")[0]!;
    expect(start.body).toEqual({ clientName: expect.any(String) });
    expect(
      (start.body as { clientName: string }).clientName.length,
    ).toBeGreaterThan(0);

    await vi.waitFor(() =>
      expect(stub.linkPolls(view.userCode)).toBeGreaterThan(1),
    );
    expect((await status(host)).state).toBe("signed-out");

    stub.approveLink(view.userCode);
    await waitForLogin(host, view.id, "signed-in");
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      account: { serverLabel: "sawyer-desktop", serverUrl: stub.gateUrl },
    });
  });

  it("reuses a pending link and reports denial and expiry", async () => {
    const host = await loadAccount();

    const first = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    const again = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    expect(again.id).toBe(first.id);

    stub.denyLink(first.userCode);
    const denied = await waitForLogin(host, first.id, "denied");
    expect(denied.message).toContain("denied");

    const second = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    expect(second.id).not.toBe(first.id);
    stub.expireLink(second.userCode);
    await waitForLogin(host, second.id, "expired");
    expect((await status(host)).state).toBe("signed-out");
  });

  it("backs off when omnyo.link asks it to slow down", async () => {
    const host = await loadAccount();
    const pollTimes: number[] = [];
    let slowDowns = 2;
    stub.linkIntervalMs = 10;

    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    stub.route("POST", "/api/account/link/poll", () => {
      pollTimes.push(Date.now());

      if (slowDowns > 0) {
        slowDowns -= 1;

        return { status: 429, body: { error: "slow-down" } };
      }

      return { status: 200, body: { status: "pending" } };
    });

    await vi.waitFor(() => expect(pollTimes.length).toBeGreaterThanOrEqual(4), {
      timeout: 5_000,
    });

    const gaps = pollTimes
      .slice(1)
      .map((time, index) => time - pollTimes[index]!);

    expect(gaps[0]).toBeGreaterThanOrEqual(150);
    expect(gaps[1]).toBeGreaterThanOrEqual(300);
    await rpc(host, "login.cancel", { loginId: view.id });
  });

  it("tells a throttled sign-in apart from omnyo.link being unreachable", async () => {
    const host = await loadAccount();
    stub.route("POST", "/api/account/link/start", () => ({
      status: 429,
      body: { error: "rate-limited" },
    }));
    await expect(
      rpc(host, "login.start", { baseUrl: stub.apexUrl }),
    ).rejects.toThrow("rate_limited");
    stub.route("POST", "/api/account/link/start", () => ({
      status: 404,
      body: { error: "not-found" },
    }));
    await expect(
      rpc(host, "login.start", { baseUrl: stub.apexUrl }),
    ).rejects.toThrow("unavailable");
  });

  it("cancels a pending link", async () => {
    const host = await loadAccount();

    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    const cancelled = (await rpc(host, "login.cancel", {
      loginId: view.id,
    })) as { login: LoginView };

    expect(cancelled.login.state).toBe("cancelled");
    const polls = stub.requestsTo("/api/account/link/poll").length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stub.requestsTo("/api/account/link/poll").length).toBe(polls);
  });
});

describe("omnyo-account.v1.fetch", () => {
  it("sends the credential to the fixed origin for each target", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const credential = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    stub.route("GET", "/api/connect/servers", () => ({
      status: 200,
      body: {
        servers: [{ handle: "sawyer-desktop", name: "Desk", live: true }],
      },
    }));
    stub.route("POST", "/api/connect/echo", (request) => ({
      status: 200,
      body: { echoed: request.body },
    }));

    const gate = await rpc(
      host,
      FETCH_METHOD,
      {
        target: "gate",
        method: "GET",
        path: "/api/connect/servers",
        body: null,
      },
      AS_CONNECT,
    );

    const api = await rpc(
      host,
      FETCH_METHOD,
      {
        target: "api",
        method: "POST",
        path: "/api/connect/echo",
        body: { prompt: "title this" },
      },
      AS_CONNECT,
    );

    expect(gate).toEqual({
      status: 200,
      body: {
        servers: [{ handle: "sawyer-desktop", name: "Desk", live: true }],
      },
    });
    expect(api).toEqual({
      status: 200,
      body: { echoed: { prompt: "title this" } },
    });
    const [servers] = stub.requestsTo("/api/connect/servers");
    const [echo] = stub.requestsTo("/api/connect/echo");
    expect(servers).toMatchObject({
      site: "gate",
      authorization: `Bearer ${credential}`,
      machineHeader: credential,
    });
    expect(echo).toMatchObject({
      site: "apex",
      authorization: `Bearer ${credential}`,
      machineHeader: credential,
    });
    expect(JSON.stringify([gate, api])).not.toContain(credential);
  });

  it.each([
    "/api/../admin",
    "/api//evil.test/x",
    "/api/x?next=https://evil.test",
    "/api/x#frag",
    "/other/path",
    "/api/account/me",
    "/api/auth/list-sessions",
    "/api/%2e%2e/admin",
    "/api/x\\y",
    "https://evil.test/api/x",
  ])("refuses the path %s without a network call", async (path) => {
    const host = await loadAccount();
    await signInWithCode(host);
    const requestsBefore = stub.requests.length;
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        { target: "api", method: "GET", path, body: null },
        AS_CONNECT,
      ),
    ).rejects.toThrow();
    expect(stub.requests.length).toBe(requestsBefore);
  });

  it("caps request bodies at 16 MB, responses at 1 MB, and never follows redirects", async () => {
    const host = await loadAccount();
    await signInWithCode(host);
    stub.route("GET", "/api/connect/huge", () => ({
      status: 200,
      body: { blob: "x".repeat(1024 * 1024) },
    }));
    stub.route("GET", "/api/connect/redirect", () => ({ status: 302 }));

    await expect(
      rpc(
        host,
        FETCH_METHOD,
        {
          target: "api",
          method: "POST",
          path: "/api/connect/echo",
          body: { blob: "x".repeat(16 * 1024 * 1024) },
        },
        AS_CONNECT,
      ),
    ).rejects.toThrow("16 MB");
    expect(stub.requestsTo("/api/connect/echo")).toEqual([]);
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        { target: "api", method: "GET", path: "/api/connect/huge", body: null },
        AS_CONNECT,
      ),
    ).rejects.toThrow("1 MB");
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        {
          target: "api",
          method: "GET",
          path: "/api/connect/redirect",
          body: null,
        },
        AS_CONNECT,
      ),
    ).resolves.toEqual({ status: 302, body: null });
  });

  it("signs out, clears the credential, and bumps the revision on an upstream 401", async () => {
    const host = await loadAccount();
    const signedIn = await signInWithCode(host);

    const credential = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    stub.revoke(credential);

    const waiting = rpc(host, WAIT_FOR_STATUS_CHANGE_METHOD, {
      afterRevision: signedIn.revision,
    });

    const result = await rpc(
      host,
      FETCH_METHOD,
      {
        target: "api",
        method: "POST",
        path: "/api/connect/machine-code-lookup",
        body: { code: "none" },
      },
      AS_CONNECT,
    );

    expect(result).toEqual({ status: 401, body: { error: "unauthorized" } });
    const woke = (await waiting) as AccountStatus;
    expect(woke.state).toBe("signed-out");
    expect(woke.revision).toBeGreaterThan(signedIn.revision);
    expect(await storedCredential(host)).toBeUndefined();
    expect(await host.api.storage.kv.get(PROFILE_KV_KEY)).toBeUndefined();
    const requests = stub.requests.length;
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        {
          target: "api",
          method: "POST",
          path: "/api/connect/machine-code-lookup",
          body: { code: "none" },
        },
        AS_CONNECT,
      ),
    ).resolves.toEqual({ status: 401, body: { error: "signed-out" } });
    expect(stub.requests.length).toBe(requests);
  });
});

describe("omnyo-account.v1.waitForStatusChange", () => {
  it("returns at once for an older revision and wakes waiters on sign-in", async () => {
    const host = await loadAccount();
    const current = await status(host);
    await expect(
      rpc(host, WAIT_FOR_STATUS_CHANGE_METHOD, {
        afterRevision: current.revision - 1,
      }),
    ).resolves.toEqual(current);

    const waiting = rpc(host, WAIT_FOR_STATUS_CHANGE_METHOD, {
      afterRevision: current.revision,
    });

    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    await signInWithCode(host);
    await expect(waiting).resolves.toMatchObject({ state: "signed-in" });
  });

  it("answers with the unchanged status after 25 seconds", async () => {
    const host = await loadAccount();
    const current = await status(host);
    vi.useFakeTimers();

    const waiting = rpc(host, WAIT_FOR_STATUS_CHANGE_METHOD, {
      afterRevision: current.revision,
    });

    await vi.advanceTimersByTimeAsync(24_000);
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waiting).resolves.toEqual(current);
  });

  it("settles immediately when the caller or plugin abort signal fires", async () => {
    const host = await loadAccount();
    const current = await status(host);
    const controller = new AbortController();

    const waiting = rpc(
      host,
      WAIT_FOR_STATUS_CHANGE_METHOD,
      { afterRevision: current.revision },
      { signal: controller.signal },
    );

    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(settled).toBe(false);

    controller.abort();
    await expect(waiting).resolves.toEqual(current);
  });

  it("keeps revisions increasing across reloads", async () => {
    const host = await loadAccount();
    const first = await status(host);

    const reloaded = await host.harness.reload(
      createOmnyoAccountPlugin(TEST_OPTIONS),
    );

    cleanups.add(() => reloaded.harness.dispose());

    const second = (await rpc(reloaded, STATUS_METHOD, {})) as AccountStatus;

    expect(second.revision).toBeGreaterThan(first.revision);
    expect(await reloaded.api.storage.kv.get(REVISION_KV_KEY)).toBe(
      second.revision,
    );
  });
});

describe("sign-out, profile refresh, and adoption", () => {
  it("revokes on omnyo.link, then forgets the credential", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const credential = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    const after = (await rpc(host, "signOut", null)) as {
      revocation: string;
      status: AccountStatus;
    };

    expect(after).toMatchObject({
      revocation: "revoked",
      status: { state: "signed-out" },
    });
    expect(stub.requestsTo("/api/connect/disconnect")[0]).toMatchObject({
      site: "gate",
      method: "POST",
      machineHeader: credential,
      authorization: `Bearer ${credential}`,
    });
    expect(stub.isValid(credential)).toBe(false);
    expect(await storedCredential(host)).toBeUndefined();
  });

  it("still signs out locally when omnyo.link is unreachable, and says it wasn't revoked", async () => {
    const host = await loadAccount();
    await signInWithCode(host);
    const apexUrl = stub.apexUrl;
    await stub.close();

    const after = (await rpc(host, "signOut", null)) as {
      revocation: string;
      status: AccountStatus;
      dashboardUrl: string;
      message: string;
    };

    expect(after).toMatchObject({
      revocation: "failed",
      status: { state: "signed-out" },
      dashboardUrl: `${apexUrl}/dashboard`,
      message: expect.stringContaining("couldn't reach"),
    });
    expect(await storedCredential(host)).toBeUndefined();
    expect(
      host.harness.logEntries.some((entry) =>
        entry.message.includes("did not confirm the sign-out"),
      ),
    ).toBe(true);
    stub = await StubGetOmnyo.start();
  });

  it("refreshes the cached profile at start and signs out when it is rejected", async () => {
    let credential = "";

    const host = await loadAccount(async (seeded) => {
      credential = await seedSignedIn(seeded, { name: "Old Name" });
    });

    const cached = await status(host);
    expect(cached).toMatchObject({
      state: "signed-in",
      account: { name: "Old Name" },
    });

    const { controller, done } = host.harness.runService("profile-refresh");
    await vi.waitFor(async () => {
      const refreshed = await status(host);
      expect(refreshed.account?.name).toBe("Sawyer Hood");
      expect(refreshed.revision).toBeGreaterThan(cached.revision);
    });
    controller.abort();
    await done;

    stub.revoke(credential);
    const again = host.harness.runService("profile-refresh");
    await vi.waitFor(async () => {
      expect((await status(host)).state).toBe("signed-out");
    });
    again.controller.abort();
    await again.done;
  });

  it("adopts connect's pairing only while its account still matches what connect saw, and never revokes", async () => {
    const host = await loadAccount();
    const legacy = stub.issueCredential();

    const adopt = (credential: string, replaces: string | null) =>
      rpc(
        host,
        ADOPT_CONNECT_CREDENTIAL_METHOD,
        { credential, baseUrl: stub.apexUrl, replaces },
        AS_CONNECT,
      );

    await expect(adopt("bbcred_revoked", null)).resolves.toEqual({
      result: "rejected",
    });
    expect((await status(host)).state).toBe("signed-out");

    await expect(adopt(legacy, "bbcred_someone_else")).resolves.toEqual({
      result: "changed",
    });
    expect((await status(host)).state).toBe("signed-out");

    await expect(adopt(legacy, null)).resolves.toEqual({ result: "adopted" });
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      account: { serverLabel: "sawyer-desktop", baseUrl: stub.apexUrl },
    });
    await expect(adopt(legacy, null)).resolves.toEqual({ result: "adopted" });

    const other = stub.issueCredential({ serverId: "srv_2" });
    await expect(adopt(other, null)).resolves.toEqual({ result: "changed" });
    await expect(adopt(other, legacy)).resolves.toEqual({ result: "adopted" });
    expect(
      (
        (await storedCredential(host)) as {
          credential: string;
        }
      ).credential,
    ).toBe(other);
    expect(stub.isValid(legacy)).toBe(true);
    expect(stub.isValid(other)).toBe(true);
    expect(stub.revokedCredentials).toEqual([]);
  });

  it("hands the raw server credential to connect and to no one else", async () => {
    const host = await loadAccount();
    await expect(
      rpc(host, CONNECT_CREDENTIAL_METHOD, {}, AS_CONNECT),
    ).resolves.toEqual({ credential: null });

    await signInWithCode(host);

    const stored = (await storedCredential(host)) as {
      credential: string;
      serverId: string;
    };

    await expect(
      rpc(host, CONNECT_CREDENTIAL_METHOD, {}, AS_CONNECT),
    ).resolves.toEqual({
      credential: {
        baseUrl: stub.apexUrl,
        serverUrl: stub.gateUrl,
        serverId: stored.serverId,
        credential: stored.credential,
      },
    });

    for (const caller of [
      undefined,
      {
        experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
      } as const,
    ]) {
      await expect(
        rpc(host, CONNECT_CREDENTIAL_METHOD, {}, caller),
      ).rejects.toThrow("only the connect plugin");
    }
  });

  it("signs out when connect reports a refused credential that omnyo.link no longer accepts", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const credential = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    const checksBefore = stub.requestsTo("/api/account/me").length;

    const stillValid = (await rpc(
      host,
      CONFIRM_REFUSED_CREDENTIAL_METHOD,
      { credential },
      AS_CONNECT,
    )) as AccountStatus;

    expect(stillValid.state).toBe("signed-in");
    const checks = stub.requestsTo("/api/account/me").length;
    expect(checks).toBe(checksBefore + 1);

    await expect(
      rpc(
        host,
        CONFIRM_REFUSED_CREDENTIAL_METHOD,
        { credential: "bbcred_an_older_pairing" },
        AS_CONNECT,
      ),
    ).resolves.toMatchObject({ state: "signed-in" });
    expect(stub.requestsTo("/api/account/me")).toHaveLength(checks);

    stub.revoke(credential);

    const signedOut = (await rpc(
      host,
      CONFIRM_REFUSED_CREDENTIAL_METHOD,
      { credential },
      AS_CONNECT,
    )) as AccountStatus;

    expect(signedOut.state).toBe("signed-out");
    expect(signedOut.revision).toBeGreaterThan(stillValid.revision);
    expect(await storedCredential(host)).toBeUndefined();

    for (const caller of [
      undefined,
      {
        experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
      } as const,
    ]) {
      await expect(
        rpc(host, CONFIRM_REFUSED_CREDENTIAL_METHOD, { credential }, caller),
      ).rejects.toThrow("only the connect plugin");
    }
  });

  it("fails adoption without a verdict when omnyo.link can't validate it", async () => {
    const host = await loadAccount();
    stub.route("GET", "/api/account/me", () => ({
      status: 404,
      body: { error: "not-found" },
    }));
    await expect(
      rpc(
        host,
        ADOPT_CONNECT_CREDENTIAL_METHOD,
        {
          credential: stub.issueCredential(),
          baseUrl: stub.apexUrl,
          replaces: null,
        },
        AS_CONNECT,
      ),
    ).rejects.toThrow("HTTP 404");
    expect((await status(host)).state).toBe("signed-out");
  });

  it("publishes discoverable methods and keeps the private ones unlisted", async () => {
    const host = await loadAccount();

    const published =
      host.harness.registrations.experimental_publishedRpcMethods;

    expect(published.map((method) => method.method).sort()).toEqual(
      [FETCH_METHOD, STATUS_METHOD, WAIT_FOR_STATUS_CHANGE_METHOD].sort(),
    );

    const fetchSchema = published.find(
      (method) => method.method === FETCH_METHOD,
    );

    expect(fetchSchema?.inputSchema).toMatchObject({
      properties: {
        target: { enum: ["api", "gate"] },
        method: { enum: ["GET", "POST"] },
      },
    });
  });
});

describe("Omnyo account CLI", () => {
  it("reports status, pairs with a code, and signs out", async () => {
    const host = await loadAccount();
    const signedOut = await cli(host, ["status"]);
    expect(signedOut.stdout).toContain("Not signed in");

    stub.issueRedeemCode("CODE-1234");

    const paired = await cli(host, [
      "login",
      "--code",
      "CODE-1234",
      "--base-url",
      stub.apexUrl,
    ]);

    expect(paired.exitCode).toBe(0);
    expect(paired.stdout).toContain("Signed in as Sawyer Hood (@sawyerhood)");
    expect(paired.stdout).toContain("sawyer-desktop");

    const json = await cli(host, ["status", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      state: "signed-in",
      account: { handle: "sawyer" },
      login: null,
    });

    const logout = await cli(host, ["logout"]);
    expect(logout.stdout).toContain("Signed out");
    expect((await status(host)).state).toBe("signed-out");
  });

  it("prints a link and code, then waits for approval with --wait", async () => {
    const host = await loadAccount();

    const started = await cli(host, [
      "login",
      "--base-url",
      stub.apexUrl,
      "--json",
    ]);

    const { login } = JSON.parse(started.stdout) as { login: LoginView };

    const text = await cli(host, ["login", "--base-url", stub.apexUrl]);

    expect(text.stdout).toContain(login.verificationUrl);
    expect(text.stdout).toContain(login.userCode);
    expect(text.stdout).toContain("omnyo account login --wait");

    const waiting = cli(host, ["login", "--wait"]);
    await vi.waitFor(() =>
      expect(stub.linkPolls(login.userCode)).toBeGreaterThan(0),
    );
    stub.approveLink(login.userCode);
    const done = await waiting;
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain("Signed in as Sawyer Hood");
  });

  it("fails --wait clearly when nothing is pending or the link is denied", async () => {
    const host = await loadAccount();
    const nothing = await cli(host, ["login", "--wait"]);
    expect(nothing.exitCode).toBe(1);
    expect(nothing.stderr).toContain("no sign-in is in progress");

    await cli(host, ["login", "--base-url", stub.apexUrl]);

    const view = (
      (await rpc(host, "login.poll", { loginId: null })) as {
        login: LoginView;
      }
    ).login;

    const waiting = cli(host, ["login", "--wait", "--json"]);
    stub.denyLink(view.userCode);
    const denied = await waiting;
    expect(denied.exitCode).toBe(1);
    expect(JSON.parse(denied.stdout)).toMatchObject({
      ok: false,
      error: { code: "login_denied" },
    });
  });

  it("rejects a bad code with the dashboard hint", async () => {
    const host = await loadAccount();

    const result = await cli(host, [
      "login",
      "--code",
      "BAD0-CODE",
      "--base-url",
      stub.apexUrl,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("invalid or has expired");
  });
});

describe("who may use Omnyo account", () => {
  it("serves /api/connect/ only to connect and refuses every other path", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const request = {
      target: "api",
      method: "POST",
      path: "/api/connect/machine-code-lookup",
      body: { code: "none" },
    };

    for (const caller of [
      undefined,
      { experimental_caller: { kind: "client" } } as const,
      {
        experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
      } as const,
    ]) {
      await expect(rpc(host, FETCH_METHOD, request, caller)).rejects.toThrow(
        "only the connect plugin",
      );
      await expect(
        rpc(
          host,
          FETCH_METHOD,
          { ...request, path: "/api/ai/v1/complete" },
          caller,
        ),
      ).rejects.toThrow('it must start with "/api/connect/"');
    }

    await expect(
      rpc(
        host,
        FETCH_METHOD,
        { ...request, path: "/api/ai/v1/complete" },
        AS_CONNECT,
      ),
    ).rejects.toThrow('it must start with "/api/connect/"');
    expect(stub.requests.some(({ path }) => path.startsWith("/api/ai/"))).toBe(
      false,
    );
    expect(stub.requestsTo("/api/connect/machine-code-lookup")).toEqual([]);

    await expect(rpc(host, FETCH_METHOD, request, AS_CONNECT)).resolves.toEqual(
      { status: 404, body: { error: "invalid-code" } },
    );
    expect(stub.requestsTo("/api/connect/machine-code-lookup")).toHaveLength(1);
  });

  it("refuses credential adoption from anyone but connect", async () => {
    const host = await loadAccount();
    const legacy = stub.issueCredential();

    for (const caller of [
      undefined,
      {
        experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
      } as const,
    ]) {
      await expect(
        rpc(
          host,
          ADOPT_CONNECT_CREDENTIAL_METHOD,
          { credential: legacy, baseUrl: stub.apexUrl, replaces: null },
          caller,
        ),
      ).rejects.toThrow("only the connect plugin");
    }

    expect(stub.requests).toEqual([]);
    expect((await status(host)).state).toBe("signed-out");
  });

  it("gives up on omnyo.link after the caller's timeout and bounds it", async () => {
    const host = await loadAccount();
    await signInWithCode(host);
    const release = stub.hold("GET", "/api/connect/slow");
    const started = Date.now();
    await expect(
      rpc(
        host,
        FETCH_METHOD,
        {
          target: "api",
          method: "GET",
          path: "/api/connect/slow",
          body: null,
          timeoutMs: 1_000,
        },
        AS_CONNECT,
      ),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
    release();

    for (const timeoutMs of [999, 65_001, 1_500.5]) {
      await expect(
        rpc(
          host,
          FETCH_METHOD,
          {
            target: "api",
            method: "GET",
            path: "/api/connect/servers",
            body: null,
            timeoutMs,
          },
          AS_CONNECT,
        ),
      ).rejects.toThrow("rpc input validation failed");
    }

    expect((await status(host)).state).toBe("signed-in");
  });

  it("keeps the credential when a 401 comes from something other than the credential", async () => {
    const host = await loadAccount();
    const signedIn = await signInWithCode(host);
    stub.route("GET", "/api/connect/typo", () => ({
      status: 401,
      body: { error: "sign in" },
    }));
    const meBefore = stub.requestsTo("/api/account/me").length;

    await expect(
      rpc(
        host,
        FETCH_METHOD,
        { target: "api", method: "GET", path: "/api/connect/typo", body: null },
        AS_CONNECT,
      ),
    ).resolves.toEqual({ status: 401, body: { error: "sign in" } });

    expect(stub.requestsTo("/api/account/me").length).toBe(meBefore + 1);
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      revision: signedIn.revision,
    });
    expect(await storedCredential(host)).toBeDefined();
  });
});

describe("base URL overrides", () => {
  it("allows only omnyo.link and staging, plus omnyo.localhost in development", () => {
    for (const env of [{}, { NODE_ENV: "production" }, { NODE_ENV: "test" }]) {
      expect(isAllowedBaseUrl("https://omnyo.link", env)).toBe(true);
      expect(isAllowedBaseUrl("https://stg.omnyo.link", env)).toBe(true);
      expect(isAllowedBaseUrl("http://omnyo.localhost:59329", env)).toBe(false);
    }

    const development = { NODE_ENV: "development" };
    expect(isAllowedBaseUrl("http://omnyo.localhost:59329", development)).toBe(
      true,
    );

    for (const origin of [
      "https://slashnew.com",
      "https://stg.slashnew.com",
      "https://evil.test",
      "http://omnyo.link",
      "https://sawyer.omnyo.link",
      "https://omnyo.link.evil.test",
      "http://127.0.0.1:59329",
      "http://other.localhost:59329",
      "https://omnyo.localhost:59329",
      "http://omnyo.localhost",
    ]) {
      expect(isAllowedBaseUrl(origin, development), origin).toBe(false);
    }
  });

  it("refuses to sign in to another origin before any request", async () => {
    const host = createFakePluginHost({ pluginId: "omnyo-account" });
    cleanups.add(() => host.harness.dispose());
    await createOmnyoAccountPlugin()(host.api);

    const result = await cli(host, [
      "login",
      "--code",
      "ABCD-EFGH",
      "--base-url",
      stub.apexUrl,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "https://omnyo.link or https://stg.omnyo.link",
    );
    await expect(
      rpc(host, "login.start", { baseUrl: "https://evil.test" }),
    ).rejects.toThrow("https://omnyo.link or https://stg.omnyo.link");
    expect(stub.requests).toEqual([]);
  });
});

describe("sign-in races", () => {
  async function approvedLoginWaitingOnProfile(host: FakePluginHost): Promise<{
    view: LoginView;
    release: () => void;
  }> {
    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    const release = stub.hold("GET", "/api/account/me");
    stub.approveLink(view.userCode);
    await vi.waitFor(() =>
      expect(stub.requestsTo("/api/account/me").length).toBeGreaterThan(0),
    );

    return { view, release };
  }

  function mintedLinkCredential(): string {
    const [me] = stub.requestsTo("/api/account/me");

    return me!.authorization!.slice("Bearer ".length);
  }

  it("does not sign in when the sign-in is cancelled while it finishes", async () => {
    const host = await loadAccount();
    const { view, release } = await approvedLoginWaitingOnProfile(host);
    const minted = mintedLinkCredential();

    const cancelled = (await rpc(host, "login.cancel", {
      loginId: view.id,
    })) as { login: LoginView };

    expect(cancelled.login.state).toBe("cancelled");
    release();

    await vi.waitFor(() => expect(stub.isValid(minted)).toBe(false));
    expect((await status(host)).state).toBe("signed-out");
    expect(await storedCredential(host)).toBeUndefined();

    const poll = (await rpc(host, "login.poll", {
      loginId: view.id,
    })) as { login: LoginView };

    expect(poll.login.state).toBe("cancelled");
  });

  it("does not sign back in when the user signs out while a sign-in finishes", async () => {
    const host = await loadAccount();
    const { view, release } = await approvedLoginWaitingOnProfile(host);

    await expect(rpc(host, "signOut", null)).resolves.toMatchObject({
      revocation: "not-signed-in",
    });
    release();

    await waitForLogin(host, view.id, "cancelled");
    await vi.waitFor(() =>
      expect(stub.isValid(mintedLinkCredential())).toBe(false),
    );
    expect((await status(host)).state).toBe("signed-out");
  });

  it("cancels a pending link on sign-out so approving it later does nothing", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    await rpc(host, "signOut", null);
    await waitForLogin(host, view.id, "cancelled");
    const polls = stub.linkPolls(view.userCode);
    stub.approveLink(view.userCode);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(stub.linkPolls(view.userCode)).toBe(polls);
    expect((await status(host)).state).toBe("signed-out");
  });

  it("keeps a newer code sign-in when an older link sign-in finishes after it", async () => {
    const host = await loadAccount();

    const view = (await rpc(host, "login.start", {
      baseUrl: stub.apexUrl,
    })) as LoginView;

    let profileRequests = 0;

    const release = stub.hold(
      "GET",
      "/api/account/me",
      () => profileRequests++ === 0,
    );

    stub.approveLink(view.userCode, { serverId: "srv_2" });
    await vi.waitFor(() =>
      expect(stub.requestsTo("/api/account/me")).toHaveLength(1),
    );
    const staleCredential = mintedLinkCredential();

    stub.issueRedeemCode("NEWR-CODE", { server: { serverId: "srv_3" } });
    await expect(
      rpc(host, "redeemCode", {
        code: "NEWR-CODE",
        baseUrl: stub.apexUrl,
      }),
    ).resolves.toMatchObject({
      state: "signed-in",
      account: { serverId: "srv_3" },
    });
    await waitForLogin(host, view.id, "cancelled");
    release();

    await vi.waitFor(() => expect(stub.isValid(staleCredential)).toBe(false));
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      account: { serverId: "srv_3" },
    });
  });

  it("serializes concurrent starts into one link and one poll loop", async () => {
    const host = await loadAccount();

    const [first, second] = (await Promise.all([
      rpc(host, "login.start", { baseUrl: stub.apexUrl }),
      rpc(host, "login.start", { baseUrl: stub.apexUrl }),
    ])) as [LoginView, LoginView];

    expect(second.id).toBe(first.id);
    expect(stub.requestsTo("/api/account/link/start")).toHaveLength(1);
    await rpc(host, "login.cancel", { loginId: first.id });
  });

  it("stops the replaced poll loop when concurrent starts target different sites", async () => {
    const host = await loadAccount();
    const other = await StubGetOmnyo.start();

    try {
      const [first, second] = (await Promise.all([
        rpc(host, "login.start", { baseUrl: stub.apexUrl }),
        rpc(host, "login.start", { baseUrl: other.apexUrl }),
      ])) as [LoginView, LoginView];

      expect(second.id).not.toBe(first.id);

      await vi.waitFor(() =>
        expect(other.linkPolls(second.userCode)).toBeGreaterThan(0),
      );
      const firstPolls = stub.linkPolls(first.userCode);
      stub.approveLink(first.userCode);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(stub.linkPolls(first.userCode)).toBe(firstPolls);
      expect((await status(host)).state).toBe("signed-out");

      other.approveLink(second.userCode);
      await waitForLogin(host, second.id, "signed-in");
    } finally {
      await other.close();
    }
  });
});

describe("pairings without a profile, and replaced servers", () => {
  it("reports a stored pairing whose account hasn't loaded as profile-pending", async () => {
    const host = await loadAccount();
    stub.route("GET", "/api/account/me", () => ({
      status: 503,
      body: { error: "unavailable" },
    }));
    stub.issueRedeemCode("PEND-CODE");

    const result = await cli(host, [
      "login",
      "--code",
      "PEND-CODE",
      "--base-url",
      stub.apexUrl,
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Omnyo saved the new pairing");

    expect(await status(host)).toMatchObject({
      state: "profile-pending",
      account: null,
    });
    const text = await cli(host, ["status"]);
    expect(text.stdout).toContain("hasn't loaded the account yet");
    expect(text.stdout).not.toContain("Not signed in");

    stub.route("GET", "/api/account/me", (request) => {
      stub.route("GET", "/api/account/me", () => ({ status: 500 }));

      return {
        status: 200,
        body: {
          userId: "usr_1",
          githubLogin: "sawyerhood",
          name: "Sawyer Hood",
          avatarUrl: null,
          handle: "sawyer",
          serverId: "srv_1",
          serverLabel: "sawyer-desktop",
          serverUrl: stub.gateUrl,
          authorization: request.authorization,
        },
      };
    });
    const { controller, done } = host.harness.runService("profile-refresh");
    await vi.waitFor(async () =>
      expect((await status(host)).state).toBe("signed-in"),
    );
    controller.abort();
    await done;
  });

  it("revokes the previous server when signing in to a different one", async () => {
    const host = await loadAccount();
    await signInWithCode(host);

    const first = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    stub.issueRedeemCode("SRV2-CODE", { server: { serverId: "srv_2" } });
    await expect(
      rpc(host, "redeemCode", {
        code: "SRV2-CODE",
        baseUrl: stub.apexUrl,
      }),
    ).resolves.toMatchObject({ account: { serverId: "srv_2" } });

    expect(stub.isValid(first)).toBe(false);

    const second = (
      (await storedCredential(host)) as {
        credential: string;
      }
    ).credential;

    expect(stub.isValid(second)).toBe(true);
  });
});

it("publishes the canonical account RPC methods", async () => {
  const host = await loadAccount();
  expect(STATUS_METHOD).toBe("omnyo-account.v1.status");
  expect(WAIT_FOR_STATUS_CHANGE_METHOD).toBe(
    "omnyo-account.v1.waitForStatusChange",
  );
  expect(FETCH_METHOD).toBe("omnyo-account.v1.fetch");
  expect(ADOPT_CONNECT_CREDENTIAL_METHOD).toBe(
    "omnyo-account.v1.adoptConnectCredential",
  );
  expect(CONNECT_CREDENTIAL_METHOD).toBe("omnyo-account.v1.connectCredential");
  expect(CONFIRM_REFUSED_CREDENTIAL_METHOD).toBe(
    "omnyo-account.v1.confirmRefusedCredential",
  );
  expect(await rpc(host, "omnyo-account.v1.status", {})).toMatchObject({
    state: "signed-out",
    account: null,
  });
});

describe("credential storage", () => {
  function credentialRecord(credential: string, serverId = "srv_1") {
    return {
      baseUrl: stub.apexUrl,
      serverUrl: stub.gateUrl,
      serverId,
      credential,
    };
  }

  async function seedSecret(host: FakePluginHost, value: unknown) {
    await host.api.experimental_secrets.set(
      CREDENTIAL_SECRET_NAME,
      JSON.stringify(value),
    );
  }

  it("moves a plugin storage credential into the secret store at start", async () => {
    let credential = "";

    const host = await loadAccount(async (seeded) => {
      credential = await seedSignedIn(seeded);
    });

    expect(await storedCredential(host)).toEqual(credentialRecord(credential));
    expect(await host.api.storage.kv.get(CREDENTIAL_KV_KEY)).toBeUndefined();
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      account: { serverId: "srv_1" },
    });
  });

  it("reads a credential that is already in the secret store", async () => {
    let credential = "";

    const host = await loadAccount(async (seeded) => {
      credential = await seedSignedIn(seeded);
      await seedSecret(seeded, credentialRecord(credential));
      await seeded.api.storage.kv.delete(CREDENTIAL_KV_KEY);
    });

    expect(await storedCredential(host)).toEqual(credentialRecord(credential));
    expect(await status(host)).toMatchObject({ state: "signed-in" });
  });

  it("finishes a move interrupted after the secret was written", async () => {
    let credential = "";

    const host = await loadAccount(async (seeded) => {
      credential = await seedSignedIn(seeded);
      await seedSecret(seeded, credentialRecord(credential));
    });

    expect(await storedCredential(host)).toEqual(credentialRecord(credential));
    expect(await host.api.storage.kv.get(CREDENTIAL_KV_KEY)).toBeUndefined();
    expect(await host.api.experimental_secrets.list()).toEqual([
      CREDENTIAL_SECRET_NAME,
    ]);
  });

  it("prefers a plugin storage credential written after the secret", async () => {
    let credential = "";

    const host = await loadAccount(async (seeded) => {
      await seedSecret(seeded, credentialRecord("bbcred_stale", "srv_old"));
      credential = await seedSignedIn(seeded);
    });

    expect(await storedCredential(host)).toEqual(credentialRecord(credential));
    expect(await host.api.storage.kv.get(CREDENTIAL_KV_KEY)).toBeUndefined();
    expect(await status(host)).toMatchObject({
      state: "signed-in",
      account: { serverId: "srv_1" },
    });
  });

  it("keeps the plugin storage row when the secret does not read back", async () => {
    const host = createFakePluginHost({ pluginId: "omnyo-account" });
    cleanups.add(() => host.harness.dispose());
    const credential = await seedSignedIn(host);
    vi.spyOn(host.api.experimental_secrets, "get").mockResolvedValueOnce("{}");

    await expect(
      createOmnyoAccountPlugin(TEST_OPTIONS)(host.api),
    ).rejects.toThrow(
      'did not read back the value moved from plugin storage key "credential"',
    );
    expect(await host.api.storage.kv.get(CREDENTIAL_KV_KEY)).toEqual(
      credentialRecord(credential),
    );
  });

  it("writes sign-in and sign-out to the secret store only", async () => {
    const host = await loadAccount();
    await signInWithCode(host);
    const stored = await storedCredential(host);

    expect(stored).toMatchObject({ serverId: "srv_1" });
    expect(await host.api.storage.kv.get(CREDENTIAL_KV_KEY)).toBeUndefined();

    const reloaded = await host.harness.lifecycle.reload((api) =>
      createOmnyoAccountPlugin(TEST_OPTIONS)(api),
    );

    cleanups.add(() => reloaded.harness.dispose());
    expect(await status(reloaded)).toMatchObject({ state: "signed-in" });
    expect(await storedCredential(reloaded)).toEqual(stored);
  });
});

describe("RPC caller authorization", () => {
  it("refuses plugin callers on client-only account auth RPCs", async () => {
    const host = await loadAccount();

    const asOtherPlugin = {
      experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
    } as const;

    for (const [method, input] of [
      ["login.start", { baseUrl: stub.apexUrl }],
      ["login.poll", { loginId: "login-1" }],
      ["login.cancel", { loginId: "login-1" }],
      ["redeemCode", { code: "ABCD-EFGH", baseUrl: stub.apexUrl }],
      ["signOut", null],
    ] as const) {
      await expect(
        rpc(host, method, input, asOtherPlugin),
        method,
      ).rejects.toThrow(/can only be called by a client/u);
    }

    expect(stub.requests).toEqual([]);
  });

  it("refuses member callers on owner-only account auth RPCs", async () => {
    const host = await loadAccount();

    const asMember = {
      experimental_caller: { kind: "client" as const },
      experimental_callerUser: {
        userId: "usr_member",
        role: "member" as const,
      },
    };

    for (const [method, input] of [
      ["login.start", { baseUrl: stub.apexUrl }],
      ["login.poll", { loginId: "login-1" }],
      ["login.cancel", { loginId: "login-1" }],
      ["redeemCode", { code: "ABCD-EFGH", baseUrl: stub.apexUrl }],
      ["signOut", null],
    ] as const) {
      await expect(rpc(host, method, input, asMember), method).rejects.toThrow(
        /requires owner privileges/u,
      );
    }

    expect(stub.requests).toEqual([]);
  });

  it("handles unknown login sessions, signed-out signOut, and JSON status output", async () => {
    const host = await loadAccount();

    await expect(
      rpc(host, "login.poll", { loginId: "missing-login-id" }),
    ).resolves.toMatchObject({
      login: null,
      status: { state: "signed-out" },
    });
    await expect(
      rpc(host, "login.cancel", { loginId: "missing-login-id" }),
    ).resolves.toEqual({ login: null });
    await expect(rpc(host, "signOut", null)).resolves.toMatchObject({
      revocation: "not-signed-in",
      status: { state: "signed-out", account: null },
    });

    const cliJson = await cli(host, ["status", "--json"]);

    expect(cliJson.exitCode).toBe(0);
    expect(JSON.parse(cliJson.stdout)).toMatchObject({
      state: "signed-out",
      account: null,
    });

    const badCli = await cli(host, ["unknown-command"]);

    expect(badCli.exitCode).not.toBe(0);

    expect(
      isAllowedBaseUrl("https://omnyo.link", { NODE_ENV: "production" }),
    ).toBe(true);
    expect(
      isAllowedBaseUrl("http://evil.example", { NODE_ENV: "production" }),
    ).toBe(false);
    expect(resolveDefaultBaseUrl({ NODE_ENV: "production" })).toBeTruthy();
  });
});
