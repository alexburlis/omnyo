import { createHash } from "node:crypto";
import {
  getThread,
  getEnvironment,
  getStoredTurnRequestEventForTurn,
  getLastStoredProviderThreadId,
  listUnarchivedAssignedChildThreads,
  listQueuedThreadMessageCountsByThreadIds,
  type EnvironmentRow,
  type DbConnection,
  type DbTransaction,
} from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  permissionModeSchema,
  type Thread,
  type ToolCallResponse,
} from "@omnyo/domain";
import type { HostDaemonToolCallRequest } from "@omnyo/host-daemon-contract";
import { type CreateThreadRequest } from "@omnyo/server-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { requireThreadEnvironment } from "../lib/entity-lookup.js";
import {
  acceptSubmission,
  readSubmissionContract,
} from "./submission-accept.js";

import {
  parseStoredTurnRequestEvent,
  getActiveTurnId,
} from "./thread-events.js";
import { childLaunchPermissionMode } from "./thread-execution-plan.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";
import { acceptThreadSendRequest } from "./thread-send-request.js";
import { isSharedRunWorkspace } from "./thread-host-admission.js";
import {
  parallelInput,
  parallelTaskLimit,
  TASK_OWNER,
} from "./parallel-task-tool.js";

function result(success: boolean, value: unknown): ToolCallResponse {
  return {
    success,
    contentItems: [
      {
        type: "inputText",
        text: typeof value === "string" ? value : JSON.stringify(value),
      },
    ],
  };
}

function workers(
  db: DbConnection | DbTransaction,
  parent: Thread,
  ownerUserId: string,
) {
  const rows = listUnarchivedAssignedChildThreads(db, {
    parentThreadId: parent.id,
  }).filter(
    (row) =>
      !row.pluginHome &&
      row.originPluginId === TASK_OWNER &&
      row.originKind === null &&
      row.lifecycleOwnerThreadId === parent.id &&
      row.launchedByThreadId === parent.id &&
      row.visibility === "visible" &&
      row.projectId === parent.projectId &&
      row.ownerUserId === ownerUserId &&
      row.providerId === parent.providerId,
  );

  const queued = new Map(
    listQueuedThreadMessageCountsByThreadIds(db, {
      threadIds: rows.map((row) => row.id),
    }).map((row) => [row.threadId, row]),
  );

  return rows.map((row) => {
    const pending = queued.get(row.id);

    const state =
      pending && pending.queuedMessageCount > pending.failedQueuedMessageCount
        ? "queued"
        : row.status;

    return {
      taskId: row.id,
      goal: row.title,
      environmentId: row.environmentId,
      state,
    };
  });
}

function errorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "Task state is uncertain. List tasks before continuing.";
}

export async function handleParallelTasks(
  deps: AppDeps,
  call: HostDaemonToolCallRequest,
  parent: Thread,
  environment: EnvironmentRow,
  signal: AbortSignal,
): Promise<ToolCallResponse> {
  const parsed = parallelInput.safeParse(call.arguments);

  if (!parsed.success) return result(false, "Invalid parallel task arguments.");
  const { tasks, taskId, message, action = "start" } = parsed.data;
  const source = getThread(deps.db, parent.id);

  const current = () =>
    !signal.aborted &&
    getActiveTurnId(deps, parent.id) === call.turnId &&
    getLastStoredProviderThreadId(deps.db, parent.id) ===
      call.providerThreadId &&
    getThread(deps.db, parent.id)?.environmentId === environment.id;

  if (
    !source ||
    source.status !== "active" ||
    source.launchedByThreadId ||
    !current() ||
    !parallelTaskLimit(deps.db, source) ||
    deps.providerRegistry.isInteractiveOnly(parent.providerId) ||
    isSharedRunWorkspace(environment.resource) ||
    environment.status !== "ready"
  )
    return result(false, "Parallel tasks are unavailable for this turn.");
  const { ownerUserId } = source;
  const actor = { kind: "thread" as const, threadId: parent.id };

  const key = (index: number) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          parent.id,
          call.providerThreadId,
          call.turnId,
          call.callId,
          index,
        ]),
      )
      .digest();

  const request = getStoredTurnRequestEventForTurn(deps.db, {
    threadId: parent.id,
    turnId: call.turnId,
  });

  const input = request && parseStoredTurnRequestEvent(request);

  if (action === "list")
    return tasks || taskId || message
      ? result(false, "List takes no task arguments.")
      : result(true, workers(deps.db, parent, ownerUserId));

  if (
    !input ||
    input.initiator !== "user" ||
    input.maintenance ||
    input.senderThreadId
  )
    return result(false, "Only a current user request may dispatch work.");

  const permission = permissionModeSchema.safeParse(
    input.execution.permissionMode,
  );

  if (!permission.success)
    return result(false, "Could not verify the current permission mode.");

  if (action !== "start") {
    const owned = workers(deps.db, parent, ownerUserId).find(
      (row) => row.taskId === taskId,
    );

    if (
      !owned ||
      !owned.environmentId ||
      tasks ||
      (action === "stop" ? !!message : !message)
    )
      return result(false, "Choose an existing task in this chat.");

    try {
      const child = requireThreadEnvironment(
        deps.db,
        owned.taskId,
        ownerUserId,
      );

      if (
        child.environment.hostId !== environment.hostId ||
        child.environment.id !== owned.environmentId
      )
        return result(false, "Task destination changed.");

      if (child.thread.status !== "active")
        return result(
          false,
          "This worker is not running. Check its current state before continuing.",
        );

      if (action === "stop") {
        await stopThreadForCurrentState(deps, child.thread, child.environment);

        return result(true, { taskId, delivery: "stop requested" });
      }

      const sent = await acceptThreadSendRequest(deps, {
        thread: child.thread,
        actor,
        payload: {
          expectedEnvironmentId: owned.environmentId,
          senderThreadId: parent.id,
          mode: "steer",
          requestId: encodeClientTurnRequestIdNumber({
            value: key(0).readUIntBE(0, 6),
          }),
          input: [
            {
              type: "text",
              text: "Update to this objective:\n" + message,
              mentions: [],
            },
          ],
        },
      });

      return result(true, { taskId, delivery: sent.delivery });
    } catch (error) {
      return result(false, errorMessage(error));
    }
  }

  if (
    !tasks ||
    taskId ||
    message ||
    new Set(tasks.map((t) => t.goal)).size !== tasks.length
  )
    return result(false, "Supply distinct independent task goals.");
  const { model, reasoningLevel, serviceTier } = input.execution;
  const { hostId, branchName } = environment;
  const activeInput = input.requestId;

  const admission = (tx: DbTransaction, title: string) => {
    const updated = getThread(tx, parent.id);

    if (
      !current() ||
      updated?.status !== "active" ||
      updated.parentThreadId ||
      updated.lifecycleOwnerThreadId ||
      updated.archivedAt !== null ||
      updated.deletedAt !== null ||
      updated.ownerUserId !== ownerUserId ||
      updated.providerId !== parent.providerId
    )
      throw new ApiError(409, "invalid_request", "The original turn changed.");

    const latest = getStoredTurnRequestEventForTurn(tx, {
      threadId: parent.id,
      turnId: call.turnId,
    });

    if (
      !latest ||
      parseStoredTurnRequestEvent(latest).requestId !== activeInput
    )
      throw new ApiError(
        409,
        "invalid_request",
        "Check the latest message before starting this task.",
      );

    const running = workers(tx, parent, ownerUserId).filter(
      (t) => t.state !== "idle" && t.state !== "error",
    );

    if (running.length >= parallelTaskLimit(deps.db, updated))
      throw new ApiError(
        409,
        "invalid_request",
        "Parallel worker limit reached. Continue locally or wait for a result.",
      );

    if (running.some((t) => t.goal === title))
      throw new ApiError(
        409,
        "invalid_request",
        "Already running. Steer the existing task.",
      );
  };

  const outcomes = [];

  for (const [index, task] of tasks.entries()) {
    const edit = task.mode === "edit";

    if (
      edit &&
      (!environment.isGitRepo ||
        !branchName ||
        getEnvironment(deps.db, environment.id)?.branchName !== branchName)
    ) {
      outcomes.push({
        goal: task.goal,
        error:
          "No verified Git branch for an isolated edit. Keep this edit in the parent.",
      });
      continue;
    }

    try {
      const title = task.goal.slice(0, 160);

      const thread: CreateThreadRequest = {
        claudeProfile: parent.claudeProfileBinding
          ? {
              kind: "profile",
              profileId: parent.claudeProfileBinding.profileId,
            }
          : { kind: "unprofiled" },
        projectId: parent.projectId,
        providerId: parent.providerId,
        model,
        reasoningLevel,
        serviceTier,
        permissionMode: childLaunchPermissionMode(deps, {
          actor,
          parentThreadId: parent.id,
          providerId: parent.providerId,
          permissionMode: permission.data,
        }),
        parentThreadId: parent.id,
        lifecycleOwnerThreadId: parent.id,
        origin: "plugin",
        originPluginId: TASK_OWNER,
        originKind: null,
        startedOnBehalfOf: null,
        environment: edit
          ? {
              type: "host",
              hostId,
              machineChoice: "explicit",
              workspace: {
                type: "managed-worktree",
                baseBranch: { kind: "named", name: branchName! },
              },
            }
          : { type: "reuse", environmentId: environment.id },
        title,
        input: [
          {
            type: "text",
            mentions: [],
            text: [
              edit
                ? "Edit only your isolated worktree. Return the branch, changes and checks for integration."
                : "Inspect only. Do not edit the shared workspace. Return findings and evidence.",
              "Work only on this objective. Do not delegate, publish or contact others. Your result returns automatically.",
              task.goal,
              task.context,
            ]
              .filter(Boolean)
              .join("\n\n"),
          },
        ],
      };

      const receipt = await acceptSubmission(deps, {
        actor,
        ownerUserId,
        launchedByThreadId: parent.id,
        request: {
          ...readSubmissionContract(deps),
          submissionId: "sub_" + key(index).toString("hex").slice(0, 32),
          attachments: [],
          action: { kind: "new-thread", thread },
        },
        beforeNewThread: (tx) => admission(tx, title),
      });

      outcomes.push({
        goal: task.goal,
        taskId: receipt.threadId,
        replayed: receipt.replayed,
      });
    } catch (error) {
      outcomes.push({ goal: task.goal, error: errorMessage(error) });
    }
  }

  return result(
    outcomes.every((row) => "taskId" in row),
    outcomes,
  );
}
