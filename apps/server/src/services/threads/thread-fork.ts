import { isPrivateBotThread } from "@omnyo/db";
import { getEnvironment, getThread, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { EnvironmentRow } from "@omnyo/db";
import type { PromptInput, Thread } from "@omnyo/domain";
import type { ForkThreadRequest } from "@omnyo/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { OWNER_ACTOR, type InboxActor } from "../inbox/actor.js";
import { assertInteractiveOnlyProviderAllowed } from "./interactive-only-provider.js";
import { resolveExistingThreadPermissionMode } from "./thread-execution-plan.js";
import { getLastExecutionOptions } from "./thread-events.js";
import { createThreadFromRequest } from "./thread-create.js";

type ThreadForkDeps = LoggedPendingInteractionWorkSessionDeps &
  Pick<import("../../types.js").AppDeps, "workerQuestions">;

function requireForkSourceThread(
  deps: Pick<ThreadForkDeps, "db" | "workerQuestions">,
  sourceThreadId: string,
): NonNullable<ReturnType<typeof getThread>> {
  const sourceThread = getThread(deps.db, sourceThreadId);

  if (
    !sourceThread ||
    sourceThread.deletedAt !== null ||
    deps.workerQuestions?.binding(sourceThreadId) ||
    isPrivateBotThread(deps.db, sourceThreadId)
  ) {
    throw new ApiError(404, "thread_not_found", "Source thread not found");
  }

  if (sourceThread.archivedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "Cannot fork an archived source thread",
    );
  }

  return sourceThread;
}

function requireForkCapableProvider(
  deps: Pick<ThreadForkDeps, "providerRegistry">,
  sourceThread: Thread,
): void {
  if (!deps.providerRegistry.supportsFork(sourceThread.providerId)) {
    throw new ApiError(
      400,
      "invalid_request",
      `Provider ${sourceThread.providerId} does not support thread forks`,
    );
  }
}

function requireSourceEnvironment(
  deps: Pick<ThreadForkDeps, "db">,
  sourceThread: Thread,
): EnvironmentRow {
  const environment =
    sourceThread.environmentId === null
      ? null
      : getEnvironment(deps.db, sourceThread.environmentId);

  if (!environment || environment.status !== "ready" || !environment.path) {
    throw new ApiError(
      400,
      "invalid_request",
      "Source thread must have a ready environment to fork",
    );
  }

  return environment;
}

export async function createThreadForkFromRequest(
  deps: ThreadForkDeps,
  request: ForkThreadRequest,
  launchedByThreadId: string | null = null,
  actor: InboxActor = OWNER_ACTOR,
  callerPluginId: string | null = null,
  ownerUserId: string = LOCAL_OWNER_USER_ID,
) {
  const sourceThread = requireForkSourceThread(deps, request.sourceThreadId);

  if (sourceThread.ownerUserId !== ownerUserId) {
    throw new ApiError(404, "thread_not_found", "Source thread not found");
  }

  assertInteractiveOnlyProviderAllowed(deps, {
    providerId: sourceThread.providerId,
    actor,
    callerPluginId,
    launchedByThreadId,
    originKind: "fork",
  });
  requireForkCapableProvider(deps, sourceThread);
  const sourceEnvironment = requireSourceEnvironment(deps, sourceThread);
  const sourceExecution = getLastExecutionOptions(deps, sourceThread.id);
  const visibleInput = request.input ?? [];
  const agentContextSeed = request.agentContextSeed ?? [];
  const input: PromptInput[] = [...agentContextSeed, ...visibleInput];

  const isSeedOnlyIdleFork =
    visibleInput.length === 0 && agentContextSeed.length > 0;

  return createThreadFromRequest(
    deps,
    {
      actor,
      ownerUserId,
      callerPluginId,
      environment: request.environment ?? {
        type: "reuse",
        environmentId: sourceEnvironment.id,
      },
      input,
      origin: request.origin,
      ...(request.originPluginId === undefined
        ? {}
        : { originPluginId: request.originPluginId }),
      ...(request.pluginMetadata === undefined
        ? {}
        : { pluginMetadata: request.pluginMetadata }),
      originKind: "fork",
      permissionMode:
        request.permissionMode ??
        resolveExistingThreadPermissionMode(deps, sourceThread.id),
      ...(sourceExecution?.model ? { model: sourceExecution.model } : {}),
      ...(sourceExecution?.reasoningLevel
        ? { reasoningLevel: sourceExecution.reasoningLevel }
        : {}),
      ...(sourceExecution?.serviceTier
        ? { serviceTier: sourceExecution.serviceTier }
        : {}),
      projectId: sourceThread.projectId,
      providerId: sourceThread.providerId,
      ...(request.sourceSeqEnd === undefined
        ? {}
        : { sourceSeqEnd: request.sourceSeqEnd }),
      lifecycleOwnerThreadId: request.lifecycleOwnerThreadId,
      ...(launchedByThreadId === null ? {} : { launchedByThreadId }),
      sourceThreadId: sourceThread.id,
      startedOnBehalfOf: isSeedOnlyIdleFork
        ? { initiator: "agent", senderThreadId: sourceThread.id }
        : null,
      ...(request.title === undefined ? {} : { title: request.title }),
      visibility: request.visibility,
    },
    {
      forkSourceEnvironmentId: sourceEnvironment.id,
      ...(isSeedOnlyIdleFork ? { providerInput: [] } : {}),
    },
  );
}
