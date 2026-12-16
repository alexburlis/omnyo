import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { APIError, getOAuthState } from "better-auth/api";
import {
  github as githubProvider,
  verifyGoogleIdToken,
} from "better-auth/social-providers";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  account,
  auditLog,
  CONNECT_SESSION_EXPIRES_IN_SECONDS,
  CONNECT_SESSION_UPDATE_AGE_SECONDS,
  session,
  user,
  verification,
} from "../connect-db/index.js";
import {
  type GitHubConfig,
  isReservedTestDomain,
  reservedTestDomainList,
} from "../config.js";
import { CLIENT_IP_HEADER, type RelayLogger } from "../contracts.js";
import type { RelayDb } from "../db.js";
import { createJsonLogger } from "../log.js";
import { AUTH_COOKIE_ATTRIBUTES, AUTH_COOKIE_PREFIX } from "./cookies.js";
import {
  gitHubIdForUser,
  isGitHubAccountBlocked,
  isUserBlocked,
} from "../user-blocks.js";
import {
  hasValidPendingInviteCookie,
  isActiveMemberByGitHubId,
} from "../team/server-team.js";
import type { RelayEmailSender } from "./mailwerk.js";
import {
  isAuthoritativeGoogleEmail,
  normalizeVerifiedEmail,
  recordVerifiedEmail,
} from "./verified-email.js";

export const AUTH_BASE_PATH = "/api/auth";

export const GITHUB_PROVIDER_ID = "github";

export const GITHUB_ACCOUNT_NOT_ALLOWED = "GITHUB_ACCOUNT_NOT_ALLOWED";

export const GITHUB_ACCOUNT_SUSPENDED = "GITHUB_ACCOUNT_SUSPENDED";

export const SIGNED_IN_ACTION = "auth.signed_in";

export const MAX_SESSIONS_PER_USER = 10;

export const MAX_SIGN_IN_RECORDS_PER_USER = 20;

type AuthRequestContext = (
  | { kind: "otp"; email: string }
  | { kind: "oauth"; proof?: string }
) & { deliveryFailed?: boolean };

export function githubNoReplyEmail(githubId: string, login: string): string {
  return `${githubId}+${login}@users.noreply.github.com`;
}

function suspendedError(): APIError {
  return new APIError("FORBIDDEN", {
    code: GITHUB_ACCOUNT_SUSPENDED,
    message: "This GitHub account is suspended on this relay",
  });
}

export class GitHubAllowlistRequiredError extends Error {
  constructor(hostname: string) {
    super(
      `GitHub sign-in on ${hostname} needs allowed GitHub user IDs; only ${reservedTestDomainList()} hosts may leave sign-up open`,
    );
    this.name = "GitHubAllowlistRequiredError";
  }
}

export interface RelayBetterAuthOptions {
  appUrl: string;
  secret: string;
  github: GitHubConfig;
  db: RelayDb;
  google?: { clientId: string; clientSecret: string };
  allowedEmails?: readonly string[];
  emailSender?: RelayEmailSender;
}

function notAllowedError(): APIError {
  return new APIError("FORBIDDEN", {
    code: GITHUB_ACCOUNT_NOT_ALLOWED,
    message: "This GitHub account may not sign in to this relay",
  });
}

function resolveAllowedGitHubIds(
  github: GitHubConfig,
  appUrl: string,
): ReadonlySet<string> | null {
  if (
    github.openSignUp !== true &&
    github.allowedUserIds === undefined &&
    !isReservedTestDomain(new URL(appUrl).hostname)
  ) {
    throw new GitHubAllowlistRequiredError(new URL(appUrl).hostname);
  }

  return github.openSignUp === true || github.allowedUserIds === undefined
    ? null
    : new Set(github.allowedUserIds);
}

function gitHubIdFromNoReplyEmail(email: unknown): string | null {
  if (typeof email !== "string") return null;

  const match = /^([1-9][0-9]*)\+[^@]+@users\.noreply\.github\.com$/u.exec(
    email.trim(),
  );

  return match?.[1] ?? null;
}

function headersFromHookContext(
  ctx: unknown,
  fallbackHeaders: Headers | undefined,
): Headers | undefined {
  if (ctx !== null && typeof ctx === "object") {
    if ("headers" in ctx && ctx.headers instanceof Headers) return ctx.headers;

    if (
      "request" in ctx &&
      ctx.request !== null &&
      typeof ctx.request === "object" &&
      "headers" in ctx.request &&
      ctx.request.headers instanceof Headers
    ) {
      return ctx.request.headers;
    }
  }

  return fallbackHeaders;
}

function githubSignIn(
  github: GitHubConfig,
  appUrl: string,
  allowed: ReadonlySet<string> | null,
  isBlocked: (githubId: string) => boolean,
  isInvitedOrMember: (githubId: string, githubLogin: string) => boolean,
  isExistingGitHubAccount: (githubId: string) => boolean,
  updateGitHubProfile: (githubId: string, login: string) => void,
) {
  const mapProfileToUser = (profile: {
    id: string | number;
    login: string;
  }) => ({
    githubLogin: profile.login,
    email: githubNoReplyEmail(String(profile.id), profile.login),
    emailVerified: false,
  });

  const base = {
    clientId: github.clientId,
    clientSecret: github.clientSecret,
    overrideUserInfoOnSignIn: false,
    mapProfileToUser,
  };

  void appUrl;

  const provider = githubProvider(base);

  return {
    ...base,
    getUserInfo: async (token: Parameters<typeof provider.getUserInfo>[0]) => {
      const info = await provider.getUserInfo(token);

      if (info === null) return null;
      const githubId = String(info.data.id);
      const explicitLink = (await getOAuthState())?.link !== undefined;

      if (
        allowed !== null &&
        !allowed.has(githubId) &&
        !isInvitedOrMember(githubId, info.data.login) &&
        !explicitLink &&
        !isExistingGitHubAccount(githubId)
      ) {
        throw notAllowedError();
      }

      if (isBlocked(githubId)) throw suspendedError();
      updateGitHubProfile(githubId, info.data.login);

      return info;
    },
  };
}

function recordSignIn(
  db: RelayDb,
  row: { userId: string; ipAddress?: string | null | undefined },
  at: Date,
): void {
  db.insert(auditLog)
    .values({
      id: randomUUID(),
      userId: row.userId,
      action: SIGNED_IN_ACTION,
      detail: JSON.stringify({ githubId: gitHubIdForUser(db, row.userId) }),
      ipAddress: row.ipAddress ?? null,
      createdAt: at,
    })
    .run();
  db.run(
    sql`DELETE FROM audit_log WHERE user_id = ${row.userId} AND action = ${SIGNED_IN_ACTION} AND id NOT IN (SELECT id FROM audit_log WHERE user_id = ${row.userId} AND action = ${SIGNED_IN_ACTION} ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_SIGN_IN_RECORDS_PER_USER})`,
  );
}

function keepNewestSessions(db: RelayDb, userId: string): void {
  db.run(
    sql`DELETE FROM session
        WHERE user_id = ${userId}
          AND id NOT IN (SELECT session_id FROM relay_mobile_session)
          AND id NOT IN (
            SELECT id FROM session
            WHERE user_id = ${userId}
              AND id NOT IN (SELECT session_id FROM relay_mobile_session)
            ORDER BY created_at DESC, rowid DESC
            LIMIT ${MAX_SESSIONS_PER_USER}
          )`,
  );
}

export const AUTH_LIBRARY_LOG_EVENT = "auth.library";

/** The installed provider's redirect callback does not consume its ID-token metadata. */
function googleCallbackVerification(config: {
  clientId: string;
  clientSecret: string;
}): BetterAuthPlugin {
  return {
    id: "relay-google-verification",
    init(context) {
      return {
        context: {
          socialProviders: context.socialProviders.map((provider) =>
            provider.id !== "google"
              ? provider
              : {
                  ...provider,
                  requiresIdTokenNonce: true,
                  async createAuthorizationURL(input) {
                    if (!input.idTokenNonce)
                      throw new Error("Google sign-in requires a nonce");

                    const authorization =
                      await provider.createAuthorizationURL(input);

                    authorization.searchParams.set("nonce", input.idTokenNonce);

                    return authorization;
                  },
                  async getUserInfo(token) {
                    if (!token.idToken || !token.expectedIdTokenNonce)
                      return null;

                    const claims = await verifyGoogleIdToken({
                      token: token.idToken,
                      audience: config.clientId,
                      nonce: token.expectedIdTokenNonce,
                    });

                    if (
                      !claims ||
                      typeof claims.sub !== "string" ||
                      typeof claims.email !== "string"
                    )
                      return null;

                    return provider.getUserInfo(token);
                  },
                },
          ),
        },
      };
    },
  };
}

function libraryLogger(log: RelayLogger) {
  return {
    level: "warn" as const,
    log: (level: "debug" | "info" | "warn" | "error", _message: string) => {
      const emit =
        level === "error" ? log.error : level === "warn" ? log.warn : log.info;

      emit(AUTH_LIBRARY_LOG_EVENT, {
        message: "Authentication provider failed",
      });
    },
  };
}

export function createRelayBetterAuth(options: RelayBetterAuthOptions) {
  const allowed = resolveAllowedGitHubIds(
    options.allowedEmails !== undefined &&
      options.github.allowedUserIds === undefined &&
      options.github.openSignUp !== true
      ? { ...options.github, allowedUserIds: [] }
      : options.github,
    options.appUrl,
  );

  const requestHeadersStorage = new AsyncLocalStorage<Headers>();
  const emailProof = new AsyncLocalStorage<AuthRequestContext>();

  const allowedEmails =
    options.allowedEmails === undefined
      ? null
      : new Set(
          options.allowedEmails.map((email) => email.trim().toLowerCase()),
        );

  function writeProof(userId: string): void {
    const context = emailProof.getStore();

    if (context?.kind === "otp") {
      const current = options.db.get<{ email: string }>(
        sql`SELECT email FROM user WHERE id = ${userId} AND email_verified = 1`,
      );

      if (current?.email.toLowerCase() === context.email)
        recordVerifiedEmail(options.db, userId, context.email, "email-otp");
    } else if (context?.proof) {
      const proof = context.proof;
      options.db.transaction((tx) => {
        const current = tx.get<{ email: string }>(
          sql`SELECT email FROM user WHERE id = ${userId}`,
        );

        const other = tx.get(
          sql`SELECT id FROM user WHERE lower(email) = ${proof} AND id <> ${userId} LIMIT 1`,
        );

        if (other)
          throw new APIError("CONFLICT", {
            message: "Email is already bound to another account",
          });
        recordVerifiedEmail(tx, userId, proof, "google");

        if (current && normalizeVerifiedEmail(current.email) === null)
          tx.run(
            sql`UPDATE user SET email = ${proof}, email_verified = 1, updated_at = ${Date.now()} WHERE id = ${userId}`,
          );
      });
    }
  }

  const hasInviteCookie = (
    headers?: Headers | undefined,
    githubLogin?: string | null,
  ) =>
    hasValidPendingInviteCookie(
      headers ?? requestHeadersStorage.getStore(),
      options.db,
      options.secret,
      options.appUrl,
      Date.now(),
      githubLogin,
    );

  const auth = betterAuth({
    logger: libraryLogger(
      createJsonLogger((line) => process.stdout.write(line)),
    ),
    appName: "Omnyo",
    secret: options.secret,
    baseURL: options.appUrl,
    basePath: AUTH_BASE_PATH,
    trustedOrigins: [options.appUrl],
    database: drizzleAdapter(options.db, {
      provider: "sqlite",
      schema: { user, session, account, verification },
    }),
    session: {
      expiresIn: CONNECT_SESSION_EXPIRES_IN_SECONDS,
      updateAge: CONNECT_SESSION_UPDATE_AGE_SECONDS,
    },
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        trustedProviders: ["github", "google"],
        updateUserInfoOnLink: false,
      },
      skipStateCookieCheck: false,
      storeStateStrategy: "database",
      encryptOAuthTokens: true,
    },
    user: {
      additionalFields: {
        githubLogin: { type: "string", required: false, input: true },
      },
    },
    socialProviders: {
      github: githubSignIn(
        options.github,
        options.appUrl,
        allowed,
        (githubId) => isGitHubAccountBlocked(options.db, githubId),
        (githubId, githubLogin) =>
          isActiveMemberByGitHubId(options.db, githubId) ||
          hasInviteCookie(undefined, githubLogin),
        (githubId) =>
          options.db.get(
            sql`SELECT 1 FROM account WHERE provider_id = 'github' AND account_id = ${githubId} LIMIT 1`,
          ) !== undefined,
        (githubId, login) => {
          options.db.run(
            sql`UPDATE user SET github_login = ${login}, updated_at = ${Date.now()}, email = CASE WHEN email LIKE '%@users.noreply.github.com' THEN ${githubNoReplyEmail(githubId, login)} ELSE email END WHERE id IN (SELECT user_id FROM account WHERE provider_id = 'github' AND account_id = ${githubId})`,
          );
        },
      ),
      ...(options.google === undefined
        ? {}
        : {
            google: {
              ...options.google,
              disableDefaultScope: true,
              scope: ["openid", "email", "profile"],
              includeGrantedScopes: false,
              overrideUserInfoOnSignIn: false,
              mapProfileToUser: (profile: {
                sub: string;
                email?: string;
                email_verified?: boolean;
                hd?: string;
              }) => {
                const trusted = isAuthoritativeGoogleEmail(profile);
                const context = emailProof.getStore();

                if (context?.kind === "oauth" && trusted && profile.email)
                  context.proof = profile.email.trim().toLowerCase();

                return {
                  emailVerified: trusted,
                  ...(!trusted
                    ? { email: `${profile.sub}@unverified.google.invalid` }
                    : {}),
                };
              },
            },
          }),
    },
    plugins: [
      ...(options.google === undefined
        ? []
        : [googleCallbackVerification(options.google)]),
      ...(options.emailSender === undefined
        ? []
        : [
            emailOTP({
              expiresIn: 300,
              allowedAttempts: 3,
              storeOTP: "hashed",
              sendVerificationOTP: async ({ email, otp, type }) => {
                if (
                  type !== "sign-in" ||
                  normalizeVerifiedEmail(email) === null
                )
                  throw new APIError("BAD_REQUEST", {
                    message: "Unsupported email code request",
                  });

                try {
                  await options.emailSender?.sendSignInCode({
                    email,
                    code: otp,
                  });
                } catch {
                  const context = emailProof.getStore();

                  if (context) context.deliveryFailed = true;
                  throw new APIError("SERVICE_UNAVAILABLE", {
                    message: "Email delivery is unavailable",
                  });
                }
              },
            }),
          ]),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (row, ctx) => {
            const githubId = gitHubIdFromNoReplyEmail(row.email);

            if (
              githubId === null &&
              options.db.get(
                sql`SELECT 1 FROM verified_email WHERE email = ${row.email.toLowerCase()} LIMIT 1`,
              )
            )
              throw new APIError("CONFLICT", {
                message: "Email is already bound to another account",
              });

            const headers = headersFromHookContext(
              ctx,
              requestHeadersStorage.getStore(),
            );

            if (githubId === null) {
              if (
                allowedEmails === null
                  ? allowed === null
                  : allowedEmails.has(row.email.toLowerCase())
              )
                return;

              if (!hasInviteCookie(headers)) throw notAllowedError();

              return;
            }

            if (allowed === null) return;

            if (
              (githubId === null || !allowed.has(githubId)) &&
              !hasInviteCookie(headers)
            ) {
              throw notAllowedError();
            }
          },
        },
      },
      account: {
        update: {
          after: async (row) => {
            writeProof(row.userId);
          },
        },
        create: {
          before: async (row, ctx) => {
            if (allowed === null || row.providerId !== GITHUB_PROVIDER_ID) {
              return;
            }

            const headers = headersFromHookContext(
              ctx,
              requestHeadersStorage.getStore(),
            );

            const existingUser = options.db.get(
              sql`SELECT 1 FROM session WHERE user_id = ${row.userId} AND expires_at > ${Date.now()} LIMIT 1`,
            );

            if (
              !allowed.has(row.accountId) &&
              !hasInviteCookie(headers) &&
              !existingUser
            ) {
              throw notAllowedError();
            }
          },
          after: async (row) => {
            writeProof(row.userId);
          },
        },
      },
      session: {
        create: {
          before: async (row, ctx) => {
            if (isUserBlocked(options.db, row.userId)) throw suspendedError();
            writeProof(row.userId);
            void ctx;
          },
          after: async (row) => {
            if (isUserBlocked(options.db, row.userId)) {
              options.db.run(sql`DELETE FROM session WHERE id = ${row.id}`);

              throw suspendedError();
            }

            recordSignIn(options.db, row, row.createdAt);
            keepNewestSessions(options.db, row.userId);
          },
        },
      },
    },
    rateLimit: { enabled: false },
    advanced: {
      useSecureCookies: false,
      cookiePrefix: AUTH_COOKIE_PREFIX,
      defaultCookieAttributes: { ...AUTH_COOKIE_ATTRIBUTES },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
  });

  const baseHandler = auth.handler;
  auth.handler = async (request: Request) => {
    const path = new URL(request.url).pathname;
    let context: AuthRequestContext = { kind: "oauth" };

    if (
      path === `${AUTH_BASE_PATH}/sign-in/email-otp` &&
      request.method === "POST"
    ) {
      const body: unknown = await request
        .clone()
        .json()
        .catch(() => null);

      if (
        body &&
        typeof body === "object" &&
        "email" in body &&
        typeof body.email === "string"
      )
        context = { kind: "otp", email: body.email.trim().toLowerCase() };
    }

    return requestHeadersStorage.run(request.headers, () =>
      emailProof.run(context, async () => {
        const response = await baseHandler(request);

        return context.deliveryFailed
          ? Response.json(
              { error: "email-delivery-unavailable" },
              { status: 503, headers: { "cache-control": "no-store" } },
            )
          : response;
      }),
    );
  };

  return auth;
}

export type RelayBetterAuth = ReturnType<typeof createRelayBetterAuth>;
