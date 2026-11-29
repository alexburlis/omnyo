import type {
  SystemExecutionOptionsQuery,
  SystemExecutionOptionsResponse,
} from "@omnyo/server-contract";
import type { SdkResponseLike } from "../response.js";
import type { OmnyoSdkTransport } from "../transport.js";

export interface CreateSdkAreaArgs {
  transport: OmnyoSdkTransport;
}

type SignalRequestOptions = { init: { signal: AbortSignal } };

export function signalRequestArgs(
  signal: AbortSignal | undefined,
): [] | [SignalRequestOptions] {
  return signal === undefined ? [] : [{ init: { signal } }];
}

export function threadParam(input: { threadId: string }): {
  param: { id: string };
} {
  return { param: { id: input.threadId } };
}

export function pickDefined<
  T extends object,
  const K extends readonly (keyof T)[],
>(source: T | undefined, keys: K): Pick<T, K[number]> {
  const result = {} as Pick<T, K[number]>;

  if (source === undefined) return result;

  for (const key of keys) {
    if (source[key] !== undefined) {
      result[key] = source[key];
    }
  }

  return result;
}

export function omitUndefined<T extends Record<string, unknown>>(
  source: T,
): { [K in keyof T]: T[K] } {
  const result = {} as { [K in keyof T]: T[K] };

  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) {
      Reflect.set(result, key, value);
    }
  }

  return result;
}

export async function readOk<TResponse extends SdkResponseLike>(
  transport: OmnyoSdkTransport,
  responsePromise: Promise<TResponse>,
): Promise<{ ok: true }> {
  await transport.readVoid(responsePromise);

  return { ok: true };
}

export async function readExecutionOptions(
  transport: OmnyoSdkTransport,
  input: SystemExecutionOptionsQuery & { signal?: AbortSignal },
): Promise<SystemExecutionOptionsResponse> {
  const response = await transport.readJson(
    transport.api.v1.system["execution-options"].$get(
      {
        query: {
          environmentId: input.environmentId,
          hostId: input.hostId,
          providerId: input.providerId,
          selectedModel: input.selectedModel,
          claudeProfileId: input.claudeProfileId,
        },
      },
      ...signalRequestArgs(input.signal),
    ),
  );

  return { ...response, modelNotice: response.modelNotice ?? null };
}
