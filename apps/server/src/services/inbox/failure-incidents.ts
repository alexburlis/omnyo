import { createHash } from "node:crypto";
import {
  getEnvironment,
  threadFailures,
  type DbQueryConnection,
} from "@omnyo/db";
import type {
  InboxIncident,
  ProviderErrorInfo,
  ProviderRateLimitState,
} from "@omnyo/domain";
import { and, desc, gte, inArray, like, lte } from "drizzle-orm";
import {
  buildTurnFailedEvent,
  loadFailedTurn,
} from "../threads/turn-failed.js";
import { getInboxThread } from "./family.js";

const INCIDENT_WINDOW_MS = 30_000;

const HOST_DISCONNECTS = new Set([
  "host_unavailable",
  "daemon_disconnected",
  "host_connection_lost",
  "host-connection-lost",
  "host-daemon-restarted",
  "host_daemon_restarted",
  "host_removed",
]);

interface FailureScope {
  providerId: string;
  hostId: string | null;
  profileId: string | null;
  model: string | null;
  error: ProviderErrorInfo | null;
  errorCode: string | null;
  rateLimits: ProviderRateLimitState | null;
}

export function classifyFailureScope(input: FailureScope) {
  const { providerId, hostId, profileId, model, error, rateLimits } = input;

  if (
    hostId &&
    (HOST_DISCONNECTS.has(input.errorCode ?? "") ||
      (error?.category === "connection-failed" &&
        HOST_DISCONNECTS.has(error.providerCode ?? "")))
  ) {
    return { label: "Machine disconnected", scope: ["host", hostId] };
  }

  if (!error) return null;
  const { category, httpStatusCode: status, providerCode } = error;

  const account = error.accountId
    ? ["account", error.accountId]
    : profileId
      ? ["profile", hostId, profileId]
      : null;

  if (category === "unauthorized") {
    return account
      ? {
          label: `${providerId} authentication failed`,
          scope: ["auth", providerId, account],
        }
      : null;
  }

  if (category === "rate-limit" || (category === "unknown" && status === 429)) {
    if (
      !rateLimits ||
      rateLimits.status !== "blocked" ||
      rateLimits.kind === "unknown" ||
      rateLimits.providerId !== providerId
    )
      return null;

    const windows = rateLimits.windows.filter(
      (window) => window.status === "blocked",
    );

    if (
      !account ||
      windows.length === 0 ||
      windows.some((window) => window.resetsAtMs === null)
    )
      return null;

    return {
      label: `${providerId} usage limit`,
      scope: [
        "limit",
        providerId,
        account,
        rateLimits.kind,
        windows
          .map((window) =>
            JSON.stringify([window.providerKey, window.resetsAtMs]),
          )
          .sort(),
      ],
    };
  }

  if (category === "overloaded") {
    return model
      ? {
          label: `${providerId} model overloaded`,
          scope: ["overload", providerId, model, error.endpointId ?? null],
        }
      : null;
  }

  if (
    status === null ||
    ![502, 503, 504].includes(status) ||
    ![
      "internal",
      "unknown",
      "connection-failed",
      "stream-disconnected",
    ].includes(category)
  )
    return null;

  const endpoint = error.endpointId
    ? ["endpoint", error.endpointId]
    : hostId
      ? ["host", hostId, account]
      : null;

  if (!endpoint) return null;

  return {
    label: `${providerId} unavailable (HTTP ${status})`,
    scope: ["provider", providerId, endpoint, category, status, providerCode],
  };
}

function incidentStart(key: string) {
  return Number(key.slice(key.lastIndexOf(":") + 1));
}

export function continuesIncident(key: string, createdAt: number): boolean {
  const start = incidentStart(key);

  return start < createdAt && createdAt - start <= INCIDENT_WINDOW_MS;
}

export function correlateIncident(
  db: DbQueryConnection,
  threadId: string,
  at: number,
  match: { label: string; scope: readonly unknown[] },
): InboxIncident | null {
  const thread = getInboxThread(db, threadId);

  if (!thread) return null;

  const signature = createHash("sha256")
    .update(
      JSON.stringify([
        thread.ownerUserId,
        thread.parentThreadId ?? thread.lifecycleOwnerThreadId,
        match.scope,
      ]),
    )
    .digest("hex");

  const prefix = `incident:${signature}:`;
  const start = at - INCIDENT_WINDOW_MS;

  const prior = db
    .select({ key: threadFailures.incidentKey })
    .from(threadFailures)
    .where(
      and(
        inArray(threadFailures.state, ["actionable", "held", "deciding"]),
        gte(threadFailures.createdAt, start),
        lte(threadFailures.createdAt, at),
        like(threadFailures.incidentKey, prefix + "%"),
      ),
    )
    .orderBy(desc(threadFailures.createdAt))
    .limit(1)
    .get();

  const first = prior?.key ? incidentStart(prior.key) : Number.NaN;

  const key =
    prior?.key && first >= start && first <= at ? prior.key : prefix + at;

  return { key, label: match.label, resetAt: null };
}

export function incidentForFailedTurn(
  db: DbQueryConnection,
  args: {
    threadId: string;
    requestId: string | null;
    turnId: string | null;
    errorCode: string | null;
    now: number;
  },
): InboxIncident | null {
  const thread = getInboxThread(db, args.threadId);

  if (!thread) return null;
  const failed = loadFailedTurn(db, thread.id);

  const event =
    failed && args.requestId === failed.request.requestId
      ? buildTurnFailedEvent(db, thread.id, failed)
      : null;

  if (event?.turnId && args.turnId && args.turnId !== event.turnId) return null;

  const hostId = thread.environmentId
    ? (getEnvironment(db, thread.environmentId)?.hostId ?? null)
    : null;

  const match = classifyFailureScope({
    hostId,
    providerId: thread.providerId,
    model: failed?.request.execution.model ?? null,
    profileId: thread.claudeProfileBinding?.profileId ?? null,
    error: event?.errorInfo ?? null,
    errorCode: args.errorCode,
    rateLimits: event?.rateLimits ?? null,
  });

  return match ? correlateIncident(db, thread.id, args.now, match) : null;
}
