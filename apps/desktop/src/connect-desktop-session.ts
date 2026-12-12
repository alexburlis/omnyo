import { z } from "zod";
import { readDesktopLocalAuthHeaders } from "./local-server-auth.js";
import {
  ConnectListError,
  fetchAccountServerHandles,
  fetchDesktopSession,
  type ConnectCredential,
} from "@omnyo/connect-client";

export const BOT_ACCESS_COOKIE = "omnyo_bot_access";

const CONNECT_COOKIES = new Set([
  "__Secure-omnyo-connect.desktop_session",
  "omnyo-connect.desktop_session",
  "__Secure-bb-connect.desktop_session",
  "bb-connect.desktop_session",
]);

const rpcSuccessSchema = z.object({
  ok: z.literal(true),
  result: z.object({
    cookie: z.object({
      domain: z.string().min(1),
      expiresAt: z.number().int().positive(),
      name: z.string().min(1),
      value: z.string().min(1),
    }),
  }),
});

interface DesktopSessionCookie {
  domain: string;
  expiresAt: number;
  name: string;
  value: string;
}

interface DesktopCookie {
  domain?: string;
  name: string;
  value: string;
}

export interface DesktopCookieStore {
  get(filter: { name: string; url: string }): Promise<DesktopCookie[]>;
  set(details: {
    domain: string;
    expirationDate: number;
    httpOnly: boolean;
    name: string;
    path: string;
    sameSite: "lax";
    secure: boolean;
    url: string;
    value: string;
  }): Promise<void>;
}

type ConnectDesktopSessionFailureCode =
  | "cookie_install_failed"
  | "cookie_verification_failed"
  | "invalid_response"
  | "network"
  | "request_rejected"
  | "unauthorized";

export type ConnectDesktopSessionResult =
  | { expiresAt: number; ok: true }
  | {
      code: ConnectDesktopSessionFailureCode;
      detail: string;
      ok: false;
    };

type MintDesktopSessionCookieResult =
  | { cookie: DesktopSessionCookie; ok: true }
  | { code: ConnectDesktopSessionFailureCode; detail: string; ok: false };

type DesktopSessionCookieSource = () => Promise<MintDesktopSessionCookieResult>;

function failure(
  code: ConnectDesktopSessionFailureCode,
  detail: string,
): { code: ConnectDesktopSessionFailureCode; detail: string; ok: false } {
  return { code, detail, ok: false };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createLocalServerCookieSource(args: {
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  localServerUrl: string;
}): DesktopSessionCookieSource {
  return async () => {
    const fetchImpl = args.fetchImpl ?? globalThis.fetch;

    const authHeaders =
      args.headers ??
      (args.fetchImpl === undefined
        ? readDesktopLocalAuthHeaders({ serverUrl: args.localServerUrl })
        : {});

    const rpcUrl = new URL(
      "/api/v1/plugins/connect/rpc/createDesktopSession",
      args.localServerUrl,
    );

    let response: Response;

    try {
      response = await fetchImpl(rpcUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders,
        },
        body: "null",
      });
    } catch (error) {
      return failure("network", errorMessage(error));
    }

    if (!response.ok) {
      return failure("request_rejected", `HTTP ${response.status}`);
    }

    let body: unknown;

    try {
      body = await response.json();
    } catch (error) {
      return failure("invalid_response", errorMessage(error));
    }

    const parsed = rpcSuccessSchema.safeParse(body);

    if (!parsed.success) {
      return failure("invalid_response", "response did not match the contract");
    }

    return { cookie: parsed.data.result.cookie, ok: true };
  };
}

function mapConnectListError(
  error: unknown,
  options?: { unauthorizedDetail?: string; rejectHttpStatus?: boolean },
): { code: ConnectDesktopSessionFailureCode; detail: string; ok: false } {
  if (error instanceof ConnectListError) {
    if (error.code === "unauthorized") {
      return failure(
        "unauthorized",
        options?.unauthorizedDetail ?? error.message,
      );
    }

    if (options?.rejectHttpStatus && error.status !== undefined) {
      return failure("request_rejected", `HTTP ${error.status}`);
    }

    return failure(
      error.code === "not_paired" ? "invalid_response" : error.code,
      error.message,
    );
  }

  return failure("network", errorMessage(error));
}

export function createCredentialCookieSource(args: {
  credential: ConnectCredential;
  fetchImpl?: typeof fetch;
}): DesktopSessionCookieSource {
  return async () => {
    try {
      const session = await fetchDesktopSession(
        args.credential,
        args.fetchImpl ?? globalThis.fetch,
      );

      return { cookie: session.cookie, ok: true };
    } catch (error) {
      return mapConnectListError(error);
    }
  };
}

export function createAccountCookieSource(args: {
  accountCookie: { name: string; value: string };
  fetchImpl?: typeof fetch;
  remoteServerUrl: string;
  targetHandle: string;
}): DesktopSessionCookieSource {
  return async () => {
    const auth = {
      serverUrl: new URL(args.remoteServerUrl).origin,
      headers: {
        cookie: `${args.accountCookie.name}=${args.accountCookie.value}`,
      },
    };

    const fetchImpl = args.fetchImpl ?? globalThis.fetch;

    try {
      const handles = await fetchAccountServerHandles(auth, fetchImpl);

      if (!handles.includes(args.targetHandle)) {
        return failure(
          "unauthorized",
          "this account does not own the selected server",
        );
      }

      const session = await fetchDesktopSession(auth, fetchImpl);

      return { cookie: session.cookie, ok: true };
    } catch (error) {
      return mapConnectListError(error, {
        unauthorizedDetail: "Omnyo Connect sign-in is no longer valid",
        rejectHttpStatus: true,
      });
    }
  };
}

export async function installConnectDesktopSession(args: {
  cookieStore: DesktopCookieStore;
  mintCookie: DesktopSessionCookieSource;
  isCurrent?: () => boolean;
  remoteServerUrl: string;
}): Promise<ConnectDesktopSessionResult> {
  const minted = await args.mintCookie();

  if (!minted.ok) {
    return minted;
  }

  const { cookie } = minted;
  const remoteOrigin = new URL(args.remoteServerUrl).origin;

  if (!CONNECT_COOKIES.has(cookie.name)) {
    return failure("invalid_response", "Unexpected Connect session cookie");
  }

  if (args.isCurrent && !args.isCurrent()) {
    return failure("request_rejected", "The active server changed");
  }

  try {
    await args.cookieStore.set({
      domain: cookie.domain,
      expirationDate: cookie.expiresAt / 1000,
      httpOnly: true,
      name: cookie.name,
      path: "/",
      sameSite: "lax",
      secure: remoteOrigin.startsWith("https://"),
      url: remoteOrigin,
      value: cookie.value,
    });
  } catch (error) {
    return failure("cookie_install_failed", errorMessage(error));
  }

  let installedCookies: DesktopCookie[];

  try {
    installedCookies = await args.cookieStore.get({
      name: cookie.name,
      url: remoteOrigin,
    });
  } catch (error) {
    return failure("cookie_verification_failed", errorMessage(error));
  }

  const installed = installedCookies.some(
    (candidate) =>
      candidate.name === cookie.name && candidate.value === cookie.value,
  );

  if (!installed) {
    return failure(
      "cookie_verification_failed",
      "Electron did not retain the desktop session cookie",
    );
  }

  return { expiresAt: cookie.expiresAt, ok: true };
}

export async function leaveDesktopBotSession(args: {
  origin: string;
  cookies: Pick<DesktopCookieStore, "get"> & {
    remove(url: string, name: string): Promise<void>;
  };
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  warn: (message: string) => void;
}): Promise<void> {
  const { cookies, origin } = args;
  const sessions = await cookies.get({ name: BOT_ACCESS_COOKIE, url: origin });

  if (sessions.length === 0) return;

  try {
    const response = await args.fetch(`${origin}/api/v1/system/bot-access`, {
      method: "POST",
      credentials: "include",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
      headers: {
        "content-type": "application/json",
        origin,
        "x-omnyo-app-surface": "desktop",
      },
      body: JSON.stringify({ action: "logout" }),
    });

    if (!response.ok)
      args.warn("The previous server did not confirm bot sign-out.");
  } catch {
    args.warn("Could not reach the previous server to end bot access.");
  } finally {
    await cookies.remove(origin, BOT_ACCESS_COOKIE);
  }
}
