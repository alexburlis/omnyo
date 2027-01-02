import { getReturnedStart, acceptsReturnedStart } from "./overflow-recovery.js";
import {
  canAdmitExplicitStart,
  diagnoseExplicitStartDeferral,
  prepareExplicitResume,
  withPendingOwnerSend,
  type ExplicitStart,
} from "./explicit-resume.js";
import {
  claimExplicitDispatch,
  clearExplicitWaitDeferral,
  getExplicitClaim,
  getOpenExplicitWait,
  prepareExplicitDispatch,
  recordExplicitWaitDeferral,
} from "../inbox/explicit-dispatch.js";
import { assertOrdinaryThread } from "./bot-guard.js";
import { stageThreadPreviews } from "./move-previews.js";
import { assertIdlePlacement } from "./idle-move-state.js";
import { checkWorkAttempt } from "./work-assignments.js";
import { messageSourceNotice } from "./message-source.js";
import {
  requestQueuedMachineReadiness,
  requestQueuedMessageDispatch,
} from "./queued-message-dispatch.js";
import {
  isHostUpdateDraining,
  isServerUpdateDraining,
  updateDrainWait,
} from "../system/server-update-drain.js";
import {
  cancelPreparingMachinePause,
  isMachineWaitingForExecution,
} from "../machines/lifecycle.js";
import { and, eq, inArray } from "drizzle-orm";
import {
  areQueuedThreadMessageClaimsActive,
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  createEventId,
  getEnvironment,
  getLastStoredTurnRequestEvent,
  getHost,
  type EnvironmentRow,
  type DbQueryConnection,
  getThread,
  isThreadQueueAutoSendPaused,
  listRunningThreads,
  threads,
  type ClaimedQueuedThreadMessageRow,
  type RunningThreadRow,
} from "@omnyo/db";
import {
  createStandaloneBuiltinCompactCommandInput,
  MACHINE_PING_MS,
  QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH,
  threadScope,
  promptInputSchema,
  type PromptInput,
  type QueuedMessagePayload,
  type QueuedMessageDeliveryMode,
  type QueuedMessageSystemNotice,
  type QueuedMessageWaitingOn,
  type ResolvedThreadExecutionOptions,
  startedOnBehalfOfSchema,
  type StartedOnBehalfOf,
  type Thread,
  type ThreadCreateOrigin,
  type ThreadMaintenanceKind,
  type ThreadQueuedMessage,
} from "@omnyo/domain";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import type { SendMessageRequest } from "@omnyo/server-contract";
import type {
  MessageDispatchHookContext,
  PluginDispatchEnvironmentIntent,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import {
  admitDispatch,
  claimRetryForRequest,
  markOwnerFailureOverride,
  recordRetryDecision,
  overridesOpenFailure,
  resolveFailuresForOverride,
} from "../inbox/engine.js";
import { linkDispatchedQueueRows } from "../inbox/waits.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { isHostConnected, requirePublicProject } from "../lib/entity-lookup.js";
import {
  NotificationBuffer,
  type BufferedTransaction,
} from "../lib/notification-buffer.js";
import {
  goneThreadEnvironmentDetails,
  throwThreadNotWritable,
} from "../lib/lifecycle-api-errors.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import {
  dispatchEnvironmentAndHost,
  dispatchExecutionSources,
  dispatchWaitReasonForPass,
  hasMessageDispatchHooks,
  noteDispatchRequeued,
  runMessageDispatchHookPass,
  type DispatchAttemptKind,
} from "./dispatch-hooks.js";
import {
  createQueuedMessageAutoSendPausedError,
  createQueuedMessageClaimLostError,
  recordQueuedMessageWait,
  settleQueueRowDispatched,
  stopPreemptableQueuedMessageClaims,
  type QueuedDispatchMessage,
} from "./queue-waits.js";
import { applyLoggedThreadLifecycleEventInTransaction } from "./lifecycle-outcome.js";
import { buildExecutionOptions } from "./thread-commands.js";
import {
  appendThreadEventInTransaction,
  getActiveTurnId,
  isActiveTurnMainRunIdle,
  isManualCompactionActive,
} from "./thread-events.js";
import { requireThreadCommandEnvironment } from "./thread-command-environment.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import {
  requestThreadProvision,
  scheduleThreadProvisioningAdvance,
} from "./thread-provisioning.js";
import {
  overflowReturnSchema,
  threadForkDescriptorSchema,
  threadProvisionEnvironmentIntentSchema,
} from "./thread-startup-store.js";
import {
  readThreadProvisionContext,
  readThreadStartupContextOfKind,
} from "./thread-startup-store.js";
import {
  buildThreadStatusChangeMetadata,
  toThreadResponseFromThread,
} from "./thread-runtime-display.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import { isPreStartThreadStatus } from "./thread-status.js";
import { queueInputForStartingTurn } from "./thread-turn-starting.js";
import {
  ensureThreadIsWritable,
  formatAgentThreadInput,
  resolveMessageSenderThreadId,
  sendThreadMessage,
  type SendThreadMessageTransactionPreflight,
} from "./thread-send.js";
import {
  resolveDispatchAuthor,
  type DispatchAuthor,
} from "./dispatch-author.js";
import type { TurnRequestRetryMarker } from "./thread-events.js";
import {
  assertCheckoutResumeCurrent,
  checkoutDispatchBlocker,
  checkoutForRequest,
  resumeCheckout,
  staleCheckout,
} from "./checkout-recovery.js";
import { hiddenRetryInput } from "./thread-startup-store.js";
import {
  existingOrigin,
  historyForMove,
  moveStillCurrent,
  takeExistingMove,
} from "./existing-overflow.js";
import { restoreInterruptedThreadStartupRequest } from "./thread-provisioning.js";
import { reportProvisioningNote } from "./thread-environment-placement.js";
import {
  buildTurnFailedEvent,
  CODEX_RELAY_IMAGE_OVERFLOW,
  loadFailedTurn,
  retryChain,
} from "./turn-failed.js";
import { readAutoCompactionMetadata } from "./maintenance-run.js";
import { markTurnTraceSpan } from "../system/turn-trace.js";
import {
  checkMachineReadinessForPreflight,
  toMachineReadinessApiError,
} from "../system/machine-readiness.js";

import {
  canRouteStart,
  overflowRoute,
  overflowHealth,
  overflowDestinationReady,
  overflowHookActive,
  referencesMachineFile,
  OVERFLOW_PLUGIN_ID,
} from "./automatic-overflow.js";
import {
  pinReturnedFollowUp,
  restoreOverflowStart,
} from "./overflow-return.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";

export const pendingThreadStartContextSchema = z.object({
  overflowReturn: overflowReturnSchema.optional(),
  environmentIntent: threadProvisionEnvironmentIntentSchema,
  fork: threadForkDescriptorSchema.nullable(),

  providerInput: z.array(promptInputSchema).optional(),
  startedOnBehalfOf: startedOnBehalfOfSchema.nullable(),
  titleProvided: z.boolean(),
  machinePinned: z.boolean().default(true),
  queueOnPressure: z.literal(true).optional(),
  unprofiled: z.literal(true).optional(),
  moveNote: z.string().min(1).max(200).nullable().default(null),
});

export type PendingThreadStartContext = z.infer<
  typeof pendingThreadStartContextSchema
>;

export function pendingStartPlacement(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  projectId: string,
  start: PendingThreadStartContext,
  input: readonly PromptInput[],
) {
  const intent = start.environmentIntent;

  if (
    start.overflowReturn ||
    (intent.type === "provider" && intent.automaticOrigin)
  )
    return "moved";

  return start.machinePinned ||
    start.fork !== null ||
    start.providerInput !== undefined ||
    !canRouteStart(deps.db, projectId, intent) ||
    input.some(referencesMachineFile)
    ? "pinned"
    : "movable";
}

export function readPendingThreadStartContext(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): PendingThreadStartContext | null {
  return readThreadStartupContextOfKind(
    deps.db,
    threadId,
    "pending",
    pendingThreadStartContextSchema,
  );
}

export function hostIdForEnvironmentIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  intent: PendingThreadStartContext["environmentIntent"],
): string | null {
  if (intent.type === "reuse") {
    return getEnvironment(deps.db, intent.environmentId)?.hostId ?? null;
  }

  return intent.machine.type === "existing" ? intent.machine.hostId : null;
}

function toPluginEnvironmentIntent(
  intent: PendingThreadStartContext["environmentIntent"],
): PluginDispatchEnvironmentIntent {
  switch (intent.type) {
    case "reuse":
      return { kind: "environment", environmentId: intent.environmentId };
    case "provider":
      return {
        kind: "provider",
        environmentProviderId: intent.environmentProviderId,
        machine: intent.machine,
        inputs: intent.inputs,
      };
  }
}

function intendedThreadIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): PendingThreadStartContext["environmentIntent"] | null {
  return (
    readThreadProvisionContext(deps.db, threadId)?.request.environmentIntent ??
    readPendingThreadStartContext(deps, threadId)?.environmentIntent ??
    null
  );
}

export function intendedThreadEnvironmentIntent(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  thread: Pick<Thread, "id" | "environmentId">,
): PluginDispatchEnvironmentIntent | null {
  if (thread.environmentId !== null) {
    return { kind: "environment", environmentId: thread.environmentId };
  }

  const intent = intendedThreadIntent(deps, thread.id);

  return intent === null ? null : toPluginEnvironmentIntent(intent);
}

export function intendedThreadHostId(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  threadId: string,
): string | null {
  const intent = intendedThreadIntent(deps, threadId);

  return intent === null ? null : hostIdForEnvironmentIntent(deps, intent);
}

export function threadTargetHostId(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  thread: Pick<Thread, "id" | "environmentId">,
): string | null {
  return thread.environmentId !== null
    ? (getEnvironment(deps.db, thread.environmentId)?.hostId ?? null)
    : intendedThreadHostId(deps, thread.id);
}

export function listRunningThreadsWithIntendedHosts(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "db">,
  ownerUserId?: string,
): RunningThreadRow[] {
  const rows = listRunningThreads(deps.db).map((row) =>
    row.hostId !== null
      ? row
      : { ...row, hostId: intendedThreadHostId(deps, row.id) },
  );

  if (ownerUserId === undefined || rows.length === 0) {
    return rows;
  }

  const ownedThreadIds = new Set(
    deps.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          inArray(
            threads.id,
            rows.map((row) => row.id),
          ),
          eq(threads.ownerUserId, ownerUserId),
        ),
      )
      .all()
      .map((row) => row.id),
  );

  return rows.filter((row) => ownedThreadIds.has(row.id));
}

export type DispatchAttemptSource =
  | {
      kind: "inline";
      beforeRequestAppend?: (tx: DbQueryConnection, requestId: string) => void;
    }
  | {
      kind: "drain";
      claimed: ClaimedQueuedThreadMessageRow[];
      respectManualStopPause: boolean;

      sendNow: boolean;
    }
  | {
      kind: "operation";
      environment: EnvironmentRow;
      maintenance?: ThreadMaintenanceKind;
      beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
      historyReplacement?: {
        forkSourceProviderThreadId: string | null;
        onCommandSettled?: () => void | Promise<void>;
      };
    };

export interface DispatchAttemptArgs {
  thread: Thread;
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] };
  source: DispatchAttemptSource;

  startContext?: PendingThreadStartContext;

  queuePayload: QueuedMessagePayload;
  pluginSubmission: MessageDispatchHookContext["experimental_submission"];
  systemNotice: QueuedMessageSystemNotice | null;
  retryOf?: TurnRequestRetryMarker;
  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;

  executionDefaults?: Parameters<typeof buildExecutionOptions>[2];
  trigger: "auto-dispatch" | "user";
}

type DispatchRunArgs = Omit<DispatchAttemptArgs, "source"> & {
  source:
    | DispatchAttemptSource
    | { kind: "explicit-resume"; start: ExplicitStart };
};

export type DispatchAttemptOutcome =
  | { kind: "dispatched" }
  | { kind: "queued"; entry: ThreadQueuedMessage; started?: "compaction" };

export function resolveDispatchAttemptKind(
  thread: Thread,
  mode: SendMessageRequest["mode"],
): DispatchAttemptKind {
  if (thread.status !== "active") return "start-turn";

  return mode === "steer" || mode === "steer-if-active" || mode === "auto"
    ? "join-turn"
    : "start-turn";
}

function dispatchStarter(
  args: DispatchRunArgs,
  author: { initiator: string },
  message: QueuedDispatchMessage,
  sendNow: boolean,
): "owner" | "owner-override" | "retry" | "other" {
  if (args.source.kind === "explicit-resume") return "other";

  if (args.retryOf !== undefined || args.queuePayload.kind === "retry")
    return "retry";

  if (args.queuePayload.kind === "continuation") return "owner-override";

  if (author.initiator !== "user" || message.systemNotice !== null)
    return "other";

  return sendNow ? "owner-override" : "owner";
}

type DispatchRunOutcome = DispatchAttemptOutcome | { kind: "deferred" };

function requireImmediateRequest(): never {
  throw new ApiError(
    409,
    "thread_request_deferred",
    "The chat request needs a ready thread. No request was sent.",
  );
}

export async function dispatchExplicitResume(
  deps: LoggedPendingInteractionWorkSessionDeps,
  threadId: string,
): Promise<"dispatched" | "deferred"> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (getReturnedStart(deps.db, threadId)) return "deferred";

      const previousWaitingOn =
        getOpenExplicitWait(deps.db, threadId)?.explicitWaitingOn ?? null;

      const prepared = prepareExplicitResume(deps, threadId);

      if (!prepared) {
        const wait = getOpenExplicitWait(deps.db, threadId);

        if (
          wait &&
          (wait.explicitPhase === "waiting" || wait.explicitPhase === "claimed")
        ) {
          const kind = getExplicitClaim(deps.db, threadId)?.kind ?? "automatic";
          const now = Date.now();

          const ready = prepareExplicitDispatch(deps.db, {
            deps,
            threadId,
            kind,
            now,
          });

          if (ready.kind === "prepared") {
            const thread = getThread(deps.db, threadId);

            const waitingOn = thread
              ? diagnoseExplicitStartDeferral(deps, deps.db, thread, kind, now)
              : null;

            if (waitingOn !== null) {
              recordExplicitWaitDeferral(deps, {
                threadId,
                waitId: ready.waitId,
                generation: ready.generation,
                waitingOn,
                sendAt: null,
                now,
              });
            }
          } else if (
            ready.kind === "blocked" &&
            wait.explicitWaitingOn != null
          ) {
            clearExplicitWaitDeferral(deps, {
              threadId,
              waitId: wait.id,
              now,
            });
          }
        }

        return "deferred";
      }

      const outcome = await runDispatchAttempt(
        deps,
        {
          thread: prepared.thread,
          payload: prepared.payload,
          source: { kind: "explicit-resume", start: prepared.start },
          queuePayload: { kind: "inline" },
          pluginSubmission: null,
          systemNotice: null,
          origin: null,
          originPluginId: null,
          startedOnBehalfOf: null,
          trigger: "auto-dispatch",
        },
        { deliveryMode: "queue", reattempted: false },
      );

      if (outcome.kind === "queued")
        throw new Error("An explicit resume cannot be queued");

      if (outcome.kind === "dispatched" && previousWaitingOn !== null) {
        deps.logger.info(
          {
            threadId,
            waitId: prepared.start.prepared.waitId,
            previousWaitingOn,
          },
          "Explicit wait resume admitted after deferral",
        );
      }

      return outcome.kind;
    } catch (error) {
      if (error instanceof DispatchThreadStatusChangedError) continue;

      if (!(error instanceof ApiError)) throw error;
      deps.logger.info(
        { threadId, code: error.body.code },
        "Explicit wait admission deferred",
      );

      return "deferred";
    }
  }

  return "deferred";
}

export function attemptDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchAttemptArgs,
): Promise<DispatchAttemptOutcome> {
  const dispatch = async (): Promise<DispatchAttemptOutcome> => {
    const result = await runDispatchAttempt(deps, args, {
      deliveryMode: deliveryModeForSendMode(args.payload.mode),
      reattempted: false,
    });

    if (result.kind === "deferred")
      throw new Error("Only explicit resumes defer without queueing");

    return result;
  };

  return args.source.kind === "inline" &&
    args.trigger === "user" &&
    args.payload.senderThreadId == null &&
    args.systemNotice === null &&
    args.retryOf === undefined &&
    args.queuePayload.kind === "inline" &&
    args.startedOnBehalfOf === null &&
    (args.payload.sendAt ?? 0) <= Date.now() &&
    messageSourceNotice(args.payload.messageSource, null) === null
    ? withPendingOwnerSend(deps, args.thread.id, dispatch)
    : dispatch();
}

function deliveryModeForSendMode(
  mode: SendMessageRequest["mode"],
): QueuedMessageDeliveryMode {
  return mode === "queue-if-active" || mode === "start" ? "queue" : "steer";
}

async function runOperationDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchRunArgs,
  source: Extract<DispatchAttemptSource, { kind: "operation" }>,
): Promise<DispatchAttemptOutcome> {
  await sendThreadMessage(deps, {
    environment: source.environment,
    payload: args.payload,
    thread: args.thread,
    trigger: args.trigger,
    ...(source.maintenance !== undefined
      ? { maintenance: source.maintenance }
      : {}),
    ...(source.beforeAppendInTransaction !== undefined
      ? { beforeAppendInTransaction: source.beforeAppendInTransaction }
      : {}),
    ...(source.historyReplacement !== undefined
      ? { historyReplacement: source.historyReplacement }
      : {}),
  });

  return { kind: "dispatched" };
}

interface DispatchAttemptRun {
  deliveryMode: QueuedMessageDeliveryMode;
  reattempted: boolean;
}

async function runDispatchAttempt(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchRunArgs,
  run: DispatchAttemptRun,
): Promise<DispatchRunOutcome> {
  const { thread } = args;
  assertOrdinaryThread(
    deps.db,
    thread.id,
    args.source.kind === "drain" &&
      args.source.claimed.some(
        (r) => r.protectionScopeJson !== null || r.protectionDigest !== null,
      ),
  );
  checkWorkAttempt(deps.db, thread.id);

  let { payload } = args;

  if (thread.status === "idle")
    assertIdlePlacement(deps.db, thread, payload.expectedEnvironmentId);

  if (
    (args.source.kind === "operation" || payload.compactFirst) &&
    getExplicitClaim(deps.db, thread.id)
  )
    throw new ApiError(
      409,
      "turn_start_pending",
      "Wait until pending delivery has been reconciled",
    );

  if (args.source.kind === "operation") {
    if (getReturnedStart(deps.db, thread.id)) requireImmediateRequest();

    return runOperationDispatch(deps, args, args.source);
  }

  const explicit =
    args.source.kind === "explicit-resume" ? args.source.start : null;

  const needsImmediateRequest =
    args.source.kind === "inline" ? args.source.beforeRequestAppend : undefined;

  if (needsImmediateRequest) {
    const environment =
      thread.environmentId && getEnvironment(deps.db, thread.environmentId);

    if (
      !environment ||
      environment.status !== "ready" ||
      !environment.path ||
      payload.compactFirst ||
      isPreStartThreadStatus(thread.status) ||
      (thread.status === "active" && getActiveTurnId(deps, thread.id) === null)
    )
      requireImmediateRequest();
  }

  ensureThreadIsWritable(thread, true);
  assertThreadHostAcceptsWork(deps.db, thread, deps.config, deps.hub);

  if (
    payload.mode === "queue-if-active" &&
    isActiveTurnMainRunIdle(deps, thread)
  ) {
    payload = {
      ...payload,
      mode: args.source.kind === "drain" ? "auto" : "steer-if-active",
    };
    args = { ...args, payload };
  }

  const retryingSetup =
    args.queuePayload.kind === "continuation" ||
    args.queuePayload.kind === "retry" ||
    args.retryOf !== undefined;

  const saved =
    (thread.status === "error" || thread.status === "idle") &&
    args.systemNotice === null &&
    !explicit &&
    !needsImmediateRequest
      ? readThreadProvisionContext(deps.db, thread.id)
      : null;

  const checkout = saved && checkoutForRequest(saved.request);

  if (thread.status === "error" && retryingSetup) {
    const blocker = checkoutDispatchBlocker(deps.db, thread.id, saved);

    if (blocker) throw new ApiError(409, "checkout_dispatch_blocked", blocker);
  }

  const recovery =
    saved && checkout
      ? await resumeCheckout(deps, thread, saved, checkout)
      : null;

  if (recovery && retryingSetup) {
    const extra =
      args.source.kind === "drain" ? payload.inputGroups?.slice(1) : undefined;

    payload = {
      ...payload,
      ...hiddenRetryInput(recovery.context.request, extra),
    };
    args = { ...args, payload };
  }

  if (
    !(recovery && retryingSetup) &&
    args.trigger === "user" &&
    args.source.kind === "inline"
  ) {
    const input = await resolvePromptAttachmentReferences({
      threadId: thread.id,
      db: deps.db,
      dataDir: deps.config.dataDir,
      input: payload.input,
      projectId: thread.projectId,
      hostId: threadTargetHostId(deps, thread),
      ownerUserId: getThread(deps.db, thread.id)?.ownerUserId,
    });

    payload = { ...payload, input };
    args = { ...args, payload };
  }

  const senderThreadId = resolveMessageSenderThreadId(deps, {
    ...(payload.senderThreadId !== undefined
      ? { senderThreadId: payload.senderThreadId }
      : {}),
    targetThread: thread,
  });

  const systemNotice = args.systemNotice;

  const interruptedStartupRequest =
    recovery?.context.request ??
    (!explicit &&
    !needsImmediateRequest &&
    systemNotice === null &&
    (thread.status === "error" || thread.status === "idle") &&
    thread.environmentId === null
      ? await restoreInterruptedThreadStartupRequest(deps, thread.id)
      : null);

  const eligible =
    !explicit &&
    !needsImmediateRequest &&
    !saved &&
    !systemNotice &&
    !senderThreadId &&
    !args.startedOnBehalfOf &&
    !payload.compactFirst &&
    payload.input.length > 0 &&
    payload.input.every(
      (block) => block.type === "text" && !block.mentions?.length,
    )
      ? existingOrigin(deps, thread)
      : null;

  const proposal =
    eligible &&
    args.source.kind === "drain" &&
    !args.source.sendNow &&
    args.source.claimed.length === 1
      ? takeExistingMove(deps, thread, args.source.claimed[0]!)
      : null;

  const history = proposal
    ? historyForMove(deps.db, thread, proposal.source.seq)
    : null;

  const move = history ? proposal : null;

  const followStart =
    move && history
      ? { ...move.context, providerInput: [history, ...payload.input] }
      : null;

  const firstDispatch =
    systemNotice === null &&
    (thread.status === "pending" ||
      interruptedStartupRequest !== null ||
      followStart !== null);

  if (needsImmediateRequest && firstDispatch) requireImmediateRequest();

  const retryStartContext: PendingThreadStartContext | null =
    interruptedStartupRequest === null
      ? null
      : {
          environmentIntent: interruptedStartupRequest.environmentIntent,
          fork: interruptedStartupRequest.fork,
          startedOnBehalfOf: args.startedOnBehalfOf,
          titleProvided: interruptedStartupRequest.titleProvided,
          machinePinned: true,
          moveNote: null,
        };

  const pendingStart = firstDispatch
    ? (followStart ??
      args.startContext ??
      retryStartContext ??
      readPendingThreadStartContext(deps, thread.id))
    : null;

  const startIntent = pendingStart?.environmentIntent;

  const automaticOrigin =
    startIntent?.type === "provider" ? startIntent.automaticOrigin : undefined;

  const startHost = startIntent
    ? hostIdForEnvironmentIntent(deps, startIntent)
    : null;

  const startPlacement = !pendingStart
    ? eligible
      ? "movable"
      : undefined
    : pendingStartPlacement(
        deps,
        thread.projectId,
        pendingStart,
        payload.input,
      );

  const author = resolveDispatchAuthor({
    retrying:
      args.retryOf !== undefined || args.queuePayload.kind === "continuation",
    systemNotice: systemNotice !== null || explicit?.kind === "automatic",
    senderThreadId,
    startedOnBehalfOf: args.startedOnBehalfOf,
  });

  const claimed = args.source.kind === "drain" ? args.source.claimed : null;

  const sendNow =
    args.source.kind === "drain"
      ? args.source.sendNow
      : payload.sendNow === true;

  const respectManualStopPause =
    args.source.kind === "drain" && args.source.respectManualStopPause;

  const attempt = resolveDispatchAttemptKind(thread, payload.mode);

  const execution = await buildExecutionOptions(
    deps,
    payload,
    args.executionDefaults ?? { threadId: thread.id },
  );

  if (payload.compactFirst) {
    const { compactFirst: _compactFirst, ...request } = payload;
    const currentThread = getThread(deps.db, thread.id);

    if (currentThread === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }

    if (currentThread.status !== "active") {
      await compactThreadContext(deps, currentThread);
    }

    payload = request;
    args = { ...args, payload };
  }

  const resolvedPayload = resolveExecutionIntoPayload(payload, execution);

  const queuedMessage: QueuedDispatchMessage = {
    input: payload.input,
    execution,
    senderThreadId,
    origin: args.origin,
    originPluginId: args.originPluginId,
    requestedBy: args.startedOnBehalfOf,
    payload: args.queuePayload,
    systemNotice:
      systemNotice ??
      messageSourceNotice(payload.messageSource, senderThreadId),
    deliveryMode: run.deliveryMode,
  };

  const waitOn = (
    waitingOn: QueuedMessageWaitingOn,
    sendAt: number | null,
  ): DispatchRunOutcome => {
    if (explicit) {
      const recorded = recordExplicitWaitDeferral(deps, {
        threadId: thread.id,
        waitId: explicit.prepared.waitId,
        generation: explicit.prepared.generation,
        waitingOn,
        sendAt,
      });

      if (
        waitingOn.kind === "plugin" &&
        recorded.previousWaitingOn?.kind === "plugin" &&
        recorded.previousWaitingOn.pluginId === waitingOn.pluginId
      ) {
        noteDispatchRequeued(thread.id, waitingOn.pluginId);
      }

      return { kind: "deferred" };
    }

    if (needsImmediateRequest) requireImmediateRequest();

    if (thread.status === "idle")
      assertIdlePlacement(deps.db, thread, payload.expectedEnvironmentId);

    const entry = recordQueuedMessageWait(
      { db: deps.db, hub: deps.hub, hostSessions: deps.hub },
      {
        thread,
        message: queuedMessage,
        waitingOn,
        sendAt:
          !sendNow && (payload.sendAt ?? 0) > Date.now()
            ? Math.max(payload.sendAt ?? 0, sendAt ?? 0)
            : sendAt,
        claimed,
      },
    );

    if (entry === null) {
      return { kind: "dispatched" };
    }

    return { kind: "queued", entry };
  };

  const owner =
    !explicit &&
    author.initiator === "user" &&
    queuedMessage.systemNotice === null &&
    args.queuePayload.kind === "inline" &&
    args.retryOf === undefined;

  const admitted: { value: PendingThreadAdmission | null } = {
    value: null,
  };

  const continued: {
    outcome: DispatchRunOutcome | null;
    reattemptThread: Thread | null;
  } = {
    outcome: null,
    reattemptThread: null,
  };

  let didForceRefreshReadiness = false;

  const returnToOrigin = () => {
    const original = pendingStart?.overflowReturn;

    if (!original || !claimed?.length || admitted.value) return false;

    const restored = deps.db.transaction(
      (db) => {
        const current = getThread(db, thread.id);

        if (
          !current ||
          current.status !== thread.status ||
          current.archivedAt !== null ||
          current.deletedAt !== null ||
          current.environmentId !== thread.environmentId ||
          !areQueuedThreadMessageClaimsActive(db, claimed)
        )
          return false;

        if (original.kind === "start") {
          const saved = readThreadStartupContextOfKind(
            db,
            thread.id,
            "pending",
            pendingThreadStartContextSchema,
          );

          if (
            !saved ||
            saved.overflowReturn?.kind !== "start" ||
            JSON.stringify(saved.environmentIntent) !==
              JSON.stringify(startIntent)
          )
            return false;
          restoreOverflowStart(
            db,
            thread.id,
            saved.overflowReturn,
            saved.titleProvided,
            saved.startedOnBehalfOf,
          );
        } else {
          pinReturnedFollowUp(db, thread.id, claimed[0]!.id);
        }

        return true;
      },
      { behavior: "immediate" },
    );

    if (!restored) return false;
    deps.hub.notifyThread(
      thread.id,
      ["environment-changed", "queue-changed"],
      audienceForThread(deps.db, thread.id),
    );
    continued.reattemptThread = getThread(deps.db, thread.id);

    return true;
  };

  const failedDestination = () =>
    pendingStart?.overflowReturn &&
    startHost &&
    !overflowDestinationReady(deps, startHost) &&
    returnToOrigin();

  const continueThroughCoreWaits = async (): Promise<void> => {
    if (failedDestination()) return;

    if (thread.status === "idle")
      assertIdlePlacement(deps.db, thread, payload.expectedEnvironmentId);

    if (recovery) assertCheckoutResumeCurrent(deps.db, thread, recovery);

    if (claimed !== null && !sendNow) {
      stopPreemptableQueuedMessageClaims(claimed);

      if (!areQueuedThreadMessageClaimsActive(deps.db, claimed)) {
        throw createQueuedMessageClaimLostError();
      }
    }

    const sendAt = payload.sendAt ?? null;

    if (!sendNow && sendAt !== null && sendAt > Date.now()) {
      continued.outcome = waitOn({ kind: "time" }, sendAt);

      return;
    }

    if (thread.status === "stopping") {
      continued.outcome = waitOn({ kind: "stopping" }, null);

      return;
    }

    const currentThread = getThread(deps.db, thread.id);

    if (currentThread === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }

    if (
      currentThread.status !== thread.status ||
      currentThread.environmentId !== thread.environmentId ||
      currentThread.archivedAt !== thread.archivedAt ||
      currentThread.deletedAt !== thread.deletedAt
    ) {
      continued.reattemptThread = currentThread;

      return;
    }

    if (systemNotice !== null && thread.environmentId === null) {
      continued.outcome = waitOn({ kind: "provisioning" }, null);

      return;
    }

    const pending = explicit ? null : getExplicitClaim(deps.db, thread.id);

    if (
      pending &&
      !(owner && pending.kind === "automatic" && pending.delivery === "unsent")
    ) {
      continued.outcome = waitOn({ kind: "turn-starting" }, null);

      return;
    }

    if (thread.status === "active" && payload.mode === "start") {
      throwThreadNotWritable(
        thread,
        "already_active",
        "Thread is already active",
      );
    }

    if (
      args.source.kind === "inline" ||
      explicit ||
      (claimed?.some((row) => overridesOpenFailure(deps.db, row)) ?? false)
    ) {
      const starter = dispatchStarter(args, author, queuedMessage, sendNow);

      if (
        admitDispatch(deps.db, { threadId: thread.id, starter }) === "pause"
      ) {
        continued.outcome = waitOn({ kind: "thread-busy" }, null);

        return;
      }

      if (starter === "owner" || starter === "owner-override")
        resolveFailuresForOverride(deps.db, {
          threadId: thread.id,
          now: Date.now(),
          by: "owner",
        });
    }

    const { environment: dispatchEnvironment, host: dispatchHost } =
      dispatchEnvironmentAndHost(deps, thread.environmentId);

    if (
      dispatchHost !== null &&
      isMachineWaitingForExecution(deps, dispatchHost.id)
    ) {
      cancelPreparingMachinePause(deps, dispatchHost.id);
      continued.outcome = waitOn(
        { kind: "host-offline", hostName: dispatchHost.name },
        null,
      );
      requestQueuedMachineReadiness(deps, dispatchHost.id);

      return;
    }

    const targetHostId = dispatchHost?.id ?? threadTargetHostId(deps, thread);

    if (
      thread.status === "idle" ||
      thread.status === "pending" ||
      thread.status === "error"
    ) {
      const targetHost =
        targetHostId === null ? null : getHost(deps.db, targetHostId);

      if (targetHost !== null && targetHost.availability === "away") {
        continued.outcome = waitOn(
          { kind: "host-away", hostName: targetHost.name },
          null,
        );

        return;
      }
    }

    const updateHostId = move?.target ?? targetHostId;

    if (isHostUpdateDraining(deps, updateHostId)) {
      continued.outcome = waitOn(updateDrainWait(deps.db, updateHostId), null);

      return;
    }

    if (
      thread.status === "active" &&
      (attempt === "start-turn" ||
        (run.deliveryMode === "queue" &&
          !isActiveTurnMainRunIdle(deps, currentThread)))
    ) {
      continued.outcome = waitOn({ kind: "thread-busy" }, null);

      return;
    }

    if (
      (thread.status === "idle" ||
        thread.status === "pending" ||
        thread.status === "error") &&
      isServerUpdateDraining(deps)
    ) {
      continued.outcome = waitOn(updateDrainWait(deps.db), null);

      return;
    }

    if (
      dispatchEnvironment !== null &&
      goneThreadEnvironmentDetails(dispatchEnvironment) === null &&
      dispatchHost !== null &&
      !deps.hub.hasDaemonForHost(dispatchHost.id)
    ) {
      continued.outcome = waitOn(
        { kind: "host-offline", hostName: dispatchHost.name },
        null,
      );

      return;
    }

    if (payload.mode !== "start" && isManualCompactionActive(deps, thread)) {
      continued.outcome = waitOn({ kind: "thread-busy" }, null);

      return;
    }

    if (
      currentThread.status === "active" &&
      resolveDispatchAttemptKind(currentThread, payload.mode) === "join-turn" &&
      getActiveTurnId(deps, thread.id) === null
    ) {
      if (needsImmediateRequest) requireImmediateRequest();

      const outcome = queueInputForStartingTurn(deps, {
        claimed,
        input: queuedMessage,
        threadId: thread.id,
      });

      if (outcome.kind === "queued" || outcome.kind === "dispatched") {
        continued.outcome = outcome;

        return;
      }

      if (outcome.kind === "retry") {
        continued.reattemptThread = outcome.thread;

        return;
      }
    }

    if (!firstDispatch && isPreStartThreadStatus(thread.status)) {
      continued.outcome = waitOn({ kind: "provisioning" }, null);

      return;
    }

    if (
      (payload.mode !== "start" || explicit) &&
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      continued.outcome = waitOn({ kind: "interaction" }, null);

      return;
    }

    if (firstDispatch) {
      if (startHost !== null) {
        if (automaticOrigin !== undefined) {
          const ownerUserId = getThread(deps.db, thread.id)?.ownerUserId;

          if (
            !ownerUserId ||
            !overflowHookActive() ||
            overflowRoute(deps.db, automaticOrigin, startHost).kind !==
              "explicit"
          ) {
            throw new ApiError(
              409,
              "placement_refused",
              "Overflow permission changed. Choose a machine for this chat.",
            );
          }

          for (const hostId of [automaticOrigin, startHost])
            assertHostAllowsExecutionForUser(deps, {
              hostId,
              ownerUserId,
              ownerOnly: true,
            });
        }

        if (!sendNow) {
          const routing =
            automaticOrigin !== undefined ||
            (startPlacement === "movable" &&
              overflowHookActive() &&
              overflowRoute(deps.db, startHost).kind === "explicit");

          if (routing) {
            const health = overflowHealth(deps, startHost);

            if (
              health.status === "busy" ||
              health.status === "degraded" ||
              (automaticOrigin !== undefined && health.status !== "healthy")
            ) {
              continued.outcome = waitOn(
                {
                  kind: "plugin",
                  pluginId: OVERFLOW_PLUGIN_ID,
                  reason: "Waiting for a machine with free capacity",
                },
                Date.now() + 10_000,
              );

              return;
            }
          }

          if (!pendingStart?.queueOnPressure)
            deps.hub.machineHealth.assertCanStart(startHost);
        }

        const ownerUserId = getThread(deps.db, thread.id)?.ownerUserId;

        const shouldForceRefresh =
          args.retryOf !== undefined &&
          automaticOrigin === undefined &&
          !didForceRefreshReadiness;

        didForceRefreshReadiness = true;

        const readiness = await checkMachineReadinessForPreflight(deps, {
          hostId: startHost,
          providerId: thread.providerId,
          ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
          claudeProfileBinding: thread.claudeProfileBinding ?? null,
          ...(shouldForceRefresh ? { forceRefresh: true } : {}),
        });

        if (readiness.kind === "blocked_actionable") {
          throw toMachineReadinessApiError(readiness, {
            hostId: startHost,
            providerId: thread.providerId,
            ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
            claudeProfileId: thread.claudeProfileBinding?.profileId ?? null,
          });
        }

        if (readiness.kind === "provisioning") {
          if (needsImmediateRequest) {
            throw toMachineReadinessApiError(readiness, {
              hostId: startHost,
              providerId: thread.providerId,
              ...(ownerUserId === undefined
                ? {}
                : { actorUserId: ownerUserId }),
              claudeProfileId: thread.claudeProfileBinding?.profileId ?? null,
            });
          }

          continued.outcome = waitOn(
            { kind: "provisioning" },
            Date.now() + 5_000,
          );

          return;
        }
      }

      const admission = await admitPendingThread(deps, {
        author,
        claimed,
        sendNow,
        ownerUserId: currentThread.ownerUserId,
        payload:
          senderThreadId === null
            ? resolvedPayload
            : {
                ...resolvedPayload,
                input: formatAgentThreadInput({
                  input: resolvedPayload.input,
                  senderThreadId,
                }),
              },
        respectManualStopPause,
        retryOf: args.retryOf,
        startContext: followStart ?? args.startContext ?? retryStartContext,
        move,
        recovery,
        replay: retryingSetup,
        thread,
      });

      if (admission?.kind === "wait") {
        continued.outcome = waitOn(admission.waitingOn, admission.sendAt);

        return;
      }

      admitted.value = admission;

      if (admission === null) {
        if (recovery) throw staleCheckout();
        const current = getThread(deps.db, thread.id);
        continued.reattemptThread = current;
      }
    }
  };

  const checkAdmission = async () => {
    if (failedDestination()) return;

    if (
      !acceptsReturnedStart(
        getReturnedStart(deps.db, thread.id),
        claimed?.[0]?.id,
      )
    ) {
      continued.outcome = waitOn({ kind: "thread-busy" }, null);

      return;
    }

    if (sendNow || !hasMessageDispatchHooks()) {
      await continueThroughCoreWaits();

      return;
    }

    const outcome = await runMessageDispatchHookPass(deps, {
      ...(startPlacement ? { startPlacement } : {}),
      thread,
      threadResponse: toThreadResponseFromThread(deps, { thread }),
      project: requirePublicProject(deps.db, thread.projectId),
      environmentId: move ? null : thread.environmentId,
      intendedHostId: move
        ? move.target
        : thread.environmentId !== null
          ? null
          : intendedThreadHostId(deps, thread.id),
      environmentIntent: move
        ? toPluginEnvironmentIntent(move.context.environmentIntent)
        : intendedThreadEnvironmentIntent(deps, thread),
      input: explicit?.kind === "automatic" ? [] : payload.input,
      requestedExecution: {
        providerId: thread.providerId,
        model: execution.model,
        reasoningLevel: execution.reasoningLevel,
        serviceTier: execution.serviceTier,
        permissionMode: execution.permissionMode,
      },
      executionSources: dispatchExecutionSources(
        payload.executionInputSources ?? {},
      ),
      attempt,
      initiator: author.initiator,
      senderThreadId: author.senderThreadId,
      origin: args.origin,
      originPluginId: args.originPluginId,
      startedOnBehalfOf: args.startedOnBehalfOf,
      parentThreadId: thread.parentThreadId,
      queuedMessages: claimed?.map(toThreadQueuedMessage) ?? [],
      pluginSubmission: args.pluginSubmission,
      continueAfterHooks: continueThroughCoreWaits,
    });

    if (outcome.kind === "wait") {
      if (failedDestination()) return;

      const held = waitOn(
        {
          kind: "plugin",
          pluginId: outcome.waiter.pluginId,
          reason: dispatchWaitReasonForPass(outcome),
        },
        outcome.waiter.sendAt,
      );

      if (claimed !== null && held.kind === "queued") {
        noteDispatchRequeued(thread.id, outcome.waiter.pluginId);
      }

      if (
        held.kind === "queued" &&
        args.source.kind === "inline" &&
        (payload.sendAt ?? 0) <= Date.now() &&
        dispatchStarter(args, author, queuedMessage, sendNow) === "owner"
      )
        markOwnerFailureOverride(deps.db, {
          threadId: thread.id,
          queuedMessageId: held.entry.id,
        });

      continued.outcome = held;
    }
  };

  try {
    await checkAdmission();
  } catch (error) {
    if (!(error instanceof ApiError) || !returnToOrigin()) throw error;
    deps.logger.warn(
      { threadId: thread.id, hostId: startHost, code: error.body.code },
      "Overflow admission failed, returning to original queue",
    );
  }

  if (continued.outcome !== null) {
    return continued.outcome;
  }

  if (continued.reattemptThread !== null) {
    return reattemptDispatchForThreadChange(
      deps,
      args,
      continued.reattemptThread,
      run,
      waitOn,
    );
  }

  if (firstDispatch) {
    const admission = admitted.value;

    if (admission === null) {
      const current = getThread(deps.db, thread.id);

      return reattemptDispatchForThreadChange(deps, args, current, run, waitOn);
    }

    await launchAdmittedThread(deps, admission);

    return { kind: "dispatched" };
  }

  if (
    args.retryOf &&
    thread.providerId === "codex" &&
    (thread.status === "error" || thread.status === "idle")
  ) {
    const snapshot = readAutoCompactionMetadata(deps.db, thread.id);
    const retryId = claimed?.[0]?.id;

    const repeatCompact =
      retryId !== undefined &&
      snapshot.basisSnapshot?.retryQueuedMessageId === retryId &&
      (snapshot.lastOutcome?.requestSequence !==
        snapshot.basisSnapshot.requestSequence ||
        snapshot.lastOutcome.state !== "done");

    const failed = loadFailedTurn(deps.db, thread.id);

    if (
      failed &&
      ((repeatCompact &&
        snapshot.basisSnapshot?.requestSequence === failed.requestSequence) ||
        (thread.status === "error" &&
          retryChain(failed.request).originalRequestId ===
            args.retryOf.requestId &&
          buildTurnFailedEvent(deps.db, thread.id)?.errorInfo?.providerCode ===
            CODEX_RELAY_IMAGE_OVERFLOW))
    ) {
      const pending: { entry?: ThreadQueuedMessage } = {};
      await compactThreadContext(deps, thread, {
        maintenance: "auto-compaction",
        execution,
        beforeAppendInTransaction: ({ tx, notifications }) => {
          if (
            getThread(tx, thread.id)?.status !== thread.status ||
            getLastStoredTurnRequestEvent(tx, thread.id)?.sequence !==
              failed.requestSequence ||
            (claimed && !areQueuedThreadMessageClaimsActive(tx, claimed))
          ) {
            throw createQueuedMessageClaimLostError();
          }

          if (
            respectManualStopPause &&
            isThreadQueueAutoSendPaused(tx, thread.id)
          ) {
            throw createQueuedMessageAutoSendPausedError();
          }

          if (thread.status === "idle")
            assertIdlePlacement(tx, thread, payload.expectedEnvironmentId);

          const entry = recordQueuedMessageWait(
            { db: tx, hub: notifications, hostSessions: deps.hub },
            {
              thread,
              message: queuedMessage,
              waitingOn: { kind: "thread-busy" },
              sendAt: null,
              claimed,
            },
          );

          if (!entry) throw createQueuedMessageClaimLostError();
          recordRetryDecision(tx, {
            threadId: thread.id,
            retryQueuedMessageId: entry.id,
            now: Date.now(),
          });
          pending.entry = entry;

          return { retryQueuedMessageId: entry.id };
        },
      });

      if (!pending.entry) throw createQueuedMessageClaimLostError();

      return { kind: "queued", entry: pending.entry, started: "compaction" };
    }
  }

  markTurnTraceSpan("dispatch.checkpoint.done");
  const environment = await requireThreadCommandEnvironment(deps, { thread });

  if (
    args.source.kind !== "operation" ||
    args.source.maintenance === undefined
  ) {
    const ownerUserId = getThread(deps.db, thread.id)?.ownerUserId;

    const shouldForceRefresh =
      args.retryOf !== undefined && !didForceRefreshReadiness;

    didForceRefreshReadiness = true;

    const readiness = await checkMachineReadinessForPreflight(deps, {
      hostId: environment.hostId,
      providerId: thread.providerId,
      ...(environment.path ? { cwd: environment.path } : {}),
      ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
      claudeProfileBinding: thread.claudeProfileBinding ?? null,
      ...(shouldForceRefresh ? { forceRefresh: true } : {}),
    });

    if (readiness.kind === "blocked_actionable") {
      throw toMachineReadinessApiError(readiness, {
        hostId: environment.hostId,
        providerId: thread.providerId,
        ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
        claudeProfileId: thread.claudeProfileBinding?.profileId ?? null,
      });
    }

    if (readiness.kind === "provisioning") {
      if (needsImmediateRequest) {
        throw toMachineReadinessApiError(readiness, {
          hostId: environment.hostId,
          providerId: thread.providerId,
          ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
          claudeProfileId: thread.claudeProfileBinding?.profileId ?? null,
        });
      }

      return waitOn({ kind: "provisioning" }, Date.now() + 5_000);
    }
  }

  let explicitStart = explicit;

  if (owner) {
    const prepared = prepareExplicitDispatch(deps.db, {
      deps,
      threadId: thread.id,
      kind: "owner",
      now: Date.now(),
    });

    if (prepared.kind === "blocked")
      return waitOn({ kind: "turn-starting" }, null);

    if (prepared.kind === "prepared") {
      if (
        prepared.requestId !== null ||
        thread.status === "active" ||
        !canAdmitExplicitStart(deps, deps.db, thread, "owner", Date.now())
      )
        return waitOn({ kind: "thread-busy" }, null);
      explicitStart = { kind: "owner", prepared };
    }
  }

  try {
    const sent = await sendThreadMessage(deps, {
      preparation: {
        author,
        execution,
        attachmentInputs: new Set<PromptInput>(
          args.trigger === "user" && args.source.kind === "inline"
            ? payload.input
            : [],
        ),
      },
      environment,
      payload: resolvedPayload,
      thread,
      trigger: args.trigger,
      systemContinuation:
        args.queuePayload.kind === "continuation" ||
        explicit?.kind === "automatic",
      ...(explicitStart ? { explicitStart } : {}),
      ...(systemNotice !== null ? { systemNotice } : {}),
      ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
      beforeAppendInTransaction: (acceptance) => {
        const { tx } = acceptance;
        const current = getThread(tx, thread.id);

        if (
          current?.status !== thread.status ||
          ((payload.mode !== "start" || explicit) &&
            deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(
              thread.id,
            )) ||
          (!sendNow &&
            run.deliveryMode === "queue" &&
            current.status === "active" &&
            !isActiveTurnMainRunIdle({ db: tx }, current))
        ) {
          throw new DispatchThreadStatusChangedError();
        }

        if (acceptance.kind === "turn") {
          if (
            attempt === "start-turn" &&
            isServerUpdateDraining(deps, environment.hostId)
          )
            throw new DispatchThreadStatusChangedError();

          if (needsImmediateRequest)
            needsImmediateRequest(tx, acceptance.requestId);

          if (explicitStart || owner) {
            const now = Date.now();

            if (
              explicitStart &&
              !canAdmitExplicitStart(deps, tx, thread, explicitStart.kind, now)
            )
              throw new DispatchThreadStatusChangedError();

            const decision = claimExplicitDispatch(tx, {
              deps,
              threadId: thread.id,
              kind: explicitStart?.kind ?? "owner",
              prepared: explicitStart?.prepared ?? { kind: "none" },
              requestId: acceptance.requestId,
              now,
            });

            const replay = explicitStart?.prepared.requestId != null;

            if (decision !== (replay ? "reuse" : "append"))
              throw new DispatchThreadStatusChangedError();
          } else if (getExplicitClaim(tx, thread.id) !== null) {
            throw new DispatchThreadStatusChangedError();
          }
        }

        if (claimed !== null)
          consumeClaimedRows({
            ...acceptance,
            claimed,
            threadId: thread.id,
            respectManualStopPause,
          });

        if (acceptance.kind === "turn")
          linkInboxDispatch(tx, {
            threadId: thread.id,
            requestId: acceptance.requestId,
            claimed,
            retryOf: args.retryOf,
          });
      },
    });

    if (sent === "deferred" && explicit) return { kind: "deferred" };
  } catch (error) {
    if (!(error instanceof DispatchThreadStatusChangedError)) {
      throw error;
    }

    if (explicit) throw error;

    return reattemptDispatchForThreadChange(
      deps,
      args,
      getThread(deps.db, thread.id),
      run,
      waitOn,
    );
  }

  if (claimed !== null) {
    settleQueueRowDispatched({ row: claimed[0]! });
  }

  return { kind: "dispatched" };
}

class DispatchThreadStatusChangedError extends Error {}

async function reattemptDispatchForThreadChange(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: DispatchRunArgs,
  thread: Thread | null,
  run: DispatchAttemptRun,
  waitOn: (
    waitingOn: QueuedMessageWaitingOn,
    sendAt: number | null,
  ) => DispatchRunOutcome,
): Promise<DispatchRunOutcome> {
  if (args.source.kind === "explicit-resume") return { kind: "deferred" };

  if (thread === null) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }

  if (run.reattempted) {
    ensureThreadIsWritable(thread, true);

    if (
      args.payload.mode !== "start" &&
      deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
    ) {
      return waitOn({ kind: "interaction" }, null);
    }

    const outcome = waitOn({ kind: "thread-busy" }, null);
    deps.logger.info(
      {
        queuedMessageId: outcome.kind === "queued" ? outcome.entry.id : null,
        status: thread.status,
        threadId: thread.id,
      },
      "Queued a message whose thread changed twice under its dispatch attempt",
    );
    requestQueuedMessageDispatch(deps, {
      kind: "thread-ready",
      threadId: thread.id,
    });

    return outcome;
  }

  return runDispatchAttempt(
    deps,
    { ...args, thread },
    { ...run, reattempted: true },
  );
}

function linkInboxDispatch(
  db: DbQueryConnection,
  args: {
    threadId: string;
    requestId: string;
    claimed: readonly ClaimedQueuedThreadMessageRow[] | null;
    retryOf: TurnRequestRetryMarker | undefined;
  },
): void {
  const { threadId, requestId, claimed, retryOf } = args;

  if (claimed !== null)
    linkDispatchedQueueRows(db, {
      threadId,
      requestId,
      rows: claimed,
      now: Date.now(),
    });
  else if (retryOf)
    claimRetryForRequest(db, {
      threadId,
      requestId,
      retryOfRequestId: retryOf.requestId,
      attempt: retryOf.attempt,
      queuedMessageId: null,
      now: Date.now(),
    });
}

function consumeClaimedRows({
  claimed,
  threadId,
  respectManualStopPause,
  tx,
  notifications,
}: BufferedTransaction & {
  claimed: readonly ClaimedQueuedThreadMessageRow[];
  threadId: string;
  respectManualStopPause: boolean;
}): void {
  assertOrdinaryThread(tx, threadId);

  if (respectManualStopPause && isThreadQueueAutoSendPaused(tx, threadId)) {
    throw createQueuedMessageAutoSendPausedError();
  }

  const consumed = deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
    queuedMessages: claimed,
  });

  if (!consumed) {
    throw createQueuedMessageClaimLostError();
  }

  notifications.notifyThread(
    threadId,
    ["queue-changed"],
    audienceForThread(tx, threadId),
  );
}

interface AdmitPendingThreadArgs {
  move: ReturnType<typeof takeExistingMove>;
  recovery: Awaited<ReturnType<typeof resumeCheckout>> | null;
  replay: boolean;
  author: DispatchAuthor;
  ownerUserId: string;
  sendNow: boolean;
  claimed: ClaimedQueuedThreadMessageRow[] | null;
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] };
  respectManualStopPause: boolean;
  retryOf: TurnRequestRetryMarker | undefined;
  startContext: PendingThreadStartContext | null;
  thread: Thread;
}

interface PendingThreadAdmission {
  kind: "admitted";
  claimedRow: ClaimedQueuedThreadMessageRow | null;
  startingThread: Thread;
}

interface PendingThreadWait {
  kind: "wait";
  waitingOn: QueuedMessageWaitingOn;
  sendAt: number | null;
}

class PendingThreadAdmissionLost extends Error {
  constructor() {
    super("The thread left pending under the attempt");
    this.name = "PendingThreadAdmissionLost";
  }
}

async function admitPendingThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AdmitPendingThreadArgs,
): Promise<PendingThreadAdmission | PendingThreadWait | null> {
  const startContext =
    args.startContext ?? readPendingThreadStartContext(deps, args.thread.id);

  if (startContext === null) {
    if (getThread(deps.db, args.thread.id)?.status !== "pending") {
      return null;
    }

    throw new ApiError(
      500,
      "internal_error",
      `Thread ${args.thread.id} is pending but has no start context to dispatch`,
    );
  }

  const execution = await buildExecutionOptions(deps, args.payload, {
    threadId: args.thread.id,
    ...(args.move ? { hostId: args.move.target } : {}),
  });

  const hostId = hostIdForEnvironmentIntent(
    deps,
    startContext.environmentIntent,
  );

  if (isServerUpdateDraining(deps, hostId))
    return {
      kind: "wait",
      waitingOn: updateDrainWait(deps.db, hostId),
      sendAt: null,
    };

  if (startContext.queueOnPressure && hostId !== null) {
    assertHostAllowsExecutionForUser(deps, {
      hostId,
      ownerUserId: args.ownerUserId,
      ownerOnly: true,
    });

    const connected = isHostConnected(deps, hostId);

    const pressure =
      !args.sendNow && deps.hub.machineHealth.startPressure(hostId);

    if (!connected || pressure) {
      const name = getHost(deps.db, hostId)?.name ?? hostId;

      const reason = connected
        ? `${pressure} on ${name} · Retrying automatically`
        : `Waiting for ${name} to reconnect`;

      return {
        kind: "wait",
        waitingOn: {
          kind: "time",
          reason: sliceUtf16Head(reason, QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH),
        },
        sendAt: Date.now() + MACHINE_PING_MS,
      };
    }
  }

  const checkPreviews = args.move
    ? await stageThreadPreviews(deps, {
        thread: args.thread,
        ownerUserId: args.ownerUserId,
        origin: args.move.source.origin,
        target: args.move.target,
        sequence: args.move.source.seq,
      })
    : undefined;

  const claimedRow = args.claimed?.[0] ?? null;
  let startingThread: Thread;
  let admittedMoveNote: string | null = null;
  const notifications = new NotificationBuffer();

  try {
    startingThread = deps.db.transaction(
      (tx) => {
        checkWorkAttempt(deps.db, args.thread.id, tx);

        if (
          !acceptsReturnedStart(
            getReturnedStart(tx, args.thread.id),
            claimedRow?.id,
          )
        )
          throw new PendingThreadAdmissionLost();

        if (args.recovery)
          assertCheckoutResumeCurrent(tx, args.thread, args.recovery);

        const admittedContext =
          args.startContext ??
          readThreadStartupContextOfKind(
            tx,
            args.thread.id,
            "pending",
            pendingThreadStartContextSchema,
          );

        if (admittedContext === null) throw new PendingThreadAdmissionLost();
        const target = admittedContext.environmentIntent;

        if (
          admittedContext.overflowReturn &&
          target.type === "provider" &&
          target.machine.type === "existing" &&
          !overflowDestinationReady(deps, target.machine.hostId)
        )
          throw new ApiError(
            409,
            "placement_refused",
            "The overflow machine is unavailable.",
          );

        if (
          args.move &&
          (!moveStillCurrent(deps, args.thread.id, args.move) ||
            overflowHealth(deps, args.move.target).status !== "healthy" ||
            execution.model !== args.move.source.row.model ||
            execution.permissionMode !== args.move.source.row.permissionMode)
        )
          throw new PendingThreadAdmissionLost();
        checkPreviews?.();
        admittedMoveNote = admittedContext.moveNote;

        if (admittedMoveNote) {
          appendThreadEventInTransaction(tx, {
            threadId: args.thread.id,
            environmentId: null,
            type: "system/operation",
            scope: threadScope(),
            data: {
              operation: "machine_placement",
              operationId: createEventId(),
              status: "completed",
              message: admittedMoveNote,
            },
          });
        }

        if (args.claimed !== null && args.claimed.length > 0) {
          consumeClaimedRows({
            claimed: args.claimed,
            threadId: args.thread.id,
            respectManualStopPause: args.respectManualStopPause,
            tx,
            notifications,
          });
        }

        const prepared = applyLoggedThreadLifecycleEventInTransaction(
          { db: tx, hub: deps.hub, logger: deps.logger },
          { threadId: args.thread.id, event: { type: "run.preparing" } },
        );

        if (!prepared.applied) {
          throw new PendingThreadAdmissionLost();
        }

        const starting = getThread(tx, args.thread.id);

        if (starting === null) throw new PendingThreadAdmissionLost();

        const provision = requestThreadProvision(deps, {
          overflowReturn: admittedContext.overflowReturn,
          ...(args.move
            ? {
                historyTransfer: {
                  origin: args.move.source.origin,
                  target: args.move.target,
                  sourceEnvironmentId: args.move.source.environment.id,
                  includeOlder:
                    args.move.source.route.existingChats === "include-older",
                },
              }
            : {}),
          author: args.author,
          thread: starting,
          environmentIntent: admittedContext.environmentIntent,
          execution,
          fork: admittedContext.fork,
          input: args.payload.input,
          ...(args.payload.inputGroups
            ? { inputGroups: args.payload.inputGroups }
            : {}),
          ...(args.recovery
            ? {
                checkout: args.recovery.checkout,
                ...(args.replay
                  ? { originalAuthor: args.recovery.context.request }
                  : {}),
              }
            : {}),
          systemMessageKind: messageSourceNotice(
            args.payload.messageSource,
            args.payload.senderThreadId ?? null,
          )?.kind,
          systemMessageSubject: messageSourceNotice(
            args.payload.messageSource,
            args.payload.senderThreadId ?? null,
          )?.subject,
          ...(admittedContext.providerInput === undefined
            ? {}
            : { providerInput: admittedContext.providerInput }),
          ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
          startedOnBehalfOf: admittedContext.startedOnBehalfOf,
          titleProvided: admittedContext.titleProvided,
        });

        linkInboxDispatch(tx, {
          threadId: args.thread.id,
          requestId: provision.request.clientRequestId,
          claimed: args.claimed,
          retryOf: args.retryOf,
        });

        return starting;
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (!(error instanceof PendingThreadAdmissionLost)) {
      throw error;
    }

    deps.logger.warn(
      { threadId: args.thread.id, status: args.thread.status },
      "A cleared first dispatch could not move its thread out of pending",
    );

    return null;
  }

  notifications.flushInto(deps.hub);
  deps.hub.notifyThread(
    startingThread.id,
    ["status-changed"],
    audienceForThread(deps.db, startingThread.id),
    buildThreadStatusChangeMetadata(deps, startingThread),
  );

  if (admittedMoveNote !== null) {
    reportProvisioningNote(deps, startingThread.id, admittedMoveNote);
  }

  return {
    kind: "admitted",
    claimedRow,
    startingThread,
  };
}

async function launchAdmittedThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  admission: PendingThreadAdmission,
): Promise<void> {
  const { claimedRow, startingThread } = admission;

  if (claimedRow !== null) {
    settleQueueRowDispatched({ row: claimedRow });
  }

  scheduleThreadProvisioningAdvance(deps, startingThread.id);
}

function resolveExecutionIntoPayload(
  payload: SendMessageRequest & { inputGroups?: PromptInput[][] },
  execution: ResolvedThreadExecutionOptions,
): SendMessageRequest & { inputGroups?: PromptInput[][] } {
  return {
    ...payload,
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    serviceTier: execution.serviceTier,
    permissionMode: execution.permissionMode,
    executionInputSources: {
      ...(payload.executionInputSources ?? {}),
      model: "explicit",
      reasoningLevel: "explicit",
      serviceTier: "explicit",
      permissionMode: "explicit",
    },
  };
}

export interface MaintenanceCompactionOptions {
  maintenance: ThreadMaintenanceKind;
  execution: Pick<
    ResolvedThreadExecutionOptions,
    "model" | "reasoningLevel" | "serviceTier"
  > &
    Partial<Pick<ResolvedThreadExecutionOptions, "permissionMode">>;
  beforeAppendInTransaction?: SendThreadMessageTransactionPreflight;
}

export async function compactThreadContext(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
  options?: MaintenanceCompactionOptions,
): Promise<void> {
  ensureThreadIsWritable(thread);

  if (!deps.providerRegistry.supportsManualCompaction(thread.providerId)) {
    throw new ApiError(
      409,
      "invalid_request",
      `Provider "${thread.providerId}" does not support manual context compaction`,
    );
  }

  if (thread.status !== "idle" && thread.status !== "error") {
    throw new ApiError(
      409,
      "invalid_request",
      "Context can only be compacted while the thread is idle or errored",
    );
  }

  const environment = await requireThreadCommandEnvironment(deps, { thread });
  await attemptDispatch(deps, {
    thread,
    payload: {
      input: createStandaloneBuiltinCompactCommandInput(),
      mode: "start",
      ...(options !== undefined
        ? {
            ...(options.execution.permissionMode !== undefined
              ? { permissionMode: options.execution.permissionMode }
              : {}),
            model: options.execution.model,
            reasoningLevel: options.execution.reasoningLevel,
            serviceTier: options.execution.serviceTier,
            executionInputSources: {
              model: "explicit",
              reasoningLevel: "explicit",
              serviceTier: "explicit",
            },
          }
        : {}),
    },
    source: {
      kind: "operation",
      environment,
      ...(options !== undefined
        ? {
            maintenance: options.maintenance,
            ...(options.beforeAppendInTransaction !== undefined
              ? { beforeAppendInTransaction: options.beforeAppendInTransaction }
              : {}),
          }
        : {}),
    },
    queuePayload: { kind: "inline" },
    pluginSubmission: null,
    systemNotice: null,
    origin: null,
    originPluginId: null,
    startedOnBehalfOf: null,
    trigger: "user",
  });
}
