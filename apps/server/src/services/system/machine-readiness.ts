import type {
  ProviderHealth,
  ProviderHealthResult,
} from "@omnyo/host-daemon-contract";
import {
  ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
  type ClaudeProfileBinding,
} from "@omnyo/domain";
import { getAppSettings, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import { resolvePluginProviderEnvHealth } from "../plugins/plugin-agent-contributions.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";

/**
 * Positive readiness states are memoized briefly so happy-path thread creates
 * and turn dispatches avoid extra host RPCs. Negative states are NEVER served
 * from a long negative cache (0 ms TTL) and always clear on invalidation.
 *
 * Providers whose `provider.health` explicitly reports `status: "unknown"`
 * (e.g., generic ACP providers without an auth probe) get a short
 * `UNVERIFIED_HEALTH_TTL_MS` memoization window so every turn doesn't pay a
 * blocking RPC; any invalidation / epoch bump clears it immediately.
 */
export const READY_READINESS_TTL_MS = 60_000;

export const UNVERIFIED_HEALTH_TTL_MS = 60_000;

export const PROVISIONING_READINESS_TTL_MS = 120_000;

export const NEGATIVE_READINESS_TTL_MS = 0;

export type ReadinessBlockedCode =
  | "auth_missing"
  | "auth_expired"
  | "cli_missing"
  | "unsupported_version"
  | "prerequisite_failed";

export type MachineReadinessState =
  | {
      phase: "unknown";
      invalidationEpoch: number;
      reason: string | null;
    }
  | {
      phase: "probing";
      invalidationEpoch: number;
      startedAt: number;
    }
  | {
      phase: "provisioning";
      invalidationEpoch: number;
      startedAt: number;
      expiresAt: number;
      reason: string;
      actionableNextStep: string | null;
    }
  | {
      phase: "ready";
      invalidationEpoch: number;
      checkedAt: number;
      expiresAt: number;
    }
  | {
      phase: "blocked_actionable";
      invalidationEpoch: number;
      checkedAt: number;
      code: ReadinessBlockedCode;
      reason: string;
      actionableNextStep: string;
    }
  | {
      phase: "unhealthy";
      invalidationEpoch: number;
      checkedAt: number;
      expiresAt: number | null;
      reason: string;
      actionableNextStep: string | null;
    };

export type MachineReadinessPhase = MachineReadinessState["phase"];

export type MachineReadinessEvent =
  | { type: "probe_started"; at: number }
  | { type: "probe_succeeded"; epoch: number; at: number; readyTtlMs: number }
  | {
      type: "probe_blocked";
      epoch: number;
      at: number;
      code: ReadinessBlockedCode;
      reason: string;
      actionableNextStep: string;
    }
  | {
      type: "probe_unhealthy";
      epoch: number;
      at: number;
      reason: string;
      actionableNextStep: string | null;
      unverifiedTtlMs?: number;
    }
  | {
      type: "provisioning_started";
      epoch: number;
      at: number;
      ttlMs?: number;
      reason: string;
      actionableNextStep: string | null;
    }
  | {
      type: "provisioning_completed";
      epoch: number;
      at: number;
      readyTtlMs: number;
    }
  | {
      type: "provisioning_failed";
      epoch: number;
      at: number;
      reason: string;
      actionableNextStep: string | null;
    }
  | { type: "invalidated"; reason: string | null };

export interface MachineReadinessKey {
  hostId: string;
  providerId: string;
  projectId?: string | null;
  actorUserId?: string | null;
  claudeProfileId?: string | null;
}

export interface MachineReadinessInvalidateScope {
  hostId?: string;
  providerId?: string;
  projectId?: string | null;
  actorUserId?: string | null;
  claudeProfileId?: string | null;
  reason?: string;
}

export type MachineReadinessInvalidateListener = (
  scope: MachineReadinessInvalidateScope,
) => void;

export function initialMachineReadinessState(
  invalidationEpoch = 0,
  reason: string | null = null,
): MachineReadinessState {
  return {
    phase: "unknown",
    invalidationEpoch,
    reason,
  };
}

function assertNever(value: never): never {
  throw new Error(`Unhandled machine readiness event: ${String(value)}`);
}

/**
 * Exhaustive single-owner state transition function for MachineReadinessState.
 *
 * Any result-bearing event whose `epoch` does not match `state.invalidationEpoch`
 * is discarded so a stale in-flight probe can never overwrite a newer invalidation.
 */
export function transitionMachineReadiness(
  state: MachineReadinessState,
  event: MachineReadinessEvent,
): MachineReadinessState {
  switch (event.type) {
    case "invalidated":
      return {
        phase: "unknown",
        invalidationEpoch: state.invalidationEpoch + 1,
        reason: event.reason,
      };

    case "probe_started":
      return {
        phase: "probing",
        invalidationEpoch: state.invalidationEpoch,
        startedAt: event.at,
      };

    case "probe_succeeded":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "ready",
        invalidationEpoch: state.invalidationEpoch,
        checkedAt: event.at,
        expiresAt: event.at + Math.max(0, event.readyTtlMs),
      };

    case "probe_blocked":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "blocked_actionable",
        invalidationEpoch: state.invalidationEpoch,
        checkedAt: event.at,
        code: event.code,
        reason: event.reason,
        actionableNextStep: event.actionableNextStep,
      };

    case "probe_unhealthy":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "unhealthy",
        invalidationEpoch: state.invalidationEpoch,
        checkedAt: event.at,
        expiresAt:
          event.unverifiedTtlMs !== undefined && event.unverifiedTtlMs > 0
            ? event.at + event.unverifiedTtlMs
            : null,
        reason: event.reason,
        actionableNextStep: event.actionableNextStep,
      };

    case "provisioning_started":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "provisioning",
        invalidationEpoch: state.invalidationEpoch,
        startedAt: event.at,
        expiresAt:
          event.at + Math.max(0, event.ttlMs ?? PROVISIONING_READINESS_TTL_MS),
        reason: event.reason,
        actionableNextStep: event.actionableNextStep,
      };

    case "provisioning_completed":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "ready",
        invalidationEpoch: state.invalidationEpoch,
        checkedAt: event.at,
        expiresAt: event.at + Math.max(0, event.readyTtlMs),
      };

    case "provisioning_failed":
      if (event.epoch !== state.invalidationEpoch) return state;

      return {
        phase: "unhealthy",
        invalidationEpoch: state.invalidationEpoch,
        checkedAt: event.at,
        expiresAt: null,
        reason: event.reason,
        actionableNextStep: event.actionableNextStep,
      };

    default:
      return assertNever(event);
  }
}

export function machineReadinessKeyString(key: MachineReadinessKey): string {
  return `${key.hostId}\0${key.providerId}\0${key.projectId ?? ""}\0${key.actorUserId ?? ""}\0${key.claudeProfileId ?? ""}`;
}

function keyMatchesScope(
  key: MachineReadinessKey,
  scope: MachineReadinessInvalidateScope,
): boolean {
  if (scope.hostId !== undefined && key.hostId !== scope.hostId) return false;

  if (scope.providerId !== undefined && key.providerId !== scope.providerId) {
    return false;
  }

  if (
    scope.projectId !== undefined &&
    (key.projectId ?? "") !== (scope.projectId ?? "")
  ) {
    return false;
  }

  if (
    scope.actorUserId !== undefined &&
    (key.actorUserId ?? "") !== (scope.actorUserId ?? "")
  ) {
    return false;
  }

  if (
    scope.claudeProfileId !== undefined &&
    (key.claudeProfileId ?? "") !== (scope.claudeProfileId ?? "")
  ) {
    return false;
  }

  return true;
}

export function formatActionableLoginNextStep(
  providerId: string,
  health: Pick<ProviderHealth, "loginCommand" | "localLoginCommand">,
): string {
  const cmd = health.localLoginCommand ?? health.loginCommand;

  if (cmd !== null && cmd.trim().length > 0) {
    return `Sign in to ${providerId} by running \`${cmd.trim()}\` on the target machine, then retry.`;
  }

  return `Sign in to ${providerId} on the target machine in Settings, then retry.`;
}

export function mapProviderHealthToReadinessEvent(args: {
  providerId: string;
  health: ProviderHealth;
  epoch: number;
  at: number;
  readyTtlMs: number;
  unverifiedTtlMs?: number;
  autoInstallEnabled?: boolean;
}): MachineReadinessEvent {
  const { providerId, health, epoch, at, readyTtlMs } = args;

  if (
    (health.status === "unknown" || health.status === "not_installed") &&
    health.statusMessage?.includes(ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED)
  ) {
    return {
      type: "probe_blocked",
      epoch,
      at,
      code: "prerequisite_failed",
      reason: ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED,
      actionableNextStep:
        "Use an Omnyo worker running in your interactive Windows session.",
    };
  }

  switch (health.status) {
    case "ready":
      return { type: "probe_succeeded", epoch, at, readyTtlMs };

    case "unauthenticated":
      return {
        type: "probe_blocked",
        epoch,
        at,
        code: "auth_missing",
        reason:
          health.statusMessage?.trim() ||
          `Provider ${providerId} is not signed in on this machine.`,
        actionableNextStep: formatActionableLoginNextStep(providerId, health),
      };

    case "expired":
      return {
        type: "probe_blocked",
        epoch,
        at,
        code: "auth_expired",
        reason:
          health.statusMessage?.trim() ||
          `Authentication for ${providerId} has expired on this machine.`,
        actionableNextStep: formatActionableLoginNextStep(providerId, health),
      };

    case "not_installed":
      if (args.autoInstallEnabled === true) {
        return {
          type: "provisioning_started",
          epoch,
          at,
          ttlMs: PROVISIONING_READINESS_TTL_MS,
          reason: `Provider ${providerId} CLI is missing; starting automatic installation.`,
          actionableNextStep:
            "Wait for automatic CLI installation to finish, or install it manually in Machine Settings.",
        };
      }

      return {
        type: "probe_blocked",
        epoch,
        at,
        code: "cli_missing",
        reason:
          health.statusMessage?.trim() ||
          `Provider ${providerId} CLI is not installed on this machine.`,
        actionableNextStep: health.canInstall
          ? `Install ${providerId} in Machine Settings (or enable automatic CLI installs), then retry.`
          : `Install the ${providerId} CLI on the target machine, then retry.`,
      };

    case "unsupported_version":
      return {
        type: "probe_blocked",
        epoch,
        at,
        code: "unsupported_version",
        reason:
          health.statusMessage?.trim() ||
          `Installed ${providerId} CLI version is unsupported${
            health.minimumSupportedVersion
              ? ` (minimum: ${health.minimumSupportedVersion})`
              : ""
          }.`,
        actionableNextStep: health.canUpdate
          ? `Update ${providerId} in Machine Settings, then retry.`
          : `Upgrade the ${providerId} CLI on the target machine, then retry.`,
      };

    case "unknown":
      return {
        type: "probe_unhealthy",
        epoch,
        at,
        reason:
          health.statusMessage?.trim() ||
          `Provider ${providerId} readiness could not be verified.`,
        actionableNextStep:
          "Check machine connectivity and provider sign-in, then retry.",
        unverifiedTtlMs: args.unverifiedTtlMs ?? UNVERIFIED_HEALTH_TTL_MS,
      };
  }
}

export interface MachineReadinessService {
  now(): number;
  get(key: MachineReadinessKey): MachineReadinessState;
  isFreshReady(key: MachineReadinessKey): boolean;
  isFreshUnverified(key: MachineReadinessKey): boolean;
  isFreshProvisioning(key: MachineReadinessKey): boolean;
  applyEvent(
    key: MachineReadinessKey,
    event: MachineReadinessEvent,
  ): MachineReadinessState;
  invalidate(scope?: MachineReadinessInvalidateScope): number;
  onInvalidate(listener: MachineReadinessInvalidateListener): () => void;
  recordHealth(
    key: MachineReadinessKey,
    health: ProviderHealth,
    options?: { epoch?: number; autoInstallEnabled?: boolean },
  ): MachineReadinessState;
  recordProviderAuthFailure(
    key: MachineReadinessKey,
    reason?: string,
  ): MachineReadinessState;
  probe(
    key: MachineReadinessKey,
    runner: (epoch: number) => Promise<MachineReadinessEvent | null>,
    options?: { forceRefresh?: boolean; staleWhileRevalidate?: boolean },
  ): Promise<MachineReadinessState>;
}

interface ReadinessEntry {
  key: MachineReadinessKey;
  state: MachineReadinessState;
  inFlight: { epoch: number; promise: Promise<MachineReadinessState> } | null;
}

export interface CreateMachineReadinessServiceOptions {
  now?: () => number;
  readyTtlMs?: number;
  unverifiedTtlMs?: number;
}

export function createMachineReadinessService(
  options: CreateMachineReadinessServiceOptions = {},
): MachineReadinessService {
  const now = options.now ?? (() => Date.now());
  const readyTtlMs = options.readyTtlMs ?? READY_READINESS_TTL_MS;
  const unverifiedTtlMs = options.unverifiedTtlMs ?? UNVERIFIED_HEALTH_TTL_MS;
  const entries = new Map<string, ReadinessEntry>();
  const listeners = new Set<MachineReadinessInvalidateListener>();

  function getOrCreateEntry(key: MachineReadinessKey): ReadinessEntry {
    const id = machineReadinessKeyString(key);
    let entry = entries.get(id);

    if (entry === undefined) {
      entry = {
        key: {
          hostId: key.hostId,
          providerId: key.providerId,
          ...(key.projectId === undefined ? {} : { projectId: key.projectId }),
          ...(key.actorUserId === undefined
            ? {}
            : { actorUserId: key.actorUserId }),
          ...(key.claudeProfileId === undefined
            ? {}
            : { claudeProfileId: key.claudeProfileId }),
        },
        state: initialMachineReadinessState(0),
        inFlight: null,
      };
      entries.set(id, entry);
    }

    return entry;
  }

  function apply(
    entry: ReadinessEntry,
    event: MachineReadinessEvent,
  ): MachineReadinessState {
    entry.state = transitionMachineReadiness(entry.state, event);

    return entry.state;
  }

  function notifyInvalidation(scope: MachineReadinessInvalidateScope): void {
    for (const listener of listeners) {
      listener(scope);
    }
  }

  function resolveEntry(key: MachineReadinessKey): ReadinessEntry | undefined {
    const exact = entries.get(machineReadinessKeyString(key));

    if (exact !== undefined) return exact;

    if (key.projectId != null && key.projectId !== "") {
      const hostProvider = entries.get(
        machineReadinessKeyString({
          hostId: key.hostId,
          providerId: key.providerId,
          actorUserId: key.actorUserId,
          claudeProfileId: key.claudeProfileId,
        }),
      );

      if (hostProvider !== undefined) return hostProvider;
    }

    if (key.actorUserId != null && key.actorUserId !== "") {
      const hostProviderNoActor = entries.get(
        machineReadinessKeyString({
          hostId: key.hostId,
          providerId: key.providerId,
          claudeProfileId: key.claudeProfileId,
        }),
      );

      if (hostProviderNoActor !== undefined) return hostProviderNoActor;
    }

    return undefined;
  }

  const service: MachineReadinessService = {
    now,

    get(key) {
      return resolveEntry(key)?.state ?? initialMachineReadinessState(0);
    },

    isFreshReady(key) {
      const state = service.get(key);

      return state.phase === "ready" && state.expiresAt > now();
    },

    isFreshUnverified(key) {
      const state = service.get(key);

      return (
        state.phase === "unhealthy" &&
        state.expiresAt !== null &&
        state.expiresAt > now()
      );
    },

    isFreshProvisioning(key) {
      const state = service.get(key);

      return state.phase === "provisioning" && state.expiresAt > now();
    },

    applyEvent(key, event) {
      const entry = getOrCreateEntry(key);
      const next = apply(entry, event);

      if (event.type === "invalidated") {
        entry.inFlight = null;
        notifyInvalidation({
          hostId: key.hostId,
          providerId: key.providerId,
          ...(key.projectId === undefined ? {} : { projectId: key.projectId }),
          ...(event.reason === null ? {} : { reason: event.reason }),
        });
      }

      return next;
    },

    invalidate(scope = {}) {
      let invalidatedCount = 0;

      for (const entry of entries.values()) {
        if (!keyMatchesScope(entry.key, scope)) continue;
        entry.inFlight = null;
        apply(entry, {
          type: "invalidated",
          reason: scope.reason ?? null,
        });
        invalidatedCount += 1;
      }

      notifyInvalidation(scope);

      return invalidatedCount;
    },

    onInvalidate(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    recordHealth(key, health, recordOptions = {}) {
      const entry = getOrCreateEntry(key);
      const epoch = recordOptions.epoch ?? entry.state.invalidationEpoch;

      const event = mapProviderHealthToReadinessEvent({
        providerId: key.providerId,
        health,
        epoch,
        at: now(),
        readyTtlMs,
        unverifiedTtlMs,
        autoInstallEnabled: recordOptions.autoInstallEnabled,
      });

      return apply(entry, event);
    },

    recordProviderAuthFailure(key, reason) {
      const entry = getOrCreateEntry(key);
      entry.inFlight = null;

      apply(entry, {
        type: "invalidated",
        reason: reason ?? "provider_auth_error",
      });

      const next = apply(entry, {
        type: "probe_blocked",
        epoch: entry.state.invalidationEpoch,
        at: now(),
        code: "auth_expired",
        reason:
          reason?.trim() ||
          `Authentication failed for ${key.providerId} on this machine.`,
        actionableNextStep: `Sign in to ${key.providerId} on the target machine, then retry.`,
      });

      notifyInvalidation({
        hostId: key.hostId,
        providerId: key.providerId,
        ...(key.projectId === undefined ? {} : { projectId: key.projectId }),
        reason: reason ?? "provider_auth_error",
      });

      return next;
    },

    async probe(key, runner, probeOptions = {}) {
      const entry = getOrCreateEntry(key);
      const forceRefresh = probeOptions.forceRefresh === true;

      if (forceRefresh) {
        entry.inFlight = null;
        apply(entry, {
          type: "invalidated",
          reason: "manual_refresh",
        });
        notifyInvalidation({
          hostId: key.hostId,
          providerId: key.providerId,
          ...(key.projectId === undefined ? {} : { projectId: key.projectId }),
          reason: "manual_refresh",
        });
      } else if (
        (entry.state.phase === "ready" && entry.state.expiresAt > now()) ||
        (entry.state.phase === "unhealthy" &&
          entry.state.expiresAt !== null &&
          entry.state.expiresAt > now())
      ) {
        return entry.state;
      }

      if (
        entry.inFlight !== null &&
        entry.inFlight.epoch === entry.state.invalidationEpoch
      ) {
        return entry.inFlight.promise;
      }

      const epoch = entry.state.invalidationEpoch;

      const preserveReadyForSwr =
        probeOptions.staleWhileRevalidate === true &&
        entry.state.phase === "ready";

      if (!preserveReadyForSwr) {
        apply(entry, { type: "probe_started", at: now() });
      }

      const flight = {
        epoch,
        promise: Promise.resolve(entry.state),
      };

      const promise = (async () => {
        try {
          const event = await runner(epoch);

          if (event === null) {
            if (
              entry.state.phase === "probing" &&
              entry.state.invalidationEpoch === epoch
            ) {
              entry.state = initialMachineReadinessState(
                epoch,
                "health_unsupported",
              );
            }

            return entry.state;
          }

          return apply(entry, event);
        } catch (error) {
          return apply(entry, {
            type: "probe_unhealthy",
            epoch,
            at: now(),
            reason:
              error instanceof Error
                ? error.message
                : `Provider ${key.providerId} readiness probe failed.`,
            actionableNextStep:
              "Check machine connectivity and provider sign-in, then retry.",
          });
        } finally {
          if (entry.inFlight === flight) {
            entry.inFlight = null;
          }
        }
      })();

      flight.promise = promise;
      entry.inFlight = flight;

      return promise;
    },
  };

  return service;
}

const readinessServices = new WeakMap<object, MachineReadinessService>();

export function getMachineReadinessService(
  db: object,
): MachineReadinessService {
  let service = readinessServices.get(db);

  if (service === undefined) {
    service = createMachineReadinessService();
    readinessServices.set(db, service);
  }

  return service;
}

export function invalidateReadiness(
  depsOrDb: { db: object } | object,
  scope: MachineReadinessInvalidateScope = {},
): number {
  const db =
    "db" in depsOrDb && typeof depsOrDb.db === "object" && depsOrDb.db !== null
      ? depsOrDb.db
      : depsOrDb;

  return getMachineReadinessService(db).invalidate(scope);
}

export function recordProviderAuthFailure(
  depsOrDb: { db: object } | object,
  key: MachineReadinessKey,
  reason?: string,
): MachineReadinessState {
  const db =
    "db" in depsOrDb && typeof depsOrDb.db === "object" && depsOrDb.db !== null
      ? depsOrDb.db
      : depsOrDb;

  return getMachineReadinessService(db).recordProviderAuthFailure(key, reason);
}

export type MachineReadinessPreflightResult =
  | {
      kind: "ready";
      state: Extract<MachineReadinessState, { phase: "ready" }>;
    }
  | {
      kind: "provisioning";
      state: Extract<MachineReadinessState, { phase: "provisioning" }>;
    }
  | {
      kind: "blocked_actionable";
      state: Extract<MachineReadinessState, { phase: "blocked_actionable" }>;
    }
  | {
      kind: "unhealthy";
      state: Extract<MachineReadinessState, { phase: "unhealthy" }>;
    }
  | {
      kind: "skipped";
      reason:
        | "health_unsupported"
        | "bridge_unavailable"
        | "host_offline"
        | "unsupported_result";
    };

export interface MachineReadinessPreflightArgs {
  hostId: string;
  providerId: string;
  projectId?: string | null;
  cwd?: string;
  actorUserId?: string;
  claudeProfileBinding?: ClaudeProfileBinding | null;
  autoInstallEnabled?: boolean;
  forceRefresh?: boolean;
  /**
   * When true, synchronously run a `provider.health` host RPC even when the
   * machine's readiness state is still `unknown`. Defaults to `false` for
   * normal dispatch paths so unprobed hosts and test harnesses without a
   * `provider.health` responder never block for `COMMAND_TIMEOUT_MS`.
   */
  probeOnUnknown?: boolean;
  onProvisioningStarted?: (args: {
    hostId: string;
    providerId: string;
    state: Extract<MachineReadinessState, { phase: "provisioning" }>;
  }) => void | Promise<void>;
  probeHealth?: () => Promise<ProviderHealthResult>;
}

export function toMachineReadinessApiError(
  result: Extract<
    MachineReadinessPreflightResult,
    { kind: "blocked_actionable" | "provisioning" }
  >,
  key: MachineReadinessKey,
): ApiError {
  if (result.kind === "provisioning") {
    const nextStep = result.state.actionableNextStep
      ? ` ${result.state.actionableNextStep}`
      : "";

    return new ApiError(
      503,
      "provider_provisioning",
      `${result.state.reason}${nextStep}`,
      {
        retryable: true,
        details: {
          hostId: key.hostId,
          providerId: key.providerId,
          phase: result.state.phase,
          actionableNextStep: result.state.actionableNextStep,
          invalidationEpoch: result.state.invalidationEpoch,
        },
      },
    );
  }

  const errorCode =
    result.state.code === "auth_missing" || result.state.code === "auth_expired"
      ? "provider_auth_required"
      : result.state.code === "cli_missing"
        ? "provider_cli_missing"
        : result.state.code === "unsupported_version"
          ? "provider_version_unsupported"
          : "machine_readiness_blocked";

  return new ApiError(
    409,
    errorCode,
    `${result.state.reason} Next step: ${result.state.actionableNextStep}`,
    {
      retryable: true,
      details: {
        hostId: key.hostId,
        providerId: key.providerId,
        phase: result.state.phase,
        code: result.state.code,
        actionableNextStep: result.state.actionableNextStep,
        checkedAt: result.state.checkedAt,
        invalidationEpoch: result.state.invalidationEpoch,
      },
    },
  );
}

/**
 * Epoch-guarded pre-flight readiness gate for thread creation and turn dispatch.
 *
 * - Warm `ready` machines return immediately with zero host RPCs.
 * - Negative states (`blocked_actionable` / `unhealthy`) are never served from
 *   a 5-minute negative cache; retries and invalidations probe immediately.
 */
export async function checkMachineReadinessForPreflight(
  deps: Pick<AppDeps, "db" | "hub" | "providerRegistry" | "logger">,
  args: MachineReadinessPreflightArgs,
): Promise<MachineReadinessPreflightResult> {
  const key: MachineReadinessKey = {
    hostId: args.hostId,
    providerId: args.providerId,
    ...(args.projectId === undefined ? {} : { projectId: args.projectId }),
    ...(args.actorUserId === undefined
      ? {}
      : { actorUserId: args.actorUserId }),
    ...(args.claudeProfileBinding == null
      ? {}
      : { claudeProfileId: args.claudeProfileBinding.profileId }),
  };

  const service = getMachineReadinessService(deps.db);

  const current = service.get(key);

  let staleReadyState: Extract<
    MachineReadinessState,
    { phase: "ready" }
  > | null = null;

  if (!args.forceRefresh) {
    if (current.phase === "ready") {
      if (service.isFreshReady(key)) {
        return { kind: "ready", state: current };
      }

      staleReadyState = current;
    }

    if (current.phase === "unhealthy" && service.isFreshUnverified(key)) {
      return { kind: "unhealthy", state: current };
    }

    if (current.phase === "provisioning" && service.isFreshProvisioning(key)) {
      return { kind: "provisioning", state: current };
    }
  }

  if (
    current.phase === "unknown" &&
    !args.forceRefresh &&
    args.probeHealth === undefined &&
    args.probeOnUnknown !== true
  ) {
    return { kind: "skipped", reason: "health_unsupported" };
  }

  let runProbe = args.probeHealth;

  if (runProbe === undefined) {
    const registration = deps.providerRegistry.get(args.providerId);

    if (registration === null || !registration.info.maintenance.health) {
      return staleReadyState !== null
        ? { kind: "ready", state: staleReadyState }
        : { kind: "skipped", reason: "health_unsupported" };
    }

    if (
      typeof deps.hub.hasDaemonForHost === "function" &&
      !deps.hub.hasDaemonForHost(args.hostId)
    ) {
      return staleReadyState !== null
        ? { kind: "ready", state: staleReadyState }
        : { kind: "skipped", reason: "host_offline" };
    }

    const bridgeLaunch = resolveBridgeLaunchForProviderId(
      deps as AppDeps,
      args.providerId,
    );

    if (bridgeLaunch === null) {
      return staleReadyState !== null
        ? { kind: "ready", state: staleReadyState }
        : { kind: "skipped", reason: "bridge_unavailable" };
    }

    runProbe = () =>
      callHostRetryableOnlineRpc(deps as AppDeps, {
        hostId: args.hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command: {
          type: "provider.health",
          providerId: args.providerId,
          bridgeLaunch,
          ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
          ...(args.claudeProfileBinding == null
            ? {}
            : { claudeProfileBinding: args.claudeProfileBinding }),
        },
      });
  }

  const canStartProvisioning =
    args.onProvisioningStarted !== undefined &&
    (args.autoInstallEnabled ??
      getAppSettings(deps.db).autoUpdateProviderClisOnStartup);

  const actorUserId = args.actorUserId ?? LOCAL_OWNER_USER_ID;
  let unsupportedResult = false;

  const probeRunner = async (
    epoch: number,
  ): Promise<MachineReadinessEvent | null> => {
    const result = await runProbe();

    if (!result.supported) {
      unsupportedResult = true;

      return null;
    }

    let health: ProviderHealth = result.health;

    if (health.status === "unauthenticated" || health.status === "expired") {
      const contributed = await resolvePluginProviderEnvHealth({
        providerId: args.providerId,
        hostId: args.hostId,
        actorUserId,
      });

      if (contributed !== null) {
        health = {
          ...health,
          status: "ready",
          statusMessage: contributed.statusMessage,
          accountEmail: null,
          planLabel: contributed.label,
          loginCommand: null,
          localLoginCommand: null,
        };
      }
    }

    return mapProviderHealthToReadinessEvent({
      providerId: args.providerId,
      health,
      epoch,
      at: service.now(),
      readyTtlMs: READY_READINESS_TTL_MS,
      unverifiedTtlMs: UNVERIFIED_HEALTH_TTL_MS,
      autoInstallEnabled: canStartProvisioning,
    });
  };

  if (staleReadyState !== null) {
    void service
      .probe(key, probeRunner, { staleWhileRevalidate: true })
      .catch(() => undefined);

    return { kind: "ready", state: staleReadyState };
  }

  const finalState = await service.probe(key, probeRunner, {
    forceRefresh: args.forceRefresh,
  });

  if (unsupportedResult) {
    return { kind: "skipped", reason: "unsupported_result" };
  }

  switch (finalState.phase) {
    case "ready":
      return { kind: "ready", state: finalState };
    case "provisioning":
      if (args.onProvisioningStarted !== undefined) {
        await args.onProvisioningStarted({
          hostId: args.hostId,
          providerId: args.providerId,
          state: finalState,
        });
      }

      return { kind: "provisioning", state: finalState };
    case "blocked_actionable":
      return { kind: "blocked_actionable", state: finalState };
    case "unhealthy":
      return { kind: "unhealthy", state: finalState };
    case "unknown":
    case "probing":
      return { kind: "skipped", reason: "unsupported_result" };
  }
}
