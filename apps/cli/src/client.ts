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
import {
  publicApiRoutes,
  type CreateProjectSourceRequest,
  type CreateTerminalRequest,
  type CreateThreadRequest,
  type SubmitRequest,
} from "@omnyo/server-contract";
import {
  Agent,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
  type Dispatcher,
  type RequestInfo as UndiciRequestInfo,
  type RequestInit as UndiciRequestInit,
  type Response as UndiciResponse,
} from "undici";

type CliRequestInit = RequestInit & { dispatcher?: Dispatcher };

const NATIVE_GLOBAL_FETCH_SYMBOL = Symbol.for("omnyo.cli.nativeGlobalFetch.v1");

const globalWithNativeFetch = globalThis as typeof globalThis & {
  [NATIVE_GLOBAL_FETCH_SYMBOL]?: typeof fetch;
};

const nativeGlobalFetch = (globalWithNativeFetch[NATIVE_GLOBAL_FETCH_SYMBOL] ??=
  globalThis.fetch);

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function toUndiciHeaders(
  base: HeadersInit | undefined,
  override?: HeadersInit,
): Array<[string, string]> {
  const headers = new Headers(base);

  if (override !== undefined) {
    new Headers(override).forEach((value, name) => {
      headers.set(name, value);
    });
  }

  return [...headers.entries()];
}

function toUndiciFetchArgs(
  input: RequestInfo | URL,
  init: CliRequestInit | undefined,
  dispatcher: Dispatcher,
): [UndiciRequestInfo, UndiciRequestInit] {
  if (!(input instanceof Request)) {
    const body = init?.body;
    const isStream = body instanceof ReadableStream;

    return [
      input,
      {
        ...(init as UndiciRequestInit | undefined),
        ...(init?.headers !== undefined
          ? { headers: toUndiciHeaders(init.headers) }
          : {}),
        ...(isStream ? { duplex: "half" } : {}),
        dispatcher,
      },
    ];
  }

  const body = init?.body !== undefined ? init.body : input.body;
  const needsDuplex = body instanceof ReadableStream;

  return [
    input.url,
    {
      method: init?.method ?? input.method,
      headers: toUndiciHeaders(input.headers, init?.headers),
      signal: init?.signal ?? input.signal,
      redirect: init?.redirect ?? input.redirect,
      ...(body !== null && body !== undefined
        ? {
            body: body as UndiciRequestInit["body"],
            ...(needsDuplex ? { duplex: "half" } : {}),
          }
        : {}),
      dispatcher,
    },
  ];
}

function toNativeResponse(response: UndiciResponse): Response {
  if (response instanceof Response) return response;

  const headers = new Headers();

  for (const [name, value] of response.headers.entries()) {
    headers.append(name, value);
  }

  return new Response(
    NULL_BODY_STATUSES.has(response.status)
      ? null
      : (response.body as BodyInit | null),
    {
      status: response.status,
      statusText: response.statusText,
      headers,
    },
  );
}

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

function proxyEnvironmentConfigured(): boolean {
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

const HUMAN_WAIT_HEADERS_TIMEOUT_MS = 65 * 60_000;

let humanWaitDispatcher: Dispatcher | undefined;

export function getHumanWaitDispatcher(): Dispatcher {
  // INVARIANT: Fetch can set a per-request timeout that overrides the agent defaults.
  humanWaitDispatcher ??= (environmentProxyDispatcher() ?? new Agent()).compose(
    (dispatch) => (options, handler) =>
      dispatch(
        { ...options, headersTimeout: HUMAN_WAIT_HEADERS_TIMEOUT_MS },
        handler,
      ),
  );

  return humanWaitDispatcher;
}

const { hosts, files, projects, terminals, threads } = publicApiRoutes;

const machineAccessRoutes = new Set(
  [
    hosts.housekeeping,
    hosts.rtkStatus,
    hosts.providerCliStatus,
    hosts.detectProviderClis,
    files.read,
    files.write,
    files.list,
    files.listPaths,
    files.mkdir,
    files.move,
    files.remove,
  ].map(({ method, path }) => method.toUpperCase() + " " + path),
);

function canWaitForMachineAccess(
  method: string,
  path: string,
  body: RequestInit["body"],
): boolean {
  if (method === "POST" && typeof body === "string") {
    if (
      path.replace(/^\/projects\/[^/]+\//, "/projects/:id/") ===
      projects.createSource.path
    )
      return (
        (JSON.parse(body) as CreateProjectSourceRequest).type === "local_path"
      );

    if (path === terminals.create.path) {
      const { target, start } = JSON.parse(body) as CreateTerminalRequest;

      return (
        target.kind !== "thread" &&
        (start?.mode === "argv" || start?.mode === "command")
      );
    }

    if (path === threads.create.path)
      return !!(JSON.parse(body) as CreateThreadRequest).parentThreadId;

    if (path === threads.submit.path) {
      const { action } = JSON.parse(body) as SubmitRequest;

      return action.kind === "new-thread" && !!action.thread.parentThreadId;
    }
  }

  return machineAccessRoutes.has(
    method + " " + path.replace(/^\/hosts\/[^/]+\//, "/hosts/:id/"),
  );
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

  const effectiveDispatcher =
    nextInit?.dispatcher ?? environmentProxyDispatcher() ?? undefined;

  if (
    effectiveDispatcher === undefined ||
    globalThis.fetch !== nativeGlobalFetch
  ) {
    const finalInit =
      effectiveDispatcher !== undefined && nextInit?.dispatcher === undefined
        ? { ...nextInit, dispatcher: effectiveDispatcher }
        : nextInit;

    return fetch(input, finalInit);
  }

  const [undiciInput, undiciInit] = toUndiciFetchArgs(
    input,
    nextInit,
    effectiveDispatcher,
  );

  return undiciFetch(undiciInput, undiciInit).then(toNativeResponse);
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
  requestAccess: boolean,
): typeof cliFetch {
  const baseOrigin = new URL(baseUrl).origin;
  const apiPath = new URL(baseUrl + "/api/v1").pathname;

  const threadCaller = caller.some(
    ([name]) => name === INBOX_CALLER_THREAD_HEADER,
  );

  const automatic = caller.some(
    ([name]) =>
      name === INBOX_CALLER_AUTOMATION_HEADER ||
      name === INBOX_CALLER_AUTOMATION_RUN_HEADER,
  );

  return (input, init) => {
    const headers = new Headers(init?.headers);

    const target = new URL(
      input instanceof Request ? input.url : String(input),
      baseUrl,
    );

    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();

    const machineAccess =
      requestAccess && target.origin === baseOrigin && threadCaller;

    if (machineAccess) headers.set(MACHINE_ACCESS_REQUEST_HEADER, "1");
    else if (!requestAccess) headers.delete(MACHINE_ACCESS_REQUEST_HEADER);

    const eligible =
      target.origin === baseOrigin &&
      usageRequestEligible(target.pathname, method);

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

    if (
      machineAccess &&
      !automatic &&
      target.pathname.startsWith(apiPath + "/") &&
      canWaitForMachineAccess(
        method,
        target.pathname.slice(apiPath.length),
        init?.body,
      )
    )
      nextInit.dispatcher ??= getHumanWaitDispatcher();

    if (target.origin === baseOrigin) {
      return dispatchCliFetch(input, nextInit, preResolvedAuthHeaders);
    }

    return cliFetch(input, nextInit);
  };
}

export function createCliOmnyoSdk(
  baseUrl: string,
  { requestAccess = true }: { requestAccess?: boolean } = {},
): OmnyoSdk {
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

  if (!requestAccess) {
    for (const name of Object.keys(authHeaders)) {
      if (name.toLowerCase() === MACHINE_ACCESS_REQUEST_HEADER)
        delete authHeaders[name];
    }
  }

  const sdk = createNodeOmnyoSdk({
    baseUrl,
    fetch: callerFetch(headers, baseUrl, authHeaders, requestAccess),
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
