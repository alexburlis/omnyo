import { getReturnedStart } from "./overflow-recovery.js";
import { assertOrdinaryThread } from "./bot-guard.js";
import { OWNER_ACTOR, type InboxActor } from "../inbox/actor.js";
import { assertInteractiveOnlyProviderAllowed } from "./interactive-only-provider.js";
import {
  getEnvironment,
  getLatestStoredThreadEventOfTypes,
  getQueuedThreadContinuation,
  getThread,
  listErroredThreadsForContinuation,
  updateQueuedThreadMessage,
} from "@omnyo/db";
import type { QueuedMessageWaitingOn, Thread } from "@omnyo/domain";
import type {
  ThreadContinueAllResponse,
  ThreadCheckoutRecoveryRequest,
  ThreadCheckoutRecoveryResponse,
  ThreadContinueResponse,
  ThreadContinueState,
} from "@omnyo/server-contract";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { audienceForUser } from "../../ws/audience.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  attemptDispatch,
  type DispatchAttemptArgs,
} from "./dispatch-attempt.js";
import {
  buildTurnFailedEvent,
  CODEX_RELAY_IMAGE_OVERFLOW,
  COMPACTION_RETRY_FAILURE,
  compactionRetryFailure,
  loadFailedTurn,
  loadFailedTurnErrorMessage,
  retryChain,
} from "./turn-failed.js";
import {
  failedTurnRetryExecution,
  failedTurnRetryInput,
  retryFailedTurn,
  type FailedTurnRetryPrompt,
} from "./turn-retry.js";
import {
  acquireThreadContinuationAdmission,
  isThreadContinuationInFlight,
} from "./thread-continuation-admission.js";
import { readAutoCompactionMetadata } from "./maintenance-run.js";
import {
  hasLiveThreadStartInFlight,
  hasLiveThreadStopInFlight,
} from "./thread-lifecycle.js";
import {
  checkoutDispatchBlocker,
  checkoutSummary,
  confirmThreadCheckout,
} from "./checkout-recovery.js";
import {
  readThreadProvisionContext,
  hiddenRetryInput,
} from "./thread-startup-store.js";
import { resolveThreadEnvironmentRestore } from "./thread-environment-restore.js";
import {
  requestThreadEnvironmentRestore,
  scheduleThreadProvisioningAdvance,
} from "./thread-provisioning.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";
import { buildExecutionOptions } from "./thread-commands.js";
import { assertModelAllowedForProvider } from "./thread-execution-override.js";
import {
  isQueuedMessageHeldByFailurePause,
  releaseFailurePauseForQueuedRecovery,
  sendQueuedMessageHeldByFailurePause,
  sendQueuedMessageNow,
} from "./queued-messages.js";
import {
  parseStoredQueuedThreadMessageWaitingOn,
  toThreadQueuedMessage,
} from "./thread-queued-messages.js";

type ContinueDeps = LoggedPendingInteractionWorkSessionDeps;

type QueuedContinuation = NonNullable<
  ReturnType<typeof getQueuedThreadContinuation>
>;

function isQueuedContinuationPending(
  deps: Pick<ContinueDeps, "db">,
  thread: Thread,
  queued: QueuedContinuation,
): boolean {
  if (queued.claimedAt !== null || queued.claimToken !== null) return true;

  if (queued.failureReason !== null) return false;

  return !(
    thread.status === "error" &&
    isQueuedMessageHeldByFailurePause(deps.db, queued)
  );
}

const completedSchema = z.object({ status: z.string() });

function retryableFailure(deps: Pick<ContinueDeps, "db">, threadId: string) {
  const failed = loadFailedTurn(deps.db, threadId);

  if (failed === null) return null;

  const completed = getLatestStoredThreadEventOfTypes(deps.db, {
    threadId,
    types: ["turn/completed"],
    afterSequence: failed.requestSequence,
  });

  if (completed !== null) {
    let data: unknown;

    try {
      data = JSON.parse(completed.data);
    } catch {
      return null;
    }

    const status = completedSchema.safeParse(data).data?.status;

    if (status === "completed" || status === "interrupted") return null;
  }

  return failed;
}

export function getThreadContinueState(
  deps: Pick<ContinueDeps, "db">,
  thread: Thread,
): ThreadContinueState {
  const info =
    thread.status === "error"
      ? buildTurnFailedEvent(deps.db, thread.id)?.errorInfo
      : undefined;

  const category = info?.category;
  const compactRetry = info?.providerCode === CODEX_RELAY_IMAGE_OVERFLOW;

  const failed =
    thread.status === "error" ? loadFailedTurn(deps.db, thread.id) : null;

  const failedExecution =
    failed === null ? null : failedTurnRetryExecution(failed);

  const failureLabel = compactRetry
    ? "Image history too large"
    : category === "rate-limit"
      ? "Rate limited"
      : category === "overloaded"
        ? "Model at capacity"
        : category === "connection-failed" || category === "stream-disconnected"
          ? "Connection lost"
          : category === "unauthorized"
            ? "Sign-in required"
            : category === "billing" || category === "budget-exceeded"
              ? "Billing attention needed"
              : category === "context-window-exceeded"
                ? "Context limit reached"
                : category === "policy" || category === "bad-request"
                  ? "Request rejected"
                  : "Run failed";

  const startup =
    thread.status === "error" &&
    thread.archivedAt === null &&
    thread.deletedAt === null
      ? readThreadProvisionContext(deps.db, thread.id)
      : null;

  const checkout = startup ? checkoutSummary(thread, startup) : undefined;

  const base = {
    ...(checkout ? { checkout } : {}),
    threadId: thread.id,
    available: false,
    pending: false,
    action: "none" as const,
    message: null,
    retryAt: null,
    retryAttempt: null,
    model: failedExecution?.model ?? null,
    permissionMode: failedExecution?.permissionMode ?? null,
    canRetryNow: false,
    cause: null,
    failureLabel: thread.status === "error" ? failureLabel : null,
  };

  if (thread.archivedAt !== null || thread.deletedAt !== null) return base;

  const cleanup = getReturnedStart(deps.db, thread.id)?.cleanup;

  if (cleanup)
    return {
      ...base,
      action: "unavailable",
      pending: cleanup.kind === "waiting",
      message: cleanup.title,
      cause: cleanup.detail,
    };

  const blocker =
    thread.status === "error"
      ? checkoutDispatchBlocker(deps.db, thread.id, startup)
      : null;

  if (blocker)
    return {
      ...base,
      checkout: undefined,
      available: true,
      action: "unavailable",
      message: blocker,
      cause: blocker,
    };
  const queued = getQueuedThreadContinuation(deps.db, thread.id);

  const cause = compactRetry
    ? "The Codex request exceeded the relay’s size limit."
    : thread.status === "error"
      ? loadFailedTurnErrorMessage(deps.db, thread.id)
      : null;

  if (
    isThreadContinuationInFlight(thread.id) ||
    hasLiveThreadStartInFlight(thread.id)
  )
    return {
      ...base,
      pending: true,
      message: "Recovery is starting.",
    };

  const compaction =
    queued?.payloadKind === "retry" && thread.providerId === "codex"
      ? readAutoCompactionMetadata(deps.db, thread.id)
      : null;

  const basis = compaction?.basisSnapshot;

  const compactingRetry =
    basis?.retryQueuedMessageId !== undefined &&
    basis.retryQueuedMessageId === queued?.id;

  if (queued !== null && isQueuedContinuationPending(deps, thread, queued)) {
    if (
      compactingRetry &&
      compaction?.lastOutcome?.requestSequence !== basis.requestSequence
    )
      return {
        ...base,
        pending: true,
        action: "retry-queued",
        retryAttempt: queued.retryAttempt,
        model: queued.model,
        permissionMode: queued.permissionMode,
        message: "Compacting image history before retrying.",
      };

    const canRetryNow = queued.claimedAt === null && queued.claimToken === null;

    const wait = canRetryNow
      ? parseStoredQueuedThreadMessageWaitingOn(queued)
      : null;

    const hasScheduledWake =
      wait === null || wait.kind === "time" || wait.kind === "plugin";

    return {
      ...base,
      cause,
      pending: true,
      canRetryNow,
      action: "retry-queued",
      retryAt: canRetryNow && hasScheduledWake ? queued.sendAt : null,
      retryAttempt: queued.retryAttempt,
      model: queued.model,
      permissionMode: queued.permissionMode,
      message: canRetryNow
        ? queuedRecoveryMessage(queued, wait)
        : "Recovery is starting.",
    };
  }

  if (
    thread.status !== "error" &&
    !(thread.status === "idle" && queued?.failureReason && compactingRetry)
  )
    return base;

  /** A step the retry buttons cannot take for the user, or null so the banner shows the failure instead of restating its buttons. */
  const nextAction = compactRetry
    ? "Retry compacts the chat before continuing."
    : category === "unauthorized"
      ? "Sign in to your provider to continue."
      : category === "billing" || category === "budget-exceeded"
        ? "Check provider billing or budget to continue."
        : category === "policy" || category === "bad-request"
          ? "Revise the request to continue."
          : category === "context-window-exceeded"
            ? "Compact the chat or start a new one to continue."
            : null;

  const available = {
    ...base,
    cause,
    available: true,
    canRetryNow: true,
    message: nextAction,
  };

  if (queued !== null) {
    // INVARIANT: Only replace the legacy hint for the same failed compaction.
    const failureReason =
      compactingRetry &&
      queued.failureReason === COMPACTION_RETRY_FAILURE &&
      compaction?.lastOutcome?.state === "failed" &&
      compaction.lastOutcome.requestSequence === basis.requestSequence
        ? compactionRetryFailure(compaction.lastOutcome.reason)
        : queued.failureReason;

    return {
      ...available,
      action: "retry-queued",
      ...(failureReason === null
        ? {}
        : { message: `Recovery could not start: ${failureReason}` }),
    };
  }

  if (
    startup !== null &&
    startup.request.execution !== null &&
    startup.request.input.length > 0
  )
    return {
      ...available,
      action: "startup",
      ...(checkout
        ? {
            message: checkout.missingInputs?.length
              ? "Choose the missing files on this machine to continue."
              : "Check the saved checkout before continuing.",
            failureLabel: "Checkout needs attention",
          }
        : {}),
    };

  if (thread.environmentId === null)
    return {
      ...available,
      action: "unavailable",
      message:
        "The original workspace setup is unavailable. Choose a workspace or start a new chat.",
    };
  const environment = getEnvironment(deps.db, thread.environmentId);

  if (environment === undefined || environment === null)
    return {
      ...available,
      action: "unavailable",
      message: "This chat’s workspace is unavailable.",
    };

  if (environment.status === "destroyed") {
    const resolution = resolveThreadEnvironmentRestore(deps, { thread });

    return resolution.restorable
      ? { ...available, action: "restore-workspace" }
      : {
          ...available,
          action: "unavailable",
          message:
            "This workspace cannot be restored. Choose a workspace or start a new chat.",
        };
  }

  if (retryableFailure(deps, thread.id) !== null)
    return { ...available, action: "retry" };

  if (loadFailedTurn(deps.db, thread.id) !== null)
    return { ...available, action: "continue" };

  return {
    ...available,
    action: "unavailable",
    message:
      "The original request is unavailable. Send a message to continue this chat.",
  };
}

function queuedRecoveryMessage(
  queued: QueuedContinuation,
  wait: QueuedMessageWaitingOn | null,
): string {
  switch (wait?.kind) {
    case "host-offline":
      return `Automatic recovery is waiting for ${wait.hostName} to reconnect.`;
    case "host-away":
      return `Automatic recovery is waiting while ${wait.hostName} is Away.`;
    case "interaction":
      return "Automatic recovery is waiting for your reply.";
    case "bot-policy":
    case "plugin":
      return `Automatic recovery is held: ${wait.reason}`;
    case "server-update":
      return "Automatic recovery will continue after the Omnyo update.";
    case "superseded":
      return "A newer message overtook this retry. Send or delete the queued input.";
    case "provisioning":
      return "Automatic recovery is waiting for the workspace.";
    case "thread-busy":
    case "stopping":
    case "turn-starting":
      return "Automatic recovery is waiting for the current turn to stop.";
    case "time":
    case undefined:
      return queued.sendAt === null
        ? "Automatic recovery is queued."
        : `${queued.retryReason ?? "Automatic recovery"}. Next attempt scheduled${queued.retryAttempt === null ? "." : ` (attempt ${queued.retryAttempt}).`}`;
  }
}

function outcome(
  threadId: string,
  result: ThreadContinueResponse["outcome"],
  message: string | null = null,
  queuedMessageId: string | null = null,
): ThreadContinueResponse {
  return { threadId, outcome: result, queuedMessageId, message };
}

export async function recoverThreadCheckout(
  deps: ContinueDeps,
  thread: Thread,
  request: ThreadCheckoutRecoveryRequest,
  actor: InboxActor,
): Promise<ThreadCheckoutRecoveryResponse> {
  const threadId = thread.id;

  const response = (
    outcome: ThreadCheckoutRecoveryResponse["outcome"],
    message: string | null = null,
  ) => ({ threadId, outcome, message });

  assertOrdinaryThread(deps.db, threadId);
  assertInteractiveOnlyProviderAllowed(deps, {
    providerId: thread.providerId,
    actor,
  });

  if (
    hasLiveThreadStartInFlight(threadId) ||
    hasLiveThreadStopInFlight(threadId)
  )
    return response("busy");
  const release = acquireThreadContinuationAdmission(threadId);

  if (!release) return response("busy");

  try {
    await confirmThreadCheckout(deps, thread, request);
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status === 403 ||
      error.status === 404
    )
      throw error;

    if (error.status === 503 || error.status === 504 || error.status === 502)
      return response(
        "offline",
        "The machine could not verify the checkout. Reconnect and check again.",
      );

    return response(
      error.body.code === "checkout_changed" || error.status === 409
        ? "conflict"
        : "requires-choice",
      error.body.message,
    );
  } finally {
    release();
  }

  const continued = await continueThread(deps, threadId, { now: true, actor });

  switch (continued.outcome) {
    case "pending":
      return response("busy", continued.message);
    case "blocked":
      return response("requires-choice", continued.message);
    case "sent":
    case "queued":
      return response("resumed", continued.message);
  }
}

export async function continueThread(
  deps: ContinueDeps,
  threadId: string,
  request: { now?: boolean; model?: string; actor?: InboxActor } = {},
): Promise<ThreadContinueResponse> {
  assertOrdinaryThread(deps.db, threadId);
  const actor = request.actor ?? OWNER_ACTOR;
  const thread = getThread(deps.db, threadId);

  if (thread === undefined || thread === null)
    throw new ApiError(404, "thread_not_found", "Thread not found");

  assertInteractiveOnlyProviderAllowed(deps, {
    providerId: thread.providerId,
    actor,
  });

  const state = getThreadContinueState(deps, thread);

  if (
    state.pending &&
    (!state.canRetryNow || (!request.now && request.model === undefined))
  )
    return outcome(
      threadId,
      "pending",
      null,
      getQueuedThreadContinuation(deps.db, threadId)?.id ?? null,
    );

  if (
    !state.available &&
    !(state.canRetryNow && (request.now || request.model !== undefined))
  )
    return outcome(threadId, "blocked", "This chat is no longer errored.");

  if (state.action === "unavailable")
    return outcome(threadId, "blocked", state.message);

  if (state.action === "retry") {
    try {
      const result = await retryFailedTurn(deps, {
        thread,
        actor,
        request: {
          turnRequestId: null,
          sendAt: null,
          reason: "Continue",
          ...(request.model === undefined ? {} : { model: request.model }),
        },
      });

      return outcome(
        threadId,
        result.delivery,
        null,
        result.delivery === "queued" ? result.queuedMessageId : null,
      );
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.body.code === "retry_already_queued"
      )
        return outcome(threadId, "pending");

      if (error instanceof ApiError && error.status < 500)
        return outcome(threadId, "blocked", error.body.message);
      throw error;
    }
  }

  const release = acquireThreadContinuationAdmission(threadId);

  if (release === null) return outcome(threadId, "pending");

  try {
    if (state.action === "retry-queued") {
      const queued = getQueuedThreadContinuation(deps.db, threadId);

      if (
        queued === null ||
        queued.claimedAt !== null ||
        queued.claimToken !== null
      )
        return outcome(threadId, "pending");

      if (request.model !== undefined && request.model !== queued.model) {
        const original = toThreadQueuedMessage(queued);

        const execution = await buildExecutionOptions(
          deps,
          {
            model: request.model,
            reasoningLevel: original.reasoningLevel,
            serviceTier: original.serviceTier,
            permissionMode: original.permissionMode,
          },
          { threadId },
        );

        const env =
          thread.environmentId === null
            ? null
            : getEnvironment(deps.db, thread.environmentId);

        assertModelAllowedForProvider(deps, {
          hostId: env?.hostId ?? null,
          providerId: thread.providerId,
          model: execution.model,
          ...(env?.path != null ? { cwd: env.path } : {}),
          ...(thread.claudeProfileBinding == null
            ? {}
            : { claudeProfileId: thread.claudeProfileBinding.profileId }),
          ownerUserId: thread.ownerUserId,
        });

        const updated = updateQueuedThreadMessage(deps.db, deps.hub, {
          id: queued.id,
          threadId,
          expectedUpdatedAt: queued.updatedAt,
          content: original.content,
          execution: {
            model: execution.model,
            reasoningLevel: execution.reasoningLevel,
            serviceTier: execution.serviceTier,
            permissionMode: execution.permissionMode,
          },
        });

        if (updated.kind !== "updated") return outcome(threadId, "pending");
      }

      if (
        queued.failureReason !== null &&
        queued.payloadKind === "retry" &&
        thread.providerId === "codex" &&
        readAutoCompactionMetadata(deps.db, threadId).basisSnapshot
          ?.retryQueuedMessageId === queued.id
      )
        releaseFailurePauseForQueuedRecovery(deps, {
          threadId,
          queuedMessageId: queued.id,
        });

      const result =
        queued.failureReason === null && !state.pending
          ? await sendQueuedMessageHeldByFailurePause(deps, {
              threadId,
              queuedMessageId: queued.id,
            })
          : await sendQueuedMessageNow(deps, {
              threadId,
              queuedMessageId: queued.id,
              mode: "auto",
              overrideFailures: true,
            });

      if (result === null) return outcome(threadId, "pending");

      return outcome(
        threadId,
        result.delivery === "already-sent" ? "sent" : result.delivery,
        null,
        result.delivery === "queued" ? result.queuedMessage.id : null,
      );
    }

    const failed = retryableFailure(deps, threadId);

    const startup =
      state.action === "startup"
        ? readThreadProvisionContext(deps.db, threadId)
        : null;

    let currentThread = thread;

    if (state.action === "restore-workspace") {
      const resolution = resolveThreadEnvironmentRestore(deps, { thread });

      if (!resolution.restorable)
        return outcome(
          threadId,
          "blocked",
          "This workspace can no longer be restored.",
        );

      const restored = requestThreadEnvironmentRestore(deps, {
        thread,
        environment: resolution.target.environment,
        provider: {
          environmentProviderId: resolution.target.environmentProviderId,
          selection: resolution.target.selection,
        },
      });

      if (restored === null) return outcome(threadId, "pending");
      const reloaded = getThread(deps.db, threadId);

      if (reloaded === undefined || reloaded === null)
        throw new ApiError(404, "thread_not_found", "Thread not found");
      currentThread = reloaded;
      deps.hub.notifyThread(
        threadId,
        ["status-changed"],
        audienceForUser(reloaded.ownerUserId),
        buildThreadStatusChangeMetadata(deps, reloaded),
      );
      scheduleThreadProvisioningAdvance(deps, threadId);
    }

    const replay = startup?.request;
    const retry = failed === null ? null : retryChain(failed.request);
    let input: FailedTurnRetryPrompt;

    if (replay !== undefined) input = hiddenRetryInput(replay);
    else if (failed !== null)
      input = failedTurnRetryInput(deps, { threadId, failed });
    else
      input = {
        input: [
          {
            type: "text",
            text: "Please continue.",
            mentions: [],
            visibility: "agent-only",
          },
        ],
      };

    const execution =
      replay?.execution ??
      (failed !== null ? failedTurnRetryExecution(failed) : {});

    const dispatch: DispatchAttemptArgs = {
      thread: currentThread,
      payload: {
        mode: "queue-if-active",
        ...input,
        ...execution,
        ...(request.model === undefined ? {} : { model: request.model }),
      },
      source: { kind: "inline" },
      queuePayload:
        retry === null || replay !== undefined
          ? { kind: "continuation" }
          : {
              kind: "retry",
              retryOfTurnRequestId: retry.originalRequestId,
              attempt: retry.attemptNumber + 1,
              reason: "Continue",
            },
      pluginSubmission: null,
      systemNotice: null,
      origin: null,
      originPluginId: null,
      startedOnBehalfOf: null,
      trigger: "user",
    };

    if (retry !== null && replay === undefined)
      dispatch.retryOf = {
        requestId: retry.originalRequestId,
        attempt: retry.attemptNumber + 1,
      };
    const result = await attemptDispatch(deps, dispatch);

    if (result.kind === "queued")
      releaseFailurePauseForQueuedRecovery(deps, {
        threadId,
        queuedMessageId: result.entry.id,
      });

    return outcome(
      threadId,
      result.kind === "dispatched" ? "sent" : "queued",
      null,
      result.kind === "queued" ? result.entry.id : null,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status < 500)
      return outcome(threadId, "blocked", error.body.message);

    if (state.checkout && error instanceof ApiError)
      return outcome(
        threadId,
        "blocked",
        "The machine could not verify the checkout. Reconnect and check again.",
      );
    throw error;
  } finally {
    release();
  }
}

export function listThreadContinuations(
  deps: Pick<ContinueDeps, "db">,
  ownerUserId?: string,
) {
  return {
    threads: listErroredThreadsForContinuation(deps.db, ownerUserId).map(
      (thread) => getThreadContinueState(deps, thread),
    ),
  };
}

const CONTINUE_ALL_CONCURRENCY = 6;

export async function continueAllThreads(
  deps: ContinueDeps,
  actor: InboxActor = OWNER_ACTOR,
  ownerUserId?: string,
): Promise<ThreadContinueAllResponse> {
  const candidates = listErroredThreadsForContinuation(
    deps.db,
    ownerUserId,
  ).filter((thread) => {
    const state = getThreadContinueState(deps, thread);

    return state.available || state.canRetryNow;
  });

  const results: ThreadContinueResponse[] = [];

  for (
    let offset = 0;
    offset < candidates.length;
    offset += CONTINUE_ALL_CONCURRENCY
  ) {
    const batch = candidates.slice(offset, offset + CONTINUE_ALL_CONCURRENCY);

    const batchResults = await Promise.all(
      batch.map(async (thread) => {
        try {
          return await continueThread(deps, thread.id, { now: true, actor });
        } catch (error) {
          return outcome(
            thread.id,
            "blocked",
            error instanceof ApiError &&
              error.body.code === "interactive_only_provider"
              ? error.body.message
              : "This chat could not continue. Try it again individually.",
          );
        }
      }),
    );

    results.push(...batchResults);
  }

  return { results };
}
