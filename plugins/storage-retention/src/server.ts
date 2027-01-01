import { createStorage } from "./storage.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { storageRpc } from "./contract.js";
import { createService } from "./service.js";
import { registerCli } from "./cli.js";
import { managedRpc } from "./managed-contract.js";
import { createManagedService } from "./managed-service.js";
import { registerManagedAgent } from "./managed-agent.js";
import { housekeepingRpc } from "./housekeeping-contract.js";
import { createHousekeepingService } from "./housekeeping-service.js";

import {
  registerWorktrees,
  type WorktreeAccess,
  type Worktrees,
} from "./worktrees/server.js";

const ARCHIVE_CLEANUP_RAN_AT_KEY = "archiveStorageCleanupRanAt";

const ARCHIVE_CLEANUP_INTERVAL_MS = 24 * 60 * 60_000;

function registerRecoveryService(
  api: PluginApi,
  name: string,
  recover: (signal: AbortSignal, hostId?: string) => Promise<unknown>,
  onHostChanged?: (event: { id?: string; changes: readonly string[] }) => void,
) {
  api.background.service(name, {
    async start(serviceSignal) {
      if (serviceSignal.aborted) return;

      const run = new AbortController();
      const signal = AbortSignal.any([serviceSignal, run.signal]);

      const unsubscribeHost = api.sdk.subscribe({
        event: "host:changed",
        callback: (event) => {
          if (onHostChanged) return onHostChanged(event);

          if (event.changes.includes("host-connected"))
            return recover(signal, event.id);
        },
      });

      const unsubscribeConnection = api.sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected" && event.reconnected)
            return recover(signal);
        },
      });

      try {
        await recover(signal);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else
            signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        run.abort();
        unsubscribeHost();
        unsubscribeConnection();
      }
    },
  });
}

export default function plugin(api: PluginApi) {
  const service = createService(api);
  const managed = createManagedService(api);
  registerManagedAgent(api, managed);

  let worktreesRef: Worktrees | null = null;

  const housekeeping = createHousekeepingService(api, {
    reconcileManaged: (hostId) => managed.reconcile(undefined, hostId),
    reconcileWorktrees: async (hostId, mode) => {
      if (worktreesRef === null) {
        return {
          name: "worktrees",
          state: "complete",
          reason: "skipped_not_due: worktrees-not-initialized",
          items: 0,
          bytes: 0,
        };
      }

      if (mode === "preview") {
        const snapshot = worktreesRef.status().snapshot;

        if (!snapshot) {
          return {
            name: "worktrees",
            state: "complete",
            reason: "skipped_not_due: no-saved-worktree-scan",
            items: 0,
            bytes: 0,
          };
        }

        const issues = snapshot.issues.length;

        return {
          name: "worktrees",
          state: "complete",
          reason:
            issues > 0
              ? `native-ts-preview (${issues} scan ${issues === 1 ? "issue" : "issues"})`
              : "skipped_not_due: native-ts-preview-clean",
          items: 0,
          bytes: 0,
        };
      }

      const inventory = await worktreesRef.scan(hostId);
      const issues = inventory.issues.length;

      return {
        name: "worktrees",
        state: "complete",
        reason:
          issues > 0
            ? `native-ts-scan (${issues} scan ${issues === 1 ? "issue" : "issues"})`
            : "skipped_not_due: native-ts-scan-clean",
        items: 0,
        bytes: 0,
      };
    },
  });

  api.rpc.register(housekeepingRpc, {
    housekeepingHealth: () => housekeeping.health(),
    housekeepingStatus: () => housekeeping.status(),
    housekeepingRun: (input) => housekeeping.run(input),
    housekeepingPreview: (input) => housekeeping.preview(input),
    housekeepingAdapterPreview: (input) => housekeeping.adapterPreview(input),
    housekeepingAdapterAdopt: (input) => housekeeping.adapterAdopt(input),
    housekeepingAdapterRemove: (input) => housekeeping.adapterRemove(input),
  });
  api.background.schedule("housekeeping", "* * * * *", () =>
    housekeeping.reconcile(),
  );
  registerRecoveryService(api, "housekeeping-recovery", (_signal, hostId) =>
    housekeeping.reconcile(hostId),
  );
  api.rpc.register(managedRpc, {
    managedState: () => managed.state(),
    managedRequest: (input, context) =>
      managed.request(input, context.experimental_signal),
  });

  for (const event of [
    "thread.archived",
    "thread.deleted",
    "thread.unarchived",
    "thread.idle",
  ] as const)
    api.events.on(event, async ({ thread }) => {
      await managed.lifecycle(event, thread);
    });
  api.background.schedule("managed-scratch-cleanup", "7 * * * *", async () => {
    await managed.reconcile();
  });
  registerRecoveryService(api, "managed-scratch-recovery", (signal, hostId) => {
    managed.startParticipantMonitor(signal);

    return managed.reconcile(signal, hostId);
  });

  const devCleanupEnabled = async () =>
    (await service.state()).policy.deleteDevDataOnCheckoutRemoval;

  const worktreeAccess: WorktreeAccess = {
    scan: (hostId) => worktrees.scan(hostId),
    removeFolders: (hostId, items) => worktrees.removeFolders(hostId, items),
  };

  const storage = createStorage(api, devCleanupEnabled, worktreeAccess, {
    isThreadProtected: (hostId, rootPath, threadId) => {
      const sep = rootPath.includes("\\") ? "\\" : "/";

      return managed.hasKeeperInDirectory(
        hostId,
        rootPath.replace(/[\\/]+$/u, "") + sep + threadId,
      );
    },
  });

  const worktrees = registerWorktrees(api, (hostId, paths) =>
    storage.forgetExternalWorktrees(hostId, paths),
  );

  worktreesRef = worktrees;

  api.events.on("experimental_environment.removed", ({ removal }) =>
    removal.hostId === null
      ? undefined
      : storage.cleanDevelopmentStorage(removal.hostId),
  );
  api.background.schedule(
    "development-storage-cleanup",
    "0 * * * *",
    storage.reconcileDevelopmentStorage,
  );
  registerRecoveryService(
    api,
    "development-storage-recovery",
    () => storage.reconcileDevelopmentStorage(),
    (event) => {
      if (event.changes.includes("host-connected"))
        void (event.id === undefined
          ? storage.reconcileDevelopmentStorage()
          : storage.reconcileHostDevelopmentStorage(event.id));

      if (
        event.changes.includes("host-connected") ||
        event.changes.includes("host-disconnected")
      )
        api.realtime.publish("changed", null);
    },
  );

  const cleanupEnabled = async () =>
    (await service.state()).policy.deleteStorageOnArchive;

  api.events.on("thread.archived", async ({ thread }) => {
    if (
      thread.archivedAt === null ||
      thread.pinnedAt !== null ||
      thread.shelvedAt !== null ||
      !(await cleanupEnabled())
    )
      return;
    storage.queueArchivedStorage(thread.id, thread.archivedAt);
  });

  for (const event of ["thread.unarchived", "thread.deleted"] as const)
    api.events.on(event, ({ thread }) =>
      storage.cancelArchivedStorage(thread.id),
    );
  api.background.schedule("archive-storage-cleanup", "23 * * * *", async () => {
    const ranAt = await api.storage.kv.get(ARCHIVE_CLEANUP_RAN_AT_KEY);

    if (
      typeof ranAt === "number" &&
      Date.now() - ranAt < ARCHIVE_CLEANUP_INTERVAL_MS
    )
      return;
    await api.storage.kv.set(ARCHIVE_CLEANUP_RAN_AT_KEY, Date.now());
    await storage.clearPendingArchives(cleanupEnabled);
  });
  api.rpc.register(storageRpc, {
    startEntryCleanup: storage.startEntryCleanup,
    entryCleanup: storage.entryCleanup,
    startCleanup: storage.startCleanup,
    hosts: () => storage.hosts(),
    host: storage.host,
    scanHost: storage.scanHost,
    scanAll: () => storage.scanAll(),
    removeOrphans: (input) => storage.removeOrphans(input),
    clearLargeFiles: storage.clearLargeFiles,
    startClearLargeFiles: storage.startClearLargeFiles,
    retryWorktreeCleanup: (input) => storage.retryWorktreeCleanup(input),
    clearThread: storage.clearThread,
    clearArchivedFiles: storage.clearArchivedFiles,
    startClearArchivedFiles: storage.startClearArchivedFiles,
    removeDevInstances: (input) => storage.removeDevInstances(input),
    removeExternalWorktrees: (input) => storage.removeExternalWorktrees(input),
    startRemoveExternalWorktree: storage.startRemoveExternalWorktree,
    state: () => service.state(),
    preview: (policy) => service.preview(policy),
    configure: (policy) => service.configure(policy),
  });
  registerCli(api, service, storage, managed, housekeeping, worktrees);
  api.background.schedule("retention", "37 * * * *", () => service.sweep());
}
