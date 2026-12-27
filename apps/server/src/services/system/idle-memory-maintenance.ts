export const DEEP_IDLE_MEMORY_SHRINK_MS = 15 * 60_000;

export const SOFT_MEMORY_SHRINK_MS = 2 * 60_000;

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

export type IdleMemoryMaintenanceAction =
  | { kind: "none" }
  | { kind: "deep-idle-shrink"; shrunkPluginDatabases: number }
  | { kind: "soft-shrink"; shrunkPluginDatabases: number };

type IdleMemoryMaintenanceState =
  | { phase: "active"; lastActivityAt: number; lastSoftShrinkAt: number }
  | { phase: "idle-pending"; lastActivityAt: number; lastSoftShrinkAt: number }
  | { phase: "idle-shrunk"; lastActivityAt: number; lastSoftShrinkAt: number };

export interface IdleMemoryMaintenance {
  markActivity(): void;
  maybeRun(): boolean;
  runStep(): IdleMemoryMaintenanceAction;
}

export function createIdleMemoryMaintenance(
  args: CreateIdleMemoryMaintenanceArgs,
): IdleMemoryMaintenance {
  const now = args.now ?? Date.now;
  const idleMs = args.idleMs ?? DEEP_IDLE_MEMORY_SHRINK_MS;
  const softShrinkMs = args.softShrinkMs ?? SOFT_MEMORY_SHRINK_MS;
  const initialNow = now();

  let state: IdleMemoryMaintenanceState = {
    phase: "idle-pending",
    lastActivityAt: initialNow,
    lastSoftShrinkAt: initialNow,
  };

  function markActivity(): void {
    state = {
      phase: "active",
      lastActivityAt: now(),
      lastSoftShrinkAt: state.lastSoftShrinkAt,
    };
  }

  function shrinkDatabases(currentNow: number): number {
    if (args.db.$client.open) {
      try {
        args.db.$client.pragma("shrink_memory");
      } catch {}
    }

    let shrunkPluginDatabases = 0;

    try {
      shrunkPluginDatabases = args.shrinkPluginDatabases();
    } catch {}

    state = {
      ...state,
      lastSoftShrinkAt: currentNow,
    };

    return shrunkPluginDatabases;
  }

  function runStep(): IdleMemoryMaintenanceAction {
    const currentNow = now();
    const runningThreads = args.countRunningThreads();

    if (runningThreads > 0) {
      state = {
        phase: "active",
        lastActivityAt: currentNow,
        lastSoftShrinkAt: state.lastSoftShrinkAt,
      };
    } else if (state.phase === "active") {
      state = {
        phase: "idle-pending",
        lastActivityAt: state.lastActivityAt,
        lastSoftShrinkAt: state.lastSoftShrinkAt,
      };
    }

    if (
      state.phase === "idle-pending" &&
      currentNow - state.lastActivityAt >= idleMs
    ) {
      const shrunkPluginDatabases = shrinkDatabases(currentNow);
      state = {
        phase: "idle-shrunk",
        lastActivityAt: state.lastActivityAt,
        lastSoftShrinkAt: currentNow,
      };

      return { kind: "deep-idle-shrink", shrunkPluginDatabases };
    }

    if (currentNow - state.lastSoftShrinkAt >= softShrinkMs) {
      const shrunkPluginDatabases = shrinkDatabases(currentNow);

      return { kind: "soft-shrink", shrunkPluginDatabases };
    }

    return { kind: "none" };
  }

  return {
    markActivity,
    runStep,
    maybeRun(): boolean {
      return runStep().kind !== "none";
    },
  };
}
