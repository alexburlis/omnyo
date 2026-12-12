import { z } from "zod";
import { sanitizeErrorMessage } from "../describe-error";
import { MOBILE_APP_SURFACE_HEADER } from "../sdk/app-surface";
import { isLoopbackHost } from "./direct-url";

export type ProbeStage = "health" | "config";

export type ProbeServerResult =
  | {
      ok: true;
      serverUrl: string;
      advertisedServerUrl: string | null;
    }
  | { ok: false; serverUrl: string; stage: ProbeStage; error: string };

const probeConfigSchema = z.object({
  serverUrl: z.string(),
  primaryHostId: z.string().nullable(),
});

const healthSchema = z.object({ ok: z.literal(true) });

export type ProbeFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers?: Pick<Headers, "get">;
  json(): Promise<unknown>;
}>;

const DEFAULT_PROBE_TIMEOUT_MS = 8000;

function describeError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return "Timed out";
    }

    return sanitizeErrorMessage(error.message);
  }

  return sanitizeErrorMessage(String(error));
}

async function getJson(
  fetchImpl: ProbeFetch,
  url: string,
  timeoutMs: number,
  extraHeaders?: Record<string, string>,
): Promise<
  | { ok: true; body: unknown }
  | { ok: false; error: string; localLogin?: boolean }
> {
  try {
    const response = await fetchImpl(url, {
      headers: {
        ...extraHeaders,
        [MOBILE_APP_SURFACE_HEADER.name]: MOBILE_APP_SURFACE_HEADER.value,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const localLogin =
        response.status === 401 &&
        response.headers?.get("x-omnyo-gate-reauth") !== "1" &&
        z
          .object({ code: z.literal("local_auth_required") })
          .safeParse(await response.json().catch(() => null)).success;

      return { ok: false, error: `HTTP ${response.status}`, localLogin };
    }

    try {
      return { ok: true, body: await response.json() };
    } catch {
      return { ok: false, error: "Response was not JSON" };
    }
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

async function probeStep<T>(
  fetchImpl: ProbeFetch,
  base: string,
  path: string,
  stage: ProbeStage,
  schema: z.ZodType<T>,
  invalidMessage: string,
  extraHeaders?: Record<string, string>,
): Promise<
  | { ok: true; data: T }
  | {
      ok: false;
      serverUrl: string;
      stage: ProbeStage;
      error: string;
      localLogin?: true;
    }
> {
  const response = await getJson(
    fetchImpl,
    `${base}${path}`,
    DEFAULT_PROBE_TIMEOUT_MS,
    extraHeaders,
  );

  if (!response.ok) {
    return {
      ok: false,
      serverUrl: base,
      stage,
      error: response.error,
      ...(response.localLogin ? { localLogin: true } : {}),
    };
  }

  const parsed = schema.safeParse(response.body);

  if (!parsed.success) {
    return { ok: false, serverUrl: base, stage, error: invalidMessage };
  }

  return { ok: true, data: parsed.data };
}

export async function probeServer(
  serverUrl: string,
  fetchImpl: ProbeFetch,
  options?: { localAuthToken?: string },
): Promise<ProbeServerResult> {
  const base = serverUrl.replace(/\/+$/u, "");

  const extraHeaders = options?.localAuthToken
    ? { "x-omnyo-local-token": options.localAuthToken }
    : undefined;

  const health = await probeStep(
    fetchImpl,
    base,
    "/health",
    "health",
    healthSchema,
    "Not an Omnyo server (unexpected /health response)",
    extraHeaders,
  );

  if (!health.ok) return health;

  const config = await probeStep(
    fetchImpl,
    base,
    "/api/v1/system/config",
    "config",
    probeConfigSchema,
    "Not an Omnyo server (unexpected /system/config response)",
    extraHeaders,
  );

  if (!config.ok) {
    if (config.localLogin && extraHeaders === undefined) {
      return { ok: true, serverUrl: base, advertisedServerUrl: null };
    }

    return config;
  }

  return {
    ok: true,
    serverUrl: base,
    advertisedServerUrl: advertisedServerUrl(base, config.data.serverUrl),
  };
}

function advertisedServerUrl(entered: string, reported: string): string | null {
  let reportedUrl: URL;

  try {
    reportedUrl = new URL(reported);
  } catch {
    return null;
  }

  if (isLoopbackHost(reportedUrl.hostname)) return null;
  const normalized = reported.replace(/\/+$/u, "");

  return normalized === entered ? null : normalized;
}
