import { createHash, randomBytes } from "node:crypto";
import {
  createNodeOmnyoSdk,
  createRequestTimeoutFetch,
  type OmnyoSdk,
} from "@omnyo/sdk";
import type { ExperimentalPluginRpcCaller } from "@omnyo/plugin-sdk";

export const PLUGIN_RPC_CALLER_HEADER = "x-omnyo-plugin-caller";

const PLUGIN_RPC_REQUEST_TIMEOUT_MS = 5 * 60_000;

export interface PluginRpcCallerCredential {
  readonly token: string;
  revoke(): void;
}

export type PluginRpcCallerResolution =
  | {
      ok: true;
      caller: ExperimentalPluginRpcCaller;
      invokingThreadId?: string;
      launchingThreadId?: string;
    }
  | { ok: false };

export interface PluginRpcCallerRegistry {
  issue(pluginId: string): PluginRpcCallerCredential;
  resolve(token: string | undefined): PluginRpcCallerResolution;
}

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createPluginRpcCallerRegistry(): PluginRpcCallerRegistry {
  const callers = new Map<string, string>();

  return {
    issue(pluginId) {
      const token = randomBytes(32).toString("base64url");
      const key = tokenKey(token);
      callers.set(key, pluginId);

      return {
        token,
        revoke() {
          callers.delete(key);
        },
      };
    },
    resolve(token) {
      if (token === undefined) return { ok: true, caller: { kind: "client" } };
      const pluginId = callers.get(tokenKey(token));

      return pluginId === undefined
        ? { ok: false }
        : { ok: true, caller: { kind: "plugin", pluginId } };
    },
  };
}

import { LOCAL_AUTH_TOKEN_HEADER } from "@omnyo/config/local-auth";

export function createPluginRpcCallerSdk(args: {
  baseUrl: string;
  token: string;
  localAuthToken?: string;
  inProcessFetch?: typeof fetch;
}): OmnyoSdk {
  const timeoutFetch = createRequestTimeoutFetch({
    timeoutMs: PLUGIN_RPC_REQUEST_TIMEOUT_MS,
    ...(args.inProcessFetch === undefined
      ? {}
      : { fetch: args.inProcessFetch }),
  });

  return createNodeOmnyoSdk({
    baseUrl: args.baseUrl,
    ...(args.localAuthToken === undefined
      ? {}
      : { localAuthToken: args.localAuthToken }),
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set(PLUGIN_RPC_CALLER_HEADER, args.token);

      if (
        args.localAuthToken !== undefined &&
        !headers.has(LOCAL_AUTH_TOKEN_HEADER)
      ) {
        headers.set(LOCAL_AUTH_TOKEN_HEADER, args.localAuthToken);
      }

      return timeoutFetch(input, { ...init, headers });
    },
  });
}
