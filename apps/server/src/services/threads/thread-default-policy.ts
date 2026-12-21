import { getEnvironmentProvider } from "../plugins/plugin-extension-bridge.js";
import type {
  PermissionMode,
  ProjectExecutionDefaults,
  RecordedPermissionMode,
  ReasoningLevel,
  Thread,
  AppSettings,
} from "@omnyo/domain";
import {
  getAppSettings,
  getEnvironment,
  getHost,
  getThread,
  getUserPreferences,
  listPublicHosts,
  LOCAL_OWNER_USER_ID,
} from "@omnyo/db";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import {
  DEFAULT_SERVICE_TIER,
  PERSONAL_PROJECT_ID,
  newThreadPermissionMode,
} from "@omnyo/domain";
import type {
  EnvironmentArgs,
  ProviderEnvironmentArgs,
} from "@omnyo/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { WorkSessionDeps } from "../../types.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { ApiError } from "../../errors.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import {
  isHostConnected,
  requireConnectedHostSession,
} from "../lib/entity-lookup.js";
import {
  isServerMachineHost,
  requireConnectedPrimaryHostId,
  resolvePrimaryHostId,
} from "../hosts/primary-host.js";
import { resolveProjectWorkspaceTarget } from "../projects/project-workspace.js";
import { resolveDefaultWorktreeBaseBranch } from "../projects/worktree-base-branch.js";
import {
  checkoutProviderInputs,
  worktreeProviderInputs,
} from "./thread-environment-placement.js";
import { isLiveParentThread, type ParentThread } from "./thread-parent.js";

export const DEFAULT_REASONING_LEVEL: ReasoningLevel = "medium";

const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";

function listDefaultProviderIdCandidates(
  registry: ProviderRegistryService,
  options?: { excludeInteractiveOnly?: boolean },
): string[] {
  const disabled = registry.disabledProviderIds();

  const available = registry
    .list()
    .filter(
      (registration) =>
        registration.info.available &&
        !disabled.has(registration.info.id) &&
        (!options?.excludeInteractiveOnly ||
          !registry.isInteractiveOnly(registration.info.id)),
    )
    .map((registration) => registration.info.id);

  const preferred = registry.getUserDefaultProviderId();

  if (preferred !== null && available.includes(preferred)) {
    return [preferred, ...available.filter((id) => id !== preferred)];
  }

  return available;
}

function requireDefaultProviderId(
  registry: ProviderRegistryService,
  options?: { excludeInteractiveOnly?: boolean },
): string {
  const providerId =
    listDefaultProviderIdCandidates(registry, options)[0] ??
    (options?.excludeInteractiveOnly
      ? listDefaultProviderIdCandidates(registry)[0]
      : undefined);

  if (providerId === undefined) {
    throw new ApiError(
      409,
      "no_provider_available",
      "No agent provider is enabled. Enable an agent provider in Settings → Providers to start a thread.",
    );
  }

  return providerId;
}

interface ResolveCreateThreadExecutionDefaultsArgs {
  excludeInteractiveOnly?: boolean;
  requestedProviderId?: string;
  storedDefaults: ProjectExecutionDefaults | null;
}

interface CreateThreadExecutionDefaultsResolved {
  executionDefaults: ProjectExecutionDefaults | null;
  providerId: string;
  providerFallbackCandidates: readonly string[];
}

interface IsManagedChildThreadArgs {
  parentThread?: ParentThread | null;
  thread: Pick<Thread, "parentThreadId" | "projectId">;
}

interface ResolveThreadDefaultPermissionModeArgs {
  thread: Pick<Thread, "providerId">;
}

interface ResolveThreadExecutionPermissionModeArgs {
  lastExecutionPermissionMode?: RecordedPermissionMode;
  parentThread?: ParentThread | null;
  parentThreadExecutionPermissionMode?: RecordedPermissionMode;
  projectExecutionPermissionMode?: PermissionMode;
  requestedPermissionMode?: PermissionMode;
  thread: Pick<
    Thread,
    "originKind" | "parentThreadId" | "projectId" | "providerId"
  >;
}

interface ResolveCreateThreadEnvironmentArgs {
  ownerUserId?: string;
  parentThread: ParentThread | null;
  projectId: string;
  requestedEnvironment: CreateThreadEnvironment;
}

interface ResolveSupportedPermissionModeArgs {
  preferredPermissionMode: PermissionMode;
  providerId: string;
}

type CreateThreadEnvironment =
  | EnvironmentArgs
  | ProviderEnvironmentArgs
  | { type: "project-default" };

export type ResolvedCreateThreadEnvironment = Exclude<
  CreateThreadEnvironment,
  { type: "project-default" }
>;

type ImplicitHostDefaultEnvironment = Extract<
  EnvironmentArgs,
  { type: "host" }
> & {
  workspace: { path: null; type: "unmanaged" };
};

function isImplicitHostDefaultEnvironment(
  environment: ResolvedCreateThreadEnvironment,
): environment is ImplicitHostDefaultEnvironment {
  return (
    environment.type === "host" &&
    environment.workspace.type === "unmanaged" &&
    environment.workspace.path === null
  );
}

function isPersonalWorkspaceEnvironment(
  environment: CreateThreadEnvironment,
): boolean {
  return (
    environment.type === "project-default" ||
    (environment.type === "host" &&
      environment.workspace.type === "personal") ||
    (environment.type === "provider" &&
      environment.environmentProviderId ===
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace)
  );
}

function requireHostEnvironmentId(
  environment: Extract<EnvironmentArgs, { type: "host" }>,
): string {
  if (environment.hostId !== undefined) {
    return environment.hostId;
  }

  throw new Error("Host environment is missing hostId");
}

function isManagedChildThread(args: IsManagedChildThreadArgs): boolean {
  if (args.thread.parentThreadId === null) {
    return false;
  }

  return isLiveParentThread({ parentThread: args.parentThread ?? null });
}

function resolveSupportedPermissionMode(
  registry: ProviderRegistryService,
  args: ResolveSupportedPermissionModeArgs,
): PermissionMode {
  const permissionModes = registry.getSupportedPermissionModes(args.providerId);

  if (!permissionModes) {
    return args.preferredPermissionMode;
  }

  if (permissionModes.includes(args.preferredPermissionMode)) {
    return args.preferredPermissionMode;
  }

  if (permissionModes.includes(DEFAULT_PERMISSION_MODE)) {
    return DEFAULT_PERMISSION_MODE;
  }

  if (permissionModes.includes("full")) {
    return "full";
  }

  return permissionModes[0] ?? DEFAULT_PERMISSION_MODE;
}

export function resolveCreateThreadExecutionDefaults(
  registry: ProviderRegistryService,
  args: ResolveCreateThreadExecutionDefaultsArgs,
): CreateThreadExecutionDefaultsResolved {
  const disabled = registry.disabledProviderIds();

  const storedProviderId =
    args.storedDefaults !== null &&
    !disabled.has(args.storedDefaults.providerId) &&
    (!args.excludeInteractiveOnly ||
      !registry.isInteractiveOnly(args.storedDefaults.providerId))
      ? args.storedDefaults.providerId
      : undefined;

  const isProductDefault =
    args.requestedProviderId === undefined && storedProviderId === undefined;

  const defaultCandidates = isProductDefault
    ? listDefaultProviderIdCandidates(registry, {
        excludeInteractiveOnly: args.excludeInteractiveOnly,
      })
    : [];

  const providerId =
    args.requestedProviderId ??
    storedProviderId ??
    requireDefaultProviderId(registry, {
      excludeInteractiveOnly: args.excludeInteractiveOnly,
    });

  if (disabled.has(providerId)) {
    throw new ApiError(
      409,
      "provider_disabled",
      `Provider "${providerId}" is disabled. Enable it in Settings → Providers.`,
    );
  }

  const registration = registry.get(providerId);

  if (registration !== null && !registration.info.available) {
    throw new ApiError(
      409,
      "provider_unavailable",
      `${registration.info.displayName} is unavailable because its provider plugin failed to load.`,
    );
  }

  const storedDefaults =
    args.storedDefaults?.providerId === providerId ? args.storedDefaults : null;

  return {
    executionDefaults: storedDefaults,
    providerId,
    providerFallbackCandidates: defaultCandidates.filter(
      (id) => id !== providerId,
    ),
  };
}

export function buildProviderThreadExecutionDefaults(
  registry: ProviderRegistryService,
  args: {
    model: string;
    providerId: string;
  },
): ProjectExecutionDefaults {
  return {
    providerId: args.providerId,
    model: args.model,
    reasoningLevel: DEFAULT_REASONING_LEVEL,
    permissionMode: resolveSupportedPermissionMode(registry, {
      providerId: args.providerId,
      preferredPermissionMode: DEFAULT_PERMISSION_MODE,
    }),
    serviceTier: DEFAULT_SERVICE_TIER,
  };
}

export function applyNewThreadApprovalDefault(
  registry: ProviderRegistryService,
  args: {
    settings: Pick<
      AppSettings,
      "defaultPermissionMode" | "modelPermissionModes"
    >;
    providerId: string;
    model: string | null;
    storedDefaults: ProjectExecutionDefaults | null;
    resolvedDefaults: ProjectExecutionDefaults | null;
  },
): ProjectExecutionDefaults | null {
  if (args.model === null) return args.resolvedDefaults;

  const defaults =
    args.resolvedDefaults ??
    buildProviderThreadExecutionDefaults(registry, {
      providerId: args.providerId,
      model: args.model,
    });

  return {
    ...defaults,
    permissionMode:
      args.storedDefaults?.permissionMode ??
      newThreadPermissionMode(args.settings, args.providerId, args.model),
  };
}

function requireDefaultEnvironmentProvider(id: string): string {
  if (getEnvironmentProvider(id) === undefined) {
    throw new ApiError(
      409,
      "environment_provider_rejected",
      `The default environment provider "${id}" is unavailable. Enable its plugin or explicitly choose another environment.`,
    );
  }

  return id;
}

function isHostEligibleForUserExecution(
  deps: Pick<WorkSessionDeps, "db" | "hub" | "config">,
  hostId: string,
  ownerUserId: string,
): boolean {
  const host = getHost(deps.db, hostId);

  if (
    !host ||
    host.destroyedAt !== null ||
    host.phase === "destroyed" ||
    host.phase === "removing" ||
    host.phase === "creating" ||
    host.ownerUserId !== ownerUserId ||
    host.executionEnabled !== 1
  ) {
    return false;
  }

  if (
    ownerUserId !== LOCAL_OWNER_USER_ID &&
    isServerMachineHost(deps, host.id)
  ) {
    return false;
  }

  return isHostConnected(deps, host.id);
}

export function resolveDefaultExecutionHostIdForUser(
  deps: Pick<WorkSessionDeps, "db" | "hub" | "config">,
  ownerUserId: string,
): string {
  const userPrefs = getUserPreferences(deps.db, ownerUserId);

  if (ownerUserId !== LOCAL_OWNER_USER_ID) {
    if (
      userPrefs?.defaultThreadMachineId != null &&
      isHostEligibleForUserExecution(
        deps,
        userPrefs.defaultThreadMachineId,
        ownerUserId,
      )
    ) {
      return userPrefs.defaultThreadMachineId;
    }

    if (
      userPrefs?.lastUsedMachineId != null &&
      isHostEligibleForUserExecution(
        deps,
        userPrefs.lastUsedMachineId,
        ownerUserId,
      )
    ) {
      return userPrefs.lastUsedMachineId;
    }

    const ownedConnected = listPublicHosts(deps.db, { ownerUserId }).find(
      (host) => isHostEligibleForUserExecution(deps, host.id, ownerUserId),
    );

    if (ownedConnected !== undefined) {
      return ownedConnected.id;
    }

    throw new ApiError(
      409,
      "no_eligible_host",
      "Connect a computer in Settings -> Machines to run agents.",
    );
  }

  const configuredDefaultId =
    userPrefs?.defaultThreadMachineId ??
    getAppSettings(deps.db).defaultThreadMachineId ??
    null;

  if (configuredDefaultId !== null) {
    const configuredHost = getHost(deps.db, configuredDefaultId);

    if (configuredHost !== null && configuredHost.ownerUserId !== ownerUserId) {
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "Threads can only run on hosts you own",
      );
    }

    if (configuredHost !== null && configuredHost.executionEnabled !== 1) {
      throw new ApiError(
        403,
        "host_execution_forbidden",
        "This host is not enabled for agent execution",
      );
    }

    requireConnectedHostSession(deps, configuredDefaultId, ownerUserId);

    return configuredDefaultId;
  }

  if (
    userPrefs?.lastUsedMachineId != null &&
    isHostEligibleForUserExecution(
      deps,
      userPrefs.lastUsedMachineId,
      ownerUserId,
    )
  ) {
    return userPrefs.lastUsedMachineId;
  }

  const primaryHostId = resolvePrimaryHostId(deps);

  if (primaryHostId !== null) {
    const primaryHost = getHost(deps.db, primaryHostId);

    if (
      primaryHost !== null &&
      primaryHost.ownerUserId === ownerUserId &&
      primaryHost.executionEnabled === 1
    ) {
      requireConnectedHostSession(deps, primaryHostId, ownerUserId);

      return primaryHostId;
    }

    const fallbackOwned = listPublicHosts(deps.db, { ownerUserId }).find(
      (host) => isHostEligibleForUserExecution(deps, host.id, ownerUserId),
    );

    if (fallbackOwned !== undefined) {
      return fallbackOwned.id;
    }

    throw new ApiError(
      409,
      "no_eligible_host",
      "Connect a computer in Settings -> Machines to run agents.",
    );
  }

  const anyOwned = listPublicHosts(deps.db, { ownerUserId }).find((host) =>
    isHostEligibleForUserExecution(deps, host.id, ownerUserId),
  );

  if (anyOwned !== undefined) {
    return anyOwned.id;
  }

  return requireConnectedPrimaryHostId(deps);
}

export async function resolveProjectDefaultThreadEnvironment(
  deps: WorkSessionDeps,
  args: { ownerUserId?: string; projectId: string },
): Promise<ResolvedCreateThreadEnvironment> {
  const ownerUserId = args.ownerUserId ?? LOCAL_OWNER_USER_ID;
  const hostId = resolveDefaultExecutionHostIdForUser(deps, ownerUserId);

  requireConnectedHostSession(deps, hostId, ownerUserId);

  if (args.projectId === PERSONAL_PROJECT_ID) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
      ),
      machine: {
        type: "existing",
        hostId,
      },
      inputs: null,
    };
  }

  const source = resolveProjectWorkspaceTarget(deps, {
    hostId,
    projectId: args.projectId,
  });

  const checkout = await callHostRetryableOnlineRpc(deps, {
    hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.inspect_git_source",
      path: source.path,
      remoteRefresh: "background",
    },
  });

  const baseBranch = resolveDefaultWorktreeBaseBranch(checkout);

  if (baseBranch === null) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout,
      ),
      machine: { type: "existing", hostId },
      inputs: checkoutProviderInputs(source.path, undefined),
    };
  }

  return {
    type: "provider",
    environmentProviderId: requireDefaultEnvironmentProvider(
      DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
    ),
    machine: { type: "existing", hostId },
    inputs: worktreeProviderInputs({ kind: "named", name: baseBranch }),
  };
}

export async function resolveCreateThreadEnvironment(
  deps: WorkSessionDeps,
  args: ResolveCreateThreadEnvironmentArgs,
): Promise<ResolvedCreateThreadEnvironment> {
  const ownerUserId = args.ownerUserId ?? LOCAL_OWNER_USER_ID;
  const parentThread = args.parentThread;

  if (
    parentThread !== null &&
    getThread(deps.db, parentThread.id)?.ownerUserId !== ownerUserId
  ) {
    throw new ApiError(404, "thread_not_found", "Parent thread not found");
  }

  const hasLiveParent = isLiveParentThread({ parentThread });

  if (
    hasLiveParent &&
    parentThread?.projectId === PERSONAL_PROJECT_ID &&
    parentThread.environmentId !== null &&
    args.projectId === PERSONAL_PROJECT_ID &&
    isPersonalWorkspaceEnvironment(args.requestedEnvironment)
  ) {
    const requestedEnvironment = args.requestedEnvironment;

    const requestedMachine: ProviderEnvironmentArgs["machine"] =
      requestedEnvironment.type === "provider"
        ? requestedEnvironment.machine
        : requestedEnvironment.type === "host" &&
            requestedEnvironment.hostId !== undefined
          ? { type: "existing", hostId: requestedEnvironment.hostId }
          : undefined;

    if (
      requestedMachine === undefined ||
      (requestedMachine.type === "existing" &&
        getEnvironment(deps.db, parentThread.environmentId)?.hostId ===
          requestedMachine.hostId)
    ) {
      return { type: "reuse", environmentId: parentThread.environmentId };
    }
  }

  if (
    hasLiveParent &&
    parentThread?.projectId === args.projectId &&
    parentThread.environmentId !== null &&
    args.projectId !== PERSONAL_PROJECT_ID &&
    args.requestedEnvironment.type === "project-default"
  ) {
    const parentEnvironment = getEnvironment(
      deps.db,
      parentThread.environmentId,
    );

    if (parentEnvironment === null) {
      throw new Error("Parent thread environment is missing");
    }

    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: { type: "existing", hostId: parentEnvironment.hostId },
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }

  const environment =
    args.requestedEnvironment.type === "project-default"
      ? await resolveProjectDefaultThreadEnvironment(deps, {
          ownerUserId,
          projectId: args.projectId,
        })
      : args.requestedEnvironment;

  if (
    args.projectId === PERSONAL_PROJECT_ID &&
    isImplicitHostDefaultEnvironment(environment)
  ) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
      ),
      machine: {
        type: "existing",
        hostId: requireHostEnvironmentId(environment),
      },
      inputs: null,
    };
  }

  if (hasLiveParent && isImplicitHostDefaultEnvironment(environment)) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: {
        type: "existing",
        hostId: requireHostEnvironmentId(environment),
      },
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }

  if (
    hasLiveParent &&
    environment.type === "provider" &&
    environment.environmentProviderId ===
      DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout &&
    args.requestedEnvironment.type === "project-default"
  ) {
    return {
      type: "provider",
      environmentProviderId: requireDefaultEnvironmentProvider(
        DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
      ),
      machine: environment.machine,
      inputs: worktreeProviderInputs({ kind: "default" }),
    };
  }

  return environment;
}

export function resolveThreadDefaultPermissionMode(
  registry: ProviderRegistryService,
  args: ResolveThreadDefaultPermissionModeArgs,
): PermissionMode {
  return resolveSupportedPermissionMode(registry, {
    providerId: args.thread.providerId,
    preferredPermissionMode: DEFAULT_PERMISSION_MODE,
  });
}

export function resolveThreadExecutionPermissionMode(
  registry: ProviderRegistryService,
  args: ResolveThreadExecutionPermissionModeArgs,
): PermissionMode {
  if (args.requestedPermissionMode) {
    return args.requestedPermissionMode;
  }

  if (args.lastExecutionPermissionMode) {
    return normalizeRecordedPermissionMode(args.lastExecutionPermissionMode);
  }

  if (
    isManagedChildThread(args) &&
    args.parentThreadExecutionPermissionMode !== undefined
  ) {
    return resolveSupportedPermissionMode(registry, {
      providerId: args.thread.providerId,
      preferredPermissionMode: normalizeRecordedPermissionMode(
        args.parentThreadExecutionPermissionMode,
      ),
    });
  }

  const defaultPermissionMode = resolveThreadDefaultPermissionMode(registry, {
    thread: args.thread,
  });

  return args.projectExecutionPermissionMode ?? defaultPermissionMode;
}

function normalizeRecordedPermissionMode(
  permissionMode: RecordedPermissionMode,
): PermissionMode {
  switch (permissionMode) {
    case "accept-edits":
    case "auto":
    case "full":
      return permissionMode;
    case "workspace-write":
    case "readonly":
      return "accept-edits";
  }
}
