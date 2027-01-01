import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import {
  environments,
  events,
  getEnvironment,
  getHost,
  getQueuedThreadContinuation,
  hostDaemonSessions,
  isThreadQueueAutoSendPaused,
  threadFailures,
  threadWaits,
  threads,
} from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { canYield } from "../inbox/yield-boundary.js";
import { getExplicitClaim } from "../inbox/explicit-dispatch.js";
import { dispatchExplicitResume } from "./dispatch-attempt.js";
import { isPluginDispatchRequeuedRecently } from "./dispatch-hooks.js";
import { OWNER_ACTOR } from "../inbox/actor.js";
import { openFailureState } from "../inbox/engine.js";
import { emitPluginTurnFailed } from "../plugins/plugin-thread-events.js";
import { continueThread, getThreadContinueState } from "./thread-continue.js";
import { isThreadContinuationInFlight } from "./thread-continuation-admission.js";
import {
  hasLiveThreadStartInFlight,
  hasLiveThreadStopInFlight,
} from "./thread-lifecycle.js";
import { isQueuedMessageHeldByFailurePause } from "./queued-messages.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { checkoutForRequest } from "./checkout-recovery.js";
import { readThreadProvisionContext } from "./thread-startup-store.js";
import { recoverIdleMoves } from "./idle-move.js";
import { buildTurnFailedEvent } from "./turn-failed.js";

const AUTO_RECOVERY_WINDOW_MS = 10 * 60_000;

const MAX_AUTO_RECOVERIES_IN_WINDOW = 3;

const RECOVERABLE_CATEGORIES = new Set([
  "connection-failed",
  "stream-disconnected",
]);

const RECOVERABLE_REASON_PATTERNS = [
  "host daemon disconnected",
  "connection to the host was lost",
  "host connection interrupted",
  "host_unavailable",
  "daemon_disconnected",
  "command_timeout",
  "server_restarted",
  "provider_process_exited",
];

export type AutoRecoveryDecision =
  | { kind: "retry-now"; reason: string }
  | { kind: "already-scheduled" }
  | { kind: "wait-for-host" }
  | { kind: "skip"; reason: string };

function isTransientFailureReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const lower = reason.toLowerCase();

  return RECOVERABLE_REASON_PATTERNS.some((pattern) => lower.includes(pattern));
}

function countRecentAutoRecoveryAttempts(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
  now: number,
): number {
  const cutoff = now - AUTO_RECOVERY_WINDOW_MS;

  const recentDaemonInterruptions = deps.db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/thread/interrupted"),
        gte(events.createdAt, cutoff),
        sql`json_extract(${events.data}, '$.reason') = 'host-daemon-restarted'`,
      ),
    )
    .all().length;

  const recentThreadFailures = deps.db
    .select({ id: threadFailures.id })
    .from(threadFailures)
    .where(
      and(
        eq(threadFailures.threadId, threadId),
        gte(threadFailures.createdAt, cutoff),
      ),
    )
    .all().length;

  return Math.max(recentDaemonInterruptions, recentThreadFailures);
}

/**
 * Evaluates whether an errored thread should automatically continue on reconnect or startup.
 */
export function evaluateAutoRecovery(
  deps: Pick<
    LoggedPendingInteractionWorkSessionDeps,
    "db" | "hub" | "pendingInteractions"
  >,
  thread: Thread,
  now: number = Date.now(),
): AutoRecoveryDecision {
  if (
    thread.status !== "error" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.visibility !== "visible"
  ) {
    return { kind: "skip", reason: "not-recoverable-status" };
  }

  if (
    getExplicitClaim(deps.db, thread.id) !== null ||
    hasLiveThreadStartInFlight(thread.id) ||
    hasLiveThreadStopInFlight(thread.id) ||
    isThreadContinuationInFlight(thread.id)
  ) {
    return { kind: "already-scheduled" };
  }

  if (
    isThreadQueueAutoSendPaused(deps.db, thread.id) ||
    deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
  ) {
    return { kind: "skip", reason: "owner-paused-or-interacting" };
  }

  const environment =
    thread.environmentId === null
      ? null
      : getEnvironment(deps.db, thread.environmentId);

  const startup =
    thread.environmentId === null
      ? readThreadProvisionContext(deps.db, thread.id)
      : null;

  const checkout = startup && checkoutForRequest(startup.request);
  const hostId = environment?.hostId ?? checkout?.hostId;
  const host = hostId ? getHost(deps.db, hostId) : null;

  if (checkout && !host) return { kind: "skip", reason: "missing-machine" };

  if (
    host !== null &&
    (host.destroyedAt !== null ||
      host.availability === "away" ||
      !deps.hub.hasDaemonForHost(host.id))
  ) {
    return { kind: "wait-for-host" };
  }

  const queued = getQueuedThreadContinuation(deps.db, thread.id);

  if (queued !== null && queued.failureReason === null) {
    if (queued.claimedAt !== null || queued.claimToken !== null) {
      return { kind: "already-scheduled" };
    }

    if (queued.sendAt !== null && queued.sendAt <= now) {
      return { kind: "retry-now", reason: "scheduled-recovery-due" };
    }

    if (
      queued.sendAt === null &&
      queued.waitingOn === null &&
      isQueuedMessageHeldByFailurePause(deps.db, queued)
    ) {
      return { kind: "retry-now", reason: "held-recovery" };
    }

    return { kind: "already-scheduled" };
  }

  const openFailure = openFailureState(deps.db, thread.id);
  const failedEvent = buildTurnFailedEvent(deps.db, thread.id);
  const category = failedEvent?.errorInfo?.category;

  const isTransient =
    checkout !== null ||
    (category !== undefined && RECOVERABLE_CATEGORIES.has(category)) ||
    isTransientFailureReason(openFailure?.reason) ||
    isTransientFailureReason(failedEvent?.errorInfo?.providerCode);

  if (!isTransient) {
    return { kind: "skip", reason: "non-transient-failure" };
  }

  if (
    countRecentAutoRecoveryAttempts(deps, thread.id, now) >=
    MAX_AUTO_RECOVERIES_IN_WINDOW
  ) {
    return { kind: "skip", reason: "recovery-budget-exhausted" };
  }

  const state = getThreadContinueState(deps, thread);

  if (
    state.action === "unavailable" ||
    (!state.available && !state.canRetryNow)
  ) {
    return { kind: "skip", reason: `continue-${state.action}` };
  }

  return {
    kind: "retry-now",
    reason: category ?? openFailure?.reason ?? "transient-connection-failure",
  };
}

export async function recoverExplicitResumes(
  deps: LoggedPendingInteractionWorkSessionDeps,
  hostId?: string,
  options?: {
    respectPluginPacing?: boolean;
    excludeThreadIds?: ReadonlySet<string>;
  },
): Promise<void> {
  if (!canYield(deps.db, "codex")) return;

  const waiting = deps.db
    .select({
      threadId: threadWaits.threadId,
      explicitWaitingOn: threadWaits.explicitWaitingOn,
    })
    .from(threadWaits)
    .innerJoin(threads, eq(threads.id, threadWaits.threadId))
    .innerJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        inArray(threadWaits.explicitPhase, ["waiting", "claimed"]),
        inArray(threads.status, ["idle", "error"]),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
        hostId ? eq(environments.hostId, hostId) : undefined,
      ),
    )
    .all();

  for (const { threadId, explicitWaitingOn } of waiting) {
    if (options?.excludeThreadIds?.has(threadId)) continue;

    if (
      options?.respectPluginPacing &&
      explicitWaitingOn?.kind === "plugin" &&
      isPluginDispatchRequeuedRecently(threadId, explicitWaitingOn.pluginId)
    ) {
      continue;
    }

    try {
      await dispatchExplicitResume(deps, threadId);
    } catch (error) {
      deps.logger.warn(
        { threadId, err: error },
        "Explicit resume recovery failed",
      );
    }
  }
}

/**
 * Recovers transient failed threads belonging to a host whose daemon just reconnected.
 */
export async function recoverHostReconnectThreads(
  deps: LoggedPendingInteractionWorkSessionDeps,
  hostId: string,
): Promise<string[]> {
  const now = Date.now();

  requestQueuedMessageDispatch(deps, { kind: "idle-recovery", now });
  requestQueuedMessageDispatch(deps, { kind: "time-reached", now });
  requestQueuedMessageDispatch(deps, { kind: "failed-retry", now });

  const candidates = deps.db
    .select({ thread: threads })
    .from(threads)
    .leftJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        or(
          eq(environments.hostId, hostId),
          and(
            isNull(threads.environmentId),
            sql`json_extract(${threads.startupContext}, '$.kind') = 'provisioning'`,
            or(
              sql`json_extract(${threads.startupContext}, '$.request.checkout.hostId') = ${hostId}`,
              and(
                sql`json_extract(${threads.startupContext}, '$.request.environmentIntent.machine.type') = 'existing'`,
                sql`json_extract(${threads.startupContext}, '$.request.environmentIntent.machine.hostId') = ${hostId}`,
                sql`json_extract(${threads.startupContext}, '$.request.environmentIntent.machine.clonePath') is not null`,
              ),
            ),
          ),
        ),
        eq(threads.status, "error"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
      ),
    )
    .all()
    .map((row) => row.thread);

  const recovered: string[] = [];

  for (const thread of candidates) {
    const decision = evaluateAutoRecovery(deps, thread, now);

    if (decision.kind !== "retry-now") continue;

    try {
      const outcome = await continueThread(deps, thread.id, {
        now: true,
        actor: OWNER_ACTOR,
      });

      if (outcome.outcome === "sent" || outcome.outcome === "queued") {
        recovered.push(thread.id);
      }
    } catch (error) {
      deps.logger.warn(
        { err: error, hostId, threadId: thread.id },
        "Automatic reconnect recovery failed",
      );
    }
  }

  await recoverExplicitResumes(deps, hostId);

  return recovered;
}

/**
 * Flushes pending retry decisions and recovers interrupted threads after server startup/plugins load.
 */
export async function recoverServerStartupThreads(
  deps: LoggedPendingInteractionWorkSessionDeps,
): Promise<{ reemitted: string[]; recovered: string[] }> {
  const now = Date.now();

  recoverIdleMoves(deps);

  const deciding = deps.db
    .select({ threadId: threadFailures.threadId })
    .from(threadFailures)
    .innerJoin(threads, eq(threads.id, threadFailures.threadId))
    .where(
      and(
        eq(threadFailures.state, "deciding"),
        isNull(threadFailures.resolvedAt),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
      ),
    )
    .all();

  const reemitted: string[] = [];

  for (const row of deciding) {
    if (getExplicitClaim(deps.db, row.threadId)) continue;
    emitPluginTurnFailed(row.threadId);
    reemitted.push(row.threadId);
  }

  const activeHostIds = [
    ...new Set(
      deps.db
        .select({ hostId: hostDaemonSessions.hostId })
        .from(hostDaemonSessions)
        .where(eq(hostDaemonSessions.status, "active"))
        .all()
        .map((row) => row.hostId)
        .filter((hostId) => deps.hub.hasDaemonForHost(hostId)),
    ),
  ];

  for (const hostId of activeHostIds) {
    requestQueuedMessageDispatch(deps, { kind: "host-connected", hostId });
  }

  requestQueuedMessageDispatch(deps, { kind: "idle-recovery", now });
  requestQueuedMessageDispatch(deps, { kind: "time-reached", now });
  requestQueuedMessageDispatch(deps, { kind: "failed-retry", now });

  const errored = deps.db
    .select()
    .from(threads)
    .where(
      and(
        eq(threads.status, "error"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
        eq(threads.visibility, "visible"),
      ),
    )
    .all();

  const recovered: string[] = [];

  for (const thread of errored) {
    const decision = evaluateAutoRecovery(deps, thread, now);

    if (decision.kind !== "retry-now") continue;

    try {
      const outcome = await continueThread(deps, thread.id, {
        now: true,
        actor: OWNER_ACTOR,
      });

      if (outcome.outcome === "sent" || outcome.outcome === "queued") {
        recovered.push(thread.id);
      }
    } catch (error) {
      deps.logger.warn(
        { err: error, threadId: thread.id },
        "Automatic startup recovery failed",
      );
    }
  }

  await recoverExplicitResumes(deps);

  return { reemitted, recovered };
}
