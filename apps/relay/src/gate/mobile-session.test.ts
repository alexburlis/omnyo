import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  issueMobileAuthCode,
  exchangeMobileAuthCode,
  revokeMobileSessionById,
  revokeMobileSessionByToken,
  MOBILE_SESSION_TTL_MS,
} from "../account/mobile-auth.js";
import { CONNECT_SESSION_UPDATE_AGE_SECONDS } from "../connect-db/index.js";
import { SECURE_DESKTOP_SESSION_COOKIE } from "./cookies.js";
import {
  GATE_AUTH_HEADER,
  GATE_CALLER_SURFACE_HEADER,
  GATE_MACHINE_ID_HEADER,
  GATE_USER_ID_HEADER,
  MOBILE_SESSION_HEADER,
} from "./protocol-headers.js";
import {
  type Harness,
  type TestUser,
  openWs,
  send,
  startHarness,
} from "../../test/gate-test-harness.js";

const ALICE_HOST = "alice.relay.test";

let h: Harness;

let alice: TestUser;

let bob: TestUser;

function createSessionTokenForUser(userId: string): {
  sessionId: string;
  sessionToken: string;
  expiresAt: number;
} {
  const codeVerifier = "S".repeat(43);

  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  const issued = issueMobileAuthCode(h.database.db, {
    userId,
    codeChallenge,
    now: h.clock.now(),
  });

  const exchanged = exchangeMobileAuthCode(h.database.db, {
    code: issued.code,
    codeVerifier,
    deviceName: "Test iPhone",
    clientIp: "198.51.100.7",
    now: h.clock.now(),
  });

  if (!exchanged.ok) {
    throw new Error("Expected mobile auth exchange to succeed");
  }

  return exchanged;
}

async function mintDesktopCookie(mobileSessionToken: string): Promise<string> {
  const response = await send(h.port, {
    host: ALICE_HOST,
    path: "/api/connect/desktop-session",
    method: "POST",
    headers: { [MOBILE_SESSION_HEADER]: mobileSessionToken },
  });

  expect(response.status).toBe(200);

  const body = JSON.parse(response.body) as {
    cookie: { name: string; value: string; domain: string };
  };

  expect(body.cookie.name).toBe(SECURE_DESKTOP_SESSION_COOKIE);
  expect(body.cookie.domain).toBe(".relay.test");

  return `${body.cookie.name}=${body.cookie.value}`;
}

const connectUsage = { excludedUserId: "other", record: vi.fn() };

beforeEach(async () => {
  connectUsage.record.mockReset();
  connectUsage.excludedUserId = "other";
  h = await startHarness({ connectUsage });
  alice = h.addUser("alice");
  bob = h.addUser("bob");
  h.addServer(alice.id, "alice");
  h.tunnels.connect("alice");
});

afterEach(async () => {
  vi.useRealTimers();
  await h.close();
});

describe("mobile session gate auth", () => {
  it("counts accepted app connections only, excluding the configured owner", async () => {
    const cookie = await mintDesktopCookie(
      createSessionTokenForUser(alice.id).sessionToken,
    );

    const open = async (path: string) => {
      const result = await openWs(h.port, {
        host: ALICE_HOST,
        path,
        headers: { cookie },
      });

      expect(result.kind).toBe("open");
      result.socket?.terminate();
    };

    await open("/api/v1/events");
    await open("/ws?resume=true");
    expect(connectUsage.record).toHaveBeenCalledTimes(1);
    connectUsage.excludedUserId = alice.id;
    await open("/ws");
    expect(connectUsage.record).toHaveBeenCalledTimes(1);
    connectUsage.excludedUserId = bob.id;
    connectUsage.record.mockImplementationOnce(() => {
      throw new Error("storage unavailable");
    });
    await open("/ws");
    expect(connectUsage.record).toHaveBeenCalledTimes(2);
  });

  it("lists tenant servers and issues session-backed desktop cookies that forward as app owner", async () => {
    const mobile = createSessionTokenForUser(alice.id);

    const servers = await send(h.port, {
      host: ALICE_HOST,
      path: "/api/connect/servers",
      headers: { [MOBILE_SESSION_HEADER]: mobile.sessionToken },
    });

    expect(servers.status).toBe(200);
    expect(JSON.parse(servers.body)).toEqual({
      servers: [{ handle: "alice", name: "alice", live: true }],
    });

    const cookie = await mintDesktopCookie(mobile.sessionToken);
    expect(h.tunnels.httpRequests).toHaveLength(0);

    const proxied = await send(h.port, {
      host: ALICE_HOST,
      path: "/api/v1/threads",
      headers: {
        cookie,
        [MOBILE_SESSION_HEADER]: "untrusted-client-header",
      },
    });

    expect(proxied.status).toBe(200);

    const upstreamHeaders = (
      JSON.parse(proxied.body) as { headers: Record<string, string> }
    ).headers;

    expect(upstreamHeaders[GATE_AUTH_HEADER]).toBe("session");
    expect(upstreamHeaders[GATE_CALLER_SURFACE_HEADER]).toBe("app");
    expect(upstreamHeaders[GATE_USER_ID_HEADER]).toBe(alice.id);
    expect(upstreamHeaders[GATE_MACHINE_ID_HEADER]).toBeUndefined();
    expect(upstreamHeaders[MOBILE_SESSION_HEADER]).toBeUndefined();
  });

  it("refuses unauthorized or cross-account tokens and rejects mobile sessions on disconnect/machine-label", async () => {
    const bobMobile = createSessionTokenForUser(bob.id);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/servers",
          headers: { [MOBILE_SESSION_HEADER]: "omnyoms_invalid" },
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/servers",
          headers: { [MOBILE_SESSION_HEADER]: bobMobile.sessionToken },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/desktop-session",
          method: "POST",
          headers: { [MOBILE_SESSION_HEADER]: bobMobile.sessionToken },
        })
      ).status,
    ).toBe(403);

    const aliceMobile = createSessionTokenForUser(alice.id);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/disconnect",
          method: "POST",
          headers: { [MOBILE_SESSION_HEADER]: aliceMobile.sessionToken },
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/machine-label",
          method: "POST",
          body: JSON.stringify({ desiredName: "renamed" }),
          headers: {
            "content-type": "application/json",
            [MOBILE_SESSION_HEADER]: aliceMobile.sessionToken,
          },
        })
      ).status,
    ).toBe(401);
  });

  it("immediately invalidates the desktop cookie and closes live WebSockets on sweep when revoked", async () => {
    const byId = createSessionTokenForUser(alice.id);
    const cookie = await mintDesktopCookie(byId.sessionToken);

    const ws = await openWs(h.port, {
      host: ALICE_HOST,
      path: "/api/v1/events",
      headers: { cookie },
    });

    expect(ws.kind).toBe("open");

    if (ws.socket === null) throw new Error("Expected open WebSocket");

    const closed = new Promise<number>((resolve) => {
      ws.socket!.once("close", (code) => resolve(code));
    });

    expect(
      revokeMobileSessionById(
        h.database.db,
        alice.id,
        byId.sessionId,
        h.clock.now(),
      ),
    ).toBe(true);

    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/v1/threads",
          headers: { cookie },
        })
      ).status,
    ).toBe(401);

    h.gate.sweep();
    await expect(closed).resolves.toBeTypeOf("number");

    const byToken = createSessionTokenForUser(alice.id);
    expect(
      revokeMobileSessionByToken(
        h.database.db,
        byToken.sessionToken,
        h.clock.now(),
      ),
    ).toBe(true);
    expect(
      (
        await send(h.port, {
          host: ALICE_HOST,
          path: "/api/connect/desktop-session",
          method: "POST",
          headers: { [MOBILE_SESSION_HEADER]: byToken.sessionToken },
        })
      ).status,
    ).toBe(401);
  });

  it("preserves the 30-day mobile session expiry during desktop cookie sliding renewal", async () => {
    const mobile = createSessionTokenForUser(alice.id);
    const cookie = await mintDesktopCookie(mobile.sessionToken);

    const rowBefore = h.database.db.get<{
      session_id: string;
      expires_at: number;
    }>(
      sql`SELECT session_id, expires_at FROM relay_mobile_session WHERE id = ${mobile.sessionId}`,
    );

    if (!rowBefore) throw new Error("Expected mobile session row");

    const expectedExpiry = h.clock.now() + MOBILE_SESSION_TTL_MS;
    expect(rowBefore.expires_at).toBe(expectedExpiry);

    h.clock.advance((CONNECT_SESSION_UPDATE_AGE_SECONDS + 120) * 1000);

    const renewed = await send(h.port, {
      host: ALICE_HOST,
      path: "/api/v1/threads",
      headers: { cookie },
    });

    expect(renewed.status).toBe(200);
    expect(
      renewed.setCookies.some((entry) =>
        entry.startsWith(`${SECURE_DESKTOP_SESSION_COOKIE}=`),
      ),
    ).toBe(true);

    const sessionRow = h.database.db.get<{ expires_at: number }>(
      sql`SELECT expires_at FROM session WHERE id = ${rowBefore.session_id}`,
    );

    expect(sessionRow?.expires_at).toBeGreaterThanOrEqual(expectedExpiry);
  });
});
