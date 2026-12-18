import { z } from "zod";
import { fetchDesktopSession, type DesktopSession } from "./desktop-session.js";
import { requestConnectJson } from "./http-json.js";
import {
  accountServersResponseSchema,
  type AccountServerWithUrl,
} from "./list-servers.js";
import { serverUrlForHandle } from "./urls.js";

export const MOBILE_SESSION_HEADER = "x-omnyo-connect-session";

export const MOBILE_AUTH_CALLBACK_URI = "omnyo://connect-auth/callback";

export const mobileAccountUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  email: z.string(),
  githubLogin: z.string().nullable(),
});

export const mobileAccountSessionSchema = z.object({
  sessionId: z.string().min(1),
  sessionToken: z.string().min(1),
  expiresAt: z.number().int().positive(),
  user: mobileAccountUserSchema,
});

export type MobileAccountUser = z.infer<typeof mobileAccountUserSchema>;

export type MobileAccountSession = z.infer<typeof mobileAccountSessionSchema>;

const signOutResponseSchema = z.object({
  ok: z.literal(true),
});

export type MobileSignInCallbackResult =
  | { ok: true; code: string }
  | { ok: false; reason: "invalid_url" | "state_mismatch" | "missing_code" };

export function buildMobileSignInUrl(args: {
  apexUrl: string;
  codeChallenge: string;
  state: string;
}): string {
  const url = new URL("/mobile/sign-in", args.apexUrl);
  url.searchParams.set("code_challenge", args.codeChallenge);
  url.searchParams.set("state", args.state);

  return url.toString();
}

export function parseMobileSignInCallback(
  rawUrl: string,
  expectedState: string,
): MobileSignInCallbackResult {
  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (
    parsed.protocol !== "omnyo:" ||
    parsed.hostname !== "connect-auth" ||
    parsed.pathname !== "/callback" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== ""
  ) {
    return { ok: false, reason: "invalid_url" };
  }

  const state = parsed.searchParams.get("state");

  if (state === null || state !== expectedState) {
    return { ok: false, reason: "state_mismatch" };
  }

  const code = parsed.searchParams.get("code")?.trim() ?? "";

  if (code.length === 0) {
    return { ok: false, reason: "missing_code" };
  }

  return { ok: true, code };
}

export async function exchangeMobileAuthCode(
  args: {
    apexUrl: string;
    code: string;
    codeVerifier: string;
    deviceName?: string;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MobileAccountSession> {
  return await requestConnectJson({
    auth: {
      serverUrl: new URL(args.apexUrl).origin,
      headers: {},
    },
    path: "/api/connect/mobile-auth/exchange",
    method: "POST",
    body: JSON.stringify({
      code: args.code,
      codeVerifier: args.codeVerifier,
      ...(args.deviceName === undefined ? {} : { deviceName: args.deviceName }),
    }),
    label: "Mobile sign-in",
    unauthorizedMessage: "Omnyo Connect sign-in was rejected or expired",
    schema: mobileAccountSessionSchema,
    fetchImpl,
  });
}

export async function signOutMobileAuthSession(
  args: { apexUrl: string; sessionToken: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  await requestConnectJson({
    auth: {
      serverUrl: new URL(args.apexUrl).origin,
      headers: { [MOBILE_SESSION_HEADER]: args.sessionToken },
    },
    path: "/api/connect/mobile-auth/sign-out",
    method: "POST",
    label: "Mobile sign-out",
    unauthorizedMessage: "Omnyo Connect sign-in is already inactive",
    schema: signOutResponseSchema,
    fetchImpl,
  });
}

export async function listAccountServersForSession(
  args: { apexUrl: string; sessionToken: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<AccountServerWithUrl[]> {
  const apexOrigin = new URL(args.apexUrl).origin;

  const { servers } = await requestConnectJson({
    auth: {
      serverUrl: apexOrigin,
      headers: { [MOBILE_SESSION_HEADER]: args.sessionToken },
    },
    path: "/api/connect/servers",
    label: "List servers",
    unauthorizedMessage: "Omnyo Connect sign-in is no longer valid",
    schema: accountServersResponseSchema,
    fetchImpl,
  });

  return servers.map((server) => ({
    ...server,
    url: serverUrlForHandle(apexOrigin, server.handle),
  }));
}

export async function fetchDesktopSessionWithAccountSession(
  args: { serverUrl: string; sessionToken: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DesktopSession> {
  return await fetchDesktopSession(
    {
      serverUrl: new URL(args.serverUrl).origin,
      headers: { [MOBILE_SESSION_HEADER]: args.sessionToken },
    },
    fetchImpl,
  );
}
