import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  createEventId,
  createQueuedThreadMessageInTransaction,
  environments,
  getEnvironment,
  getHost,
  getLastStoredTurnRequestEvent,
  getLatestThreadSequence,
  getNativeThreadImport,
  getProjectExecutionDefaults,
  getThread,
  getThreadPluginMetadata,
  getPreparingEnvironment,
  isPrivateBotThread,
  listQueuedThreadMessages,
  findLastRootStoredTurnStarted,
  threadPluginMetadata,
  type DbTransaction,
  threads,
  type DbConnection,
} from "@omnyo/db";
import {
  clampPermissionModeToCeiling,
  permissionModeSchema,
  threadScope,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID as providers } from "../environments/environment-provider-ids.js";
import { getOpenExplicitWait } from "../inbox/explicit-dispatch.js";
import { getNonDestroyedHostWithStatus } from "../lib/entity-lookup.js";
import {
  isServerMoveFrozen,
  isServerMoveSnapshotFenced,
} from "../server-move/freeze-state.js";
import {
  isHostUpdateDraining,
  isServerUpdateDraining,
} from "../system/server-update-drain.js";
import {
  OVERFLOW_PLUGIN_ID,
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  overflowDestinationReady,
  overflowHealth,
} from "./automatic-overflow.js";
import { assertOrdinaryThread } from "./bot-guard.js";
import { sourceReady } from "./existing-overflow.js";
import {
  hasPendingIdleMoveWork,
  moveIdleThread,
  readTemporaryCopyReturnOrigin,
} from "./idle-move.js";
import { idleConflict, idleMoveAttempt } from "./idle-move-state.js";
import { pinReturnedFollowUp } from "./overflow-return.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { threadMutation } from "./thread-context-mutation-guard.js";
import { buildExecutionOptionsNow } from "./thread-commands.js";
import {
  appendThreadEventInTransaction,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import { resolveExistingThreadPermissionMode } from "./thread-execution-plan.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import type { StartMoveTargetProbe } from "./thread-start-move.js";
import {
  clearPendingReturn,
  MAX_CONTINUE_PROMPT_CHARS,
  readPendingReturn,
  scheduleReturn,
  TEMPORARY_COPY_PLUGIN_ID,
  type PendingReturn,
} from "./temporary-copy-return-state.js";

const AUTO_RETURN_DIRTY_COOLDOWN_MS = 60_000;

const AUTO_RETURN_FAILURE_COOLDOWN_MS = 5 * 60_000;

const AUTO_RETURN_MAX_PER_SWEEP = 8;

type ReturnDeps = LoggedPendingInteractionWorkSessionDeps;

export type RequestTemporaryCopyReturnResult =
  | {
      status: "returned";
      originHostId: string;
      originHostName: string;
      queuedMessageId?: string;
    }
  | {
      status: "scheduled";
      originHostId: string;
      originHostName: string;
    };

const autoReturnInFlight = new WeakMap<DbConnection, Set<string>>();

const autoReturnCooldowns = new WeakMap<
  DbConnection,
  Map<string, { fingerprint: string; retryAt: number }>
>();

function getInFlight(db: DbConnection): Set<string> {
  let set = autoReturnInFlight.get(db);

  if (!set) {
    set = new Set();
    autoReturnInFlight.set(db, set);
  }

  return set;
}

function getCooldowns(
  db: DbConnection,
): Map<string, { fingerprint: string; retryAt: number }> {
  let map = autoReturnCooldowns.get(db);

  if (!map) {
    map = new Map();
    autoReturnCooldowns.set(db, map);
  }

  return map;
}

function hostDisplayName(db: DbConnection, hostId: string): string {
  return getHost(db, hostId)?.name || "its original machine";
}

type DbThread = NonNullable<ReturnType<typeof getThread>>;

function resolveContinuationExecution(deps: ReturnDeps, thread: DbThread) {
  const lastRow = getLastStoredTurnRequestEvent(deps.db, thread.id);

  if (lastRow) {
    const request = parseStoredTurnRequestEvent(lastRow);

    const parsedPermission = permissionModeSchema.safeParse(
      request.execution.permissionMode,
    );

    if (parsedPermission.success) {
      return {
        model: request.execution.model,
        reasoningLevel: request.execution.reasoningLevel,
        permissionMode: parsedPermission.data,
        serviceTier: request.execution.serviceTier,
      };
    }
  }

  const defaults = getProjectExecutionDefaults(deps.db, {
    projectId: thread.projectId,
  });

  const resolved = buildExecutionOptionsNow(
    deps,
    {},
    { threadId: thread.id, projectDefaults: defaults },
  );

  return {
    model: resolved.model,
    reasoningLevel: resolved.reasoningLevel,
    permissionMode: resolved.permissionMode,
    serviceTier: resolved.serviceTier,
  };
}

function enqueueReturnContinuation(
  tx: DbTransaction,
  deps: ReturnDeps,
  thread: DbThread,
  continuePrompt: string,
): string {
  const execution = resolveContinuationExecution(deps, thread);

  const row = createQueuedThreadMessageInTransaction(tx, {
    threadId: thread.id,
    position: "first",
    content: [{ type: "text", text: continuePrompt, mentions: [] }],
    origin: null,
    originPluginId: null,
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    permissionMode: execution.permissionMode,
    serviceTier: execution.serviceTier,
    waitingOn: null,
    sendAt: null,
    systemNotice: null,
    deliveryMode: "queue",
    payload: { kind: "inline" },
  });

  pinReturnedFollowUp(tx, thread.id, row.id);

  return row.id;
}

function appendFailedReturnEvent(
  deps: ReturnDeps,
  thread: DbThread,
  environmentId: string | null,
  message: string,
): void {
  const sequence = deps.db.transaction(
    (tx) => {
      clearPendingReturn(tx, thread.id);

      return appendThreadEventInTransaction(tx, {
        threadId: thread.id,
        environmentId,
        type: "system/operation",
        scope: threadScope(),
        data: {
          operation: "idle_machine_move",
          operationId: createEventId(),
          status: "failed",
          message,
        },
      });
    },
    { behavior: "immediate" },
  );

  deps.hub.notifyThread(
    thread.id,
    ["events-appended"],
    audienceForThread(deps.db, thread.id),
    { timelineSequence: sequence, eventTypes: ["system/operation"] },
  );
}

function isOrdinaryIndependentThread(
  db: DbConnection,
  thread: DbThread,
): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.environmentId !== null &&
    !thread.parentThreadId &&
    !thread.lifecycleOwnerThreadId &&
    !thread.pluginHome &&
    !thread.quiet &&
    !thread.sourceThreadId &&
    !thread.originKind &&
    !thread.originPluginId &&
    thread.visibility === "visible" &&
    !thread.claudeProfileBinding &&
    thread.shelvedAt === null &&
    !isPrivateBotThread(db, thread.id) &&
    !getNativeThreadImport(db, thread.id)
  );
}

function hasPendingWork(deps: ReturnDeps, thread: DbThread): boolean {
  const threadId = thread.id;
  const { db } = deps;
  const preparing = getPreparingEnvironment(db, threadId);

  return (
    threadMutation(threadId) !== undefined ||
    hasPendingIdleMoveWork(deps, thread) ||
    Boolean(idleMoveAttempt(db, threadId)) ||
    Boolean(preparing && preparing.teardownStatus !== "removed")
  );
}

function assertReturnOriginReady(
  deps: ReturnDeps,
  thread: DbThread,
  environmentHostId: string,
  originHostId: string,
): void {
  if (
    isServerMoveFrozen(deps.db) ||
    isServerMoveSnapshotFenced(deps.db) ||
    isServerUpdateDraining(deps, originHostId) ||
    isHostUpdateDraining(deps, environmentHostId)
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "A machine is updating. Try returning later.",
    );
  }

  assertHostAllowsExecutionForUser(deps, {
    hostId: originHostId,
    ownerUserId: thread.ownerUserId,
    ownerOnly: true,
  });

  const host = getHost(deps.db, originHostId);
  const session = deps.hub.getDaemonSessionIdForHost(originHostId);

  if (
    !host ||
    host.type !== "persistent" ||
    host.phase !== "active" ||
    host.availability !== "available" ||
    !session ||
    getNonDestroyedHostWithStatus(deps, originHostId)?.status !== "connected"
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "The original machine is unavailable or disconnected.",
    );
  }

  const permissionMode = resolveExistingThreadPermissionMode(deps, thread.id);

  if (
    clampPermissionModeToCeiling({
      ceiling: host.maxPermissionMode,
      permissionMode,
    }) !== permissionMode
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "The original machine’s permission ceiling is too low.",
    );
  }
}

export async function requestTemporaryCopyReturn(
  deps: ReturnDeps,
  args: {
    threadId: string;
    ownerUserId: string;
    continuePrompt?: string;
  },
  probe?: StartMoveTargetProbe,
): Promise<RequestTemporaryCopyReturnResult> {
  const { db } = deps;
  const thread = getThread(db, args.threadId);

  if (
    !thread ||
    thread.ownerUserId !== args.ownerUserId ||
    thread.deletedAt !== null
  ) {
    throw new ApiError(404, "thread_not_found", "Chat not found.");
  }

  assertOrdinaryThread(db, thread.id);

  if (!isOrdinaryIndependentThread(db, thread)) {
    throw new ApiError(
      409,
      "placement_refused",
      "Only an independent visible chat in a temporary copy can return.",
    );
  }

  if (
    thread.status !== "idle" &&
    thread.status !== "active" &&
    thread.status !== "stopping"
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "Only an active or idle chat in a temporary copy can return.",
    );
  }

  let continuePrompt: string | null = null;

  if (args.continuePrompt !== undefined) {
    const trimmed = args.continuePrompt.trim();

    if (trimmed.length === 0 || trimmed.length > MAX_CONTINUE_PROMPT_CHARS) {
      throw new ApiError(
        400,
        "invalid_request",
        `Continuation prompt must be between 1 and ${MAX_CONTINUE_PROMPT_CHARS} characters.`,
      );
    }

    continuePrompt = trimmed;
  }

  const environment = thread.environmentId
    ? getEnvironment(db, thread.environmentId)
    : null;

  if (
    !environment ||
    !environment.path ||
    environment.status !== "ready" ||
    environment.teardownStatus !== null ||
    environment.projectId !== thread.projectId
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "The current workspace is unavailable.",
    );
  }

  const returnOrigin = readTemporaryCopyReturnOrigin(db, thread, environment);

  if (!returnOrigin) {
    throw new ApiError(
      409,
      "placement_refused",
      "This chat is not in a returnable temporary copy.",
    );
  }

  assertReturnOriginReady(
    deps,
    thread,
    environment.hostId,
    returnOrigin.hostId,
  );

  if (
    environment.isGitRepo &&
    getNonDestroyedHostWithStatus(deps, environment.hostId)?.status !==
      "connected"
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "Reconnect this machine to verify the temporary copy before returning.",
    );
  }

  if (
    environment.isGitRepo &&
    !(await sourceReady(deps, {
      environment,
      provider: providers.projectCheckout,
      route: { includeLocalEdits: false },
    }))
  ) {
    throw new ApiError(
      409,
      "placement_refused",
      "Commit or discard local edits in the temporary copy before returning.",
    );
  }

  const threadId = thread.id;
  const current = getThread(db, threadId);

  if (
    !current ||
    current.ownerUserId !== args.ownerUserId ||
    current.environmentId !== environment.id ||
    !isOrdinaryIndependentThread(db, current) ||
    !["idle", "active", "stopping"].includes(current.status) ||
    idleMoveAttempt(db, threadId)
  )
    idleConflict("The chat changed while checking the workspace.");

  if (
    thread.status === "idle" &&
    current.status === "idle" &&
    (getOpenExplicitWait(db, threadId) ||
      listQueuedThreadMessages(db, threadId, { includeClaimed: true }).length)
  )
    idleConflict(
      "Finish pending work and clear the queue before moving this chat.",
    );

  const pending: PendingReturn = {
    environmentId: environment.id,
    targetHostId: returnOrigin.hostId,
    ownerUserId: args.ownerUserId,
    continuePrompt,
    requestedAt: Date.now(),
  };

  scheduleReturn(db, threadId, pending);

  const origin = {
    originHostId: returnOrigin.hostId,
    originHostName: hostDisplayName(db, returnOrigin.hostId),
  };

  const result = await performPendingReturn(deps, threadId, probe);

  if (result.kind === "failed")
    throw new ApiError(409, "placement_refused", result.message);

  if (result.kind === "deferred") return { status: "scheduled", ...origin };

  if (result.queuedMessageId)
    requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });

  return {
    status: "returned",
    ...origin,
    ...(result.queuedMessageId
      ? { queuedMessageId: result.queuedMessageId }
      : {}),
  };
}

export async function executePendingTemporaryCopyReturnIfPresent(
  deps: ReturnDeps,
  threadId: string,
  probe?: StartMoveTargetProbe,
): Promise<boolean> {
  const result = await performPendingReturn(deps, threadId, probe);

  return result.kind === "returned";
}

type ReturnAttempt =
  | { kind: "deferred" }
  | { kind: "returned"; queuedMessageId?: string }
  | { kind: "failed"; message: string };

async function performPendingReturn(
  deps: ReturnDeps,
  threadId: string,
  probe?: StartMoveTargetProbe,
): Promise<ReturnAttempt> {
  const { db } = deps;
  const pending = readPendingReturn(db, threadId);

  if (!pending) return { kind: "deferred" };

  const thread = getThread(db, threadId);
  const environment = getEnvironment(db, pending.environmentId);

  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.ownerUserId !== pending.ownerUserId ||
    thread.environmentId !== pending.environmentId ||
    !environment ||
    environment.teardownStatus !== null
  ) {
    clearPendingReturn(db, threadId);

    return {
      kind: "failed",
      message: "The original return request no longer matches this chat.",
    };
  }

  if (thread.status !== "idle" || hasPendingWork(deps, thread))
    return { kind: "deferred" };

  const originHostName = hostDisplayName(db, pending.targetHostId);
  const expectedSequence = getLatestThreadSequence(db, { threadId });
  let queuedMessageId: string | undefined;
  let message: string;

  try {
    const result = await moveIdleThread(
      deps,
      {
        kind: "move",
        moveId: randomUUID(),
        threadId,
        ownerUserId: pending.ownerUserId,
        hostId: pending.targetHostId,
        expectedHostId: environment.hostId,
        expectedEnvironmentId: environment.id,
        expectedSequence,
        includeLocalEdits: false,
      },
      probe,
      {
        pinMachine: false,
        message: `Returned to ${originHostName}.`,
        commitReturn(tx) {
          clearPendingReturn(tx, threadId);

          if (pending.continuePrompt !== null)
            queuedMessageId = enqueueReturnContinuation(
              tx,
              deps,
              thread,
              pending.continuePrompt,
            );
        },
      },
    );

    if (result.kind === "moved")
      return {
        kind: "returned",
        ...(queuedMessageId ? { queuedMessageId } : {}),
      };

    if (result.kind === "cancelled") {
      clearPendingReturn(db, threadId);

      return { kind: "failed", message: "Move cancelled." };
    }

    message = result.message ?? "Move failed.";
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;

    message = error.message;
  }

  const current = getThread(db, threadId);

  if (
    current?.environmentId === pending.environmentId &&
    (current.status === "active" ||
      current.status === "stopping" ||
      (findLastRootStoredTurnStarted(db, { threadId })?.sequence ?? 0) >
        expectedSequence ||
      hasPendingIdleMoveWork(deps, current))
  )
    return { kind: "deferred" };

  appendFailedReturnEvent(
    deps,
    thread,
    environment.id,
    `Could not return to ${originHostName}: ${message}`,
  );

  return { kind: "failed", message };
}

export function isOriginHealthyForAutoReturn(
  deps: Pick<ReturnDeps, "db" | "hub">,
  originHostId: string,
  workerHostId: string,
): boolean {
  if (
    isServerMoveFrozen(deps.db) ||
    isServerMoveSnapshotFenced(deps.db) ||
    isServerUpdateDraining(deps, originHostId) ||
    isHostUpdateDraining(deps, workerHostId)
  ) {
    return false;
  }

  if (!overflowDestinationReady(deps, originHostId)) return false;

  const last = overflowHealth(deps, originHostId).samples.at(-1);

  return last?.memoryPressureLevel !== "warning";
}

function isOverflowCopy(
  inputs: unknown,
): inputs is { includeLocalEdits: boolean } {
  return (
    inputs !== null &&
    typeof inputs === "object" &&
    !Array.isArray(inputs) &&
    "includeLocalEdits" in inputs &&
    typeof (inputs as { includeLocalEdits?: unknown }).includeLocalEdits ===
      "boolean"
  );
}

export async function maybeAutoReturnOverflowCopy(
  deps: ReturnDeps,
  threadId: string,
  probe?: StartMoveTargetProbe,
): Promise<boolean> {
  const { db } = deps;
  const inFlight = getInFlight(db);

  if (inFlight.has(threadId)) return false;

  const thread = getThread(db, threadId);

  if (
    !thread ||
    thread.status !== "idle" ||
    !isOrdinaryIndependentThread(db, thread) ||
    !thread.environmentId
  ) {
    return false;
  }

  const environment = getEnvironment(db, thread.environmentId);

  if (
    !environment ||
    !environment.path ||
    environment.status !== "ready" ||
    environment.teardownStatus !== null ||
    environment.projectId !== thread.projectId ||
    environment.environmentProviderId !==
      TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
    environment.environmentProviderPluginId !== TEMPORARY_COPY_PLUGIN_ID ||
    !isOverflowCopy(environment.environmentProviderSelection?.inputs)
  ) {
    return false;
  }

  const pin = getThreadPluginMetadata(db, threadId, OVERFLOW_PLUGIN_ID);

  if (pin.corrupt || pin.metadata.machinePinned === true) return false;

  if (hasPendingWork(deps, thread)) return false;

  if (readPendingReturn(db, threadId)) return false;

  const returnOrigin = readTemporaryCopyReturnOrigin(db, thread, environment);

  if (!returnOrigin) return false;

  if (
    !isOriginHealthyForAutoReturn(deps, returnOrigin.hostId, environment.hostId)
  ) {
    return false;
  }

  const sequence = getLatestThreadSequence(db, { threadId });
  const fingerprint = `${environment.id}:${sequence}`;
  const cooldowns = getCooldowns(db);
  const prior = cooldowns.get(threadId);
  const now = Date.now();

  if (prior && prior.fingerprint === fingerprint && prior.retryAt > now) {
    return false;
  }

  inFlight.add(threadId);

  try {
    if (
      environment.isGitRepo &&
      !(await sourceReady(deps, {
        environment,
        provider: providers.projectCheckout,
        route: { includeLocalEdits: false },
      }))
    ) {
      cooldowns.set(threadId, {
        fingerprint,
        retryAt: Date.now() + AUTO_RETURN_DIRTY_COOLDOWN_MS,
      });

      return false;
    }

    const originHostName = hostDisplayName(db, returnOrigin.hostId);

    const result = await moveIdleThread(
      deps,
      {
        kind: "move",
        moveId: randomUUID(),
        threadId,
        ownerUserId: thread.ownerUserId,
        hostId: returnOrigin.hostId,
        expectedHostId: environment.hostId,
        expectedEnvironmentId: environment.id,
        expectedSequence: sequence,
        includeLocalEdits: false,
      },
      probe,
      {
        pinMachine: false,
        message: `Returned to ${originHostName} after overflow cleared.`,
      },
    );

    if (result.kind === "moved") {
      cooldowns.delete(threadId);

      return true;
    }

    cooldowns.set(threadId, {
      fingerprint,
      retryAt: Date.now() + AUTO_RETURN_FAILURE_COOLDOWN_MS,
    });

    return false;
  } catch (error) {
    cooldowns.set(threadId, {
      fingerprint,
      retryAt: Date.now() + AUTO_RETURN_FAILURE_COOLDOWN_MS,
    });
    deps.logger.debug(
      {
        threadId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Automatic temporary-copy return skipped",
    );

    return false;
  } finally {
    inFlight.delete(threadId);
  }
}

export async function runAutoReturnOverflowCopiesSweep(
  deps: ReturnDeps,
  probe?: StartMoveTargetProbe,
): Promise<void> {
  const requests = deps.db
    .select({ threadId: threads.id })
    .from(threads)
    .innerJoin(
      threadPluginMetadata,
      eq(threadPluginMetadata.threadId, threads.id),
    )
    .where(
      and(
        eq(threadPluginMetadata.pluginId, TEMPORARY_COPY_PLUGIN_ID),
        eq(threads.status, "idle"),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
      ),
    )
    .all();

  for (const { threadId } of requests) {
    if (readPendingReturn(deps.db, threadId))
      requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
  }

  const candidates = deps.db
    .select({ threadId: threads.id })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(threads.status, "idle"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
        eq(
          environments.environmentProviderId,
          TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
        ),
        eq(environments.status, "ready"),
        isNull(environments.teardownStatus),
      ),
    )
    .orderBy(asc(threads.updatedAt))
    .limit(AUTO_RETURN_MAX_PER_SWEEP)
    .all();

  for (const candidate of candidates) {
    await maybeAutoReturnOverflowCopy(deps, candidate.threadId, probe).catch(
      (error) =>
        deps.logger.warn(
          {
            threadId: candidate.threadId,
            error: error instanceof Error ? error.message : String(error),
          },
          "Automatic temporary-copy return failed",
        ),
    );
  }
}
