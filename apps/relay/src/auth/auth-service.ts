import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import {
  CONNECT_SESSION_EXPIRES_IN_SECONDS,
  CONNECT_SESSION_UPDATE_AGE_SECONDS,
  session,
  user,
} from "../connect-db/index.js";
import {
  type AuthenticatedSession,
  type AuthService,
  CLIENT_IP_HEADER,
  type RelaySession,
  type RelayUser,
} from "../contracts.js";
import type { RelayDb } from "../db.js";
import { validateReturn } from "../gate/return-url.js";
import {
  AUTH_BASE_PATH,
  GITHUB_PROVIDER_ID,
  type RelayBetterAuth,
} from "./better-auth.js";
import { SESSION_COOKIE_NAME } from "./cookies.js";
import type { RelayEmailSender } from "./mailwerk.js";
import {
  createAuthenticatedEmailChallenge,
  createOtpRateLimiter,
  normalizeVerifiedEmail,
  type OtpRateLimiter,
} from "./verified-email.js";

export const SESSION_EXPIRES_IN_MS = CONNECT_SESSION_EXPIRES_IN_SECONDS * 1000;

export const SESSION_UPDATE_AGE_MS = CONNECT_SESSION_UPDATE_AGE_SECONDS * 1000;

const ALLOWED_AUTH_ROUTES: ReadonlySet<string> = new Set([
  `GET ${AUTH_BASE_PATH}/callback/${GITHUB_PROVIDER_ID}`,
  `GET ${AUTH_BASE_PATH}/callback/google`,
  `POST ${AUTH_BASE_PATH}/sign-in/social`,
  `POST ${AUTH_BASE_PATH}/email-otp/send-verification-otp`,
  `POST ${AUTH_BASE_PATH}/sign-in/email-otp`,
  `POST ${AUTH_BASE_PATH}/link-social`,
  `POST ${AUTH_BASE_PATH}/sign-out`,
  `GET ${AUTH_BASE_PATH}/error`,
  `GET ${AUTH_BASE_PATH}/ok`,
]);

const sessionResponseSchema = z.object({
  session: z.object({
    id: z.string(),
    userId: z.string(),
    expiresAt: z.coerce.date(),
    updatedAt: z.coerce.date(),
  }),
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullish(),
    githubLogin: z.string().nullish(),
  }),
});

const signInResponseSchema = z.object({ url: z.url() });

export interface ResolvedApexSession extends AuthenticatedSession {
  setCookies: string[];
}

export interface RelayAuthService extends AuthService {
  googleEnabled?: boolean;
  emailSender?: RelayEmailSender;
  emailChallenge?: ReturnType<typeof createAuthenticatedEmailChallenge>;
  getProviderAccessToken?(input: {
    userId: string;
    accountId: string;
  }): Promise<string | null>;
  resolveSession(headers: Headers): Promise<ResolvedApexSession | null>;
  startGitHubSignIn(
    headers: Headers,
    callbackPath: string,
    errorCallbackPath?: string,
  ): Promise<Response>;
  signOut(headers: Headers, redirectPath: string): Promise<Response>;
  startGoogleSignIn?(
    headers: Headers,
    callbackPath: string,
    errorCallbackPath?: string,
  ): Promise<Response>;
}

export class AuthFlowError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AuthFlowError";
    this.status = status;
  }
}

export function isAllowedAuthRoute(method: string, pathname: string): boolean {
  return ALLOWED_AUTH_ROUTES.has(`${method.toUpperCase()} ${pathname}`);
}

export function safeAppPath(raw: string, appUrl: string): string | null {
  return validateReturn(raw, new URL(appUrl).origin);
}

function toRelaySession(row: typeof session.$inferSelect): RelaySession {
  return {
    id: row.id,
    userId: row.userId,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

function toRelayUser(row: typeof user.$inferSelect): RelayUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    image: row.image ?? null,
    githubLogin: row.githubLogin ?? null,
  };
}

function sessionCookieCount(cookieHeader: string): number {
  return cookieHeader
    .split(";")
    .filter((pair) => pair.split("=", 1)[0]?.trim() === SESSION_COOKIE_NAME)
    .length;
}

function internalHeaders(source: Headers, appUrl: string): Headers {
  const headers = new Headers();
  const cookie = source.get("cookie");
  const clientIp = source.get(CLIENT_IP_HEADER);

  if (cookie !== null) headers.set("cookie", cookie);

  if (clientIp !== null) headers.set(CLIENT_IP_HEADER, clientIp);
  headers.set("origin", new URL(appUrl).origin);

  return headers;
}

function redirectWithCookies(location: string, setCookies: string[]): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });

  for (const value of setCookies) headers.append("set-cookie", value);

  return new Response(null, { status: 302, headers });
}

export interface AuthServiceOptions {
  auth: RelayBetterAuth;
  db: RelayDb;
  appUrl: string;
  secret?: string;
  emailSender?: RelayEmailSender;
  otpRateLimit?: OtpRateLimiter;
}

export function createAuthService(
  options: AuthServiceOptions,
): RelayAuthService {
  const { auth, db } = options;
  const appOrigin = new URL(options.appUrl).origin;
  const otpRateLimit = options.otpRateLimit ?? createOtpRateLimiter();

  const emailAddress = z
    .string()
    .transform((value) => normalizeVerifiedEmail(value))
    .pipe(z.string());

  const otpStart = z
    .object({ email: emailAddress, type: z.literal("sign-in") })
    .strict();

  const otpVerify = z
    .object({ email: emailAddress, otp: z.string().regex(/^\d{6}$/u) })
    .strict();

  const socialStart = z
    .object({
      provider: z.enum(["google", "github"]),
      callbackURL: z.string(),
      errorCallbackURL: z.string().optional(),
    })
    .strict();

  function authUrl(path: string): URL {
    return new URL(`${AUTH_BASE_PATH}${path}`, appOrigin);
  }

  async function handler(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (!isAllowedAuthRoute(request.method, url.pathname)) {
      return Response.json({ error: "not-found" }, { status: 404 });
    }

    if (
      request.method === "POST" &&
      url.pathname !== `${AUTH_BASE_PATH}/sign-out`
    ) {
      if (request.headers.get("origin") !== appOrigin)
        return Response.json({ error: "invalid-origin" }, { status: 403 });

      const body: unknown = await request
        .clone()
        .json()
        .catch(() => null);

      const parsed =
        url.pathname === `${AUTH_BASE_PATH}/email-otp/send-verification-otp`
          ? otpStart.safeParse(body)
          : url.pathname === `${AUTH_BASE_PATH}/sign-in/email-otp`
            ? otpVerify.safeParse(body)
            : socialStart.safeParse(body);

      if (!parsed.success)
        return Response.json(
          { error: "invalid-auth-request" },
          { status: 400 },
        );

      if ("provider" in parsed.data) {
        if (
          url.pathname === `${AUTH_BASE_PATH}/sign-in/social` &&
          parsed.data.provider !== "google"
        )
          return Response.json({ error: "invalid-provider" }, { status: 400 });

        if (
          safeAppPath(parsed.data.callbackURL, appOrigin) === null ||
          (parsed.data.errorCallbackURL !== undefined &&
            safeAppPath(parsed.data.errorCallbackURL, appOrigin) === null)
        )
          return Response.json({ error: "invalid-callback" }, { status: 400 });

        if (
          url.pathname === `${AUTH_BASE_PATH}/link-social` &&
          (await getSession(request.headers)) === null
        )
          return Response.json({ error: "unauthorized" }, { status: 401 });
      } else {
        if (options.emailSender === undefined)
          return Response.json(
            { error: "email-not-configured" },
            { status: 503 },
          );

        if (
          "type" in parsed.data &&
          !(await otpRateLimit(request.headers, parsed.data.email))
        )
          return Response.json({ error: "rate-limited" }, { status: 429 });
      }

      request = new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify(parsed.data),
      });
    }

    const response = await auth.handler(request);

    if (url.pathname === `${AUTH_BASE_PATH}/sign-in/email-otp` && response.ok) {
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");

      return Response.json(
        { status: true },
        { status: response.status, headers },
      );
    }

    return response;
  }

  async function resolveSession(
    headers: Headers,
  ): Promise<ResolvedApexSession | null> {
    const cookieHeader = headers.get("cookie");

    if (cookieHeader === null || sessionCookieCount(cookieHeader) > 1)
      return null;
    const url = authUrl("/get-session");
    url.searchParams.set("disableCookieCache", "true");

    const response = await auth.handler(
      new Request(url, { headers: internalHeaders(headers, appOrigin) }),
    );

    if (!response.ok) {
      throw new AuthFlowError(
        `session lookup failed (${response.status})`,
        response.status,
      );
    }

    const body: unknown = await response.json();

    if (body === null) return null;
    const parsed = sessionResponseSchema.safeParse(body);

    if (!parsed.success) {
      throw new AuthFlowError("session lookup returned an invalid body", 500);
    }

    return {
      session: parsed.data.session,
      user: {
        id: parsed.data.user.id,
        name: parsed.data.user.name,
        email: parsed.data.user.email,
        image: parsed.data.user.image ?? null,
        githubLogin: parsed.data.user.githubLogin ?? null,
      },
      setCookies: response.headers.getSetCookie(),
    };
  }

  async function getSession(
    headers: Headers,
  ): Promise<AuthenticatedSession | null> {
    const resolved = await resolveSession(headers);

    return resolved === null
      ? null
      : { session: resolved.session, user: resolved.user };
  }

  async function startGitHubSignIn(
    headers: Headers,
    callbackPath: string,
    errorCallbackPath = "/dashboard",
  ): Promise<Response> {
    return startSocialSignIn(
      GITHUB_PROVIDER_ID,
      headers,
      callbackPath,
      errorCallbackPath,
    );
  }

  async function startGoogleSignIn(
    headers: Headers,
    callbackPath: string,
    errorCallbackPath = "/dashboard",
  ): Promise<Response> {
    return startSocialSignIn(
      "google",
      headers,
      callbackPath,
      errorCallbackPath,
    );
  }

  async function startSocialSignIn(
    provider: "github" | "google",
    headers: Headers,
    callbackPath: string,
    errorCallbackPath: string,
  ): Promise<Response> {
    const callback = safeAppPath(callbackPath, appOrigin);

    if (callback === null) {
      throw new AuthFlowError("sign-in callback must be an app path", 400);
    }

    const errorCallback = safeAppPath(errorCallbackPath, appOrigin);

    if (errorCallback === null) {
      throw new AuthFlowError(
        "sign-in error callback must be an app path",
        400,
      );
    }

    const requestHeaders = internalHeaders(headers, appOrigin);
    requestHeaders.delete("cookie");
    requestHeaders.set("content-type", "application/json");

    const response = await auth.handler(
      new Request(authUrl("/sign-in/social"), {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify({
          provider,
          callbackURL: callback,
          errorCallbackURL: errorCallback,
        }),
      }),
    );

    if (!response.ok) {
      throw new AuthFlowError(
        `sign-in start failed (${response.status})`,
        response.status,
      );
    }

    const parsed = signInResponseSchema.safeParse(await response.json());

    if (!parsed.success) {
      throw new AuthFlowError("sign-in start returned no URL", 500);
    }

    return redirectWithCookies(
      parsed.data.url,
      response.headers.getSetCookie(),
    );
  }

  async function signOut(
    headers: Headers,
    redirectPath: string,
  ): Promise<Response> {
    const target = safeAppPath(redirectPath, appOrigin);

    if (target === null) {
      throw new AuthFlowError("sign-out redirect must be an app path", 400);
    }

    const response = await auth.handler(
      new Request(authUrl("/sign-out"), {
        method: "POST",
        headers: internalHeaders(headers, appOrigin),
      }),
    );

    if (!response.ok) {
      throw new AuthFlowError(
        `sign-out failed (${response.status})`,
        response.status,
      );
    }

    return redirectWithCookies(
      new URL(target, appOrigin).toString(),
      response.headers.getSetCookie(),
    );
  }

  function findLiveSession(
    sessionId: string,
    now: number,
  ): RelaySession | null {
    const row = db
      .select()
      .from(session)
      .where(
        and(eq(session.id, sessionId), gt(session.expiresAt, new Date(now))),
      )
      .get();

    return row === undefined ? null : toRelaySession(row);
  }

  function findUser(userId: string): RelayUser | null {
    const row = db.select().from(user).where(eq(user.id, userId)).get();

    return row === undefined ? null : toRelayUser(row);
  }

  function renewSession(sessionId: string, now: number): RelaySession | null {
    const live = findLiveSession(sessionId, now);

    if (live === null) return null;

    if (now - live.updatedAt.getTime() < SESSION_UPDATE_AGE_MS) return live;

    const nextExpiresAt = Math.max(
      live.expiresAt.getTime(),
      now + SESSION_EXPIRES_IN_MS,
    );

    db.update(session)
      .set({
        expiresAt: new Date(nextExpiresAt),
        updatedAt: new Date(now),
      })
      .where(
        and(eq(session.id, sessionId), gt(session.expiresAt, new Date(now))),
      )
      .run();

    return findLiveSession(sessionId, now);
  }

  async function getProviderAccessToken(input: {
    userId: string;
    accountId: string;
  }): Promise<string | null> {
    try {
      const result = await auth.api.getAccessToken({
        body: {
          accountId: input.accountId,
          userId: input.userId,
        },
      });

      return typeof result.accessToken === "string" &&
        result.accessToken.length > 0
        ? result.accessToken
        : null;
    } catch {
      return null;
    }
  }

  return {
    handler,
    getSession,
    getProviderAccessToken,
    resolveSession,
    startGitHubSignIn,
    startGoogleSignIn,
    ...(options.emailSender === undefined
      ? {}
      : { emailSender: options.emailSender }),
    ...(options.emailSender === undefined || options.secret === undefined
      ? {}
      : {
          emailChallenge: createAuthenticatedEmailChallenge({
            db,
            sender: options.emailSender,
            secret: options.secret,
            rateLimit: otpRateLimit,
          }),
        }),
    signOut,
    findLiveSession,
    findUser,
    renewSession,
  };
}
