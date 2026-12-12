import { reportPluginUpdatePhase } from "./plugin-update-progress.js";
import { PLUGIN_SDK_VERSION } from "@omnyo/domain";
import {
  getInstalledPlugin,
  getPluginArtifact,
  getPluginStateSnapshot,
  listIncompletePluginRollbackSnapshots,
  setInstalledPluginLastFailure,
  setPluginStateSnapshotRollbackPending,
  setPluginStateSnapshotStatus,
  upsertInstalledPlugin,
  type DbConnection,
  type InstalledPluginRow,
  type PluginExactResolution,
  type PluginSourceIntent,
  type PluginStateSnapshotRow,
} from "@omnyo/db";
import {
  createPluginStateSnapshotOnDisk,
  readPluginSnapshotRegistration,
  restorePluginHostStateSnapshot,
  restorePluginStateSnapshot,
} from "./plugin-state-snapshot.js";
import {
  garbageCollectPluginArtifacts,
  pluginArtifactStorageRoot,
} from "./plugin-artifact-gc.js";
import type { PluginRuntimeStatus } from "@omnyo/server-contract";
import type { PluginSubsystemContext } from "./plugin-service-internal.js";
import type { PluginManifest } from "./manifest.js";
import { ApiError } from "../../errors.js";
import { isServerRestartDraining } from "../system/server-update-drain.js";

export function pluginRestartConflict(db: DbConnection): ApiError | null {
  return isServerRestartDraining(db)
    ? new ApiError(
        409,
        "app_update_in_progress",
        "The runtime is restarting or draining for an update. Retry the plugin operation after the restart finishes.",
      )
    : null;
}

export class PluginActivationRolledBackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginActivationRolledBackError";
  }
}

export function createPluginActivation(context: PluginSubsystemContext) {
  const {
    deps,
    now,
    artifactRetentionMs,
    stabilizationWindowMs,
    scheduleStabilizationWindow,
    stabilizingPluginIds,
    statuses,
    statusListeners,
    withArtifactLock,
    withLifecycleLock,
    disposeOne,
    disposeForReplacement,
    loadOne,
    syncCliSkill,
    notifyPluginsChanged,
  } = context;

  const restoreRegistration = (row: InstalledPluginRow) =>
    context.registration.restoreRegistration(row);

  const provenanceForRow = (row: InstalledPluginRow) =>
    context.registration.provenanceForRow(row);

  const registrationMatchesForActivation = (
    current: InstalledPluginRow,
    expected: InstalledPluginRow,
  ) => context.registration.registrationMatchesForActivation(current, expected);

  const emptyPluginUpdateState = () =>
    context.registration.emptyPluginUpdateState();

  const sourceFingerprint = (row: InstalledPluginRow) =>
    context.registration.sourceFingerprint(row);

  const logger = deps.logger;

  function requireRollbackMetadata(snapshot: PluginStateSnapshotRow) {
    if (
      snapshot.rollbackCandidateVersion === null ||
      snapshot.rollbackSourceFingerprint === null ||
      snapshot.rollbackCoreVersion === null ||
      snapshot.rollbackSdkVersion === null ||
      snapshot.rollbackDetail === null
    ) {
      throw new Error(
        `plugin rollback snapshot ${snapshot.id} is missing rollback metadata`,
      );
    }

    return {
      candidateVersion: snapshot.rollbackCandidateVersion,
      sourceFingerprint: snapshot.rollbackSourceFingerprint,
      coreVersion: snapshot.rollbackCoreVersion,
      sdkVersion: snapshot.rollbackSdkVersion,
      detail: snapshot.rollbackDetail,
    };
  }

  async function recoverRollbackWithinLifecycle(
    snapshotId: string,
    phase: "startup" | "activation",
  ): Promise<void> {
    const snapshot = getPluginStateSnapshot(deps.db, snapshotId);

    if (snapshot === undefined) {
      throw new Error(`plugin rollback snapshot disappeared: ${snapshotId}`);
    }

    const rollback = requireRollbackMetadata(snapshot);

    const previousRegistration = await readPluginSnapshotRegistration({
      db: deps.db,
      snapshotId,
    });

    if (previousRegistration.id !== snapshot.pluginId) {
      throw new Error(
        `plugin rollback snapshot ${snapshot.id} registration id does not match`,
      );
    }

    await disposeOne(snapshot.pluginId);
    await restorePluginStateSnapshot({
      db: deps.db,
      dataDir: deps.dataDir,
      snapshotId,
      now: now(),
    });
    await deps.afterPluginRollbackStateRestored?.({
      pluginId: snapshot.pluginId,
      snapshotId,
    });
    restoreRegistration(previousRegistration);

    if (
      !setInstalledPluginLastFailure(deps.db, snapshot.pluginId, {
        version: rollback.candidateVersion,
        detail: rollback.detail,
        at: now(),
      })
    ) {
      throw new Error(
        `plugin "${snapshot.pluginId}" disappeared during rollback`,
      );
    }

    const previous = getInstalledPlugin(deps.db, snapshot.pluginId);

    const reconcilePublicBuiltinBeforeLoad =
      phase === "startup" &&
      previous?.sourceKind === "builtin" &&
      previous.activeArtifactId !== null &&
      getPluginArtifact(deps.db, previous.activeArtifactId)?.bundledRootDir ===
        null;

    if (previous !== undefined && !reconcilePublicBuiltinBeforeLoad) {
      await loadOne(previous);
      const runtime = statuses.get(snapshot.pluginId);

      if (runtime?.status === "error") {
        throw new Error(
          `plugin "${snapshot.pluginId}" failed to reload during rollback: ${runtime.detail ?? "unknown error"}`,
        );
      }
    }

    await restorePluginHostStateSnapshot({ db: deps.db, snapshotId });

    if (!setPluginStateSnapshotStatus(deps.db, snapshotId, "restored", now())) {
      throw new Error(`plugin rollback snapshot disappeared: ${snapshotId}`);
    }
  }

  async function recoverIncompletePluginRollbacks(): Promise<void> {
    for (const snapshot of listIncompletePluginRollbackSnapshots(deps.db)) {
      const artifact = getPluginArtifact(deps.db, snapshot.toArtifactId);

      const artifactLockKey =
        (artifact === undefined ? null : pluginArtifactStorageRoot(artifact)) ??
        snapshot.snapshotPath;

      await withArtifactLock(artifactLockKey, () =>
        withLifecycleLock(snapshot.pluginId, () =>
          recoverRollbackWithinLifecycle(snapshot.id, "startup"),
        ),
      );
    }
  }

  async function activateManagedUpdate(args: {
    row: InstalledPluginRow;
    rootDir: string;
    manifest: PluginManifest;
    source: string;
    sourceIntent: PluginSourceIntent;
    exactResolution: PluginExactResolution;
    artifactId: string;
    canActivate?: () => boolean;
    beforePersist?: () => Promise<void>;
  }): Promise<boolean> {
    const provenance = provenanceForRow(args.row);

    const candidateVersion =
      args.exactResolution.kind === "npm"
        ? args.exactResolution.version
        : args.exactResolution.kind === "git"
          ? args.exactResolution.commit
          : args.manifest.version;

    const activated = await withLifecycleLock(args.row.id, async () => {
      if (args.canActivate?.() === false) return false;

      if (isServerRestartDraining(deps.db))
        throw new Error(
          "The runtime is restarting. Update the plugin after it finishes.",
        );
      const beforeDispose = getInstalledPlugin(deps.db, args.row.id);

      if (
        beforeDispose === undefined ||
        !registrationMatchesForActivation(beforeDispose, args.row)
      ) {
        throw new Error(
          `plugin "${args.row.id}" registration changed during update`,
        );
      }

      await disposeForReplacement(args.row.id);
      const snapshotNow = now();
      let snapshot: Awaited<ReturnType<typeof createPluginStateSnapshotOnDisk>>;

      try {
        snapshot = await createPluginStateSnapshotOnDisk({
          db: deps.db,
          dataDir: deps.dataDir,
          pluginId: args.row.id,
          fromArtifactId: args.row.activeArtifactId,
          toArtifactId: args.artifactId,
          now: snapshotNow,
          retainedUntil: snapshotNow + artifactRetentionMs,
          previousRegistration: args.row,
        });
      } catch (error) {
        const previous = getInstalledPlugin(deps.db, args.row.id);

        if (previous) await loadOne(previous);
        throw error;
      }

      let pointerWritten = false;

      try {
        reportPluginUpdatePhase("activating");
        await args.beforePersist?.();
        const beforeWrite = getInstalledPlugin(deps.db, args.row.id);

        if (
          beforeWrite === undefined ||
          !registrationMatchesForActivation(beforeWrite, args.row)
        ) {
          throw new Error(
            `plugin "${args.row.id}" registration changed during activation`,
          );
        }

        if (isServerRestartDraining(deps.db))
          throw new Error(
            "The runtime is restarting. Update the plugin after it finishes.",
          );

        upsertInstalledPlugin(deps.db, {
          id: args.row.id,
          source: args.source,
          provenance,
          sourceIntent: args.sourceIntent,
          exactResolution: args.exactResolution,
          updateState: emptyPluginUpdateState(),
          activeArtifactId: args.artifactId,
          rootDir: args.rootDir,
          version: args.manifest.version,
          enabled: args.row.enabled,
          enabledFollowsDefault: args.row.enabledFollowsDefault,
        });
        pointerWritten = true;
        const current = getInstalledPlugin(deps.db, args.row.id);
        stabilizingPluginIds.add(args.row.id);

        if (current) await loadOne(current);
        const immediate = statuses.get(args.row.id);

        if (immediate?.status === "error") {
          throw new Error(immediate.detail ?? "plugin failed to load");
        }

        if (stabilizationWindowMs > 0) {
          reportPluginUpdatePhase("checking");

          const failure = await new Promise<string | null>((resolveFailure) => {
            let cancelWindow = () => {};

            const listener = (
              status: PluginRuntimeStatus,
              detail: string | null,
            ) => {
              if (status !== "error") return;
              cancelWindow();
              const currentListeners = statusListeners.get(args.row.id);
              currentListeners?.delete(listener);

              if (currentListeners?.size === 0) {
                statusListeners.delete(args.row.id);
              }

              resolveFailure(detail ?? "plugin entered error status");
            };

            let listeners = statusListeners.get(args.row.id);

            if (listeners === undefined) {
              listeners = new Set();
              statusListeners.set(args.row.id, listeners);
            }

            listeners.add(listener);
            cancelWindow = scheduleStabilizationWindow(
              stabilizationWindowMs,
              () => {
                listeners.delete(listener);

                if (listeners.size === 0) statusListeners.delete(args.row.id);
                resolveFailure(null);
              },
            );
            const currentStatus = statuses.get(args.row.id);

            if (currentStatus?.status === "error") {
              listener(currentStatus.status, currentStatus.detail);
            }
          });

          if (failure !== null) throw new Error(failure);
        }
      } catch (error) {
        if (!pointerWritten) {
          const previous = getInstalledPlugin(deps.db, args.row.id);

          if (previous) await loadOne(previous);
          throw error;
        }

        const detail = error instanceof Error ? error.message : String(error);

        if (
          !setPluginStateSnapshotRollbackPending(deps.db, snapshot.id, {
            candidateVersion,
            sourceFingerprint: sourceFingerprint(args.row),
            coreVersion: deps.appVersion,
            sdkVersion: PLUGIN_SDK_VERSION,
            detail,
            updatedAt: now(),
          })
        ) {
          throw new Error(
            `plugin rollback snapshot ${snapshot.id} could not be marked pending`,
          );
        }

        reportPluginUpdatePhase("rolling-back");
        await recoverRollbackWithinLifecycle(snapshot.id, "activation");
        throw new PluginActivationRolledBackError(
          `activation of ${args.manifest.version} failed and was rolled back: ${detail}; run apply update again to retry explicitly`,
        );
      } finally {
        stabilizingPluginIds.delete(args.row.id);
      }

      return true;
    });

    if (!activated) return false;
    await syncCliSkill();
    notifyPluginsChanged();

    return true;
  }

  async function runArtifactGc(): Promise<void> {
    await garbageCollectPluginArtifacts({
      db: deps.db,
      dataDir: deps.dataDir,
      now: now(),
      retentionMs: artifactRetentionMs,
      warn: (message) => logger.warn(message),
    });
  }

  return {
    activateManagedUpdate,
    recoverIncompletePluginRollbacks,
    runArtifactGc,
  };
}
