import { and, eq, sql } from "drizzle-orm";
import { createPublicAssetUploadApp } from "./public-asset-routes.js";
import { createWorkflowShareApp } from "./workflow-routes.js";
import type { PublicAssetStore } from "../gate/public-asset-store.js";
import type { RevocationJournalInput } from "../gate/revocation.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { z } from "zod";
import {
  SERVER_CREDENTIAL_HEADER,
  labelClaim,
  serverCredentialFromHeaders,
} from "../connect-db/index.js";
import type { RelayConfig } from "../config.js";
import {
  MAX_SERVERS_PER_USER,
  type RateLimitRule,
  type RateLimiter,
  type RelayLogger,
  type RelayRateLimiters,
} from "../contracts.js";
import type { RelayDatabase } from "../db.js";
import { jsonError, readJsonObject } from "../net/http-helpers.js";
import { createTokenBucketRateLimiter } from "../rate-limit.js";
import {
  AuthFlowError,
  type RelayAuthService,
  type ResolvedApexSession,
  safeAppPath,
} from "../auth/auth-service.js";
import { AUTH_BASE_PATH } from "../auth/better-auth.js";
import {
  EmailChallengeError,
  normalizeVerifiedEmail,
} from "../auth/verified-email.js";
import { EmailDeliveryError } from "../auth/mailwerk.js";
import { deriveRelayKeys } from "../auth/keys.js";
import {
  accountApiResponse,
  approveServerLink,
  denyServerLink,
  getAccountMe,
  getLinkRequestView,
  linkCodeExists,
  type LinkApprovalTarget,
  linkRequestOrigin,
  pollServerLink,
  startServerLink,
} from "./account.js";
import {
  claimHandle,
  connectApiResponse,
  createConnectCode,
  createMachineCodeForMemberAtomic,
  createMachineCodeForServer,
  findServerByCredential,
  createServer,
  type Deps,
  disconnectServer,
  getAccountState,
  type IssuedCode,
  lookupMachineCodeForServerCredential,
  listMachinesForServerCredential,
  redeemConnectCode,
  redeemMachineCode,
  removeServer,
  revokeMachine,
  revokeMachineForServerCredential,
  serverUrlForLabel,
} from "./api.js";
import {
  acceptServerInviteAtomic,
  createPendingInviteCookie,
  createServerInvite,
  expiredPendingInviteCookie,
  getServerTeamSnapshot,
  hasVerifiedInviteEmail,
  isActiveServerMember,
  lookupPendingInviteByCode,
  normalizeMemberHandle,
  revokeServerInvite,
  revokeServerMember,
  updateServerMemberRole,
  updateMemberProfile,
  withVerifiedTeamActor,
} from "../team/server-team.js";
import { resolveLabel } from "../gate/resolve.js";
import { MOBILE_SESSION_HEADER } from "../gate/protocol-headers.js";
import type { RelayDb } from "../db.js";
import {
  type AccountRevocations,
  type AccountTunnels,
  accountDepsFrom,
} from "./deps.js";
import {
  SECURITY_TXT_PATH,
  dashboardPage,
  errorPage,
  joinConfirmProfilePage,
  joinEmailChallengePage,
  joinInviteLandingPage,
  joinMismatchAccountPage,
  joinUnavailablePage,
  linkPage,
  messageFor,
  mobileSignInApprovePage,
  securityTxt,
  signInPage,
  emailCodePage,
} from "./html.js";
import {
  MOBILE_CALLBACK_URI,
  exchangeMobileAuthCode,
  isValidMobileAuthState,
  isValidPkceChallenge,
  issueMobileAuthCode,
  resolveMobileSession,
  revokeMobileSessionById,
  revokeMobileSessionByToken,
} from "./mobile-auth.js";
import {
  apexSecurityHeaders,
  accountSameOriginViolation as sameOriginViolation,
  withApexSecurityHeaders,
} from "../gate/same-origin.js";
import { listAccountServers } from "./servers.js";
import {
  createGitHubAppRoutes,
  GITHUB_WEBHOOK_PATH,
} from "../github-app/routes.js";

export const CONNECT_CODE_HEADER = "x-omnyo-connect-code";

const DASHBOARD_PATH = "/dashboard";

const MINUTE_MS = 60_000;

export const ACCOUNT_RATE_LIMITS = {
  linkDecisionPerAccount: { limit: 10, periodMs: MINUTE_MS },
  linkDecisionPerIp: { limit: 30, periodMs: MINUTE_MS },
  linkViewPerAccount: { limit: 20, periodMs: MINUTE_MS },
  linkViewPerIp: { limit: 60, periodMs: MINUTE_MS },
  codeMintPerAccount: { limit: 10, periodMs: MINUTE_MS },
  machineCodeMintPerAccount: { limit: 10, periodMs: MINUTE_MS },
  machineCodeFailurePerIp: { limit: 30, periodMs: MINUTE_MS },
  credentialedApiPerIp: { limit: 60, periodMs: MINUTE_MS },
  mobileAuthApprovePerAccount: { limit: 10, periodMs: MINUTE_MS },
  mobileAuthApprovePerIp: { limit: 30, periodMs: MINUTE_MS },
  githubAppApiPerIp: { limit: 300, periodMs: MINUTE_MS },
} as const satisfies Readonly<Record<string, RateLimitRule>>;

function securityTxtResponse(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=86400",
    },
  });
}

const SIGN_IN_FAILED = "sign-in-failed";

export interface AccountAppDeps {
  config: Pick<RelayConfig, "appUrl" | "baseDomain" | "securityContact"> &
    Partial<
      Pick<
        RelayConfig,
        | "betterAuthSecret"
        | "github"
        | "allowedEmails"
        | "publicAssetUploadToken"
      >
    >;
  database: Pick<RelayDatabase, "db">;
  tunnels: AccountTunnels;
  revocations: AccountRevocations;
  rateLimits: Pick<
    RelayRateLimiters,
    "signInStart" | "linkStart" | "codeRedeem"
  >;
  auth: RelayAuthService;
  log: RelayLogger;
  now: () => number;
  publicAssets?: PublicAssetStore;
  recordShareRevocation?: (
    entry: RevocationJournalInput,
  ) => void | Promise<void>;
}

const redeemMachineSchema = z.object({
  code: z.string(),
  deviceName: z.string().trim().min(1).max(128).optional(),
});

const exchangeMobileAuthSchema = z.object({
  code: z.string().min(16).max(256),
  codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/u),
  deviceName: z.string().trim().min(1).max(128).optional(),
});

function htmlResponse(
  body: string,
  status = 200,
  setCookies: readonly string[] = [],
): Response {
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });

  for (const value of setCookies) headers.append("set-cookie", value);

  return new Response(body, { status, headers });
}

function seeOther(
  location: string,
  setCookies: readonly string[] = [],
): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });

  for (const value of setCookies) headers.append("set-cookie", value);

  return new Response(null, { status: 303, headers });
}

function withQuery(path: string, key: string, value: string): string {
  const url = new URL(path, "http://relay.invalid");
  url.searchParams.set(key, value);

  return `${url.pathname}${url.search}`;
}

async function readForm(request: Request): Promise<Map<string, string> | null> {
  const type = request.headers.get("content-type") ?? "";

  if (
    !type.startsWith("application/x-www-form-urlencoded") &&
    !type.startsWith("multipart/form-data")
  ) {
    return null;
  }

  const form = await request.formData();
  const fields = new Map<string, string>();

  for (const [key, value] of form) {
    if (typeof value === "string") fields.set(key, value);
  }

  return fields;
}

export interface TenantReturnTo {
  url: string;
  label: string;
}

export function tenantReturnTo(
  raw: string | null,
  config: Pick<RelayConfig, "appUrl" | "baseDomain">,
): TenantReturnTo | null {
  if (raw === null || raw === "") return null;
  let target: URL;

  try {
    target = new URL(raw);
  } catch {
    return null;
  }

  const app = new URL(config.appUrl);
  const suffix = `.${config.baseDomain}`;

  if (
    target.protocol !== app.protocol ||
    target.port !== app.port ||
    target.username !== "" ||
    target.password !== "" ||
    !target.hostname.endsWith(suffix)
  ) {
    return null;
  }

  const label = target.hostname.slice(0, -suffix.length);

  return label === "" || label.includes(".")
    ? null
    : { url: target.toString(), label };
}

function linkApprovalTarget(
  fields: Map<string, string>,
): LinkApprovalTarget | null {
  const kind = fields.get("kind");
  const label = fields.get("label");
  const serverId = fields.get("serverId");

  if (kind === "new" && label !== undefined) return { kind, label };

  if (kind === "existing" && serverId !== undefined) return { kind, serverId };

  return null;
}

export function createAccountApp(input: AccountAppDeps): Hono {
  const deps: Deps = accountDepsFrom(input);

  const { auth, rateLimits, log, now } = input;
  const appOrigin = new URL(input.config.appUrl).origin;

  const securityHeaders = apexSecurityHeaders(input.config.baseDomain, {
    googleSignIn: auth.googleEnabled === true,
  });

  const mobileSignInSecurityHeaders = apexSecurityHeaders(
    input.config.baseDomain,
    {
      googleSignIn: auth.googleEnabled === true,
      allowMobileCallback: true,
    },
  );

  const securityTxtBody = securityTxt({
    appUrl: appOrigin,
    contact: input.config.securityContact,
    at: now(),
  });

  const limiter = (rule: RateLimitRule) =>
    createTokenBucketRateLimiter(rule, now);

  const linkDecisionPerAccount = limiter(
    ACCOUNT_RATE_LIMITS.linkDecisionPerAccount,
  );

  const linkDecisionPerIp = limiter(ACCOUNT_RATE_LIMITS.linkDecisionPerIp);

  const signInMethodLinkPerAccount = limiter(
    ACCOUNT_RATE_LIMITS.linkDecisionPerAccount,
  );

  const linkViewPerAccount = limiter(ACCOUNT_RATE_LIMITS.linkViewPerAccount);
  const linkViewPerIp = limiter(ACCOUNT_RATE_LIMITS.linkViewPerIp);
  const codeMintPerAccount = limiter(ACCOUNT_RATE_LIMITS.codeMintPerAccount);

  const machineCodeMintPerAccount = limiter(
    ACCOUNT_RATE_LIMITS.machineCodeMintPerAccount,
  );

  const machineCodeFailurePerIp = limiter(
    ACCOUNT_RATE_LIMITS.machineCodeFailurePerIp,
  );

  const credentialedApiPerIp = limiter(
    ACCOUNT_RATE_LIMITS.credentialedApiPerIp,
  );

  const mobileAuthApprovePerAccount = limiter(
    ACCOUNT_RATE_LIMITS.mobileAuthApprovePerAccount,
  );

  const mobileAuthApprovePerIp = limiter(
    ACCOUNT_RATE_LIMITS.mobileAuthApprovePerIp,
  );

  const githubAppApiPerIp = limiter(ACCOUNT_RATE_LIMITS.githubAppApiPerIp);

  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();

    const isMobileSignIn =
      c.req.path === "/mobile/sign-in" ||
      c.req.path.startsWith("/mobile/sign-in/");

    c.res = withApexSecurityHeaders(
      c.res,
      isMobileSignIn ? mobileSignInSecurityHeaders : securityHeaders,
    );

    if (c.req.path.includes("workflow")) {
      c.header("referrer-policy", "no-referrer");
      c.header("cache-control", "no-store");
      c.header("x-robots-tag", "noindex, nofollow");
    }

    log.info("apex.request", {
      method: c.req.method,
      route: c.req.path.includes("workflow")
        ? "/workflow-shares"
        : routePath(c, -1),
      status: c.res.status,
    });
  });

  if (input.recordShareRevocation)
    app.route(
      "/",
      createWorkflowShareApp({
        db: input.database.db,
        auth,
        origin: appOrigin,
        now,
        record: input.recordShareRevocation,
      }),
    );

  if (
    input.publicAssets !== undefined &&
    typeof input.config.publicAssetUploadToken === "string" &&
    input.config.publicAssetUploadToken.length > 0
  ) {
    app.route(
      "/",
      createPublicAssetUploadApp({
        store: input.publicAssets,
        uploadToken: input.config.publicAssetUploadToken,
        now,
        log,
      }),
    );
  }

  const accountLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: () => jsonError("payload-too-large", 413),
  });

  app.use("*", (c, next) =>
    c.req.method === "POST" && c.req.path === GITHUB_WEBHOOK_PATH
      ? next()
      : accountLimit(c, next),
  );

  app.onError((error, c) => {
    const authFlow = error instanceof AuthFlowError;

    log.error("apex.error", {
      route: c.req.path.includes("workflow")
        ? "/workflow-shares"
        : routePath(c, -1),
      kind: authFlow ? "auth-flow" : error.name,
      ...(authFlow ? { status: error.status } : {}),
    });

    return authFlow && error.status === 429
      ? htmlResponse(errorPage(429), 429)
      : htmlResponse(errorPage(500), 500);
  });

  const cookieRoutes = [
    "/",
    DASHBOARD_PATH,
    `${DASHBOARD_PATH}/*`,
    "/link",
    "/link/*",
    "/mobile/sign-in",
    "/mobile/sign-in/*",
    "/join",
    "/join/*",
    "/sign-in",
    "/sign-out",
    `${AUTH_BASE_PATH}/*`,
    "/api/connect/servers",
  ];

  for (const path of cookieRoutes) {
    app.use(path, async (c, next) => {
      if (sameOriginViolation(c.req.raw, appOrigin) !== null) {
        return c.req.path.startsWith("/api/")
          ? jsonError("forbidden", 403)
          : htmlResponse(errorPage(403), 403);
      }

      await next();
    });
  }

  function clientIp(c: Context): string | null {
    return linkRequestOrigin(c.req.raw.headers)?.clientIp ?? null;
  }

  function missingClientIp(c: Context): Response {
    log.error("apex.client-ip-missing", { route: routePath(c, -1) });

    return jsonError("client-ip-unavailable", 500);
  }

  async function apexSession(c: Context): Promise<ResolvedApexSession | null> {
    return auth.resolveSession(c.req.raw.headers);
  }

  async function ownsLabel(userId: string, label: string): Promise<boolean> {
    const claim = await deps.db
      .select({ label: labelClaim.label })
      .from(labelClaim)
      .where(and(eq(labelClaim.label, label), eq(labelClaim.userId, userId)))
      .get();

    return claim !== undefined;
  }

  async function canAccessReturnToLabel(
    userId: string,
    label: string,
  ): Promise<boolean> {
    if (await ownsLabel(userId, label)) return true;

    const resolved = resolveLabel(deps.db as RelayDb, label);

    return (
      resolved !== null &&
      resolved.kind === "server" &&
      isActiveServerMember(deps.db as RelayDb, resolved.owner.serverId, userId)
    );
  }

  async function overLimit(
    checks: ReadonlyArray<readonly [RateLimiter, string]>,
  ): Promise<boolean> {
    for (const [rateLimiter, key] of checks) {
      if (!(await rateLimiter.limit({ key })).success) return true;
    }

    return false;
  }

  async function refuseSignedInForm(
    c: Context,
    perAccount: readonly [RateLimiter, string],
    perIp: RateLimiter | null,
  ): Promise<Response | null> {
    const ip = clientIp(c);

    if (ip === null) return missingClientIp(c);

    const checks: Array<readonly [RateLimiter, string]> = [perAccount];

    if (perIp !== null) checks.push([perIp, ip]);

    return (await overLimit(checks)) ? htmlResponse(errorPage(429), 429) : null;
  }

  async function probeLimiter(
    code: string,
    perIp: RateLimiter,
  ): Promise<RateLimiter | null> {
    return (await linkCodeExists(deps, code)) ? null : perIp;
  }

  async function signedInForm(
    c: Context,
    run: (
      session: ResolvedApexSession,
      fields: Map<string, string>,
    ) => Promise<Response>,
  ): Promise<Response> {
    const session = await apexSession(c);

    if (session === null) return seeOther(DASHBOARD_PATH);
    const fields = await readForm(c.req.raw);

    if (fields === null) return htmlResponse(errorPage(400), 400);

    return run(session, fields);
  }

  async function renderDashboard(
    session: ResolvedApexSession,
    message: string | null,
    issued: IssuedCode | null,
  ): Promise<Response> {
    const state = await getAccountState(deps, session.user.id, now());

    return htmlResponse(
      dashboardPage(state, {
        message,
        issued,
        googleEnabled: auth.googleEnabled === true,
        emailEnabled: auth.emailSender !== undefined,
      }),
      200,
      session.setCookies,
    );
  }

  app.all(`${AUTH_BASE_PATH}/*`, (c) => auth.handler(c.req.raw));

  app.get(SECURITY_TXT_PATH, () => securityTxtResponse(securityTxtBody));

  app.get("/", () => seeOther(DASHBOARD_PATH));

  app.post("/sign-in", async (c) => {
    const ip = clientIp(c);

    if (ip === null) return missingClientIp(c);

    if (!(await rateLimits.signInStart.limit({ key: ip })).success) {
      return htmlResponse(errorPage(429), 429);
    }

    const fields = await readForm(c.req.raw);
    const next = fields?.get("next") ?? DASHBOARD_PATH;

    if (safeAppPath(next, appOrigin) === null) {
      return htmlResponse(errorPage(400), 400);
    }

    const method = fields?.get("method") ?? "github";

    if (method === "github")
      return auth.startGitHubSignIn(c.req.raw.headers, next);

    if (method !== "email" && method !== "verify")
      return htmlResponse(errorPage(400), 400);

    const email = z.email().safeParse(fields?.get("email")?.trim());

    if (!email.success) return htmlResponse(errorPage(400), 400);
    const verifying = method === "verify";

    const path = verifying
      ? "/sign-in/email-otp"
      : "/email-otp/send-verification-otp";

    const headers = new Headers(c.req.raw.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    headers.set("origin", appOrigin);

    const response = await auth.handler(
      new Request(`${appOrigin}${AUTH_BASE_PATH}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(
          verifying
            ? { email: email.data, otp: fields?.get("otp") }
            : { email: email.data, type: "sign-in" },
        ),
      }),
    );

    if (!response.ok) {
      if (verifying && response.status >= 400 && response.status < 429)
        return htmlResponse(
          emailCodePage(
            next,
            email.data,
            "The code is invalid or has expired.",
          ),
          400,
        );

      return htmlResponse(errorPage(response.status), response.status);
    }

    if (verifying) return seeOther(next, response.headers.getSetCookie());

    return htmlResponse(
      emailCodePage(next, email.data, null),
      200,
      response.headers.getSetCookie(),
    );
  });

  app.get("/sign-in", async (c) => {
    const next = safeAppPath(c.req.query("next") ?? DASHBOARD_PATH, appOrigin);

    if (next === null) return htmlResponse(errorPage(400), 400);
    const session = await apexSession(c);

    if (session !== null) return seeOther(next, session.setCookies);

    if (c.req.query("provider") === "google") {
      if (!auth.googleEnabled || !auth.startGoogleSignIn)
        return htmlResponse(errorPage(404), 404);
      const ip = clientIp(c);

      if (ip === null) return missingClientIp(c);

      if (!(await rateLimits.signInStart.limit({ key: ip })).success)
        return htmlResponse(errorPage(429), 429);

      return auth.startGoogleSignIn(c.req.raw.headers, next);
    }

    return htmlResponse(
      signInPage(
        next,
        null,
        auth.googleEnabled === true,
        auth.emailSender !== undefined,
      ),
    );
  });

  app.get("/mobile/sign-in", async (c) => {
    const codeChallenge = c.req.query("code_challenge") ?? "";
    const state = c.req.query("state") ?? "";

    if (
      !isValidPkceChallenge(codeChallenge) ||
      !isValidMobileAuthState(state)
    ) {
      return htmlResponse(errorPage(400), 400);
    }

    const nextPath = `/mobile/sign-in?code_challenge=${codeChallenge}&state=${state}`;

    if (safeAppPath(nextPath, appOrigin) === null) {
      return htmlResponse(errorPage(400), 400);
    }

    const session = await apexSession(c);

    if (session === null) {
      return htmlResponse(
        signInPage(
          nextPath,
          null,
          auth.googleEnabled === true,
          auth.emailSender !== undefined,
        ),
      );
    }

    return htmlResponse(
      mobileSignInApprovePage({
        displayName: session.user.name,
        githubLogin: session.user.githubLogin,
        email: session.user.email,
        codeChallenge,
        state,
        nextPath,
      }),
      200,
      session.setCookies,
    );
  });

  app.post("/mobile/sign-in/approve", (c) =>
    signedInForm(c, async (session, fields) => {
      const refused = await refuseSignedInForm(
        c,
        [mobileAuthApprovePerAccount, session.user.id],
        mobileAuthApprovePerIp,
      );

      if (refused !== null) return refused;

      const codeChallenge = fields.get("code_challenge") ?? "";
      const state = fields.get("state") ?? "";

      if (
        !isValidPkceChallenge(codeChallenge) ||
        !isValidMobileAuthState(state)
      ) {
        return htmlResponse(errorPage(400), 400);
      }

      const { code } = issueMobileAuthCode(input.database.db, {
        userId: session.user.id,
        codeChallenge,
        now: now(),
      });

      return seeOther(
        `${MOBILE_CALLBACK_URI}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
        session.setCookies,
      );
    }),
  );

  app.post("/sign-out", async (c) => {
    const fields = await readForm(c.req.raw);
    const requestedNext = fields?.get("next") ?? DASHBOARD_PATH;
    const next = safeAppPath(requestedNext, appOrigin) ?? DASHBOARD_PATH;

    return auth.signOut(c.req.raw.headers, next);
  });

  app.get("/join/:code", async (c) => {
    const code = c.req.param("code");
    const lookup = lookupPendingInviteByCode(deps.db as RelayDb, code, now());

    if (lookup.kind !== "valid") {
      const status =
        lookup.kind === "expired" ||
        lookup.kind === "used" ||
        lookup.kind === "revoked"
          ? 410
          : 404;

      return htmlResponse(joinUnavailablePage({ reason: lookup.kind }), status);
    }

    const session = await apexSession(c);

    if (session === null) {
      const ua = (c.req.header("user-agent") ?? "").toLowerCase();
      const isMobile = /iphone|ipad|android|mobile/u.test(ua);

      return htmlResponse(
        joinInviteLandingPage({
          code,
          serverName: lookup.invite.serverName,
          ownerName: lookup.invite.inviterName,
          ownerGithubLogin: lookup.invite.inviterGithubLogin,
          expectedGithubLogin: lookup.invite.expectedGithubLogin,
          expectedEmail: lookup.invite.expectedEmail,
          note: lookup.invite.note,
          isMobile,
        }),
      );
    }

    if (session.user.id === lookup.invite.ownerUserId) {
      return htmlResponse(
        joinUnavailablePage({
          reason: "already-owner",
          serverUrl: serverUrlForLabel(
            lookup.invite.subdomain,
            deps.serverUrlTemplate,
          ),
        }),
        200,
        session.setCookies,
      );
    }

    if (
      isActiveServerMember(
        deps.db as RelayDb,
        lookup.invite.serverId,
        session.user.id,
      )
    ) {
      return htmlResponse(
        joinUnavailablePage({
          reason: "already-member",
          serverUrl: serverUrlForLabel(
            lookup.invite.subdomain,
            deps.serverUrlTemplate,
          ),
        }),
        200,
        session.setCookies,
      );
    }

    if (
      lookup.invite.expectedGithubLogin !== null &&
      lookup.invite.expectedGithubLogin.toLowerCase() !==
        (session.user.githubLogin ?? "").toLowerCase()
    ) {
      return htmlResponse(
        joinMismatchAccountPage({
          code,
          serverName: lookup.invite.serverName,
          expectedGithubLogin: lookup.invite.expectedGithubLogin,
          currentGithubLogin: session.user.githubLogin,
        }),
        403,
        session.setCookies,
      );
    }

    const suggestedHandle = normalizeMemberHandle(
      session.user.githubLogin,
      session.user.id,
    );

    const suggestedDisplayName =
      session.user.name.trim() || session.user.githubLogin || suggestedHandle;

    if (
      lookup.invite.expectedEmail !== null &&
      !hasVerifiedInviteEmail(
        input.database.db,
        session.user.id,
        lookup.invite.expectedEmail,
      )
    ) {
      return htmlResponse(
        joinEmailChallengePage({
          code,
          email: lookup.invite.expectedEmail,
          serverName: lookup.invite.serverName,
          errorMessage: null,
          codeSent: false,
        }),
        200,
        session.setCookies,
      );
    }

    return htmlResponse(
      joinConfirmProfilePage({
        code,
        serverName: lookup.invite.serverName,
        subdomain: lookup.invite.subdomain,
        githubLogin: session.user.githubLogin,
        suggestedDisplayName,
        suggestedHandle,
        errorMessage: null,
      }),
      200,
      session.setCookies,
    );
  });

  app.post("/join/:code/start", async (c) => {
    const ip = clientIp(c);

    if (ip === null) return missingClientIp(c);

    if (!(await rateLimits.signInStart.limit({ key: ip })).success) {
      return htmlResponse(errorPage(429), 429);
    }

    const code = c.req.param("code");
    const lookup = lookupPendingInviteByCode(deps.db as RelayDb, code, now());

    if (lookup.kind !== "valid") {
      const status =
        lookup.kind === "expired" ||
        lookup.kind === "used" ||
        lookup.kind === "revoked"
          ? 410
          : 404;

      return htmlResponse(joinUnavailablePage({ reason: lookup.kind }), status);
    }

    if (input.config.betterAuthSecret === undefined) {
      throw new Error("betterAuthSecret is required for invite sign-in");
    }

    const next = `/join/${encodeURIComponent(code)}`;

    const fields = await readForm(c.req.raw);

    if (fields?.get("method") === "choose") {
      return seeOther(`/sign-in?next=${encodeURIComponent(next)}`, [
        createPendingInviteCookie(
          deriveRelayKeys(input.config.betterAuthSecret).betterAuthSecret,
          code,
          input.config.appUrl,
          now(),
        ),
      ]);
    }

    const signInResponse = await auth.startGitHubSignIn(
      c.req.raw.headers,
      next,
      next,
    );

    const headers = new Headers(signInResponse.headers);

    const pendingInviteSecret = deriveRelayKeys(
      input.config.betterAuthSecret,
    ).betterAuthSecret;

    headers.append(
      "set-cookie",
      createPendingInviteCookie(
        pendingInviteSecret,
        code,
        input.config.appUrl,
        now(),
      ),
    );

    return new Response(signInResponse.body, {
      status: signInResponse.status,
      statusText: signInResponse.statusText,
      headers,
    });
  });

  for (const action of ["start", "verify"] as const) {
    app.post(`/join/:code/email/${action}`, async (c) => {
      const code = c.req.param("code");
      const session = await apexSession(c);

      if (session === null)
        return seeOther(`/join/${encodeURIComponent(code)}`);
      const lookup = lookupPendingInviteByCode(input.database.db, code, now());

      if (lookup.kind !== "valid" || lookup.invite.expectedEmail === null)
        return htmlResponse(joinUnavailablePage({ reason: "invalid" }), 404);
      const challenge = auth.emailChallenge;

      if (challenge === undefined) return htmlResponse(errorPage(503), 503);
      const fields = await readForm(c.req.raw);

      if (fields === null) return htmlResponse(errorPage(400), 400);

      try {
        const challengeInput = {
          userId: session.user.id,
          email: lookup.invite.expectedEmail,
          headers: c.req.raw.headers,
        };

        if (action === "start") await challenge.start(challengeInput);
        else {
          await challenge.verify({
            ...challengeInput,
            code: fields.get("otp") ?? "",
          });

          return seeOther(
            `/join/${encodeURIComponent(code)}`,
            session.setCookies,
          );
        }

        return htmlResponse(
          joinEmailChallengePage({
            code,
            email: lookup.invite.expectedEmail,
            serverName: lookup.invite.serverName,
            errorMessage: null,
            codeSent: true,
          }),
          200,
          session.setCookies,
        );
      } catch (error) {
        const status =
          error instanceof EmailChallengeError ? error.status : 503;

        return htmlResponse(
          joinEmailChallengePage({
            code,
            email: lookup.invite.expectedEmail,
            serverName: lookup.invite.serverName,
            codeSent: action === "verify",
            errorMessage:
              status === 429
                ? "Too many requests. Try again later."
                : status === 409
                  ? "This email belongs to another account. Sign in to that account to accept the invitation."
                  : action === "verify" && status === 400
                    ? "The code is invalid or expired. Request a new code."
                    : "The email could not be sent. Try again later.",
          }),
          status,
          session.setCookies,
        );
      }
    });
  }

  app.post("/join/:code", async (c) => {
    const code = c.req.param("code");
    const session = await apexSession(c);

    if (session === null) {
      return seeOther(`/join/${encodeURIComponent(code)}`);
    }

    const fields = await readForm(c.req.raw);

    if (fields === null) return htmlResponse(errorPage(400), 400);

    const submittedDisplayName = fields.get("displayName") ?? session.user.name;

    const submittedHandle =
      fields.get("handle") ?? session.user.githubLogin ?? "";

    const accepted = acceptServerInviteAtomic(deps.db as RelayDb, {
      code,
      userId: session.user.id,
      githubLogin: session.user.githubLogin,
      displayName: submittedDisplayName,
      handle: submittedHandle,
      now: now(),
    });

    const clearInviteCookie = expiredPendingInviteCookie(input.config.appUrl);

    if (!accepted.ok) {
      if (
        accepted.error === "email-verification-required" &&
        accepted.expectedEmail !== undefined
      ) {
        return htmlResponse(
          joinEmailChallengePage({
            code,
            email: accepted.expectedEmail,
            serverName: accepted.serverName ?? "this team",
            errorMessage: null,
            codeSent: false,
          }),
          403,
          session.setCookies,
        );
      }

      if (
        (accepted.error === "already-owner" ||
          accepted.error === "already-member") &&
        accepted.subdomain !== undefined
      ) {
        return seeOther(
          serverUrlForLabel(accepted.subdomain, deps.serverUrlTemplate),
          [...session.setCookies, clearInviteCookie],
        );
      }

      if (accepted.error === "wrong-github-account") {
        return htmlResponse(
          joinMismatchAccountPage({
            code,
            serverName: accepted.serverName ?? "this team",
            expectedGithubLogin: accepted.expectedGithubLogin ?? "",
            currentGithubLogin: session.user.githubLogin,
          }),
          403,
          session.setCookies,
        );
      }

      if (
        (accepted.error === "invalid-handle" ||
          accepted.error === "handle-taken") &&
        accepted.subdomain !== undefined
      ) {
        return htmlResponse(
          joinConfirmProfilePage({
            code,
            serverName: accepted.serverName ?? accepted.subdomain,
            subdomain: accepted.subdomain,
            githubLogin: session.user.githubLogin,
            suggestedDisplayName: submittedDisplayName,
            suggestedHandle: submittedHandle,
            errorMessage:
              accepted.error === "handle-taken"
                ? "That @handle is already taken in this team. Choose another."
                : "Use lowercase letters, numbers, hyphens, or underscores for your @handle.",
          }),
          400,
          session.setCookies,
        );
      }

      const reason =
        accepted.error === "expired"
          ? "expired"
          : accepted.error === "already-used"
            ? "used"
            : accepted.error === "revoked" || accepted.error === "stale-invite"
              ? "revoked"
              : "invalid";

      return htmlResponse(
        joinUnavailablePage({ reason }),
        reason === "invalid" ? 404 : 410,
        [...session.setCookies, clearInviteCookie],
      );
    }

    return seeOther(
      serverUrlForLabel(accepted.subdomain, deps.serverUrlTemplate),
      [...session.setCookies, clearInviteCookie],
    );
  });

  app.get(DASHBOARD_PATH, async (c) => {
    const session = await apexSession(c);

    const returnTo = tenantReturnTo(
      c.req.query("returnTo") ?? null,
      input.config,
    );

    const error = c.req.query("error");

    if (session === null) {
      const next =
        returnTo === null
          ? DASHBOARD_PATH
          : withQuery(DASHBOARD_PATH, "returnTo", returnTo.url);

      return htmlResponse(
        signInPage(
          next,
          error === undefined ? null : messageFor(SIGN_IN_FAILED),
          auth.googleEnabled === true,
          auth.emailSender !== undefined,
        ),
      );
    }

    if (
      returnTo !== null &&
      (await canAccessReturnToLabel(session.user.id, returnTo.label))
    ) {
      return seeOther(returnTo.url, session.setCookies);
    }

    return renderDashboard(
      session,
      messageFor(c.req.query("notice") ?? error),
      null,
    );
  });

  function handleDashboardFormAction(
    path: string,
    notice: string,
    action: (
      c: Context,
      session: ResolvedApexSession,
      fields: Map<string, string>,
    ) => Promise<{ error: string } | { ok: true } | unknown>,
  ): void {
    app.post(`${DASHBOARD_PATH}${path}`, (c) =>
      signedInForm(c, async (session, fields) => {
        const result = await action(c, session, fields);

        return seeOther(
          typeof result === "object" && result !== null && "error" in result
            ? withQuery(DASHBOARD_PATH, "error", String(result.error))
            : withQuery(DASHBOARD_PATH, "notice", notice),
        );
      }),
    );
  }

  handleDashboardFormAction("/claim-handle", "server-claimed", (_c, s, f) =>
    claimHandle(deps, s.user.id, f.get("handle") ?? ""),
  );

  handleDashboardFormAction("/servers", "server-added", (_c, s, f) =>
    createServer(deps, s.user.id, f.get("label") ?? ""),
  );

  app.post(`${DASHBOARD_PATH}/servers/:serverId/code`, (c) =>
    signedInForm(c, async (session) => {
      const refused = await refuseSignedInForm(
        c,
        [codeMintPerAccount, session.user.id],
        null,
      );

      if (refused !== null) return refused;

      const issued = await createConnectCode(deps, session.user.id, {
        serverId: c.req.param("serverId"),
        reuse: true,
      });

      if ("error" in issued) {
        return seeOther(withQuery(DASHBOARD_PATH, "error", issued.error));
      }

      return renderDashboard(session, null, issued);
    }),
  );

  handleDashboardFormAction(
    "/servers/:serverId/disconnect",
    "server-disconnected",
    (c, s) => disconnectServer(deps, s.user.id, c.req.param("serverId") ?? ""),
  );

  handleDashboardFormAction(
    "/servers/:serverId/remove",
    "server-removed",
    (c, s) => removeServer(deps, s.user.id, c.req.param("serverId") ?? ""),
  );

  handleDashboardFormAction(
    "/machines/:machineId/revoke",
    "machine-revoked",
    (c, s) => revokeMachine(deps, s.user.id, c.req.param("machineId") ?? ""),
  );

  handleDashboardFormAction(
    "/mobile-sessions/:sessionId/revoke",
    "mobile-session-revoked",
    async (c, s) =>
      revokeMobileSessionById(
        input.database.db,
        s.user.id,
        c.req.param("sessionId") ?? "",
        now(),
      )
        ? { ok: true }
        : { error: "not-found" },
  );

  app.post(`${DASHBOARD_PATH}/sign-in-methods/link`, (c) =>
    signedInForm(c, async (session, fields) => {
      const refused = await refuseSignedInForm(
        c,
        [signInMethodLinkPerAccount, session.user.id],
        null,
      );

      if (refused !== null) return refused;

      const provider = fields.get("provider");

      if (
        provider !== "github" &&
        (provider !== "google" || auth.googleEnabled !== true)
      ) {
        return seeOther(
          withQuery(DASHBOARD_PATH, "error", "sign-in-method-unavailable"),
        );
      }

      const headers = new Headers(c.req.raw.headers);
      headers.delete("content-length");
      headers.set("content-type", "application/json");
      headers.set("origin", appOrigin);

      const response = await auth.handler(
        new Request(`${appOrigin}${AUTH_BASE_PATH}/link-social`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            provider,
            callbackURL: withQuery(
              DASHBOARD_PATH,
              "notice",
              "sign-in-method-linked",
            ),
            errorCallbackURL: withQuery(
              DASHBOARD_PATH,
              "notice",
              "sign-in-method-link-failed",
            ),
          }),
        }),
      );

      const started = z
        .object({ url: z.url() })
        .safeParse(response.ok ? await response.json() : null);

      if (!started.success) {
        return seeOther(
          withQuery(DASHBOARD_PATH, "error", "sign-in-method-link-failed"),
        );
      }

      return seeOther(started.data.url, [
        ...session.setCookies,
        ...response.headers.getSetCookie(),
      ]);
    }),
  );

  async function renderLink(
    session: ResolvedApexSession,
    code: string,
    message: string | null,
  ): Promise<Response> {
    const view = await getLinkRequestView(
      deps,
      session.user.id,
      code,
      MAX_SERVERS_PER_USER,
      now(),
    );

    return htmlResponse(
      linkPage(view, session.user.githubLogin, message),
      200,
      session.setCookies,
    );
  }

  app.get("/link", async (c) => {
    const code = c.req.query("code") ?? "";
    const session = await apexSession(c);

    if (session === null) {
      return htmlResponse(
        signInPage(
          withQuery("/link", "code", code),
          null,
          auth.googleEnabled === true,
          auth.emailSender !== undefined,
        ),
      );
    }

    const refused = await refuseSignedInForm(
      c,
      [linkViewPerAccount, session.user.id],
      await probeLimiter(code, linkViewPerIp),
    );

    if (refused !== null) return refused;

    return renderLink(session, code, messageFor(c.req.query("error")));
  });

  app.post("/link/claim-handle", (c) =>
    signedInForm(c, async (session, fields) => {
      const code = fields.get("code") ?? "";

      const result = await claimHandle(
        deps,
        session.user.id,
        fields.get("handle") ?? "",
      );

      const back = withQuery("/link", "code", code);

      return seeOther(
        "error" in result ? withQuery(back, "error", result.error) : back,
      );
    }),
  );

  app.post("/link/approve", (c) =>
    signedInForm(c, async (session, fields) => {
      const code = fields.get("code") ?? "";

      const refused = await refuseSignedInForm(
        c,
        [linkDecisionPerAccount, session.user.id],
        await probeLimiter(code, linkDecisionPerIp),
      );

      if (refused !== null) return refused;
      const target = linkApprovalTarget(fields);

      if (target === null)
        return renderLink(session, code, messageFor("invalid"));

      const result = await approveServerLink(
        deps,
        session.user.id,
        code,
        target,
        now(),
      );

      if ("error" in result) {
        return renderLink(session, code, messageFor(result.error));
      }

      return seeOther(withQuery("/link", "code", code));
    }),
  );

  app.post("/link/deny", (c) =>
    signedInForm(c, async (session, fields) => {
      const code = fields.get("code") ?? "";

      const refused = await refuseSignedInForm(
        c,
        [linkDecisionPerAccount, session.user.id],
        await probeLimiter(code, linkDecisionPerIp),
      );

      if (refused !== null) return refused;
      const result = await denyServerLink(deps, code, now());

      return renderLink(
        session,
        code,
        messageFor("error" in result ? result.error : "link-denied"),
      );
    }),
  );

  app.get("/api/connect/servers", async (c) => {
    const mobileSessionToken =
      c.req.header(MOBILE_SESSION_HEADER)?.trim() ?? "";

    if (mobileSessionToken !== "") {
      const refused = await admitCredentialedApi(c);

      if (refused !== null) return refused;

      const resolved = resolveMobileSession(
        input.database.db,
        mobileSessionToken,
        now(),
      );

      if (resolved === null) return jsonError("unauthorized", 401);

      const servers = await listAccountServers(
        deps.db,
        resolved.userId,
        now(),
        deps.tunnelConnected,
      );

      return Response.json(
        { servers },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const session = await apexSession(c);

    if (session === null) return jsonError("unauthorized", 401);

    const servers = await listAccountServers(
      deps.db,
      session.user.id,
      now(),
      deps.tunnelConnected,
    );

    return Response.json({ servers });
  });

  app.post("/api/connect/mobile-auth/exchange", async (c) => {
    const refused = await admitRedeem(c);

    if (refused !== null) return refused;

    const parsed = exchangeMobileAuthSchema.safeParse(
      await c.req.raw.json().catch(() => null),
    );

    if (!parsed.success) return jsonError("invalid_request", 400);

    const exchanged = exchangeMobileAuthCode(input.database.db, {
      code: parsed.data.code,
      codeVerifier: parsed.data.codeVerifier,
      deviceName: parsed.data.deviceName,
      clientIp: clientIp(c),
      now: now(),
    });

    if (!exchanged.ok) {
      return Response.json(
        { error: exchanged.error },
        {
          status: exchanged.status,
          headers: { "cache-control": "no-store" },
        },
      );
    }

    return Response.json(
      {
        sessionId: exchanged.sessionId,
        sessionToken: exchanged.sessionToken,
        expiresAt: exchanged.expiresAt,
        user: exchanged.user,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  app.post("/api/connect/mobile-auth/sign-out", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;

    const token = c.req.header(MOBILE_SESSION_HEADER)?.trim() ?? "";

    if (
      token === "" ||
      !revokeMobileSessionByToken(input.database.db, token, now())
    ) {
      return jsonError("unauthorized", 401);
    }

    return Response.json(
      { ok: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  async function admitCredentialedApi(
    c: Context,
    rateLimiter: RateLimiter = credentialedApiPerIp,
  ): Promise<Response | null> {
    const ip = clientIp(c) ?? "unknown";

    return (await overLimit([[rateLimiter, ip]]))
      ? Response.json(
          { error: "rate-limited" },
          {
            status: 429,
            headers: {
              "cache-control": "no-store",
              "retry-after": "60",
            },
          },
        )
      : null;
  }

  app.get("/api/account/me", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;

    return accountApiResponse(
      await getAccountMe(deps, serverCredentialFromHeaders(c.req.raw.headers)),
    );
  });

  app.post("/api/account/link/start", async (c) => {
    const origin = linkRequestOrigin(c.req.raw.headers);

    if (origin === null) return missingClientIp(c);
    const body = await readJsonObject(c.req.raw);

    return accountApiResponse(
      await startServerLink(
        { ...deps, rateLimiter: rateLimits.linkStart },
        { clientName: body.clientName, ...origin },
        now(),
      ),
    );
  });

  app.post("/api/account/link/poll", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;
    const body = await readJsonObject(c.req.raw);

    return accountApiResponse(
      await pollServerLink(deps, body.deviceCode, now()),
    );
  });

  async function admitRedeem(c: Context): Promise<Response | null> {
    const ip = clientIp(c);

    if (ip === null) return missingClientIp(c);

    return (await rateLimits.codeRedeem.limit({ key: ip })).success
      ? null
      : jsonError("rate-limited", 429);
  }

  app.post("/api/connect/redeem", async (c) => {
    const refused = await admitRedeem(c);

    if (refused !== null) return refused;
    const body = await readJsonObject(c.req.raw);
    const code = typeof body.code === "string" ? body.code : "";

    return connectApiResponse(await redeemConnectCode(deps, code));
  });

  app.post("/api/connect/redeem-machine", async (c) => {
    const refused = await admitRedeem(c);

    if (refused !== null) return refused;

    const parsed = redeemMachineSchema.safeParse(
      await c.req.raw.json().catch(() => null),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);

    return connectApiResponse(
      await redeemMachineCode(
        deps,
        parsed.data.code,
        parsed.data.deviceName ?? null,
      ),
    );
  });

  app.get("/api/connect/devices", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;

    const result = await listMachinesForServerCredential(
      deps,
      serverCredentialFromHeaders(c.req.raw.headers),
    );

    return Response.json(result, {
      status: "status" in result ? result.status : 200,
      headers: { "cache-control": "no-store" },
    });
  });

  app.get("/api/connect/machine-code", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;

    const result = await lookupMachineCodeForServerCredential(
      deps,
      c.req.header(SERVER_CREDENTIAL_HEADER) ?? "",
      c.req.header(CONNECT_CODE_HEADER) ?? "",
    );

    return Response.json(result, {
      status: "status" in result ? result.status : 200,
      headers: { "cache-control": "no-store" },
    });
  });

  app.post("/api/connect/machine-code", async (c) => {
    const ip = clientIp(c);

    if (ip === null) return missingClientIp(c);

    const owner = await findServerByCredential(
      deps.db,
      c.req.header(SERVER_CREDENTIAL_HEADER) ?? "",
    );

    if (owner === undefined) {
      return (await overLimit([[machineCodeFailurePerIp, ip]]))
        ? jsonError("rate-limited", 429)
        : connectApiResponse({ error: "unauthorized", status: 401 });
    }

    if (await overLimit([[machineCodeMintPerAccount, owner.userId]])) {
      return jsonError("rate-limited", 429);
    }

    const parsedBody = z
      .object({
        userId: z.string().min(1).optional(),
        actorUserId: z.string().min(1).optional(),
      })
      .safeParse(await c.req.raw.json().catch(() => ({})));

    const requestedUserId = parsedBody.success
      ? parsedBody.data.userId
      : undefined;

    if (requestedUserId !== undefined && requestedUserId !== owner.userId) {
      if (!parsedBody.success || parsedBody.data.actorUserId === undefined)
        return jsonError("invalid-request", 400);

      const result = withVerifiedTeamActor(
        input.database.db,
        {
          serverId: owner.id,
          actorUserId: parsedBody.data.actorUserId,
          credential: serverCredentialFromHeaders(c.req.raw.headers),
          action: "mobile-code",
          userId: requestedUserId,
        },
        (tx) =>
          createMachineCodeForMemberAtomic(
            { db: tx, serverUrlTemplate: deps.serverUrlTemplate },
            owner,
            requestedUserId,
            now(),
          ),
      );

      return result.ok
        ? connectApiResponse(result.value)
        : jsonError(result.error, result.status);
    }

    return connectApiResponse(await createMachineCodeForServer(deps, owner));
  });

  app.post("/api/connect/machine-code-lookup", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;
    const body = await readJsonObject(c.req.raw);
    const code = typeof body.code === "string" ? body.code : "";

    if (code.trim() === "") return jsonError("missing-code", 400);

    const result = await lookupMachineCodeForServerCredential(
      deps,
      serverCredentialFromHeaders(c.req.raw.headers),
      code,
    );

    return Response.json(result, {
      status: "status" in result ? result.status : 200,
      headers: { "cache-control": "no-store" },
    });
  });

  app.post("/api/connect/revoke-machine", async (c) => {
    const refused = await admitCredentialedApi(c);

    if (refused !== null) return refused;
    const body = await readJsonObject(c.req.raw);
    const machineId = typeof body.machineId === "string" ? body.machineId : "";

    if (machineId === "") return jsonError("missing-machine-id", 400);

    return connectApiResponse(
      await revokeMachineForServerCredential(
        deps,
        c.req.header(SERVER_CREDENTIAL_HEADER) ?? "",
        machineId,
      ),
    );
  });

  const createInviteSchema = z.object({
    actorUserId: z.string().min(1),
    expectedGithubLogin: z.string().max(80).nullish(),
    expectedEmail: z
      .string()
      .max(254)
      .refine((value) => normalizeVerifiedEmail(value) !== null)
      .nullish(),
    role: z.enum(["member", "admin"]).default("member"),
    note: z.string().max(200).nullish(),
    ttlMs: z
      .number()
      .int()
      .positive()
      .max(30 * 24 * 60 * 60 * 1000)
      .optional(),
  });

  const revokeInviteSchema = z.object({
    actorUserId: z.string().min(1),
    inviteId: z.string().min(1),
  });

  const revokeMemberSchema = z.object({
    actorUserId: z.string().min(1),
    userId: z.string().min(1),
    expectedMembershipGeneration: z.number().int().positive(),
  });

  const updateProfileSchema = z.object({
    actorUserId: z.string().min(1),
    userId: z.string().min(1),
    displayName: z.string().max(80).nullish(),
    handle: z.string().max(64).nullish(),
  });

  const memberMobileCodeSchema = z.object({
    actorUserId: z.string().min(1),
    userId: z.string().min(1).optional(),
  });

  async function requireServerCredential(
    c: Context,
    rateLimiter: RateLimiter = credentialedApiPerIp,
  ) {
    const refused = await admitCredentialedApi(c, rateLimiter);

    if (refused !== null) return { response: refused } as const;

    const srv = await findServerByCredential(
      deps.db,
      serverCredentialFromHeaders(c.req.raw.headers),
    );

    if (!srv) {
      return {
        response: connectApiResponse({ error: "unauthorized", status: 401 }),
      } as const;
    }

    return { srv } as const;
  }

  app.route(
    "/",
    createGitHubAppRoutes({
      db: input.database.db,
      auth,
      appUrl: input.config.appUrl,
      now,
      authenticateServer: (c) => requireServerCredential(c, githubAppApiPerIp),
    }),
  );

  app.get("/api/connect/team/members", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;
    const snapshot = getServerTeamSnapshot(deps.db as RelayDb, authSrv.srv.id);

    if (snapshot === null) {
      return Response.json(
        { error: "not-found" },
        { status: 404, headers: { "cache-control": "no-store" } },
      );
    }

    return Response.json(snapshot, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  });

  app.post("/api/connect/team/invites", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = createInviteSchema.safeParse(
      await c.req.raw.json().catch(() => ({})),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);

    if (parsed.data.expectedEmail != null && auth.emailSender === undefined)
      return jsonError("email-unavailable", 503);

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "invite",
        role: parsed.data.role,
      },
      (tx, actor) =>
        createServerInvite(tx, {
          serverId: authSrv.srv.id,
          createdByUserId: actor.userId,
          expectedGithubLogin: parsed.data.expectedGithubLogin,
          expectedEmail: parsed.data.expectedEmail,
          role: parsed.data.role,
          note: parsed.data.note,
          appUrl: deps.appUrl,
          now: now(),
          ...(parsed.data.ttlMs === undefined
            ? {}
            : { ttlMs: parsed.data.ttlMs }),
        }),
    );

    if (!result.ok) return jsonError(result.error, result.status);
    const invite = result.value;

    if (invite.expectedEmail !== null && auth.emailSender !== undefined) {
      const inviter = input.database.db.get<{ name: string }>(
        sql`SELECT name FROM user WHERE id = ${parsed.data.actorUserId}`,
      );

      const workspace = input.database.db.get<{ name: string }>(
        sql`SELECT name FROM server WHERE id = ${authSrv.srv.id}`,
      );

      try {
        await auth.emailSender.sendTeamInvite({
          email: invite.expectedEmail,
          inviterName: inviter?.name ?? "Your teammate",
          workspaceName: workspace?.name ?? authSrv.srv.subdomain,
          inviteUrl: invite.inviteUrl,
          requestId: invite.id,
        });
        input.database.db.run(
          sql`UPDATE server_invite SET delivery_status = 'sent' WHERE id = ${invite.id}`,
        );
        invite.deliveryStatus = "sent";
      } catch (error) {
        invite.deliveryStatus =
          error instanceof EmailDeliveryError && error.uncertain
            ? "pending"
            : "failed";
        input.database.db.run(
          sql`UPDATE server_invite SET delivery_status = ${invite.deliveryStatus} WHERE id = ${invite.id}`,
        );
      }
    }

    return Response.json(
      { ok: true, invite },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  app.post("/api/connect/team/invites/revoke", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = revokeInviteSchema.safeParse(
      await c.req.raw.json().catch(() => null),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "revoke-invite",
        inviteId: parsed.data.inviteId,
      },
      (tx) =>
        revokeServerInvite(tx, authSrv.srv.id, parsed.data.inviteId, now()),
    );

    if (!result.ok) return jsonError(result.error, result.status);
    const revoked = result.value;

    if (!revoked) {
      return Response.json(
        { error: "not-found" },
        { status: 404, headers: { "cache-control": "no-store" } },
      );
    }

    return Response.json(
      { ok: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  app.post("/api/connect/team/members/role", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = z
      .object({
        actorUserId: z.string().min(1),
        userId: z.string().min(1),
        role: z.enum(["member", "admin"]),
        expectedMembershipGeneration: z.number().int().positive(),
      })
      .safeParse(await c.req.raw.json().catch(() => null));

    if (!parsed.success) return jsonError("invalid-request", 400);

    if (parsed.data.userId === authSrv.srv.userId)
      return jsonError("owner-role-immutable", 403);

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "role",
        userId: parsed.data.userId,
      },
      (tx) =>
        updateServerMemberRole(
          tx,
          authSrv.srv.id,
          parsed.data.userId,
          parsed.data.role,
          parsed.data.expectedMembershipGeneration,
          now(),
        ),
    );

    if (!result.ok) return jsonError(result.error, result.status);

    if (!result.value.ok)
      return jsonError(
        result.value.error,
        result.value.error === "membership-changed" ? 409 : 404,
      );

    return Response.json(result.value, {
      headers: { "cache-control": "no-store" },
    });
  });

  app.post("/api/connect/team/members/revoke", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = revokeMemberSchema.safeParse(
      await c.req.raw.json().catch(() => null),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);

    if (parsed.data.userId === authSrv.srv.userId) {
      return Response.json(
        { error: "cannot-revoke-owner" },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "revoke",
        userId: parsed.data.userId,
      },
      (tx) =>
        revokeServerMember(
          tx,
          authSrv.srv.id,
          parsed.data.userId,
          now(),
          parsed.data.expectedMembershipGeneration,
        ),
    );

    if (!result.ok) return jsonError(result.error, result.status);
    const revoked = result.value;

    if (revoked.error !== undefined) return jsonError(revoked.error, 409);

    if (!revoked.revoked) {
      return Response.json(
        { error: "not-found" },
        { status: 404, headers: { "cache-control": "no-store" } },
      );
    }

    await deps.recordRevocation({
      kind: "server-member",
      serverId: authSrv.srv.id,
      userId: parsed.data.userId,
    });

    for (const machineId of revoked.revokedMachineIds) {
      await deps.recordRevocation({
        kind: "machine",
        id: machineId,
        userId: parsed.data.userId,
      });
    }

    return Response.json(
      {
        ok: true,
        membershipGeneration: revoked.membershipGeneration,
        revokedMachineIds: revoked.revokedMachineIds,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  app.post("/api/connect/team/profile", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = updateProfileSchema.safeParse(
      await c.req.raw.json().catch(() => null),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);

    if (parsed.data.userId === authSrv.srv.userId) {
      return Response.json(
        { error: "owner-profile-immutable-here" },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "profile",
        userId: parsed.data.userId,
      },
      (tx) =>
        updateMemberProfile(tx, authSrv.srv.id, parsed.data.userId, {
          displayName: parsed.data.displayName,
          handle: parsed.data.handle,
        }),
    );

    if (!result.ok) return jsonError(result.error, result.status);
    const updated = result.value;

    if (!updated.ok) {
      const status =
        updated.error === "handle-taken"
          ? 409
          : updated.error === "invalid-handle"
            ? 400
            : 403;

      const message =
        updated.error === "handle-taken"
          ? "That @handle is already taken in this team."
          : updated.error === "invalid-handle"
            ? "Use lowercase letters, numbers, hyphens, or underscores for your handle."
            : "This user is not an active team member.";

      return Response.json(
        { error: updated.error, message },
        { status, headers: { "cache-control": "no-store" } },
      );
    }

    return Response.json(
      { ok: true, displayName: updated.displayName, handle: updated.handle },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });

  app.post("/api/connect/team/mobile-code", async (c) => {
    const authSrv = await requireServerCredential(c);

    if ("response" in authSrv) return authSrv.response;

    const parsed = memberMobileCodeSchema.safeParse(
      await c.req.raw.json().catch(() => ({})),
    );

    if (!parsed.success) return jsonError("invalid-request", 400);
    const targetUserId = parsed.data.userId ?? parsed.data.actorUserId;

    const result = withVerifiedTeamActor(
      input.database.db,
      {
        serverId: authSrv.srv.id,
        actorUserId: parsed.data.actorUserId,
        credential: serverCredentialFromHeaders(c.req.raw.headers),
        action: "mobile-code",
        userId: targetUserId,
      },
      (tx) =>
        createMachineCodeForMemberAtomic(
          { db: tx, serverUrlTemplate: deps.serverUrlTemplate },
          authSrv.srv,
          targetUserId,
          now(),
        ),
    );

    if (!result.ok) return jsonError(result.error, result.status);

    return Response.json(result.value, {
      status: "status" in result.value ? result.value.status : 200,
      headers: { "cache-control": "no-store" },
    });
  });

  app.notFound((c) =>
    c.req.path.startsWith("/api/")
      ? jsonError("not-found", 404)
      : htmlResponse(errorPage(404), 404),
  );

  return app;
}
