import {
  updateThread,
  setThreadStartupContext,
  getLatestThreadSequence,
  getEnvironment,
  getThread,
  type EnvironmentRow,
  type DbTransaction,
  type DbNotifier,
} from "@omnyo/db";
import {
  FAILURE_ERROR_CODES,
  threadScope,
  type ProvisioningTranscriptEntry,
  type Thread,
} from "@omnyo/domain";
import { z } from "zod";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import type { CommandResultSideEffectsDeps } from "../../internal/command-result-side-effects.js";
import { ApiError } from "../../errors.js";
import { audienceForUser } from "../../ws/audience.js";
import {
  advanceEnvironmentProvisioning,
  cancelProviderEnvironmentCreation,
  sweepProviderEnvironment,
} from "../environments/environment-engine.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import {
  appendSystemErrorEvent,
  appendThreadProvisioningEvent,
  appendThreadProvisioningEventInTransaction,
} from "./thread-events.js";
import { dispatchThreadRenameCommand } from "./thread-commands.js";
import { inferThreadMetadata } from "./thread-metadata-inference.js";
import { resolveEnvironmentProvider } from "./thread-environment-placement.js";
import {
  clearThreadProvisionSchedule,
  getThreadProvisionContext,
  saveThreadProvisionContext,
  type ThreadProvisionContext,
} from "./thread-startup-store.js";
import { emitPluginMessageQueued } from "../plugins/plugin-thread-events.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import { sameEnvironmentAttempt } from "../environments/environment-attempt.js";
import { getReturnedStart } from "./overflow-recovery.js";
import { requeueFailedOverflow } from "./overflow-return.js";
import { applyLoggedThreadLifecycleEvent } from "./lifecycle-outcome.js";
import { isParentNotifiableChildThread } from "./thread-parent.js";
import { queueChildThreadTurnNotificationBestEffort } from "./child-thread-notifications.js";

export type ThreadProvisioningDeps = CommandResultSideEffectsDeps;

interface EnsureWorkspaceReadyEventArgs {
  entries: ProvisioningTranscriptEntry[];
  environmentId: string;
  threadId: string;
}

export function ensureWorkspaceReadyEvent(
  deps: Pick<AppDeps, "db" | "hub">,
  args: EnsureWorkspaceReadyEventArgs,
): boolean {
  return deps.db.transaction(
    (tx) =>
      ensureWorkspaceReadyEventInTransaction({ db: tx, hub: deps.hub }, args),
    { behavior: "immediate" },
  );
}

export function ensureWorkspaceReadyEventInTransaction(
  deps: { db: DbTransaction; hub: DbNotifier },
  args: EnsureWorkspaceReadyEventArgs,
): boolean {
  const thread = getThread(deps.db, args.threadId);
  const context = getThreadProvisionContext(deps.db, args.threadId);

  if (
    thread?.status !== "starting" ||
    thread.deletedAt !== null ||
    context === null ||
    thread.environmentId !== args.environmentId
  )
    return false;

  if (context.state.workspaceReadyEventSequence !== null) return true;

  const appendedSequence =
    context.state.provisionEventSequence === null
      ? null
      : appendThreadProvisioningEventInTransaction(deps.db, {
          threadId: thread.id,
          environmentId: args.environmentId,
          provisioningId: context.state.provisioningId,
          status: "active",
          entries: args.entries,
        });

  context.state.workspaceReadyEventSequence = appendedSequence;
  saveThreadProvisionContext({
    replace: false,
    db: deps.db,
    threadId: thread.id,
    context,
  });

  if (appendedSequence !== null)
    deps.hub.notifyThread(
      thread.id,
      ["events-appended"],
      audienceForUser(thread.ownerUserId),
      {
        timelineSequence: getLatestThreadSequence(deps.db, {
          threadId: thread.id,
        }),
        eventTypes: ["system/thread-provisioning"],
      },
    );

  return true;
}

interface FailThreadProvisioningArgs {
  code?: string;
  detail: string;
  environmentId: string | null;
  thread: Thread;
}

export function failThreadProvisioning(
  deps: ThreadProvisioningDeps,
  args: FailThreadProvisioningArgs,
): void {
  const context = getThreadProvisionContext(deps.db, args.thread.id);
  clearThreadProvisionSchedule(args.thread.id);

  const returned =
    context?.request.overflowReturn &&
    deps.db.transaction(
      (db) =>
        requeueFailedOverflow(
          { ...deps, db },
          args.thread.id,
          args.environmentId,
          { stage: "provisioning", code: args.code, detail: args.detail },
        ),
      { behavior: "immediate" },
    );

  if (returned) {
    resumeReturnedOverflow(deps, returned);

    return;
  }

  const transfer = context?.request.historyTransfer;

  if (transfer && context) {
    deps.db.transaction(
      (tx) => {
        const current = getThread(tx, args.thread.id);
        const source = getEnvironment(tx, transfer.sourceEnvironmentId);

        if (
          !current ||
          current.status !== "starting" ||
          current.deletedAt !== null ||
          source?.hostId !== transfer.origin ||
          source.projectId !== current.projectId ||
          source.status !== "ready" ||
          source.teardownStatus !== null ||
          (current.environmentId !== source.id &&
            current.environmentId !== context.state.environmentId) ||
          getThreadProvisionContext(deps.db, current.id)?.state
            .provisioningId !== context.state.provisioningId
        )
          return;
        updateThread(tx, deps.hub, current.id, { environmentId: source.id });
        setThreadStartupContext(tx, {
          threadId: current.id,
          startupContext: null,
        });
      },
      { behavior: "immediate" },
    );
  }

  if (
    context !== null &&
    context.state.environmentId === null &&
    context.state.provisionEventSequence !== null
  ) {
    appendThreadProvisioningEvent(deps, {
      threadId: args.thread.id,
      environmentId: null,
      provisioningId: context.state.provisioningId,
      status: "failed",
      entries: [
        {
          type: "step",
          key: "workspace-failed",
          text: "Workspace setup failed",
          status: "failed",
          startedAt: Date.now(),
        },
      ],
    });
  }

  requestQueuedMessageDispatch(deps, {
    kind: "provisioning-ended",
    threadId: args.thread.id,
  });
  appendSystemErrorEvent(deps, {
    threadId: args.thread.id,
    environmentId: args.environmentId,
    code: "thread_provisioning_failed",
    message: "Provisioning thread failed",
    detail: args.detail,
    scope: threadScope(),
  });

  const outcome = applyLoggedThreadLifecycleEvent(
    deps,
    {
      event: { type: "run.failed" },
      threadId: args.thread.id,
    },
    {
      outcome: "failed",
      reason: args.detail?.trim() || "Workspace provisioning failed.",
      errorCode: FAILURE_ERROR_CODES.threadProvisioningFailed,
      summary: null,
    },
  );

  void cancelProviderEnvironmentCreation(deps, args.thread.id).catch((error) =>
    deps.logger.warn(
      { threadId: args.thread.id, error },
      "Failed environment preparation cleanup will retry",
    ),
  );

  if (outcome.applied) queueChildSetupFailureNotification(deps, args.thread);
}

export function resumeReturnedOverflow(
  deps: ThreadProvisioningDeps,
  {
    queued,
    workspace,
    diagnostic,
  }: Exclude<ReturnType<typeof requeueFailedOverflow>, false>,
) {
  const threadId = queued.threadId;
  const current = getReturnedStart(deps.db, threadId);

  if (current?.messageId !== queued.id) return;
  deps.logger.warn(
    { threadId, ...diagnostic },
    "Automatic workspace setup failed, returning to original queue",
  );
  emitPluginMessageQueued(toThreadQueuedMessage(queued));
  requestQueuedMessageDispatch(deps, { kind: "provisioning-ended", threadId });

  if (!workspace || workspace.teardownStatus === "removed") {
    requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });

    return;
  }

  const row = getEnvironment(deps.db, workspace.id);

  if (
    !row ||
    !sameEnvironmentAttempt(row, workspace) ||
    row.ownerThreadId !== threadId
  )
    return;
  void sweepProviderEnvironment(deps, workspace.id).catch((error) =>
    deps.logger.warn(
      { threadId, error },
      "Overflow workspace cleanup did not complete",
    ),
  );
}

export function queueChildSetupFailureNotification(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
): void {
  if (!isParentNotifiableChildThread(thread)) return;
  void queueChildThreadTurnNotificationBestEffort(deps, {
    childThread: thread,
    parentThreadId: thread.parentThreadId,
    turnStatus: "failed",
    failureContext:
      "failed during workspace setup before a turn began. Handle or retry this from the parent chat; child failures do not surface to the user. After review, use omnyo inbox acknowledge-failure with --before-turn only if this attempt is obsolete",
  });
}

const existingCheckoutInputsSchema = z.object({
  branch: z.object({ kind: z.literal("existing") }).optional(),
});

function requiresTitleBeforeEnvironment(
  intent: ThreadProvisionContext["request"]["environmentIntent"],
): boolean {
  if (intent.type !== "provider") return false;

  if (
    intent.environmentProviderId !==
    DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout
  )
    return true;

  return !existingCheckoutInputsSchema.safeParse(intent.inputs).success;
}

export async function ensureThreadProvisionEnvironmentReady(
  deps: ThreadProvisioningDeps,
  args: { context: ThreadProvisionContext; thread: Thread },
): Promise<{
  context: ThreadProvisionContext;
  environment: EnvironmentRow;
  thread: Thread;
} | null> {
  const { context, thread } = args;

  if (
    context.state.environmentId === null &&
    context.state.provisionEventSequence === null
  ) {
    const intent = context.request.environmentIntent;

    if (
      intent.type === "provider" ||
      getEnvironment(deps.db, intent.environmentId)?.status !== "ready"
    ) {
      context.state.provisionEventSequence = appendThreadProvisioningEvent(
        deps,
        {
          threadId: thread.id,
          environmentId: thread.environmentId,
          provisioningId: context.state.provisioningId,
          status: "active",
          entries: [
            {
              type: "step",
              key: "workspace-started",
              text: "Preparing workspace",
              status: "started",
            },
          ],
        },
      );
      saveThreadProvisionContext({
        replace: false,
        db: deps.db,
        threadId: thread.id,
        context,
      });
    }

    if (requiresTitleBeforeEnvironment(intent)) {
      if (!context.request.titleProvided)
        await inferThreadMetadata(deps, {
          input: context.request.input,
          projectId: thread.projectId,
          provisioningId: context.state.provisioningId,
          threadId: thread.id,
          writeTranscript: true,
        });
    } else {
      if (!context.request.titleProvided) {
        void inferThreadMetadata(deps, {
          input: context.request.input,
          projectId: thread.projectId,
          provisioningId: context.state.provisioningId,
          threadId: thread.id,
          writeTranscript: false,
        })
          .then((metadata) => {
            if (!metadata.titleApplied || !metadata.title) {
              return;
            }

            const titledThread = getThread(deps.db, thread.id);

            const environment = titledThread?.environmentId
              ? getEnvironment(deps.db, titledThread.environmentId)
              : null;

            if (
              !titledThread ||
              titledThread.title !== metadata.title ||
              !environment ||
              (titledThread.status !== "active" &&
                titledThread.status !== "idle")
            ) {
              return;
            }

            dispatchThreadRenameCommand(deps, {
              environment: {
                id: environment.id,
                hostId: environment.hostId,
              },
              providerId: titledThread.providerId,
              threadId: titledThread.id,
              title: metadata.title,
            });
          })
          .catch((error) => {
            deps.logger.warn(
              {
                threadId: thread.id,
                ...runtimeErrorLogFields(deps.config, error),
              },
              "Failed to generate thread title",
            );
          });
      }
    }
  }

  if (
    getThreadProvisionContext(deps.db, thread.id)?.state.provisioningId !==
    context.state.provisioningId
  )
    return null;
  let environment: EnvironmentRow | null;

  if (context.request.environmentIntent.type === "provider") {
    const result = await resolveEnvironmentProvider(deps, { context, thread });

    if (result.kind === "waiting") return null;
    environment = result.environment;
  } else {
    environment = getEnvironment(
      deps.db,
      context.request.environmentIntent.environmentId,
    );
  }

  if (environment === null)
    throw new ApiError(404, "environment_not_found", "Environment not found");
  await advanceEnvironmentProvisioning(deps, {
    environmentId: environment.id,
    threadId: thread.id,
  });
  const attached = getThreadProvisionContext(deps.db, thread.id);

  if (attached === null || attached.state.environmentId !== environment.id)
    return null;

  return {
    context: attached,
    environment: getEnvironment(deps.db, environment.id) ?? environment,
    thread,
  };
}
