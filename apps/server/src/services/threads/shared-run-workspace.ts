import { eq } from "drizzle-orm";
import {
  createEnvironment,
  environments,
  getEnvironment,
  getThread,
  updateThread,
  type EnvironmentRow,
} from "@omnyo/db";
import type { HostDaemonExecutionContext } from "@omnyo/host-daemon-contract";
import type { WorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { callHostOnlineRpcForWork } from "../hosts/online-rpc.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import {
  assertHostAllowsExecutionForUser,
  assertSharedSourceUse,
  sharedSourceEnvironmentId,
  sharedRunId,
} from "./thread-host-admission.js";

export async function prepareSharedRunWorkspace(
  deps: WorkSessionDeps,
  args: {
    threadId: string;
    actorUserId: string;
    environment: EnvironmentRow;
    sessionId: string;
  },
) {
  const { threadId, actorUserId, environment, sessionId } = args;

  const sourceEnvironmentId = sharedSourceEnvironmentId(
    environment,
    threadId,
    actorUserId,
  );

  const source = getEnvironment(deps.db, sourceEnvironmentId);

  if (
    !source?.path ||
    source.hostId !== environment.hostId ||
    source.projectId !== environment.projectId ||
    source.status !== "ready" ||
    source.teardownStatus !== null
  )
    throw new ApiError(
      409,
      "invalid_request",
      "The assigned shared source is unavailable",
    );
  assertSharedSourceUse(deps.db, source.id, actorUserId);

  const runId = sharedRunId(sessionId, threadId, actorUserId);

  const executionContext: HostDaemonExecutionContext = {
    isolationMode: "sandboxed",
    runId,
    sessionId,
    actorUserId,
    threadId,
    sourceEnvironmentId,
    expiresAt: Date.now() + 60 * 60_000,
  };

  const prepared = await callHostOnlineRpcForWork(deps, {
    expectedSessionId: sessionId,
    hostId: source.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "shared.run.prepare",
      executionContext,
      sourceWorkspacePath: source.path,
    },
  });

  if (
    prepared.runId !== runId ||
    prepared.expiresAt > executionContext.expiresAt ||
    prepared.expiresAt <= Date.now() ||
    prepared.workspacePath === source.path
  )
    throw new ApiError(
      409,
      "host_execution_forbidden",
      "The daemon returned an invalid shared run",
    );
  executionContext.expiresAt = prepared.expiresAt;

  const notifications = new NotificationBuffer();

  const scoped = deps.db.transaction(
    (tx) => {
      const authorized = assertHostAllowsExecutionForUser(
        { ...deps, db: tx },
        { hostId: source.hostId, ownerUserId: actorUserId },
      );

      if (authorized?.sessionId !== sessionId)
        throw new ApiError(
          403,
          "host_execution_forbidden",
          "The verified execution session changed",
        );
      assertSharedSourceUse(tx, source.id, actorUserId);
      const thread = getThread(tx, threadId);

      const current = thread?.environmentId
        ? getEnvironment(tx, thread.environmentId)
        : null;

      if (
        !thread ||
        thread.ownerUserId !== actorUserId ||
        !current ||
        current.projectId !== source.projectId ||
        current.hostId !== source.hostId ||
        sharedSourceEnvironmentId(current, threadId, actorUserId) !==
          sourceEnvironmentId
      )
        throw new ApiError(
          403,
          "host_execution_forbidden",
          "The assigned thread or source changed",
        );

      if (current.id !== sourceEnvironmentId) {
        if (current.path !== prepared.workspacePath)
          throw new ApiError(
            409,
            "host_execution_forbidden",
            "The retained workspace path changed",
          );

        return current;
      }

      const row = createEnvironment(tx, notifications, {
        projectId: source.projectId,
        hostId: source.hostId,
        path: prepared.workspacePath,
        status: "ready",
        isGitRepo: true,
        providerOwnsPath: false,
      });

      tx.update(environments)
        .set({
          resource: {
            kind: "shared-run-workspace",
            threadId,
            actorUserId,
            sourceEnvironmentId,
          },
        })
        .where(eq(environments.id, row.id))
        .run();
      updateThread(tx, notifications, threadId, { environmentId: row.id });

      return row;
    },
    { behavior: "immediate" },
  );

  notifications.flushInto(deps.hub);

  return {
    executionContext,
    environmentId: scoped.id,
    workspacePath: prepared.workspacePath,
  };
}
