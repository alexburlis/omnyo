import { createNodeOmnyoSdk } from "@omnyo/sdk/node";
import {
  LOCAL_AUTH_COOKIE_NAME,
  deriveLocalCliAuthToken,
  deriveLocalSessionCookieValue,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import { INBOX_CALLER_THREAD_HEADER } from "@omnyo/domain";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { seedThreadFixture } from "../helpers/seed.js";
import {
  createTestAppHarness,
  createTestDaemonHostKey,
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

function rejectedWebSocketStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once("open", () => {
      socket.terminate();
      reject(new Error(`WebSocket unexpectedly opened at ${url}`));
    });
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      resolve(status);
    });
    socket.once("error", () => {});
  });
}

describe("local coordinator authentication (P0-1)", () => {
  it("accepts a scoped CLI credential for the API but refuses browser exchange", async () => {
    server = await startTestServer();
    const scoped = deriveLocalCliAuthToken(server.localAuthToken);

    const api = await server.rawApp.request("/api/v1/system/config", {
      headers: {
        [LOCAL_AUTH_TOKEN_HEADER]: scoped,
        "x-omnyo-app-surface": "desktop",
      },
    });

    expect(api.status).toBe(200);

    const getExchange = await server.rawApp.request(
      `/_omnyo/auth/local?token=${encodeURIComponent(scoped)}`,
    );

    expect(getExchange.status).toBe(401);
    expect(getExchange.headers.get("set-cookie")).toBeNull();

    const postExchange = await server.rawApp.request("/_omnyo/auth/local", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: scoped }),
    });

    expect(postExchange.status).toBe(401);
    expect(postExchange.headers.get("set-cookie")).toBeNull();

    const forged = await server.rawApp.request("/api/v1/system/config", {
      headers: {
        cookie: `${LOCAL_AUTH_COOKIE_NAME}=${deriveLocalSessionCookieValue(scoped)}`,
      },
    });

    expect(forged.status).toBe(401);

    const ownerExchange = await server.rawApp.request(
      `/_omnyo/auth/local?token=${encodeURIComponent(server.localAuthToken)}`,
    );

    expect(ownerExchange.status).toBe(302);
    expect(ownerExchange.headers.get("set-cookie")).toContain(
      LOCAL_AUTH_COOKIE_NAME,
    );
  });
  it("fails closed with 401 across API, WS, preview, and internal loopback owner routes", async () => {
    server = await startTestServer();
    const { baseUrl, rawApp } = server;

    const unauthChecks = await Promise.all([
      rawApp.request("/api/v1/system/config"),
      rawApp.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      rawApp.request("/api/v1/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      rawApp.request("/api/v1/terminals/term-1/input", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: "id\n" }),
      }),
      rawApp.request("/api/v1/plugins/connect/rpc/createDesktopSession", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "null",
      }),
      rawApp.request("/internal/hosts/enroll-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      rawApp.request("/internal/server-move/pending"),
      rawApp.request("/preview/prv-1"),
      rawApp.request("/preview/prv-1/access", {
        method: "POST",
        headers: {
          origin: baseUrl,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    ]);

    for (const response of unauthChecks) {
      expect(response.status).toBe(401);
    }

    const forged = await rawApp.request("/api/v1/system/config", {
      headers: { [LOCAL_AUTH_TOKEN_HEADER]: "omnyolt_wrong" },
    });

    expect(forged.status).toBe(401);

    const forgedCookie = await rawApp.request("/api/v1/system/config", {
      headers: { cookie: `${LOCAL_AUTH_COOKIE_NAME}=v1.deadbeef` },
    });

    expect(forgedCookie.status).toBe(401);

    expect(
      await rejectedWebSocketStatus(`${baseUrl.replace(/^http/u, "ws")}/ws`),
    ).toBe(401);
    expect(
      await rejectedWebSocketStatus(
        `${baseUrl.replace(/^http/u, "ws")}/ws/terminals/term-1`,
      ),
    ).toBe(401);
  });

  it("supports header token and HttpOnly session cookie auth while preserving forbidAuthorization routes", async () => {
    const harness = await createTestAppHarness();

    try {
      const { rawApp, localAuthToken } = harness;

      const withToken = await rawApp.request("/api/v1/system/config", {
        headers: { [LOCAL_AUTH_TOKEN_HEADER]: localAuthToken },
      });

      expect(withToken.status).toBe(200);

      const reloadOk = await rawApp.request("/api/v1/system/config/reload", {
        method: "POST",
        headers: {
          [LOCAL_AUTH_TOKEN_HEADER]: localAuthToken,
          "content-type": "application/json",
        },
      });

      expect(reloadOk.status).toBe(200);

      const reloadWithAuthHeader = await rawApp.request(
        "/api/v1/system/config/reload",
        {
          method: "POST",
          headers: {
            [LOCAL_AUTH_TOKEN_HEADER]: localAuthToken,
            authorization: "Bearer should-be-rejected",
            "content-type": "application/json",
          },
        },
      );

      expect(reloadWithAuthHeader.status).toBe(403);

      const login = await rawApp.request("/_omnyo/auth/local", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: localAuthToken }),
      });

      expect(login.status).toBe(200);
      const setCookie = login.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${LOCAL_AUTH_COOKIE_NAME}=v1.`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).not.toContain("Secure");

      const cookiePair = setCookie.split(";")[0] ?? "";

      const withCookie = await rawApp.request("/api/v1/system/config", {
        headers: { cookie: cookiePair },
      });

      expect(withCookie.status).toBe(200);

      const logout = await rawApp.request("/_omnyo/auth/logout", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
        },
        body: "{}",
      });

      expect(logout.status).toBe(200);
      expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    } finally {
      await harness.cleanup();
    }
  });

  it("rate-limits brute-force local auth attempts and blocks GET bootstrap over Connect gate", async () => {
    const harness = await createTestAppHarness();

    try {
      const { rawApp, localAuthToken, tunnelProofToken } = harness;

      const gatedAttempt = await rawApp.request(
        `/_omnyo/auth/local?token=${encodeURIComponent(localAuthToken)}`,
        {
          headers: {
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-gate-auth": "session",
            "x-omnyo-tunnel-proof": tunnelProofToken,
          },
        },
      );

      expect(gatedAttempt.status).toBe(403);

      for (let attempt = 0; attempt < 10; attempt += 1) {
        const res = await rawApp.request("/_omnyo/auth/local", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "omnyolt_bad" }),
        });

        expect(res.status).toBe(401);
      }

      const throttled = await rawApp.request("/_omnyo/auth/local", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: localAuthToken }),
      });

      expect(throttled.status).toBe(429);
    } finally {
      await harness.cleanup();
    }
  });

  it("preserves exempt routes and scopes daemon Bearer access without owner management rights", async () => {
    const harness = await createTestAppHarness();

    try {
      const { host: hostA, thread: threadA } = seedThreadFixture(harness, {
        session: { id: "host-a" },
      });

      const { thread: threadB } = seedThreadFixture(harness, {
        session: { id: "host-b" },
      });

      const health = await harness.rawApp.request("/health");
      expect(health.status).toBe(200);

      const hostKeyA = createTestDaemonHostKey({ hostId: hostA.id });

      const threadRead = await harness.rawApp.request(
        `/api/v1/threads/${threadA.id}`,
        {
          headers: {
            authorization: `Bearer ${hostKeyA}`,
            [INBOX_CALLER_THREAD_HEADER]: threadA.id,
          },
        },
      );

      expect(threadRead.status).toBe(200);

      const crossHostThread = await harness.rawApp.request(
        `/api/v1/threads/${threadB.id}`,
        {
          headers: {
            authorization: `Bearer ${hostKeyA}`,
            [INBOX_CALLER_THREAD_HEADER]: threadB.id,
          },
        },
      );

      expect(crossHostThread.status).toBe(403);

      const ownerRouteAttempt = await harness.rawApp.request(
        "/api/v1/system/config/reload",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${hostKeyA}`,
            "content-type": "application/json",
          },
        },
      );

      expect(ownerRouteAttempt.status).toBe(403);
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses to auto-attach local auth token to non-loopback SDK targets", async () => {
    const seenHeaders: Headers[] = [];
    const previous = process.env.OMNYO_LOCAL_AUTH_TOKEN;
    process.env.OMNYO_LOCAL_AUTH_TOKEN = "omnyolt_should_not_leak";

    try {
      const sdk = createNodeOmnyoSdk({
        baseUrl: "https://remote.example.test",
        fetch: async (_input, init) => {
          seenHeaders.push(new Headers(init?.headers));

          return new Response(JSON.stringify({ threads: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      });

      await sdk.threads.list();
      expect(seenHeaders[0]?.has(LOCAL_AUTH_TOKEN_HEADER)).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.OMNYO_LOCAL_AUTH_TOKEN;
      } else {
        process.env.OMNYO_LOCAL_AUTH_TOKEN = previous;
      }
    }
  });

  it("rejects untrusted browser origins with 403 before local auth 401", async () => {
    const harness = await createTestAppHarness();

    try {
      const response = await harness.rawApp.request("/api/v1/system/config", {
        headers: { origin: "https://untrusted.example" },
      });

      expect(response.status).toBe(403);
    } finally {
      await harness.cleanup();
    }
  });
});
