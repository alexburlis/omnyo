import { getAppSettings, getHost, type DbConnection } from "@omnyo/db";
import { providerCliInstallEventSchema } from "@omnyo/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { audienceForHost } from "../../ws/audience.js";
import { isDirectAccessHeld } from "../machines/direct-access-state.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { listActiveThreadsForHost } from "../server-move/stop-work.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import {
  setProviderCliStartupFailure,
  startupFailureMessage,
} from "./provider-cli-startup-state.js";
import {
  pendingProviderCliUpdateRequest,
  providerCliUpdateResponse,
} from "./provider-cli-update.js";
import {
  getProviderInstallations,
  invalidateProviderInstallationStatusCache,
} from "./provider-installations.js";
import {
  isHostUpdateDraining,
  isServerRestartDraining,
  reserveHostStartupDrain,
} from "./server-update-drain.js";

const PROVIDER_CLI_IDLE_AUTO_UPDATE_INTERVAL_MS = 60 * 60_000;

const PROVIDER_CLI_AUTO_UPDATE_RETRY_BACKOFF_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  60 * 60_000,
] as const;

interface HostAutoUpdateState {
  lastCheckedAt: number;
  lastCheckedSessionId: string | null;
  nextRetryAt: number;
  consecutiveFailures: number;
}

const starts = new WeakMap<DbConnection, Map<string, Promise<void>>>();

const autoUpdateStates = new WeakMap<
  DbConnection,
  Map<string, HostAutoUpdateState>
>();

function hostAutoUpdateStates(
  db: DbConnection,
): Map<string, HostAutoUpdateState> {
  let states = autoUpdateStates.get(db);

  if (states === undefined) {
    states = new Map();
    autoUpdateStates.set(db, states);
  }

  return states;
}

function recordAutoUpdateFailureBackoff(
  db: DbConnection,
  hostId: string,
): void {
  const states = hostAutoUpdateStates(db);
  const previous = states.get(hostId);
  const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + 1;

  const backoffMs =
    PROVIDER_CLI_AUTO_UPDATE_RETRY_BACKOFF_MS[
      Math.min(
        consecutiveFailures - 1,
        PROVIDER_CLI_AUTO_UPDATE_RETRY_BACKOFF_MS.length - 1,
      )
    ]!;

  states.set(hostId, {
    lastCheckedAt: Date.now(),
    lastCheckedSessionId: null,
    nextRetryAt: Date.now() + backoffMs,
    consecutiveFailures,
  });
}

export function whenProviderCliStartupSettled(
  db: DbConnection,
  hostId: string,
): Promise<void> {
  return starts.get(db)?.get(hostId) ?? Promise.resolve();
}

function runProviderCliAutoUpdate(
  deps: LoggedPendingInteractionWorkSessionDeps,
  hostId: string,
  sessionId: string,
  options: { forceRefresh?: boolean } = {},
): Promise<void> {
  let hosts = starts.get(deps.db);

  if (hosts === undefined) {
    hosts = new Map();
    starts.set(deps.db, hosts);
  }

  const current = hosts.get(hostId);

  if (current !== undefined) return current;

  const states = hostAutoUpdateStates(deps.db);
  const state = states.get(hostId);
  const existing = pendingProviderCliUpdateRequest(deps, hostId);
  const automatic = getAppSettings(deps.db).autoUpdateProviderClisOnStartup;

  const alreadyChecked =
    options.forceRefresh !== true && state?.lastCheckedSessionId === sessionId;

  if (existing === null && (alreadyChecked || !automatic))
    return Promise.resolve();

  if (existing === null && listActiveThreadsForHost(deps, hostId).length > 0)
    return Promise.resolve();

  const release = reserveHostStartupDrain(deps.db, hostId);
  let selectedProviderId = "*";
  setProviderCliStartupFailure(deps.db, hostId, "*", null);

  const pending = Promise.resolve()
    .then(async () => {
      if (!(await deps.providerRegistry.whenRegistrationsSettled()))
        throw new ApiError(
          502,
          "provider_registration_timeout",
          "Providers did not finish loading.",
        );

      if (existing !== null) {
        selectedProviderId = existing.providerId;
        await consumeUpdate(providerCliUpdateResponse(deps, existing));
      }

      if (!automatic || alreadyChecked) return;

      if (options.forceRefresh === true) {
        invalidateProviderInstallationStatusCache(deps, hostId);
      }

      const statuses = await getProviderInstallations(deps, {
        hostId,
        strict: true,
      });

      let interruptedByActiveThreads = false;
      let hadFailure = false;

      for (const [providerId, status] of Object.entries(statuses)) {
        if (listActiveThreadsForHost(deps, hostId).length > 0) {
          interruptedByActiveThreads = true;
          break;
        }

        selectedProviderId = providerId;
        setProviderCliStartupFailure(deps.db, hostId, providerId, null);

        if (
          !status.installed &&
          status.installAction?.kind === "install"
        ) {
          // Automatically install missing enabled provider CLIs when idle.
        } else if (
          status.installed &&
          status.needsUpdate &&
          status.installAction?.kind === "update"
        ) {
          // Automatically update outdated installed provider CLIs when idle.
        } else {
          continue;
        }

        const action = status.installAction.kind;

        try {
          const bridgeLaunch = resolveBridgeLaunchForProviderId(
            deps,
            providerId,
          );

          if (bridgeLaunch === null)
            throw new ApiError(
              502,
              "provider_bridge_unavailable",
              `Provider bridge unavailable for ${providerId}.`,
            );

          const response = providerCliUpdateResponse(deps, {
            hostId,
            providerId,
            action,
            bridgeLaunch,
            confirmInterruptingThreads: false,
          });

          await consumeUpdate(response);
        } catch (error: unknown) {
          hadFailure = true;
          const message = startupFailureMessage(error);
          setProviderCliStartupFailure(deps.db, hostId, providerId, message);
          deps.logger.warn(
            {
              hostId,
              providerId,
              code: "provider_cli_startup_failed",
              failureKind: error instanceof Error ? error.name : "unknown",
              message,
            },
            "Provider CLI startup update failed",
          );
        }
      }

      if (!interruptedByActiveThreads && !hadFailure) {
        states.set(hostId, {
          lastCheckedAt: Date.now(),
          lastCheckedSessionId: sessionId,
          nextRetryAt: 0,
          consecutiveFailures: 0,
        });
      } else if (hadFailure) {
        recordAutoUpdateFailureBackoff(deps.db, hostId);
      } else {
        states.set(hostId, {
          lastCheckedAt: state?.lastCheckedAt ?? 0,
          lastCheckedSessionId: null,
          nextRetryAt: 0,
          consecutiveFailures: state?.consecutiveFailures ?? 0,
        });
      }
    })
    .catch((error: unknown) => {
      const message = startupFailureMessage(error);
      setProviderCliStartupFailure(
        deps.db,
        hostId,
        selectedProviderId,
        message,
      );
      recordAutoUpdateFailureBackoff(deps.db, hostId);
      deps.logger.warn(
        {
          hostId,
          code: "provider_cli_startup_failed",
          failureKind: error instanceof Error ? error.name : "unknown",
          message,
        },
        "Provider CLI startup update failed",
      );
    })
    .finally(() => {
      release();

      if (hosts.get(hostId) === pending) hosts.delete(hostId);
      deps.hub.notifySystem(
        ["config-changed"],
        audienceForHost(deps.db, hostId),
      );
      requestQueuedMessageDispatch(deps, { hostId, kind: "host-connected" });
      requestQueuedMessageDispatch(deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
    });

  hosts.set(hostId, pending);

  return pending;
}

export function beginProviderCliStartup(
  deps: LoggedPendingInteractionWorkSessionDeps,
  hostId: string,
  sessionId: string,
): Promise<void> {
  return runProviderCliAutoUpdate(deps, hostId, sessionId);
}

export function requestAutomaticProviderCliInstall(
  deps: LoggedPendingInteractionWorkSessionDeps,
  hostId: string,
  _providerId?: string,
  now = Date.now(),
): boolean {
  if (
    !getAppSettings(deps.db).autoUpdateProviderClisOnStartup ||
    isServerMoveFrozen(deps.db) ||
    isServerRestartDraining(deps.db) ||
    starts.get(deps.db)?.has(hostId) ||
    isDirectAccessHeld(deps, hostId) ||
    isHostUpdateDraining(deps, hostId) ||
    listActiveThreadsForHost(deps, hostId).length > 0
  )
    return false;

  const host = getHost(deps.db, hostId);
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  if (
    host === null ||
    host.destroyedAt !== null ||
    host.type === "ephemeral" ||
    host.phase !== "active" ||
    sessionId === null
  )
    return false;

  const state = hostAutoUpdateStates(deps.db).get(hostId);

  if (now < (state?.nextRetryAt ?? 0)) return false;

  void runProviderCliAutoUpdate(deps, hostId, sessionId, {
    forceRefresh: true,
  });

  return true;
}

export async function sweepAutomaticProviderCliUpdates(
  deps: LoggedPendingInteractionWorkSessionDeps,
  now = Date.now(),
): Promise<void> {
  if (
    !getAppSettings(deps.db).autoUpdateProviderClisOnStartup ||
    isServerMoveFrozen(deps.db) ||
    isServerRestartDraining(deps.db)
  )
    return;

  const states = hostAutoUpdateStates(deps.db);
  const running: Promise<void>[] = [];

  for (const hostId of deps.hub.listConnectedHostIds()) {
    if (
      starts.get(deps.db)?.has(hostId) ||
      isDirectAccessHeld(deps, hostId) ||
      isHostUpdateDraining(deps, hostId) ||
      listActiveThreadsForHost(deps, hostId).length > 0
    )
      continue;

    const host = getHost(deps.db, hostId);
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

    if (
      host === null ||
      host.destroyedAt !== null ||
      host.type === "ephemeral" ||
      host.phase !== "active" ||
      sessionId === null
    )
      continue;

    const state = states.get(hostId);
    const hasPending = pendingProviderCliUpdateRequest(deps, hostId) !== null;

    const needsSessionCheck =
      state?.lastCheckedSessionId !== sessionId &&
      now >= (state?.nextRetryAt ?? 0);

    const needsHourlyCheck =
      state?.lastCheckedSessionId === sessionId &&
      now - state.lastCheckedAt >= PROVIDER_CLI_IDLE_AUTO_UPDATE_INTERVAL_MS &&
      now >= state.nextRetryAt;

    if (!hasPending && !needsSessionCheck && !needsHourlyCheck) continue;

    running.push(
      runProviderCliAutoUpdate(deps, hostId, sessionId, {
        forceRefresh: needsHourlyCheck,
      }),
    );
  }

  await Promise.allSettled(running);
}

async function consumeUpdate(response: Response): Promise<void> {
  const events = (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => providerCliInstallEventSchema.parse(JSON.parse(line)));

  const result = events
    .reverse()
    .find((event) => event.type === "error" || event.type === "completed");

  if (result?.type === "error")
    throw new ApiError(
      502,
      result.code ?? "provider_cli_install_failed",
      result.message,
    );

  if (!result?.success)
    throw new Error("Provider CLI update did not complete successfully");
}
