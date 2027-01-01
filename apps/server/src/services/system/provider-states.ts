import { isDeepStrictEqual } from "node:util";
import type {
  SystemProviderState,
  SystemProviderStatesResponse,
  SystemProvidersQuery,
} from "@omnyo/server-contract";
import { LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { ProviderInfo } from "@omnyo/domain";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import {
  callHostRetryableOnlineRpc,
  isHostUnavailableApiError,
} from "../hosts/online-rpc.js";
import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
} from "../lib/entity-lookup.js";
import {
  listSystemProviderInfos,
  type ProviderDiscoveryHealth,
} from "./execution-options.js";
import { resolveSystemLookupHostId } from "./host-lookup.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";
import { resolvePluginProviderEnvHealth } from "../plugins/plugin-agent-contributions.js";
import { isSuspendedHostUnavailableError } from "../lib/lifecycle-api-errors.js";
import {
  getMachineReadinessService,
  type MachineReadinessInvalidateScope,
} from "./machine-readiness.js";

function unknownProviderState(
  provider: ProviderInfo,
  statusMessage: string,
): SystemProviderState {
  return {
    providerId: provider.id,
    displayName: provider.displayName,
    status: "unknown",
    statusMessage,
    accountEmail: null,
    planLabel: null,
    installedVersion: null,
    minimumSupportedVersion: null,
    canInstall: false,
    canUpdate: false,
    loginCommand: null,
    localLoginCommand: null,
  };
}

async function getProviderState(
  deps: AppDeps,
  args: {
    cwd?: string;
    hostId: string;
    actorUserId: string;
    provider: ProviderInfo;
    discoveredHealth: ProviderDiscoveryHealth | undefined;
  },
): Promise<SystemProviderState> {
  if (!args.provider.maintenance.health) {
    return unknownProviderState(
      args.provider,
      "This provider does not report readiness.",
    );
  }

  const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, args.provider.id);

  if (bridgeLaunch === null) {
    return unknownProviderState(
      args.provider,
      "The provider bridge is unavailable.",
    );
  }

  const readiness = getMachineReadinessService(deps.db);

  const readinessKey = {
    hostId: args.hostId,
    providerId: args.provider.id,
    actorUserId: args.actorUserId,
  };

  const probeEpoch = readiness.get(readinessKey).invalidationEpoch;

  try {
    const discovered = args.discoveredHealth;

    const result =
      args.cwd === undefined &&
      discovered?.hostId === args.hostId &&
      isDeepStrictEqual(discovered.bridgeLaunch, bridgeLaunch)
        ? discovered.result
        : await callHostRetryableOnlineRpc(deps, {
            hostId: args.hostId,
            timeoutMs: COMMAND_TIMEOUT_MS,
            command: {
              type: "provider.health",
              providerId: args.provider.id,
              bridgeLaunch,
              ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
            },
          });

    if (!result.supported) {
      return unknownProviderState(
        args.provider,
        "Provider readiness was not reported.",
      );
    }

    const health = {
      providerId: args.provider.id,
      displayName: args.provider.displayName,
      ...result.health,
      localLoginCommand: result.health.localLoginCommand ?? null,
    };

    if (health.status !== "unauthenticated" && health.status !== "expired") {
      const state = readiness.recordHealth(readinessKey, health, {
        epoch: probeEpoch,
      });

      if (
        args.provider.id === "acp-antigravity" &&
        state.invalidationEpoch === probeEpoch &&
        health.status === "ready" &&
        result.health.signedIn === true
      ) {
        deps.lifecycleDedupers.providerModelCatalogs.clearFailure(
          args.hostId,
          args.provider.id,
          { actorUserId: args.actorUserId, code: "auth_required" },
        );
      }

      return health;
    }

    const contributed = await resolvePluginProviderEnvHealth({
      providerId: args.provider.id,
      hostId: args.hostId,
      actorUserId: args.actorUserId,
    });

    if (contributed === null) {
      readiness.recordHealth(readinessKey, health, { epoch: probeEpoch });

      return health;
    }

    const resolvedHealth = {
      ...health,
      status: "ready" as const,
      statusMessage: contributed.statusMessage,
      accountEmail: null,
      planLabel: contributed.label,
      loginCommand: null,
      localLoginCommand: null,
    };

    readiness.recordHealth(readinessKey, resolvedHealth, { epoch: probeEpoch });

    return resolvedHealth;
  } catch {
    return unknownProviderState(
      args.provider,
      "Provider readiness could not be checked.",
    );
  }
}

const providerStatesCaches = new WeakMap<
  object,
  AsyncTtlMemo<string, SystemProviderStatesResponse>
>();

const subscribedProviderStatesDbs = new WeakSet<object>();

function clearProviderStatesEntries(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  scope: MachineReadinessInvalidateScope,
): void {
  const cache = providerStatesCaches.get(deps.db);

  if (cache !== undefined) {
    if (scope.hostId === undefined) {
      cache.clear();
    } else {
      const hostPrefix = `${scope.hostId}\0`;
      cache.invalidateWhere((key) => key.startsWith(hostPrefix));
    }
  }

  if (scope.hostId !== undefined && scope.providerId !== undefined) {
    deps.providerRegistry.forgetInstalledKey({
      hostId: scope.hostId,
      providerId: scope.providerId,
    });
  } else if (scope.hostId !== undefined) {
    deps.providerRegistry.forgetInstalledForHost(scope.hostId);
  } else {
    deps.providerRegistry.forgetAllInstalled();
  }
}

export function invalidateProviderStatesCache(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  scope: MachineReadinessInvalidateScope = {},
): void {
  if (!subscribedProviderStatesDbs.has(deps.db)) {
    clearProviderStatesEntries(deps, scope);
  }

  getMachineReadinessService(deps.db).invalidate(scope);
}

const PROVIDER_STATE_SYSTEM_CHANGE_KINDS = new Set<string>([
  "config-changed",
  "plugins-changed",
  "provider-registrations-changed",
]);

function getProviderStatesCache(
  deps: AppDeps,
): AsyncTtlMemo<string, SystemProviderStatesResponse> {
  if (!subscribedProviderStatesDbs.has(deps.db)) {
    subscribedProviderStatesDbs.add(deps.db);
    const readiness = getMachineReadinessService(deps.db);

    readiness.onInvalidate((scope) => {
      clearProviderStatesEntries(deps, scope);
    });

    if (typeof deps.hub.onChangedMessage === "function") {
      deps.hub.onChangedMessage((message) => {
        if (
          message.entity === "host" &&
          message.changes.some(
            (change) =>
              change === "host-connected" || change === "host-disconnected",
          )
        ) {
          if (message.id !== undefined) {
            invalidateProviderStatesCache(deps, {
              hostId: message.id,
              reason: "host_connection_changed",
            });
          } else {
            invalidateProviderStatesCache(deps, {
              reason: "host_connection_changed",
            });
          }

          return;
        }

        if (
          message.entity === "system" &&
          message.changes.some((change) =>
            PROVIDER_STATE_SYSTEM_CHANGE_KINDS.has(change),
          )
        ) {
          invalidateProviderStatesCache(deps, { reason: "system_changed" });
        }
      });
    }
  }

  let cache = providerStatesCaches.get(deps.db);

  if (cache === undefined) {
    cache = createAsyncTtlMemo<string, SystemProviderStatesResponse>({
      ttlMs: 60_000,
      staleWhileRevalidate: true,
      maxEntries: 128,
    });
    providerStatesCaches.set(deps.db, cache);
  }

  return cache;
}

export async function getProviderStates(
  deps: AppDeps,
  query: SystemProvidersQuery,
  ownerUserId?: string,
): Promise<SystemProviderStatesResponse> {
  const hostId = resolveSystemLookupHostId(deps, query, ownerUserId);

  const cwd =
    query.environmentId === undefined
      ? undefined
      : (requireEnvironment(deps.db, query.environmentId, ownerUserId).path ??
        undefined);

  const actorUserId = ownerUserId ?? LOCAL_OWNER_USER_ID;

  const key = `${hostId}\0${actorUserId}\0${cwd ?? ""}`;

  return getProviderStatesCache(deps).run(key, async () => {
    const discoveredHealth = new Map<string, ProviderDiscoveryHealth>();

    const providers = await listSystemProviderInfos(deps, {
      hostId,
      ownerUserId,
      onHealth: (health) => {
        discoveredHealth.set(health.providerId, health);
      },
    });

    try {
      requireConnectedHostSession(deps, hostId, ownerUserId);
    } catch (error) {
      if (!isHostUnavailableApiError(error)) {
        throw error;
      }

      const statusMessage = isSuspendedHostUnavailableError(error)
        ? "Machine is paused."
        : "Provider readiness could not be checked.";

      return {
        providers: providers.map((provider) =>
          unknownProviderState(provider, statusMessage),
        ),
      };
    }

    return {
      providers: await mapProviderMaintenanceRequests(providers, (provider) =>
        getProviderState(deps, {
          hostId,
          actorUserId,
          provider,
          discoveredHealth: discoveredHealth.get(provider.id),
          ...(cwd === undefined ? {} : { cwd }),
        }),
      ),
    };
  });
}
