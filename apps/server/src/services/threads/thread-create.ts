import {
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  canRouteStart,
  overflowRoute,
  overflowHookActive,
  referencesMachineFile,
} from "./automatic-overflow.js";
import { isPrivateBotThread } from "@omnyo/db";
import { beginInboxAdmission, endInboxAdmission } from "../inbox/admission.js";
import { requestThreadStorageDeletion } from "./thread-lifecycle.js";
import { seedThreadSessionOptionSelections } from "./thread-session-options.js";
import { assertEnvironmentPathAvailable } from "../environments/path-admission.js";
import {
  createQueuedThreadMessageInTransaction,
  markThreadDeleted,
  getEnvironment,
  getProjectSourceByHost,
  getThread,
  getAppSettings,
  LOCAL_OWNER_USER_ID,
  setThreadExecutionOverride,
  upsertUserPreferences,
  type DbTransaction,
} from "@omnyo/db";
import {
  describeSessionOptionConflict,
  modelSessionOptionConflict,
  type ProjectExecutionDefaults,
  type Project,
  type SessionOptionSelections,
  type Thread,
  type ThreadOriginKind,
  type ThreadVisibility,
} from "@omnyo/domain";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { ApiError } from "../../errors.js";
import { audienceForUser } from "../../ws/audience.js";
import { OWNER_ACTOR } from "../inbox/actor.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import {
  assertHostAllowedForActiveCaller,
  getActiveCallerHostScope,
} from "../hosts/caller-host-scope.js";
import {
  assertInteractiveOnlyProviderAllowed,
  interactiveOnlyProviderError,
  isInteractiveOnlyProviderRestrictedContext,
} from "./interactive-only-provider.js";
import {
  buildExecutionOptions,
  buildExecutionOptionsNow,
} from "./thread-commands.js";
import {
  requestQueuedMessageDispatch,
  requestQueuedMessageDispatchAt,
} from "./queued-message-dispatch.js";
import {
  copyForkSourceHistory,
  resolveThreadForkPoint,
  type ThreadForkPoint,
} from "./thread-fork-history.js";
import {
  rememberProjectExecutionDefaultsForCreate,
  resolveProjectExecutionDefaultsForCreate,
} from "./project-execution-defaults.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import {
  appendPluginMentionContext,
  captureUserMessageSentTelemetry,
} from "./thread-send.js";
import {
  attemptDispatch,
  hostIdForEnvironmentIntent,
  type PendingThreadStartContext,
} from "./dispatch-attempt.js";
import { emitPluginThreadDeleted } from "../plugins/plugin-thread-events.js";
import {
  completeThreadHandoff,
  createThreadRecord,
  getThreadSafe,
  requirePublicProjectForThreadCreate,
} from "./thread-create-helpers.js";
import {
  resolveStableThreadRequestEnvironment,
  type ResolvedStableThreadRequestEnvironment,
} from "./thread-request-eligibility.js";
import {
  requireEnvironmentPlacementHost,
  resolveThreadEnvironmentPlacement,
} from "./thread-environment-placement.js";
import {
  buildProviderThreadExecutionDefaults,
  applyNewThreadApprovalDefault,
  resolveCreateThreadEnvironment,
} from "./thread-default-policy.js";
import { assertValidParentThread } from "./thread-parent.js";
import { resolveNewThreadClaudeProfile } from "../providers/claude-profiles.js";
import {
  requestedMachineChoice,
  type ThreadCreateServiceRequestInput,
  type ThreadCreateServiceRequest,
} from "./thread-create-request.js";
import { shouldKeepChildAutoReview } from "./thread-execution-plan.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import {
  deriveForkTitle,
  deriveTitleFallback,
  readTitleInput,
} from "./title-generation.js";
import {
  createThreadStartup,
  saveThreadProvisionContext,
  type ThreadProvisionEnvironmentIntent,
} from "./thread-startup-store.js";
import { applyLoggedThreadLifecycleEventInTransaction } from "./lifecycle-outcome.js";
import { createClientTurnRequestId } from "./thread-events.js";
import { scheduleThreadProvisioningAdvance } from "./thread-provisioning.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";
import { resolveSystemProviderModels } from "../system/execution-options.js";
import {
  checkMachineReadinessForPreflight,
  toMachineReadinessApiError,
} from "../system/machine-readiness.js";
import { runWithTurnTrace } from "../system/turn-trace.js";
import { assertOrdinaryThread } from "./bot-guard.js";
import { assertModelAllowedForProvider } from "./thread-execution-override.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
} from "../plugins/plugin-extension-bridge.js";
import { recordQuietParentChildActivity } from "./quiet-parent.js";

import { validateQueuedSkills } from "../skills/skill-selections.js";

type ThreadCreateDeps = LoggedPendingInteractionWorkSessionDeps;

interface CreateProvisioningThreadArgs {
  environmentId: string | null;
  executionDefaults: Parameters<
    typeof buildExecutionOptions
  >[2]["projectDefaults"];
  fork: ThreadForkPoint | null;
  request: ThreadCreateServiceRequest;
  providerInput?: ThreadCreateServiceRequestInput["input"];
}

interface ResolveForkPointArgs {
  originKind: ThreadOriginKind | null;
  providerId: string;
  sourceSeqEnd: number | undefined;
  sourceThread: Thread | null;
}

interface ResolveCatalogExecutionDefaultsArgs {
  claudeProfileId?: string;
  cwd?: string;
  executionDefaults: ProjectExecutionDefaults | null;
  hostId: string | null;
  ownerUserId?: string;
  providerId: string;
  providerFallbackCandidates: readonly string[];
  requestedModel: string | null;
}

async function loadCatalogDefaultForProvider(
  deps: ThreadCreateDeps,
  args: {
    cwd?: string;
    hostId: string;
    ownerUserId?: string;
    providerId: string;
    claudeProfileId?: string;
  },
): Promise<ProjectExecutionDefaults | ApiError> {
  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    ...(args.ownerUserId === undefined
      ? {}
      : { ownerUserId: args.ownerUserId }),
    providerId: args.providerId,
    ...(args.claudeProfileId === undefined
      ? {}
      : { claudeProfileId: args.claudeProfileId }),
  });

  if (catalog.modelLoadError !== null) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `Unable to load ${args.providerId} models to resolve the default. Try again once the host is connected and the provider is ready.`,
      {
        details: catalog.modelLoadError,
        retryable: true,
      },
    );
  }

  const defaultModel =
    catalog.models.find((model) => model.isDefault) ?? catalog.models[0];

  if (defaultModel === undefined) {
    return new ApiError(
      503,
      "model_catalog_unavailable",
      `The ${args.providerId} model catalog is empty, so no default model can be resolved.`,
      true,
    );
  }

  return buildProviderThreadExecutionDefaults(deps.providerRegistry, {
    providerId: args.providerId,
    model: defaultModel.model,
  });
}

interface ResolveSessionOptionExecutionDefaultsArgs {
  claudeProfileId?: string;
  cwd?: string;
  executionDefaults: ProjectExecutionDefaults | null;
  hostId: string | null;
  ownerUserId?: string;
  providerId: string;
  requestedModel: string | null;
  selections: SessionOptionSelections;
}

async function resolveSessionOptionExecutionDefaults(
  deps: ThreadCreateDeps,
  args: ResolveSessionOptionExecutionDefaultsArgs,
): Promise<ProjectExecutionDefaults | null> {
  const model = args.requestedModel ?? args.executionDefaults?.model ?? null;

  if (
    model === null ||
    args.hostId === null ||
    Object.keys(args.selections).length === 0
  ) {
    return args.executionDefaults;
  }

  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    ...(args.ownerUserId === undefined
      ? {}
      : { ownerUserId: args.ownerUserId }),
    providerId: args.providerId,
    ...(args.claudeProfileId === undefined
      ? {}
      : { claudeProfileId: args.claudeProfileId }),
  });

  if (catalog.modelLoadError !== null) {
    return args.executionDefaults;
  }

  const chosen = [...catalog.models, ...catalog.selectedOnlyModels].find(
    (candidate) => candidate.model === model,
  );

  const conflict =
    chosen === undefined
      ? null
      : modelSessionOptionConflict(chosen, args.selections);

  const compatible = catalog.models.filter(
    (candidate) =>
      modelSessionOptionConflict(candidate, args.selections) === null,
  );

  const replacement =
    compatible.find((candidate) => candidate.isDefault) ?? compatible[0];

  if (chosen === undefined || conflict === null || replacement === undefined) {
    return args.executionDefaults;
  }

  if (args.requestedModel !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      `${chosen.displayName || chosen.model} cannot run with the chosen options: ${describeSessionOptionConflict(conflict)}. ${replacement.displayName || replacement.model} can.`,
    );
  }

  return args.executionDefaults === null
    ? null
    : { ...args.executionDefaults, model: replacement.model };
}

export async function resolveCatalogExecutionDefaults(
  deps: ThreadCreateDeps,
  args: ResolveCatalogExecutionDefaultsArgs,
): Promise<ProjectExecutionDefaults | null> {
  if (args.executionDefaults !== null || args.requestedModel !== null) {
    return args.executionDefaults;
  }

  if (args.hostId === null) {
    throw new ApiError(
      400,
      "model_required",
      "Pick a model: this environment provider has no machine yet to list a default from, and the project has no remembered one.",
    );
  }

  const candidates =
    args.claudeProfileId === undefined
      ? [args.providerId, ...args.providerFallbackCandidates]
      : [args.providerId];

  let lastError: ApiError | null = null;

  for (const providerId of candidates) {
    const result = await loadCatalogDefaultForProvider(deps, {
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      hostId: args.hostId,
      ...(args.ownerUserId === undefined
        ? {}
        : { ownerUserId: args.ownerUserId }),
      providerId,
      ...(args.claudeProfileId === undefined
        ? {}
        : { claudeProfileId: args.claudeProfileId }),
    });

    if (!(result instanceof ApiError)) {
      return result;
    }

    lastError = result;
  }

  throw lastError;
}

function resolveForkPoint(
  deps: Pick<ThreadCreateDeps, "db" | "providerRegistry">,
  args: ResolveForkPointArgs,
): ThreadForkPoint | null {
  if (args.originKind !== "fork" || args.sourceThread === null) {
    return null;
  }

  if (!deps.providerRegistry.supportsFork(args.providerId)) {
    return null;
  }

  if (args.sourceThread.providerId !== args.providerId) {
    return null;
  }

  const sourceEnvironmentId = args.sourceThread.environmentId;

  if (sourceEnvironmentId === null) {
    return null;
  }

  const sourceEnvironment = getEnvironment(deps.db, sourceEnvironmentId);

  if (sourceEnvironment === null) {
    return null;
  }

  return resolveThreadForkPoint(deps, {
    sourceSeqEnd: args.sourceSeqEnd,
    sourceThread: args.sourceThread,
  });
}

function assertForkSourceHost(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    childHostId: string | null;
    originKind: ThreadOriginKind | null;
    sourceThread: Thread | null;
  },
): void {
  if (args.originKind !== "fork" || args.sourceThread === null) {
    return;
  }

  const sourceEnvironment =
    args.sourceThread.environmentId === null
      ? null
      : getEnvironment(deps.db, args.sourceThread.environmentId);

  if (sourceEnvironment !== null && args.childHostId === null) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must name the source thread's host (${sourceEnvironment.hostId})`,
    );
  }

  if (
    sourceEnvironment !== null &&
    sourceEnvironment.hostId !== args.childHostId
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must use the source thread's host (${sourceEnvironment.hostId}), not ${args.childHostId}`,
    );
  }
}

function childHostIdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.hostId;
    case "host":
      return resolvedEnvironment.hostId;
    case "personal":
      return resolvedEnvironment.hostId;
  }
}

function projectCheckoutPathOnHost(
  deps: Pick<AppDeps, "db">,
  projectId: string,
  hostId: string,
): string | undefined {
  const source = getProjectSourceByHost(deps.db, projectId, hostId);

  return source?.type === "local_path" ? source.path : undefined;
}

function modelCatalogCwdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string | undefined {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.path ?? undefined;
    case "host":
      return (
        resolvedEnvironment.unmanagedPath ??
        resolvedEnvironment.localSource?.path ??
        undefined
      );
    case "personal":
      return undefined;
  }
}

function requestUsesPersonalWorkspace(
  request: ThreadCreateServiceRequestInput,
): boolean {
  return (
    request.environment.type === "host" &&
    request.environment.workspace.type === "personal"
  );
}

function assertProjectWorkspaceCompatibility(
  project: Project,
  request: ThreadCreateServiceRequestInput,
): void {
  const personalWorkspace = requestUsesPersonalWorkspace(request);

  if (project.kind === "personal") {
    if (
      request.environment.type !== "reuse" &&
      request.environment.type !== "provider" &&
      request.environment.type !== "project-default" &&
      !(
        request.environment.type === "host" &&
        request.environment.workspace.type === "unmanaged" &&
        request.environment.workspace.path === null
      ) &&
      !personalWorkspace
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Personal project threads must use a personal workspace",
      );
    }

    return;
  }

  if (personalWorkspace) {
    throw new ApiError(
      400,
      "invalid_request",
      "Personal workspaces are only supported for the personal project",
    );
  }
}

function requireLiveSourceThread(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    projectId: string;
    sourceThreadId: string;
  },
): Thread {
  if (isPrivateBotThread(deps.db, args.sourceThreadId))
    throw new ApiError(400, "invalid_request", "sourceThreadId not found");
  const sourceThread = getThread(deps.db, args.sourceThreadId);

  if (sourceThread === null) {
    throw new ApiError(400, "invalid_request", "sourceThreadId not found");
  }

  if (sourceThread.projectId !== args.projectId) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must belong to the same project",
    );
  }

  if (sourceThread.archivedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference an unarchived thread",
    );
  }

  if (sourceThread.deletedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference a non-deleted thread",
    );
  }

  return sourceThread;
}

type CreatePendingThreadArgs = CreateProvisioningThreadArgs & {
  environmentIntent: ThreadProvisionEnvironmentIntent;
  queueOnPressure: boolean;
  sendAt: number | undefined;
};

export interface AcceptedQueuedFirstPrompt {
  queuedMessageId: string;
  threadId: string;
}

export type AcceptQueuedFirstPrompt = (
  create: (tx: DbTransaction) => AcceptedQueuedFirstPrompt,
) => Promise<{ created: boolean; threadId: string }>;

function preparePendingThreadStart(
  deps: ThreadCreateDeps,
  args: CreatePendingThreadArgs,
): PendingThreadStartContext {
  const environment =
    args.environmentId === null
      ? null
      : getEnvironment(deps.db, args.environmentId);

  if (environment !== null)
    assertEnvironmentPathAvailable(deps, { ...environment, threadId: null });

  if (args.request.sourceThreadId) {
    requireLiveSourceThread(deps, {
      projectId: args.request.projectId,
      sourceThreadId: args.request.sourceThreadId,
    });
  }

  const startContext: PendingThreadStartContext = {
    environmentIntent: args.environmentIntent,
    fork: args.fork?.descriptor ?? null,
    ...(args.providerInput !== undefined
      ? { providerInput: args.providerInput }
      : {}),
    startedOnBehalfOf: args.request.startedOnBehalfOf,
    titleProvided:
      Boolean(args.request.title) || args.request.originKind === "handoff",
    machinePinned: args.request.machinePinned,
    ...(args.queueOnPressure ? { queueOnPressure: true } : {}),
    ...(args.request.claudeProfile?.kind === "unprofiled"
      ? { unprofiled: true }
      : {}),
    moveNote: null,
  };

  const placementHostId = hostIdForEnvironmentIntent(
    deps,
    args.environmentIntent,
  );

  if (placementHostId !== null)
    requireEnvironmentPlacementHost(deps, placementHostId);

  return startContext;
}

async function createPendingThreadWithQueuedFirstPrompt(
  deps: ThreadCreateDeps,
  args: CreatePendingThreadArgs,
  accept: AcceptQueuedFirstPrompt,
) {
  let createdThread: ReturnType<typeof createThreadRecord> | null = null;
  let execution: ReturnType<typeof buildExecutionOptionsNow> | null = null;

  const accepted = await accept((tx) => {
    const startContext = preparePendingThreadStart(deps, args);

    const thread = createThreadRecord(deps, {
      request: args.request,
      environmentId: args.environmentId,
      startupContext: JSON.stringify({ kind: "pending", ...startContext }),
    });

    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: args.request.sessionOptions ?? {},
    });

    const resolved = buildExecutionOptionsNow(deps, args.request, {
      projectDefaults: args.executionDefaults,
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
      threadId: thread.id,
    });

    const queued = createQueuedThreadMessageInTransaction(tx, {
      threadId: thread.id,
      content: args.request.input,
      senderThreadId: null,
      origin: args.request.origin,
      originPluginId: args.request.originPluginId ?? null,
      requestedBy: args.request.startedOnBehalfOf,
      model: resolved.model,
      reasoningLevel: resolved.reasoningLevel,
      permissionMode: resolved.permissionMode,
      serviceTier: resolved.serviceTier,
      waitingOn:
        args.sendAt === undefined
          ? {
              kind: "thread-busy",
              ...(args.request.origin === "app" &&
                args.request.input.some((part) => part.submissionId) && {
                  starting: true as const,
                }),
            }
          : { kind: "time" },
      sendAt: args.sendAt ?? null,
      payload: { kind: "inline" },
      systemNotice: null,
      deliveryMode: "queue",
    });

    createdThread = thread;
    execution = resolved;

    return { queuedMessageId: queued.id, threadId: thread.id };
  });

  if (accepted.created && createdThread !== null && execution !== null) {
    completeThreadHandoff(deps, createdThread);
    rememberProjectExecutionDefaultsForCreate(deps, {
      execution,
      request: args.request,
    });

    if (args.sendAt === undefined) {
      requestQueuedMessageDispatch(deps, {
        kind: "thread-ready",
        threadId: accepted.threadId,
      });
    } else {
      requestQueuedMessageDispatchAt(deps, args.sendAt);
    }
  }

  return { created: accepted.created, threadId: accepted.threadId };
}

function discardFailedCreate(
  deps: ThreadCreateDeps,
  thread: ReturnType<typeof getThreadSafe>,
): void {
  emitPluginThreadDeleted({
    ...thread,
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  });

  const deleted = markThreadDeleted(deps.db, deps.hub, {
    threadId: thread.id,
  });

  if (deleted)
    requestThreadStorageDeletion(
      deps,
      deleted,
      deleted.environmentId
        ? getEnvironment(deps.db, deleted.environmentId)
        : null,
    );
}

async function createIdleThread(
  deps: ThreadCreateDeps,
  args: CreatePendingThreadArgs,
): Promise<ReturnType<typeof getThreadSafe>> {
  preparePendingThreadStart(deps, args);

  const thread = createThreadRecord(deps, {
    request: args.request,
    environmentId: args.environmentId,
  });

  let started: ReturnType<typeof getThreadSafe>;

  try {
    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: args.request.sessionOptions ?? {},
    });

    const execution = await buildExecutionOptions(deps, args.request, {
      projectDefaults: args.executionDefaults,
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
      threadId: thread.id,
    });

    setThreadExecutionOverride(deps.db, {
      threadId: thread.id,
      modelOverride: execution.model,
      reasoningLevelOverride: execution.reasoningLevel,
    });

    started = deps.db.transaction(
      (tx) => {
        const prepared = applyLoggedThreadLifecycleEventInTransaction(
          { db: tx, hub: deps.hub, logger: deps.logger },
          { event: { type: "run.preparing" }, threadId: thread.id },
        );

        if (!prepared.applied) {
          throw new Error(
            `Idle chat could not start provisioning: ${prepared.detail}`,
          );
        }

        saveThreadProvisionContext({
          replace: true,
          db: tx,
          threadId: thread.id,
          context: createThreadStartup({
            clientRequestId: createClientTurnRequestId(),
            environmentIntent: args.environmentIntent,
            execution: null,
            fork: null,
            input: [],
            initiator: "user",
            seedWithoutRun: true,
            silentSettle: true,
            titleProvided: args.request.title !== undefined,
          }),
        });

        return prepared.thread;
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    discardFailedCreate(deps, thread);
    throw error;
  }

  deps.hub.notifyThread(
    thread.id,
    ["status-changed"],
    audienceForUser(started.ownerUserId),
    buildThreadStatusChangeMetadata(deps, started),
  );
  scheduleThreadProvisioningAdvance(deps, thread.id);

  return getThreadSafe(deps, thread.id);
}

async function createPendingThreadAndAttemptFirstDispatch(
  deps: ThreadCreateDeps,
  args: CreatePendingThreadArgs,
) {
  const startContext = preparePendingThreadStart(deps, args);

  const thread = createThreadRecord(deps, {
    request: args.request,
    environmentId: args.environmentId,
    startupContext: JSON.stringify({ kind: "pending", ...startContext }),
  });

  beginInboxAdmission(thread.id);
  let execution: Awaited<ReturnType<typeof buildExecutionOptions>>;

  try {
    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: args.request.sessionOptions ?? {},
    });

    if (
      args.fork !== null &&
      args.fork.historyEndSequence !== null &&
      args.request.visibility === "visible"
    ) {
      copyForkSourceHistory(deps, {
        fork: thread,
        historyEndSequence: args.fork.historyEndSequence,
        sourceThreadId: args.fork.sourceThreadId,
      });
    }

    const executionPlanArgs = {
      projectDefaults: args.executionDefaults,
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
      threadId: thread.id,
    };

    execution = await buildExecutionOptions(
      deps,
      args.request,
      executionPlanArgs,
    );
    await runWithTurnTrace(
      deps,
      { threadId: thread.id, source: "thread-start" },
      () =>
        attemptDispatch(deps, {
          thread,
          payload: {
            input: args.request.input,
            mode: "start",
            model: execution.model,
            reasoningLevel: execution.reasoningLevel,
            serviceTier: execution.serviceTier,
            permissionMode: execution.permissionMode,
            ...(args.request.executionInputSources !== undefined
              ? { executionInputSources: args.request.executionInputSources }
              : {}),
            ...(args.sendAt !== undefined ? { sendAt: args.sendAt } : {}),
          },
          source: { kind: "inline" },
          queuePayload: { kind: "inline" },
          pluginSubmission: args.request.pluginSubmission ?? null,
          systemNotice: null,
          startContext,
          executionDefaults: executionPlanArgs,
          origin: args.request.origin,
          originPluginId: args.request.originPluginId ?? null,
          startedOnBehalfOf: args.request.startedOnBehalfOf,
          trigger: "user",
        }),
    );
  } catch (error) {
    endInboxAdmission(deps.hub, thread.id, audienceForUser(thread.ownerUserId));
    emitPluginThreadDeleted({
      ...thread,
      deletedAt: Date.now(),
      updatedAt: Date.now(),
    });

    const deleted = markThreadDeleted(deps.db, deps.hub, {
      threadId: thread.id,
    });

    if (deleted)
      requestThreadStorageDeletion(
        deps,
        deleted,
        deleted.environmentId
          ? getEnvironment(deps.db, deleted.environmentId)
          : null,
      );
    throw error;
  }

  endInboxAdmission(deps.hub, thread.id, audienceForUser(thread.ownerUserId));
  completeThreadHandoff(deps, thread);

  rememberProjectExecutionDefaultsForCreate(deps, {
    execution,
    request: args.request,
  });

  return getThreadSafe(deps, thread.id);
}

interface ResolveCreateThreadVisibilityArgs {
  parentThread: Pick<Thread, "visibility"> | null;
  requestedVisibility: ThreadVisibility | undefined;
}

function resolveCreateThreadVisibility(
  args: ResolveCreateThreadVisibilityArgs,
): ThreadVisibility {
  if (args.requestedVisibility !== undefined) {
    return args.requestedVisibility;
  }

  return args.parentThread?.visibility ?? "visible";
}

function resolveCreateThreadPluginMetadata(
  request: Pick<
    ThreadCreateServiceRequestInput,
    "originPluginId" | "pluginMetadata"
  >,
): ThreadCreateServiceRequest["pluginMetadata"] {
  if (request.pluginMetadata === undefined) {
    return null;
  }

  if (request.originPluginId === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'pluginMetadata requires origin "plugin"',
    );
  }

  return {
    pluginId: request.originPluginId,
    metadata: request.pluginMetadata,
  };
}

function resolveThreadLineage(request: ThreadCreateServiceRequestInput) {
  const originKind = request.originKind ?? null;
  const { parentThreadId, launchedByThreadId } = request;

  const sourceThreadId =
    request.sourceThreadId ??
    (originKind !== null ? parentThreadId : undefined);

  if (launchedByThreadId === undefined)
    return {
      originKind,
      sourceThreadId,
      hierarchyParentThreadId: originKind === null ? parentThreadId : undefined,
    };

  if (
    request.idle ||
    (parentThreadId !== undefined && parentThreadId !== launchedByThreadId) ||
    (originKind === "handoff" && sourceThreadId !== launchedByThreadId)
  )
    throw new ApiError(
      403,
      "forbidden",
      "A chat can only start a child of itself or hand off its own conversation.",
    );

  return {
    originKind,
    sourceThreadId,
    hierarchyParentThreadId:
      originKind === "handoff" ? undefined : launchedByThreadId,
  };
}

export async function createThreadFromRequest(
  deps: ThreadCreateDeps,
  rawRequestInput: ThreadCreateServiceRequestInput,
  options: {
    providerInput?: ThreadCreateServiceRequestInput["input"];
    forkSourceEnvironmentId?: string;
    acceptQueuedFirstPrompt?: AcceptQueuedFirstPrompt;
    privateId?: string;
  } = {},
) {
  for (const id of [
    rawRequestInput.parentThreadId,
    rawRequestInput.sourceThreadId,
    rawRequestInput.launchedByThreadId,
  ]) {
    if (id) assertOrdinaryThread(deps.db, id);
  }

  const ownerUserId = rawRequestInput.ownerUserId ?? LOCAL_OWNER_USER_ID;

  const project = requirePublicProjectForThreadCreate(
    deps,
    rawRequestInput.projectId,
    ownerUserId,
  );

  if (rawRequestInput.origin === "plugin") {
    if (rawRequestInput.originPluginId === undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        'originPluginId is required when origin is "plugin"',
      );
    }
  } else if (rawRequestInput.originPluginId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'originPluginId requires origin "plugin"',
    );
  }

  if (
    rawRequestInput.pluginHome === true &&
    (rawRequestInput.origin !== "plugin" ||
      rawRequestInput.callerPluginId == null ||
      rawRequestInput.originPluginId !== rawRequestInput.callerPluginId)
  ) {
    throw new ApiError(
      403,
      "plugin_required",
      "Only a plugin can mark the chats it creates as its home chat",
    );
  }

  const pluginMetadata = resolveCreateThreadPluginMetadata(rawRequestInput);
  const requestInput = { ...rawRequestInput };
  assertProjectWorkspaceCompatibility(project, requestInput);

  const { originKind, sourceThreadId, hierarchyParentThreadId } =
    resolveThreadLineage(requestInput);

  if (
    hierarchyParentThreadId &&
    isPrivateBotThread(deps.db, hierarchyParentThreadId)
  )
    throw new ApiError(404, "thread_not_found", "Thread not found");

  const parentThread = hierarchyParentThreadId
    ? assertValidParentThread(deps, {
        parentThreadId: hierarchyParentThreadId,
      })
    : null;

  if (
    parentThread !== null &&
    getThread(deps.db, parentThread.id)?.ownerUserId !== ownerUserId
  ) {
    throw new ApiError(404, "thread_not_found", "Parent thread not found");
  }

  if (originKind === null && sourceThreadId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId requires an originKind",
    );
  }

  if (originKind !== "fork" && requestInput.sourceSeqEnd !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceSeqEnd requires originKind fork",
    );
  }

  const sourceThread = sourceThreadId
    ? requireLiveSourceThread(deps, {
        projectId: requestInput.projectId,
        sourceThreadId,
      })
    : null;

  if (
    sourceThread !== null &&
    getThread(deps.db, sourceThread.id)?.ownerUserId !== ownerUserId
  ) {
    throw new ApiError(404, "thread_not_found", "Source thread not found");
  }

  const forkSourceThread = originKind === "fork" ? sourceThread : null;

  if (forkSourceThread !== null) {
    assertValidParentThread(deps, {
      parentThreadId: forkSourceThread.id,
    });
  }

  if (originKind !== null && sourceThread === null) {
    throw new ApiError(
      400,
      "invalid_request",
      "originKind requires a sourceThreadId",
    );
  }

  const forkSourceEnvironmentId =
    options.forkSourceEnvironmentId ??
    (originKind === "fork" &&
    sourceThread !== null &&
    sourceThread.environmentId !== null &&
    requestInput.environment.type === "reuse" &&
    requestInput.environment.environmentId === sourceThread.environmentId
      ? sourceThread.environmentId
      : undefined);

  if (requestInput.startedOnBehalfOf !== null) {
    const senderThread = sourceThread ?? parentThread;

    if (senderThread === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires a sourceThreadId or parentThreadId",
      );
    }

    if (requestInput.startedOnBehalfOf.senderThreadId !== senderThread.id) {
      throw new ApiError(
        400,
        "invalid_request",
        sourceThread === null
          ? "startedOnBehalfOf.senderThreadId must match parentThreadId"
          : "startedOnBehalfOf.senderThreadId must match sourceThreadId",
      );
    }

    if (originKind === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires an originKind",
      );
    }
  }

  requestInput.input = (
    await appendPluginMentionContext({ input: requestInput.input })
  ).input;
  await deps.providerRegistry.whenRegistrationsSettled();

  const {
    executionDefaults,
    providerId,
    providerFallbackCandidates,
    requestedModel,
  } = resolveProjectExecutionDefaultsForCreate(deps, {
    excludeInteractiveOnly: isInteractiveOnlyProviderRestrictedContext({
      actor: requestInput.actor ?? OWNER_ACTOR,
      callerPluginId: requestInput.callerPluginId,
      parentThreadId: requestInput.parentThreadId ?? hierarchyParentThreadId,
      launchedByThreadId: requestInput.launchedByThreadId,
      startedOnBehalfOf: requestInput.startedOnBehalfOf,
      originKind,
      sendAt: requestInput.sendAt,
    }),
    executionInputSources: requestInput.executionInputSources,
    model: requestInput.model,
    projectId: requestInput.projectId,
    providerId:
      requestInput.providerId ??
      (requestInput.claudeProfile?.kind === "profile"
        ? "claude-code"
        : undefined),
  });

  const {
    originKind: _requestedOriginKind,
    parentThreadId: _requestedParentThreadId,
    pluginMetadata: _requestedPluginMetadata,
    sourceThreadId: _requestedSourceThreadId,
    ...requestRest
  } = requestInput;

  const requestedEnvironment = await resolveCreateThreadEnvironment(deps, {
    ownerUserId,
    parentThread:
      forkSourceEnvironmentId !== undefined
        ? null
        : (forkSourceThread ?? parentThread),
    projectId: requestInput.projectId,
    requestedEnvironment: requestInput.environment,
  });

  if (
    ownerUserId !== LOCAL_OWNER_USER_ID &&
    requestedEnvironment.type === "provider" &&
    requestedEnvironment.machine?.type === "new" &&
    requestedEnvironment.machine.machineProviderId !== "manual"
  ) {
    throw new ApiError(
      403,
      "owner_required",
      "Only the workspace owner can create cloud machines",
    );
  }

  if (requestedEnvironment.type === "provider") {
    const id = requestedEnvironment.environmentProviderId;

    const composition = listEnvironmentCompositions().find(
      (record) => record.composition.id === id,
    );

    if (
      (composition?.composition.environmentProviderId ?? id) ===
      TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Temporary copies require a waiting chat and a machine move.",
      );
    }

    if (!composition && getEnvironmentProvider(id) === undefined)
      throw new ApiError(
        400,
        "invalid_request",
        "unknown environment provider",
      );
  }

  const machineChoice = requestedMachineChoice(requestInput.environment);

  const request: ThreadCreateServiceRequest = {
    ...requestRest,
    ownerUserId,
    ...(hierarchyParentThreadId
      ? { parentThreadId: hierarchyParentThreadId }
      : {}),
    ...(sourceThread ? { sourceThreadId: sourceThread.id } : {}),
    originKind,
    pluginMetadata,
    visibility: resolveCreateThreadVisibility({
      parentThread,
      requestedVisibility: requestInput.visibility,
    }),
    environment: requestedEnvironment,
    machinePinned:
      forkSourceThread !== null ||
      requestInput.claudeProfile?.kind === "profile" ||
      getActiveCallerHostScope()?.source === "machine" ||
      hierarchyParentThreadId !== undefined ||
      machineChoice !== "default",
    providerId,
    titleFallback: null,
  };

  if (
    request.title === undefined &&
    request.originKind === "fork" &&
    request.visibility === "visible" &&
    request.input.every((item) => item.visibility === "agent-only") &&
    sourceThread !== null
  ) {
    const forkTitle = deriveForkTitle(sourceThread);

    if (forkTitle !== null) {
      request.title = forkTitle;
    }
  }

  const isolated =
    options.privateId &&
    options.acceptQueuedFirstPrompt &&
    requestedEnvironment.type === "reuse" &&
    requestedEnvironment.environmentId === options.privateId
      ? getEnvironment(deps.db, options.privateId)
      : null;

  const resolvedEnvironment = isolated
    ? { type: "reuse" as const, environment: isolated }
    : requestedEnvironment.type === "provider"
      ? null
      : resolveStableThreadRequestEnvironment(deps, {
          environment: requestedEnvironment,
          ownerUserId,
          projectId: request.projectId,
        });

  const childHostId =
    resolvedEnvironment !== null
      ? childHostIdForResolvedEnvironment(resolvedEnvironment)
      : request.environment.type === "provider"
        ? request.environment.machine?.type === "existing"
          ? request.environment.machine.hostId
          : null
        : null;

  assertForkSourceHost(deps, {
    childHostId,
    originKind: request.originKind ?? null,
    sourceThread,
  });

  if (
    request.environment.type === "provider" &&
    request.environment.machine?.type === "new" &&
    getActiveCallerHostScope()?.source === "machine"
  ) {
    throw new ApiError(
      403,
      "cross_host_access_forbidden",
      "Machine credentials cannot provision new machines for threads",
    );
  }

  if (childHostId !== null) {
    assertHostAllowedForActiveCaller(childHostId, "start threads", {
      sources: ["machine"],
    });
  }

  const sharedHost =
    childHostId !== null
      ? assertHostAllowsExecutionForUser(deps, {
          hostId: childHostId,
          ownerUserId,
        })
      : null;

  if (
    sharedHost &&
    (requestedEnvironment.type !== "reuse" ||
      (request.claudeProfile && request.claudeProfile.kind !== "unprofiled") ||
      request.originKind === "fork")
  ) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "Shared runs require an assigned source environment and an independent provider session",
    );
  }

  const canWaitForCapacity =
    childHostId !== null &&
    !request.idle &&
    !sharedHost &&
    options.providerInput === undefined;

  const queueOnPressure =
    canWaitForCapacity &&
    machineChoice === "explicit" &&
    originKind === null &&
    parentThread === null;

  const deferForOverflow =
    canWaitForCapacity &&
    !request.machinePinned &&
    !request.input.some(referencesMachineFile) &&
    overflowHookActive() &&
    overflowRoute(deps.db, childHostId).kind === "explicit";

  if (childHostId !== null) {
    if (!queueOnPressure && !deferForOverflow)
      deps.hub.machineHealth.assertCanStart(childHostId);
    await ensureHostSessionReadyForWork(deps, { hostId: childHostId });
  }

  const modelCatalogCwd = sharedHost
    ? undefined
    : resolvedEnvironment !== null
      ? modelCatalogCwdForResolvedEnvironment(resolvedEnvironment)
      : request.environment.type === "provider" &&
          request.environment.machine?.type === "existing"
        ? projectCheckoutPathOnHost(
            deps,
            request.projectId,
            request.environment.machine.hostId,
          )
        : undefined;

  if (request.originKind === "fork" && sourceThread !== null) {
    const sourceBinding = sourceThread.claudeProfileBinding;

    if (
      request.claudeProfile !== undefined &&
      (request.claudeProfile.kind === "unprofiled"
        ? sourceBinding !== null
        : request.claudeProfile.profileId !== sourceBinding?.profileId)
    )
      throw new ApiError(
        400,
        "invalid_request",
        "A native fork must keep its source Claude profile. Use a handoff to choose another account.",
      );
    request.claudeProfileBinding = sourceBinding;
  } else if (sharedHost) {
    request.claudeProfileBinding = null;
  } else {
    request.claudeProfileBinding = await resolveNewThreadClaudeProfile(deps, {
      callerUserId: ownerUserId,
      providerId: request.providerId,
      hostId: childHostId,
      projectId: request.projectId,
      selection: request.claudeProfile,
    });
  }

  if (requestedModel !== null) {
    assertModelAllowedForProvider(deps, {
      hostId: childHostId,
      providerId: request.providerId,
      model: requestedModel,
      ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
      ...(request.claudeProfileBinding == null
        ? {}
        : { claudeProfileId: request.claudeProfileBinding.profileId }),
      ownerUserId,
    });
  }

  const catalogExecutionDefaults = await resolveCatalogExecutionDefaults(deps, {
    ...(request.claudeProfileBinding == null
      ? {}
      : { claudeProfileId: request.claudeProfileBinding.profileId }),
    ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
    executionDefaults,
    hostId: childHostId,
    ownerUserId,
    providerId,
    providerFallbackCandidates,
    requestedModel,
  });

  if (
    catalogExecutionDefaults !== null &&
    catalogExecutionDefaults.providerId !== request.providerId
  ) {
    request.providerId = catalogExecutionDefaults.providerId;
  }

  assertInteractiveOnlyProviderAllowed(deps, {
    providerId: request.providerId,
    actor: requestInput.actor ?? OWNER_ACTOR,
    callerPluginId: requestInput.callerPluginId,
    parentThreadId: requestInput.parentThreadId ?? hierarchyParentThreadId,
    launchedByThreadId: requestInput.launchedByThreadId,
    startedOnBehalfOf: requestInput.startedOnBehalfOf,
    originKind,
    sendAt: requestInput.sendAt,
  });

  if (
    parentThread !== null &&
    deps.providerRegistry.isInteractiveOnly(parentThread.providerId)
  ) {
    throw interactiveOnlyProviderError(
      deps,
      parentThread.providerId,
      "cannot act as a parent thread for delegated child threads",
    );
  }

  const resolvedExecutionDefaults = await resolveSessionOptionExecutionDefaults(
    deps,
    {
      ...(request.claudeProfileBinding == null
        ? {}
        : { claudeProfileId: request.claudeProfileBinding.profileId }),
      ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
      executionDefaults: catalogExecutionDefaults,
      hostId: childHostId,
      ownerUserId,
      providerId: request.providerId,
      requestedModel,
      selections: request.sessionOptions ?? {},
    },
  );

  const { environmentId, environmentIntent } = isolated
    ? {
        environmentId: isolated.id,
        environmentIntent: {
          type: "reuse" as const,
          environmentId: isolated.id,
        },
      }
    : await resolveThreadEnvironmentPlacement(deps, {
        ownerUserId,
        projectId: request.projectId,
        requestedEnvironment: request.environment,
      });

  const placedHostId = hostIdForEnvironmentIntent(deps, environmentIntent);

  if (
    deferForOverflow &&
    (!canRouteStart(deps.db, request.projectId, environmentIntent) ||
      childHostId !== placedHostId)
  ) {
    deps.hub.machineHealth.assertCanStart(childHostId);
  }

  const resolvedModel =
    requestedModel ?? resolvedExecutionDefaults?.model ?? null;

  if (
    resolvedModel !== null &&
    (requestedModel === null || (childHostId === null && placedHostId !== null))
  ) {
    assertModelAllowedForProvider(deps, {
      hostId: placedHostId ?? childHostId,
      providerId: request.providerId,
      model: resolvedModel,
      ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
      ...(request.claudeProfileBinding == null
        ? {}
        : { claudeProfileId: request.claudeProfileBinding.profileId }),
      ownerUserId,
    });
  }

  if (placedHostId !== null) {
    assertHostAllowedForActiveCaller(placedHostId, "start threads", {
      sources: ["machine"],
    });
    assertHostAllowsExecutionForUser(deps, {
      hostId: placedHostId,
      ownerUserId,
    });
    upsertUserPreferences(deps.db, ownerUserId, {
      lastUsedMachineId: placedHostId,
    });

    if (request.idle !== true) {
      const readiness = await checkMachineReadinessForPreflight(deps, {
        hostId: placedHostId,
        providerId: request.providerId,
        ...(modelCatalogCwd === undefined ? {} : { cwd: modelCatalogCwd }),
        actorUserId: ownerUserId,
        claudeProfileBinding: request.claudeProfileBinding ?? null,
      });

      if (
        readiness.kind === "blocked_actionable" ||
        readiness.kind === "provisioning"
      ) {
        throw toMachineReadinessApiError(readiness, {
          hostId: placedHostId,
          providerId: request.providerId,
          actorUserId: ownerUserId,
          claudeProfileId: request.claudeProfileBinding?.profileId ?? null,
        });
      }
    }
  }

  await validateQueuedSkills(deps, request.input, {
    owner: ownerUserId,
    project: request.projectId,
    provider: request.providerId,
    target: placedHostId,
    environmentId,
  });
  request.input = await resolvePromptAttachmentReferences({
    db: deps.db,
    dataDir: deps.config.dataDir,
    input: request.input,
    projectId: request.projectId,
    hostId: placedHostId,
    ownerUserId,
  });

  request.titleFallback = deriveTitleFallback(
    await readTitleInput(deps, {
      input: request.input,
      projectId: request.projectId,
    }),
  );

  const fork = resolveForkPoint(deps, {
    originKind: request.originKind ?? null,
    providerId: request.providerId,
    sourceSeqEnd: request.sourceSeqEnd,
    sourceThread,
  });

  if (request.originKind === "fork" && fork === null) {
    throw new ApiError(
      400,
      "fork_source_session_unavailable",
      "Cannot fork: source has no active session to clone",
    );
  }

  if (
    request.permissionMode === "accept-edits" &&
    request.launchedByThreadId &&
    request.origin !== "plugin" &&
    !options.privateId &&
    shouldKeepChildAutoReview(deps, request.actor, request)
  )
    request.permissionMode = "auto";

  const createArgs = {
    environmentId,
    environmentIntent,
    queueOnPressure,
    executionDefaults: applyNewThreadApprovalDefault(deps.providerRegistry, {
      settings: getAppSettings(deps.db),
      providerId: request.providerId,
      model: requestedModel ?? resolvedExecutionDefaults?.model ?? null,
      storedDefaults: executionDefaults,
      resolvedDefaults: resolvedExecutionDefaults,
    }),
    fork,
    ...(options.providerInput !== undefined
      ? { providerInput: options.providerInput }
      : {}),
    request,
  };

  let thread: ReturnType<typeof getThreadSafe>;

  if (request.idle === true) {
    thread = await createIdleThread(deps, { ...createArgs, sendAt: undefined });
  } else if (options.acceptQueuedFirstPrompt === undefined) {
    thread = await createPendingThreadAndAttemptFirstDispatch(deps, {
      ...createArgs,
      sendAt: request.sendAt,
    });
  } else {
    const accepted = await createPendingThreadWithQueuedFirstPrompt(
      deps,
      { ...createArgs, sendAt: request.sendAt },
      options.acceptQueuedFirstPrompt,
    );

    thread = getThreadSafe(deps, accepted.threadId);

    if (!accepted.created || options.privateId) {
      return thread;
    }
  }

  if (parentThread?.quiet === true)
    recordQuietParentChildActivity(deps, {
      parent: parentThread,
      child: { id: thread.id, title: thread.title },
      state: "running",
    });

  deps.telemetry.capture({
    name: "thread_created",
    properties: {
      is_child_thread: parentThread !== null,
    },
  });

  const { initiator } = resolveDispatchAuthor({
    retrying: false,
    systemNotice: false,
    senderThreadId: null,
    startedOnBehalfOf: request.startedOnBehalfOf,
  });

  if (initiator === "user" && request.input.length > 0) {
    captureUserMessageSentTelemetry(deps, {
      isChildThread: parentThread !== null,
      messageSource: "thread_create",
    });
  }

  if (parentThread === null && initiator === "user") {
    const provider: "claude-code" | "codex" | "pi" | "acp" | "other" =
      thread.providerId === "claude-code" ||
      thread.providerId === "codex" ||
      thread.providerId === "pi"
        ? thread.providerId
        : thread.providerId === "acp" || thread.providerId.startsWith("acp-")
          ? "acp"
          : "other";

    const rawPermissionMode =
      request.permissionMode ?? createArgs.executionDefaults?.permissionMode;

    const permissionMode: "accept-edits" | "auto" | "full" | "other" =
      rawPermissionMode === "accept-edits" ||
      rawPermissionMode === "auto" ||
      rawPermissionMode === "full"
        ? rawPermissionMode
        : "other";

    const environment =
      environmentId === null ? null : getEnvironment(deps.db, environmentId);

    const envProviderId =
      environmentIntent.type === "provider"
        ? environmentIntent.environmentProviderId
        : (environment?.environmentProviderId ?? null);

    const workspaceKind:
      | "checkout"
      | "worktree"
      | "personal"
      | "temporary"
      | "other" =
      envProviderId === "git-worktree" || environment?.isWorktree === true
        ? "worktree"
        : envProviderId === "project-checkout"
          ? "checkout"
          : envProviderId === "personal-workspace"
            ? "personal"
            : envProviderId === "temporary-copy"
              ? "temporary"
              : "other";

    deps.telemetry.capture({
      name: "chat_config",
      properties: {
        provider,
        permission_mode: permissionMode,
        workspace_kind: workspaceKind,
        has_attachments: request.input.some((item) => item.type !== "text"),
      },
    });

    if (workspaceKind === "worktree") {
      deps.telemetry.capture({
        name: "feature_used",
        properties: { feature: "worktree" },
      });
    }
  }

  return thread;
}
