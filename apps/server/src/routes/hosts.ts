import { z } from "zod";
import { joinHostPathSegments } from "../services/lib/host-path.js";
import {
  serverAccess,
  directAccessStatus,
  convertToDirect,
} from "../services/machines/server-access.js";
import {
  getLatestSessionForHost,
  getInstalledPlugin,
  getPluginSettingsValues,
  getNonDestroyedHost,
  getPublicProjectByLocalPathSource,
  listPublicHosts,
  setHostExecutionEnabled,
  updateHost,
} from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type HostDaemonOnlineRpcResult,
} from "@omnyo/host-daemon-contract";
import { captureProcessError } from "@omnyo/process-utils/error-reporting";
import type { AppDeps, ServerAppDeps } from "../types.js";
import {
  getProviderInstallations,
  serializeProviderInstallation,
} from "../services/system/provider-installations.js";
import { resolveBridgeLaunchForProviderId } from "../services/system/provider-bridge-launch.js";
import {
  assertNoBlockingThreadsForProviderAction,
  listActiveThreadsForHostProvider,
  providerCliUpdateResponse,
  pendingProviderCliUpdateRequest,
  reserveProviderInstallLock,
} from "../services/system/provider-cli-update.js";
import {
  withProviderCliStartupFailures,
  hasProviderCliStartupFailure,
  setProviderCliStartupFailure,
  startupFailureMessage,
  reconcileProviderCliStartupFailures,
} from "../services/system/provider-cli-startup-state.js";
import { reserveHostUpdateDrain } from "../services/system/server-update-drain.js";
import { requestQueuedMessageDispatch } from "../services/threads/queued-message-dispatch.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import { withMachineAccess } from "../services/hosts/machine-access.js";
import { getRequestCallerSurface } from "../caller-surface.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import { resolveSystemProviderModels } from "../services/system/execution-options.js";
import { invalidateProviderStatesCache } from "../services/system/provider-states.js";
import { ApiError } from "../errors.js";
import { audienceForHost } from "../ws/audience.js";
import {
  assertHostAllowedForCaller,
  assertNotMachineGate,
  assertNotThreadCaller,
  canManageMachines,
  getRequestAuthSource,
  getRequestPrincipal,
  isMachineCredentialRequest,
  requireOwnerRole,
  type GateAuthHeaderReader,
  type RequestPrincipal,
} from "../request-context.js";
import {
  listPublicHostsWithStatus,
  requireNonDestroyedHostWithStatus,
  requirePublicStandardProject,
} from "../services/lib/entity-lookup.js";
import {
  assertUsableHostId,
  isServerMachineHost,
  resolvePrimaryHostId,
} from "../services/hosts/primary-host.js";
import { issueHostEnrollKey } from "../services/hosts/host-enrollment.js";
import { setHostAvailability } from "../services/hosts/availability.js";
import {
  setHostSharing,
  withHostSharing,
  withHostsSharing,
} from "../services/hosts/host-sharing.js";
import {
  callHostOnlineRpc,
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../services/hosts/online-rpc.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../services/lib/async-ttl-memo.js";
import {
  countBlockingActiveThreadsForMacosRepair,
  dismissCaughtMacosPermission,
  isMacosLaunchAgentRepairPending,
  reconcileCaughtMacosPermissions,
  requestMacosLaunchAgentRepair,
} from "../services/hosts/macos-permission-catcher.js";
import {
  handleHostRemoved,
  settleRemovedHostWork,
} from "../internal/session-owner-side-effects.js";
import {
  submitMachine,
  requestMachineRemoval,
  startMachineResume,
  startMachineSuspension,
  startMachineReconciliation,
  retryMachineCleanup,
  sweepProviderMachine,
} from "../services/machines/provider-orchestration.js";
import { getMachineEnrollmentService } from "../services/machines/machine-services.js";
import { manualHostCommand } from "../services/machines/manual-provider.js";
import { prepareReconnect } from "../services/machines/reconnect.js";
import { emitPluginHostDeleted } from "../services/plugins/plugin-thread-events.js";
import { resolveOnboardingAcpDetection } from "../services/system/onboarding-provider-detection.js";

const DISCOVERED_REPOS_MAX_DEPTH = 5;

const DISCOVERED_REPOS_SINCE_DAYS = 30;

const DISCOVERED_REPOS_LIMIT = 10;

const PROVIDER_CLI_INSTALL_TIMEOUT_MS = 15 * 60 * 1000;

const FOLDER_PICKER_TIMEOUT_MS = 10 * 60 * 1000;

const SPOTLIGHT_ADMIN_ACTION_TIMEOUT_MS = 5 * 60 * 1000;

const MACOS_PERMISSIONS_CACHE_TTL_MS = 5 * 60_000;

const macosPermissionsCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, HostDaemonOnlineRpcResult<"host.macos_permissions">>
>();

function getMacosPermissionsCache(
  deps: Pick<ServerAppDeps, "db" | "hub">,
): AsyncTtlMemo<string, HostDaemonOnlineRpcResult<"host.macos_permissions">> {
  let cache = macosPermissionsCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<
      string,
      HostDaemonOnlineRpcResult<"host.macos_permissions">
    >({
      ttlMs: MACOS_PERMISSIONS_CACHE_TTL_MS,
      maxEntries: 128,
      staleWhileRevalidate: true,
    });
    macosPermissionsCaches.set(deps.db, cache);

    if (typeof deps.hub.onChangedMessage === "function") {
      deps.hub.onChangedMessage((message) => {
        if (message.entity !== "host") {
          return;
        }

        if (message.changes.includes("host-connected")) {
          cache!.invalidateWhere((key) => key === message.id);
        } else if (message.changes.includes("host-disconnected")) {
          cache!.markStaleWhere((key) => key === message.id);
        }
      });
    }
  }

  return cache;
}

function invalidateMacosPermissionsCache(
  deps: Pick<ServerAppDeps, "db" | "hub">,
  hostId: string,
): void {
  macosPermissionsCaches.get(deps.db)?.invalidateWhere((key) => key === hostId);
}

function providerCliInstallEventsToNdjson(events: readonly unknown[]): string {
  return events.map((event) => `${JSON.stringify(event)}\n`).join("");
}

function requireMutableHost(
  deps: AppDeps,
  hostId: string,
  ownerUserId?: string,
) {
  const host = getNonDestroyedHost(deps.db, hostId);

  if (
    !host ||
    (ownerUserId !== undefined && host.ownerUserId !== ownerUserId)
  ) {
    throw new ApiError(404, "host_not_found", "Host not found");
  }

  return host;
}

function machineManagementScope(
  principal: RequestPrincipal,
): string | undefined {
  return canManageMachines(principal) ? undefined : principal.userId;
}

function assertHostManagementAllowed(context: GateAuthHeaderReader): void {
  assertNotMachineGate(context, "manage hosts");
}

function assertNotServerMachine(deps: AppDeps, hostId: string): void {
  if (isServerMachineHost(deps, hostId)) {
    throw new ApiError(
      400,
      "server_host_lifecycle_refused",
      "The server machine can't be suspended or resumed. Move the server to another machine first.",
    );
  }
}

async function revokeConnectMachineCredential(
  deps: AppDeps,
  plugins: PluginService,
  machineId: string,
): Promise<void> {
  try {
    const connectPlugin = plugins
      .list()
      .find((plugin) => plugin.source === "builtin:connect");

    if (!connectPlugin) throw new Error("connect plugin is not installed");
    const handler = plugins.getRpcHandler(connectPlugin.id, "revokeMachine");

    if (handler.outcome !== "found") {
      throw new Error(`connect plugin revoke handler is ${handler.outcome}`);
    }

    const result = await plugins.invokeRpcHandler(
      handler.owner,
      "revokeMachine",
      handler.value,
      { machineId },
      { kind: "client" },
      null,
      null,
    );

    if (!result.ok) throw new Error(result.error.message);
  } catch (error) {
    deps.logger.error(
      { err: error, machineId },
      "Host was removed locally, but its Omnyo connect machine credential could not be revoked. Revoke this machine manually from the Omnyo connect dashboard.",
    );
  }
}

const nativeAntigravity = z.object({
  pluginId: z.literal("omnyo--provider-acp-next"),
  providerOptions: z.object({
    acpDialect: z.literal("antigravity"),
    acpLaunchSpec: z.object({
      command: z.literal("agy"),
      args: z.tuple([z.literal("acp")]),
      env: z.strictObject({}),
    }),
  }),
});

export function registerHostRoutes(
  app: Hono,
  deps: ServerAppDeps,
  plugins: PluginService,
): void {
  const { del, get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.hosts;
  post(routes.convertToDirect, async (context) => {
    requireOwnerRole(context, "convert a host to direct access");
    assertNotMachineGate(context, "manage hosts", {
      forbidAuthorization: true,
    });

    return context.json(await convertToDirect(deps, context.req.param("id")));
  });

  post(routes.create, async (context, payload) => {
    assertHostManagementAllowed(context);
    const principal = getRequestPrincipal(context);

    if (
      !canManageMachines(principal) &&
      payload.machineProviderId !== "manual"
    ) {
      throw new ApiError(
        403,
        "owner_required",
        "Only a workspace owner or admin can create cloud machines",
      );
    }

    return context.json(
      await submitMachine(deps, { ...payload, ownerUserId: principal.userId }),
      201,
    );
  });

  post(routes.createJoinCode, async (context) => {
    assertHostManagementAllowed(context);
    const principal = getRequestPrincipal(context);

    const issued = await issueHostEnrollKey(deps, {
      enrollSource: "public-multi-machine",
      ownerUserId: principal.userId,
    });

    return context.json(
      {
        joinCode: issued.enrollKey.key,
        hostId: issued.hostId,
        expiresAt: issued.enrollKey.expiresAt,
      },
      201,
    );
  });

  get(routes.list, (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    return context.json(
      withHostsSharing(
        deps,
        listPublicHostsWithStatus(deps, {
          includeCreating: query.includeCreating === "true",
          ownerUserId,
          type: query.type,
        }),
      ),
    );
  });

  get(routes.health, (context) => {
    const { userId } = requireOwnerRole(context, "view machine health");
    assertNotMachineGate(context, "view machine health");
    assertNotThreadCaller(context, "view machine health");
    context.header("Cache-Control", "no-store");

    return context.json({
      hosts: listPublicHosts(deps.db, {
        ownerUserId: userId,
        includeCreating: true,
      }).map(({ id }) => {
        const sessionId = deps.hub.getDaemonSessionIdForHost(id);

        return deps.hub.machineHealth.read(
          id,
          sessionId ? deps.hub.getDaemonLastHeardAt(sessionId) : null,
        );
      }),
    });
  });

  get(routes.get, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    const host = requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId);
    const session = getLatestSessionForHost(deps.db, { hostId });

    return context.json({
      ...withHostSharing(deps, host),
      connectMachineId: requireMutableHost(deps, hostId, ownerUserId)
        .connectMachineId,
      directAccess: isMachineCredentialRequest(context, {
        forbidAuthorization: true,
      })
        ? {
            status: "unavailable" as const,
            code: "machine_host_management_forbidden",
            message:
              "Machine credentials cannot inspect direct access ownership",
          }
        : await directAccessStatus(deps, hostId),
      threadStorageRootPath:
        session === null
          ? null
          : joinHostPathSegments(session.dataDir, "thread-storage"),
    });
  });

  get(routes.enrollmentCommand, async (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    requireMutableHost(deps, context.req.param("id"), ownerUserId);

    return context.json(
      await manualHostCommand(
        getMachineEnrollmentService(deps),
        context.req.param("id"),
      ),
    );
  });

  post(routes.reconnect, async (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId, ownerUserId);

    if (resolvePrimaryHostId(deps) === hostId || host.phase !== "active")
      throw new ApiError(
        409,
        "machine_reconnect_unavailable",
        "Only active machines other than the server's own can be reconnected",
      );

    if (deps.hub.hasDaemonForHost(hostId))
      throw new ApiError(
        409,
        "machine_reconnect_not_needed",
        "Machine is connected and doesn't need reconnecting",
      );

    return context.json(await prepareReconnect(deps, hostId), 201);
  });

  patch(routes.update, (context, payload) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);

    const updated = updateHost(deps.db, deps.hub, hostId, {
      name: payload.name,
    });

    if (!updated) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }

    deps.hub.notifyHost(
      hostId,
      ["host-connected"],
      audienceForHost(deps.db, hostId),
    );

    return context.json(
      withHostSharing(
        deps,
        requireNonDestroyedHostWithStatus(deps, updated.id, ownerUserId),
      ),
    );
  });

  patch(routes.updatePermissionCeiling, (context, payload) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);

    const updated = updateHost(deps.db, deps.hub, hostId, {
      maxPermissionMode: payload.maxPermissionMode,
    });

    if (!updated) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }

    deps.hub.notifyHost(
      hostId,
      ["host-connected"],
      audienceForHost(deps.db, hostId),
    );

    return context.json(
      withHostSharing(
        deps,
        requireNonDestroyedHostWithStatus(deps, updated.id, ownerUserId),
      ),
    );
  });

  patch(routes.updateAvailability, (context, payload) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);
    setHostAvailability(deps, { availability: payload.availability, hostId });

    return context.json(
      withHostSharing(
        deps,
        requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId),
      ),
    );
  });

  patch(routes.updateExecution, (context, payload) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);

    const updated = setHostExecutionEnabled(
      deps.db,
      deps.hub,
      hostId,
      payload.executionEnabled,
    );

    if (!updated) {
      throw new ApiError(404, "host_not_found", "Host not found");
    }

    deps.hub.notifyHost(
      hostId,
      ["host-connected"],
      audienceForHost(deps.db, hostId),
    );

    return context.json(
      withHostSharing(
        deps,
        requireNonDestroyedHostWithStatus(deps, updated.id, ownerUserId),
      ),
    );
  });

  patch(routes.updateSharing, (context, payload) => {
    assertHostManagementAllowed(context);
    const principal = getRequestPrincipal(context);
    const ownerUserId = machineManagementScope(principal);
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId, ownerUserId);

    if (host.type !== "persistent") {
      throw new ApiError(
        409,
        "host_sharing_unavailable",
        "Only your own machines can be shared with teammates",
      );
    }

    setHostSharing(deps, {
      hostId,
      hostOwnerUserId: host.ownerUserId,
      audience: payload.audience,
      allowedUserIds: payload.allowedUserIds,
      principal,
    });

    deps.hub.notifyHost(
      hostId,
      ["host-connected"],
      audienceForHost(deps.db, hostId),
    );

    return context.json(
      withHostSharing(
        deps,
        requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId),
      ),
    );
  });

  post(routes.retryUpdate, (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId, ownerUserId);

    if (host.lastRejectedProtocolVersion === null) {
      throw new ApiError(
        409,
        "host_update_not_needed",
        "The machine is not waiting for a protocol update",
      );
    }

    if (host.lastRejectedProtocolVersion >= HOST_DAEMON_PROTOCOL_VERSION) {
      throw new ApiError(
        409,
        "host_cannot_self_update",
        "The machine daemon is not older than this server",
      );
    }

    deps.hub.requestHostProtocolUpdateRetry(hostId);

    return context.json({ ok: true as const });
  });

  post(routes.reconcile, (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);
    startMachineReconciliation(deps, hostId);

    return context.json(
      requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId),
      202,
    );
  });

  post(routes.suspend, (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);
    assertNotServerMachine(deps, hostId);
    startMachineSuspension(deps, hostId);

    return context.json(
      requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId),
      202,
    );
  });

  post(routes.resume, (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);
    assertNotServerMachine(deps, hostId);
    startMachineResume(deps, hostId);

    return context.json(
      requireNonDestroyedHostWithStatus(deps, hostId, ownerUserId),
      202,
    );
  });

  post(routes.retryCleanup, async (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, ownerUserId);
    await retryMachineCleanup(deps, hostId);

    return context.json({ ok: true as const });
  });

  del(routes.delete, async (context) => {
    assertHostManagementAllowed(context);
    const ownerUserId = machineManagementScope(getRequestPrincipal(context));
    const hostId = context.req.param("id");
    const host = requireMutableHost(deps, hostId, ownerUserId);

    if (resolvePrimaryHostId(deps) === hostId) {
      throw new ApiError(
        400,
        "primary_host_removal_refused",
        "The primary host cannot be removed",
      );
    }

    if (host.machineProviderId !== null) {
      requestMachineRemoval(deps, hostId);
      settleRemovedHostWork(deps, { hostId });
      await sweepProviderMachine(deps, hostId);

      return context.json({ ok: true });
    }

    await serverAccess.release(deps, { key: hostId, hostId });
    await deps.machineAuth.revokeHostAuthKeys({
      hostId,
    });
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

    if (sessionId) {
      handleHostRemoved(deps, { hostId, sessionId });
    }

    settleRemovedHostWork(deps, { hostId });

    const destroyed = updateHost(deps.db, deps.hub, hostId, {
      destroyedAt: Date.now(),
    });

    deps.lifecycleDedupers.providerModelCatalogs.forgetHost(deps, hostId);

    if (destroyed !== null) emitPluginHostDeleted(destroyed);

    if (host.connectMachineId !== null) {
      await revokeConnectMachineCredential(
        deps,
        plugins,
        host.connectMachineId,
      );
    }

    return context.json({ ok: true });
  });

  get(routes.housekeeping, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      hostId,
      "inspect",
      "inspect host housekeeping",
      "inspect host housekeeping",
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });

        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: { type: "host.housekeeping.status" },
        });

        return context.json(result);
      },
    );
  });

  get(routes.discoveredRepos, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "discover repositories");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.discover_repos",
        maxDepth: DISCOVERED_REPOS_MAX_DEPTH,
        sinceDays: DISCOVERED_REPOS_SINCE_DAYS,
        limit: DISCOVERED_REPOS_LIMIT,
      },
    });

    return context.json({
      repos: result.repos.map((repo) => ({
        ...repo,
        projectId:
          getPublicProjectByLocalPathSource(
            deps.db,
            {
              type: "local_path",
              hostId,
              path: repo.path,
            },
            ownerUserId,
          )?.id ?? null,
      })),
      truncated: result.truncated,
    });
  });

  get(routes.directory, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "browse directories");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.browse_directory",
        ...(query.path ? { path: query.path } : {}),
      },
    });

    return context.json(result);
  });

  get(routes.cloneDefaultPath, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "resolve clone paths");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const project = requirePublicStandardProject(
      deps.db,
      query.projectId,
      ownerUserId,
    );

    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "project.clone_default_path",
        projectSlug: project.name,
      },
    });

    return context.json(result);
  });

  post(routes.pathsExist, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "check host paths");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.paths_exist",
        paths: payload.paths,
      },
    });

    return context.json(result);
  });

  get(routes.rtkStatus, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      hostId,
      "inspect",
      "inspect host tools",
      "inspect host tools",
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });

        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: { type: "host.rtk_status" },
        });

        return context.json(result);
      },
    );
  });

  post(routes.rtkInstall, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "install host tools");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: 180_000,
      command: {
        type: "host.rtk_install",
        ...(payload.configureHooks !== undefined
          ? { configureHooks: payload.configureHooks }
          : {}),
      },
    }).catch((error: unknown) => {
      captureProcessError(error, {
        level: "error",
        stage: "onboarding",
        diagnostic: {
          operation: "onboarding",
          stage: "execute",
          outcome: "terminal",
          failureClass: "upstream-unavailable",
        },
      });
      throw error;
    });

    if (!result.installed) {
      captureProcessError(
        new Error(result.error ?? "RTK installation failed"),
        {
          level: "error",
          stage: "onboarding",
          diagnostic: {
            operation: "onboarding",
            stage: "execute",
            outcome: "terminal",
            failureClass: "internal",
          },
        },
      );
    }

    return context.json(result);
  });

  get(routes.macosPermissions, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "inspect macOS permissions");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const refresh = context.req.query("refresh") === "true";

    const result = await getMacosPermissionsCache(deps).run(
      hostId,
      () =>
        callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: { type: "host.macos_permissions" },
        }),
      refresh,
    );

    // INVARIANT: Only the idle repair path can verify whether a queued restart is still needed.
    const caughtIssues = reconcileCaughtMacosPermissions(
      deps.db,
      hostId,
      result,
    );

    const pendingWhenIdle = isMacosLaunchAgentRepairPending(deps.db, hostId);

    const activeThreadCount = countBlockingActiveThreadsForMacosRepair(
      deps,
      hostId,
    );

    return context.json({
      ...result,
      overall: caughtIssues.length > 0 ? "needsAttention" : result.overall,
      caughtIssues,
      launchAgentRepair: {
        pendingWhenIdle,
        activeThreadCount,
      },
    });
  });

  post(routes.repairMacosLaunchAgent, async (context, payload) => {
    requireOwnerRole(context, "repair the macOS background service");
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await requestMacosLaunchAgentRepair(
      deps,
      hostId,
      payload.mode,
    );

    invalidateMacosPermissionsCache(deps, hostId);

    if (result === null) {
      throw new ApiError(
        409,
        "app_update_in_progress",
        "The server is updating or restarting. Try the repair when it reconnects.",
      );
    }

    return context.json(result);
  });

  post(routes.openMacosPrivacySettings, async (context, payload) => {
    requireOwnerRole(context, "open macOS System Settings");
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId, ownerUserId });

    if (payload.permission === "workerSetup") {
      const host = requireMutableHost(deps, hostId, ownerUserId);

      if (
        resolvePrimaryHostId(deps) === hostId ||
        host.machineProviderId !== "manual" ||
        host.phase !== "active"
      )
        throw new ApiError(
          400,
          "macos_worker_setup_unavailable",
          "Choose an active, manually paired Mac.",
        );
    }

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.macos_permissions.open_settings",
        permission: payload.permission,
      },
    });

    return context.json(result);
  });

  post(routes.dismissMacosPermissionIssue, async (context, payload) => {
    requireOwnerRole(context, "dismiss macOS permission alert");
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(
      context,
      hostId,
      "dismiss macOS permission alerts",
    );
    assertUsableHostId(deps, { hostId, ownerUserId });

    const dismissed = dismissCaughtMacosPermission(deps, {
      hostId,
      permission: payload.permission,
    });

    invalidateMacosPermissionsCache(deps, hostId);

    return context.json({ dismissed });
  });

  get(routes.macosSpotlight, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "inspect macOS Spotlight");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostRetryableOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.macos_spotlight",
        ...(query?.onboarding === "true" ? { onboarding: true as const } : {}),
      },
    });

    return context.json(result);
  });

  post(routes.applyMacosSpotlight, async (context, payload) => {
    requireOwnerRole(context, "configure macOS Spotlight exclusions");
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: SPOTLIGHT_ADMIN_ACTION_TIMEOUT_MS,
      command: {
        type: "host.macos_spotlight.apply",
        paths: payload.paths ?? null,
        enableIndexing: payload.enableIndexing,
        rebuildIndex: payload.rebuildIndex,
      },
    });

    return context.json(result);
  });

  post(routes.restoreMacosSpotlight, async (context, payload) => {
    requireOwnerRole(context, "restore macOS Spotlight backup");
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: SPOTLIGHT_ADMIN_ACTION_TIMEOUT_MS,
      command: {
        type: "host.macos_spotlight.restore",
        backupPath: payload.backupPath ?? null,
      },
    });

    return context.json(result);
  });

  post(routes.openMacosSpotlightSettings, async (context) => {
    requireOwnerRole(context, "open macOS Spotlight Settings");
    assertHostManagementAllowed(context);
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "host.macos_spotlight.open_settings" },
    });

    return context.json(result);
  });

  post(routes.pickFolder, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(
      context,
      hostId,
      "open the native folder picker",
    );
    assertUsableHostId(deps, { hostId, ownerUserId });

    if (payload.clientHostId !== hostId) {
      throw new ApiError(
        409,
        "native_picker_unavailable",
        "Native folder picker is only available when the browser helper and work host are on the same machine",
      );
    }

    const result = await callHostOnlineRpcForWork(deps, {
      hostId,
      timeoutMs: FOLDER_PICKER_TIMEOUT_MS,
      command: {
        type: "host.pick_folder",
      },
    });

    return context.json(result);
  });

  get(routes.providerCliStatus, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      hostId,
      "inspect",
      "inspect provider CLIs",
      "inspect provider CLIs",
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });
        const failed = hasProviderCliStartupFailure(deps.db, hostId);

        const result = await getProviderInstallations(deps, {
          hostId,
          strict: failed,
        }).catch((error: unknown) => {
          if (failed)
            throw new ApiError(
              502,
              "provider_cli_startup_failed",
              startupFailureMessage(error),
            );
          throw error;
        });

        if (failed && pendingProviderCliUpdateRequest(deps, hostId) === null)
          reconcileProviderCliStartupFailures(deps.db, hostId, result);

        return context.json(
          withProviderCliStartupFailures(deps.db, hostId, result),
        );
      },
    );
  });

  get(routes.detectProviderClis, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      hostId,
      "inspect",
      "detect provider CLIs",
      "detect provider CLIs",
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });

        const configuration = resolveOnboardingAcpDetection(
          (["omnyo--provider-acp-next"] as const).flatMap((id) => {
            const plugin = getInstalledPlugin(deps.db, id);

            return plugin === undefined
              ? []
              : [
                  {
                    id,
                    enabled: plugin.enabled,
                    customAgents: getPluginSettingsValues(deps.db, id)
                      .customAgents,
                  },
                ];
          }),
        );

        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.detect_provider_clis",
            customAgents: configuration.customAgents,
          },
        });

        return context.json({
          ...result,
          acpPluginId: configuration.acpPluginId,
        });
      },
    );
  });

  const loginAttempts = new Map<
    string,
    { sessionId: string; attemptId: string; expiresAt: number }
  >();

  post(routes.antigravityLogin, async (context, request) => {
    context.header("Cache-Control", "no-store");
    const { userId } = requireOwnerRole(context, "sign in to Antigravity");
    const auth = getRequestAuthSource(context);

    if (
      getRequestCallerSurface(context) !== "app" ||
      (auth !== "local-owner" && auth !== "gate-session")
    ) {
      throw new ApiError(
        403,
        "forbidden",
        "Sign in from the owner's Omnyo app.",
      );
    }

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem)
      throw new ApiError(problem.status, "forbidden_origin", problem.error);

    const hostId = context.req.param("id");
    requireMutableHost(deps, hostId, userId);

    const host = withHostSharing(
      deps,
      requireNonDestroyedHostWithStatus(deps, hostId, userId),
    );

    if (host.sharing?.audience !== "personal") {
      throw new ApiError(
        403,
        "forbidden",
        "Antigravity sign-in requires a personal machine.",
      );
    }

    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

    if (
      !sessionId ||
      !deps.hub.supportsAntigravityLogin(hostId) ||
      !host.executionEnabled ||
      host.availability !== "available" ||
      host.status !== "connected" ||
      host.lifecycle.phase !== "active"
    ) {
      return context.json({ status: "unavailable" });
    }

    const providerId = "acp-antigravity";
    const launch = resolveBridgeLaunchForProviderId(deps, providerId);

    if (!nativeAntigravity.safeParse(launch).success)
      return context.json({ status: "unavailable" });

    // SAFETY: An authorization code is single-use and bound to the issuing worker session.
    const pending = loginAttempts.get(hostId);

    if (
      request.action === "submit" &&
      (pending?.attemptId !== request.attemptId ||
        pending.sessionId !== sessionId ||
        pending.expiresAt <= Date.now())
    )
      return context.json({ status: "expired" });

    if (request.action !== "start" && pending?.attemptId === request.attemptId)
      loginAttempts.delete(hostId);

    const result = await callHostOnlineRpc(deps, {
      hostId,
      expectedSessionId: sessionId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "provider.antigravity_login", request },
    }).catch(() => null);

    if (!result) return context.json({ status: "unavailable" });

    if (result.status === "challenge" && request.action === "start") {
      loginAttempts.set(hostId, {
        sessionId,
        attemptId: request.attemptId,
        expiresAt: Date.now() + 5 * 60_000,
      });
    }

    if (result.status !== "ready") return context.json(result);
    loginAttempts.delete(hostId);

    invalidateProviderStatesCache(deps, { hostId, providerId });
    deps.lifecycleDedupers.providerModelCatalogs.forgetProvider(
      deps,
      hostId,
      providerId,
    );

    // INVARIANT: Only retry transient model reads. Never replay a login request.
    const readModels = () =>
      resolveSystemProviderModels(deps, {
        hostId,
        providerId,
        ownerUserId: userId,
      }).catch(() => null);

    let catalog = await readModels();

    if (
      catalog?.modelLoadError?.code === "timeout" ||
      catalog?.modelLoadError?.code === "failed"
    ) {
      catalog = await readModels();
    }

    return context.json(
      catalog && !catalog.modelLoadError && catalog.models.length > 0
        ? result
        : { status: "unavailable" },
    );
  });

  post(routes.providerCliInstall, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      hostId,
      "write",
      "install provider CLIs",
      `install provider CLI ${payload.provider} (${payload.actionKind})`,
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });
        await deps.providerRegistry.whenProviderRegistered(payload.provider);
        const registration = deps.providerRegistry.get(payload.provider);

        if (
          registration === null ||
          !registration.info.maintenance.installation
        ) {
          throw new ApiError(
            404,
            "provider_installation_unavailable",
            `Provider installation is unavailable for ${payload.provider}`,
          );
        }

        const bridgeLaunch = resolveBridgeLaunchForProviderId(
          deps,
          payload.provider,
        );

        if (bridgeLaunch === null) {
          throw new ApiError(
            409,
            "provider_bridge_unavailable",
            `Provider bridge is unavailable for ${payload.provider}`,
          );
        }

        if (payload.confirmInterruptingThreads) {
          return providerCliUpdateResponse(deps, {
            hostId,
            providerId: payload.provider,
            action: payload.actionKind,
            bridgeLaunch,
            confirmInterruptingThreads: true,
          });
        }

        const isInstallAction = payload.actionKind === "install";

        if (!isInstallAction) {
          assertNoBlockingThreadsForProviderAction(
            deps,
            hostId,
            payload.provider,
            payload.actionKind,
          );
        }

        let releaseAdmission: () => void;

        if (isInstallAction) {
          try {
            releaseAdmission = reserveProviderInstallLock(
              deps.db,
              hostId,
              payload.provider,
            );
          } catch {
            throw new ApiError(
              409,
              "provider_cli_update_in_progress",
              `Another CLI installation is in progress for ${payload.provider} on this machine. Wait for it to finish, then retry.`,
            );
          }
        } else {
          try {
            releaseAdmission = reserveHostUpdateDrain(deps.db, hostId);
          } catch {
            throw new ApiError(
              409,
              "provider_cli_update_in_progress",
              "Another CLI update is in progress on this machine. Wait for it to finish, then retry.",
            );
          }
        }

        const retryDeadline = Date.now() + 15_000;

        let result: HostDaemonOnlineRpcResult<"provider.installation.run">;

        try {
          while (true) {
            try {
              const invoke = () =>
                callHostOnlineRpcForWork(deps, {
                  hostId,
                  timeoutMs: PROVIDER_CLI_INSTALL_TIMEOUT_MS,
                  command: {
                    type: "provider.installation.run",
                    providerId: payload.provider,
                    action: payload.actionKind,
                    bridgeLaunch,
                  },
                });

              result = isInstallAction
                ? await invoke()
                : await serializeProviderInstallation(deps, hostId, invoke);

              break;
            } catch (error) {
              if (
                !(error instanceof ApiError) ||
                error.body.code !== "runtime_update_busy" ||
                (!isInstallAction &&
                  listActiveThreadsForHostProvider(
                    deps,
                    hostId,
                    payload.provider,
                  ).length > 0) ||
                Date.now() >= retryDeadline
              ) {
                throw error;
              }

              await new Promise((resolve) => setTimeout(resolve, 500));
            }
          }
        } finally {
          releaseAdmission();

          if (!isInstallAction) {
            requestQueuedMessageDispatch(deps, {
              kind: "idle-recovery",
              now: Date.now(),
            });
          }
        }

        if (
          result.events.some(
            (event) => event.type === "completed" && event.success,
          )
        ) {
          setProviderCliStartupFailure(deps.db, hostId, payload.provider, null);
          setProviderCliStartupFailure(deps.db, hostId, "*", null);
          deps.providerRegistry.forgetInstalledKey({
            hostId,
            providerId: payload.provider,
          });
          deps.lifecycleDedupers.providerModelCatalogs.clearFailure(
            hostId,
            payload.provider,
          );
        } else {
          const failedEvent = result.events.find(
            (event) => event.type === "completed" && !event.success,
          );

          if (failedEvent) {
            captureProcessError(
              new Error(`Provider CLI install failed for ${payload.provider}`),
              {
                level: "error",
                stage: "onboarding",
                diagnostic: {
                  operation: "onboarding",
                  stage: "execute",
                  outcome: "terminal",
                  failureClass: "internal",
                },
              },
            );
          }
        }

        return new Response(providerCliInstallEventsToNdjson(result.events), {
          headers: {
            "content-type": "application/x-ndjson; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      },
    );
  });
}
