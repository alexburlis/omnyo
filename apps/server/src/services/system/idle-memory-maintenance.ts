import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { trimLatestThreadStateCache, type DbConnection } from "@omnyo/db";
import { trimThreadContextCatalogs } from "../threads/context-catalog.js";
import { runEventLoopWorkSync } from "./event-loop-work.js";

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
  listPluginDatabases?: () => Iterable<ShrinkableSqliteClient>;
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
  runStepAsync(): Promise<IdleMemoryMaintenanceAction>;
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

  let asyncInFlight = false;

  function markActivity(): void {
    state = {
      phase: "active",
      lastActivityAt: now(),
      lastSoftShrinkAt: state.lastSoftShrinkAt,
    };
  }

  function shrinkMainDatabase(): void {
    if (args.db.$client.open) {
      try {
        runEventLoopWorkSync("idle-memory:shrink", () => {
          args.db.$client.pragma("shrink_memory");
        });
      } catch {}
    }
  }

  function trimCatalogs(currentNow: number): void {
    try {
      trimThreadContextCatalogs({ maxAgeMs: idleMs, now: currentNow });
    } catch {}

    try {
      trimLatestThreadStateCache(args.db as DbConnection);
    } catch {}
  }

  function shrinkDatabases(
    currentNow: number,
    options: { shrinkMainDb: boolean },
  ): number {
    if (options.shrinkMainDb) {
      shrinkMainDatabase();
    }

    trimCatalogs(currentNow);

    let shrunkPluginDatabases = 0;

    try {
      shrunkPluginDatabases = runEventLoopWorkSync("idle-memory:shrink", () =>
        args.shrinkPluginDatabases(),
      );
    } catch {}

    state = {
      ...state,
      lastSoftShrinkAt: currentNow,
    };

    return shrunkPluginDatabases;
  }

  async function shrinkDatabasesAsync(
    currentNow: number,
    options: { shrinkMainDb: boolean },
  ): Promise<number> {
    if (options.shrinkMainDb) {
      shrinkMainDatabase();
    }

    trimCatalogs(currentNow);

    let shrunkPluginDatabases = 0;

    if (args.listPluginDatabases !== undefined) {
      for (const pluginDb of args.listPluginDatabases()) {
        await nextEventLoopTurn();

        if (!pluginDb.open) continue;

        try {
          runEventLoopWorkSync("idle-memory:shrink", () => {
            pluginDb.pragma("shrink_memory");
          });
          shrunkPluginDatabases += 1;
        } catch {}
      }
    } else {
      await nextEventLoopTurn();

      try {
        shrunkPluginDatabases = runEventLoopWorkSync("idle-memory:shrink", () =>
          args.shrinkPluginDatabases(),
        );
      } catch {}
    }

    state = {
      ...state,
      lastSoftShrinkAt: currentNow,
    };

    return shrunkPluginDatabases;
  }

  function decideAction(): {
    action: "none" | "deep-idle-shrink" | "soft-shrink";
    currentNow: number;
    runningThreads: number;
  } {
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
      return { action: "deep-idle-shrink", currentNow, runningThreads };
    }

    if (currentNow - state.lastSoftShrinkAt >= softShrinkMs) {
      return { action: "soft-shrink", currentNow, runningThreads };
    }

    return { action: "none", currentNow, runningThreads };
  }

  function runStep(): IdleMemoryMaintenanceAction {
    const { action, currentNow, runningThreads } = decideAction();

    if (action === "deep-idle-shrink") {
      const shrunkPluginDatabases = shrinkDatabases(currentNow, {
        shrinkMainDb: true,
      });

      state = {
        phase: "idle-shrunk",
        lastActivityAt: state.lastActivityAt,
        lastSoftShrinkAt: currentNow,
      };

      return { kind: "deep-idle-shrink", shrunkPluginDatabases };
    }

    if (action === "soft-shrink") {
      const shrunkPluginDatabases = shrinkDatabases(currentNow, {
        shrinkMainDb: runningThreads === 0,
      });

      return { kind: "soft-shrink", shrunkPluginDatabases };
    }

    return { kind: "none" };
  }

  async function runStepAsync(): Promise<IdleMemoryMaintenanceAction> {
    if (asyncInFlight) {
      return { kind: "none" };
    }

    asyncInFlight = true;

    try {
      const { action, currentNow, runningThreads } = decideAction();

      if (action === "deep-idle-shrink") {
        const shrunkPluginDatabases = await shrinkDatabasesAsync(currentNow, {
          shrinkMainDb: true,
        });

        state = {
          phase: "idle-shrunk",
          lastActivityAt: state.lastActivityAt,
          lastSoftShrinkAt: currentNow,
        };

        return { kind: "deep-idle-shrink", shrunkPluginDatabases };
      }

      if (action === "soft-shrink") {
        const shrunkPluginDatabases = await shrinkDatabasesAsync(currentNow, {
          shrinkMainDb: runningThreads === 0,
        });

        return { kind: "soft-shrink", shrunkPluginDatabases };
      }

      return { kind: "none" };
    } finally {
      asyncInFlight = false;
    }
  }

  return {
    markActivity,
    runStep,
    runStepAsync,
    maybeRun(): boolean {
      return runStep().kind !== "none";
    },
  };
}
