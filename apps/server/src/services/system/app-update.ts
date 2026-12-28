import semver from "semver";
import { randomUUID } from "node:crypto";
import {
  publicUpdateCheckSchema,
  readAppUpdateStateFile,
  readPrivateServerUpdateManifest,
  sourceUpdateCheckSchema,
  type AppRevision,
  type AppUpdateActivity,
  type AppUpdateLauncherRequest,
  type AppUpdateMode,
  type AppUpdateResult,
  type AppUpdateTarget,
  type LauncherAppUpdateStatus,
  type PrivateServerUpdateManifest,
  type PublicUpdateCheck,
  type SourceUpdateCheck,
} from "@omnyo/config/app-update";
import type { AppSurface } from "@omnyo/config/app-surface";
import type {
  SystemAppUpdateActivity,
  SystemAppUpdateAvailable,
  SystemAppUpdateResult,
  SystemAppUpdateRevision,
  SystemAppUpdateStatus,
  SystemAppUpdateSupport,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { ServerLogger, ServerRuntimeConfig } from "../../types.js";
import {
  verifyPrivateDeliveryApproval,
  type PrivateDeliveryApproval,
  type PrivateDeliveryGuard,
} from "./private-delivery-guard.js";
import {
  LauncherRequestRejectedError,
  type LauncherChannel,
} from "./launcher-channel.js";

const SOURCE_CHECK_TTL_MS = 60 * 60 * 1000;

const PUBLIC_CHECK_FAILURE_RETRY_MS = 30_000;

const FIRST_STATUS_WAIT_MS = 1_000;

const RESTART_RECHECK_MS = 2_000;

const STOP_THREADS_TIMEOUT_MS = 60_000;

const RESTART_AFTER_STOP_TIMEOUT_MS = 2 * 60 * 1000;

const PRIVATE_IDLE_WAIT_MS = 10 * 60 * 1000;

const DEFAULT_PRIVATE_SOFT_DRAIN_AFTER_MS = 5 * 60 * 1000;

type ServiceRestartReservation =
  | { kind: "updating" }
  | { kind: "restarting" }
  | { kind: "reserved"; release(): void };

export interface AppUpdateService {
  tryReserveServiceRestart(): Promise<ServiceRestartReservation>;
  acknowledgeResult(args: { id: string }): Promise<SystemAppUpdateStatus>;
  apply(args: {
    confirmInterruptingThreads: boolean;
    drainNewTurns?: boolean;
  }): Promise<SystemAppUpdateStatus>;
  cancel(): Promise<SystemAppUpdateStatus>;
  dispose(): void;
  getCurrentCommit(): string | null;
  getStatus(args: { forceRefresh: boolean }): Promise<SystemAppUpdateStatus>;
}

interface CreateAppUpdateServiceArgs {
  currentCommit: string | null;
  appSurface: AppSurface;
  config: Pick<ServerRuntimeConfig, "appVersion" | "isDevelopment">;
  countRunningThreads: () => number;
  acquireRestartHold?: (
    ownerId: string,
    closePluginLeases: readonly string[],
  ) => Promise<void>;
  releaseRestartHold?: (ownerId: string) => Promise<void>;
  dataDir: string;
  launcher: LauncherChannel | null;
  logger: ServerLogger;
  mode: AppUpdateMode | null;
  notifyChanged: () => void;
  now?: () => number;
  privateDelivery?: PrivateDeliveryGuard;
  setDraining: (draining: boolean) => void;
  softDrainAfterMs?: number | null;
  sourceCheckTtlMs?: number;
  stopRunningThreads: (args: {
    shouldContinue: () => boolean;
    timeoutMs: number;
  }) => Promise<void>;
}

interface UpdateIssue {
  code: string;
  message: string;
}

type PrivateUpdatePhase =
  | { kind: "waiting"; idleWaitReason: string | null }
  | { kind: "stopping-threads" }
  | { kind: "restarting" }
  | {
      kind: "cancelling";
      cancelAcknowledged: boolean;
      restartRequested: boolean;
    }
  | {
      kind: "recovery";
      message: string;
      cancelled: boolean;
      cancelAcknowledged: boolean;
      restartRequested: boolean;
    };

interface PendingPrivateUpdate {
  waitsIndefinitely: boolean;
  deliveryApproval: PrivateDeliveryApproval | null;
  startedAt: string;
  stopsRunningChatsAt: number;
  targetVersion: string;
  holdOwnerId: string | null;
  phase: PrivateUpdatePhase;
  restartDeadline: number | null;
  cancelling: Promise<void> | null;
  drainNewTurns: boolean;
  drainTransferToken: symbol | null;
  softDrainAt: number | null;
}

interface EndPendingOptions {
  drainTransferToken?: symbol | null;
  superseded?: boolean;
}

function currentPendingPhase(
  current: PendingPrivateUpdate,
): PrivateUpdatePhase {
  return current.phase;
}

function isCancelledPhase(phase: PrivateUpdatePhase): boolean {
  return (
    phase.kind === "cancelling" ||
    (phase.kind === "recovery" && phase.cancelled)
  );
}

function toPublicRevision(
  revision: AppRevision,
  fallbackCommit: string | null = null,
): SystemAppUpdateRevision {
  return revision.kind === "npm"
    ? { commit: revision.commit ?? fallbackCommit, version: revision.version }
    : { commit: revision.commit, version: revision.version };
}

function toPublicActivity(
  activity: AppUpdateActivity,
): SystemAppUpdateActivity {
  switch (activity.phase) {
    case "idle":
      return { phase: "idle" };
    case "ready":
      return {
        output: [],
        phase: "preparing",
        startedAt: activity.startedAt,
        step: "Ready to restart",
        targetVersion: activity.targetVersion,
      };
    case "preparing":
      return {
        output: activity.output,
        phase: "preparing",
        startedAt: activity.startedAt,
        step: activity.step,
        targetVersion: activity.targetVersion,
      };
    case "restarting":
      return {
        phase: "restarting",
        startedAt: activity.startedAt,
        targetCommit:
          activity.target.kind === "source" ? activity.target.commit : null,
        targetVersion: activity.targetVersion,
      };
  }
}

function toPublicResult(result: AppUpdateResult): SystemAppUpdateResult {
  return {
    acknowledged: result.acknowledged,
    errorCode: result.errorCode ?? null,
    finishedAt: result.finishedAt,
    from: toPublicRevision(result.from),
    id: result.id,
    logTail: result.logTail,
    message: result.message,
    outcome: result.outcome,
    phase: result.phase,
    to: toPublicRevision(result.to),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unsupportedMessage(support: SystemAppUpdateSupport): string {
  if (support.kind === "supported") return "";

  switch (support.reason) {
    case "development":
      return "In-app updates are unavailable in development mode.";
    case "desktop":
      return "The desktop app updates itself; use its update controls.";
    case "unmanaged":
      return "Use the verified private release installer, or start a managed source checkout without --no-in-app-updates.";
  }
}

export function createAppUpdateService(
  args: CreateAppUpdateServiceArgs,
): AppUpdateService {
  const now = args.now ?? Date.now;
  const sourceCheckTtlMs = args.sourceCheckTtlMs ?? SOURCE_CHECK_TTL_MS;

  const softDrainAfterMs =
    args.softDrainAfterMs === undefined
      ? DEFAULT_PRIVATE_SOFT_DRAIN_AFTER_MS
      : args.softDrainAfterMs;

  let launcherStatus: LauncherAppUpdateStatus | null = null;
  let resolveFirstStatus: (() => void) | null = null;

  const firstStatus = new Promise<void>((resolvePromise) => {
    resolveFirstStatus = resolvePromise;
  });

  let sourceCheck: SourceUpdateCheck | null = null;
  let lastSourceCheckAttemptAt: number | null = null;
  let sourceCheckInflight: Promise<SourceUpdateCheck | null> | null = null;
  let publicCheck: PublicUpdateCheck | null = null;
  let lastPublicCheckAttemptAt: number | null = null;
  let publicCheckInflight: Promise<PublicUpdateCheck | null> | null = null;
  let launcherConnected = args.launcher !== null;
  let confirmedInterruptingThreads = false;
  let decidedReadyAt: string | null = null;
  let pending: PendingPrivateUpdate | null = null;
  let restartRecheck: ReturnType<typeof setInterval> | null = null;
  let restartAttempt: Promise<void> | null = null;
  let retargetAttempt: Promise<boolean> | null = null;
  let retargetAborted = false;
  let cancellationGeneration = 0;
  let activeDrainTransfer: symbol | null = null;
  let retargetActivity: SystemAppUpdateActivity | null = null;
  let newTurnsPaused = false;
  const idleWaiters = new Set<() => void>();

  const waitForLauncherIdle = (timeoutMs = 5_000): Promise<void> => {
    if (launcherStatus === null || launcherStatus.activity.phase === "idle") {
      return Promise.resolve();
    }

    return new Promise((resolvePromise) => {
      const done = () => {
        clearTimeout(timer);
        idleWaiters.delete(done);
        resolvePromise();
      };

      const timer = setTimeout(done, timeoutMs);
      idleWaiters.add(done);
    });
  };

  const pauseNewTurns = (): void => {
    if (newTurnsPaused) return;
    newTurnsPaused = true;
    args.setDraining(true);
    args.notifyChanged();
  };

  const resumeNewTurns = (): void => {
    if (!newTurnsPaused) return;
    newTurnsPaused = false;
    args.setDraining(false);
    args.notifyChanged();
  };

  const stopRestartRecheck = (): void => {
    if (restartRecheck !== null) clearInterval(restartRecheck);
    restartRecheck = null;
  };

  const endPending = (options?: EndPendingOptions): void => {
    stopRestartRecheck();

    if (pending === null) return;

    const phase = currentPendingPhase(pending);

    if (
      pending.holdOwnerId !== null ||
      restartAttempt !== null ||
      phase.kind === "restarting" ||
      (phase.kind === "recovery" && phase.restartRequested)
    ) {
      if (phase.kind !== "recovery") {
        pending.phase = {
          kind: "recovery",
          message:
            "The runtime update needs recovery before new work can start.",
          cancelled: phase.kind === "cancelling",
          cancelAcknowledged:
            phase.kind === "cancelling" ? phase.cancelAcknowledged : false,
          restartRequested:
            phase.kind === "restarting" ||
            (phase.kind === "cancelling" && phase.restartRequested),
        };
      }

      args.notifyChanged();

      return;
    }

    const keepDraining =
      (options?.drainTransferToken !== undefined &&
        options.drainTransferToken !== null &&
        options.drainTransferToken === activeDrainTransfer) ||
      (pending.drainTransferToken !== null &&
        pending.drainTransferToken === activeDrainTransfer);

    pending = null;
    confirmedInterruptingThreads = false;

    if (!keepDraining) resumeNewTurns();
    args.notifyChanged();
  };

  const requestLauncher = (
    launcher: LauncherChannel,
    request: AppUpdateLauncherRequest,
  ): void => {
    void launcher.request(request).catch((error: unknown) => {
      args.logger.warn(
        { error: errorMessage(error), request: request.type },
        "Launcher did not accept the restart decision",
      );
    });
  };

  const watchRestart = (launcher: LauncherChannel): void => {
    if (
      pending === null ||
      pending.phase.kind === "restarting" ||
      pending.phase.kind === "recovery" ||
      restartRecheck !== null
    )
      return;

    restartRecheck = setInterval(
      () => restartWhenReady(launcher),
      RESTART_RECHECK_MS,
    );
  };

  const findNewerApprovedUpdate = async (
    targetVersion: string,
  ): Promise<{
    manifest: PrivateServerUpdateManifest;
    deliveryApproval: PrivateDeliveryApproval;
  } | null> => {
    if (args.mode !== "private") return null;

    const latest = await readPrivateManifest();

    if (
      latest.kind !== "available" ||
      !semver.gt(latest.manifest.version, targetVersion) ||
      args.privateDelivery === undefined
    )
      return null;

    try {
      const deliveryApproval = await verifyPrivateDeliveryApproval({
        dataDir: args.dataDir,
        manifest: latest.manifest,
        guard: args.privateDelivery,
      });

      return { manifest: latest.manifest, deliveryApproval };
    } catch {
      return null;
    }
  };

  const retargetPendingTo = (
    launcher: LauncherChannel,
    current: PendingPrivateUpdate,
    replacement: {
      manifest: PrivateServerUpdateManifest;
      deliveryApproval: PrivateDeliveryApproval;
    },
    holdDrainingWhileApplying = false,
  ): Promise<boolean> => {
    if (retargetAttempt !== null) return retargetAttempt;

    const run = async (): Promise<boolean> => {
      if (
        retargetAborted ||
        pending !== current ||
        restartAttempt !== null ||
        currentPendingPhase(current).kind !== "waiting"
      )
        return false;

      const preserveInterrupting = confirmedInterruptingThreads;
      const preserveDrain = current.drainNewTurns;

      const keepDrainingDuringTransition =
        preserveDrain || holdDrainingWhileApplying;

      const preserveSoftDrainAt = current.softDrainAt;
      const preserveStartedAt = current.startedAt;
      const preserveStopsRunningChatsAt = current.stopsRunningChatsAt;

      const drainTransfer = keepDrainingDuringTransition
        ? Symbol("retarget-drain")
        : null;

      if (drainTransfer !== null) {
        activeDrainTransfer = drainTransfer;
      }

      retargetActivity = {
        output: [],
        phase: "preparing",
        startedAt: preserveStartedAt,
        step: confirmedInterruptingThreads
          ? "Pausing chats"
          : keepDrainingDuringTransition
            ? "Draining for restart"
            : "Waiting for idle",
        targetVersion: replacement.manifest.version,
      };
      args.notifyChanged();

      const clearTransition = (): void => {
        if (drainTransfer !== null && activeDrainTransfer === drainTransfer) {
          activeDrainTransfer = null;
        }

        if (
          drainTransfer !== null &&
          current.drainTransferToken === drainTransfer
        ) {
          current.drainTransferToken = null;
        }

        retargetActivity = null;
      };

      try {
        await cancelPending(
          current,
          "Superseded by newer Omnyo update.",
          undefined,
          {
            ...(drainTransfer === null
              ? {}
              : { drainTransferToken: drainTransfer }),
            superseded: true,
          },
        );
        await waitForLauncherIdle();
      } catch {
        clearTransition();

        if (pending === null && keepDrainingDuringTransition) resumeNewTurns();
        args.notifyChanged();

        return false;
      }

      if (
        retargetAborted ||
        pending !== null ||
        (launcherStatus !== null && launcherStatus.activity.phase !== "idle")
      ) {
        clearTransition();

        if (pending === null && keepDrainingDuringTransition) resumeNewTurns();
        args.notifyChanged();

        return false;
      }

      const target: AppUpdateTarget = {
        kind: "private",
        runtimeSha256: replacement.manifest.runtimeSha256,
        version: replacement.manifest.version,
      };

      confirmedInterruptingThreads = preserveInterrupting;
      decidedReadyAt = null;
      pending = {
        waitsIndefinitely: true,
        deliveryApproval: replacement.deliveryApproval,
        startedAt: preserveStartedAt,
        stopsRunningChatsAt: preserveStopsRunningChatsAt,
        targetVersion: replacement.manifest.version,
        holdOwnerId: null,
        phase: { kind: "waiting", idleWaitReason: null },
        restartDeadline: null,
        cancelling: null,
        drainNewTurns: preserveDrain,
        drainTransferToken: null,
        softDrainAt: preserveSoftDrainAt,
      };
      clearTransition();

      if (preserveDrain) pauseNewTurns();
      args.notifyChanged();

      try {
        await launcher.request({
          target,
          targetVersion: replacement.manifest.version,
          type: "apply",
        });
      } catch (error) {
        endPending();
        args.logger.warn(
          {
            error: errorMessage(error),
            targetVersion: replacement.manifest.version,
          },
          "Superseded private Omnyo update failed to stage",
        );

        return false;
      }

      if (
        !preserveDrain &&
        keepDrainingDuringTransition &&
        args.countRunningThreads() > 0 &&
        !confirmedInterruptingThreads
      ) {
        resumeNewTurns();
      }

      args.logger.info(
        {
          previousVersion: current.targetVersion,
          targetVersion: replacement.manifest.version,
          targetCommit: replacement.manifest.sourceCommit,
        },
        "Retargeted pending private Omnyo update to newer approved release",
      );

      return true;
    };

    const active = run().finally(() => {
      if (retargetAttempt === active) retargetAttempt = null;
    });

    retargetAttempt = active;

    return active;
  };

  const restartWhenReady = (launcher: LauncherChannel): void => {
    const current = pending;

    if (current === null) return;
    const initialPhase = currentPendingPhase(current);

    if (
      initialPhase.kind !== "waiting" ||
      restartAttempt !== null ||
      retargetAttempt !== null
    )
      return;

    const runningThreadCount = args.countRunningThreads();
    const interrupting = confirmedInterruptingThreads;

    if (!interrupting && runningThreadCount !== 0) {
      let changed = false;

      if (initialPhase.idleWaitReason !== null) {
        current.phase = { kind: "waiting", idleWaitReason: null };
        changed = true;
      }

      if (
        !current.drainNewTurns &&
        current.softDrainAt !== null &&
        now() >= current.softDrainAt
      ) {
        current.drainNewTurns = true;
        pauseNewTurns();
        changed = true;
      }

      if (changed) args.notifyChanged();

      if (!retargetAborted) {
        void findNewerApprovedUpdate(current.targetVersion).then((newer) => {
          if (
            newer !== null &&
            pending === current &&
            restartAttempt === null &&
            retargetAttempt === null &&
            !retargetAborted
          ) {
            void retargetPendingTo(launcher, current, newer);
          }
        });
      }

      return;
    }

    const releaseHold = async (): Promise<void> => {
      if (current.holdOwnerId === null) return;

      if (!args.releaseRestartHold)
        throw new Error("Worker update admission is unavailable");
      await args.releaseRestartHold(current.holdOwnerId);
      current.holdOwnerId = null;
    };

    const deliveryIssue = async (): Promise<UpdateIssue | null> => {
      if (current.deliveryApproval === null) return null;

      try {
        if (args.privateDelivery === undefined)
          throw new Error(
            "Private runtime delivery verification is unavailable.",
          );
        await args.privateDelivery.flush();
        await verifyPrivateDeliveryApproval({
          dataDir: args.dataDir,
          manifest: current.deliveryApproval,
          guard: args.privateDelivery,
          expected: current.deliveryApproval,
        });

        return null;
      } catch (error) {
        return {
          code: "app_update_delivered_fixes_changed",
          message: errorMessage(error),
        };
      }
    };

    type AttemptOutcome =
      | { kind: "done" }
      | { kind: "abandon"; issue: UpdateIssue }
      | {
          kind: "retarget";
          replacement: {
            manifest: PrivateServerUpdateManifest;
            deliveryApproval: PrivateDeliveryApproval;
          };
        };

    const attempt = async (): Promise<AttemptOutcome> => {
      const preflightReplacement = retargetAborted
        ? null
        : await findNewerApprovedUpdate(current.targetVersion);

      if (preflightReplacement !== null) {
        return { kind: "retarget", replacement: preflightReplacement };
      }

      if (
        isCancelledPhase(currentPendingPhase(current)) ||
        pending !== current
      ) {
        return { kind: "done" };
      }

      pauseNewTurns();
      const initialDeliveryIssue = await deliveryIssue();

      if (initialDeliveryIssue !== null) {
        const replacement = retargetAborted
          ? null
          : await findNewerApprovedUpdate(current.targetVersion);

        if (replacement !== null) {
          return { kind: "retarget", replacement };
        }

        return { kind: "abandon", issue: initialDeliveryIssue };
      }

      if (
        isCancelledPhase(currentPendingPhase(current)) ||
        pending !== current
      ) {
        return { kind: "done" };
      }

      if (interrupting) {
        current.phase = { kind: "stopping-threads" };
        args.notifyChanged();

        try {
          await args.stopRunningThreads({
            shouldContinue: () =>
              !isCancelledPhase(currentPendingPhase(current)) &&
              pending === current,
            timeoutMs: STOP_THREADS_TIMEOUT_MS,
          });
        } catch (error) {
          return {
            kind: "abandon",
            issue: {
              code: "app_update_pause_failed",
              message: `Chats could not all be paused. Omnyo kept its current version and resumed them. ${errorMessage(error)}`,
            },
          };
        } finally {
          if (currentPendingPhase(current).kind === "stopping-threads") {
            current.phase = { kind: "waiting", idleWaitReason: null };
          }
        }

        current.restartDeadline ??= now() + RESTART_AFTER_STOP_TIMEOUT_MS;
      }

      if (
        isCancelledPhase(currentPendingPhase(current)) ||
        pending !== current ||
        args.countRunningThreads() !== 0
      )
        return { kind: "done" };

      if (!interrupting) {
        const ownerId = randomUUID();
        current.holdOwnerId = ownerId;

        try {
          if (!args.acquireRestartHold)
            throw new Error("Worker update admission is unavailable");
          await args.acquireRestartHold(ownerId, []);

          if (currentPendingPhase(current).kind === "waiting") {
            current.phase = { kind: "waiting", idleWaitReason: null };
          }
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.body.code === "runtime_update_busy"
          ) {
            current.holdOwnerId = null;

            if (currentPendingPhase(current).kind === "waiting") {
              current.phase = {
                kind: "waiting",
                idleWaitReason: error.body.message.trim() || null,
              };
            }

            return { kind: "done" };
          }

          throw error;
        }
      } else if (currentPendingPhase(current).kind === "waiting") {
        current.phase = { kind: "waiting", idleWaitReason: null };
      }

      if (
        isCancelledPhase(currentPendingPhase(current)) ||
        pending !== current ||
        args.countRunningThreads() !== 0 ||
        (!interrupting && confirmedInterruptingThreads)
      ) {
        await releaseHold();

        return { kind: "done" };
      }

      const finalDeliveryIssue = await deliveryIssue();

      if (finalDeliveryIssue !== null) {
        await releaseHold();

        const replacement = retargetAborted
          ? null
          : await findNewerApprovedUpdate(current.targetVersion);

        if (replacement !== null) {
          return { kind: "retarget", replacement };
        }

        return { kind: "abandon", issue: finalDeliveryIssue };
      }

      if (
        isCancelledPhase(currentPendingPhase(current)) ||
        pending !== current
      ) {
        await releaseHold();

        return { kind: "done" };
      }

      current.phase = { kind: "restarting" };
      stopRestartRecheck();

      try {
        await launcher.request({ type: "restart" });
      } catch (error) {
        if (!(error instanceof LauncherRequestRejectedError)) throw error;
        await releaseHold();

        if (currentPendingPhase(current).kind === "restarting") {
          current.phase = { kind: "waiting", idleWaitReason: null };
        }

        args.logger.warn(
          { error: errorMessage(error) },
          "Launcher rejected the restart; waiting to retry",
        );
      }

      return { kind: "done" };
    };

    let outcome: AttemptOutcome = { kind: "done" };

    restartAttempt = attempt()
      .then((result) => {
        outcome = result;
      })
      .catch((error: unknown) => {
        stopRestartRecheck();
        const failedPhase = currentPendingPhase(current);

        if (failedPhase.kind !== "cancelling") {
          current.phase = {
            kind: "recovery",
            message:
              current.holdOwnerId === null
                ? "The update handoff is uncertain. New turns remain paused; recover this update before starting new work."
                : "The update handoff is uncertain. Worker admission remains held; recover this update before starting new work.",
            cancelled: false,
            cancelAcknowledged: false,
            restartRequested: failedPhase.kind === "restarting",
          };
        }

        args.logger.warn(
          { error: errorMessage(error), ownerId: current.holdOwnerId },
          "Private restart admission needs recovery",
        );
      })
      .finally(() => {
        restartAttempt = null;

        const phaseAfter = currentPendingPhase(current);

        const waiting =
          pending === current &&
          phaseAfter.kind === "waiting" &&
          current.holdOwnerId === null;

        let abandonIssue = outcome.kind === "abandon" ? outcome.issue : null;

        if (waiting && outcome.kind === "retarget" && !retargetAborted) {
          void retargetPendingTo(
            launcher,
            current,
            outcome.replacement,
            newTurnsPaused,
          );
          args.notifyChanged();

          return;
        }

        if (
          waiting &&
          abandonIssue === null &&
          current.restartDeadline !== null &&
          now() >= current.restartDeadline
        )
          abandonIssue = {
            code: "app_update_pause_timeout",
            message:
              "Chats did not finish pausing in time. Omnyo kept its current version and resumed them.",
          };

        if (waiting && abandonIssue !== null) {
          void abandonPending(current, abandonIssue);
        } else if (waiting && !interrupting && confirmedInterruptingThreads) {
          restartWhenReady(launcher);
        } else if (waiting) {
          if (
            !current.drainNewTurns &&
            current.restartDeadline === null &&
            !confirmedInterruptingThreads
          )
            resumeNewTurns();
          watchRestart(launcher);
        }

        args.notifyChanged();
      });
  };

  const decidePrivateRestart = (launcher: LauncherChannel): void => {
    if (pending === null) {
      requestLauncher(launcher, {
        message: "The update was cancelled.",
        type: "cancel",
      });

      return;
    }

    restartWhenReady(launcher);
    watchRestart(launcher);
  };

  const decideRestart = (launcher: LauncherChannel, readyAt: string): void => {
    if (decidedReadyAt === readyAt) return;
    decidedReadyAt = readyAt;

    if (args.mode === "private" || args.mode === "public") {
      decidePrivateRestart(launcher);

      return;
    }

    const runningThreadCount = args.countRunningThreads();

    const request: AppUpdateLauncherRequest =
      runningThreadCount > 0 && !confirmedInterruptingThreads
        ? {
            message: `${String(runningThreadCount)} thread${
              runningThreadCount === 1 ? "" : "s"
            } started while Omnyo was downloading the update. Update again to restart.`,
            type: "cancel",
          }
        : { type: "restart" };

    requestLauncher(launcher, request);
  };

  const unsubscribeStatus =
    args.launcher?.onStatus((status) => {
      launcherStatus = status;
      resolveFirstStatus?.();
      resolveFirstStatus = null;

      if (
        status.activity.phase === "ready" &&
        args.launcher !== null &&
        resolveSupport().kind === "supported"
      ) {
        decideRestart(args.launcher, status.activity.startedAt);
      }

      if (status.activity.phase === "idle") {
        if (pending !== null) endPending();
        else {
          confirmedInterruptingThreads = false;
          decidedReadyAt = null;
        }

        for (const waiter of [...idleWaiters]) {
          waiter();
        }
      }

      args.notifyChanged();
    }) ?? (() => undefined);

  const unsubscribeDisconnect =
    args.launcher?.onDisconnect(() => {
      launcherConnected = false;
      launcherStatus = null;
      endPending();
      args.notifyChanged();
    }) ?? (() => undefined);

  function resolveSupport(): SystemAppUpdateSupport {
    if (args.appSurface === "desktop") {
      return { kind: "unsupported", reason: "desktop" };
    }

    if (args.config.isDevelopment) {
      return { kind: "unsupported", reason: "development" };
    }

    if (args.mode === null || args.launcher === null || !launcherConnected) {
      return { kind: "unsupported", reason: "unmanaged" };
    }

    return { kind: "supported", mode: args.mode };
  }

  const refreshSourceCheck = (
    launcher: LauncherChannel,
  ): Promise<SourceUpdateCheck | null> => {
    if (sourceCheckInflight !== null) return sourceCheckInflight;
    lastSourceCheckAttemptAt = now();

    const request = (async () => {
      try {
        const parsed = sourceUpdateCheckSchema.safeParse(
          await launcher.request({ type: "check-source" }),
        );

        if (!parsed.success) {
          args.logger.warn(
            { issue: parsed.error.message },
            "Launcher returned an invalid source update check",
          );

          return sourceCheck;
        }

        sourceCheck = parsed.data;

        return parsed.data;
      } catch (error) {
        args.logger.warn(
          { error: errorMessage(error) },
          "Source update check failed",
        );

        return sourceCheck;
      }
    })();

    sourceCheckInflight = request;
    void request.finally(() => {
      if (sourceCheckInflight === request) sourceCheckInflight = null;
    });

    return request;
  };

  const readSourceCheck = async (
    launcher: LauncherChannel,
    forceRefresh: boolean,
  ): Promise<SourceUpdateCheck | null> => {
    if (forceRefresh) {
      return refreshSourceCheck(launcher);
    }

    if (
      lastSourceCheckAttemptAt === null ||
      now() - lastSourceCheckAttemptAt >= sourceCheckTtlMs
    ) {
      void refreshSourceCheck(launcher).then(() => args.notifyChanged());
    }

    return sourceCheck;
  };

  const refreshPublicCheck = (
    launcher: LauncherChannel,
  ): Promise<PublicUpdateCheck | null> => {
    if (publicCheckInflight !== null) return publicCheckInflight;
    lastPublicCheckAttemptAt = now();

    const request = (async () => {
      try {
        const parsed = publicUpdateCheckSchema.safeParse(
          await launcher.request({ type: "check-public" }),
        );

        if (!parsed.success) {
          args.logger.warn(
            { issue: parsed.error.message },
            "Launcher returned an invalid public update check",
          );

          return publicCheck;
        }

        const changed =
          JSON.stringify(publicCheck) !== JSON.stringify(parsed.data);

        publicCheck = parsed.data;

        if (changed) {
          args.notifyChanged();
        }

        return parsed.data;
      } catch (error) {
        args.logger.warn(
          { error: errorMessage(error) },
          "Public update check failed",
        );

        return publicCheck;
      }
    })();

    publicCheckInflight = request;
    void request.finally(() => {
      if (publicCheckInflight === request) publicCheckInflight = null;
    });

    return request;
  };

  const readPublicCheck = async (
    launcher: LauncherChannel,
    forceRefresh: boolean,
  ): Promise<PublicUpdateCheck | null> => {
    if (forceRefresh) {
      return refreshPublicCheck(launcher);
    }

    const effectiveTtlMs =
      publicCheck === null || publicCheck.blocked?.reason === "fetch-failed"
        ? Math.min(sourceCheckTtlMs, PUBLIC_CHECK_FAILURE_RETRY_MS)
        : sourceCheckTtlMs;

    if (
      lastPublicCheckAttemptAt === null ||
      now() - lastPublicCheckAttemptAt >= effectiveTtlMs
    ) {
      void refreshPublicCheck(launcher);
    }

    return publicCheck;
  };

  const readPrivateManifest = () =>
    readPrivateServerUpdateManifest(args.dataDir);

  const currentVersion = (): string =>
    launcherStatus?.current.version ?? args.config.appVersion;

  const readPrivateAvailability = async (): Promise<{
    available: SystemAppUpdateAvailable | null;
    blocked: SystemAppUpdateStatus["blocked"];
  }> => {
    const read = await readPrivateManifest();

    switch (read.kind) {
      case "none":
        return { available: null, blocked: null };
      case "invalid":
        return {
          available: null,
          blocked: { message: read.message, reason: "update-unreadable" },
        };
      case "available": {
        if (!semver.gt(read.manifest.version, currentVersion()))
          return { available: null, blocked: null };

        try {
          if (args.privateDelivery === undefined)
            throw new Error(
              "Private runtime delivery verification is unavailable.",
            );
          await verifyPrivateDeliveryApproval({
            dataDir: args.dataDir,
            manifest: read.manifest,
            guard: args.privateDelivery,
          });
        } catch (error) {
          return {
            available: null,
            blocked: {
              reason: "update-unreadable",
              message: errorMessage(error),
            },
          };
        }

        return {
          available: {
            channel: "private",
            commit: read.manifest.sourceCommit,
            commitCount: null,
            subjects: [],
            version: read.manifest.version,
            ...(read.manifest.schema === 2
              ? { activation: read.manifest.activation }
              : {}),
          },
          blocked: null,
        };
      }
    }
  };

  const readAvailability = async (
    support: SystemAppUpdateSupport,
    forceRefresh: boolean,
  ): Promise<{
    available: SystemAppUpdateAvailable | null;
    blocked: SystemAppUpdateStatus["blocked"];
  }> => {
    if (support.kind !== "supported" || args.launcher === null) {
      return { available: null, blocked: null };
    }

    if (support.mode === "private") {
      return readPrivateAvailability();
    }

    if (support.mode === "public") {
      const check = await readPublicCheck(args.launcher, forceRefresh);

      if (check === null) {
        return forceRefresh
          ? {
              available: null,
              blocked: {
                reason: "fetch-failed",
                message: "Could not check the public release feed.",
              },
            }
          : { available: null, blocked: null };
      }

      return {
        available:
          check.incoming === null ||
          !semver.gt(check.incoming.version, currentVersion())
            ? null
            : {
                channel: "public",
                commit: null,
                commitCount: null,
                subjects: [],
                version: check.incoming.version,
              },
        blocked: check.blocked,
      };
    }

    const check = await readSourceCheck(args.launcher, forceRefresh);

    if (check === null)
      return {
        available: null,
        blocked: {
          reason: "fetch-failed",
          message: "Source update status is not available yet.",
        },
      };

    return {
      available:
        check.incoming === null
          ? null
          : {
              channel: "main",
              commit: check.incoming.commit,
              commitCount: check.incoming.commitCount,
              subjects: check.incoming.subjects,
              version: check.incoming.version,
            },
      blocked: check.blocked,
    };
  };

  const getStatus = async ({
    forceRefresh,
  }: {
    forceRefresh: boolean;
  }): Promise<SystemAppUpdateStatus> => {
    const support = resolveSupport();

    if (support.kind === "supported" && launcherStatus === null) {
      await Promise.race([
        firstStatus,
        new Promise((resolvePromise) =>
          setTimeout(resolvePromise, FIRST_STATUS_WAIT_MS),
        ),
      ]);
    }

    const { available, blocked } = await readAvailability(
      support,
      forceRefresh,
    );

    const status = launcherStatus;

    const pendingPhase = pending === null ? null : currentPendingPhase(pending);

    return {
      activity:
        status === null
          ? (retargetActivity ?? { phase: "idle" })
          : pending !== null &&
              pendingPhase?.kind !== "restarting" &&
              status.activity.phase === "ready"
            ? pendingActivity(pending)
            : pending === null && retargetActivity !== null
              ? retargetActivity
              : toPublicActivity(status.activity),
      available,
      blocked:
        pendingPhase?.kind === "recovery"
          ? {
              code: "app_update_recovery_required",
              reason: "update-unreadable",
              message: pendingPhase.message,
            }
          : blocked,
      current:
        status === null
          ? { commit: args.currentCommit, version: args.config.appVersion }
          : toPublicRevision(status.current, args.currentCommit),
      lastResult:
        status?.lastResult === null || status?.lastResult === undefined
          ? null
          : toPublicResult(status.lastResult),
      idleWaitReason:
        pendingPhase?.kind === "waiting" && !confirmedInterruptingThreads
          ? pendingPhase.idleWaitReason
          : null,
      installsWhenIdle:
        (pendingPhase?.kind === "waiting" ||
          pendingPhase?.kind === "stopping-threads") &&
        !confirmedInterruptingThreads,
      newTurnsPausedForUpdate: newTurnsPaused,
      runningThreadCount: args.countRunningThreads(),
      support,
    };
  };

  const pendingActivity = (
    current: PendingPrivateUpdate,
  ): SystemAppUpdateActivity =>
    confirmedInterruptingThreads
      ? {
          code: null,
          output: [],
          phase: "preparing",
          startedAt: current.startedAt,
          step:
            current.phase.kind === "stopping-threads"
              ? "Pausing chats"
              : "Restarting Omnyo",
          targetVersion: current.targetVersion,
        }
      : current.drainNewTurns || newTurnsPaused
        ? {
            code: null,
            output: [],
            phase: "preparing",
            startedAt: current.startedAt,
            step: "Draining for restart",
            targetVersion: current.targetVersion,
          }
        : current.waitsIndefinitely
          ? {
              code: null,
              output: [],
              phase: "preparing",
              startedAt: current.startedAt,
              step: "Waiting for idle",
              targetVersion: current.targetVersion,
            }
          : {
              phase: "draining",
              startedAt: current.startedAt,
              stopsRunningChatsAt: new Date(
                current.stopsRunningChatsAt,
              ).toISOString(),
              targetVersion: current.targetVersion,
            };

  const applyPrivate = async (
    launcher: LauncherChannel,
    confirmInterruptingThreads: boolean,
    drainNewTurns = false,
  ): Promise<SystemAppUpdateStatus> => {
    const generation = cancellationGeneration;

    const requireNotCancelled = (): void => {
      if (generation !== cancellationGeneration) {
        throw new ApiError(
          409,
          "app_update_rejected",
          "The update was cancelled.",
        );
      }
    };

    retargetAborted = false;

    if (retargetAttempt !== null) {
      await retargetAttempt;
    }

    requireNotCancelled();

    const current = pending;

    if (current !== null && isCancelledPhase(currentPendingPhase(current))) {
      throw new ApiError(
        409,
        "app_update_in_progress",
        "The update is being cancelled.",
      );
    }

    const latest = await readPrivateManifest();
    requireNotCancelled();

    if (pending !== current) {
      if (pending === null) {
        throw new ApiError(
          409,
          "app_update_rejected",
          "The update was cancelled.",
        );
      }

      return applyPrivate(launcher, confirmInterruptingThreads, drainNewTurns);
    }

    let supersededDrainTransfer: symbol | null = null;

    const clearSupersessionTransition = (): void => {
      if (
        supersededDrainTransfer !== null &&
        activeDrainTransfer === supersededDrainTransfer
      ) {
        activeDrainTransfer = null;
      }

      if (
        current !== null &&
        supersededDrainTransfer !== null &&
        current.drainTransferToken === supersededDrainTransfer
      ) {
        current.drainTransferToken = null;
      }

      retargetActivity = null;
    };

    if (current !== null) {
      if (isCancelledPhase(currentPendingPhase(current))) {
        throw new ApiError(
          409,
          "app_update_in_progress",
          "The update is being cancelled.",
        );
      }

      if (
        currentPendingPhase(current).kind === "waiting" &&
        latest.kind === "available" &&
        semver.gt(latest.manifest.version, current.targetVersion)
      ) {
        try {
          if (args.privateDelivery === undefined)
            throw new Error(
              "Private runtime delivery verification is unavailable.",
            );
          await verifyPrivateDeliveryApproval({
            dataDir: args.dataDir,
            manifest: latest.manifest,
            guard: args.privateDelivery,
          });
        } catch (error) {
          throw new ApiError(409, "app_update_blocked", errorMessage(error));
        }

        requireNotCancelled();

        if (pending !== current) {
          if (pending === null) {
            throw new ApiError(
              409,
              "app_update_rejected",
              "The update was cancelled.",
            );
          }

          return applyPrivate(
            launcher,
            confirmInterruptingThreads,
            drainNewTurns,
          );
        }

        if (isCancelledPhase(currentPendingPhase(current))) {
          throw new ApiError(
            409,
            "app_update_in_progress",
            "The update is being cancelled.",
          );
        }

        const preserveDrain =
          current.drainNewTurns ||
          newTurnsPaused ||
          (drainNewTurns && !confirmInterruptingThreads);

        supersededDrainTransfer = preserveDrain
          ? Symbol("apply-supersede-drain")
          : null;

        if (supersededDrainTransfer !== null) {
          activeDrainTransfer = supersededDrainTransfer;
        }

        retargetActivity = {
          output: [],
          phase: "preparing",
          startedAt: current.startedAt,
          step: confirmInterruptingThreads
            ? "Pausing chats"
            : preserveDrain
              ? "Draining for restart"
              : "Waiting for idle",
          targetVersion: latest.manifest.version,
        };
        args.notifyChanged();

        let carriedDraining = preserveDrain;

        try {
          await cancelPending(
            current,
            "Superseded by newer Omnyo update.",
            undefined,
            {
              ...(supersededDrainTransfer === null
                ? {}
                : { drainTransferToken: supersededDrainTransfer }),
              superseded: true,
            },
          );
          await waitForLauncherIdle();
          requireNotCancelled();
          drainNewTurns = preserveDrain;
          carriedDraining = preserveDrain;
        } catch (error) {
          clearSupersessionTransition();

          if (carriedDraining && pending === null) resumeNewTurns();
          args.notifyChanged();
          throw error;
        }
      } else {
        let changed = false;

        if (confirmInterruptingThreads && !confirmedInterruptingThreads) {
          confirmedInterruptingThreads = true;
          changed = true;
        }

        if (
          drainNewTurns &&
          !current.drainNewTurns &&
          !confirmedInterruptingThreads
        ) {
          current.drainNewTurns = true;
          pauseNewTurns();
          changed = true;
        }

        if (changed) {
          args.notifyChanged();

          if (launcherStatus?.activity.phase === "ready") {
            restartWhenReady(launcher);
          }
        }

        return getStatus({ forceRefresh: false });
      }
    }

    const carriedDrainingAfterSupersession = newTurnsPaused && pending === null;

    try {
      if (launcherStatus !== null && launcherStatus.activity.phase !== "idle") {
        throw new ApiError(
          409,
          "app_update_in_progress",
          "An update is already in progress.",
        );
      }

      const read = await readPrivateManifest();
      requireNotCancelled();

      if (read.kind === "invalid") {
        throw new ApiError(409, "app_update_blocked", read.message);
      }

      if (
        read.kind === "none" ||
        !semver.gt(read.manifest.version, currentVersion())
      ) {
        throw new ApiError(
          409,
          "app_update_unavailable",
          "Omnyo is already up to date.",
        );
      }

      if (pending !== null)
        return applyPrivate(
          launcher,
          confirmInterruptingThreads,
          drainNewTurns,
        );

      const waitsIndefinitely = true;

      let deliveryApproval: PrivateDeliveryApproval;

      try {
        if (args.privateDelivery === undefined)
          throw new Error(
            "Private runtime delivery verification is unavailable.",
          );
        deliveryApproval = await verifyPrivateDeliveryApproval({
          dataDir: args.dataDir,
          manifest: read.manifest,
          guard: args.privateDelivery,
        });
      } catch (error) {
        throw new ApiError(409, "app_update_blocked", errorMessage(error));
      }

      requireNotCancelled();

      if (pending !== null)
        return applyPrivate(
          launcher,
          confirmInterruptingThreads,
          drainNewTurns,
        );

      const target: AppUpdateTarget = {
        kind: "private",
        runtimeSha256: read.manifest.runtimeSha256,
        version: read.manifest.version,
      };

      const appliedAt = now();
      const drain = Boolean(drainNewTurns) && !confirmInterruptingThreads;

      const softDrainAt = drain
        ? appliedAt
        : softDrainAfterMs === null
          ? null
          : appliedAt + softDrainAfterMs;

      confirmedInterruptingThreads = confirmInterruptingThreads;
      decidedReadyAt = null;
      pending = {
        waitsIndefinitely,
        deliveryApproval,
        startedAt: new Date(appliedAt).toISOString(),
        stopsRunningChatsAt: appliedAt + PRIVATE_IDLE_WAIT_MS,
        targetVersion: read.manifest.version,
        holdOwnerId: null,
        phase: { kind: "waiting", idleWaitReason: null },
        restartDeadline: null,
        cancelling: null,
        drainNewTurns: drain,
        drainTransferToken: null,
        softDrainAt,
      };
      clearSupersessionTransition();
      args.notifyChanged();

      try {
        await launcher.request({
          target,
          targetVersion: read.manifest.version,
          type: "apply",
        });
      } catch (error) {
        endPending();
        throw new ApiError(409, "app_update_rejected", errorMessage(error));
      }

      requireNotCancelled();

      if (drain && pending !== null) {
        pauseNewTurns();
      }

      args.logger.info(
        {
          targetVersion: read.manifest.version,
          targetCommit: read.manifest.sourceCommit,
          stopsRunningThreads: confirmInterruptingThreads,
          drainNewTurns: drain,
        },
        confirmInterruptingThreads
          ? "Private Omnyo update forced; running chats pause and resume after the restart"
          : drain
            ? "Private Omnyo update draining; new turns paused while running chats finish"
            : "Private Omnyo update scheduled; waiting for idle chats without interrupting running work",
      );
    } catch (error) {
      clearSupersessionTransition();

      if (carriedDrainingAfterSupersession && pending === null) {
        resumeNewTurns();
      }

      args.notifyChanged();
      throw error;
    }

    return getStatus({ forceRefresh: false });
  };

  const applyPublic = async (
    launcher: LauncherChannel,
    confirmInterruptingThreads: boolean,
    drainNewTurns = false,
  ): Promise<SystemAppUpdateStatus> => {
    const generation = cancellationGeneration;

    const requireNotCancelled = (): void => {
      if (generation !== cancellationGeneration) {
        throw new ApiError(
          409,
          "app_update_rejected",
          "The update was cancelled.",
        );
      }
    };

    const current = pending;

    if (current !== null) {
      if (isCancelledPhase(currentPendingPhase(current))) {
        throw new ApiError(
          409,
          "app_update_in_progress",
          "The update is being cancelled.",
        );
      }

      let changed = false;

      if (confirmInterruptingThreads && !confirmedInterruptingThreads) {
        confirmedInterruptingThreads = true;
        changed = true;
      }

      if (
        drainNewTurns &&
        !current.drainNewTurns &&
        !confirmedInterruptingThreads
      ) {
        current.drainNewTurns = true;
        pauseNewTurns();
        changed = true;
      }

      if (changed) {
        args.notifyChanged();

        if (launcherStatus?.activity.phase === "ready") {
          restartWhenReady(launcher);
        }
      }

      return getStatus({ forceRefresh: false });
    }

    if (launcherStatus !== null && launcherStatus.activity.phase !== "idle") {
      throw new ApiError(
        409,
        "app_update_in_progress",
        "An update is already in progress.",
      );
    }

    const check = await readPublicCheck(launcher, true);
    requireNotCancelled();

    if (check === null) {
      throw new ApiError(
        409,
        "app_update_blocked",
        "Could not check the public release feed.",
      );
    }

    if (check.blocked !== null) {
      throw new ApiError(409, "app_update_blocked", check.blocked.message);
    }

    if (
      check.incoming === null ||
      !semver.gt(check.incoming.version, currentVersion())
    ) {
      throw new ApiError(
        409,
        "app_update_unavailable",
        "Omnyo is already up to date.",
      );
    }

    if (pending !== null) {
      return applyPublic(launcher, confirmInterruptingThreads, drainNewTurns);
    }

    const incoming = check.incoming;

    const target: AppUpdateTarget = {
      kind: "public",
      protocolVersion: incoming.protocolVersion,
      sha512: incoming.sha512,
      size: incoming.size,
      url: incoming.url,
      version: incoming.version,
    };

    const appliedAt = now();
    const drain = Boolean(drainNewTurns) && !confirmInterruptingThreads;

    const softDrainAt = drain
      ? appliedAt
      : softDrainAfterMs === null
        ? null
        : appliedAt + softDrainAfterMs;

    confirmedInterruptingThreads = confirmInterruptingThreads;
    decidedReadyAt = null;
    pending = {
      waitsIndefinitely: true,
      deliveryApproval: null,
      startedAt: new Date(appliedAt).toISOString(),
      stopsRunningChatsAt: appliedAt + PRIVATE_IDLE_WAIT_MS,
      targetVersion: incoming.version,
      holdOwnerId: null,
      phase: { kind: "waiting", idleWaitReason: null },
      restartDeadline: null,
      cancelling: null,
      drainNewTurns: drain,
      drainTransferToken: null,
      softDrainAt,
    };
    args.notifyChanged();

    try {
      await launcher.request({
        target,
        targetVersion: incoming.version,
        type: "apply",
      });
    } catch (error) {
      endPending();
      throw new ApiError(409, "app_update_rejected", errorMessage(error));
    }

    requireNotCancelled();

    if (drain && pending !== null) {
      pauseNewTurns();
    }

    args.logger.info(
      {
        targetVersion: incoming.version,
        stopsRunningThreads: confirmInterruptingThreads,
        drainNewTurns: drain,
      },
      confirmInterruptingThreads
        ? "Public Omnyo update forced; running chats pause and resume after the restart"
        : drain
          ? "Public Omnyo update draining; new turns paused while running chats finish"
          : "Public Omnyo update scheduled; waiting for idle chats without interrupting running work",
    );

    return getStatus({ forceRefresh: false });
  };

  const cancelPending = (
    current: PendingPrivateUpdate,
    message: string,
    errorCode?: string,
    options?: EndPendingOptions,
  ): Promise<void> => {
    if (
      options?.drainTransferToken !== undefined &&
      options.drainTransferToken !== null
    ) {
      current.drainTransferToken = options.drainTransferToken;
    }

    current.cancelling ??= cancelPendingOnce(
      current,
      message,
      errorCode,
      options,
    ).finally(() => {
      current.cancelling = null;
    });

    return current.cancelling;
  };

  const cancelPendingOnce = async (
    current: PendingPrivateUpdate,
    message: string,
    errorCode?: string,
    options?: EndPendingOptions,
  ): Promise<void> => {
    const launcher = requireLauncher();
    const initialPhase = currentPendingPhase(current);

    const ready =
      launcherStatus?.activity.phase === "ready" ||
      current.holdOwnerId !== null ||
      initialPhase.kind === "restarting" ||
      ((initialPhase.kind === "cancelling" ||
        initialPhase.kind === "recovery") &&
        initialPhase.restartRequested);

    let cancelAcknowledged =
      initialPhase.kind === "cancelling" || initialPhase.kind === "recovery"
        ? initialPhase.cancelAcknowledged
        : false;

    const restartRequested =
      initialPhase.kind === "restarting" ||
      ((initialPhase.kind === "cancelling" ||
        initialPhase.kind === "recovery") &&
        initialPhase.restartRequested);

    current.phase = {
      kind: "cancelling",
      cancelAcknowledged,
      restartRequested,
    };
    stopRestartRecheck();

    if (ready && !cancelAcknowledged) {
      try {
        await launcher.request({
          message,
          type: "cancel",
          ...(errorCode === undefined ? {} : { errorCode }),
          ...(options?.superseded === true ? { superseded: true } : {}),
        });
        cancelAcknowledged = true;
        current.phase = {
          kind: "cancelling",
          cancelAcknowledged: true,
          restartRequested,
        };
      } catch (error) {
        current.phase = {
          kind: "recovery",
          cancelled: true,
          cancelAcknowledged: false,
          restartRequested,
          message:
            current.holdOwnerId === null
              ? "Cancellation was not acknowledged. New turns remain paused until this update is recovered."
              : "Cancellation was not acknowledged. Worker admission remains held until this update is recovered.",
        };
        args.notifyChanged();
        throw new ApiError(409, "app_update_rejected", errorMessage(error));
      }
    }

    await restartAttempt;

    if (current.holdOwnerId !== null) {
      try {
        if (!args.releaseRestartHold)
          throw new Error("Worker update admission is unavailable");
        await args.releaseRestartHold(current.holdOwnerId);
        current.holdOwnerId = null;
      } catch (error) {
        current.phase = {
          kind: "recovery",
          cancelled: true,
          cancelAcknowledged,
          restartRequested,
          message:
            "The update was cancelled, but worker admission remains held. Recover the owned hold before starting new work.",
        };
        args.notifyChanged();
        throw new ApiError(409, "app_update_rejected", errorMessage(error));
      }
    }

    if (currentPendingPhase(current).kind === "cancelling") {
      current.phase = { kind: "waiting", idleWaitReason: null };
    }

    endPending(options);
  };

  const abandonPending = async (
    current: PendingPrivateUpdate,
    issue: UpdateIssue,
  ): Promise<void> => {
    if (pending !== current) return;

    args.logger.warn(issue, "Private Omnyo update abandoned");

    try {
      await cancelPending(current, issue.message, issue.code);
    } catch (error) {
      args.logger.warn(
        { error: errorMessage(error) },
        "Abandoning the private Omnyo update needs recovery",
      );
    }
  };

  const requireLauncher = (): LauncherChannel => {
    const support = resolveSupport();

    if (support.kind !== "supported" || args.launcher === null) {
      throw new ApiError(
        409,
        "app_update_unsupported",
        unsupportedMessage(support),
      );
    }

    return args.launcher;
  };

  let admission:
    | { kind: "idle" }
    | { kind: "applying"; requests: number }
    | { kind: "service-restart" } = { kind: "idle" };

  const withUpdateAdmission =
    (apply: AppUpdateService["apply"]): AppUpdateService["apply"] =>
    async (request) => {
      if (admission.kind === "service-restart") {
        throw new ApiError(
          409,
          "app_update_in_progress",
          "The background service is restarting. Try the update when it reconnects.",
        );
      }

      if (admission.kind === "idle")
        admission = { kind: "applying", requests: 0 };
      admission.requests += 1;

      try {
        return await apply(request);
      } finally {
        admission.requests -= 1;

        if (admission.requests === 0) admission = { kind: "idle" };
      }
    };

  return {
    async acknowledgeResult({ id }) {
      const launcher = requireLauncher();

      try {
        await launcher.request({ id, type: "acknowledge-result" });
      } catch (error) {
        throw new ApiError(409, "app_update_rejected", errorMessage(error));
      }

      return getStatus({ forceRefresh: false });
    },
    async tryReserveServiceRestart() {
      if (args.launcher !== null) {
        const state = await readAppUpdateStateFile(args.dataDir);

        if (state === null || state.pending !== null)
          return { kind: "updating" };
      }

      if (admission.kind === "service-restart") return { kind: "restarting" };

      if (
        admission.kind === "applying" ||
        pending !== null ||
        retargetAttempt !== null ||
        (args.launcher !== null && launcherStatus?.activity.phase !== "idle")
      ) {
        return { kind: "updating" };
      }

      const owner = { kind: "service-restart" } as const;
      admission = owner;

      return {
        kind: "reserved",
        release() {
          if (admission === owner) admission = { kind: "idle" };
        },
      };
    },
    apply: withUpdateAdmission(async (request) => {
      const { confirmInterruptingThreads, drainNewTurns } = request;
      const launcher = requireLauncher();

      if (args.mode === "private") {
        return applyPrivate(
          launcher,
          confirmInterruptingThreads,
          drainNewTurns,
        );
      }

      if (args.mode === "public") {
        return applyPublic(launcher, confirmInterruptingThreads, drainNewTurns);
      }

      if (launcherStatus !== null && launcherStatus.activity.phase !== "idle") {
        throw new ApiError(
          409,
          "app_update_in_progress",
          "An update is already in progress.",
        );
      }

      const support = resolveSupport();

      const status = await getStatus({
        forceRefresh: support.kind === "supported" && support.mode === "source",
      });

      if (status.blocked !== null) {
        throw new ApiError(409, "app_update_blocked", status.blocked.message);
      }

      const available = status.available;

      if (available === null) {
        throw new ApiError(
          409,
          "app_update_unavailable",
          "Omnyo is already up to date.",
        );
      }

      if (status.runningThreadCount > 0 && !confirmInterruptingThreads) {
        throw new ApiError(
          409,
          "threads_running",
          `${String(status.runningThreadCount)} thread${
            status.runningThreadCount === 1 ? " is" : "s are"
          } running. Updating restarts Omnyo and interrupts ${
            status.runningThreadCount === 1 ? "it" : "them"
          }.`,
          { details: { runningThreadCount: status.runningThreadCount } },
        );
      }

      const target: AppUpdateTarget | null =
        available.commit === null
          ? null
          : { commit: available.commit, kind: "source" };

      if (target === null) {
        throw new ApiError(
          409,
          "app_update_unavailable",
          "Omnyo is already up to date.",
        );
      }

      confirmedInterruptingThreads = confirmInterruptingThreads;

      try {
        await launcher.request({
          target,
          targetVersion: available.version,
          type: "apply",
        });
      } catch (error) {
        confirmedInterruptingThreads = false;
        throw new ApiError(409, "app_update_rejected", errorMessage(error));
      }

      args.logger.info(
        { targetVersion: available.version, targetCommit: available.commit },
        "In-app Omnyo update requested",
      );

      return getStatus({ forceRefresh: false });
    }),
    async cancel() {
      requireLauncher();

      const wasRetargeting =
        retargetAttempt !== null || retargetActivity !== null;

      cancellationGeneration += 1;
      retargetAborted = true;
      activeDrainTransfer = null;
      retargetActivity = null;

      if (retargetAttempt !== null) {
        await retargetAttempt;
      }

      if (pending === null) {
        if (wasRetargeting) {
          resumeNewTurns();
          args.logger.info("In-app Omnyo update cancelled");

          return getStatus({ forceRefresh: false });
        }

        throw new ApiError(
          409,
          "app_update_not_draining",
          "No update is waiting to restart.",
        );
      }

      pending.drainTransferToken = null;
      await cancelPending(pending, "The update was cancelled.");

      args.logger.info("In-app Omnyo update cancelled");

      return getStatus({ forceRefresh: false });
    },
    dispose() {
      cancellationGeneration += 1;
      retargetAborted = true;
      stopRestartRecheck();
      unsubscribeStatus();
      unsubscribeDisconnect();
      args.launcher?.dispose();
    },
    getCurrentCommit() {
      if (launcherStatus === null) return args.currentCommit;

      return launcherStatus.current.kind === "source"
        ? launcherStatus.current.commit
        : (launcherStatus.current.commit ?? args.currentCommit);
    },
    getStatus,
  };
}
