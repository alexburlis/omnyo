import { z } from "zod";
import { listAccountServers } from "../account/servers.js";
import type { RelayDb } from "../db.js";
import { RelayLabelLimitError } from "../reserved-labels.js";
import { isUserBlocked } from "../user-blocks.js";
import {
  type DesktopSessionAccount,
  issueDesktopSessionCookie,
} from "./desktop-session.js";
import {
  MachineLabelUnavailableError,
  assignMachineLabel,
} from "./machine-label.js";
import { MACHINE_CREDENTIAL_HEADER } from "./protocol-headers.js";
import {
  labelOwnerUserId,
  verifyMachineCredential,
  verifyServerCredential,
} from "./resolve.js";
import { type RevocationDeps, revokeServerByCredential } from "./revocation.js";
import type { PurposeKey } from "./signed-token.js";

export const TENANT_ACCOUNT_ROUTES: ReadonlySet<string> = new Set([
  "/api/connect/servers",
  "/api/connect/disconnect",
  "/api/connect/desktop-session",
  "/api/connect/machine-label",
]);

export function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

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

async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; reason: "too-large" | "invalid-json" }
> {
  const declared = request.headers.get("content-length");

  if (declared !== null) {
    const length = Number(declared);

    if (Number.isFinite(length) && length > maxBytes) {
      await request.body?.cancel().catch(() => undefined);

      return { ok: false, reason: "too-large" };
    }
  }

  if (request.body === null) {
    return { ok: false, reason: "invalid-json" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    for (;;) {
      const next = await reader.read();

      if (next.done) break;
      bytesRead += next.value.byteLength;

      if (bytesRead > maxBytes) {
        await reader.cancel().catch(() => undefined);

        return { ok: false, reason: "too-large" };
      }

      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(bytesRead);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    };
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
}

export interface TenantAccountRouteDeps extends RevocationDeps {
  label: string;
  desktopKey: PurposeKey;
  baseDomain: string;
  desktopCookieName: string;
  bearerGuard: BearerFailureGuard;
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

  const refuse = (): Promise<Response> =>
    refuseCredential(deps.bearerGuard, unauthorized());

  const ownsTenant = (userId: string): boolean =>
    labelOwnerUserId(deps.db, deps.label) === userId;

  if (pathname === "/api/connect/servers") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const account = resolveBearerAccount(deps.db, credential);

    if (account === null || !ownsTenant(account.userId)) return refuse();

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

    if (account === null || !ownsTenant(account.userId)) return refuse();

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
    !ownsTenant(verified.userId)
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
