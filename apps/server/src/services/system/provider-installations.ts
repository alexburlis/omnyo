import {
  createAsyncTtlMemo,
  type AsyncTtlMemo,
} from "../lib/async-ttl-memo.js";
import type {
  ProviderCliStatus,
  ProviderCliStatusResponse,
} from "@omnyo/host-daemon-contract";
import type { ProviderInfo } from "@omnyo/domain";
import { ZodError } from "zod";
import type { WorkSessionDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import {
  callHostRetryableOnlineRpc,
  isHostUnavailableApiError,
} from "../hosts/online-rpc.js";
import { requireConnectedHostSession } from "../lib/entity-lookup.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";

export const PROVIDER_INSTALLATION_STATUS_TIMEOUT_MS = 70_000;

type InstallationProvider = Pick<ProviderInfo, "displayName" | "id">;

type ProviderInstallationStatus = Omit<ProviderCliStatus, "displayName">;

type PreparedProviderInstallationRequest = (
  timeoutMs: number,
) => Promise<ProviderInstallationStatus | null>;

interface ProviderInstallationAggregationOptions {
  deadlineMs: number;
  now: () => number;
  onDeadlineExceeded: (provider: InstallationProvider) => void;
  prepare: (
    provider: InstallationProvider,
  ) => PreparedProviderInstallationRequest | null;
}

function canOmitProviderInstallationStatusError(error: unknown): boolean {
  if (error instanceof ZodError) return true;

  return (
    error instanceof ApiError &&
    !isHostUnavailableApiError(error) &&
    (error.status === 502 || error.status === 504)
  );
}

export async function aggregateProviderInstallations(
  providers: readonly InstallationProvider[],
  options: ProviderInstallationAggregationOptions,
): Promise<ProviderCliStatusResponse> {
  const entries = await mapProviderMaintenanceRequests(
    providers,
    async (provider): Promise<[string, ProviderCliStatus] | null> => {
      const request = options.prepare(provider);

      if (request === null) return null;
      const remainingMs = options.deadlineMs - options.now();

      if (remainingMs <= 0) {
        options.onDeadlineExceeded(provider);

        return null;
      }

      const status = await request(Math.min(COMMAND_TIMEOUT_MS, remainingMs));

      return status === null
        ? null
        : [provider.id, { displayName: provider.displayName, ...status }];
    },
  );

  return Object.fromEntries(
    entries.filter(
      (entry): entry is [string, ProviderCliStatus] => entry !== null,
    ),
  );
}

interface ProviderStatusCacheEntry {
  cache: AsyncTtlMemo<string, ProviderInstallationStatus>;
  loaders: Map<
    string,
    { hostId: string; load: () => Promise<ProviderInstallationStatus> }
  >;
}

const statusCaches = new WeakMap<object, ProviderStatusCacheEntry>();

function providerStatusCacheEntry(
  deps: WorkSessionDeps,
): ProviderStatusCacheEntry {
  let entry = statusCaches.get(deps.db);

  if (!entry) {
    const cache = createAsyncTtlMemo<string, ProviderInstallationStatus>({
      maxEntries: 1_024,
      ttlMs: 5 * 60_000,
      staleWhileRevalidate: true,
    });

    const loaders = new Map<
      string,
      { hostId: string; load: () => Promise<ProviderInstallationStatus> }
    >();

    entry = { cache, loaders };
    statusCaches.set(deps.db, entry);

    deps.hub.onChangedMessage((message) => {
      if (message.entity !== "host") return;

      const disconnected = message.changes.some(
        (change) => change === "host-disconnected",
      );

      const connected = message.changes.some(
        (change) => change === "host-connected",
      );

      if (disconnected) {
        cache.invalidateWhere((key) => key.startsWith(`${message.id} `));

        for (const [key, info] of [...loaders.entries()]) {
          if (info.hostId === message.id) {
            loaders.delete(key);
          }
        }

        return;
      }

      if (connected) {
        for (const [key, info] of loaders.entries()) {
          if (info.hostId === message.id) {
            void cache.run(key, info.load, true).catch(() => undefined);
          }
        }
      }
    });
  }

  return entry;
}

function providerStatusCache(deps: WorkSessionDeps) {
  return providerStatusCacheEntry(deps).cache;
}

export function invalidateProviderInstallationStatusCache(
  deps: WorkSessionDeps,
  hostId: string,
): void {
  const entry = providerStatusCacheEntry(deps);
  entry.cache.invalidateWhere((key) => key.startsWith(`${hostId} `));

  for (const [key, info] of [...entry.loaders.entries()]) {
    if (info.hostId === hostId) {
      entry.loaders.delete(key);
    }
  }
}

export async function getProviderInstallations(
  deps: WorkSessionDeps,
  args: { hostId: string; strict?: boolean },
): Promise<ProviderCliStatusResponse> {
  const deadline = Date.now() + PROVIDER_INSTALLATION_STATUS_TIMEOUT_MS;

  if (!args.strict) {
    await deps.providerRegistry.whenRegistrationsSettled();
    requireConnectedHostSession(deps, args.hostId);
  }

  const disabled = deps.providerRegistry.disabledProviderIds();

  const providers = deps.providerRegistry
    .list()
    .map((entry) => entry.info)
    .filter((info) => info.maintenance.installation && !disabled.has(info.id));

  return aggregateProviderInstallations(providers, {
    deadlineMs: deadline,
    now: Date.now,
    onDeadlineExceeded: (provider) => {
      if (args.strict)
        throw new Error(
          `Provider installation status deadline exceeded for ${provider.id}`,
        );
      deps.logger.warn(
        {
          failure: "aggregate_deadline_exceeded",
          hostId: args.hostId,
          providerId: provider.id,
        },
        "Failed to load provider installation status; omitting provider",
      );
    },
    prepare: (provider) => {
      const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, provider.id);

      if (bridgeLaunch === null) {
        if (args.strict)
          throw new Error(`Provider bridge unavailable for ${provider.id}`);
        deps.logger.warn(
          {
            failure: "bridge_unavailable",
            hostId: args.hostId,
            providerId: provider.id,
          },
          "Failed to load provider installation status; omitting provider",
        );

        return null;
      }

      return async (timeoutMs) => {
        try {
          const cacheKey = `${args.hostId} ${provider.id} ${deps.providerRegistry.getRegistrationRevision()} ${JSON.stringify(bridgeLaunch)}`;
          const entry = providerStatusCacheEntry(deps);

          const load = () =>
            callHostRetryableOnlineRpc(deps, {
              hostId: args.hostId,
              timeoutMs,
              command: {
                type: "provider.installation.status",
                providerId: provider.id,
                bridgeLaunch,
              },
            });

          entry.loaders.set(cacheKey, {
            hostId: args.hostId,
            load: () =>
              callHostRetryableOnlineRpc(deps, {
                hostId: args.hostId,
                timeoutMs: COMMAND_TIMEOUT_MS,
                command: {
                  type: "provider.installation.status",
                  providerId: provider.id,
                  bridgeLaunch,
                },
              }),
          });

          return await entry.cache.run(cacheKey, load);
        } catch (error) {
          if (args.strict) throw error;

          if (!canOmitProviderInstallationStatusError(error)) {
            throw error;
          }

          deps.logger.warn(
            {
              failure: "status_request_failed",
              hostId: args.hostId,
              providerId: provider.id,
            },
            "Failed to load provider installation status; omitting provider",
          );

          return null;
        }
      };
    },
  });
}

const installationTails = new WeakMap<object, Map<string, Promise<void>>>();

export async function serializeProviderInstallation<T>(
  deps: WorkSessionDeps,
  hostId: string,
  run: () => Promise<T>,
): Promise<T> {
  let hosts = installationTails.get(deps.db);

  if (!hosts) {
    hosts = new Map();
    installationTails.set(deps.db, hosts);
  }

  const previous = hosts.get(hostId) ?? Promise.resolve();
  let release: () => void = () => {};

  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });

  hosts.set(hostId, tail);
  await previous;
  const cache = providerStatusCache(deps);

  const invalidate = () =>
    cache.invalidateWhere((key) => key.startsWith(`${hostId} `));

  invalidate();

  try {
    return await run();
  } finally {
    invalidate();
    release();

    if (hosts.get(hostId) === tail) hosts.delete(hostId);
  }
}
