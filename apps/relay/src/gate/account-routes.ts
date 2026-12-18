import { z } from "zod";
import { listAccountServers } from "../account/servers.js";
import type { AuthService, AuthenticatedSession } from "../contracts.js";
import type { RelayDb } from "../db.js";
import { jsonResponse, readBoundedJson } from "../net/http-helpers.js";
import { RelayLabelLimitError } from "../reserved-labels.js";
import { isActiveServerMember } from "../team/server-team.js";
import { isUserBlocked } from "../user-blocks.js";
import {
  type DesktopSessionAccount,
  issueDesktopSessionCookie,
} from "./desktop-session.js";
import {
  MachineLabelUnavailableError,
  assignMachineLabel,
} from "./machine-label.js";
import {
  MACHINE_CREDENTIAL_HEADER,
  MOBILE_SESSION_HEADER,
} from "./protocol-headers.js";
import { resolveMobileSession } from "../account/mobile-auth.js";
import {
  labelOwnerUserId,
  machineMayUseLabel,
  resolveLabel,
  verifyMachineCredential,
  verifyServerCredential,
} from "./resolve.js";
import { type RevocationDeps, revokeServerByCredential } from "./revocation.js";
import type { PurposeKey } from "./signed-token.js";

export { jsonResponse };

export const TENANT_ACCOUNT_ROUTES: ReadonlySet<string> = new Set([
  "/api/connect/servers",
  "/api/connect/disconnect",
  "/api/connect/desktop-session",
  "/api/connect/machine-label",
]);

function methodNotAllowed(allow: "GET" | "POST"): Response {
  return jsonResponse({ error: "method_not_allowed" }, 405, { allow });
}

function unauthorized(): Response {
  return jsonResponse({ error: "unauthorized" }, 401);
}

export function resolveBearerAccount(
  db: RelayDb,
  credential: string,
): DesktopSessionAccount | null {
  const verifiedMachine = verifyMachineCredential(db, credential);

  if (verifiedMachine !== null && isUserBlocked(db, verifiedMachine.userId)) {
    return null;
  }

  if (verifiedMachine !== null) {
    return {
      userId: verifiedMachine.userId,
      grant: {
        kind: "machine",
        credentialHash: verifiedMachine.credentialHash,
      },
    };
  }

  const verifiedServer = verifyServerCredential(db, credential);

  return verifiedServer === null || isUserBlocked(db, verifiedServer.userId)
    ? null
    : {
        userId: verifiedServer.userId,
        grant: {
          kind: "server",
          credentialHash: verifiedServer.credentialHash,
        },
      };
}

const machineLabelBodySchema = z.object({ desiredName: z.string() });

export const TENANT_ACCOUNT_MAX_BODY_BYTES = 64 * 1024;

export interface TenantAccountRouteDeps extends RevocationDeps {
  label: string;
  desktopKey: PurposeKey;
  baseDomain: string;
  desktopCookieName: string;
  bearerGuard: BearerFailureGuard;
  auth?: Pick<AuthService, "getSession">;
}

export interface BearerFailureGuard {
  isBlocked(): boolean;
  recordFailure(): Promise<void>;
}

export function rateLimitedResponse(): Response {
  return jsonResponse({ error: "rate_limited" }, 429, { "retry-after": "60" });
}

export async function refuseCredential(
  guard: BearerFailureGuard,
  refusal: Response,
): Promise<Response> {
  if (guard.isBlocked()) return rateLimitedResponse();
  await guard.recordFailure();

  return refusal;
}

export async function handleTenantAccountRoute(
  request: Request,
  pathname: string,
  deps: TenantAccountRouteDeps,
): Promise<Response> {
  const credential =
    request.headers.get(MACHINE_CREDENTIAL_HEADER)?.trim() ?? "";

  const mobileSessionToken =
    request.headers.get(MOBILE_SESSION_HEADER)?.trim() ?? "";

  const refuse = (): Promise<Response> =>
    refuseCredential(deps.bearerGuard, unauthorized());

  const ownsTenant = (userId: string): boolean =>
    labelOwnerUserId(deps.db, deps.label) === userId;

  const verifiedMachineForTenant = (userId: string): boolean => {
    if (ownsTenant(userId)) return true;

    const resolved = resolveLabel(deps.db, deps.label);

    if (resolved?.kind !== "server") return false;
    const verifiedMachine = verifyMachineCredential(deps.db, credential);

    return (
      verifiedMachine !== null &&
      machineMayUseLabel(resolved, verifiedMachine, deps.db)
    );
  };

  const memberOfTenant = (userId: string): boolean => {
    const resolved = resolveLabel(deps.db, deps.label);

    return (
      resolved !== null &&
      resolved.kind === "server" &&
      isActiveServerMember(deps.db, resolved.owner.serverId, userId)
    );
  };

  const sessionForRequest = async (): Promise<AuthenticatedSession | null> => {
    if (credential !== "" || deps.auth === undefined) return null;
    const originHeader = request.headers.get("origin");

    if (originHeader !== null) {
      const requestOrigin = new URL(request.url).origin;

      if (originHeader !== requestOrigin) return null;
    }

    const session = await deps.auth.getSession(request.headers);

    if (session === null || isUserBlocked(deps.db, session.user.id)) {
      return null;
    }

    return session;
  };

  const mobileSessionForRequest = () =>
    credential !== "" || mobileSessionToken === ""
      ? null
      : resolveMobileSession(deps.db, mobileSessionToken, deps.now());

  if (pathname === "/api/connect/servers") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const account = resolveBearerAccount(deps.db, credential);

    if (account === null) {
      if (mobileSessionToken !== "") {
        const mobileSession = mobileSessionForRequest();

        if (mobileSession === null) return refuse();

        if (
          !ownsTenant(mobileSession.userId) &&
          !memberOfTenant(mobileSession.userId)
        ) {
          return refuseCredential(
            deps.bearerGuard,
            jsonResponse({ error: "forbidden" }, 403),
          );
        }

        return jsonResponse(
          {
            servers: await listAccountServers(
              deps.db,
              mobileSession.userId,
              deps.now(),
              async (key) => deps.tunnels.has(key),
              null,
            ),
          },
          200,
        );
      }

      const session = await sessionForRequest();

      if (session === null) return refuse();

      if (!ownsTenant(session.user.id) && !memberOfTenant(session.user.id)) {
        return refuseCredential(
          deps.bearerGuard,
          jsonResponse({ error: "forbidden" }, 403),
        );
      }

      return jsonResponse(
        {
          servers: await listAccountServers(
            deps.db,
            session.user.id,
            deps.now(),
            async (key) => deps.tunnels.has(key),
            null,
          ),
        },
        200,
      );
    }

    if (
      !ownsTenant(account.userId) &&
      !(
        account.grant.kind === "machine" &&
        verifiedMachineForTenant(account.userId)
      )
    ) {
      return refuseCredential(
        deps.bearerGuard,
        jsonResponse({ error: "forbidden" }, 403),
      );
    }

    return jsonResponse(
      {
        servers: await listAccountServers(
          deps.db,
          account.userId,
          deps.now(),
          async (key) => deps.tunnels.has(key),
          account.grant.kind === "machine"
            ? verifyMachineCredential(deps.db, credential)
            : null,
        ),
      },
      200,
    );
  }

  if (pathname === "/api/connect/disconnect") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const verifiedServer = verifyServerCredential(deps.db, credential);

    if (
      verifiedServer === null ||
      isUserBlocked(deps.db, verifiedServer.userId) ||
      !ownsTenant(verifiedServer.userId)
    ) {
      return refuse();
    }

    return (await revokeServerByCredential(deps, credential)) === null
      ? refuse()
      : jsonResponse({ ok: true }, 200);
  }

  if (pathname === "/api/connect/desktop-session") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    const account = resolveBearerAccount(deps.db, credential);

    if (account === null) {
      if (mobileSessionToken !== "") {
        const mobileSession = mobileSessionForRequest();

        if (mobileSession === null) return refuse();

        if (
          !ownsTenant(mobileSession.userId) &&
          !memberOfTenant(mobileSession.userId)
        ) {
          return refuseCredential(
            deps.bearerGuard,
            jsonResponse({ error: "forbidden" }, 403),
          );
        }

        return jsonResponse(
          {
            cookie: issueDesktopSessionCookie(
              {
                userId: mobileSession.userId,
                grant: { kind: "session", sessionId: mobileSession.sessionId },
              },
              {
                key: deps.desktopKey,
                baseDomain: deps.baseDomain,
                name: deps.desktopCookieName,
              },
              deps.now(),
            ),
          },
          200,
        );
      }

      const session = await sessionForRequest();

      if (session === null) return refuse();

      if (!ownsTenant(session.user.id) && !memberOfTenant(session.user.id)) {
        return refuseCredential(
          deps.bearerGuard,
          jsonResponse({ error: "forbidden" }, 403),
        );
      }

      return jsonResponse(
        {
          cookie: issueDesktopSessionCookie(
            {
              userId: session.user.id,
              grant: { kind: "session", sessionId: session.session.id },
            },
            {
              key: deps.desktopKey,
              baseDomain: deps.baseDomain,
              name: deps.desktopCookieName,
            },
            deps.now(),
          ),
        },
        200,
      );
    }

    if (
      !ownsTenant(account.userId) &&
      !(
        account.grant.kind === "machine" &&
        verifiedMachineForTenant(account.userId)
      )
    ) {
      return refuseCredential(
        deps.bearerGuard,
        jsonResponse({ error: "forbidden" }, 403),
      );
    }

    return jsonResponse(
      {
        cookie: issueDesktopSessionCookie(
          account,
          {
            key: deps.desktopKey,
            baseDomain: deps.baseDomain,
            name: deps.desktopCookieName,
          },
          deps.now(),
        ),
      },
      200,
    );
  }

  if (request.method !== "POST") return methodNotAllowed("POST");
  const verified = verifyMachineCredential(deps.db, credential);

  if (
    verified === null ||
    isUserBlocked(deps.db, verified.userId) ||
    !(ownsTenant(verified.userId) || verifiedMachineForTenant(verified.userId))
  ) {
    return refuse();
  }

  const parsedBody = await readBoundedJson(
    request,
    TENANT_ACCOUNT_MAX_BODY_BYTES,
  );

  if (!parsedBody.ok) {
    return parsedBody.reason === "too-large"
      ? jsonResponse({ error: "payload_too_large" }, 413)
      : jsonResponse({ error: "invalid_request" }, 400);
  }

  const body = machineLabelBodySchema.safeParse(parsedBody.value);

  if (!body.success) return jsonResponse({ error: "invalid_request" }, 400);

  let label: string | null;

  try {
    label = assignMachineLabel(
      deps.db,
      verified.machineId,
      body.data.desiredName,
    );
  } catch (error) {
    if (error instanceof RelayLabelLimitError)
      return jsonResponse({ error: "label_limit" }, 409);

    if (error instanceof MachineLabelUnavailableError)
      return jsonResponse({ error: "label_unavailable" }, 409);
    throw error;
  }

  return label === null ? unauthorized() : jsonResponse({ label }, 200);
}
