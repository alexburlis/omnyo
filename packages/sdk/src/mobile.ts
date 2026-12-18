import { jsonValueSchema, type JsonValue } from "@omnyo/domain/json-value";
import {
  botAccessStateSchema,
  type BotAccessState,
} from "@omnyo/server-contract/api/bot-access";
import type { SystemConfigResponse } from "@omnyo/server-contract/api/system";
import { z } from "zod";
import { realtimeUrlForServer } from "./realtime-url.js";
import {
  OmnyoHttpError,
  OmnyoRequestTimeoutError,
  readJsonResponse,
  type OmnyoHttpErrorArgs,
} from "./response.js";

export interface CreateMobileBrowserSdkArgs {
  baseUrl?: string;
  fetch?: typeof fetch;
}

export interface MobilePluginRpcArgs<TOutput> {
  pluginId: string;
  method: string;
  input?: JsonValue;
  outputSchema: { parse(value: unknown): TOutput };
  signal?: AbortSignal;
}

export interface MobileBrowserSdk {
  system: {
    config(args?: { signal?: AbortSignal }): Promise<SystemConfigResponse>;
  };
  plugins: {
    callRpc<TOutput>(args: MobilePluginRpcArgs<TOutput>): Promise<TOutput>;
  };
}

const rpcEnvelopeSchema = z.object({
  ok: z.literal(true),
  result: jsonValueSchema,
});

function stripTrailingSlashes(value: string): string {
  let end = value.length;

  while (end > 0 && value[end - 1] === "/") {
    end -= 1;
  }

  return end === value.length ? value : value.slice(0, end);
}

/** Narrow browser-compatible SDK entrypoint for `@omnyo/mobile` without full desktop/plugin-guide coupling. */
export function createMobileBrowserSdk(
  args: CreateMobileBrowserSdkArgs = {},
): MobileBrowserSdk {
  const baseUrl = stripTrailingSlashes(args.baseUrl ?? "");
  const fetchImpl = args.fetch ?? fetch;

  return {
    system: {
      async config(input) {
        return readJsonResponse(
          fetchImpl(
            `${baseUrl}/api/v1/system/config`,
            input?.signal ? { signal: input.signal } : undefined,
          ),
        ) as Promise<SystemConfigResponse>;
      },
    },
    plugins: {
      async callRpc<TOutput>(
        input: MobilePluginRpcArgs<TOutput>,
      ): Promise<TOutput> {
        const pluginId = z.string().min(1).parse(input.pluginId);
        const path = `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(input.method)}`;

        const parsed = rpcEnvelopeSchema.parse(
          await readJsonResponse(
            fetchImpl(`${baseUrl}${path}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input.input ?? null),
              signal: input.signal,
            }),
          ),
        );

        return input.outputSchema.parse(parsed.result);
      },
    },
  };
}

export {
  botAccessStateSchema,
  OmnyoHttpError,
  OmnyoRequestTimeoutError,
  realtimeUrlForServer,
};

export type { BotAccessState, OmnyoHttpErrorArgs };
