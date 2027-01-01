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
  getThreadStartupContext,
  getPreparingEnvironment,
  hasThreadUpdateBackgroundWork,
  isPrivateBotThread,
  isThreadQueueAutoSendPaused,
  listPendingInteractionsByThread,
  listQueuedThreadMessages,
  patchThreadPluginMetadata,
  threads,
  findLastCompletedRootStoredTurn,
  findLatestUnresolvedClientTurnRequestIdAfterSequence,
  type DbConnection,
} from "@omnyo/db";
import {
  clampPermissionModeToCeiling,
  permissionModeSchema,
  threadScope,
} from "@omnyo/domain";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID as providers } from "../environments/environment-provider-ids.js";
import {
  getExplicitClaim,
  getOpenExplicitWait,
} from "../inbox/explicit-dispatch.js";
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
import { moveIdleThread, readTemporaryCopyReturnOrigin } from "./idle-move.js";
import { idleMoveAttempt } from "./idle-move-state.js";
import { pinReturnedFollowUp } from "./overflow-return.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { buildExecutionOptionsNow } from "./thread-commands.js";
import { isThreadContinuationInFlight } from "./thread-continuation-admission.js";
import {
  appendThreadEventInTransaction,
  getActiveTurnId,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import { resolveExistingThreadPermissionMode } from "./thread-execution-plan.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import {
  hasLiveThreadStartInFlight,
  hasLiveThreadStopInFlight,
} from "./thread-lifecycle.js";
import type { StartMoveTargetProbe } from "./thread-start-move.js";

const TEMPORARY_COPY_PLUGIN_ID = "environment-temporary-copy";

const PENDING_RETURN_KEY = "pendingReturn";

const MAX_CONTINUE_PROMPT_CHARS = 16_000;

const AUTO_RETURN_DIRTY_COOLDOWN_MS = 60_000;

const AUTO_RETURN_FAILURE_COOLDOWN_MS = 5 * 60_000;

const AUTO_RETURN_MAX_PER_SWEEP = 8;

const pendingReturnSchema = z
  .object({
    environmentId: z.string().min(1),
    targetHostId: z.string().min(1),
    ownerUserId: z.string().min(1),
    continuePrompt: z.string().min(1).max(MAX_CONTINUE_PROMPT_CHARS).nullable(),
    requestedAt: z.number().int().nonnegative(),
  })
  .strict();

type PendingReturn = z.infer<typeof pendingReturnSchema>;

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

function clearPendingReturn(db: DbConnection, threadId: string): void {
  patchThreadPluginMetadata(db, {
    threadId,
    pluginId: TEMPORARY_COPY_PLUGIN_ID,
    set: {},
    remove: [PENDING_RETURN_KEY],
  });
}

function readPendingReturn(
  db: DbConnection,
  threadId: string,
): PendingReturn | null {
  const stored = getThreadPluginMetadata(
    db,
    threadId,
    TEMPORARY_COPY_PLUGIN_ID,
  );

  if (stored.corrupt) return null;

  const parsed = pendingReturnSchema.safeParse(
    stored.metadata[PENDING_RETURN_KEY],
  );

  return parsed.success ? parsed.data : null;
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
  deps: ReturnDeps,
  thread: DbThread,
  continuePrompt: string,
): string {
  const execution = resolveContinuationExecution(deps, thread);

  const queued = deps.db.transaction(
    (tx) => {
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

      return row;
    },
    { behavior: "immediate" },
  );

  deps.hub.notifyThread(
    thread.id,
    ["queue-changed"],
    audienceForThread(deps.db, thread.id),
  );

  return queued.id;
}

function appendFailedReturnEvent(
  deps: ReturnDeps,
  thread: DbThread,
  environmentId: string | null,
  message: string,
): void {
  const sequence = deps.db.transaction(
    (tx) =>
      appendThreadEventInTransaction(tx, {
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
      }),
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

function hasPendingWork(deps: ReturnDeps, threadId: string): boolean {
  const { db } = deps;
  const preparing = getPreparingEnvironment(db, threadId);

  return (
    Boolean(getThreadStartupContext(db, threadId)) ||
    Boolean(getOpenExplicitWait(db, threadId)) ||
    Boolean(getExplicitClaim(db, threadId)) ||
    hasThreadUpdateBackgroundWork(db, threadId) ||
    isThreadQueueAutoSendPaused(db, threadId) ||
    listPendingInteractionsByThread(db, {
      threadId,
      statuses: ["pending", "resolving"],
    }).length > 0 ||
    getActiveTurnId(deps, threadId) !== null ||
    Boolean(
      findLatestUnresolvedClientTurnRequestIdAfterSequence(db, {
        threadId,
        afterSequence:
          findLastCompletedRootStoredTurn(db, { threadId })
            ?.completedSequence ?? 0,
      }),
    ) ||
    hasLiveThreadStartInFlight(threadId) ||
    hasLiveThreadStopInFlight(threadId) ||
    isThreadContinuationInFlight(threadId) ||
    listQueuedThreadMessages(db, threadId, { includeClaimed: true }).length >
      0 ||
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

  const originHostName = hostDisplayName(db, returnOrigin.hostId);

  if (thread.status === "idle") {
    const result = await moveIdleThread(
      deps,
      {
        kind: "move",
        moveId: randomUUID(),
        threadId: thread.id,
        ownerUserId: args.ownerUserId,
        hostId: returnOrigin.hostId,
        expectedHostId: environment.hostId,
        expectedEnvironmentId: environment.id,
        expectedSequence: getLatestThreadSequence(db, { threadId: thread.id }),
        includeLocalEdits: false,
      },
      probe,
      { pinMachine: false, message: `Returned to ${originHostName}.` },
    );

    if (result.kind !== "moved") {
      throw new ApiError(
        409,
        "placement_refused",
        result.message ?? "Could not return this chat to its original machine.",
      );
    }

    clearPendingReturn(db, thread.id);

    let queuedMessageId: string | undefined;

    if (continuePrompt !== null) {
      const refreshed = getThread(db, thread.id);

      if (refreshed) {
        queuedMessageId = enqueueReturnContinuation(
          deps,
          refreshed,
          continuePrompt,
        );
        requestQueuedMessageDispatch(deps, {
          kind: "thread-ready",
          threadId: thread.id,
        });
      }
    }

    return {
      status: "returned",
      originHostId: returnOrigin.hostId,
      originHostName,
      ...(queuedMessageId === undefined ? {} : { queuedMessageId }),
    };
  }

  const pending: PendingReturn = {
    environmentId: environment.id,
    targetHostId: returnOrigin.hostId,
    ownerUserId: args.ownerUserId,
    continuePrompt,
    requestedAt: Date.now(),
  };

  const patched = patchThreadPluginMetadata(db, {
    threadId: thread.id,
    pluginId: TEMPORARY_COPY_PLUGIN_ID,
    set: { [PENDING_RETURN_KEY]: pending },
    remove: [],
  });

  if (!patched.ok) {
    throw new ApiError(
      409,
      "placement_refused",
      "Could not schedule returning this chat. Check its preferences.",
    );
  }

  return {
    status: "scheduled",
    originHostId: returnOrigin.hostId,
    originHostName,
  };
}

export async function executePendingTemporaryCopyReturnIfPresent(
  deps: ReturnDeps,
  threadId: string,
  probe?: StartMoveTargetProbe,
): Promise<boolean> {
  const { db } = deps;
  const pending = readPendingReturn(db, threadId);

  if (!pending) return false;

  const thread = getThread(db, threadId);

  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.ownerUserId !== pending.ownerUserId ||
    thread.environmentId !== pending.environmentId
  ) {
    clearPendingReturn(db, threadId);

    return false;
  }

  if (thread.status !== "idle") return false;

  if (
    listQueuedThreadMessages(db, threadId, { includeClaimed: true }).length > 0
  ) {
    return false;
  }

  const environment = getEnvironment(db, pending.environmentId);

  if (!environment || environment.teardownStatus !== null) {
    clearPendingReturn(db, threadId);

    return false;
  }

  const originHostName = hostDisplayName(db, pending.targetHostId);
  let moved = false;
  let failureMessage = "Move failed.";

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
        expectedSequence: getLatestThreadSequence(db, { threadId }),
        includeLocalEdits: false,
      },
      probe,
      { pinMachine: false, message: `Returned to ${originHostName}.` },
    );

    if (result.kind === "moved") {
      moved = true;
    } else if (result.message) {
      failureMessage = result.message;
    }
  } catch (error) {
    failureMessage =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Move failed.";
  } finally {
    clearPendingReturn(db, threadId);
  }

  if (moved) {
    if (pending.continuePrompt !== null) {
      const updated = getThread(db, threadId);

      if (updated) {
        enqueueReturnContinuation(deps, updated, pending.continuePrompt);
      }
    }

    return true;
  }

  appendFailedReturnEvent(
    deps,
    thread,
    environment.id,
    `Could not return to ${originHostName}: ${failureMessage}`,
  );

  return false;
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

  if (hasPendingWork(deps, threadId)) return false;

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
