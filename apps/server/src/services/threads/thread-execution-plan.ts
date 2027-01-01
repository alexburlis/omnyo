import {
  getAppSettings,
  getProjectExecutionDefaults,
  getQueuedThreadStartMessage,
  getThread,
} from "@omnyo/db";
import {
  DEFAULT_SERVICE_TIER,
  allowsFastServiceTier,
  isStandardReasoningLevel,
  providerServiceTierOptions,
  reconcileServiceTier,
  type CallerExecutionInputSource,
  type PermissionMode,
  type ProjectExecutionDefaults,
  type ReasoningLevel,
  type RecordedThreadExecutionOptions,
  type ResolvedThreadExecutionOptions,
  type ServiceTier,
  type ThreadExecutionSource,
  type Thread,
} from "@omnyo/domain";
import type { InboxActor } from "../inbox/actor.js";
import { isLiveParentThread } from "./thread-parent.js";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import {
  clampPermissionModeToHost,
  getHostPermissionCeiling,
  isHostPermissionCeilingConflictError,
  resolveEnvironmentHostId,
} from "../hosts/permission-ceiling.js";
import {
  DEFAULT_REASONING_LEVEL,
  resolveThreadExecutionPermissionMode,
} from "./thread-default-policy.js";
import { readThreadServiceTier } from "./thread-session-options.js";
import { getLastExecutionOptions } from "./thread-events.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";
import { getSupportedReasoningLevelsForProvider } from "./thread-reasoning-policy.js";

interface ExecutionPlanFieldInput<TValue> {
  source: CallerExecutionInputSource;
  value: TValue;
}

interface ExistingThreadExecutionInput {
  model?: ExecutionPlanFieldInput<string>;
  permissionMode?: ExecutionPlanFieldInput<PermissionMode>;
  reasoningLevel?: ExecutionPlanFieldInput<ReasoningLevel>;
  serviceTier?: ExecutionPlanFieldInput<ServiceTier>;
}

export interface ExistingThreadExecutionInputRequest {
  model?: string;
  permissionMode?: PermissionMode;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: ServiceTier;
  executionInputSources?: ExistingThreadExecutionInputRequestSources;
}

interface ExistingThreadExecutionInputRequestSources {
  model?: CallerExecutionInputSource;
  permissionMode?: CallerExecutionInputSource;
  reasoningLevel?: CallerExecutionInputSource;
  serviceTier?: CallerExecutionInputSource;
}

interface ResolveExistingThreadExecutionPlanArgs {
  executionSource: ThreadExecutionSource;
  hostId?: string | null;
  input: ExistingThreadExecutionInput;
  projectDefaults?: ProjectExecutionDefaults | null;
  threadId: string;
}

interface ExistingThreadExecutionPlan {
  resolvedExecution: ResolvedThreadExecutionOptions;
}

function getStoredThreadExecutionOptions(
  deps: Pick<AppDeps, "db">,
  thread: Thread,
): RecordedThreadExecutionOptions | null {
  const lastExecution = getLastExecutionOptions(deps, thread.id);

  if (lastExecution !== null || thread.status !== "pending") {
    return lastExecution;
  }

  const queuedStart = getQueuedThreadStartMessage(deps.db, thread.id);

  if (queuedStart === null) return null;
  const queued = toThreadQueuedMessage(queuedStart);

  return {
    model: queued.model,
    reasoningLevel: queued.reasoningLevel,
    permissionMode: queued.permissionMode,
    serviceTier: queued.serviceTier,
    source: "client/turn/requested",
  };
}

interface ChildPermissionTarget {
  parentThreadId?: string | null;
  originKind?: Thread["originKind"];
  providerId: string;
}

function parentAgentMode(
  deps: Pick<AppDeps, "db">,
  actor: InboxActor | undefined,
  child: ChildPermissionTarget,
): PermissionMode | null {
  if (
    actor?.kind !== "thread" ||
    actor.threadId !== child.parentThreadId ||
    child.originKind != null
  )
    return null;

  const parent = getThread(deps.db, actor.threadId);

  if (!parent || !isLiveParentThread({ parentThread: parent })) return null;
  const mode = getLastExecutionOptions(deps, parent.id)?.permissionMode;

  if (mode === undefined) return null;

  const ceiling = getHostPermissionCeiling(
    deps,
    resolveEnvironmentHostId(deps, parent.environmentId),
  );

  if (ceiling === "accept-edits" || (mode !== "auto" && mode !== "full"))
    return "accept-edits";

  return mode === "auto" ? mode : ceiling;
}

function workspaceMode(
  deps: Pick<AppDeps, "providerRegistry">,
  providerId: string,
  mode: "auto" | "accept-edits",
): PermissionMode {
  const supported =
    deps.providerRegistry.getSupportedPermissionModes(providerId);

  if (mode === "auto" && supported?.includes("auto")) return "auto";

  if (!supported || supported.includes("accept-edits")) return "accept-edits";

  throw new ApiError(
    400,
    "invalid_request",
    `Provider ${providerId} cannot run within the parent chat's permissions. Choose a provider that supports ${mode === "auto" ? "workspace access" : "Accept Edits"}.`,
  );
}

export function childLaunchPermissionMode(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  child: ChildPermissionTarget & {
    actor?: InboxActor;
    permissionMode?: PermissionMode;
  },
): PermissionMode | undefined {
  const parent = parentAgentMode(deps, child.actor, child);

  if (parent === null || parent === "full") return child.permissionMode;

  // SAFETY: An unsupported inherited mode must never fall back to Full Access.
  return workspaceMode(deps, child.providerId, parent);
}

export function childMessageExecutionInput<
  T extends { permissionMode?: PermissionMode },
>(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: { actor?: InboxActor; thread: Thread; payload: T },
): T {
  const requested = args.payload.permissionMode;

  if (requested === undefined) return args.payload;
  const parent = parentAgentMode(deps, args.actor, args.thread);

  if (parent === null) return args.payload;

  const current = getStoredThreadExecutionOptions(
    deps,
    args.thread,
  )?.permissionMode;

  // INVARIANT: Preserve the child's reviewer when the parent agent repeats a workspace flag.
  if (
    requested === "accept-edits" &&
    !(parent === "auto" && current === "auto")
  )
    return args.payload;

  if (parent === "full" && (current === undefined || current === "full"))
    return args.payload;

  const manual =
    parent === "accept-edits" ||
    (current !== undefined && current !== "auto" && current !== "full");

  return {
    ...args.payload,
    permissionMode: workspaceMode(
      deps,
      args.thread.providerId,
      manual ? "accept-edits" : "auto",
    ),
  };
}

export function resolveExistingThreadPermissionMode(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  threadId: string,
): PermissionMode {
  const thread = getThread(deps.db, threadId);

  if (!thread) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }

  const projectDefaults = getProjectExecutionDefaults(deps.db, {
    projectId: thread.projectId,
  });

  const projectExecution =
    projectDefaults?.providerId === thread.providerId ? projectDefaults : null;

  const parentThread =
    thread.parentThreadId !== null
      ? getThread(deps.db, thread.parentThreadId)
      : null;

  const lastExecutionPermissionMode = getStoredThreadExecutionOptions(
    deps,
    thread,
  )?.permissionMode;

  const permissionMode = clampPermissionModeToHost(deps, {
    hostId: resolveEnvironmentHostId(deps, thread.environmentId),
    permissionMode: resolveThreadExecutionPermissionMode(
      deps.providerRegistry,
      {
        lastExecutionPermissionMode,
        parentThread,
        parentThreadExecutionPermissionMode:
          parentThread !== null
            ? getLastExecutionOptions(deps, parentThread.id)?.permissionMode
            : undefined,
        projectExecutionPermissionMode: projectExecution?.permissionMode,
        thread,
      },
    ),
    providerId: thread.providerId,
  });

  validateProviderPermissionMode(
    deps.providerRegistry,
    thread.providerId,
    permissionMode,
  );

  return permissionMode;
}

function createMissingThreadExecutionModelError(threadId: string): ApiError {
  return new ApiError(
    500,
    "internal_error",
    `Thread ${threadId} has no stored execution model`,
  );
}

class ProviderCapabilityValidationError extends ApiError {}

function isMissingThreadExecutionModelError(
  error: unknown,
  threadId: string,
): boolean {
  return (
    error instanceof ApiError &&
    error.body.code === "internal_error" &&
    error.body.message === `Thread ${threadId} has no stored execution model`
  );
}

function isProviderCapabilityValidationError(
  error: unknown,
): error is ProviderCapabilityValidationError {
  return error instanceof ProviderCapabilityValidationError;
}

function hasExecutionInput(input: ExistingThreadExecutionInput): boolean {
  return (
    input.model !== undefined ||
    input.permissionMode !== undefined ||
    input.reasoningLevel !== undefined ||
    input.serviceTier !== undefined
  );
}

function toRequestInputField<TValue>(
  value: TValue | undefined,
  source: CallerExecutionInputSource | undefined,
): ExecutionPlanFieldInput<TValue> | undefined {
  if (value === undefined || source === undefined) {
    return undefined;
  }

  return { source, value };
}

function resolveRequestInputSource(
  sources: ExistingThreadExecutionInputRequestSources | undefined,
  field: keyof ExistingThreadExecutionInputRequestSources,
): CallerExecutionInputSource | undefined {
  if (sources === undefined) {
    return "explicit";
  }

  return sources[field];
}

export function buildExistingThreadExecutionInput(
  request: ExistingThreadExecutionInputRequest,
): ExistingThreadExecutionInput {
  const sources = request.executionInputSources;

  const model = toRequestInputField(
    request.model,
    resolveRequestInputSource(sources, "model"),
  );

  const serviceTier = toRequestInputField(
    request.serviceTier,
    resolveRequestInputSource(sources, "serviceTier"),
  );

  const reasoningLevel = toRequestInputField(
    request.reasoningLevel,
    resolveRequestInputSource(sources, "reasoningLevel"),
  );

  const permissionMode = toRequestInputField(
    request.permissionMode,
    resolveRequestInputSource(sources, "permissionMode"),
  );

  return {
    ...(model ? { model } : {}),
    ...(serviceTier ? { serviceTier } : {}),
    ...(reasoningLevel ? { reasoningLevel } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  };
}

function validateProviderPermissionMode(
  registry: ProviderRegistryService,
  providerId: string,
  permissionMode: PermissionMode,
): void {
  const supported = registry.getSupportedPermissionModes(providerId);

  if (!supported || supported.includes(permissionMode)) {
    return;
  }

  throw new ProviderCapabilityValidationError(
    400,
    "invalid_request",
    `Provider ${providerId} only supports ${supported.join(", ")} permission mode.`,
  );
}

function validateProviderReasoningLevel(
  registry: ProviderRegistryService,
  providerId: string,
  reasoningLevel: ReasoningLevel,
): void {
  const supportedLevels = getSupportedReasoningLevelsForProvider(
    registry,
    providerId,
  );

  if (
    supportedLevels.length === 0 ||
    supportedLevels.includes(reasoningLevel) ||
    !isStandardReasoningLevel(reasoningLevel)
  ) {
    return;
  }

  throw new ProviderCapabilityValidationError(
    400,
    "invalid_request",
    `Provider ${providerId} does not support ${reasoningLevel} reasoning level. Supported reasoning levels: ${supportedLevels.join(", ")}.`,
  );
}

function resolveProviderServiceTier(
  registry: ProviderRegistryService,
  args: {
    providerId: string;
    requested: ExecutionPlanFieldInput<ServiceTier> | undefined;
    inherited: ServiceTier | undefined;
  },
): ServiceTier {
  const provider = registry.get(args.providerId);
  const candidate = args.requested?.value ?? args.inherited;

  if (candidate === undefined || candidate === DEFAULT_SERVICE_TIER) {
    return DEFAULT_SERVICE_TIER;
  }

  if (provider === null) {
    return candidate;
  }

  const supported = providerServiceTierOptions(provider.info);
  const reconciled = reconcileServiceTier(candidate, supported);

  if (reconciled === candidate || args.requested?.source !== "explicit") {
    return reconciled;
  }

  throw new ProviderCapabilityValidationError(
    400,
    "invalid_request",
    supported.length === 0
      ? `Provider ${args.providerId} does not support service tiers.`
      : `Provider ${args.providerId} does not support the ${candidate} service tier. Supported service tiers: ${[
          DEFAULT_SERVICE_TIER,
          ...supported.map((tier) => tier.id),
        ].join(", ")}.`,
  );
}

function resolveRequiredField<TValue>(
  candidates: readonly (TValue | undefined)[],
): TValue | null {
  for (const candidate of candidates) {
    if (candidate !== undefined) {
      return candidate;
    }
  }

  return null;
}

function resolveFieldWithDefault<TValue>(
  candidates: readonly (TValue | undefined)[],
  defaultValue: TValue,
): TValue {
  return resolveRequiredField(candidates) ?? defaultValue;
}

export async function resolveExistingThreadExecutionPlan(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: ResolveExistingThreadExecutionPlanArgs,
): Promise<ExistingThreadExecutionPlan> {
  return resolveExistingThreadExecutionPlanNow(deps, args);
}

export function resolveExistingThreadExecutionPlanNow(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: ResolveExistingThreadExecutionPlanArgs,
): ExistingThreadExecutionPlan {
  const thread = getThread(deps.db, args.threadId);

  if (!thread) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }

  const lastExecution = getStoredThreadExecutionOptions(deps, thread);

  const rawProjectExecution =
    args.projectDefaults === undefined
      ? getProjectExecutionDefaults(deps.db, {
          projectId: thread.projectId,
        })
      : args.projectDefaults;

  const projectExecution =
    rawProjectExecution?.providerId === thread.providerId
      ? rawProjectExecution
      : null;

  const parentThread =
    thread.parentThreadId !== null
      ? getThread(deps.db, thread.parentThreadId)
      : null;

  const parentExecution =
    parentThread !== null
      ? getLastExecutionOptions(deps, parentThread.id)
      : null;

  const model = resolveRequiredField<string>([
    args.input.model?.value,
    thread.modelOverride ?? undefined,
    lastExecution?.model,
    projectExecution?.model,
  ]);

  if (!model) {
    throw createMissingThreadExecutionModelError(args.threadId);
  }

  const permissionMode = clampPermissionModeToHost(deps, {
    hostId:
      args.hostId === undefined
        ? resolveEnvironmentHostId(deps, thread.environmentId)
        : args.hostId,
    permissionMode: resolveThreadExecutionPermissionMode(
      deps.providerRegistry,
      {
        requestedPermissionMode: args.input.permissionMode?.value,
        lastExecutionPermissionMode: lastExecution?.permissionMode,
        parentThread,
        parentThreadExecutionPermissionMode: parentExecution?.permissionMode,
        projectExecutionPermissionMode: projectExecution?.permissionMode,
        thread,
      },
    ),
    providerId: thread.providerId,
  });

  validateProviderPermissionMode(
    deps.providerRegistry,
    thread.providerId,
    permissionMode,
  );

  const reasoningLevel = resolveFieldWithDefault<ReasoningLevel>(
    [
      args.input.reasoningLevel?.value,
      thread.reasoningLevelOverride ?? undefined,
      lastExecution?.reasoningLevel,
      projectExecution?.reasoningLevel,
    ],
    DEFAULT_REASONING_LEVEL,
  );

  validateProviderReasoningLevel(
    deps.providerRegistry,
    thread.providerId,
    reasoningLevel,
  );

  const serviceTier = allowsFastServiceTier(
    getAppSettings(deps.db),
    thread.providerId,
  )
    ? resolveProviderServiceTier(deps.providerRegistry, {
        providerId: thread.providerId,
        requested: args.input.serviceTier,
        inherited:
          readThreadServiceTier(deps.db, thread.id) ??
          lastExecution?.serviceTier ??
          projectExecution?.serviceTier,
      })
    : DEFAULT_SERVICE_TIER;

  const resolvedExecution = {
    model,
    permissionMode,
    reasoningLevel,
    serviceTier,
    source: args.executionSource,
  };

  return {
    resolvedExecution,
  };
}

export async function tryResolveExistingThreadExecutionPlan(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: ResolveExistingThreadExecutionPlanArgs,
): Promise<ExistingThreadExecutionPlan | null> {
  try {
    return await resolveExistingThreadExecutionPlan(deps, args);
  } catch (error) {
    if (isMissingThreadExecutionModelError(error, args.threadId)) {
      return null;
    }

    if (
      !hasExecutionInput(args.input) &&
      (isProviderCapabilityValidationError(error) ||
        isHostPermissionCeilingConflictError(error))
    ) {
      return null;
    }

    throw error;
  }
}
