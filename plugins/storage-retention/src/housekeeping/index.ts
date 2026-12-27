import type {
  HousekeepingBudget,
  HousekeepingStage,
} from "../housekeeping-contract.js";
import {
  runAppleSimulatorsAndDevtoolsStage,
  type AppleSimulatorsOptions,
} from "./apple-simulators-and-devtools.js";
import { runClosedLogsStage, type ClosedLogsOptions } from "./closed-logs.js";
import { runDevCachesStage, type DevCachesOptions } from "./dev-caches.js";
import { runDiskWatchStage, type DiskWatchOptions } from "./disk-watch.js";
import { runDockerStage, type DockerStageOptions } from "./docker.js";
import {
  createDefaultStageContext,
  NATIVE_HOUSEKEEPING_STAGES,
  remainingMs,
  toHousekeepingStage,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

export {
  NATIVE_HOUSEKEEPING_STAGES,
  toHousekeepingStage,
  createDefaultHasOpenFiles,
  createDefaultStageContext,
  type CommandResult,
  type NativeHousekeepingStageName,
  type NativeStageContext,
  type NativeStageOutcome,
} from "./types.js";

export { runDevCachesStage, type DevCachesOptions } from "./dev-caches.js";

export { runDockerStage, type DockerStageOptions } from "./docker.js";

export {
  runAppleSimulatorsAndDevtoolsStage,
  type AppleSimulatorsOptions,
} from "./apple-simulators-and-devtools.js";

export { runClosedLogsStage, type ClosedLogsOptions } from "./closed-logs.js";

export {
  runDiskWatchStage,
  deduplicateRoots,
  scheduleRoots,
  type DiskWatchOptions,
  type DiskWatchMeasurement,
} from "./disk-watch.js";

export interface NativeHousekeepingOptions {
  mode: "preview" | "apply";
  budget: HousekeepingBudget;
  deadlineMs?: number;
  now?: () => number;
  context?: Partial<NativeStageContext>;
  devCaches?: DevCachesOptions;
  docker?: DockerStageOptions;
  appleSimulators?: AppleSimulatorsOptions;
  closedLogs?: ClosedLogsOptions;
  diskWatch?: DiskWatchOptions;
  onStage?: (stage: HousekeepingStage) => Promise<void> | void;
}

export async function runNativeHousekeepingStages(
  options: NativeHousekeepingOptions,
): Promise<HousekeepingStage[]> {
  const ctx = createDefaultStageContext({
    ...options.context,
    mode: options.mode,
    budget: options.budget,
    deadlineMs: options.deadlineMs,
    now: options.now,
  });

  const results: HousekeepingStage[] = [];
  let remainingItems = options.budget.maxItems;
  let remainingBytes = options.budget.maxBytes;

  for (const name of NATIVE_HOUSEKEEPING_STAGES) {
    if (remainingMs(ctx) <= 0) {
      const deferred = toHousekeepingStage(name, {
        status: "deferred",
        reason: "No wall-clock budget remained for this native stage.",
      });

      results.push(deferred);
      await options.onStage?.(deferred);
      continue;
    }

    const stageCtx: NativeStageContext = {
      ...ctx,
      budget: {
        maxItems: Math.max(0, remainingItems),
        maxBytes: Math.max(0, remainingBytes),
        budgetSeconds: Math.max(0, Math.ceil(remainingMs(ctx) / 1000)),
      },
    };

    let outcome: NativeStageOutcome;

    try {
      switch (name) {
        case "dev-caches":
          outcome = await runDevCachesStage(stageCtx, options.devCaches);
          break;
        case "docker":
          outcome = await runDockerStage(stageCtx, options.docker);
          break;
        case "apple-simulators-and-devtools":
          outcome = await runAppleSimulatorsAndDevtoolsStage(
            stageCtx,
            options.appleSimulators,
          );
          break;
        case "closed-logs":
          outcome = await runClosedLogsStage(stageCtx, options.closedLogs);
          break;
        case "disk-watch":
          outcome = (await runDiskWatchStage(stageCtx, options.diskWatch))
            .outcome;
          break;
      }
    } catch (error) {
      outcome = {
        status: "failed",
        reason: (error instanceof Error ? error.message : String(error)).slice(
          0,
          300,
        ),
        items: 0,
        bytes: 0,
      };
    }

    const stage = toHousekeepingStage(name, outcome);

    remainingItems = Math.max(0, remainingItems - (stage.items ?? 0));
    remainingBytes = Math.max(0, remainingBytes - (stage.bytes ?? 0));
    results.push(stage);
    await options.onStage?.(stage);
  }

  return results;
}
