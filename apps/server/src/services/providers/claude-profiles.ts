import {
  clearNativeClaudeProfileDefaults,
  getNativeClaudeProfileDefault,
  getNativeClaudeProfilesOwnerPilot,
  getProject,
  getSessionById,
  setNativeClaudeProfileDefault,
  setNativeClaudeProfilesOwnerPilot,
} from "@omnyo/db";
import type {
  ClaudeProfileBinding,
  ClaudeProfileSelection,
} from "@omnyo/domain";
import {
  CLAUDE_PROFILE_USAGE_PROTOCOL_VERSION,
  CLAUDE_PROFILE_DISABLE_PROTOCOL_VERSION,
  type ClaudeProfile,
  type ClaudeProfileManagementRequest,
  type ClaudeProfileManagementResult,
} from "@omnyo/host-daemon-contract";
import type {
  SystemClaudeProfilesRequest,
  SystemClaudeProfilesResult,
} from "@omnyo/server-contract";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { LOCAL_OWNER_USER_ID } from "../../request-context.js";
import { OWNER_AUDIENCE } from "../../ws/audience.js";
import type { WorkSessionDeps } from "../../types.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { resolvePrimaryHostId } from "../hosts/primary-host.js";
import { selectAccountPoolerClaudeProfile } from "../plugins/plugin-agent-contributions.js";
import { resolveBridgeLaunchForProviderId } from "../system/provider-bridge-launch.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";

export const NATIVE_CLAUDE_PROFILE_PROTOCOL = 264;

type ClaudeProfileListHostResult = Extract<
  ClaudeProfileManagementResult,
  { action: "list" }
>;

type ClaudeProfileUsageResult = Extract<
  SystemClaudeProfilesResult,
  { action: "usage" }
>;

const claudeProfileListCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, ClaudeProfileListHostResult>
>();

const claudeProfileUsageCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, ClaudeProfileUsageResult>
>();

const subscribedClaudeProfileCacheDbs = new WeakSet<object>();

function ensureClaudeProfileCacheSubscription(deps: WorkSessionDeps): void {
  if (subscribedClaudeProfileCacheDbs.has(deps.db)) return;
  subscribedClaudeProfileCacheDbs.add(deps.db);
  deps.hub.onChangedMessage((message) => {
    if (
      message.entity === "host" &&
      message.changes.some(
        (change) =>
          change === "host-connected" || change === "host-disconnected",
      )
    ) {
      claudeProfileListCaches
        .get(deps.db)
        ?.invalidateWhere((key) => key === message.id);
      claudeProfileUsageCaches
        .get(deps.db)
        ?.invalidateWhere((key) => key.startsWith(`${message.id} `));
    }
  });
}

function claudeProfileListCache(
  deps: WorkSessionDeps,
): AsyncTtlMemo<string, ClaudeProfileListHostResult> {
  let cache = claudeProfileListCaches.get(deps.db);

  if (!cache) {
    cache = createAsyncTtlMemo<string, ClaudeProfileListHostResult>({
      maxEntries: 128,
      ttlMs: 60_000,
      staleWhileRevalidate: true,
    });
    claudeProfileListCaches.set(deps.db, cache);
    ensureClaudeProfileCacheSubscription(deps);
  }

  return cache;
}

function claudeProfileUsageCache(
  deps: WorkSessionDeps,
): AsyncTtlMemo<string, ClaudeProfileUsageResult> {
  let cache = claudeProfileUsageCaches.get(deps.db);

  if (!cache) {
    cache = createAsyncTtlMemo<string, ClaudeProfileUsageResult>({
      maxEntries: 256,
      ttlMs: (result) => (result.usage.status === "error" ? 0 : 30_000),
    });
    claudeProfileUsageCaches.set(deps.db, cache);
    ensureClaudeProfileCacheSubscription(deps);
  }

  return cache;
}

function invalidateClaudeProfileCachesForHost(
  deps: WorkSessionDeps,
  hostId: string,
  profileId?: string,
): void {
  claudeProfileListCaches
    .get(deps.db)
    ?.invalidateWhere((key) => key === hostId);
  claudeProfileUsageCaches
    .get(deps.db)
    ?.invalidateWhere((key) =>
      profileId === undefined
        ? key.startsWith(`${hostId} `)
        : key === `${hostId} ${profileId}`,
    );
}

function unavailable(): never {
  throw new ApiError(
    409,
    "claude_profiles_unavailable",
    "Native Claude profiles are unavailable on this machine.",
  );
}

type HostSupportStatus = "supported" | "host-disconnected" | "unsupported";

function hostSupportStatus(
  deps: WorkSessionDeps,
  hostId: string,
  minimumProtocol = NATIVE_CLAUDE_PROFILE_PROTOCOL,
): HostSupportStatus {
  if (
    !deps.config.nativeClaudeProfilesOwnerPilotAvailable ||
    hostId !== resolvePrimaryHostId(deps)
  )
    return "unsupported";
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  const session =
    sessionId === null ? null : getSessionById(deps.db, { sessionId });

  if (session === null || session.status !== "active")
    return "host-disconnected";

  return deps.hub.getDaemonPlatformForHost(hostId) === "darwin" &&
    session.protocolVersion >= minimumProtocol
    ? "supported"
    : "unsupported";
}

function supportedHost(
  deps: WorkSessionDeps,
  hostId: string,
  minimumProtocol = NATIVE_CLAUDE_PROFILE_PROTOCOL,
): boolean {
  return hostSupportStatus(deps, hostId, minimumProtocol) === "supported";
}

function requireProfileHost(deps: WorkSessionDeps, hostId: string): void {
  if (
    !getNativeClaudeProfilesOwnerPilot(deps.db) ||
    !supportedHost(deps, hostId)
  )
    unavailable();
}

function requireProject(
  deps: WorkSessionDeps,
  projectId: string | undefined,
): void {
  if (projectId === undefined) return;
  const project = getProject(deps.db, projectId);

  if (project === null || project.deletedAt !== null)
    throw new ApiError(404, "project_not_found", "Project not found");
}

function defaultSelections(
  deps: WorkSessionDeps,
  hostId: string,
  projectId: string | undefined,
): Array<ClaudeProfileSelection | null> {
  return [
    projectId === undefined
      ? null
      : getNativeClaudeProfileDefault(deps.db, { hostId, projectId }),
    getNativeClaudeProfileDefault(deps.db, { hostId, projectId: null }),
  ];
}

async function manageHost(
  deps: WorkSessionDeps,
  hostId: string,
  request: ClaudeProfileManagementRequest,
): Promise<ClaudeProfileManagementResult> {
  return callHostOnlineRpc(deps, {
    hostId,
    timeoutMs: 30_000,
    command: { type: "claude-profile/manage", request },
  });
}

async function readProfile(
  deps: WorkSessionDeps,
  hostId: string,
  profileId: string,
): Promise<ClaudeProfile> {
  const result = await manageHost(deps, hostId, {
    action: "status",
    profileId,
  });

  if (result.action !== "status" || result.profile.id !== profileId)
    throw new ApiError(
      502,
      "invalid_host_response",
      "The machine returned an unexpected profile response.",
    );

  return result.profile;
}

function requireEnabledProfile(profile: ClaudeProfile): void {
  if (profile.disabledAt !== undefined)
    throw new ApiError(
      409,
      "claude_profile_disabled",
      "This Claude account is disabled. Choose another account for a new chat.",
    );
}

function requireReadyProfile(profile: ClaudeProfile): void {
  requireEnabledProfile(profile);
  const { status } = profile;

  if (status === "removed")
    throw new ApiError(
      409,
      "claude_profile_removed",
      "This Claude account was removed.",
    );

  if (status === "check-timed-out")
    throw new ApiError(
      503,
      "claude_profile_check_timed_out",
      "Claude took too long to check this account. Try again.",
    );

  if (status !== "ready")
    throw new ApiError(
      409,
      "claude_profile_sign_in_required",
      status === "wrong-account"
        ? "Sign in to the account assigned to this Claude profile."
        : "Sign in to this Claude profile before starting the chat.",
    );
}

export async function manageClaudeProfiles(
  deps: WorkSessionDeps,
  request: SystemClaudeProfilesRequest,
): Promise<SystemClaudeProfilesResult> {
  if (request.action === "pilotSet") {
    if (!deps.config.nativeClaudeProfilesOwnerPilotAvailable) unavailable();
    const hostId = resolvePrimaryHostId(deps);

    if (request.enabled && (hostId === null || !supportedHost(deps, hostId)))
      unavailable();
    setNativeClaudeProfilesOwnerPilot(deps.db, request.enabled);
    claudeProfileListCaches.get(deps.db)?.clear();
    claudeProfileUsageCaches.get(deps.db)?.clear();
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);

    return { action: "pilotSet", enabled: request.enabled };
  }

  if (request.action === "list") {
    requireProject(deps, request.projectId);

    const support = getNativeClaudeProfilesOwnerPilot(deps.db)
      ? hostSupportStatus(deps, request.hostId)
      : "unsupported";

    if (support !== "supported")
      return {
        action: "list",
        supported: false,
        profiles: [],
        defaultSelection: { kind: "unprofiled" },
        ...(support === "host-disconnected"
          ? { unavailableReason: "host-disconnected" as const }
          : {}),
      };

    const result = await claudeProfileListCache(deps).run(
      request.hostId,
      async () => {
        const listed = await manageHost(deps, request.hostId, {
          action: "list",
        });

        if (listed.action !== "list")
          throw new ApiError(
            502,
            "invalid_host_response",
            "The machine returned an unexpected profile response.",
          );

        return listed;
      },
    );

    const selection = result.supported
      ? defaultSelections(deps, request.hostId, request.projectId).find(
          (option) =>
            option?.kind === "unprofiled" ||
            (option?.kind === "profile" &&
              result.profiles.some(
                ({ id, disabledAt }) =>
                  id === option.profileId && disabledAt === undefined,
              )),
        )
      : null;

    return {
      ...result,
      defaultSelection: selection ?? { kind: "unprofiled" },
    };
  }

  requireProfileHost(deps, request.hostId);

  if (
    request.action === "disable" &&
    !supportedHost(
      deps,
      request.hostId,
      CLAUDE_PROFILE_DISABLE_PROTOCOL_VERSION,
    )
  )
    throw new ApiError(
      409,
      "claude_profile_disable_unavailable",
      "Update this machine before disabling a Claude account.",
    );

  if (request.action === "usage") {
    const { hostId, profileId } = request;

    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

    const session =
      sessionId === null ? null : getSessionById(deps.db, { sessionId });

    const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, "claude-code");

    if (
      session === null ||
      session.protocolVersion < CLAUDE_PROFILE_USAGE_PROTOCOL_VERSION ||
      bridgeLaunch === null
    )
      unavailable();

    return claudeProfileUsageCache(deps).run(
      `${hostId} ${profileId}`,
      async () => {
        requireEnabledProfile(await readProfile(deps, hostId, profileId));

        const result = await callHostOnlineRpc(deps, {
          hostId,
          timeoutMs: 30_000,
          command: {
            type: "provider.usage",
            providerId: "claude-code",
            bridgeLaunch,
            claudeProfileBinding: { profileId },
          },
        });

        if (!result.supported || result.profileScoped !== true) unavailable();

        return { action: "usage", usage: result.usage };
      },
    );
  }

  if (request.action === "defaultsSet") {
    requireProject(deps, request.projectId);

    if (request.selection.kind === "profile")
      requireReadyProfile(
        await readProfile(deps, request.hostId, request.selection.profileId),
      );
    setNativeClaudeProfileDefault(deps.db, {
      hostId: request.hostId,
      projectId: request.projectId ?? null,
      selection: request.selection,
    });

    return { action: "defaultsSet", defaultSelection: request.selection };
  }

  const { hostId, ...hostRequest } = request;
  let result: ClaudeProfileManagementResult;

  try {
    result = await manageHost(deps, hostId, hostRequest);
  } finally {
    if (hostRequest.action === "disable") {
      invalidateClaudeProfileCachesForHost(deps, hostId, hostRequest.profileId);
      deps.lifecycleDedupers.providerModelCatalogs.forgetClaudeProfile(
        deps,
        hostId,
        hostRequest.profileId,
      );
    }
  }

  if (result.action === "list" || result.action !== hostRequest.action)
    throw new ApiError(
      502,
      "invalid_host_response",
      "The machine returned an unexpected profile response.",
    );

  const affectedProfileId =
    "profileId" in hostRequest ? hostRequest.profileId : undefined;

  if (hostRequest.action !== "disable")
    invalidateClaudeProfileCachesForHost(deps, hostId, affectedProfileId);

  if (
    affectedProfileId !== undefined &&
    (hostRequest.action === "remove" ||
      hostRequest.action === "loginStart" ||
      hostRequest.action === "loginGet" ||
      hostRequest.action === "loginCancel")
  ) {
    deps.lifecycleDedupers.providerModelCatalogs.forgetClaudeProfile(
      deps,
      hostId,
      affectedProfileId,
    );
  }

  if (
    (hostRequest.action === "remove" || hostRequest.action === "disable") &&
    (result.action === "remove" || result.action === "disable")
  ) {
    if (hostRequest.profileId !== result.profileId)
      throw new ApiError(
        502,
        "invalid_host_response",
        "The machine returned an unexpected profile response.",
      );

    clearNativeClaudeProfileDefaults(deps.db, {
      hostId,
      profileId: result.profileId,
    });
    deps.hub.notifySystem(["config-changed"], OWNER_AUDIENCE);
  }

  if (
    hostRequest.action === "add" &&
    hostRequest.adoptExisting === true &&
    result.action === "add" &&
    result.profile.status === "ready" &&
    getNativeClaudeProfileDefault(deps.db, { hostId, projectId: null }) === null
  )
    setNativeClaudeProfileDefault(deps.db, {
      hostId,
      projectId: null,
      selection: { kind: "profile", profileId: result.profile.id },
    });

  return result;
}

const routingResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("selected"), profileId: z.uuid() }),
  z.object({ kind: z.literal("exhausted") }),
  z.object({ kind: z.literal("usage-unavailable") }),
]);

export async function resolveNewThreadClaudeProfile(
  deps: WorkSessionDeps,
  args: {
    providerId: string;
    hostId: string | null;
    projectId: string;
    selection: ClaudeProfileSelection | undefined;
    callerUserId: string;
  },
): Promise<ClaudeProfileBinding | null> {
  if (args.providerId !== "claude-code") {
    if (args.selection?.kind === "profile")
      throw new ApiError(
        400,
        "invalid_request",
        "A native Claude profile requires the Claude Code provider.",
      );

    return null;
  }

  if (
    args.selection === undefined &&
    (!deps.config.nativeClaudeProfilesOwnerPilotAvailable ||
      !getNativeClaudeProfilesOwnerPilot(deps.db))
  )
    return null;

  if (args.hostId === null) {
    if (args.selection?.kind === "profile") unavailable();

    return null;
  }

  if (args.selection?.kind === "unprofiled") return null;

  if (args.callerUserId !== LOCAL_OWNER_USER_ID)
    throw new ApiError(
      403,
      "forbidden",
      "Native Claude profiles are available only to the owner.",
    );

  if (args.selection?.kind === "profile") {
    requireProfileHost(deps, args.hostId);
    const { profileId } = args.selection;
    requireReadyProfile(await readProfile(deps, args.hostId, profileId));

    return { profileId, hostId: args.hostId };
  }

  if (!supportedHost(deps, args.hostId)) return null;
  const defaults = defaultSelections(deps, args.hostId, args.projectId);

  if (defaults.find((selection) => selection !== null)?.kind === "unprofiled")
    return null;

  const inventory = await manageHost(deps, args.hostId, { action: "list" });

  if (inventory.action !== "list") unavailable();

  if (!inventory.supported) return null;

  const enrolled = inventory.profiles.filter(
    ({ status }) => status !== "removed",
  );

  if (enrolled.length === 0) return null;

  const ready = enrolled.filter(
    ({ status, disabledAt }) => status === "ready" && disabledAt === undefined,
  );

  if (ready.length === 0)
    throw new ApiError(
      409,
      "claude_profile_sign_in_required",
      "Sign in to a Claude account in Account Pooler.",
    );

  const profileIds = ready.map(({ id }) => id);

  const preferred = defaults.find(
    (selection) =>
      selection?.kind === "profile" && profileIds.includes(selection.profileId),
  );

  const outcome = await selectAccountPoolerClaudeProfile(
    args.hostId,
    preferred?.kind === "profile"
      ? [
          preferred.profileId,
          ...profileIds.filter((id) => id !== preferred.profileId),
        ]
      : profileIds,
    { userId: args.callerUserId, role: "owner" },
  );

  if (outcome === null || !outcome.ok)
    throw new ApiError(
      503,
      "claude_profile_routing_unavailable",
      "Account Pooler could not route this Claude chat.",
    );

  const result = routingResult.safeParse(outcome.result);

  if (!result.success) unavailable();

  if (result.data.kind === "exhausted")
    throw new ApiError(
      429,
      "claude_profiles_exhausted",
      "The Claude accounts in Account Pooler have reached their usage limits.",
    );

  if (result.data.kind === "usage-unavailable")
    throw new ApiError(
      503,
      "claude_profile_usage_unavailable",
      "Account Pooler could not read Claude usage. Try again.",
    );

  const { profileId } = result.data;

  if (!profileIds.includes(profileId)) unavailable();

  return { profileId, hostId: args.hostId };
}

export async function requireThreadClaudeProfile(
  deps: WorkSessionDeps,
  args: {
    binding: ClaudeProfileBinding | null;
    hostId: string;
    providerId: string;
  },
): Promise<void> {
  if (args.binding === null) return;

  if (args.providerId !== "claude-code" || args.binding.hostId !== args.hostId)
    throw new ApiError(
      409,
      "claude_profile_host_changed",
      "This chat must run on the machine assigned to its Claude profile.",
    );
  requireProfileHost(deps, args.hostId);
  requireEnabledProfile(
    await readProfile(deps, args.hostId, args.binding.profileId),
  );
}
