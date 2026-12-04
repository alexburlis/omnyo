import { loadCliConfig, type CliConfig } from "@omnyo/config/cli";
import {
  LOCAL_AUTH_TOKEN_HEADER,
  readLocalAuthTokenSync,
} from "@omnyo/config/local-auth";
import {
  createHostDaemonLocalClient,
  DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST,
} from "@omnyo/host-daemon-contract";
import { createGuideArea } from "./areas/guide.js";
import { createOmnyoSdk, type OmnyoSdk, type OmnyoSdkAreas } from "./core.js";
import { createNodeWebsocketFactory } from "./node-websocket.js";
import {
  createRequestTimeoutFetch,
  DEFAULT_CORE_REQUEST_TIMEOUT_MS,
  type FetchImplementation,
} from "./response.js";
import { createHttpTransport } from "./transport-http.js";
import type {
  OmnyoRealtimeSocketFactory,
  OmnyoSdkContext,
  OmnyoSdkTransport,
} from "./transport.js";

export interface CreateNodeTransportArgs {
  baseUrl?: string;
  cliConfig?: CliConfig;
  fetch?: FetchImplementation;
  headers?: Record<string, string>;
  localAuthToken?: string;
  realtimeUrl?: string;
  timeoutMs?: number;
  websocket?: OmnyoRealtimeSocketFactory;
}

export interface CreateNodeOmnyoSdkArgs extends CreateNodeTransportArgs {
  context?: OmnyoSdkContext;
}

export interface FetchLocalHostIdArgs {
  cliConfig?: CliConfig;
  hostDaemonUrl?: string;
}

function resolveCliConfig(cliConfig?: CliConfig): CliConfig {
  return cliConfig ?? loadCliConfig();
}

function resolveHostDaemonUrl(cliConfig?: CliConfig): string {
  const config = resolveCliConfig(cliConfig);

  return `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${config.OMNYO_HOST_DAEMON_PORT}`;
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

function resolveNodeAuthHeaders(
  baseUrl: string,
  args: CreateNodeTransportArgs,
): Record<string, string> {
  const resolved: Record<string, string> = { ...args.headers };

  if (
    args.localAuthToken !== undefined &&
    !hasCaseInsensitiveHeader(resolved, LOCAL_AUTH_TOKEN_HEADER)
  ) {
    resolved[LOCAL_AUTH_TOKEN_HEADER] = args.localAuthToken;

    return resolved;
  }

  if (
    !hasCaseInsensitiveHeader(resolved, LOCAL_AUTH_TOKEN_HEADER) &&
    !hasCaseInsensitiveHeader(resolved, "authorization")
  ) {
    const token = readLocalAuthTokenSync({ serverUrl: baseUrl });

    if (token !== null) {
      resolved[LOCAL_AUTH_TOKEN_HEADER] = token;
    }
  }

  return resolved;
}

export function createNodeTransport(
  args: CreateNodeTransportArgs = {},
): OmnyoSdkTransport {
  const baseUrl =
    args.baseUrl ?? resolveCliConfig(args.cliConfig).OMNYO_SERVER_URL;

  const authHeaders = resolveNodeAuthHeaders(baseUrl, args);

  const baseFetch =
    args.fetch ??
    createRequestTimeoutFetch({
      timeoutMs: args.timeoutMs ?? DEFAULT_CORE_REQUEST_TIMEOUT_MS,
    });

  const wrappedFetch: FetchImplementation =
    Object.keys(authHeaders).length === 0
      ? baseFetch
      : (input, init) => {
          const merged = new Headers(init?.headers);

          for (const [name, value] of Object.entries(authHeaders)) {
            if (!merged.has(name)) {
              merged.set(name, value);
            }
          }

          return baseFetch(input, { ...init, headers: merged });
        };

  return createHttpTransport({
    baseUrl,
    fetch: wrappedFetch,
    realtimeUrl: args.realtimeUrl,
    runtime: "node",
    websocket:
      args.websocket ?? createNodeWebsocketFactory({ headers: authHeaders }),
  });
}

export function createNodeOmnyoSdk(
  args: CreateNodeOmnyoSdkArgs = {},
): OmnyoSdk {
  return createOmnyoSdk({
    context: args.context,
    guide: createGuideArea(),
    transport: createNodeTransport(args),
  });
}

export async function fetchLocalHostId(
  args: FetchLocalHostIdArgs = {},
): Promise<string | null> {
  try {
    const client = createHostDaemonLocalClient(
      args.hostDaemonUrl ?? resolveHostDaemonUrl(args.cliConfig),
    );

    const response = await client.status.$get();

    if (!response.ok) {
      return null;
    }

    const body = await response.json();

    return body.hostId;
  } catch {
    return null;
  }
}

export {
  createOmnyoSdk,
  createHttpTransport,
  createRequestTimeoutFetch,
  DEFAULT_CORE_REQUEST_TIMEOUT_MS,
};

export { OmnyoHttpError, OmnyoRequestTimeoutError } from "./response.js";

export {
  pluginMutationResponseSchema,
  type PluginMutationResponse,
} from "./areas/plugins.js";

export {
  requestCompatiblePluginSettings,
  type CompatiblePluginSettingsResult,
} from "./areas/plugin-settings.js";

export { createBuiltinPlanCommandTextInput } from "./core.js";

export { createGuideArea } from "./areas/guide.js";

export {
  DEFAULT_THREAD_WAIT_TIMEOUT_MS,
  ThreadWaitTimeoutError,
  ThreadWaitUnreachableError,
} from "./areas/threads.js";

export type {
  OmnyoSdk,
  OmnyoSdkAreas,
  OmnyoSdkContext,
  OmnyoSdkTransport,
  FetchImplementation,
};

export type * from "./areas/skills.js";

export type {
  OmnyoRealtimeSocket,
  OmnyoRealtimeSocketFactory,
  OmnyoRealtimeSocketMessageEvent,
} from "./transport.js";

export type { OmnyoHttpErrorArgs } from "./response.js";

export type * from "./public-types.js";
