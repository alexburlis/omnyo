import {
  environmentAttemptSchema,
  sameEnvironmentAttempt,
  type EnvironmentAttempt,
} from "../environments/environment-attempt.js";
import {
  createEventId,
  createQueuedThreadMessageInTransaction,
  environmentHasLiveThreads,
  environments,
  getEnvironment,
  getPreparingEnvironment,
  updatePreparingEnvironment,
  getHost,
  getLastStoredTurnRequestEvent,
  getThread,
  patchThreadPluginMetadata,
  threads,
  type DbNotifier,
  type DbTransaction,
} from "@omnyo/db";
import {
  permissionModeSchema,
  threadScope,
  type StartedOnBehalfOf,
} from "@omnyo/domain";
import {
  readAllowedCommandErrorCode,
  readAllowedTransportCode,
} from "@omnyo/process-utils/error-reporting-privacy";
import { and, eq, isNull } from "drizzle-orm";
import type { AppDeps } from "../../types.js";
import { audienceForUser } from "../../ws/audience.js";
import { applyLoggedEnvironmentLifecycleEventInTransaction } from "../environments/lifecycle-outcome.js";
import { OVERFLOW_PLUGIN_ID } from "./automatic-overflow.js";
import { applyLoggedThreadLifecycleEventInTransaction } from "./lifecycle-outcome.js";
import {
  appendThreadEventInTransaction,
  appendThreadProvisioningEventInTransaction,
  parseStoredTurnRequestEvent,
} from "./thread-events.js";
import {
  getThreadProvisionContext,
  hiddenRetryInput,
  type ThreadProvisionContext,
} from "./thread-startup-store.js";
import { retryChain, wasFailedTurnInputAccepted } from "./turn-failed.js";

type ReturnDeps = {
  db: DbTransaction;
  hub: DbNotifier;
  logger: AppDeps["logger"];
};

type ReturnStart = Extract<
  NonNullable<ThreadProvisionContext["request"]["overflowReturn"]>,
  { kind: "start" }
>;

export function restoreOverflowStart(
  db: DbTransaction,
  threadId: string,
  original: ReturnStart,
  titleProvided: boolean,
  startedOnBehalfOf: StartedOnBehalfOf | null = null,
) {
  db.update(threads)
    .set({
      environmentId: null,
      claudeProfileBinding: original.binding,
      startupContext: JSON.stringify({
        kind: "pending",
        environmentIntent: original.intent,
        machinePinned: true,
        unprofiled: original.unprofiled,
        fork: null,
        startedOnBehalfOf,
        titleProvided,
        moveNote: null,
      }),
    })
    .where(eq(threads.id, threadId))
    .run();
}

export function pinReturnedFollowUp(
  db: DbTransaction,
  threadId: string,
  queuedMessageId: string,
  workspace?: EnvironmentAttempt | null,
) {
  const result = patchThreadPluginMetadata(db, {
    threadId,
    pluginId: OVERFLOW_PLUGIN_ID,
    set: {
      returnedMessageId: queuedMessageId,
      returnedWorkspace: workspace ?? null,
    },
    remove: [],
  });

  if (!result.ok) throw new Error("Could not pin returned message");
}

interface OverflowFailure {
  stage: "provisioning" | "attach";
  code: string | undefined;
  detail: string;
}

function overflowFailureCode({ code, detail }: OverflowFailure) {
  if (
    code === "host_offline" ||
    code === "checkout_conflict" ||
    code === "checkout_changed"
  )
    return code;

  const known =
    readAllowedCommandErrorCode(code) ?? readAllowedTransportCode(code);

  if (known && known !== "command_failed") return known;

  if (detail === "The overflow machine is unavailable.")
    return "overflow_destination_unavailable";

  if (/host is not connected|host disconnected/iu.test(detail))
    return "host_offline";

  if (/\b(?:cancelled|canceled|aborted)\b/iu.test(detail)) return "cancelled";

  if (/\btimed out\b/iu.test(detail)) return "command_timeout";

  if (
    /source commit changed|workspace changed or could not be reproduced/iu.test(
      detail,
    )
  )
    return "copy_source_changed";

  if (
    /does not match its checksum|did not verify both Git trees/iu.test(detail)
  )
    return "copy_verification_failed";

  const systemCode = /(?:^|: )(E[A-Z_]+)\b/u.exec(detail)?.[1];

  const cause =
    readAllowedCommandErrorCode(systemCode) ??
    readAllowedTransportCode(systemCode);

  if (cause) return cause;

  if (
    code === "placement_refused" ||
    code === "workspace_busy" ||
    code === "environment_provider_failed" ||
    code === "environment_provider_rejected" ||
    code === "provisioning_interrupted"
  )
    return code;

  return known ?? "thread_provisioning_failed";
}

export function requeueFailedOverflow(
  deps: ReturnDeps,
  threadId: string,
  environmentId: string | null,
  failure: OverflowFailure,
) {
  const { db } = deps;
  const context = getThreadProvisionContext(db, threadId);
  const original = context?.request.overflowReturn;

  if (!context || !original || context.request.seedWithoutRun) return false;
  const thread = getThread(db, threadId);

  if (
    !thread ||
    thread.status !== "starting" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    (environmentId !== null && thread.environmentId !== environmentId)
  )
    return false;

  const transfer = context.request.historyTransfer;
  const source = transfer && getEnvironment(db, transfer.sourceEnvironmentId);

  if (
    original.kind === "follow-up" &&
    (!transfer ||
      !source ||
      source.hostId !== transfer.origin ||
      source.projectId !== thread.projectId ||
      source.status !== "ready" ||
      source.teardownStatus !== null ||
      (thread.environmentId !== source.id &&
        thread.environmentId !== context.state.environmentId))
  )
    return false;

  if (
    original.kind === "start" &&
    thread.environmentId !== context.state.environmentId
  )
    return false;

  const row = getLastStoredTurnRequestEvent(db, threadId);

  if (!row) return false;
  const request = parseStoredTurnRequestEvent(row);

  if (
    request.requestId !== context.request.clientRequestId ||
    !request.input.length ||
    wasFailedTurnInputAccepted(db, {
      threadId,
      failed: { request, requestSequence: row.sequence },
    })
  )
    return false;

  const permissionMode = permissionModeSchema.safeParse(
    request.execution.permissionMode,
  );

  if (!permissionMode.success) return false;

  const outcome = applyLoggedThreadLifecycleEventInTransaction(deps, {
    threadId,
    event: {
      type: original.kind === "start" ? "start.requeued" : "follow-up.requeued",
    },
  });

  if (!outcome.applied) return false;

  const chain = retryChain(request);

  const queued = createQueuedThreadMessageInTransaction(db, {
    threadId,
    position: "first",
    content: hiddenRetryInput(request).input,
    origin: original.kind === "start" ? original.origin : null,
    originPluginId: original.kind === "start" ? original.originPluginId : null,
    model: request.execution.model,
    reasoningLevel: request.execution.reasoningLevel,
    permissionMode: permissionMode.data,
    serviceTier: request.execution.serviceTier,
    waitingOn: null,
    sendAt: null,
    systemNotice: null,
    deliveryMode: "queue",
    payload: {
      kind: "retry",
      retryOfTurnRequestId: chain.originalRequestId,
      attempt: chain.attemptNumber + 1,
      reason: "Automatic machine setup failed",
    },
  });

  if (original.kind === "start") {
    restoreOverflowStart(
      db,
      threadId,
      original,
      context.request.titleProvided || !!thread.title,
    );
  } else if (source) {
    db.update(threads)
      .set({ environmentId: source.id, startupContext: null })
      .where(eq(threads.id, threadId))
      .run();
  }

  const ref = context.state.overflowReservation;
  let workspace = getPreparingEnvironment(db, threadId);
  let dependency = workspace ? environmentAttemptSchema.parse(workspace) : null;

  if (
    !workspace &&
    ref &&
    thread.environmentId === ref.id &&
    ref.id !== source?.id
  ) {
    const attached = getEnvironment(db, ref.id);

    dependency = ref;

    if (attached && sameEnvironmentAttempt(attached, ref)) {
      if (
        !attached.providerOwnsPath ||
        environmentHasLiveThreads(db, attached.id)
      )
        dependency = null;
      else if (
        attached.ownerThreadId === null &&
        attached.teardownStatus === null
      ) {
        workspace =
          db
            .update(environments)
            .set({ ownerThreadId: threadId })
            .where(
              and(
                eq(environments.id, attached.id),
                eq(environments.attempt, attached.attempt),
                isNull(environments.ownerThreadId),
              ),
            )
            .returning()
            .get() ?? null;

        if (!workspace)
          throw new Error("Workspace attachment changed before return");
      }
    }
  }

  if (
    workspace?.teardownStatus === "removed" &&
    workspace.status !== "destroyed"
  )
    applyLoggedEnvironmentLifecycleEventInTransaction(deps, {
      environmentId: workspace.id,
      event: { type: "destroy.recorded" },
    });

  if (
    workspace &&
    workspace.teardownStatus === null &&
    !updatePreparingEnvironment(db, {
      ...workspace,
      teardownStatus: "running",
      retireAt: Date.now(),
    })
  )
    throw new Error("Workspace preparation changed before return");

  pinReturnedFollowUp(db, threadId, queued.id, dependency);

  const origin =
    original.kind === "start" && original.intent.machine.type === "existing"
      ? original.intent.machine.hostId
      : source?.hostId;

  const name = origin && getHost(db, origin)?.name;

  if (
    failure.stage === "provisioning" &&
    context.state.provisionEventSequence !== null
  )
    appendThreadProvisioningEventInTransaction(db, {
      threadId,
      environmentId,
      provisioningId: context.state.provisioningId,
      status: "failed",
      entries: [
        {
          type: "step",
          key: "workspace-failed",
          text: "Workspace setup failed on the other machine",
          status: "failed",
          startedAt: Date.now(),
        },
      ],
    });

  const intent = context.request.environmentIntent;

  const target =
    intent.type === "provider" && intent.machine.type === "existing"
      ? intent.machine.hostId
      : null;

  const attempt = ref ?? workspace;

  const diagnostic = {
    provisioningId: context.state.provisioningId,
    stage: failure.stage,
    errorCode: overflowFailureCode(failure),
    targetHostId: attempt?.hostId ?? target,
    environmentId: attempt?.id ?? environmentId,
    attempt: attempt?.attempt ?? null,
  };

  const sequence = appendThreadEventInTransaction(db, {
    threadId,
    environmentId: source?.id ?? null,
    type: "system/operation",
    scope: threadScope(),
    data: {
      operation: "machine_placement",
      operationId: createEventId(),
      status: "completed",
      metadata: diagnostic,
      message: `Setup failed on the other machine. Your message is saved for ${name || "the original machine"}.`,
    },
  });

  deps.hub.notifyThread(
    threadId,
    [
      "events-appended",
      "queue-changed",
      "environment-changed",
      "status-changed",
    ],
    audienceForUser(thread.ownerUserId),
    {
      timelineSequence: sequence,
      eventTypes: ["system/thread-provisioning", "system/operation"],
    },
  );

  return { queued, workspace, diagnostic };
}
