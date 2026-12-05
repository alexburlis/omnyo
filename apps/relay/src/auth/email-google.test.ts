import { generateKeyPairSync, sign } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_IP_HEADER } from "../contracts.js";
import { openRelayDatabase, type RelayDatabase } from "../db.js";
import { sourceMigrationDirectories } from "../migrations.js";
import { createRelayAuth, type RelayAuth } from "./index.js";
import { createLocalEmailSender } from "./mailwerk.js";
import { SESSION_COOKIE_NAME } from "./cookies.js";
import { claimHandle, type Deps } from "../account/api.js";
import { createOtpRateLimiter } from "./verified-email.js";

const APP_URL = "https://relay.example";

const GOOGLE_CLIENT = "local-test-google-client";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

const jwk = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "local-test-key",
  alg: "RS256",
  use: "sig",
};

let database: RelayDatabase;

let relay: RelayAuth;

let sender: ReturnType<typeof createLocalEmailSender>;

let profile: {
  sub: string;
  email: string;
  email_verified: boolean;
  hd?: string;
};

let tokenClaims: Record<string, unknown>;

let nonce: string;

let invalidSignature: boolean;

function headers(cookie?: string): Headers {
  const result = new Headers({
    origin: APP_URL,
    "content-type": "application/json",
    [CLIENT_IP_HEADER]: "192.0.2.20",
  });

  if (cookie) result.set("cookie", cookie);

  return result;
}

function cookieOf(response: Response): string | undefined {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`))
    ?.split(";")[0];
}

function post(path: string, body: unknown, cookie?: string): Promise<Response> {
  return relay.service.handler(
    new Request(`${APP_URL}/api/auth${path}`, {
      method: "POST",
      headers: headers(cookie),
      body: JSON.stringify(body),
    }),
  );
}

async function otp(email: string): Promise<Response> {
  expect(
    (await post("/email-otp/send-verification-otp", { email, type: "sign-in" }))
      .status,
  ).toBe(200);
  const message = sender.messages.at(-1);

  if (!message || !("code" in message)) throw new Error("No sign-in code");

  return post("/sign-in/email-otp", { email, otp: message.code });
}

async function google(
  cookie?: string,
): Promise<{ response: Response; authorization: URL }> {
  const started = cookie
    ? await post(
        "/link-social",
        { provider: "google", callbackURL: "/dashboard" },
        cookie,
      )
    : await post("/sign-in/social", {
        provider: "google",
        callbackURL: "/dashboard",
      });

  expect(started.status).toBe(200);
  const result: unknown = await started.json();

  if (
    !result ||
    typeof result !== "object" ||
    !("url" in result) ||
    typeof result.url !== "string"
  )
    throw new Error("No OAuth redirect");
  const authorization = new URL(result.url);
  nonce = authorization.searchParams.get("nonce") ?? "";
  const state = authorization.searchParams.get("state");

  const stateCookies = started.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

  const callbackHeaders = headers(
    [cookie, stateCookies].filter(Boolean).join("; "),
  );

  const response = await relay.service.handler(
    new Request(
      `${APP_URL}/api/auth/callback/google?code=local-test-code&state=${state}`,
      { headers: callbackHeaders },
    ),
  );

  return { response, authorization };
}

beforeEach(() => {
  database = openRelayDatabase(":memory:", sourceMigrationDirectories());
  sender = createLocalEmailSender();
  profile = {
    sub: "subject-001",
    email: "person@example.com",
    email_verified: true,
    hd: "example.com",
  };
  tokenClaims = {};
  nonce = "";
  invalidSignature = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );

      if (
        url.origin === "https://www.googleapis.com" &&
        url.pathname === "/oauth2/v3/certs"
      )
        return Response.json({ keys: [jwk] });

      if (
        url.origin !== "https://oauth2.googleapis.com" ||
        url.pathname !== "/token"
      )
        throw new Error("Unexpected provider request");
      const now = Math.floor(Date.now() / 1000);

      const head = Buffer.from(
        JSON.stringify({ alg: "RS256", kid: jwk.kid }),
      ).toString("base64url");

      const payload = Buffer.from(
        JSON.stringify({
          ...profile,
          name: "Example Person",
          iss: "https://accounts.google.com",
          aud: GOOGLE_CLIENT,
          iat: now,
          exp: now + 3600,
          nonce,
          ...tokenClaims,
        }),
      ).toString("base64url");

      const signingInput = `${head}.${payload}`;

      let signature = sign(
        "RSA-SHA256",
        Buffer.from(signingInput),
        keys.privateKey,
      ).toString("base64url");

      if (invalidSignature)
        signature = `${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;

      return Response.json({
        access_token: "local-google-access",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: `${signingInput}.${signature}`,
      });
    }),
  );
  relay = createRelayAuth(
    {
      appUrl: APP_URL,
      betterAuthSecret: "email-google-local-test-secret-material-0123456789",
      github: {
        clientId: "local-github-client",
        clientSecret: "local-github-secret",
        openSignUp: true,
      },
      google: { clientId: GOOGLE_CLIENT, clientSecret: "local-google-secret" },
    },
    database,
    { emailSender: sender },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  database.close();
});

describe("email authentication", () => {
  it("reports delivery failure without returning successful OTP issuance", async () => {
    relay = createRelayAuth(
      {
        appUrl: APP_URL,
        betterAuthSecret: "email-google-local-test-secret-material-0123456789",
        github: {
          clientId: "local-github-client",
          clientSecret: "local-github-secret",
          openSignUp: true,
        },
      },
      database,
      {
        emailSender: {
          async sendSignInCode() {
            throw new Error("local-delivery-failure");
          },
          async sendTeamInvite() {},
        },
      },
    );
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "person@example.com",
          type: "sign-in",
        })
      ).status,
    ).toBe(503);
  });
  it("proves OTP ownership once, hashes the code, and returns only a host cookie", async () => {
    const sent = await post("/email-otp/send-verification-otp", {
      email: "Person@Example.com",
      type: "sign-in",
    });

    expect(sent.status).toBe(200);
    const message = sender.messages[0];

    if (!message || !("code" in message)) throw new Error("No code");

    const stored = database.db.get<{ value: string }>(
      sql`SELECT value FROM verification WHERE identifier LIKE '%person@example.com'`,
    );

    expect(stored?.value).not.toContain(message.code);

    const signedIn = await post("/sign-in/email-otp", {
      email: "person@example.com",
      otp: message.code,
    });

    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ status: true });
    expect(cookieOf(signedIn)).toBeDefined();
    expect(
      database.db.get(sql`SELECT email, source FROM verified_email`),
    ).toEqual({ email: "person@example.com", source: "email-otp" });
    expect(
      (
        await post("/sign-in/email-otp", {
          email: "person@example.com",
          otp: message.code,
        })
      ).status,
    ).toBe(400);
  });
  it("rejects synthetic mailboxes and unsupported OTP purposes before delivery", async () => {
    for (const email of [
      "42+person@users.noreply.github.com",
      "subject@unverified.google.invalid",
    ])
      expect(
        (
          await post("/email-otp/send-verification-otp", {
            email,
            type: "sign-in",
          })
        ).status,
      ).toBe(400);
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "person@example.com",
          type: "forget-password",
        })
      ).status,
    ).toBe(400);
    expect(sender.messages).toHaveLength(0);
  });
  it("limits code issuance by address and IP", async () => {
    for (let index = 0; index < 3; index++)
      expect(
        (
          await post("/email-otp/send-verification-otp", {
            email: "person@example.com",
            type: "sign-in",
          })
        ).status,
      ).toBe(200);
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "person@example.com",
          type: "sign-in",
        })
      ).status,
    ).toBe(429);

    for (let index = 0; index < 6; index++)
      expect(
        (
          await post("/email-otp/send-verification-otp", {
            email: `person${index}@example.com`,
            type: "sign-in",
          })
        ).status,
      ).toBe(200);
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "overflow@example.com",
          type: "sign-in",
        })
      ).status,
    ).toBe(429);
  });
  it("bounds distributed code issuance with a global budget", async () => {
    const limiter = createOtpRateLimiter(() => 1_000);

    for (let index = 0; index < 100; index++)
      expect(
        await limiter(
          new Headers({ [CLIENT_IP_HEADER]: `192.0.2.${index}` }),
          `person${index}@example.com`,
        ),
      ).toBe(true);
    expect(
      await limiter(
        new Headers({ [CLIENT_IP_HEADER]: "198.51.100.1" }),
        "overflow@example.com",
      ),
    ).toBe(false);
  });
  it("limits invalid verification attempts and rejects expired codes", async () => {
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "person@example.com",
          type: "sign-in",
        })
      ).status,
    ).toBe(200);
    const message = sender.messages.at(-1);

    if (!message || !("code" in message)) throw new Error("No code");
    const wrong = message.code === "000000" ? "111111" : "000000";

    for (let index = 0; index < 3; index++)
      expect(
        (
          await post("/sign-in/email-otp", {
            email: "person@example.com",
            otp: wrong,
          })
        ).status,
      ).toBe(400);
    expect(
      (
        await post("/sign-in/email-otp", {
          email: "person@example.com",
          otp: message.code,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await post("/email-otp/send-verification-otp", {
          email: "expired@example.com",
          type: "sign-in",
        })
      ).status,
    ).toBe(200);
    const expired = sender.messages.at(-1);

    if (!expired || !("code" in expired)) throw new Error("No code");
    database.db.run(sql`UPDATE verification SET expires_at = 0`);
    expect(
      (
        await post("/sign-in/email-otp", {
          email: "expired@example.com",
          otp: expired.code,
        })
      ).ok,
    ).toBe(false);
  });
  it("separates new-account admission, returning login and workspace creation", async () => {
    const config = {
      appUrl: APP_URL,
      betterAuthSecret: "email-google-local-test-secret-material-0123456789",
      github: {
        clientId: "local-github-client",
        clientSecret: "local-github-secret",
        allowedUserIds: [],
      },
      allowedEmails: ["person@example.com"],
    };

    relay = createRelayAuth(config, database, { emailSender: sender });
    const signedIn = await otp("person@example.com");

    const current = await relay.service.resolveSession(
      headers(cookieOf(signedIn)),
    );

    if (!current) throw new Error("No email session");

    const deps: Deps = {
      db: database.db,
      appUrl: APP_URL,
      serverUrlTemplate: "https://{label}.relay.example",
      allowedGitHubUserIds: new Set(),
      allowedEmails: new Set(),
      closeTunnel: async () => {},
      recordRevocation() {},
      tunnelConnected: null,
    };

    expect(await claimHandle(deps, current.user.id, "example-person")).toEqual({
      error: "not-allowed",
    });
    expect(
      await claimHandle(
        { ...deps, allowedEmails: new Set(["person@example.com"]) },
        current.user.id,
        "example-person",
      ),
    ).toEqual({ ok: true, handle: "example-person" });
    relay = createRelayAuth({ ...config, allowedEmails: [] }, database, {
      emailSender: sender,
    });
    const returning = await otp("person@example.com");
    expect(returning.status).toBe(200);
    expect(
      (await relay.service.resolveSession(headers(cookieOf(returning))))?.user
        .id,
    ).toBe(current.user.id);
    expect((await otp("unlisted@example.com")).status).toBe(403);
  });
});

describe("Google redirect authentication", () => {
  it("rejects an invalid token signature before creating an identity", async () => {
    invalidSignature = true;
    expect(cookieOf((await google()).response)).toBeUndefined();
    expect(database.db.all(sql`SELECT * FROM user`)).toEqual([]);
  });
  it("promotes a Google placeholder only after authoritative address proof", async () => {
    profile = {
      sub: profile.sub,
      email: "person@example.com",
      email_verified: true,
    };
    const first = await google();

    const current = await relay.service.resolveSession(
      headers(cookieOf(first.response)),
    );

    expect(current?.user.email).toBe(
      `${profile.sub}@unverified.google.invalid`,
    );
    profile = { ...profile, hd: "example.com" };
    const trusted = await google();
    expect(cookieOf(trusted.response)).toBeDefined();
    const emailLogin = await otp(profile.email);
    expect(
      (await relay.service.resolveSession(headers(cookieOf(emailLogin))))?.user
        .id,
    ).toBe(current?.user.id);
    expect(database.db.all(sql`SELECT id FROM user`)).toHaveLength(1);
  });
  it.each([
    { email: "person@workspace.example", hd: "workspace.example" },
    { email: "person@example.com", hd: "example.com" },
  ])(
    "records only authoritative verified Google addresses: $email",
    async (address) => {
      profile = { ...profile, ...address };
      const { response, authorization } = await google();
      expect(
        authorization.searchParams.get("scope")?.split(" ").sort(),
      ).toEqual(["email", "openid", "profile"]);
      expect(nonce.length).toBeGreaterThan(20);
      expect(cookieOf(response)).toBeDefined();
      expect(
        database.db.get(sql`SELECT email, source FROM verified_email`),
      ).toEqual({ email: profile.email, source: "google" });
    },
  );
  it.each([
    { aud: "other-client" },
    { iss: "https://other.example" },
    { exp: 1 },
    { nonce: "wrong-nonce" },
  ])("rejects an invalid signed token claim: %j", async (claims) => {
    tokenClaims = claims;
    const { response } = await google();
    expect(cookieOf(response)).toBeUndefined();
    expect(database.db.all(sql`SELECT * FROM verified_email`)).toEqual([]);
    expect(database.db.all(sql`SELECT * FROM user`)).toEqual([]);
  });
  it("requires a session-bound email challenge for a third-party Google address", async () => {
    profile = {
      sub: profile.sub,
      email: "person@example.com",
      email_verified: true,
    };
    const signedIn = await google();
    const cookie = cookieOf(signedIn.response);
    expect(cookie).toBeDefined();
    const current = await relay.service.resolveSession(headers(cookie));

    if (!current || !relay.service.emailChallenge)
      throw new Error("No Google session");
    expect(current.user.email).toBe("subject-001@unverified.google.invalid");
    expect(database.db.all(sql`SELECT * FROM verified_email`)).toEqual([]);
    await relay.service.emailChallenge.start({
      userId: current.user.id,
      email: profile.email,
      headers: headers(cookie),
    });
    const mail = sender.messages.at(-1);

    if (!mail || !("code" in mail)) throw new Error("No challenge");
    await relay.service.emailChallenge.verify({
      userId: current.user.id,
      email: profile.email,
      code: mail.code,
      headers: headers(cookie),
    });
    expect(
      database.db.get(sql`SELECT user_id, email, source FROM verified_email`),
    ).toEqual({
      user_id: current.user.id,
      email: profile.email,
      source: "email-otp",
    });
    expect((await relay.service.resolveSession(headers(cookie)))?.user.id).toBe(
      current.user.id,
    );
    await expect(
      relay.service.emailChallenge.verify({
        userId: current.user.id,
        email: profile.email,
        code: mail.code,
        headers: headers(cookie),
      }),
    ).rejects.toThrow("Invalid or expired");
  });
  it("does not let a third-party Google claim acquire an established OTP account", async () => {
    profile = {
      sub: profile.sub,
      email: "person@example.com",
      email_verified: true,
    };
    const established = await otp(profile.email);

    const owner = await relay.service.resolveSession(
      headers(cookieOf(established)),
    );

    const other = await google();

    const otherSession = await relay.service.resolveSession(
      headers(cookieOf(other.response)),
    );

    expect(otherSession?.user.id).not.toBe(owner?.user.id);
    expect(otherSession?.user.email).toBe(
      "subject-001@unverified.google.invalid",
    );

    if (!otherSession || !relay.service.emailChallenge)
      throw new Error("No Google session");
    await relay.service.emailChallenge.start({
      userId: otherSession.user.id,
      email: profile.email,
      headers: headers(),
    });
    const mail = sender.messages.at(-1);

    if (!mail || !("code" in mail)) throw new Error("No challenge");
    await expect(
      relay.service.emailChallenge.verify({
        userId: otherSession.user.id,
        email: profile.email,
        code: mail.code,
        headers: headers(),
      }),
    ).rejects.toThrow("belongs to another account");
    expect(
      database.db.get(
        sql`SELECT user_id FROM verified_email WHERE email = ${profile.email}`,
      ),
    ).toEqual({ user_id: owner?.user.id });
  });
  it("does not merge an OTP account through a matching Google mailbox", async () => {
    const existing = await otp(profile.email);

    const existingSession = await relay.service.resolveSession(
      headers(cookieOf(existing)),
    );

    expect(existingSession).not.toBeNull();
    const implicit = await google();
    expect(cookieOf(implicit.response)).toBeUndefined();
    expect(database.db.all(sql`SELECT provider_id FROM account`)).toEqual([]);
    const linked = await google(cookieOf(existing));
    expect(
      new URL(linked.response.headers.get("location") ?? "", APP_URL).pathname,
    ).toBe("/dashboard");
    expect(
      database.db.get(sql`SELECT provider_id, user_id FROM account`),
    ).toEqual({ provider_id: "google", user_id: existingSession?.user.id });
  });
  it("rejects extra OAuth scopes, client tokens, cross-origin starts and unauthenticated linking", async () => {
    expect(
      (
        await post("/sign-in/social", {
          provider: "google",
          callbackURL: "/dashboard",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post("/sign-in/social", {
          provider: "google",
          callbackURL: "/dashboard",
          idToken: { token: "unverified-client-token" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post("/link-social", {
          provider: "google",
          callbackURL: "/dashboard",
        })
      ).status,
    ).toBe(401);
  });
});
