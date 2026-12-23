export const DEEP_IDLE_MEMORY_SHRINK_MS = 15 * 60_000;

export const SOFT_MEMORY_SHRINK_MS = 5 * 60_000;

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
  softShrinkMs?: number;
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
  const softShrinkMs = args.softShrinkMs ?? SOFT_MEMORY_SHRINK_MS;
  let lastActivityAt = now();
  let lastSoftShrinkAt = lastActivityAt;
  let shrunkForIdleWindow = false;

  function markActivity(): void {
    lastActivityAt = now();
    shrunkForIdleWindow = false;
  }

  function shrinkDatabases(currentNow: number): void {
    if (args.db.$client.open) {
      try {
        args.db.$client.pragma("shrink_memory");
      } catch {}
    }

    try {
      args.shrinkPluginDatabases();
    } catch {}

    lastSoftShrinkAt = currentNow;
  }

  return {
    markActivity,
    maybeRun(): boolean {
      const currentNow = now();
      const runningThreads = args.countRunningThreads();

      if (runningThreads > 0) {
        markActivity();
      } else if (
        !shrunkForIdleWindow &&
        currentNow - lastActivityAt >= idleMs
      ) {
        shrinkDatabases(currentNow);
        shrunkForIdleWindow = true;

        return true;
      }

      if (currentNow - lastSoftShrinkAt >= softShrinkMs) {
        shrinkDatabases(currentNow);

        return true;
      }

      return false;
    },
  };
}
