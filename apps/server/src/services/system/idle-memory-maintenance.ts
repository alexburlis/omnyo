export const DEEP_IDLE_MEMORY_SHRINK_MS = 15 * 60_000;

interface ShrinkableSqliteClient {
  open: boolean;
  pragma(source: string): unknown;
}

export interface CreateIdleMemoryMaintenanceArgs {
  db: { $client: ShrinkableSqliteClient };
  countRunningThreads: () => number;
  shrinkPluginDatabases: () => number;
  now?: () => number;
  idleMs?: number;
}

export interface IdleMemoryMaintenance {
  markActivity(): void;
  maybeRun(): boolean;
}

export function createIdleMemoryMaintenance(
  args: CreateIdleMemoryMaintenanceArgs,
): IdleMemoryMaintenance {
  const now = args.now ?? Date.now;
  const idleMs = args.idleMs ?? DEEP_IDLE_MEMORY_SHRINK_MS;
  let lastActivityAt = now();
  let shrunkForIdleWindow = false;

  function markActivity(): void {
    lastActivityAt = now();
    shrunkForIdleWindow = false;
  }

  return {
    markActivity,
    maybeRun(): boolean {
      if (shrunkForIdleWindow) return false;

      if (args.countRunningThreads() > 0) {
        markActivity();

        return false;
      }

      if (now() - lastActivityAt < idleMs) return false;

      if (args.db.$client.open) {
        try {
          args.db.$client.pragma("shrink_memory");
        } catch {}
      }

      try {
        args.shrinkPluginDatabases();
      } catch {}

      shrunkForIdleWindow = true;

      return true;
    },
  };
}
