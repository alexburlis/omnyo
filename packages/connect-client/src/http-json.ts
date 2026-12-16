import type { ZodType } from "zod";
import type { ConnectCredential } from "./credential.js";
import { ConnectListError } from "./errors.js";

export type ConnectRequestAuth =
  | ConnectCredential
  | { serverUrl: string; headers: Record<string, string> };

function resolveRequestHeaders(
  auth: ConnectRequestAuth,
): Record<string, string> {
  return "credential" in auth
    ? { "x-omnyo-connect-machine": auth.credential }
    : auth.headers;
}

/**
 * Fetches JSON from a Connect gate or account endpoint and validates the payload.
 */
export async function requestConnectJson<T>(args: {
  auth: ConnectRequestAuth;
  path: string;
  method?: "POST";
  body?: string;
  label: string;
  unauthorizedMessage?: string;
  schema: ZodType<T>;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch;
  const url = `${args.auth.serverUrl.replace(/\/$/, "")}${args.path}`;

  const headers: Record<string, string> = {
    ...(args.body !== undefined ? { "content-type": "application/json" } : {}),
    ...resolveRequestHeaders(args.auth),
  };

  const init: RequestInit = {
    ...(args.method ? { method: args.method } : {}),
    ...(args.body !== undefined ? { body: args.body } : {}),
    headers,
    redirect: "error",
  };

  let response: Response;

  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConnectListError("network", message);
  }

  if (response.status === 401 || response.status === 403) {
    throw new ConnectListError(
      "unauthorized",
      args.unauthorizedMessage ??
        `${args.label} failed (${response.status}): not authorized`,
      response.status,
    );
  }

  if (!response.ok) {
    throw new ConnectListError(
      "network",
      `${args.label} failed (${response.status})`,
      response.status,
    );
  }

  let raw: unknown;

  try {
    raw = await response.json();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ConnectListError(
      "invalid_response",
      `${args.label} returned non-JSON: ${message}`,
    );
  }

  const parsed = args.schema.safeParse(raw);

  if (!parsed.success) {
    throw new ConnectListError(
      "invalid_response",
      `${args.label} response failed schema validation`,
    );
  }

  return parsed.data;
}
