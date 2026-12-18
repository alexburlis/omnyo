import type { DesktopSession } from "@omnyo/connect-client";
import type { CookieManagerStatic } from "@react-native-cookies/cookies";
import { postBotAccess } from "../sdk/bot-access";

export interface SessionCookieSpec {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: string;
}

export interface CookieStoreLike {
  set(
    url: string,
    cookie: SessionCookieSpec,
    useWebKit: boolean,
  ): Promise<unknown>;
  clearGateCookie?(serverUrl: string): Promise<void>;
}

function cookieDomainMatches(domain: string, host: string): boolean {
  const bare = domain.replace(/^\./u, "").toLowerCase();

  return host === bare || host.endsWith(`.${bare}`);
}

export function sessionCookieSpec(
  session: DesktopSession,
  serverUrl: string,
): SessionCookieSpec {
  const { cookie } = session;
  const url = new URL(serverUrl);

  if (!cookieDomainMatches(cookie.domain, url.hostname)) {
    throw new Error(
      `Desktop-session cookie domain ${cookie.domain} does not match ${url.hostname}`,
    );
  }

  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: "/",
    secure: url.protocol === "https:",
    httpOnly: true,
    expires: new Date(cookie.expiresAt).toISOString().replace(/Z$/u, "+00:00"),
  };
}

export async function installSessionCookie(
  cookieStore: CookieStoreLike,
  serverUrl: string,
  session: DesktopSession,
  options?: { clearGateCookie?: boolean },
): Promise<void> {
  const spec = sessionCookieSpec(session, serverUrl);
  await Promise.all([
    cookieStore.set(serverUrl, spec, false),
    cookieStore.set(serverUrl, spec, true),
    options?.clearGateCookie
      ? cookieStore.clearGateCookie?.(serverUrl)
      : undefined,
  ]);
}

const BOT_COOKIE = "omnyo_bot_access";

export async function endBotAccess(
  store: Pick<CookieManagerStatic, "get" | "clearByName" | "setFromResponse">,
  serverUrl: string,
  separateWebKitStore: boolean,
  baseFetch: typeof fetch,
): Promise<"signed-out" | "local-only"> {
  const stores = separateWebKitStore ? [true, false] : [false];

  const hasCookie = async () => {
    const matches = await Promise.all(
      stores.map(async (webKit) => {
        const cookies = await store.get(serverUrl, webKit);

        return Object.hasOwn(cookies, BOT_COOKIE);
      }),
    );

    return matches.some(Boolean);
  };

  if (!(await hasCookie())) return "signed-out";

  let signedOut: boolean;

  try {
    const state = await postBotAccess(baseFetch, serverUrl, "logout");
    signedOut = state?.status === "idle" && state.current === null;
  } catch {
    signedOut = false;
  }

  if (separateWebKitStore) {
    await store.clearByName(serverUrl, BOT_COOKIE, true);
    await store.clearByName(serverUrl, BOT_COOKIE, false);
  } else {
    await store.setFromResponse(
      serverUrl,
      `${BOT_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`,
    );
  }

  if (await hasCookie()) {
    throw new Error("Could not clear bot access on this device.");
  }

  return signedOut ? "signed-out" : "local-only";
}
