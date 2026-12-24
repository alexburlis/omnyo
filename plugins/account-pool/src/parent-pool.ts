import { z } from "zod";
import { readPoolRunIdentity } from "./store.js";
import type { PoolProvider } from "./contracts.js";
import {
  poolAvailabilitySchema,
  UNAVAILABLE_POOL,
  type PoolAvailability,
} from "./contracts.js";

export const PARENT_URL_ENV = "OMNYO_ACCOUNT_POOL_PARENT_URL";

export const PARENT_TOKEN_ENV = "OMNYO_ACCOUNT_POOL_PARENT_TOKEN";

export const AVAILABILITY_PATH = "/availability";

export const CLAUDE_API_KEY_PROXY_PREFIX = "/claude-api-key";

export const CLAUDE_API_KEY_PROXY_HEADER = "x-omnyo-claude-api-key-proxy";

export const HUB_TOKEN_HEADER = "x-omnyo-account-pool-token";

export const POOL_ACTOR_HEADER = "x-omnyo-pool-actor-id";

export const POOL_THREAD_HEADER = "x-omnyo-pool-thread-id";

export type PoolRequestAttribution =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "bound"; actorUserId: string; sessionId: string };

export function readPoolRequestAttribution(
  headers: Headers,
): PoolRequestAttribution {
  let attribution: PoolRequestAttribution = { kind: "none" };

  for (const [actorHeader, threadHeader, transportPresent] of [
    [
      "x-omnyo-run-principal-id",
      "x-omnyo-caller-thread-id",
      headers.has("x-omnyo-run-id"),
    ],
    [POOL_ACTOR_HEADER, POOL_THREAD_HEADER, false],
  ] as const) {
    if (
      !transportPresent &&
      !headers.has(actorHeader) &&
      !headers.has(threadHeader)
    )
      continue;
    const actorUserId = headers.get(actorHeader);
    const sessionId = headers.get(threadHeader);

    if (
      !actorUserId ||
      !sessionId ||
      (attribution.kind === "bound" &&
        (attribution.actorUserId !== actorUserId ||
          attribution.sessionId !== sessionId))
    )
      return { kind: "invalid" };
    attribution = { kind: "bound", actorUserId, sessionId };
  }

  return attribution;
}

export function readHubHeaderV1(
  headers: Headers,
): { kind: "absent" } | { kind: "credential"; token: string } {
  const selected = headers.get(HUB_TOKEN_HEADER);

  return selected === null
    ? { kind: "absent" }
    : { kind: "credential", token: selected };
}

const DEFAULT_AVAILABILITY_TTL_MS = 30_000;

const AVAILABILITY_TIMEOUT_MS = 5_000;

const FAILED_READ_RETRY_MS = 5_000;

const LAST_GOOD_GRACE_MS = 60_000;

const parentUrlSchema = z.string().refine((value) => {
  try {
    const protocol = new URL(value).protocol;

    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}, "Must be an HTTP or HTTPS URL.");

const parentTokenSchema = z
  .string()
  .refine(
    (value) =>
      /^[A-Za-z0-9_-]{43}$/u.test(value) || readPoolRunIdentity(value) !== null,
  );

export interface ParentPool {
  baseUrl: string;
  token: string;
}

export function parentAllowsActor(
  parent: ParentPool,
  actorUserId: string,
  provider: PoolProvider,
  sessionId?: string,
): boolean {
  const identity = readPoolRunIdentity(parent.token);

  return (
    identity !== null &&
    identity.actorUserId === actorUserId &&
    identity.provider === provider &&
    (sessionId === undefined || identity.sessionId === sessionId)
  );
}

export function readParentPool(
  env: NodeJS.ProcessEnv = process.env,
): ParentPool | null {
  const values = { url: env[PARENT_URL_ENV], token: env[PARENT_TOKEN_ENV] };
  const url = parentUrlSchema.safeParse(values.url);
  const token = parentTokenSchema.safeParse(values.token);

  if (values.url === undefined && values.token === undefined) return null;

  if (!url.success || !token.success)
    throw new Error("Invalid parent pool environment");

  return {
    baseUrl: url.data.replace(/\/+$/u, ""),
    token: token.data,
  };
}

export function parentRequestHeaders(inbound: Headers, token: string): Headers {
  const attribution = readPoolRequestAttribution(inbound);
  const identity = readPoolRunIdentity(token);

  if (
    attribution.kind === "invalid" ||
    (attribution.kind === "bound" &&
      (identity === null ||
        identity.sessionId === null ||
        identity.actorUserId !== attribution.actorUserId ||
        identity.sessionId !== attribution.sessionId))
  )
    throw new Error("The parent pool cannot preserve request attribution.");
  const headers = new Headers();

  for (const [name, value] of inbound) {
    if (PARENT_REQUEST_HEADERS.has(name.toLowerCase()))
      headers.append(name, value);
  }

  headers.set(HUB_TOKEN_HEADER, token);

  if (identity !== null && identity.sessionId !== null) {
    headers.set(POOL_ACTOR_HEADER, identity.actorUserId);
    headers.set(POOL_THREAD_HEADER, identity.sessionId);
  }

  return headers;
}

const PARENT_REQUEST_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "content-type",
  "content-encoding",
  "user-agent",
  "anthropic-version",
  "anthropic-beta",
  "openai-beta",
  "originator",
  "session-id",
  "session_id",
  "thread-id",
  "x-app",
  "x-request-id",
  "x-codex-parent-thread-id",
  "x-codex-turn-metadata",
  "x-openai-internal-codex-responses-lite",
  "x-stainless-arch",
  "x-stainless-lang",
  "x-stainless-os",
  "x-stainless-package-version",
  "x-stainless-runtime",
  "x-stainless-runtime-version",
  "x-stainless-retry-count",
  "x-stainless-timeout",
]);

interface ParentAvailabilityOptions {
  parent: ParentPool;
  fetch: typeof fetch;
  now: () => number;
  ttlMs?: number;
  onError?: (error: unknown) => void;
}

export class ParentAvailability {
  private cached: { value: PoolAvailability; expiresAt: number } | null = null;
  private lastGood: PoolAvailability | null = null;
  private failingSince: number | null = null;

  constructor(private readonly options: ParentAvailabilityOptions) {}

  async get(): Promise<PoolAvailability> {
    const cached = this.cached;

    if (cached !== null && cached.expiresAt > this.options.now()) {
      return cached.value;
    }

    const loaded = await this.load();
    const now = this.options.now();
    const ttlMs = this.options.ttlMs ?? DEFAULT_AVAILABILITY_TTL_MS;

    if (loaded !== null) {
      this.lastGood = loaded;
      this.failingSince = null;
      this.cached = { value: loaded, expiresAt: now + ttlMs };

      return loaded;
    }

    this.failingSince ??= now;

    if (now - this.failingSince >= LAST_GOOD_GRACE_MS) {
      this.cached = { value: UNAVAILABLE_POOL, expiresAt: now + ttlMs };

      return UNAVAILABLE_POOL;
    }

    const value = this.lastGood ?? UNAVAILABLE_POOL;
    this.cached = { value, expiresAt: now + FAILED_READ_RETRY_MS };

    return value;
  }

  private async load(): Promise<PoolAvailability | null> {
    try {
      const response = await this.options.fetch(
        `${this.options.parent.baseUrl}${AVAILABILITY_PATH}`,
        {
          method: "GET",
          headers: { [HUB_TOKEN_HEADER]: this.options.parent.token },
          signal: AbortSignal.timeout(AVAILABILITY_TIMEOUT_MS),
        },
      );

      if (response.ok) {
        const availability = poolAvailabilitySchema.parse(
          await response.json(),
        );

        return {
          ...availability,
          claude:
            availability.claude &&
            response.headers.get(CLAUDE_API_KEY_PROXY_HEADER) === "1",
        };
      }

      this.options.onError?.(
        new Error(`parent availability returned HTTP ${response.status}`),
      );
    } catch (error) {
      this.options.onError?.(error);
    }

    return null;
  }
}
