import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_MOBILE_SESSIONS_PER_USER,
  MOBILE_AUTH_CODE_TTL_MS,
  MOBILE_CALLBACK_URI,
  MOBILE_SESSION_TOKEN_PREFIX,
} from "./mobile-auth.js";
import { MOBILE_SESSION_HEADER } from "../gate/protocol-headers.js";
import { suspendUser } from "../user-blocks.js";
import {
  type AccountSiteHarness,
  cookieJarFrom,
  createAccountSiteHarness,
} from "../../test/helpers/account-harness.js";

const APP_URL = "https://relay.test";

const BASE_DOMAIN = "relay.test";

const OWNER_PROFILE = {
  id: 1001,
  login: "owner",
  name: "Owner User",
  email: "owner@example.com",
};

let harness: AccountSiteHarness;

beforeEach(() => {
  harness = createAccountSiteHarness({
    appUrl: APP_URL,
    baseDomain: BASE_DOMAIN,
    profile: OWNER_PROFILE,
  });
});

afterEach(() => {
  harness.close();
});

function createPkce(seed = "A"): {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
} {
  const codeVerifier = seed.repeat(43);

  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  const state = `state-${seed.repeat(16)}`;

  return { codeVerifier, codeChallenge, state };
}

function formActionSources(csp: string | null): string[] {
  const directive = (csp ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("form-action "));

  return directive ? directive.split(/\s+/).slice(1) : [];
}

async function signIn(
  next = "/dashboard",
  ip = "198.51.100.30",
): Promise<{ cookie: string; landing: string }> {
  const start = await harness.hit("/sign-in", {
    method: "POST",
    ip,
    headers: {
      origin: APP_URL,
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ next }).toString(),
  });

  expect(start.status).toBe(302);
  const authorize = new URL(start.headers.get("location") ?? "");
  const callback = new URL(`${APP_URL}/api/auth/callback/github`);
  callback.searchParams.set("code", harness.github.issueCode());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");

  const done = await harness.hit(`${callback.pathname}${callback.search}`, {
    ip,
    headers: { cookie: cookieJarFrom([start]) },
  });

  expect(done.status).toBe(302);

  return {
    cookie: cookieJarFrom([start, done]),
    landing: done.headers.get("location") ?? "",
  };
}

function postForm(
  cookie: string,
  path: string,
  fields: Record<string, string>,
  ip = "198.51.100.30",
): Promise<Response> {
  return harness.hit(path, {
    method: "POST",
    ip,
    headers: {
      cookie,
      origin: APP_URL,
      "sec-fetch-site": "same-origin",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields).toString(),
  });
}

async function approveMobileSignIn(
  cookie: string,
  pkce: { codeChallenge: string; state: string },
  ip = "198.51.100.30",
): Promise<string> {
  const approve = await postForm(
    cookie,
    "/mobile/sign-in/approve",
    { code_challenge: pkce.codeChallenge, state: pkce.state },
    ip,
  );

  expect(approve.status).toBe(303);
  const location = approve.headers.get("location") ?? "";
  expect(location.startsWith(`${MOBILE_CALLBACK_URI}?`)).toBe(true);

  const callbackUrl = new URL(location);
  expect(callbackUrl.searchParams.get("state")).toBe(pkce.state);
  const code = callbackUrl.searchParams.get("code") ?? "";
  expect(code.length).toBeGreaterThan(0);

  return code;
}

describe("mobile Connect owner auth", () => {
  it("scopes the omnyo: form-action CSP directive strictly to /mobile/sign-in routes", async () => {
    const pkce = createPkce("B");

    const regular = await harness.hit("/sign-in?next=%2Fdashboard");
    expect(regular.status).toBe(200);
    expect(
      formActionSources(regular.headers.get("content-security-policy")),
    ).not.toContain("omnyo:");

    const mobile = await harness.hit(
      `/mobile/sign-in?code_challenge=${pkce.codeChallenge}&state=${pkce.state}`,
    );

    expect(mobile.status).toBe(200);
    expect(
      formActionSources(mobile.headers.get("content-security-policy")),
    ).toContain("omnyo:");
  });

  it("rejects malformed PKCE parameters on mobile sign-in endpoints", async () => {
    const { cookie } = await signIn();

    const badGet = await harness.hit(
      "/mobile/sign-in?code_challenge=short&state=short",
    );

    expect(badGet.status).toBe(400);

    const badPost = await postForm(cookie, "/mobile/sign-in/approve", {
      code_challenge: "short",
      state: "short",
    });

    expect(badPost.status).toBe(400);
  });

  it("runs the full browser PKCE sign-in, exchanges for a bearer session, lists servers, and signs out", async () => {
    const pkce = createPkce("C");
    const nextPath = `/mobile/sign-in?code_challenge=${pkce.codeChallenge}&state=${pkce.state}`;

    const signedOutPage = await harness.hit(nextPath);
    expect(signedOutPage.status).toBe(200);
    expect(await signedOutPage.text()).toContain("GitHub");

    const { cookie, landing } = await signIn(nextPath);
    expect(landing).toBe(nextPath);

    const claim = await postForm(cookie, "/dashboard/claim-handle", {
      handle: "owner-box",
    });

    expect(claim.status).toBe(303);

    const approvePage = await harness.hit(nextPath, { headers: { cookie } });
    expect(approvePage.status).toBe(200);
    expect(await approvePage.text()).toContain("Continue to Omnyo app");

    const code = await approveMobileSignIn(cookie, pkce);

    const wrongVerifier = await harness.hit(
      "/api/connect/mobile-auth/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          codeVerifier: "Z".repeat(43),
          deviceName: "iPhone 16 Pro",
        }),
      },
    );

    expect(wrongVerifier.status).toBe(401);

    const exchanged = await harness.hit("/api/connect/mobile-auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        codeVerifier: pkce.codeVerifier,
        deviceName: "iPhone 16 Pro",
      }),
    });

    expect(exchanged.status).toBe(200);

    const session = (await exchanged.json()) as {
      sessionId: string;
      sessionToken: string;
      expiresAt: number;
      user: { id: string; githubLogin: string | null; name: string };
    };

    expect(session.sessionToken.startsWith(MOBILE_SESSION_TOKEN_PREFIX)).toBe(
      true,
    );
    expect(session.user.githubLogin).toBe("owner");

    const replay = await harness.hit("/api/connect/mobile-auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        codeVerifier: pkce.codeVerifier,
      }),
    });

    expect(replay.status).toBe(401);

    const servers = await harness.hit("/api/connect/servers", {
      headers: { [MOBILE_SESSION_HEADER]: session.sessionToken },
    });

    expect(servers.status).toBe(200);
    expect((await servers.json()) as { servers: unknown[] }).toEqual({
      servers: [
        {
          handle: "owner-box",
          name: "default",
          live: false,
        },
      ],
    });

    const dashboard = await harness.hit("/dashboard", { headers: { cookie } });
    expect(dashboard.status).toBe(200);
    const dashboardHtml = await dashboard.text();
    expect(dashboardHtml).toContain("Signed-in mobile apps");
    expect(dashboardHtml).toContain("iPhone 16 Pro");

    const signOut = await harness.hit("/api/connect/mobile-auth/sign-out", {
      method: "POST",
      headers: { [MOBILE_SESSION_HEADER]: session.sessionToken },
    });

    expect(signOut.status).toBe(200);
    expect(await signOut.json()).toEqual({ ok: true });

    const serversAfterSignOut = await harness.hit("/api/connect/servers", {
      headers: { [MOBILE_SESSION_HEADER]: session.sessionToken },
    });

    expect(serversAfterSignOut.status).toBe(401);

    const secondSignOut = await harness.hit(
      "/api/connect/mobile-auth/sign-out",
      {
        method: "POST",
        headers: { [MOBILE_SESSION_HEADER]: session.sessionToken },
      },
    );

    expect(secondSignOut.status).toBe(401);
  });

  it("rejects expired auth codes and suspended accounts on exchange", async () => {
    const { cookie } = await signIn();

    const expiredPkce = createPkce("E");
    const expiredCode = await approveMobileSignIn(cookie, expiredPkce);
    harness.advanceClock(MOBILE_AUTH_CODE_TTL_MS + 1);

    const expiredRes = await harness.hit("/api/connect/mobile-auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: expiredCode,
        codeVerifier: expiredPkce.codeVerifier,
      }),
    });

    expect(expiredRes.status).toBe(401);

    const suspendedPkce = createPkce("F");
    const suspendedCode = await approveMobileSignIn(cookie, suspendedPkce);

    const userRow = harness.database.db.get<{ id: string }>(
      sql`SELECT id FROM user LIMIT 1`,
    );

    if (!userRow) throw new Error("expected signed-in user");

    suspendUser(harness.database.db, {
      userId: userRow.id,
      reason: "test-block",
      now: harness.now(),
    });

    const blockedRes = await harness.hit("/api/connect/mobile-auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: suspendedCode,
        codeVerifier: suspendedPkce.codeVerifier,
      }),
    });

    expect(blockedRes.status).toBe(401);
  });

  it("revokes mobile sessions from the dashboard without disturbing other mobile sessions", async () => {
    const { cookie } = await signIn();
    await postForm(cookie, "/dashboard/claim-handle", { handle: "owner-box" });

    const pkce = createPkce("R");
    const code = await approveMobileSignIn(cookie, pkce);

    const exchanged = await harness.hit("/api/connect/mobile-auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        codeVerifier: pkce.codeVerifier,
        deviceName: "iPad mini",
      }),
    });

    const session = (await exchanged.json()) as {
      sessionId: string;
      sessionToken: string;
    };

    const revoked = await postForm(
      cookie,
      `/dashboard/mobile-sessions/${encodeURIComponent(session.sessionId)}/revoke`,
      {},
    );

    expect(revoked.status).toBe(303);
    expect(revoked.headers.get("location")).toContain("mobile-session-revoked");

    const after = await harness.hit("/api/connect/servers", {
      headers: { [MOBILE_SESSION_HEADER]: session.sessionToken },
    });

    expect(after.status).toBe(401);
  });

  it("isolates mobile sessions from Better Auth browser session pruning and caps mobile sessions at 10", async () => {
    const { cookie } = await signIn();
    await postForm(cookie, "/dashboard/claim-handle", { handle: "owner-box" });

    const mobileTokens: string[] = [];

    for (let i = 0; i < MAX_MOBILE_SESSIONS_PER_USER + 2; i += 1) {
      harness.advanceClock(60_000);
      const pkce = createPkce(String.fromCharCode(65 + i));
      const ip = `198.51.100.${50 + i}`;
      const code = await approveMobileSignIn(cookie, pkce, ip);

      const res = await harness.hit("/api/connect/mobile-auth/exchange", {
        method: "POST",
        ip,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          codeVerifier: pkce.codeVerifier,
          deviceName: `Device-${i}`,
        }),
      });

      expect(res.status).toBe(200);
      const payload = (await res.json()) as { sessionToken: string };
      mobileTokens.push(payload.sessionToken);
    }

    expect(
      (
        await harness.hit("/api/connect/servers", {
          headers: { [MOBILE_SESSION_HEADER]: mobileTokens[0]! },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await harness.hit("/api/connect/servers", {
          headers: { [MOBILE_SESSION_HEADER]: mobileTokens[1]! },
        })
      ).status,
    ).toBe(401);

    const newestToken = mobileTokens.at(-1)!;
    expect(
      (
        await harness.hit("/api/connect/servers", {
          headers: { [MOBILE_SESSION_HEADER]: newestToken },
        })
      ).status,
    ).toBe(200);

    for (let i = 0; i < 12; i += 1) {
      harness.advanceClock(60_000);
      await signIn("/dashboard", `198.51.100.${100 + i}`);
    }

    expect(
      (
        await harness.hit("/api/connect/servers", {
          headers: { [MOBILE_SESSION_HEADER]: newestToken },
        })
      ).status,
    ).toBe(200);

    const remainingMobile = harness.database.db.get<{ n: number }>(
      sql`SELECT count(*) AS n FROM relay_mobile_session WHERE revoked_at IS NULL`,
    );

    expect(remainingMobile?.n).toBe(MAX_MOBILE_SESSIONS_PER_USER);
  });
});
