import { readCliUsageConsent } from "./usage-consent.js";
import {
  ANALYTICS_CONSENT_HEADER,
  USER_ACTIVITY_HEADER,
  usageRequestEligible,
} from "@omnyo/domain/usage-telemetry";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  MACHINE_ACCESS_REQUEST_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import { loadCliConfig, loadCliServerHeaders } from "@omnyo/config/cli";
import {
  LOCAL_AUTH_TOKEN_HEADER,
  LOCAL_AUTH_TOKEN_PREFIX,
  deriveLocalCliAuthToken,
  readLocalAuthTokenSync,
} from "@omnyo/config/local-auth";
import { createNodeOmnyoSdk, type OmnyoSdk } from "@omnyo/sdk/node";
import { createNodeWebsocketFactory } from "@omnyo/sdk/node-websocket";
import { EnvHttpProxyAgent, type Dispatcher } from "undici";

type CliRequestInit = RequestInit & { dispatcher?: Dispatcher };

const CALLER_HEADER_ENV_NAMES = [
  [INBOX_CALLER_THREAD_HEADER, "OMNYO_THREAD_ID"],
  [INBOX_CALLER_AUTOMATION_HEADER, "OMNYO_AUTOMATION_ID"],
  [INBOX_CALLER_AUTOMATION_RUN_HEADER, "OMNYO_AUTOMATION_RUN_ID"],
] as const;

const PROXY_ENV_NAMES = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
];

let proxyDispatcher: Dispatcher | null | undefined;

export function proxyEnvironmentConfigured(): boolean {
  return PROXY_ENV_NAMES.some(
    (name) => (process.env[name]?.trim() ?? "") !== "",
  );
}

function environmentProxyDispatcher(): Dispatcher | null {
  if (proxyDispatcher === undefined) {
    proxyDispatcher = proxyEnvironmentConfigured()
      ? new EnvHttpProxyAgent()
      : null;
  }

  return proxyDispatcher;
}

function hasCaseInsensitiveHeader(
  headers: Record<string, string>,
  targetName: string,
): boolean {
  const targetLower = targetName.toLowerCase();

  return Object.keys(headers).some(
    (name) => name.toLowerCase() === targetLower,
  );
}

export function resolveCliServerAuthHeaders(
  targetUrl?: string,
): Record<string, string> {
  const headers: Record<string, string> = { ...loadCliServerHeaders() };

  for (const [name, value] of Object.entries(headers)) {
    if (
      name.toLowerCase() === LOCAL_AUTH_TOKEN_HEADER &&
      value.startsWith(LOCAL_AUTH_TOKEN_PREFIX)
    )
      headers[name] = deriveLocalCliAuthToken(value);
  }

  let resolvedUrl = targetUrl;

  if (resolvedUrl === undefined) {
    try {
      resolvedUrl = loadCliConfig().OMNYO_SERVER_URL;
    } catch {
      resolvedUrl = undefined;
    }
  }

  if (
    resolvedUrl !== undefined &&
    !hasCaseInsensitiveHeader(headers, LOCAL_AUTH_TOKEN_HEADER) &&
    !hasCaseInsensitiveHeader(headers, "authorization")
  ) {
    const token = readLocalAuthTokenSync({ serverUrl: resolvedUrl });

    if (token !== null) {
      headers[LOCAL_AUTH_TOKEN_HEADER] = deriveLocalCliAuthToken(token);
    }
  }

  return headers;
}

function dispatchCliFetch(
  input: RequestInfo | URL,
  init: CliRequestInit | undefined,
  authHeaders: Record<string, string>,
): Promise<Response> {
  let nextInit = init;

  if (Object.keys(authHeaders).length > 0) {
    const headers = new Headers(authHeaders);
    new Headers(init?.headers).forEach((value, name) => {
      headers.set(name, value);
    });
    nextInit = { ...init, headers };
  }

  const dispatcher = environmentProxyDispatcher();

  if (dispatcher === null || nextInit?.dispatcher !== undefined) {
    return fetch(input, nextInit);
  }

  const proxiedInit: CliRequestInit = { ...nextInit, dispatcher };

  return fetch(input, proxiedInit);
}

export function cliFetch(
  input: RequestInfo | URL,
  init?: CliRequestInit,
): Promise<Response> {
  const rawUrl = input instanceof Request ? input.url : String(input);

  const authHeaders = resolveCliServerAuthHeaders(
    rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? rawUrl
      : undefined,
  );

  return dispatchCliFetch(input, init, authHeaders);
}

function callerHeaders(): [string, string][] {
  return CALLER_HEADER_ENV_NAMES.flatMap(
    ([header, name]): [string, string][] => {
      const value = process.env[name]?.trim() ?? "";

      return value === "" ? [] : [[header, value]];
    },
  );
}

export function resolveCliCallerHeaders(
  baseUrl: string,
): Record<string, string> {
  const headers = new Headers(resolveCliServerAuthHeaders(baseUrl));

  for (const [name, value] of callerHeaders()) headers.set(name, value);

  return Object.fromEntries(headers);
}

function callerFetch(
  caller: readonly [string, string][],
  baseUrl: string,
  preResolvedAuthHeaders: Record<string, string>,
): typeof cliFetch {
  const baseOrigin = new URL(baseUrl).origin;

  return (input, init) => {
    const headers = new Headers(init?.headers);

    const target = new URL(
      input instanceof Request ? input.url : String(input),
      baseUrl,
    );

    if (
      target.origin === baseOrigin &&
      caller.some(([name]) => name === INBOX_CALLER_THREAD_HEADER)
    )
      headers.set(MACHINE_ACCESS_REQUEST_HEADER, "1");

    const eligible =
      target.origin === baseOrigin &&
      usageRequestEligible(
        target.pathname,
        init?.method ?? (input instanceof Request ? input.method : "GET"),
      );

    for (const [name, value] of caller) {
      if (
        (name === ANALYTICS_CONSENT_HEADER || name === USER_ACTIVITY_HEADER) &&
        !eligible
      )
        continue;
      headers.set(name, value);
    }

    const control =
      target.origin === baseOrigin &&
      target.pathname.startsWith("/api/v1/system/usage");

    const nextInit: CliRequestInit = {
      ...init,
      headers,
      ...(eligible || control ? { redirect: "error" } : {}),
    };

    if (target.origin === baseOrigin) {
      return dispatchCliFetch(input, nextInit, preResolvedAuthHeaders);
    }

    return cliFetch(input, nextInit);
  };
}

export function createCliOmnyoSdk(baseUrl: string): OmnyoSdk {
  const headers = callerHeaders();
  const consent = readCliUsageConsent(baseUrl);

  if (consent.active) headers.push([ANALYTICS_CONSENT_HEADER, consent.active]);

  if (
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.env.OMNYO_THREAD_ID &&
    !process.env.OMNYO_AUTOMATION_ID
  )
    headers.push([USER_ACTIVITY_HEADER, "1"]);

  const authHeaders = resolveCliServerAuthHeaders(baseUrl);

  const sdk = createNodeOmnyoSdk({
    baseUrl,
    fetch: callerFetch(headers, baseUrl, authHeaders),
    headers: authHeaders,
    websocket: createNodeWebsocketFactory({ headers: authHeaders }),
  });

  return {
    ...sdk,
    threads: {
      ...sdk.threads,
      send(args) {
        return sdk.threads.send({
          ...args,
          messageSource: args.messageSource ?? { kind: "script", label: "CLI" },
        });
      },
      queuedMessages: {
        ...sdk.threads.queuedMessages,
        create(args) {
          return sdk.threads.queuedMessages.create({
            ...args,
            messageSource: args.messageSource ?? {
              kind: "script",
              label: "CLI",
            },
          });
        },
      },
    },
  };
}
