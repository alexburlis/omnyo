import { homedir } from "node:os";
import {
  deriveLocalSessionCookieValue,
  isLoopbackServerUrl,
  LOCAL_AUTH_COOKIE_NAME,
  readLocalAuthHeadersSync,
  readLocalAuthTokenSync,
} from "@omnyo/config/local-auth";
import { resolveProdDataDir } from "@omnyo/config/runtime";

export function resolveLocalAuthDataDirForServer(args: {
  builtinDataDir: string | null;
  builtinServerUrl: string;
  homeDir?: string;
  serverUrl: string;
}): string | null {
  if (!isLoopbackServerUrl(args.serverUrl)) {
    return args.builtinDataDir;
  }

  try {
    if (
      new URL(args.serverUrl).origin === new URL(args.builtinServerUrl).origin
    ) {
      return args.builtinDataDir;
    }
  } catch {
    return args.builtinDataDir;
  }

  return resolveProdDataDir({ homeDir: args.homeDir ?? homedir() });
}

export interface DesktopCookieStore {
  set(details: {
    url: string;
    name: string;
    value: string;
    path?: string;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
    expirationDate?: number;
  }): Promise<void>;
}

export function readDesktopLocalAuthHeaders(args: {
  dataDir?: string | null;
  serverUrl: string;
}): Record<string, string> {
  return readLocalAuthHeadersSync(args);
}

export function buildDesktopLocalFetch(args: {
  dataDir?: string | null;
  fetchImpl?: typeof fetch;
  serverUrl: string;
}): typeof fetch {
  const baseFetch = args.fetchImpl ?? globalThis.fetch;

  return (input, init) => {
    const authHeaders = readDesktopLocalAuthHeaders({
      dataDir: args.dataDir,
      serverUrl: args.serverUrl,
    });

    if (Object.keys(authHeaders).length === 0) {
      return baseFetch(input, init);
    }

    const headers = new Headers(init?.headers);

    for (const [name, value] of Object.entries(authHeaders)) {
      if (!headers.has(name)) {
        headers.set(name, value);
      }
    }

    return baseFetch(input, { ...init, headers });
  };
}

export async function installLocalServerSessionCookie(args: {
  cookies: DesktopCookieStore;
  dataDir?: string | null;
  serverUrl: string;
  windowUrl?: string;
}): Promise<boolean> {
  if (!isLoopbackServerUrl(args.serverUrl)) {
    return false;
  }

  const token = readLocalAuthTokenSync({
    ...(args.dataDir === undefined || args.dataDir === null
      ? {}
      : { dataDir: args.dataDir }),
    serverUrl: args.serverUrl,
  });

  if (token === null) {
    return false;
  }

  const value = deriveLocalSessionCookieValue(token);
  const expirationDate = Math.floor(Date.now() / 1000) + 31_536_000;

  const targetUrls = new Set<string>([args.serverUrl]);

  if (args.windowUrl !== undefined && isLoopbackServerUrl(args.windowUrl)) {
    targetUrls.add(args.windowUrl);
  }

  for (const target of targetUrls) {
    const parsed = new URL(target);

    await args.cookies.set({
      url: parsed.origin,
      name: LOCAL_AUTH_COOKIE_NAME,
      value,
      path: "/",
      httpOnly: true,
      secure: parsed.protocol === "https:",
      sameSite: "lax",
      expirationDate,
    });
  }

  return true;
}
