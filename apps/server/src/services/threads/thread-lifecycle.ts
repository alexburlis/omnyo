import { overflowDestinationReady } from "./automatic-overflow.js";
import {
  assertCheckoutEnvironment,
  checkoutDispatchBlocker,
  staleCheckout,
  verifyStartupCheckout,
} from "./checkout-recovery.js";
import {
  cancelExplicitWaitForStop,
  getExplicitClaim,
  rejectExplicitDispatch,
  supersedeExplicitWaitForProviderTurnStart,
} from "../inbox/explicit-dispatch.js";
import { isUnmarkedProviderContinuationTurn } from "../inbox/yield-boundary.js";
import { syncRetainedExplicitWaitTerminals } from "../terminals/terminal-retention.js";
import { hasManagedContext } from "../projects/managed-context.js";
import { isPrivateBotThread } from "@omnyo/db";
import { listOpenFailures, updateFailure } from "../inbox/store.js";
import { advanceEnvironmentProvisioning } from "../environments/environment-engine.js";
import { audienceForThread, audienceForUser } from "../../ws/audience.js";
import { z } from "zod";
import { revokeThreadDesktopBrowserControl } from "../desktop-browsers.js";
import {
  providerEnvironmentHasPendingWork,
  refreshProviderRetirement,
} from "../environments/environment-engine.js";
import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import {
  type DbConnection,
  getLatestCompletedThreadContextClearSequence,
  getLatestThreadSequence,
  createQueuedThreadMessageInTransaction,
  deleteThread,
  deletedThreadNativeSessions,
  captureNativeCleanupHolds,
  settleNativeCleanupHolds,
  purgeThreadHistoryChunk,
  environments,
  events,
  getEnvironment,
  getHost,
  getLatestSessionForHost,
  getLatestThreadInterruptedReason,
  getLastStoredTurnRequestEvent,
  getQueuedThreadContinuation,
  getThread,
  hasThreadUpdateBackgroundWork,
  listOpenThreadUpdateWorkRows,
  hasStoredTerminalClientTurnRequestEvent,
  hasStoredTurnRequestEventSince,
  listThreadIdsStoppedSinceLastTurnStart,
  listThreadIdsWithLatestHostDaemonRestartInterruption,
  listThreadTurnInterruptionEventStates,
  deleteQueuedThreadMessage,
  isIdleDrainableQueuedMessage,
  isThreadQueueAutoSendPaused,
  listQueuedThreadMessages,
  markThreadStorageDeleted,
  nativeThreadImports,
  threads,
  type DbNotifier,
  type DbQueryConnection,
  type DbTransaction,
} from "@omnyo/db";
import { assertNever } from "@omnyo/domain/core-ui";
import {
  COMPETING_TURN_ERROR_CODE,
  STALE_TURN_ERROR_CODE,
  STEER_UNCONFIRMED_ERROR_CODE,
  TURN_START_UNCONFIRMED_ERROR_CODE,
} from "@omnyo/host-daemon-contract";
import {
  describeInterruptionFailure,
  FAILURE_ERROR_CODES,
  resolveProviderFailureCode,
  type ProviderErrorInfo,
  type ProvisioningTranscriptEntry,
  type SystemThreadInterruptedReason,
  type Thread,
  type ThreadEventScope,
  type ThreadEventType,
  type ThreadLifecycleEvent,
  type ThreadStatus,
  permissionModeSchema,
  isStandaloneBuiltinCompactCommand,
  threadScope,
  turnScope,
  threadEventDelegationItemSchema,
} from "@omnyo/domain";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
  LoggedWorkSessionDeps,
} from "../../types.js";
import { cancelEnvironmentProvisioningForThreadStopInTransaction } from "../environments/environment-provisioning-cancellation.js";
import {
  emptyCommandResultSideEffects,
  type CommandResultFailureReportForType,
  type CommandResultPostCommitAction,
  type CommandResultSideEffectsDeps,
  type CommandResultReportForType,
  type CommandResultSideEffectsResult,
  type HostDaemonCommandExecutionRecord,
  type HostDaemonCommandForType,
} from "../../internal/command-result-side-effects.js";
import {
  appendSystemErrorEventInTransaction,
  appendThreadEventInTransaction,
  appendThreadEventsInTransaction,
  appendThreadInterruptedEventInTransaction,
  appendThreadProvisioningEventInTransaction,
  buildSystemErrorEventData,
  getActiveTurnId,
  getLastProviderThreadId,
  requireDispatchableProviderThreadId,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import {
  applyLoggedThreadLifecycleEvent,
  applyLoggedThreadLifecycleEventInTransaction,
  type InboxRunEndHint,
} from "./lifecycle-outcome.js";
import { captureActionableProviderFailures } from "./provider-error-reporting.js";
import { resolveFailedTurnDetails } from "./turn-failed.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";
import {
  addRequestIdToTurnSubmitCommandPayload,
  buildThreadStartCommand,
  buildThreadStopCommand,
  buildThreadStorageDeleteCommand,
  prepareTurnSubmitCommandPayload,
  dispatchArchivedThreadProviderArchiveCommand,
  dispatchThreadRenameCommand,
  type ThreadStartCommandArgs,
  type ThreadStopCommandArgs,
} from "./thread-commands.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { ApiError } from "../../errors.js";
import { pendingIdleHistory, idleMoveAttempt } from "./idle-move-state.js";
import { overflowRoute, overflowHookActive } from "./automatic-overflow.js";
import { resolveNativeImportFork } from "./native-import-fork.js";
import { isHostUnavailableApiError } from "../hosts/online-rpc.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  runLiveHostCommand,
  startLiveHostCommand,
  expectedLiveHostCommandErrorLogFields,
} from "../hosts/live-command.js";
import {
  settleInFlightTurnRequest,
  trackInFlightTurnRequest,
} from "../../internal/turn-completed-events.js";
import { createAsyncDeduper } from "../lib/async-deduper.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { throwThreadNotWritable } from "../lib/lifecycle-api-errors.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import { queueChildThreadTurnNotificationBestEffort } from "./child-thread-notifications.js";
import { isParentNotifiableChildThread } from "./thread-parent.js";
import { recoveryRequester } from "./recovery-requester.js";
import { retryChain, wasFailedTurnInputAccepted } from "./turn-failed.js";
import { recordRetryDecision } from "../inbox/engine.js";
import {
  clearThreadProvisionSchedule,
  getThreadProvisionContext,
  readThreadProvisionContext,
} from "./thread-startup-store.js";
import { cancelAbandonedProviderCreations } from "./thread-environment-providers.js";
import { scheduleThreadProvisioningAdvance } from "./thread-provisioning.js";
import { isPreStartThreadStatus } from "./thread-status.js";
import { settleDanglingBackgroundTasksForStoppedThreadInTransaction } from "./background-task-reconciliation.js";
import { abortPluginToolCallsForThreads } from "../plugins/plugin-tool-calls.js";
import { isThreadContinuationInFlight } from "./thread-continuation-admission.js";
import {
  settleUnconfirmedSteerInTransaction,
  settleUnconfirmedTurnStartInTransaction,
} from "./unconfirmed-turn-requests.js";

type ThreadStartCommand = Awaited<ReturnType<typeof buildThreadStartCommand>>;

type ThreadStopCommand = ReturnType<typeof buildThreadStopCommand>;

type ThreadStorageDeleteCommand =
  HostDaemonCommandForType<"thread.storage.delete">;

type ThreadPlanCancelCommand = HostDaemonCommandForType<"thread.plan.cancel">;

type TurnSubmitCommand = HostDaemonCommandForType<"turn.submit">;

type ThreadEventAppendArgs = Parameters<
  typeof appendThreadEventsInTransaction
>[1][number];

type ThreadFailureCommand = ThreadStartCommand | TurnSubmitCommand;

type ThreadFailureResultReport = CommandResultFailureReportForType<
  ThreadFailureCommand["type"]
>;

type ThreadStartCommandResultReport =
  CommandResultReportForType<"thread.start">;

type TurnSubmitCommandResultReport = CommandResultReportForType<"turn.submit">;

type ThreadStopCommandResultReport = CommandResultReportForType<"thread.stop">;

type ThreadStorageDeleteCommandResultReport =
  CommandResultReportForType<"thread.storage.delete">;

type ThreadStopCommandResult = Extract<
  ThreadStopCommandResultReport,
  { ok: true }
>["result"];

type ThreadPlanCancelCommandResultReport =
  CommandResultReportForType<"thread.plan.cancel">;

interface PreparedThreadStartCommand {
  command: ThreadStartCommand;
  mode: "thread.start";
}

interface PreparedReadyTurnSubmitCommand {
  command: TurnSubmitCommand;
  mode: "turn.submit";
}

type PreparedReadyThreadTurnCommand =
  | PreparedThreadStartCommand
  | PreparedReadyTurnSubmitCommand;

const threadStartRequestDeduper = createAsyncDeduper<string, void>();

interface ThreadStopFailure {
  error: unknown;
  intent: ThreadStopCommand["intent"];
}

interface AwaitedThreadStopOutcome {
  failure: ThreadStopFailure | null;
  result: ThreadStopCommandResult | null;
}

type ThreadStopSettlement = ThreadStopFailure | "unconfirmed" | null;

const threadStopRequestDeduper = createAsyncDeduper<
  string,
  ThreadStopSettlement
>();

const MAX_EXPLICIT_THREAD_STOP_ROUNDS = 4;

const DELETED_THREAD_HISTORY_CHUNK_ROWS = 100;

type InFlightThreadRpcKind =
  | "thread.start"
  | "thread.start.title-sync"
  | "thread.stop"
  | "thread.storage.delete"
  | "thread.stop.release";

class InFlightRpcGuard {
  private readonly holders = new Map<string, number>();

  private key(threadId: string, kind: InFlightThreadRpcKind): string {
    return `${kind}:${threadId}`;
  }

  claim(threadId: string, kind: InFlightThreadRpcKind): boolean {
    const key = this.key(threadId, kind);

    if (this.holders.has(key)) {
      return false;
    }

    this.holders.set(key, 1);

    return true;
  }

  share(threadId: string, kind: InFlightThreadRpcKind): void {
    const key = this.key(threadId, kind);
    this.holders.set(key, (this.holders.get(key) ?? 0) + 1);
  }

  release(threadId: string, kind: InFlightThreadRpcKind): void {
    const key = this.key(threadId, kind);
    const count = this.holders.get(key);

    if (count === undefined || count <= 1) {
      this.holders.delete(key);

      return;
    }

    this.holders.set(key, count - 1);
  }

  isHeld(threadId: string, kind: InFlightThreadRpcKind): boolean {
    return this.holders.has(this.key(threadId, kind));
  }
}

const inFlightThreadRpcGuard = new InFlightRpcGuard();

const MAX_THREAD_STORAGE_DELETES_PER_HOST = 2;

const threadStorageDeleteSlotsByHostId = new Map<
  string,
  { running: number; waiting: (() => void)[] }
>();

async function withThreadStorageDeleteSlot(
  hostId: string,
  task: () => Promise<void>,
): Promise<void> {
  let slots = threadStorageDeleteSlotsByHostId.get(hostId);

  if (slots === undefined) {
    slots = { running: 0, waiting: [] };
    threadStorageDeleteSlotsByHostId.set(hostId, slots);
  }

  if (slots.running >= MAX_THREAD_STORAGE_DELETES_PER_HOST) {
    await new Promise<void>((resolve) => slots.waiting.push(resolve));
  } else {
    slots.running += 1;
  }

  try {
    await task();
  } finally {
    const next = slots.waiting.shift();

    if (next === undefined) {
      slots.running -= 1;

      if (slots.running === 0) threadStorageDeleteSlotsByHostId.delete(hostId);
    } else {
      next();
    }
  }
}

const stopsAwaitingDaemon = new Map<
  string,
  { hostId: string; sentAt: number }
>();

export function hasLiveThreadStartInFlight(threadId: string): boolean {
  return inFlightThreadRpcGuard.isHeld(threadId, "thread.start");
}

export function hasLiveThreadStopInFlight(threadId: string): boolean {
  return (
    inFlightThreadRpcGuard.isHeld(threadId, "thread.stop") ||
    inFlightThreadRpcGuard.isHeld(threadId, "thread.stop.release")
  );
}

interface ThreadStartSuccessActivationArgs {
  commandStartedAt: number;
  providerThreadId: string;
  threadId: string;
}

interface HasThreadInterruptedEventAtOrAfterArgs {
  createdAt: number;
  threadId: string;
}

interface HasProviderTurnCompletedEventAtOrAfterArgs {
  createdAt: number;
  providerThreadId: string;
  threadId: string;
}

interface RequestThreadStopArgs extends Omit<ThreadStopCommandArgs, "intent"> {
  interruptionReason: SystemThreadInterruptedReason;
}

const AWAITED_THREAD_STOP_TIMEOUT_MS = 60_000;

interface RequestThreadStopForCurrentStateEnvironment {
  hostId: string;
  id: string;
}

type RequestThreadStopForCurrentStateDeps =
  LoggedPendingInteractionWorkSessionDeps;

interface RequestThreadStopForCurrentStateThread {
  environmentId: string | null;
  id: string;
  status: ThreadStatus;
}

interface RequestPreStartThreadStopResult {
  abandonedProvider: boolean;
  cancelHostId: string | null;
  environmentId: string | null;
  finalized: boolean;
}

interface ProvisioningInterruptedThread {
  environmentId: string | null;
  id: string;
}

interface FinalizeStoppedThreadArgs {
  providerCheckpointId?: string;
  threadId: string;
}

interface InterruptActiveTurnForThreadArgs {
  environmentId: string | null;
  providerCheckpointId?: string;
  reason: SystemThreadInterruptedReason;
  threadId: string;
}

interface InterruptActiveThreadArgs {
  environmentId: string | null;
  threadId: string;
}

interface InterruptActiveThreadsArgs {
  cause?: "host-connection-lost";
  continueMissingTurns?: boolean;
  reason: SystemThreadInterruptedReason;
  threads: readonly InterruptActiveThreadArgs[];
}

interface InterruptActiveThreadsForHostArgs {
  includeStopping: boolean;
  cause?: "host-connection-lost";
  hostId: string;
  reason: SystemThreadInterruptedReason;
}

interface InterruptedActiveThreadResult {
  continuationQueued: boolean;
  failureEventAppended: boolean;
  interruptedTurnId: string | null;
  threadId: string;
}

interface InterruptActiveThreadsResult {
  threads: InterruptedActiveThreadResult[];
}

interface ReconcileDaemonReportedThreadsArgs {
  activeThreadIds: readonly string[];
  hostId: string;
  sameDaemonInstance: boolean;
  undeliveredEventThreadIds: readonly string[];
}

interface DispatchSettledArchivedThreadProviderArchiveCommandArgs {
  threadId: string;
}

interface ThreadCommandResultSettlementDeps {
  db: DbTransaction;
  hub: DbNotifier;
  logger: AppDeps["logger"];
}

interface SettleThreadCommandFailureArgs {
  command: ThreadFailureCommand;
  deps: ThreadCommandResultSettlementDeps;
  report: ThreadFailureResultReport;
}

interface SettleThreadStartCommandResultArgs {
  command: ThreadStartCommand;
  deps: FinalizeStoppedThreadTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: ThreadStartCommandResultReport;
}

interface SettleTurnSubmitCommandResultArgs {
  command: TurnSubmitCommand;
  deps: ThreadCommandResultSettlementDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: TurnSubmitCommandResultReport;
}

interface SettleThreadStopCommandResultArgs {
  command: ThreadStopCommand;
  deps: FinalizeStoppedThreadTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: ThreadStopCommandResultReport;
}

interface SettleThreadStorageDeleteCommandResultArgs {
  command: ThreadStorageDeleteCommand;
  deps: FinalizeStoppedThreadTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: ThreadStorageDeleteCommandResultReport;
}

interface SettleThreadPlanCancelCommandResultArgs {
  command: ThreadPlanCancelCommand;
  deps: FinalizeStoppedThreadTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: ThreadPlanCancelCommandResultReport;
}

type RuntimeThreadInterruptionReason =
  | SystemThreadInterruptedReason
  | "host-connection-lost";

function lifecycleEventForInterruptedThread(
  reason: RuntimeThreadInterruptionReason,
): ThreadLifecycleEvent {
  switch (reason) {
    case "host-removed":
    case "manual-stop":
    case "app-update":
      return { type: "stop.settled" };
    case "host-daemon-restarted":
    case "host-connection-lost":
    case "provider-turn-idle":
      return { type: "run.failed" };
    default:
      return assertNever(reason);
  }
}

function interruptionInboxRunEndHint(
  reason: RuntimeThreadInterruptionReason,
  resolved?: { message: string; code: string } | null,
): InboxRunEndHint | undefined {
  if (lifecycleEventForInterruptedThread(reason).type !== "run.failed") {
    return undefined;
  }

  const described = describeInterruptionFailure(reason);

  return {
    outcome: "failed",
    reason: resolved?.message ?? described.message,
    errorCode: resolved?.code ?? described.code,
    summary: null,
  };
}

function pendingInteractionStopReason(
  reason: RuntimeThreadInterruptionReason,
): string {
  switch (reason) {
    case "host-removed":
      return "Thread stopped because the machine was removed";
    case "manual-stop":
      return "Thread stopped by user request";
    case "app-update":
      return "Thread stopped for an Omnyo update";
    case "host-daemon-restarted":
      return "Host daemon restarted while awaiting user interaction";
    case "host-connection-lost":
      return "Connection to host was lost while awaiting user interaction";
    case "provider-turn-idle":
      return "Thread stopped after the provider stopped sending progress";
    default:
      return assertNever(reason);
  }
}

function threadCommandFailureMessageForInterruption(
  reason: RuntimeThreadInterruptionReason,
): string | null {
  switch (reason) {
    case "host-removed":
    case "manual-stop":
    case "app-update":
      return null;
    case "host-daemon-restarted":
      return "Thread interrupted because the host daemon disconnected";
    case "host-connection-lost":
      return "Thread interrupted because the connection to the host was lost";
    case "provider-turn-idle":
      return "Live runtime work failed because the provider stopped sending progress";
    default:
      return assertNever(reason);
  }
}

function threadCommandFailureDetailForInterruption(
  reason: RuntimeThreadInterruptionReason,
): string {
  switch (reason) {
    case "host-removed":
      return "Thread stopped because the machine was removed";
    case "manual-stop":
      return "Thread stopped by user request";
    case "app-update":
      return "Thread stopped for an Omnyo update";
    case "host-daemon-restarted":
    case "host-connection-lost":
      return "Please retry the thread to continue.";
    case "provider-turn-idle":
      return "Provider stopped sending progress while the thread was running";
    default:
      return assertNever(reason);
  }
}

interface DispatchThreadStartFromRequestArgs {
  hostId: string;
  command: ThreadStartCommand;
  sourceThreadStatus: ThreadStatus;
  threadId: string;
}

type ThreadStartDispatchDisposition = "blocked" | "started";

interface DispatchThreadStartFromRequestResult {
  completedProvisionSequence: number | null;
  disposition: ThreadStartDispatchDisposition;
}

interface ThreadLifecycleReadDeps {
  db: DbQueryConnection;
}

interface ThreadLifecycleTransactionDeps extends ThreadLifecycleReadDeps {
  db: DbTransaction;
  hub: DbNotifier;
  logger: AppDeps["logger"];
}

interface FinalizeStoppedThreadTransactionDeps extends ThreadLifecycleTransactionDeps {
  pendingInteractions: AppDeps["pendingInteractions"];
}

interface ApplyActiveTurnInterruptionArgs {
  activeTurnId: string;
  environmentId: string | null;
  providerCheckpointId?: string;
  providerThreadId: string | null;
  reason: SystemThreadInterruptedReason;
  threadId: string;
}

interface MarkThreadStopRequestedWithEventArgs {
  reason: SystemThreadInterruptedReason;
  threadId: string;
}

function hasActiveThreadProvisioningContext(
  deps: ThreadLifecycleReadDeps,
  threadId: string,
): boolean {
  return getThreadProvisionContext(deps.db, threadId) !== null;
}

function hasThreadInterruptedEvent(
  deps: ThreadLifecycleReadDeps,
  threadId: string,
): boolean {
  const row = deps.db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/thread/interrupted"),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

function buildProvisioningStoppedEntry(): ProvisioningTranscriptEntry {
  return {
    type: "step",
    key: "provisioning-stopped",
    text: "Provisioning stopped by user request",
    status: "completed",
    startedAt: Date.now(),
  };
}

function appendProvisioningInterruptedEventInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  thread: ProvisioningInterruptedThread,
): void {
  const currentThread = getThread(deps.db, thread.id);
  const context = getThreadProvisionContext(deps.db, thread.id);

  if (!currentThread || !context) {
    return;
  }

  const environmentId = context.state.environmentId ?? thread.environmentId;

  if (context.state.provisionEventSequence === null) {
    return;
  }

  appendThreadProvisioningEventInTransaction(deps.db, {
    threadId: thread.id,
    environmentId,
    provisioningId: context.state.provisioningId,
    status: "cancelled",
    entries: [buildProvisioningStoppedEntry()],
  });
  deps.hub.notifyThread(
    thread.id,
    ["events-appended"],
    audienceForThread(deps.db, thread.id),
    {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: thread.id,
      }),
      eventTypes: ["system/thread-provisioning"],
    },
  );
}

function appendThreadInterruptedEventIfMissingInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: MarkThreadStopRequestedWithEventArgs,
): boolean {
  if (hasThreadInterruptedEvent(deps, args.threadId)) {
    return false;
  }

  appendThreadInterruptedEventInTransaction(deps.db, {
    threadId: args.threadId,
    reason: args.reason,
  });
  deps.hub.notifyThread(
    args.threadId,
    ["events-appended"],
    audienceForThread(deps.db, args.threadId),
    {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: args.threadId,
      }),
      eventTypes: ["system/thread/interrupted"],
    },
  );

  return true;
}

function markThreadStoppingWithEventInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: MarkThreadStopRequestedWithEventArgs,
  interruptionAlreadyAppended = false,
): boolean {
  const outcome = applyLoggedThreadLifecycleEventInTransaction(deps, {
    event: { type: "stop.requested" },
    threadId: args.threadId,
  });

  if (!outcome.applied) {
    return false;
  }

  const threadAudience = audienceForUser(outcome.thread.ownerUserId);

  deps.hub.notifyThread(args.threadId, ["status-changed"], threadAudience);

  if (!interruptionAlreadyAppended) {
    appendThreadInterruptedEventInTransaction(deps.db, {
      threadId: args.threadId,
      reason: args.reason,
    });
    deps.hub.notifyThread(args.threadId, ["events-appended"], threadAudience, {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: args.threadId,
      }),
      eventTypes: ["system/thread/interrupted"],
    });
  }

  return true;
}

function applyActiveTurnInterruptionInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: ApplyActiveTurnInterruptionArgs,
): boolean {
  appendThreadEventInTransaction(deps.db, {
    threadId: args.threadId,
    environmentId: args.environmentId,
    providerThreadId: args.providerThreadId,
    type: "turn/completed",
    scope: turnScope(args.activeTurnId),
    data: {
      providerThreadId: args.providerThreadId,
      status: "interrupted",
      ...(args.providerCheckpointId !== undefined
        ? { providerCheckpointId: args.providerCheckpointId }
        : {}),
    },
  });

  const appendedThreadInterruptedEvent =
    appendThreadInterruptedEventIfMissingInTransaction(deps, args);

  applyLoggedThreadLifecycleEventInTransaction(
    deps,
    {
      event: lifecycleEventForInterruptedThread(args.reason),
      threadId: args.threadId,
    },
    interruptionInboxRunEndHint(args.reason),
  );

  return appendedThreadInterruptedEvent;
}

export function dispatchSettledArchivedThreadProviderArchiveCommand(
  deps: CommandResultSideEffectsDeps,
  args: DispatchSettledArchivedThreadProviderArchiveCommandArgs,
): boolean {
  const thread = getThread(deps.db, args.threadId);

  if (!thread || thread.status === "active" || thread.status === "stopping") {
    return false;
  }

  if (hasLiveThreadStartInFlight(thread.id)) {
    return false;
  }

  return dispatchArchivedThreadProviderArchiveCommand(deps, {
    threadId: thread.id,
  });
}

function getThreadFailureCommandErrorScope(
  command: ThreadFailureCommand,
): ThreadEventScope {
  if (command.type !== "turn.submit") {
    return threadScope();
  }

  return command.target.mode !== "start" && command.target.expectedTurnId
    ? turnScope(command.target.expectedTurnId)
    : threadScope();
}

function hasExpectedTurnCompletedEvent(
  deps: ThreadCommandResultSettlementDeps,
  command: ThreadFailureCommand,
): boolean {
  if (command.type !== "turn.submit" || command.target.mode === "start") {
    return false;
  }

  const turnId = command.target.expectedTurnId;

  if (!turnId) {
    return false;
  }

  return (
    deps.db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, command.threadId),
          eq(events.turnId, turnId),
          eq(events.type, "turn/completed"),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function hasTerminalClientTurnRequestEvent(
  deps: ThreadCommandResultSettlementDeps,
  command: ThreadFailureCommand,
): boolean {
  return (
    command.type === "turn.submit" &&
    hasStoredTerminalClientTurnRequestEvent(deps.db, {
      requestId: command.requestId,
      threadId: command.threadId,
    })
  );
}

function hasThreadInterruptedEventAtOrAfter(
  deps: ThreadLifecycleReadDeps,
  args: HasThreadInterruptedEventAtOrAfterArgs,
): boolean {
  return (
    deps.db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "system/thread/interrupted"),
          gte(events.createdAt, args.createdAt),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function hasProviderTurnCompletedEventAtOrAfter(
  deps: ThreadLifecycleReadDeps,
  args: HasProviderTurnCompletedEventAtOrAfterArgs,
): boolean {
  return (
    deps.db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.providerThreadId, args.providerThreadId),
          eq(events.type, "turn/completed"),
          gte(events.createdAt, args.createdAt),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function isThreadStartActivationStale(
  deps: ThreadLifecycleReadDeps,
  args: ThreadStartSuccessActivationArgs,
): boolean {
  return (
    hasThreadInterruptedEventAtOrAfter(deps, {
      createdAt: args.commandStartedAt,
      threadId: args.threadId,
    }) ||
    hasProviderTurnCompletedEventAtOrAfter(deps, {
      createdAt: args.commandStartedAt,
      providerThreadId: args.providerThreadId,
      threadId: args.threadId,
    })
  );
}

function lifecycleEventForSuccessfulThreadStart(
  command: ThreadStartCommand,
): ThreadLifecycleEvent {
  if (command.fork && command.input.length === 0) {
    return { type: "run.succeeded" };
  }

  return { type: "run.started" };
}

function shouldAutoSendQueuedMessagesAfterThreadStart(
  command: ThreadStartCommand,
): boolean {
  return command.fork !== null && command.input.length === 0;
}

function recordEmptyThreadStartProviderSessionInTransaction(
  args: SettleThreadStartCommandResultArgs & { thread: Thread },
): void {
  if (
    !args.report.ok ||
    !shouldAutoSendQueuedMessagesAfterThreadStart(args.command)
  ) {
    return;
  }

  appendThreadEventInTransaction(args.deps.db, {
    threadId: args.thread.id,
    environmentId: args.command.environmentId,
    providerThreadId: args.report.result.providerThreadId,
    type: "thread/identity",
    scope: threadScope(),
    data: { providerThreadId: args.report.result.providerThreadId },
  });
  appendThreadEventInTransaction(args.deps.db, {
    threadId: args.thread.id,
    environmentId: args.command.environmentId,
    providerThreadId: args.report.result.providerThreadId,
    type: "system/thread-provisioning",
    scope: threadScope(),
    data: {
      provisioningId: `thread-start:${args.execution.id}`,
      status: "completed",
      environmentId: args.command.environmentId,
      entries: [],
    },
  });
}

export function threadCommandFailureCode(
  code: string | undefined,
  info: ProviderErrorInfo | undefined,
) {
  return (
    code ??
    resolveProviderFailureCode(info) ??
    FAILURE_ERROR_CODES.threadCommandFailed
  );
}

function settleThreadCommandFailure(
  args: SettleThreadCommandFailureArgs,
): CommandResultSideEffectsResult {
  const postCommitActions: CommandResultPostCommitAction[] = [];
  const thread = getThread(args.deps.db, args.command.threadId);

  if (!thread || thread.deletedAt !== null) {
    return emptyCommandResultSideEffects();
  }

  if (
    args.command.type === "turn.submit" &&
    args.report.errorCode === "command_timeout"
  ) {
    return emptyCommandResultSideEffects();
  }

  if (hasTerminalClientTurnRequestEvent(args.deps, args.command)) {
    return emptyCommandResultSideEffects();
  }

  const claim = getExplicitClaim(args.deps.db, thread.id);

  if (claim !== null && claim.requestId === args.command.requestId) {
    const reason = args.report.errorCode;

    if (
      reason !== COMPETING_TURN_ERROR_CODE &&
      reason !== "thread_busy_in_other_environment" &&
      reason !== "workspace_type_mismatch" &&
      reason !== "missing_executable"
    ) {
      return emptyCommandResultSideEffects();
    }

    if (claim.kind === "owner")
      appendThreadEventInTransaction(args.deps.db, {
        threadId: thread.id,
        environmentId: thread.environmentId,
        type: "client/turn/rejected",
        scope: threadScope(),
        data: {
          requestId: args.command.requestId,
          reason,
          message: args.report.errorMessage,
        },
      });
    rejectExplicitDispatch(args.deps.db, {
      threadId: thread.id,
      requestId: args.command.requestId,
      now: Date.now(),
    });

    const activeTurnId = getActiveTurnId(args.deps, thread.id);

    if (
      reason === COMPETING_TURN_ERROR_CODE &&
      claim.kind === "automatic" &&
      activeTurnId !== null &&
      isUnmarkedProviderContinuationTurn(args.deps.db, thread.id, activeTurnId)
    ) {
      if (
        supersedeExplicitWaitForProviderTurnStart(args.deps.db, {
          threadId: thread.id,
          turnId: activeTurnId,
          now: Date.now(),
          allowAutomaticClaim: true,
        })
      ) {
        postCommitActions.push({
          run: (deps) => syncRetainedExplicitWaitTerminals(deps),
        });
      }
    }

    if (thread.status === "active" && activeTurnId === null) {
      applyLoggedThreadLifecycleEventInTransaction(
        args.deps,
        { event: { type: "stop.settled" }, threadId: thread.id },
        undefined,
        { inbox: "silent" },
      );
    }

    args.deps.hub.notifyThread(
      thread.id,
      claim.kind === "owner"
        ? ["events-appended", "status-changed", "work-changed"]
        : ["status-changed", "work-changed"],
      audienceForThread(args.deps.db, thread.id),
    );

    if (listQueuedThreadMessages(args.deps.db, thread.id).length > 0)
      postCommitActions.push({
        run: (deps) =>
          requestQueuedMessageDispatch(deps, {
            kind: "thread-ready",
            threadId: thread.id,
          }),
      });

    return { postCommitActions };
  }

  if (
    args.command.type === "turn.submit" &&
    args.report.errorCode === STEER_UNCONFIRMED_ERROR_CODE
  ) {
    settleUnconfirmedSteerInTransaction(args.deps.db, {
      requestId: args.command.requestId,
      threadId: thread.id,
    });

    return emptyCommandResultSideEffects();
  }

  if (
    args.command.type === "turn.submit" &&
    args.report.errorCode === TURN_START_UNCONFIRMED_ERROR_CODE
  ) {
    settleUnconfirmedTurnStartInTransaction(args.deps.db, {
      requestId: args.command.requestId,
      threadId: thread.id,
    });

    return emptyCommandResultSideEffects();
  }

  if (args.command.type === "turn.submit") {
    appendThreadEventInTransaction(args.deps.db, {
      threadId: thread.id,
      environmentId: thread.environmentId,
      type: "client/turn/rejected",
      scope: threadScope(),
      data: {
        requestId: args.command.requestId,
        reason: args.report.errorCode,
        message: args.report.errorMessage,
      },
    });

    if (
      args.report.errorCode === COMPETING_TURN_ERROR_CODE &&
      getActiveTurnId(args.deps, thread.id) !== null
    ) {
      return emptyCommandResultSideEffects();
    }
  }

  if (hasExpectedTurnCompletedEvent(args.deps, args.command)) {
    return emptyCommandResultSideEffects();
  }

  appendSystemErrorEventInTransaction(args.deps, {
    threadId: thread.id,
    environmentId: thread.environmentId,
    code: "thread_command_failed",
    message: `Command ${args.report.type} failed`,
    detail: args.report.errorMessage,
    expectedFailure: args.report.expectedFailure,
    commandErrorCode: args.report.errorCode,
    errorInfo: args.report.errorInfo,
    rateLimits: args.report.rateLimits,
    scope: getThreadFailureCommandErrorScope(args.command),
  });

  const failureReason =
    args.report.errorMessage?.trim() || `Command ${args.report.type} failed`;

  const failureCode = threadCommandFailureCode(
    args.report.errorCode,
    args.report.errorInfo,
  );

  const outcome = applyLoggedThreadLifecycleEventInTransaction(
    args.deps,
    {
      event: { type: "run.failed" },
      threadId: thread.id,
    },
    {
      outcome: "failed",
      reason: failureReason,
      errorCode: failureCode,
      summary: null,
      requestId: args.command.requestId,
    },
  );

  if (outcome.applied) {
    const failure = listOpenFailures(args.deps.db, [thread.id]).at(-1);

    if (failure !== undefined)
      updateFailure(
        args.deps.db,
        failure.id,
        { requestId: args.command.requestId },
        Date.now(),
      );
    args.deps.hub.notifyThread(
      thread.id,
      ["status-changed"],
      audienceForThread(args.deps.db, thread.id),
    );
    postCommitActions.push({
      run: (deps) => captureActionableProviderFailures(deps.db, [thread.id]),
    });
  }

  if (isParentNotifiableChildThread(thread)) {
    const parentThreadId = thread.parentThreadId;
    postCommitActions.push({
      run: (deps) =>
        queueChildThreadTurnNotificationBestEffort(deps, {
          childThread: thread,
          requestId: args.command.requestId,
          parentThreadId,
          turnStatus: "failed",
        }),
    });
  }

  return { postCommitActions };
}

export function settleThreadStartCommandResult(
  args: SettleThreadStartCommandResultArgs,
): CommandResultSideEffectsResult {
  const postCommitActions: CommandResultPostCommitAction[] = [];
  const thread = getThread(args.deps.db, args.command.threadId);

  if (!thread) {
    return emptyCommandResultSideEffects();
  }

  if (!args.report.ok) {
    clearThreadProvisionSchedule(thread.id);

    return settleThreadCommandFailure({
      command: args.command,
      deps: args.deps,
      report: args.report,
    });
  }

  const shouldSyncTitle =
    thread.title !== null &&
    inFlightThreadRpcGuard.isHeld(thread.id, "thread.start.title-sync");

  clearThreadProvisionSchedule(thread.id);
  const currentThread = getThread(args.deps.db, args.command.threadId);

  if (currentThread && currentThread.deletedAt !== null) {
    finalizeStoppedThreadInTransaction(args.deps, {
      threadId: currentThread.id,
    });

    return { postCommitActions };
  }

  if (
    currentThread &&
    !isThreadStartActivationStale(args.deps, {
      commandStartedAt: args.execution.createdAt,
      providerThreadId: args.report.result.providerThreadId,
      threadId: currentThread.id,
    })
  ) {
    const lifecycleEvent = lifecycleEventForSuccessfulThreadStart(args.command);
    recordEmptyThreadStartProviderSessionInTransaction({
      ...args,
      thread: currentThread,
    });

    const outcome = applyLoggedThreadLifecycleEventInTransaction(args.deps, {
      event: lifecycleEvent,
      threadId: currentThread.id,
    });

    if (outcome.applied) {
      args.deps.hub.notifyThread(
        currentThread.id,
        ["status-changed"],
        audienceForUser(currentThread.ownerUserId),
      );

      if (shouldAutoSendQueuedMessagesAfterThreadStart(args.command)) {
        postCommitActions.push({
          run: async (deps) => {
            const { runQueuedMessageDispatch } =
              await import("./queued-message-dispatch.js");

            await runQueuedMessageDispatch(deps, {
              kind: "provisioning-ended",
              threadId: currentThread.id,
            });
            await runQueuedMessageDispatch(deps, {
              kind: "thread-ready",
              threadId: currentThread.id,
            });
          },
        });
      }
    }
  }

  const threadTitle = thread.title;

  if (threadTitle && shouldSyncTitle) {
    postCommitActions.push({
      run: (deps) =>
        dispatchThreadRenameCommand(deps, {
          environment: {
            id: args.command.environmentId,
            hostId: args.execution.hostId,
          },
          providerId: thread.providerId,
          threadId: thread.id,
          title: threadTitle,
        }),
    });
  }

  return { postCommitActions };
}

function redeliverStaleSteer(
  args: SettleTurnSubmitCommandResultArgs,
): CommandResultSideEffectsResult | null {
  const { command } = args;

  if (
    args.report.ok ||
    args.report.errorCode !== STALE_TURN_ERROR_CODE ||
    command.target.mode === "start"
  ) {
    return null;
  }

  const thread = getThread(args.deps.db, command.threadId);

  if (
    thread?.status !== "active" ||
    thread.deletedAt !== null ||
    hasTerminalClientTurnRequestEvent(args.deps, command)
  ) {
    return null;
  }

  return {
    postCommitActions: [
      {
        run: (deps) => {
          trackInFlightTurnRequest(command.threadId);
          startLiveHostCommand(deps, {
            command: {
              ...command,
              target: { mode: "auto", expectedTurnId: null },
            },
            hostId: args.execution.hostId,
            timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
            onError: ({ error }) => {
              deps.logger.warn(
                { err: error, threadId: command.threadId },
                "Live turn submit command failed",
              );
            },
            onSettled: () => settleInFlightTurnRequest(deps, command.threadId),
          });
        },
      },
    ],
  };
}

export function settleTurnSubmitCommandResult(
  args: SettleTurnSubmitCommandResultArgs,
): CommandResultSideEffectsResult {
  const redelivered = redeliverStaleSteer(args);

  if (redelivered !== null) {
    return redelivered;
  }

  if (!args.report.ok) {
    return settleThreadCommandFailure({
      command: args.command,
      deps: args.deps,
      report: args.report,
    });
  }

  return emptyCommandResultSideEffects();
}

export function ensureThreadCanStartRequest(thread: Thread): void {
  if (isPreStartThreadStatus(thread.status)) {
    throwThreadNotWritable(
      thread,
      "still_starting",
      "Thread is still starting",
    );
  }
}

function isUnmaterializedClaudeStartSession(
  db: DbQueryConnection,
  thread: Pick<Thread, "id" | "originKind" | "providerId">,
): boolean {
  if (thread.providerId !== "claude-code" || thread.originKind === "fork") {
    return false;
  }

  const contextClearSequence =
    getLatestCompletedThreadContextClearSequence(db, {
      threadId: thread.id,
    }) ?? 0;

  if (contextClearSequence === 0) {
    const imported = db
      .select({ threadId: nativeThreadImports.threadId })
      .from(nativeThreadImports)
      .where(eq(nativeThreadImports.threadId, thread.id))
      .limit(1)
      .get();

    if (imported !== undefined) {
      return false;
    }
  }

  const materialized = db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, thread.id),
        gt(events.sequence, contextClearSequence),
        or(
          inArray(events.type, [
            "turn/input/accepted",
            "turn/started",
            "turn/completed",
          ]),
          and(
            eq(events.type, "system/thread-provisioning"),
            sql`json_extract(${events.data}, '$.provisioningId') LIKE 'thread-start:%'`,
          ),
        ),
      ),
    )
    .limit(1)
    .get();

  if (materialized !== undefined) {
    return false;
  }

  const failedStart = db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, thread.id),
        gt(events.sequence, contextClearSequence),
        or(
          eq(events.type, "client/turn/rejected"),
          and(
            eq(events.type, "system/error"),
            inArray(sql`json_extract(${events.data}, '$.code')`, [
              "provider_turn_start_failed",
              "thread_command_failed",
            ]),
          ),
        ),
      ),
    )
    .limit(1)
    .get();

  return failedStart !== undefined;
}

export async function prepareReadyThreadTurnCommand(
  deps: LoggedWorkSessionDeps,
  args: ThreadStartCommandArgs,
): Promise<PreparedReadyThreadTurnCommand> {
  await ensureHostSessionReadyForWork(deps, {
    hostId: args.environment.hostId,
  });

  const storedProviderThreadId = requireDispatchableProviderThreadId(
    deps,
    args.thread.id,
  );

  const providerThreadId =
    storedProviderThreadId !== null &&
    args.fork === null &&
    isUnmaterializedClaudeStartSession(deps.db, args.thread)
      ? null
      : storedProviderThreadId;

  if (providerThreadId) {
    const preparedCommand = await prepareTurnSubmitCommandPayload(deps, {
      environment: args.environment,
      execution: args.execution,
      input: args.input,
      ...(args.inputGroups !== undefined
        ? { inputGroups: args.inputGroups }
        : {}),
      permissionEscalation: args.permissionEscalation,
      providerThreadId,
      target: { mode: "start" },
      thread: args.thread,
    });

    return {
      command: addRequestIdToTurnSubmitCommandPayload({
        preparedCommand,
        requestId: args.requestId,
      }),
      mode: "turn.submit",
    };
  }

  const fork =
    args.fork ??
    resolveNativeImportFork(deps.db, {
      hostId: args.environment.hostId,
      providerId: args.thread.providerId,
      threadId: args.thread.id,
    });

  return {
    command: await buildThreadStartCommand(deps, { ...args, fork }),
    mode: "thread.start",
  };
}

export function settleThreadStopCommandResult(
  args: SettleThreadStopCommandResultArgs,
): CommandResultSideEffectsResult {
  if (args.command.intent === "interrupt") {
    rememberStopAwaitingDaemon(args);
  }

  if (args.report.ok && args.report.result.activeTurnRetained !== true) {
    settleDanglingBackgroundTasksForStoppedThreadInTransaction(args.deps, {
      threadId: args.command.threadId,
    });
    settleStoppedThreadUpdateWork(args.deps, args.command.threadId);
  }

  if (args.command.intent === "release") {
    const thread = getThread(args.deps.db, args.command.threadId);

    if (
      args.report.ok &&
      args.report.result.activeTurnRetained !== true &&
      (thread?.status === "idle" || thread?.status === "error")
    ) {
      args.deps.pendingInteractions.interruptPendingInteractionsForThreadIdsInTransaction(
        args.deps,
        {
          threadIds: [thread.id],
          reason: pendingInteractionStopReason("manual-stop"),
        },
      );
    }

    return emptyCommandResultSideEffects();
  }

  if (!args.report.ok) {
    const settleWithoutReply =
      !args.command.forceForUpdate &&
      (args.report.errorCode === "host_unavailable" ||
        args.report.errorCode === "command_timeout");

    if (
      args.report.errorCode !== "unknown_environment" &&
      !settleWithoutReply
    ) {
      return emptyCommandResultSideEffects();
    }

    settleDanglingBackgroundTasksForStoppedThreadInTransaction(args.deps, {
      threadId: args.command.threadId,
    });
    finalizeStoppedThreadInTransaction(args.deps, {
      threadId: args.command.threadId,
    });

    return {
      postCommitActions: [
        drainQueuedMessagesAfterStopAction(args.command.threadId),
      ],
    };
  }

  finalizeStoppedThreadInTransaction(args.deps, {
    ...(args.report.result.providerCheckpointId !== null
      ? { providerCheckpointId: args.report.result.providerCheckpointId }
      : {}),
    threadId: args.command.threadId,
  });

  return {
    postCommitActions: [
      {
        run: (deps) => {
          dispatchSettledArchivedThreadProviderArchiveCommand(deps, {
            threadId: args.command.threadId,
          });
        },
      },
      drainQueuedMessagesAfterStopAction(args.command.threadId),
    ],
  };
}

const storedDelegationItemSchema = z.object({
  providerThreadId: z.string(),
  item: threadEventDelegationItemSchema,
});

function settleStoppedThreadUpdateWork(
  deps: SettleThreadStopCommandResultArgs["deps"],
  threadId: string,
): void {
  const thread = getThread(deps.db, threadId);

  if (thread === null) return;
  const rows = listOpenThreadUpdateWorkRows(deps.db, threadId);
  const eventTypes = new Set<ThreadEventType>();

  for (const row of rows) {
    if (row.itemKind === "delegation") {
      const { item, providerThreadId } = storedDelegationItemSchema.parse(
        JSON.parse(row.data),
      );

      appendThreadEventsInTransaction(deps.db, [
        {
          threadId,
          environmentId: thread.environmentId,
          providerThreadId: row.providerThreadId,
          type: "item/delegation/completed",
          scope: threadScope(),
          data: {
            providerThreadId,
            item: { ...item, status: "interrupted" },
          },
        },
      ]);
      eventTypes.add("item/delegation/completed");
    } else if (row.turnId !== null) {
      appendThreadEventsInTransaction(deps.db, [
        {
          threadId,
          environmentId: thread.environmentId,
          providerThreadId: row.providerThreadId,
          type: "turn/completed",
          scope: turnScope(row.turnId),
          data: {
            providerThreadId: row.providerThreadId,
            status: "interrupted",
          },
          ...(row.parentToolCallId === null
            ? {}
            : { parentToolCallId: row.parentToolCallId }),
        },
      ]);
      eventTypes.add("turn/completed");
    }
  }

  if (eventTypes.size > 0)
    deps.hub.notifyThread(
      threadId,
      ["events-appended"],
      audienceForThread(deps.db, threadId),
      {
        timelineSequence: getLatestThreadSequence(deps.db, { threadId }),
        eventTypes: [...eventTypes],
      },
    );
}

function storageDeletionHeld(db: DbQueryConnection, threadId: string) {
  return (
    isPrivateBotThread(db, threadId) ||
    Boolean(
      db.get(sql`
      SELECT 1 FROM native_cleanup_holds h
      JOIN native_cleanup_holds prior ON prior.session_id=h.session_id AND prior.host_id=h.host_id
        AND prior.provider_id=h.provider_id AND prior.rowid<h.rowid
      JOIN events e ON e.thread_id=prior.thread_id AND e.type='thread/identity'
        AND e.provider_thread_id IN (h.session_id, upper(h.session_id))
      WHERE h.thread_id=${threadId} AND prior.thread_id!=h.thread_id AND h.reason='pending'
      LIMIT 1`),
    ) ||
    Boolean(
      db.get(sql`
      SELECT 1 FROM native_cleanup_holds h
      JOIN events e ON e.type='thread/identity' AND e.provider_thread_id=h.session_id AND e.thread_id!=h.thread_id
      JOIN threads previous ON previous.id=e.thread_id AND previous.provider_id=h.provider_id
      JOIN environments env ON env.id=e.environment_id AND env.host_id=h.host_id
      WHERE h.thread_id=${threadId} AND h.reason='pending'
        AND previous.deleted_at IS NOT NULL AND previous.storage_deleted_at IS NOT NULL
      LIMIT 1`),
    ) ||
    Boolean(
      db.get(sql`
      SELECT 1 FROM queued_thread_messages
      WHERE thread_id = ${threadId}
        AND (claimed_at IS NOT NULL OR claim_token IS NOT NULL)
      LIMIT 1
    `),
    )
  );
}

export function settleThreadStorageDeleteCommandResult(
  args: SettleThreadStorageDeleteCommandResultArgs,
): CommandResultSideEffectsResult {
  const row = getThread(args.deps.db, args.command.threadId);

  if (!row || row.deletedAt === null || row.storageDeletedAt !== null)
    return emptyCommandResultSideEffects();

  const target = {
    hostId: args.execution.hostId,
    environmentId: args.command.environmentId,
    at: args.execution.createdAt,
  };

  if (!args.report.ok) {
    if (
      row.storageRetention ||
      isThreadStorageRetentionRefusal(
        args.report.errorCode,
        args.report.errorMessage,
      )
    ) {
      const { hostId, environmentId } = row.storageRetention ?? target;

      threadStorageDeletionFailureCounts.delete(row.id);

      const receipt = {
        hostId,
        environmentId,
        retryAt: Date.now() + THREAD_STORAGE_RETENTION_RETRY_MS,
      };

      args.deps.db
        .update(threads)
        .set({
          storageRetention: classifyStorageRetention(
            args.deps.db,
            row.environmentId,
            receipt,
          ),
        })
        .where(eq(threads.id, row.id))
        .run();
    } else if (
      (args.command.nativeSessions &&
        args.report.errorCode === "native_cleanup_pending" &&
        row.environmentId === target.environmentId) ||
      isThreadStorageDeletionBackoffError(
        args.report.errorCode,
        args.report.errorMessage,
      )
    ) {
      scheduleThreadStorageDeletionBackoff(row.id, target.hostId);
    }

    return emptyCommandResultSideEffects();
  }

  if (storageRetentionBlocks(args.deps.db, row, target)) {
    return emptyCommandResultSideEffects();
  }

  captureNativeCleanupHolds(args.deps.db, row.id);

  if (storageDeletionHeld(args.deps.db, row.id))
    return emptyCommandResultSideEffects();
  settleDanglingBackgroundTasksForStoppedThreadInTransaction(args.deps, {
    threadId: args.command.threadId,
  });

  const expected = deletedThreadNativeSessions(
    args.deps.db,
    args.command.threadId,
    args.execution.hostId,
  );

  const requested = args.command.nativeSessions;
  const cleanup = args.report.result.nativeSessionCleanup;

  if (
    (requested &&
      (!cleanup || cleanup.preserved > requested.sessionIds.length)) ||
    (expected &&
      (expected.providerId !== requested?.providerId ||
        ("claudeProfileId" in expected
          ? expected.claudeProfileId
          : undefined) !==
          ("claudeProfileId" in requested
            ? requested.claudeProfileId
            : undefined) ||
        expected.sessionIds.some((id) => !requested.sessionIds.includes(id))))
  ) {
    args.deps.logger.warn(
      { threadId: args.command.threadId },
      "Host did not acknowledge native session cleanup",
    );

    return emptyCommandResultSideEffects();
  }

  if (cleanup?.preserved) {
    args.deps.logger.info(
      { threadId: args.command.threadId, preserved: cleanup.preserved },
      "Kept native sessions without exclusive ownership",
    );
  }

  settleNativeCleanupHolds(args.deps.db, {
    kind: "acknowledged",
    threadId: args.command.threadId,
    hostId: args.execution.hostId,
    requested,
    result: cleanup,
  });
  threadStorageDeletionFailureCounts.delete(args.command.threadId);
  markThreadStorageDeleted(args.deps.db, {
    threadId: args.command.threadId,
  });
  finalizeStoppedThreadInTransaction(args.deps, {
    ...(args.report.result.providerCheckpointId !== null
      ? { providerCheckpointId: args.report.result.providerCheckpointId }
      : {}),
    threadId: args.command.threadId,
  });

  return emptyCommandResultSideEffects();
}

const THREAD_STORAGE_RETENTION_RECEIPT_MESSAGE =
  "Thread storage has a retention receipt";

export const THREAD_STORAGE_RETENTION_RETRY_MS = 60 * 60 * 1000;

const THREAD_STORAGE_DELETION_INITIAL_BACKOFF_MS = 60_000;

const THREAD_STORAGE_DELETION_MAX_BACKOFF_MS = 60 * 60 * 1000;

interface ThreadStorageDeletionWait {
  hostId: string;
  phase: "pending" | "purging" | "drained";
  retryAt: number | null;
}

const threadStorageDeletionWaits = new Map<string, ThreadStorageDeletionWait>();

const loggedOfflineStorageDeletionHosts = new Set<string>();

const threadStorageDeletionFailureCounts = new Map<
  string,
  { hostId: string; count: number }
>();

function isThreadStorageDeletionBackoffError(
  code: string | null | undefined,
  message: string | null | undefined,
): boolean {
  if (code === "native_cleanup_pending" || code === "command_timeout") {
    return true;
  }

  const text = message ?? "";

  return (
    text.includes("Native session may still be in use") ||
    text.includes("Thread storage may still be in use") ||
    text.includes("Missing Codex rollout") ||
    text.includes("EBUSY") ||
    text.includes("EPERM")
  );
}

function scheduleThreadStorageDeletionBackoff(
  threadId: string,
  hostId: string,
): { failureCount: number; retryAfterMs: number } {
  const previous = threadStorageDeletionFailureCounts.get(threadId);

  const failureCount = previous?.hostId === hostId ? previous.count + 1 : 1;

  threadStorageDeletionFailureCounts.set(threadId, {
    hostId,
    count: failureCount,
  });

  const retryAfterMs = Math.min(
    THREAD_STORAGE_DELETION_INITIAL_BACKOFF_MS *
      2 ** Math.min(failureCount - 1, 6),
    THREAD_STORAGE_DELETION_MAX_BACKOFF_MS,
  );

  threadStorageDeletionWaits.set(threadId, {
    hostId,
    phase: "pending",
    retryAt: Date.now() + retryAfterMs,
  });

  return { failureCount, retryAfterMs };
}

function isThreadStorageRetentionRefusal(
  code: string | null | undefined,
  message: string | null | undefined,
): boolean {
  return (
    code === "command_failed" &&
    message === THREAD_STORAGE_RETENTION_RECEIPT_MESSAGE
  );
}

type StorageRetention = NonNullable<
  (typeof threads.$inferSelect)["storageRetention"]
>;

function classifyStorageRetention(
  db: DbQueryConnection,
  currentEnvironmentId: string | null,
  receipt: Pick<StorageRetention, "hostId" | "environmentId" | "retryAt">,
): StorageRetention {
  const { hostId, environmentId, retryAt } = receipt;
  const placement = { hostId, environmentId, retryAt };

  if (currentEnvironmentId === null)
    return { ...placement, phase: "held", reason: "environment-detached" };

  if (
    currentEnvironmentId !== environmentId ||
    getEnvironment(db, environmentId)?.hostId !== hostId
  )
    return { ...placement, phase: "held", reason: "placement-changed" };

  if (getHost(db, hostId)?.destroyedAt !== null)
    return { ...placement, phase: "held", reason: "host-destroyed" };

  return { ...placement, phase: "retry" };
}

function storageRetentionBlocks(
  db: DbQueryConnection,
  row: typeof threads.$inferSelect | null,
  target?: { hostId: string; environmentId: string; at: number },
): boolean {
  if (!row || row.deletedAt === null || row.storageDeletedAt !== null)
    return true;
  const receipt = row.storageRetention;

  if (!receipt) return false;

  const state = classifyStorageRetention(db, row.environmentId, receipt);

  if (state.phase === "held") {
    if (receipt.phase !== "held" || receipt.reason !== state.reason) {
      db.update(threads)
        .set({ storageRetention: state })
        .where(
          and(eq(threads.id, row.id), eq(threads.storageRetention, receipt)),
        )
        .run();
    }

    return true;
  }

  return (
    !target ||
    target.hostId !== receipt.hostId ||
    target.environmentId !== receipt.environmentId ||
    target.at < receipt.retryAt
  );
}

export async function prunePendingDeletedContent(
  db: DbConnection,
  threadId: string,
) {
  const wait = threadStorageDeletionWaits.get(threadId);

  if (!wait || wait.phase === "drained") return;

  const complete = db.transaction((tx) => {
    const row = getThread(tx, threadId);

    if (
      !row ||
      row.deletedAt === null ||
      row.storageDeletedAt !== null ||
      row.storageRetention !== null ||
      row.environmentId === null ||
      getEnvironment(tx, row.environmentId)?.hostId !== wait.hostId ||
      (row.status !== "idle" && row.status !== "error") ||
      storageDeletionHeld(tx, threadId) ||
      providerEnvironmentHasPendingWork(tx, threadId)
    )
      return null;

    return purgeThreadHistoryChunk(tx, {
      threadId,
      limit: DELETED_THREAD_HISTORY_CHUNK_ROWS,
      preserveIdentities: true,
    });
  });

  if (complete === null) return;

  wait.phase = complete ? "drained" : "purging";
}

export function requestThreadStorageDeletion(
  deps: CommandResultSideEffectsDeps,
  thread: Pick<Thread, "environmentId" | "id">,
  environment: { hostId: string; id: string } | null,
): void {
  if (storageDeletionHeld(deps.db, thread.id)) return;
  const row = getThread(deps.db, thread.id);
  const heldByRetention = row?.storageRetention != null;

  if (
    storageRetentionBlocks(
      deps.db,
      row,
      environment
        ? {
            hostId: environment.hostId,
            environmentId: environment.id,
            at: Date.now(),
          }
        : undefined,
    )
  )
    return;

  deps.pendingInteractions.interruptPendingInteractionsForThreadIds({
    threadIds: [thread.id],
    reason: "thread-deleted",
  });
  abortPluginToolCallsForThreads([thread.id], "thread-deleted");

  const host =
    environment === null ? null : getHost(deps.db, environment.hostId);

  if (
    thread.environmentId === null ||
    (host !== null && host.destroyedAt !== null)
  ) {
    threadStorageDeletionWaits.delete(thread.id);
    threadStorageDeletionFailureCounts.delete(thread.id);
    finalizeStoppedThread(deps, { threadId: thread.id });

    return;
  }

  if (environment === null) {
    deps.logger.warn(
      { environmentId: thread.environmentId, threadId: thread.id },
      "Thread storage deletion environment is unavailable",
    );

    return;
  }

  const hostLogFields = {
    environmentId: environment.id,
    hostId: environment.hostId,
    threadId: thread.id,
  };

  const wait = threadStorageDeletionWaits.get(thread.id);

  if (wait?.hostId === environment.hostId) {
    if (wait.retryAt !== null) {
      if (Date.now() < wait.retryAt) return;
    } else {
      if (!deps.hub.hasDaemonForHost(environment.hostId)) return;
      loggedOfflineStorageDeletionHosts.delete(environment.hostId);
      deps.logger.info(
        hostLogFields,
        "Thread storage deletion resumed after its host reconnected",
      );
    }
  }

  if (!deps.hub.hasDaemonForHost(environment.hostId)) {
    threadStorageDeletionWaits.set(thread.id, {
      hostId: environment.hostId,
      phase: "pending",
      retryAt: null,
    });

    if (!loggedOfflineStorageDeletionHosts.has(environment.hostId)) {
      loggedOfflineStorageDeletionHosts.add(environment.hostId);
      deps.logger.debug(
        hostLogFields,
        "Thread storage deletion is waiting for its host to reconnect",
      );
    }

    return;
  }

  threadStorageDeletionWaits.delete(thread.id);

  if (!inFlightThreadRpcGuard.claim(thread.id, "thread.storage.delete")) {
    return;
  }

  void withThreadStorageDeleteSlot(environment.hostId, () => {
    const command = deps.db.transaction((tx) => {
      const current = getThread(tx, thread.id);

      if (
        storageRetentionBlocks(tx, current, {
          hostId: environment.hostId,
          environmentId: environment.id,
          at: Date.now(),
        }) ||
        current?.environmentId !== environment.id ||
        getEnvironment(tx, environment.id)?.hostId !== environment.hostId
      )
        return;

      captureNativeCleanupHolds(tx, thread.id);

      if (storageDeletionHeld(tx, thread.id)) return;

      return buildThreadStorageDeleteCommand({
        nativeSessions: deletedThreadNativeSessions(
          tx,
          thread.id,
          environment.hostId,
        ),
        environmentId: environment.id,
        threadId: thread.id,
      });
    });

    if (!command) return Promise.resolve();

    return runLiveHostCommand(deps, {
      command,
      hostId: environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    })
      .then(() => {
        threadStorageDeletionFailureCounts.delete(thread.id);

        if (
          heldByRetention &&
          getThread(deps.db, thread.id)?.storageRetention == null
        ) {
          deps.logger.info(
            hostLogFields,
            "Thread storage deletion finished after its retention receipt was removed",
          );
        }
      })
      .catch((error) => {
        const refused =
          error instanceof ApiError &&
          isThreadStorageRetentionRefusal(error.body.code, error.body.message);

        if (
          isHostUnavailableApiError(error) &&
          !deps.hub.hasDaemonForHost(environment.hostId)
        ) {
          threadStorageDeletionWaits.set(thread.id, {
            hostId: environment.hostId,
            phase: "pending",
            retryAt: null,
          });

          if (!loggedOfflineStorageDeletionHosts.has(environment.hostId)) {
            loggedOfflineStorageDeletionHosts.add(environment.hostId);
            deps.logger.debug(
              { ...hostLogFields, err: error },
              "Thread storage deletion is waiting for its host to reconnect",
            );
          }

          return;
        }

        if (refused) {
          if (!getThread(deps.db, thread.id)?.storageRetention) {
            deps.logger.error(
              hostLogFields,
              "Thread storage refusal could not be verified in the database",
            );

            return;
          }

          if (!heldByRetention) {
            deps.logger.info(
              {
                ...hostLogFields,
                retryAfterMs: THREAD_STORAGE_RETENTION_RETRY_MS,
              },
              "Thread storage deletion is held by a retention receipt",
            );
          }

          return;
        }

        const existingWait = threadStorageDeletionWaits.get(thread.id);

        if (
          existingWait?.hostId === environment.hostId &&
          existingWait.retryAt !== null &&
          existingWait.retryAt > Date.now()
        ) {
          const failureCount =
            threadStorageDeletionFailureCounts.get(thread.id)?.count ?? 1;

          const retryAfterMs = Math.max(0, existingWait.retryAt - Date.now());

          const logFields = {
            err: error,
            threadId: thread.id,
            failureCount,
            retryAfterMs,
          };

          if (failureCount === 1) {
            deps.logger.warn(
              logFields,
              "Thread storage deletion command failed",
            );
          } else {
            deps.logger.debug(
              logFields,
              "Thread storage deletion command failed; backing off",
            );
          }

          return;
        }

        const errorCode =
          error instanceof ApiError ? error.body.code : undefined;

        const errorMessage =
          error instanceof ApiError
            ? error.body.message
            : error instanceof Error
              ? error.message
              : String(error);

        if (isThreadStorageDeletionBackoffError(errorCode, errorMessage)) {
          const { failureCount, retryAfterMs } =
            scheduleThreadStorageDeletionBackoff(thread.id, environment.hostId);

          const logFields = {
            err: error,
            threadId: thread.id,
            failureCount,
            retryAfterMs,
          };

          if (failureCount === 1) {
            deps.logger.warn(
              logFields,
              "Thread storage deletion command failed",
            );
          } else {
            deps.logger.debug(
              logFields,
              "Thread storage deletion command failed; backing off",
            );
          }

          return;
        }

        deps.logger.warn(
          { err: error, threadId: thread.id },
          "Thread storage deletion command failed",
        );
      });
  }).finally(() => {
    inFlightThreadRpcGuard.release(thread.id, "thread.storage.delete");
  });
}

function drainQueuedMessagesAfterStopAction(
  threadId: string,
): CommandResultPostCommitAction {
  return {
    run: (deps) => {
      requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
    },
  };
}

export function settleThreadPlanCancelCommandResult(
  args: SettleThreadPlanCancelCommandResultArgs,
): CommandResultSideEffectsResult {
  if (!args.report.ok || !args.report.result.cancelled) {
    return emptyCommandResultSideEffects();
  }

  const activeTurnId = getActiveTurnId(args.deps, args.command.threadId);

  if (activeTurnId !== null && activeTurnId !== args.command.expectedTurnId) {
    return emptyCommandResultSideEffects();
  }

  finalizeStoppedThreadInTransaction(args.deps, {
    threadId: args.command.threadId,
  });

  return emptyCommandResultSideEffects();
}

function dispatchThreadStartFromRequest(
  deps: Pick<AppDeps, "db" | "hub">,
  args: DispatchThreadStartFromRequestArgs,
): DispatchThreadStartFromRequestResult {
  const result: DispatchThreadStartFromRequestResult = deps.db.transaction(
    (tx) => {
      const currentThread = getThread(tx, args.threadId);

      const activeProvisionContext =
        args.sourceThreadStatus === "starting"
          ? getThreadProvisionContext(deps.db, args.threadId)
          : null;

      const isProvisionHandoff = activeProvisionContext !== null;

      if (args.sourceThreadStatus === "starting" && !isProvisionHandoff)
        return { completedProvisionSequence: null, disposition: "blocked" };

      if (
        !currentThread ||
        currentThread.deletedAt !== null ||
        currentThread.archivedAt !== null ||
        idleMoveAttempt(tx, args.threadId) ||
        currentThread.status === "stopping"
      ) {
        return {
          completedProvisionSequence: null,
          disposition: "blocked",
        };
      }

      if (isProvisionHandoff && !isPreStartThreadStatus(currentThread.status)) {
        return {
          completedProvisionSequence: null,
          disposition: "blocked",
        };
      }

      if (activeProvisionContext !== null) {
        if (
          activeProvisionContext.request.overflowReturn &&
          !overflowDestinationReady(deps, args.hostId)
        )
          throw new ApiError(
            409,
            "placement_refused",
            "The overflow machine is unavailable.",
          );
        const transfer = activeProvisionContext.request.historyTransfer;

        if (transfer) {
          const route = overflowRoute(
            deps.db,
            transfer.origin,
            transfer.target,
          );

          if (
            pendingIdleHistory(tx, args.threadId) !== null ||
            hasManagedContext(deps.db, currentThread) ||
            !overflowHookActive() ||
            route.kind !== "explicit" ||
            route.existingChats === "off" ||
            (transfer.includeOlder &&
              route.existingChats !== "include-older") ||
            activeProvisionContext.request.clientRequestId !==
              args.command.requestId ||
            currentThread.environmentId !== args.command.environmentId ||
            getEnvironment(tx, args.command.environmentId)?.hostId !==
              transfer.target ||
            getEnvironment(tx, transfer.sourceEnvironmentId)?.hostId !==
              transfer.origin
          )
            throw new ApiError(
              409,
              "placement_refused",
              "Conversation history transfer permission or destination changed.",
            );
        }

        if (
          activeProvisionContext.request.checkout &&
          (activeProvisionContext.request.clientRequestId !==
            args.command.requestId ||
            currentThread.environmentId !== args.command.environmentId ||
            checkoutDispatchBlocker(tx, args.threadId, activeProvisionContext))
        )
          throw staleCheckout();
        tx.update(threads)
          .set({
            startupContext: sql`json_set(${threads.startupContext}, '$.kind', 'dispatched')`,
          })
          .where(
            and(
              eq(threads.id, args.threadId),
              sql`json_extract(${threads.startupContext}, '$.state.provisioningId') = ${activeProvisionContext.state.provisioningId}`,
            ),
          )
          .run();
      }

      let completedProvisionSequence: number | null = null;

      if (
        activeProvisionContext !== null &&
        activeProvisionContext.state.provisionEventSequence !== null
      ) {
        completedProvisionSequence = appendThreadProvisioningEventInTransaction(
          tx,
          {
            threadId: args.threadId,
            environmentId: args.command.environmentId,
            provisioningId: activeProvisionContext.state.provisioningId,
            status: "completed",
            entries: [],
          },
        );
      }

      return {
        completedProvisionSequence,
        disposition: "started",
      };
    },
    { behavior: "immediate" },
  );

  if (result.completedProvisionSequence !== null) {
    deps.hub.notifyThread(
      args.threadId,
      ["events-appended"],
      audienceForThread(deps.db, args.threadId),
      {
        timelineSequence: result.completedProvisionSequence,
        eventTypes: ["system/thread-provisioning"],
      },
    );
  }

  return result;
}

export async function requestThreadStart(
  deps: CommandResultSideEffectsDeps,
  args: ThreadStartCommandArgs,
): Promise<void> {
  await threadStartRequestDeduper.run(args.thread.id, () =>
    requestThreadStartOnce(deps, args),
  );
}

async function requestThreadStartOnce(
  deps: CommandResultSideEffectsDeps,
  args: ThreadStartCommandArgs,
): Promise<void> {
  if (hasLiveThreadStartInFlight(args.thread.id)) {
    return;
  }

  const command = await buildThreadStartCommand(deps, {
    ...args,
  });

  if (hasLiveThreadStartInFlight(args.thread.id)) {
    return;
  }

  await ensureHostSessionReadyForWork(deps, {
    hostId: args.environment.hostId,
  });

  if (args.thread.status === "starting") {
    const startup = getThreadProvisionContext(deps.db, args.thread.id);
    const checkout = startup?.request.checkout;

    if (startup && checkout) {
      const environment = getEnvironment(deps.db, command.environmentId);

      if (
        !environment ||
        environment.status !== "ready" ||
        environment.id !== args.environment.id ||
        environment.path !== command.workspaceContext.workspacePath ||
        startup.request.clientRequestId !== args.requestId ||
        checkout.placement.kind !== "verified"
      )
        throw staleCheckout();
      assertCheckoutEnvironment(checkout, environment);
      await verifyStartupCheckout(deps, args.thread, startup, checkout);

      if (
        getThreadProvisionContext(deps.db, args.thread.id)?.state
          .provisioningId !== startup.state.provisioningId
      )
        return;
    }
  }

  const result = dispatchThreadStartFromRequest(deps, {
    hostId: args.environment.hostId,
    command,
    sourceThreadStatus: args.thread.status,
    threadId: args.thread.id,
  });

  if (result.disposition === "started") {
    inFlightThreadRpcGuard.claim(args.thread.id, "thread.start");

    if (args.syncGeneratedTitle) {
      inFlightThreadRpcGuard.claim(args.thread.id, "thread.start.title-sync");
    }

    void runLiveHostCommand(deps, {
      command,
      hostId: args.environment.hostId,
      timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    })
      .catch((error) => {
        if (
          error instanceof Error &&
          expectedLiveHostCommandErrorLogFields(error) !== null
        )
          return;
        deps.logger.warn(
          { err: error, threadId: args.thread.id },
          "Live thread start command failed",
        );
      })
      .finally(() => {
        inFlightThreadRpcGuard.release(args.thread.id, "thread.start");
        inFlightThreadRpcGuard.release(
          args.thread.id,
          "thread.start.title-sync",
        );

        if (getThreadProvisionContext(deps.db, args.thread.id) !== null) {
          scheduleThreadProvisioningAdvance(deps, args.thread.id);
        }
      });
  }
}

function requestThreadStop(
  deps: CommandResultSideEffectsDeps,
  args: RequestThreadStopArgs,
): void {
  if (!markThreadStopRequested(deps, args)) {
    const thread = getThread(deps.db, args.threadId);

    if (!thread || thread.archivedAt === null) {
      return;
    }
  }

  dispatchThreadStopCommand(deps, args);
}

export const TURN_START_DEADLINE_MS = 5 * 60_000;

export const TURN_START_DEADLINE_RECONNECT_GRACE_MS = 60_000;

const TURN_START_DEADLINE_MINUTES = TURN_START_DEADLINE_MS / 60_000;

interface TurnStartDeadlineCandidate {
  environmentId: string;
  hostId: string;
  threadId: string;
}

function isAwaitingTurnStartPastDeadline(deadline: number) {
  return and(
    eq(threads.status, "active"),
    isNull(threads.deletedAt),
    lte(threads.statusChangedAt, deadline),
    sql`COALESCE((
      SELECT latest.created_at
      FROM ${events} AS latest INDEXED BY events_thread_type_sequence_idx
      WHERE latest.thread_id = ${threads.id}
        AND latest.type = 'turn/completed'
      ORDER BY latest.sequence DESC
      LIMIT 1
    ), ${deadline}) <= ${deadline}`,
    sql`NOT EXISTS (
      SELECT 1
      FROM (
        SELECT sequence, json_extract(data, '$.requestId') AS request_id
        FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${threads.id} AND type = 'client/turn/requested'
        ORDER BY sequence DESC
        LIMIT 1
      ) AS request
      CROSS JOIN (
        SELECT sequence, turn_id, json_extract(data, '$.clientRequestId') AS request_id
        FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${threads.id} AND type = 'turn/input/accepted'
        ORDER BY sequence DESC
        LIMIT 1
      ) AS accepted
      WHERE accepted.sequence > request.sequence
        AND accepted.request_id = request.request_id
        AND accepted.turn_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM events AS started
          WHERE started.thread_id = ${threads.id}
            AND started.turn_id = accepted.turn_id
            AND started.type = 'turn/started'
            AND started.parent_tool_call_id IS NULL
            AND started.sequence < accepted.sequence
        )
        AND NOT EXISTS (
          SELECT 1 FROM events AS completed
          WHERE completed.thread_id = ${threads.id}
            AND completed.turn_id = accepted.turn_id
            AND completed.type = 'turn/completed'
        )
        AND EXISTS (
          SELECT 1 FROM events AS progress INDEXED BY events_thread_type_sequence_idx
          WHERE progress.thread_id = ${threads.id}
            AND progress.type = 'item/completed'
            AND progress.sequence > accepted.sequence
            AND progress.turn_id = accepted.turn_id
            AND progress.parent_tool_call_id IS NULL
            AND progress.created_at > ${deadline}
        )
    )`,
  );
}

function markTurnStartDeadlineStopInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: { candidate: TurnStartDeadlineCandidate; deadline: number },
): boolean {
  const { candidate } = args;

  const stillAwaiting = deps.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.id, candidate.threadId),
        isAwaitingTurnStartPastDeadline(args.deadline),
      ),
    )
    .get();

  if (
    stillAwaiting === undefined ||
    getExplicitClaim(deps.db, candidate.threadId) !== null
  ) {
    return false;
  }

  if (
    !markThreadStoppingWithEventInTransaction(deps, {
      reason: "provider-turn-idle",
      threadId: candidate.threadId,
    })
  ) {
    return false;
  }

  appendSystemErrorEventInTransaction(deps, {
    threadId: candidate.threadId,
    environmentId: candidate.environmentId,
    code: "provider_turn_start_deadline",
    message: `The provider did not start the turn within ${TURN_START_DEADLINE_MINUTES} minutes, so Omnyo stopped it. Send a message to try again.`,
    scope: threadScope(),
  });

  return true;
}

function stopRunWhoseTurnNeverStarted(
  deps: CommandResultSideEffectsDeps,
  args: {
    candidate: TurnStartDeadlineCandidate;
    deadline: number;
    now: number;
  },
): void {
  const { candidate } = args;

  const daemonConnectedAt = deps.hub.getDaemonConnectedAtForHost(
    candidate.hostId,
  );

  if (
    daemonConnectedAt === null ||
    args.now - daemonConnectedAt < TURN_START_DEADLINE_RECONNECT_GRACE_MS
  ) {
    return;
  }

  if (getActiveTurnId(deps, candidate.threadId) !== null) {
    return;
  }

  const notificationBuffer = new NotificationBuffer();

  const stopping = deps.db.transaction(
    (tx) =>
      markTurnStartDeadlineStopInTransaction(
        { ...deps, db: tx, hub: notificationBuffer },
        { candidate, deadline: args.deadline },
      ),
    { behavior: "immediate" },
  );

  notificationBuffer.flushInto(deps.hub);

  if (!stopping) {
    return;
  }

  deps.logger.warn(
    { threadId: candidate.threadId },
    "Stopping a run whose turn never started",
  );
  dispatchThreadStopCommand(deps, {
    environmentId: candidate.environmentId,
    hostId: candidate.hostId,
    interruptionReason: "provider-turn-idle",
    threadId: candidate.threadId,
  });

  const thread = getThread(deps.db, candidate.threadId);

  if (thread && isParentNotifiableChildThread(thread)) {
    void queueChildThreadTurnNotificationBestEffort(deps, {
      childThread: thread,
      parentThreadId: thread.parentThreadId,
      turnStatus: "failed",
      failureContext: `was stopped by Omnyo because its provider did not start the turn within ${TURN_START_DEADLINE_MINUTES} minutes`,
    });
  }
}

export function stopRunsWhoseTurnNeverStarted(
  deps: CommandResultSideEffectsDeps,
  now: number,
): void {
  const deadline = now - TURN_START_DEADLINE_MS;

  const candidates: TurnStartDeadlineCandidate[] = deps.db
    .select({
      environmentId: environments.id,
      hostId: environments.hostId,
      threadId: threads.id,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(isAwaitingTurnStartPastDeadline(deadline))
    .all();

  for (const candidate of candidates) {
    stopRunWhoseTurnNeverStarted(deps, { candidate, deadline, now });
  }
}

function markThreadStopRequested(
  deps: CommandResultSideEffectsDeps,
  args: RequestThreadStopArgs,
  interruptionAlreadyAppended = false,
): boolean {
  const notificationBuffer = new NotificationBuffer();
  deps.db.transaction(
    (tx) => {
      markThreadStoppingWithEventInTransaction(
        {
          ...deps,
          db: tx,
          hub: notificationBuffer,
        },
        {
          reason: args.interruptionReason,
          threadId: args.threadId,
        },
        interruptionAlreadyAppended,
      );
    },
    { behavior: "immediate" },
  );
  notificationBuffer.flushInto(deps.hub);

  const currentThread = getThread(deps.db, args.threadId);

  return currentThread?.status === "stopping";
}

function dispatchThreadStopCommand(
  deps: CommandResultSideEffectsDeps,
  args: RequestThreadStopArgs,
): void {
  if (!inFlightThreadRpcGuard.claim(args.threadId, "thread.stop")) {
    return;
  }

  void runLiveHostCommand(deps, {
    command: buildThreadStopCommand({ ...args, intent: "interrupt" }),
    hostId: args.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  })
    .catch((error) => {
      deps.logger.warn(
        { err: error, threadId: args.threadId },
        "Live thread stop command failed",
      );
    })
    .finally(() => {
      inFlightThreadRpcGuard.release(args.threadId, "thread.stop");
    });
}

function rememberStopAwaitingDaemon(
  args: SettleThreadStopCommandResultArgs,
): void {
  const { hostId } = args.execution;

  if (
    !args.report.ok &&
    args.report.errorCode === "host_unavailable" &&
    getLatestSessionForHost(args.deps.db, { hostId })?.status === "active"
  ) {
    stopsAwaitingDaemon.set(args.command.threadId, {
      hostId,
      sentAt: args.execution.createdAt,
    });

    return;
  }

  stopsAwaitingDaemon.delete(args.command.threadId);
}

export function resendStopsAwaitingDaemon(
  deps: CommandResultSideEffectsDeps,
  hostId: string,
): void {
  for (const [threadId, awaiting] of stopsAwaitingDaemon) {
    if (awaiting.hostId !== hostId) continue;
    stopsAwaitingDaemon.delete(threadId);
    const thread = getThread(deps.db, threadId);

    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.environmentId === null ||
      (thread.status !== "idle" && thread.status !== "error") ||
      hasStoredTurnRequestEventSince(deps.db, {
        since: awaiting.sentAt,
        threadId,
      })
    ) {
      continue;
    }

    dispatchThreadStopCommand(deps, {
      environmentId: thread.environmentId,
      hostId,
      interruptionReason: "manual-stop",
      threadId,
    });
  }
}

function requestPreStartThreadStop(
  deps: RequestThreadStopForCurrentStateDeps,
  thread: RequestThreadStopForCurrentStateThread,
  interruptionAlreadyAppended = false,
): void {
  requestQueuedMessageDispatch(deps, {
    kind: "provisioning-ended",
    threadId: thread.id,
  });
  const notificationBuffer = new NotificationBuffer();

  const result: RequestPreStartThreadStopResult = deps.db.transaction(
    (tx) => {
      const txDeps = {
        ...deps,
        db: tx,
        hub: notificationBuffer,
      };

      const currentThread = getThread(tx, thread.id);

      if (!currentThread) {
        return {
          abandonedProvider: false,
          cancelHostId: null,
          environmentId: null,
          finalized: true,
        };
      }

      const hasProvisioningContext =
        currentThread.status === "starting" &&
        hasActiveThreadProvisioningContext(deps, currentThread.id);

      if (
        !isPreStartThreadStatus(currentThread.status) &&
        currentThread.status !== "stopping" &&
        !hasProvisioningContext
      ) {
        return {
          abandonedProvider: false,
          cancelHostId: null,
          environmentId: currentThread.environmentId,
          finalized: false,
        };
      }

      if (currentThread.status !== "stopping") {
        markThreadStoppingWithEventInTransaction(
          txDeps,
          {
            reason: "manual-stop",
            threadId: currentThread.id,
          },
          interruptionAlreadyAppended,
        );
      }

      const abandonedContext = hasProvisioningContext
        ? getThreadProvisionContext(deps.db, currentThread.id)
        : null;

      const abandonedProvider =
        abandonedContext?.request.environmentIntent.type === "provider" &&
        abandonedContext.state.environmentId === null;

      if (hasProvisioningContext) {
        appendProvisioningInterruptedEventInTransaction(txDeps, currentThread);
      }

      clearThreadProvisionSchedule(currentThread.id);

      const environmentId = currentThread.environmentId;

      const environment =
        environmentId === null ? null : getEnvironment(tx, environmentId);

      const cancellation =
        environment === null
          ? "ready_to_finalize"
          : cancelEnvironmentProvisioningForThreadStopInTransaction(txDeps, {
              environmentId: environment.id,
              threadId: currentThread.id,
            });

      if (cancellation === "awaiting_host_cancel" && environment !== null) {
        return {
          abandonedProvider,
          cancelHostId: environment.hostId,
          environmentId: environment.id,
          finalized: false,
        };
      }

      finalizeStoppedThreadInTransaction(txDeps, {
        threadId: currentThread.id,
      });

      return {
        abandonedProvider,
        cancelHostId: null,
        environmentId,
        finalized: true,
      };
    },
    { behavior: "immediate" },
  );

  notificationBuffer.flushInto(deps.hub);

  if (result.abandonedProvider) {
    cancelAbandonedProviderCreations(deps, thread.id);
  }

  if (!result.finalized && result.environmentId && result.cancelHostId) {
    void advanceEnvironmentProvisioning(deps, {
      environmentId: result.environmentId,
    }).catch((error) =>
      deps.logger.warn(
        { environmentId: result.environmentId, error },
        "Environment cancellation failed",
      ),
    );
  }
}

function hasLiveThreadRuntime(
  deps: ThreadLifecycleReadDeps,
  thread: RequestThreadStopForCurrentStateThread,
): boolean {
  return (
    thread.status === "active" ||
    hasLiveThreadStartInFlight(thread.id) ||
    (thread.status === "stopping" && getActiveTurnId(deps, thread.id) !== null)
  );
}

export function requestThreadStopForCurrentState(
  deps: RequestThreadStopForCurrentStateDeps,
  thread: RequestThreadStopForCurrentStateThread,
  environment: RequestThreadStopForCurrentStateEnvironment | null,
): void {
  if (hasLiveThreadRuntime(deps, thread)) {
    if (environment === null) {
      return;
    }

    requestThreadStop(deps, {
      environmentId: environment.id,
      hostId: environment.hostId,
      interruptionReason: "manual-stop",
      threadId: thread.id,
    });

    return;
  }

  if (
    isPreStartThreadStatus(thread.status) ||
    thread.status === "stopping" ||
    hasActiveThreadProvisioningContext(deps, thread.id)
  ) {
    requestPreStartThreadStop(deps, thread);
  }
}

type ExplicitThreadStopReason = Extract<
  SystemThreadInterruptedReason,
  "manual-stop" | "app-update"
>;

export async function stopThreadForCurrentState(
  deps: RequestThreadStopForCurrentStateDeps,
  thread: RequestThreadStopForCurrentStateThread,
  environment: RequestThreadStopForCurrentStateEnvironment | null,
  options?: { intent?: "context-clear"; requireStopped?: true | "confirmed" },
): Promise<void> {
  await stopThreadExplicitly(deps, thread, environment, {
    intent: options?.intent ?? "manual-stop",
    requireStopped: options?.requireStopped ?? false,
  });
}

export async function stopThreadForAppUpdate(
  deps: RequestThreadStopForCurrentStateDeps,
  thread: RequestThreadStopForCurrentStateThread,
  environment: RequestThreadStopForCurrentStateEnvironment | null,
  options: Pick<ThreadStopCommandArgs, "forceForUpdate"> = {},
): Promise<void> {
  await stopThreadExplicitly(deps, thread, environment, {
    intent: "app-update",
    forceForUpdate: options.forceForUpdate,
    requireStopped: true,
  });
}

async function stopThreadExplicitly(
  deps: RequestThreadStopForCurrentStateDeps,
  thread: RequestThreadStopForCurrentStateThread,
  environment: RequestThreadStopForCurrentStateEnvironment | null,
  options:
    | { intent: "app-update"; forceForUpdate?: true; requireStopped: true }
    | {
        intent: "manual-stop" | "context-clear";
        requireStopped: boolean | "confirmed";
      },
): Promise<void> {
  const interruptionReason =
    options.intent === "context-clear" ? null : options.intent;

  const appended =
    interruptionReason === null
      ? null
      : deps.db.transaction(
          (tx) => {
            const current = getThread(tx, thread.id);

            if (current === null) return null;

            if (
              interruptionReason === "app-update" &&
              isThreadQueueAutoSendPaused(tx, thread.id)
            )
              return { continuationId: null, interrupted: false };

            if (interruptionReason === "manual-stop") {
              cancelExplicitWaitForStop(tx, {
                threadId: thread.id,
                now: Date.now(),
              });
            }

            const continuationId =
              interruptionReason === "app-update"
                ? queueAppUpdateContinuationInTransaction(
                    { ...deps, db: tx },
                    current,
                  )
                : null;

            appendThreadInterruptedEventInTransaction(tx, {
              threadId: thread.id,
              reason: interruptionReason,
            });

            return { continuationId, interrupted: true };
          },
          { behavior: "immediate" },
        );

  if (appended?.interrupted) {
    deps.terminalSessions.stopManagedCommands(thread.id);

    if (interruptionReason === "manual-stop") {
      syncRetainedExplicitWaitTerminals(deps);
    }

    deps.hub.notifyThread(
      thread.id,
      ["events-appended"],
      audienceForThread(deps.db, thread.id),
      {
        timelineSequence: getLatestThreadSequence(deps.db, {
          threadId: thread.id,
        }),
        eventTypes: ["system/thread/interrupted"],
      },
    );
  }

  const continuationId = appended?.continuationId ?? null;

  if (continuationId !== null)
    deps.hub.notifyThread(
      thread.id,
      ["queue-changed"],
      audienceForThread(deps.db, thread.id),
    );

  await revokeThreadDesktopBrowserControl(deps, thread.id);

  const failure = await threadStopRequestDeduper.run(thread.id, () =>
    stopThreadUntilSettled(deps, thread.id, environment, {
      interruptionReason: interruptionReason ?? "manual-stop",
      forceForUpdate:
        options.intent === "app-update" ? options.forceForUpdate : undefined,
    }),
  );

  if (failure === "unconfirmed") {
    if (options.requireStopped === "confirmed")
      throw new Error("Host did not acknowledge the thread stop.");

    return;
  }

  if (failure === null) {
    return;
  }

  const stillRunning = getThread(deps.db, thread.id)?.status;

  if (
    continuationId !== null &&
    (stillRunning === "active" ||
      stillRunning === "starting" ||
      hasThreadUpdateBackgroundWork(deps.db, thread.id))
  )
    deleteQueuedThreadMessage(deps.db, deps.hub, continuationId);

  if (options.requireStopped) {
    throw failure.error;
  }

  if (
    failure.intent === "release" &&
    !isHostUnavailableApiError(failure.error)
  ) {
    throw failure.error;
  }
}

function isUnansweredStopError(error: unknown): boolean {
  return (
    isHostUnavailableApiError(error) ||
    (error instanceof ApiError && error.body.code === "command_timeout")
  );
}

async function stopThreadUntilSettled(
  deps: RequestThreadStopForCurrentStateDeps,
  threadId: string,
  environment: RequestThreadStopForCurrentStateEnvironment | null,
  options: {
    interruptionReason: ExplicitThreadStopReason;
    forceForUpdate?: true;
  },
): Promise<ThreadStopSettlement> {
  const args =
    environment === null
      ? null
      : {
          environmentId: environment.id,
          hostId: environment.hostId,
          threadId,
          ...options,
        };

  for (let round = 0; round < MAX_EXPLICIT_THREAD_STOP_ROUNDS; round += 1) {
    const current = getThread(deps.db, threadId);

    if (current === null) {
      return "unconfirmed";
    }

    if (hasLiveThreadRuntime(deps, current)) {
      if (args === null) {
        return "unconfirmed";
      }

      if (markThreadStopRequested(deps, args, true)) {
        const interrupted = await runAwaitedThreadStopCommand(deps, {
          command: buildThreadStopCommand({ ...args, intent: "interrupt" }),
          hostId: args.hostId,
        });

        if (interrupted.failure !== null) {
          const afterInterrupt = getThread(deps.db, threadId);

          if (
            afterInterrupt?.status === "idle" ||
            afterInterrupt?.status === "error"
          ) {
            if (isUnansweredStopError(interrupted.failure.error)) {
              return args.forceForUpdate ? interrupted.failure : "unconfirmed";
            }

            continue;
          }
        }

        return interrupted.failure;
      }

      const settled = getThread(deps.db, threadId);

      if (
        settled === null ||
        (settled.status !== "idle" && settled.status !== "error")
      ) {
        return "unconfirmed";
      }
    } else if (
      isPreStartThreadStatus(current.status) ||
      current.status === "stopping" ||
      hasActiveThreadProvisioningContext(deps, threadId)
    ) {
      requestPreStartThreadStop(deps, current, true);

      return "unconfirmed";
    }

    if (args === null) {
      return "unconfirmed";
    }

    const released = await runAwaitedThreadStopCommand(deps, {
      command: buildThreadStopCommand({ ...args, intent: "release" }),
      hostId: args.hostId,
    });

    if (released.failure !== null) {
      return released.failure;
    }

    if (released.result?.activeTurnRetained === true) {
      deps.logger.warn(
        { threadId },
        "Host daemon kept an active turn on release; interrupting it for the explicit stop",
      );

      if (!reviveThreadFromRetainedTurn(deps, threadId)) {
        const interrupted = await runAwaitedThreadStopCommand(deps, {
          command: buildThreadStopCommand({ ...args, intent: "interrupt" }),
          hostId: args.hostId,
        });

        return interrupted.failure;
      }

      continue;
    }

    const afterRelease = getThread(deps.db, threadId);

    if (afterRelease === null || !hasLiveThreadRuntime(deps, afterRelease)) {
      return null;
    }
  }

  return {
    error: new ApiError(
      409,
      "invalid_request",
      `Thread ${threadId} kept starting turns while it was being stopped`,
    ),
    intent: "interrupt",
  };
}

function reviveThreadFromRetainedTurn(
  deps: RequestThreadStopForCurrentStateDeps,
  threadId: string,
): boolean {
  const current = getThread(deps.db, threadId);

  if (current === null) {
    return false;
  }

  if (current.status === "idle" || current.status === "error") {
    applyLoggedThreadLifecycleEvent(deps, {
      event: { type: "run.started" },
      threadId,
    });
  }

  const revived = getThread(deps.db, threadId);

  return revived !== null && hasLiveThreadRuntime(deps, revived);
}

async function runAwaitedThreadStopCommand(
  deps: RequestThreadStopForCurrentStateDeps,
  args: { command: ThreadStopCommand; hostId: string },
): Promise<AwaitedThreadStopOutcome> {
  const { command } = args;

  const kind =
    command.intent === "release" ? "thread.stop.release" : "thread.stop";

  inFlightThreadRpcGuard.share(command.threadId, kind);

  try {
    const result = await runLiveHostCommand(deps, {
      command,
      hostId: args.hostId,
      timeoutMs: AWAITED_THREAD_STOP_TIMEOUT_MS,
    });

    return { failure: null, result };
  } catch (error) {
    deps.logger.warn(
      { err: error, intent: command.intent, threadId: command.threadId },
      "Awaited thread stop command failed",
    );

    return { failure: { error, intent: command.intent }, result: null };
  } finally {
    inFlightThreadRpcGuard.release(command.threadId, kind);
  }
}

function interruptActiveTurnForThreadInTransaction(
  deps: ThreadLifecycleTransactionDeps,
  args: InterruptActiveTurnForThreadArgs,
): boolean {
  const activeTurnId = getActiveTurnId(deps, args.threadId);

  if (!activeTurnId) {
    return false;
  }

  const providerThreadId = getLastProviderThreadId(deps, args.threadId);

  const appendedThreadInterruptedEvent =
    applyActiveTurnInterruptionInTransaction(deps, {
      activeTurnId,
      environmentId: args.environmentId,
      ...(args.providerCheckpointId !== undefined
        ? { providerCheckpointId: args.providerCheckpointId }
        : {}),
      providerThreadId,
      reason: args.reason,
      threadId: args.threadId,
    });

  const eventTypes: ThreadEventType[] = ["turn/completed"];

  if (appendedThreadInterruptedEvent) {
    eventTypes.push("system/thread/interrupted");
  }

  deps.hub.notifyThread(
    args.threadId,
    ["events-appended", "status-changed"],
    audienceForThread(deps.db, args.threadId),
    {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: args.threadId,
      }),
      eventTypes,
    },
  );

  return appendedThreadInterruptedEvent;
}

function interruptActiveThreads(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: InterruptActiveThreadsArgs,
): InterruptActiveThreadsResult {
  if (args.threads.length === 0) {
    return { threads: [] };
  }

  const results: InterruptedActiveThreadResult[] = [];
  const threadIds = args.threads.map((thread) => thread.threadId);
  const effectiveReason = args.cause ?? args.reason;
  const lifecycleEvent = lifecycleEventForInterruptedThread(effectiveReason);
  const shelfChanges = new NotificationBuffer();

  deps.db.transaction(
    (tx) => {
      const stateByThreadId = new Map(
        listThreadTurnInterruptionEventStates(tx, { threadIds }).map(
          (state) => [state.threadId, state],
        ),
      );

      const eventArgs: ThreadEventAppendArgs[] = [];

      const recoveryCandidates: Array<{
        threadId: string;
        failureMessage: string | null;
        requestId:
          | ReturnType<typeof parseStoredTurnRequestEvent>["requestId"]
          | undefined;
        canAutoContinue: boolean;
      }> = [];

      for (const thread of args.threads) {
        if (getExplicitClaim(tx, thread.threadId) !== null) continue;
        const currentThread = getThread(tx, thread.threadId);
        const state = stateByThreadId.get(thread.threadId);
        const activeTurnId = state?.activeTurnId ?? null;
        const providerThreadId = state?.latestProviderThreadId ?? null;

        const failureMessage =
          threadCommandFailureMessageForInterruption(effectiveReason);

        let requestId:
          | ReturnType<typeof parseStoredTurnRequestEvent>["requestId"]
          | undefined;

        const lastRequestRow = getLastStoredTurnRequestEvent(
          tx,
          thread.threadId,
        );

        if (lastRequestRow !== null) {
          try {
            requestId = parseStoredTurnRequestEvent(lastRequestRow).requestId;
          } catch {
            requestId = undefined;
          }
        }

        const canAutoContinue =
          args.continueMissingTurns === true &&
          (currentThread?.status === "active" ||
            currentThread?.status === "starting");

        recoveryCandidates.push({
          threadId: thread.threadId,
          failureMessage,
          requestId,
          canAutoContinue,
        });

        if (activeTurnId !== null) {
          eventArgs.push({
            threadId: thread.threadId,
            environmentId: thread.environmentId,
            providerThreadId,
            type: "turn/completed",
            scope: turnScope(activeTurnId),
            data: {
              providerThreadId,
              status: "interrupted",
            },
          });
        }

        if (failureMessage !== null) {
          eventArgs.push({
            threadId: thread.threadId,
            environmentId: thread.environmentId,
            providerThreadId,
            type: "system/error",
            scope:
              activeTurnId !== null ? turnScope(activeTurnId) : threadScope(),
            data: buildSystemErrorEventData({
              code: "thread_command_failed",
              commandErrorCode:
                describeInterruptionFailure(effectiveReason).code,
              message: failureMessage,
              detail:
                threadCommandFailureDetailForInterruption(effectiveReason),
            }),
          });
        }

        eventArgs.push({
          threadId: thread.threadId,
          type: "system/thread/interrupted",
          scope: threadScope(),
          data: {
            reason: args.reason,
            ...(args.cause ? { cause: args.cause } : {}),
          },
        });
        results.push({
          continuationQueued: false,
          failureEventAppended: failureMessage !== null,
          threadId: thread.threadId,
          interruptedTurnId: activeTurnId,
        });
      }

      if (eventArgs.length === 0) return;
      appendThreadEventsInTransaction(tx, eventArgs);

      for (const candidate of recoveryCandidates) {
        if (
          effectiveReason === "host-removed" &&
          getThread(tx, candidate.threadId)?.status === "active"
        ) {
          applyLoggedThreadLifecycleEventInTransaction(
            { db: tx, hub: shelfChanges, logger: deps.logger },
            { event: { type: "stop.requested" }, threadId: candidate.threadId },
          );
        }

        applyLoggedThreadLifecycleEventInTransaction(
          { db: tx, hub: shelfChanges, logger: deps.logger },
          { event: lifecycleEvent, threadId: candidate.threadId },
          candidate.failureMessage === null
            ? interruptionInboxRunEndHint(effectiveReason)
            : {
                outcome: "failed",
                reason: candidate.failureMessage,
                errorCode: describeInterruptionFailure(effectiveReason).code,
                summary: null,
                ...(candidate.requestId === undefined
                  ? {}
                  : { requestId: candidate.requestId }),
              },
        );

        if (candidate.canAutoContinue) {
          const queued = queueMissingTurnContinuationInTransaction(
            { ...deps, db: tx },
            candidate.threadId,
            stateByThreadId.get(candidate.threadId)?.activeTurnId ?? null,
          );

          if (queued) {
            const target = results.find(
              (entry) => entry.threadId === candidate.threadId,
            );

            if (target !== undefined) target.continuationQueued = true;
          }
        }
      }
    },
    { behavior: "immediate" },
  );

  if (results.length === 0) return { threads: [] };
  shelfChanges.flushInto(deps.hub);
  deps.pendingInteractions.interruptPendingInteractionsForThreadIds({
    threadIds: results.map((result) => result.threadId),
    reason: pendingInteractionStopReason(effectiveReason),
  });
  abortPluginToolCallsForThreads(
    results.map((result) => result.threadId),
    "thread-stopped",
  );

  for (const result of results) {
    const eventTypes: ThreadEventType[] = ["system/thread/interrupted"];

    if (result.failureEventAppended) {
      eventTypes.unshift("system/error");
    }

    if (result.interruptedTurnId !== null) {
      eventTypes.unshift("turn/completed");
    }

    const thread = getThread(deps.db, result.threadId);
    const threadAudience = audienceForUser(thread?.ownerUserId);

    deps.hub.notifyThread(
      result.threadId,
      ["events-appended", "status-changed"],
      threadAudience,
      {
        timelineSequence: getLatestThreadSequence(deps.db, {
          threadId: result.threadId,
        }),
        eventTypes,
        ...(thread ? buildThreadStatusChangeMetadata(deps, thread) : {}),
      },
    );

    if (result.continuationQueued) {
      deps.hub.notifyThread(result.threadId, ["queue-changed"], threadAudience);
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: result.threadId,
      });
    }

    if (
      result.interruptedTurnId !== null &&
      thread &&
      isParentNotifiableChildThread(thread)
    ) {
      void queueChildThreadTurnNotificationBestEffort(deps, {
        childThread: thread,
        turnId: result.interruptedTurnId,
        parentThreadId: thread.parentThreadId,
        turnStatus: "interrupted",
        interruption: {
          reason: args.reason,
          ...(args.cause ? { cause: args.cause } : {}),
        },
      });
    }
  }

  captureActionableProviderFailures(
    deps.db,
    results.map((result) => result.threadId),
  );

  return { threads: results };
}

const AUTOMATIC_CONTINUATION_RESTART_WINDOW_MS = 10 * 60_000;

const MAX_AUTOMATIC_RESTART_RECOVERIES_IN_WINDOW = 3;

function hasExceededDaemonRestartRetryBudget(
  db: DbTransaction,
  threadId: string,
): boolean {
  const rows = db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/thread/interrupted"),
        gte(
          events.createdAt,
          Date.now() - AUTOMATIC_CONTINUATION_RESTART_WINDOW_MS,
        ),
        sql`json_extract(${events.data}, '$.reason') = 'host-daemon-restarted'`,
      ),
    )
    .limit(MAX_AUTOMATIC_RESTART_RECOVERIES_IN_WINDOW + 1)
    .all();

  return rows.length > MAX_AUTOMATIC_RESTART_RECOVERIES_IN_WINDOW;
}

type ContinuationTransactionDeps = Omit<
  LoggedPendingInteractionWorkSessionDeps,
  "db"
> & {
  db: DbTransaction;
};

function queueMissingTurnContinuationInTransaction(
  deps: ContinuationTransactionDeps,
  threadId: string,
  interruptedTurnId: string | null,
): boolean {
  const thread = getThread(deps.db, threadId);

  if (
    thread === null ||
    thread === undefined ||
    thread.status !== "error" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.visibility !== "visible" ||
    hasLiveThreadStartInFlight(threadId) ||
    hasLiveThreadStopInFlight(threadId) ||
    isThreadContinuationInFlight(threadId) ||
    isThreadQueueAutoSendPaused(deps.db, threadId) ||
    deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(threadId) ||
    getExplicitClaim(deps.db, threadId) !== null ||
    getQueuedThreadContinuation(deps.db, threadId) !== null ||
    hasExceededDaemonRestartRetryBudget(deps.db, threadId)
  )
    return false;

  const createdId = createInterruptedTurnContinuationInTransaction(
    deps,
    threadId,
    interruptedTurnId,
    "Please continue.",
    { asRetry: true, replayUnacceptedInput: true },
  );

  if (createdId === null) return false;

  recordRetryDecision(deps.db, {
    threadId,
    retryQueuedMessageId: createdId,
    now: Date.now(),
  });

  return true;
}

const APP_UPDATE_CONTINUATION_TEXT =
  "Omnyo paused this turn to install an update. Please continue where you left off.";

function queueAppUpdateContinuationInTransaction(
  deps: ContinuationTransactionDeps,
  thread: Thread,
): string | null {
  if (
    getExplicitClaim(deps.db, thread.id) !== null ||
    (thread.status !== "active" &&
      thread.status !== "starting" &&
      !hasThreadUpdateBackgroundWork(deps.db, thread.id)) ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.visibility !== "visible" ||
    hasLiveThreadStopInFlight(thread.id) ||
    isThreadContinuationInFlight(thread.id) ||
    getQueuedThreadContinuation(deps.db, thread.id)?.failureReason === null
  )
    return null;

  const queued = listQueuedThreadMessages(deps.db, thread.id);

  if (thread.status === "starting") {
    const request = readThreadProvisionContext(deps.db, thread.id)?.request;

    if (
      request === undefined ||
      request.seedWithoutRun ||
      request.execution === null
    )
      return null;
    const execution = request.execution;

    const permissionMode = permissionModeSchema.safeParse(
      execution.permissionMode,
    ).data;

    if (permissionMode === undefined || request.input.length === 0) return null;

    if (
      queued.some(
        (row) =>
          row.content === JSON.stringify(request.input) &&
          row.model === execution.model &&
          row.permissionMode === permissionMode &&
          row.reasoningLevel === execution.reasoningLevel &&
          row.serviceTier === execution.serviceTier &&
          isIdleDrainableQueuedMessage(row),
      )
    )
      return null;

    return createQueuedThreadMessageInTransaction(deps.db, {
      threadId: thread.id,
      position: "first",
      content: request.input,
      model: execution.model,
      reasoningLevel: execution.reasoningLevel,
      permissionMode,
      serviceTier: execution.serviceTier,
      waitingOn: null,
      sendAt: null,
      payload: { kind: "continuation" },
      systemNotice: null,
      deliveryMode: "queue",
    }).id;
  }

  if (queued.some(isIdleDrainableQueuedMessage)) return null;

  return createInterruptedTurnContinuationInTransaction(
    deps,
    thread.id,
    getActiveTurnId(deps, thread.id),
    APP_UPDATE_CONTINUATION_TEXT,
  );
}

function createInterruptedTurnContinuationInTransaction(
  deps: ContinuationTransactionDeps,
  threadId: string,
  interruptedTurnId: string | null,
  text: string,
  options?: { asRetry?: boolean; replayUnacceptedInput?: boolean },
): string | null {
  if (getExplicitClaim(deps.db, threadId) !== null) return null;
  const request = getLastStoredTurnRequestEvent(deps.db, threadId);

  if (request === null) {
    if (!options?.replayUnacceptedInput) return null;

    const startup = readThreadProvisionContext(deps.db, threadId);

    if (
      startup === null ||
      startup.request.seedWithoutRun ||
      startup.request.execution === null ||
      startup.request.input.length === 0
    ) {
      return null;
    }

    const permissionMode = permissionModeSchema.safeParse(
      startup.request.execution.permissionMode,
    ).data;

    if (permissionMode === undefined) return null;

    return createQueuedThreadMessageInTransaction(deps.db, {
      threadId,
      position: "first",
      content: startup.request.input.map((block) => ({
        ...block,
        visibility: "agent-only" as const,
      })),
      model: startup.request.execution.model,
      reasoningLevel: startup.request.execution.reasoningLevel,
      permissionMode,
      serviceTier: startup.request.execution.serviceTier,
      waitingOn: null,
      sendAt: null,
      payload: options.asRetry
        ? {
            kind: "retry",
            retryOfTurnRequestId: startup.request.clientRequestId,
            attempt: 2,
            reason: "Host connection interrupted",
          }
        : { kind: "continuation" },
      systemNotice: null,
      deliveryMode: "queue",
    }).id;
  }

  let interruptedRequest: ReturnType<typeof parseStoredTurnRequestEvent>;

  try {
    interruptedRequest = parseStoredTurnRequestEvent(request);

    if (isStandaloneBuiltinCompactCommand(interruptedRequest.input))
      return null;
  } catch {
    deps.logger.warn(
      { threadId },
      "Interrupted turn recovery requires a valid stored request",
    );

    return null;
  }

  const execution = interruptedRequest.execution;

  const permissionMode = permissionModeSchema.safeParse(
    execution.permissionMode,
  ).data;

  if (permissionMode === undefined) return null;

  const failed = {
    request: interruptedRequest,
    requestSequence: request.sequence,
  };

  const shouldReplayInput =
    options?.replayUnacceptedInput === true &&
    !wasFailedTurnInputAccepted(deps.db, { threadId, failed }) &&
    interruptedRequest.input.length > 0;

  const content = shouldReplayInput
    ? interruptedRequest.input.map((block) => ({
        ...block,
        visibility: "agent-only" as const,
      }))
    : [
        {
          type: "text" as const,
          text,
          mentions: [],
          visibility: "agent-only" as const,
        },
      ];

  const chain = retryChain(interruptedRequest);

  const created = createQueuedThreadMessageInTransaction(deps.db, {
    threadId,
    requestedBy: recoveryRequester(deps.db, threadId, failed, {
      turnId: interruptedTurnId,
      replayInput: shouldReplayInput,
    }),
    ...(options?.asRetry ? { position: "first" as const } : {}),
    content,
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    permissionMode,
    serviceTier: execution.serviceTier,
    waitingOn: null,
    sendAt: null,
    payload: options?.asRetry
      ? {
          kind: "retry",
          retryOfTurnRequestId: chain.originalRequestId,
          attempt: chain.attemptNumber + 1,
          reason: "Host connection interrupted",
        }
      : { kind: "continuation" },
    systemNotice: null,
    deliveryMode: "queue",
  });

  return created.id;
}

export function interruptActiveThreadsForHost(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: InterruptActiveThreadsForHostArgs,
): InterruptActiveThreadsResult {
  const activeThreads = deps.db
    .select({
      environmentId: environments.id,
      threadId: threads.id,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(
          threads.status,
          args.includeStopping ? ["active", "stopping"] : ["active"],
        ),
        isNull(threads.deletedAt),
      ),
    )
    .all();

  return interruptActiveThreads(deps, {
    threads: activeThreads,
    reason: args.reason,
    ...(args.cause ? { cause: args.cause } : {}),
  });
}

export function finalizeStoppedThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: FinalizeStoppedThreadArgs,
): void {
  const notificationBuffer = new NotificationBuffer();
  deps.db.transaction(
    (tx) =>
      finalizeStoppedThreadInTransaction(
        {
          ...deps,
          db: tx,
          hub: notificationBuffer,
        },
        args,
      ),
    { behavior: "immediate" },
  );
  notificationBuffer.flushInto(deps.hub);
  requestQueuedMessageDispatch(deps, {
    kind: "thread-ready",
    threadId: args.threadId,
  });
  dispatchSettledArchivedThreadProviderArchiveCommand(deps, {
    threadId: args.threadId,
  });
}

export function finalizeStoppedThreadInTransaction(
  deps: FinalizeStoppedThreadTransactionDeps,
  args: FinalizeStoppedThreadArgs,
): void {
  const currentThread = getThread(deps.db, args.threadId);

  if (!currentThread) {
    return;
  }

  const interruptionReason =
    getLatestThreadInterruptedReason(deps.db, {
      threadId: currentThread.id,
    }) ?? "manual-stop";

  const resolvedFailure =
    interruptionReason === "provider-turn-idle"
      ? resolveFailedTurnDetails(deps.db, currentThread.id)
      : null;

  let appendedThreadInterruptedEvent = false;

  if (
    currentThread.status === "active" ||
    currentThread.status === "stopping"
  ) {
    appendedThreadInterruptedEvent = interruptActiveTurnForThreadInTransaction(
      deps,
      {
        environmentId: currentThread.environmentId,
        ...(args.providerCheckpointId !== undefined
          ? { providerCheckpointId: args.providerCheckpointId }
          : {}),
        threadId: currentThread.id,
        reason: interruptionReason,
      },
    );

    if (!appendedThreadInterruptedEvent) {
      const outcome = applyLoggedThreadLifecycleEventInTransaction(
        deps,
        {
          event: lifecycleEventForInterruptedThread(interruptionReason),
          threadId: currentThread.id,
        },
        interruptionInboxRunEndHint(interruptionReason, resolvedFailure),
      );

      if (outcome.applied) {
        deps.hub.notifyThread(
          currentThread.id,
          ["status-changed"],
          audienceForUser(currentThread.ownerUserId),
        );
      }
    }
  } else if (isPreStartThreadStatus(currentThread.status)) {
    const outcome = applyLoggedThreadLifecycleEventInTransaction(
      deps,
      {
        event: lifecycleEventForInterruptedThread(interruptionReason),
        threadId: currentThread.id,
      },
      interruptionInboxRunEndHint(interruptionReason, resolvedFailure),
    );

    if (outcome.applied) {
      deps.hub.notifyThread(
        currentThread.id,
        ["status-changed"],
        audienceForUser(currentThread.ownerUserId),
      );
    }
  }

  const finalizedThread = getThread(deps.db, args.threadId);

  if (!finalizedThread) {
    return;
  }

  if (finalizedThread.deletedAt === null) {
    deps.pendingInteractions.interruptPendingInteractionsForThreadIdsInTransaction(
      deps,
      {
        threadIds: [finalizedThread.id],
        reason: pendingInteractionStopReason(interruptionReason),
      },
    );
    abortPluginToolCallsForThreads([finalizedThread.id], "thread-stopped");

    if (!appendedThreadInterruptedEvent) {
      appendThreadInterruptedEventIfMissingInTransaction(deps, {
        reason: interruptionReason,
        threadId: finalizedThread.id,
      });
    }
  }

  if (finalizedThread.deletedAt !== null) {
    deps.pendingInteractions.interruptPendingInteractionsForThreadIdsInTransaction(
      deps,
      {
        threadIds: [finalizedThread.id],
        reason: "thread-deleted",
      },
    );
    abortPluginToolCallsForThreads([finalizedThread.id], "thread-deleted");

    clearThreadProvisionSchedule(finalizedThread.id);

    if (storageDeletionHeld(deps.db, finalizedThread.id)) return;

    if (finalizedThread.storageDeletedAt === null) {
      if (storageRetentionBlocks(deps.db, finalizedThread)) return;
      const { id: threadId, environmentId } = finalizedThread;

      if (inFlightThreadRpcGuard.isHeld(threadId, "thread.storage.delete"))
        return;

      if (environmentId === null) {
        settleNativeCleanupHolds(deps.db, {
          kind: "unverified-location",
          threadId,
        });
      } else {
        const environment = getEnvironment(deps.db, environmentId);
        const host = environment ? getHost(deps.db, environment.hostId) : null;

        if (!host || host.destroyedAt === null) return;

        settleNativeCleanupHolds(deps.db, {
          kind: "host-destroyed",
          hostId: host.id,
          threadId,
        });
      }

      markThreadStorageDeleted(deps.db, { threadId });
    }

    if (providerEnvironmentHasPendingWork(deps.db, finalizedThread.id)) return;

    if (
      !purgeThreadHistoryChunk(deps.db, {
        threadId: finalizedThread.id,
        limit: DELETED_THREAD_HISTORY_CHUNK_ROWS,
      })
    )
      return;

    deleteThread(deps.db, deps.hub, finalizedThread.id);

    if (finalizedThread.environmentId !== null)
      refreshProviderRetirement(deps, finalizedThread.environmentId);
  }
}

export async function reconcileDaemonReportedThreads(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: ReconcileDaemonReportedThreadsArgs,
): Promise<void> {
  const activeThreadIdSet = new Set(args.activeThreadIds);

  const pendingThreads = deps.db
    .select({
      deletedAt: threads.deletedAt,
      environmentId: environments.id,
      id: threads.id,
      status: threads.status,
      storageDeletedAt: threads.storageDeletedAt,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(threads.status, [
          "active",
          "idle",
          "error",
          "starting",
          "stopping",
        ]),
        or(
          isNotNull(threads.deletedAt),
          eq(threads.status, "stopping"),
          and(
            isNotNull(threads.archivedAt),
            or(
              inArray(threads.status, ["active", "starting"]),
              args.activeThreadIds.length > 0
                ? inArray(threads.id, [...args.activeThreadIds])
                : undefined,
            ),
          ),
        ),
      ),
    )
    .all();

  for (const thread of pendingThreads) {
    if (thread.deletedAt !== null) {
      if (thread.storageDeletedAt === null) {
        requestThreadStorageDeletion(deps, thread, {
          hostId: args.hostId,
          id: thread.environmentId,
        });
      }

      continue;
    }

    if (activeThreadIdSet.has(thread.id)) {
      requestThreadStop(deps, {
        environmentId: thread.environmentId,
        hostId: args.hostId,
        interruptionReason: "manual-stop",
        threadId: thread.id,
      });
      continue;
    }

    finalizeStoppedThread(deps, {
      threadId: thread.id,
    });
  }

  if (args.activeThreadIds.length > 0) {
    const erroredThreads = deps.db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(environments, eq(threads.environmentId, environments.id))
      .where(
        and(
          eq(environments.hostId, args.hostId),
          eq(threads.status, "error"),
          isNull(threads.deletedAt),
          isNull(threads.archivedAt),
          inArray(threads.id, [...args.activeThreadIds]),
        ),
      )
      .all();

    for (const thread of erroredThreads) {
      if (getExplicitClaim(deps.db, thread.id) !== null) continue;
      applyLoggedThreadLifecycleEvent(deps, {
        event: { type: "run.started" },
        threadId: thread.id,
      });
    }
  }

  const threadIdsStillReporting = [
    ...args.activeThreadIds,
    ...args.undeliveredEventThreadIds,
  ];

  const activeButMissing = deps.db
    .select({ environmentId: environments.id, id: threads.id })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        eq(threads.status, "active"),
        isNull(threads.deletedAt),
        threadIdsStillReporting.length > 0
          ? notInArray(threads.id, threadIdsStillReporting)
          : undefined,
      ),
    )
    .all();

  const missingTurns = activeButMissing.filter((thread) => {
    if (getExplicitClaim(deps.db, thread.id) !== null) return false;

    if (!isThreadQueueAutoSendPaused(deps.db, thread.id)) return true;
    finalizeStoppedThread(deps, { threadId: thread.id });

    return false;
  });

  interruptActiveThreads(deps, {
    threads: missingTurns.map((thread) => ({
      environmentId: thread.environmentId,
      threadId: thread.id,
    })),
    reason: "host-daemon-restarted",
    continueMissingTurns: true,
    cause: args.sameDaemonInstance ? "host-connection-lost" : undefined,
  });

  if (args.activeThreadIds.length === 0) {
    return;
  }

  const inactiveButActive = deps.db
    .select({ environmentId: environments.id, id: threads.id })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, args.hostId),
        inArray(threads.status, ["starting", "idle"]),
        isNull(threads.deletedAt),
        isNull(threads.archivedAt),
        inArray(threads.id, [...args.activeThreadIds]),
      ),
    )
    .all();

  const blockedRevivalThreadIds = new Set(
    listThreadIdsWithLatestHostDaemonRestartInterruption(deps.db, {
      threadIds: inactiveButActive.map((thread) => thread.id),
    }),
  );

  const stoppedWhileAwayThreadIds = new Set(
    listThreadIdsStoppedSinceLastTurnStart(deps.db, {
      threadIds: inactiveButActive.map((thread) => thread.id),
    }),
  );

  for (const thread of inactiveButActive) {
    if (getExplicitClaim(deps.db, thread.id) !== null) continue;

    if (blockedRevivalThreadIds.has(thread.id)) {
      continue;
    }

    if (stoppedWhileAwayThreadIds.has(thread.id)) {
      dispatchThreadStopCommand(deps, {
        environmentId: thread.environmentId,
        hostId: args.hostId,
        interruptionReason: "manual-stop",
        threadId: thread.id,
      });

      continue;
    }

    applyLoggedThreadLifecycleEvent(deps, {
      event: { type: "run.started" },
      threadId: thread.id,
    });
    clearThreadProvisionSchedule(thread.id);
  }
}
