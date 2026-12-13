import { describe, expect, it, vi } from "vitest";
import {
  BOT_ACCESS_COOKIE,
  leaveDesktopBotSession,
  createAccountCookieSource,
  createCredentialCookieSource,
  createLocalServerCookieSource,
  installConnectDesktopSession,
  type DesktopCookieStore,
} from "../src/connect-desktop-session.js";

const CREDENTIAL = {
  credential: "bbcm_desktop",
  handle: "laptop",
  serverUrl: "https://laptop.example.test",
};

function createCookieStore(): DesktopCookieStore {
  let installed: { name: string; value: string } | null = null;

  return {
    async get() {
      return installed === null ? [] : [installed];
    },
    async set(details) {
      installed = { name: details.name, value: details.value };
    },
  };
}

const COOKIE = {
  domain: ".example.test",
  expiresAt: 1_800_000,
  name: "__Secure-bb-connect.desktop_session",
  value: "signed-session",
};

function localRpcResponse(): Response {
  return new Response(JSON.stringify({ ok: true, result: { cookie: COOKIE } }));
}

function gateResponse(): Response {
  return new Response(JSON.stringify({ cookie: COOKIE }));
}

describe("createAccountCookieSource", () => {
  it("mints a desktop session from the signed-in account", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith("/api/connect/servers")
        ? new Response(JSON.stringify({ servers: [{ handle: "laptop" }] }))
        : gateResponse(),
    );

    const result = await installConnectDesktopSession({
      cookieStore: createCookieStore(),
      mintCookie: createAccountCookieSource({
        accountCookie: {
          name: "__Secure-better-auth.session_token",
          value: "account-token",
        },
        fetchImpl: fetchImpl as typeof fetch,
        remoteServerUrl: "https://laptop.example.test",
        targetHandle: "laptop",
      }),
      remoteServerUrl: "https://laptop.example.test",
    });

    expect(result).toEqual({ expiresAt: 1_800_000, ok: true });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "https://laptop.example.test/api/connect/servers",
      {
        headers: { cookie: "__Secure-better-auth.session_token=account-token" },
        redirect: "error",
      },
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://laptop.example.test/api/connect/desktop-session",
      {
        method: "POST",
        headers: { cookie: "__Secure-better-auth.session_token=account-token" },
        redirect: "error",
      },
    );
  });

  it("uses the server origin including its protocol and port for local Connect", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ servers: [{ handle: "laptop" }] }))
      .mockResolvedValueOnce(gateResponse());

    const source = createAccountCookieSource({
      accountCookie: {
        name: "better-auth.session_token",
        value: "account-token",
      },
      fetchImpl,
      remoteServerUrl: "http://laptop.omnyo.localhost:8787/threads?view=full",
      targetHandle: "laptop",
    });

    await expect(source()).resolves.toEqual({ cookie: COOKIE, ok: true });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "http://laptop.omnyo.localhost:8787/api/connect/servers",
      {
        headers: { cookie: "better-auth.session_token=account-token" },
        redirect: "error",
      },
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "http://laptop.omnyo.localhost:8787/api/connect/desktop-session",
      {
        method: "POST",
        headers: { cookie: "better-auth.session_token=account-token" },
        redirect: "error",
      },
    );
  });

  it("checks the selected handle when the server uses a custom hostname", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ servers: [{ handle: "laptop" }] }))
      .mockResolvedValueOnce(gateResponse());

    const source = createAccountCookieSource({
      accountCookie: {
        name: "__Secure-better-auth.session_token",
        value: "account-token",
      },
      fetchImpl,
      remoteServerUrl: "https://omnyo.example.com",
      targetHandle: "laptop",
    });

    await expect(source()).resolves.toEqual({ cookie: COOKIE, ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports an expired account session as unauthorized", async () => {
    const source = createAccountCookieSource({
      accountCookie: { name: "better-auth.session_token", value: "expired" },
      fetchImpl: async () => new Response(null, { status: 401 }),
      remoteServerUrl: "http://laptop.omnyo.localhost:8787",
      targetHandle: "laptop",
    });

    await expect(source()).resolves.toEqual({
      code: "unauthorized",
      detail: "Omnyo Connect sign-in is no longer valid",
      ok: false,
    });
  });

  it("rejects a sign-in from an account that does not own the server", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ servers: [{ handle: "other" }] })),
    );

    const source = createAccountCookieSource({
      accountCookie: {
        name: "__Secure-better-auth.session_token",
        value: "other-account",
      },
      fetchImpl: fetchImpl as typeof fetch,
      remoteServerUrl: "https://laptop.example.test",
      targetHandle: "laptop",
    });

    await expect(source()).resolves.toEqual({
      code: "unauthorized",
      detail: "this account does not own the selected server",
      ok: false,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

function successfulSource() {
  return async () => ({ cookie: COOKIE, ok: true }) as const;
}

describe("installConnectDesktopSession", () => {
  it("never installs a bot session through a Connect exchange or an obsolete renewal", async () => {
    const cookieStore = createCookieStore();
    const set = vi.spyOn(cookieStore, "set");

    const install = (name: string, current: boolean) =>
      installConnectDesktopSession({
        cookieStore,
        isCurrent: () => current,
        mintCookie: async () => ({ ok: true, cookie: { ...COOKIE, name } }),
        remoteServerUrl: CREDENTIAL.serverUrl,
      });

    await expect(install(BOT_ACCESS_COOKIE, true)).resolves.toMatchObject({
      ok: false,
      code: "invalid_response",
    });
    await expect(install(COOKIE.name, false)).resolves.toMatchObject({
      ok: false,
      code: "request_rejected",
    });
    expect(set).not.toHaveBeenCalled();
    await expect(
      install("__Secure-omnyo-connect.desktop_session", true),
    ).resolves.toMatchObject({ ok: true });
  });

  it("installs and verifies the cookie the source minted", async () => {
    const cookieStore = createCookieStore();
    const set = vi.spyOn(cookieStore, "set");
    const get = vi.spyOn(cookieStore, "get");

    await expect(
      installConnectDesktopSession({
        cookieStore,
        mintCookie: successfulSource(),
        remoteServerUrl: "https://laptop.example.test",
      }),
    ).resolves.toEqual({ expiresAt: 1_800_000, ok: true });
    expect(set).toHaveBeenCalledWith({
      domain: ".example.test",
      expirationDate: 1800,
      httpOnly: true,
      name: "__Secure-bb-connect.desktop_session",
      path: "/",
      sameSite: "lax",
      secure: true,
      url: "https://laptop.example.test",
      value: "signed-session",
    });
    expect(get).toHaveBeenCalledWith({
      name: "__Secure-bb-connect.desktop_session",
      url: "https://laptop.example.test",
    });
  });

  it("passes a mint failure through untouched", async () => {
    await expect(
      installConnectDesktopSession({
        cookieStore: createCookieStore(),
        mintCookie: async () => ({
          code: "unauthorized",
          detail: "revoked",
          ok: false,
        }),
        remoteServerUrl: "https://laptop.example.test",
      }),
    ).resolves.toEqual({ code: "unauthorized", detail: "revoked", ok: false });
  });

  it("fails when Electron rejects or does not retain the cookie", async () => {
    await expect(
      installConnectDesktopSession({
        cookieStore: {
          async get() {
            return [];
          },
          async set() {
            throw new Error("cookie rejected");
          },
        },
        mintCookie: successfulSource(),
        remoteServerUrl: "https://laptop.example.test",
      }),
    ).resolves.toEqual({
      code: "cookie_install_failed",
      detail: "cookie rejected",
      ok: false,
    });

    await expect(
      installConnectDesktopSession({
        cookieStore: {
          async get() {
            return [];
          },
          async set() {},
        },
        mintCookie: successfulSource(),
        remoteServerUrl: "https://laptop.example.test",
      }),
    ).resolves.toEqual({
      code: "cookie_verification_failed",
      detail: "Electron did not retain the desktop session cookie",
      ok: false,
    });
  });
});

describe("createLocalServerCookieSource", () => {
  it("exchanges through the local plugin RPC", async () => {
    const fetchImpl = vi.fn(async () => localRpcResponse());
    await expect(
      createLocalServerCookieSource({
        fetchImpl,
        localServerUrl: "http://127.0.0.1:38886",
      })(),
    ).resolves.toEqual({ cookie: COOKIE, ok: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL(
        "http://127.0.0.1:38886/api/v1/plugins/connect/rpc/createDesktopSession",
      ),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("reports unavailable, rejected, and malformed responses", async () => {
    await expect(
      createLocalServerCookieSource({
        fetchImpl: async () => {
          throw new Error("offline");
        },
        localServerUrl: "http://127.0.0.1:38886",
      })(),
    ).resolves.toEqual({ code: "network", detail: "offline", ok: false });

    await expect(
      createLocalServerCookieSource({
        fetchImpl: async () => new Response("no", { status: 503 }),
        localServerUrl: "http://127.0.0.1:38886",
      })(),
    ).resolves.toEqual({
      code: "request_rejected",
      detail: "HTTP 503",
      ok: false,
    });

    await expect(
      createLocalServerCookieSource({
        fetchImpl: async () => new Response(JSON.stringify({ ok: true })),
        localServerUrl: "http://127.0.0.1:38886",
      })(),
    ).resolves.toEqual({
      code: "invalid_response",
      detail: "response did not match the contract",
      ok: false,
    });
  });
});

describe("createCredentialCookieSource", () => {
  it("mints straight from the connect gate with the machine credential", async () => {
    const fetchImpl = vi.fn(async () => gateResponse());
    await expect(
      createCredentialCookieSource({ credential: CREDENTIAL, fetchImpl })(),
    ).resolves.toEqual({ cookie: COOKIE, ok: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://laptop.example.test/api/connect/desktop-session",
      expect.objectContaining({
        headers: { "x-omnyo-connect-machine": "bbcm_desktop" },
        method: "POST",
      }),
    );
  });

  it("reports a refused credential as unauthorized so the caller can drop it", async () => {
    await expect(
      createCredentialCookieSource({
        credential: CREDENTIAL,
        fetchImpl: async () => new Response("no", { status: 403 }),
      })(),
    ).resolves.toMatchObject({ code: "unauthorized", ok: false });
  });
});

describe("leaving a desktop bot session", () => {
  it.each([true, false])(
    "ends only bot access on a server or account switch, online %s",
    async (online) => {
      const origin = CREDENTIAL.serverUrl;

      const cookies = {
        get: vi.fn(async () => [
          { name: BOT_ACCESS_COOKIE, value: "confirmed" },
        ]),
        remove: vi.fn(async () => {}),
      };

      const fetch = vi.fn(async () => {
        if (!online) throw new Error("offline");

        return Response.json({ status: "cancelled" });
      });

      const warn = vi.fn();
      await leaveDesktopBotSession({ origin, cookies, fetch, warn });
      expect(fetch).toHaveBeenCalledWith(
        `${origin}/api/v1/system/bot-access`,
        expect.objectContaining({
          method: "POST",
          credentials: "include",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            origin,
            "x-omnyo-app-surface": "desktop",
          },
          body: JSON.stringify({ action: "logout" }),
        }),
      );
      expect(cookies.remove).toHaveBeenCalledExactlyOnceWith(
        origin,
        BOT_ACCESS_COOKIE,
      );
      expect(warn).toHaveBeenCalledTimes(online ? 0 : 1);
    },
  );

  it("does not start any session while switching ordinary chat", async () => {
    const fetch = vi.fn();
    const cookies = { get: async () => [], remove: vi.fn() };
    await leaveDesktopBotSession({
      origin: CREDENTIAL.serverUrl,
      cookies,
      fetch,
      warn: vi.fn(),
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(cookies.remove).not.toHaveBeenCalled();
  });
});
