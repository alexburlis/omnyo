import { z } from "zod";

export const MACHINE_PING_MS = 5_000;

export const MACHINE_STALE_MS = 3 * MACHINE_PING_MS;

export const MACHINE_HISTORY_MS = 15 * 60_000;

export const MACHINE_HISTORY_COUNT = MACHINE_HISTORY_MS / MACHINE_PING_MS;

const percent = z.number().min(0).max(100).nullable();

const bytes = z.number().int().nonnegative().nullable();

export const memoryPressureLevelSchema = z.enum([
  "normal",
  "warning",
  "critical",
]);

export type MemoryPressureLevel = z.infer<typeof memoryPressureLevelSchema>;

export const machineMetricsSchema = z.strictObject({
  cpuPercent: percent,
  gpuPercent: percent,
  vramUsedBytes: bytes,
  vramTotalBytes: bytes,
  memoryUsedBytes: bytes,
  memoryTotalBytes: bytes,
  memoryPressurePercent: percent,
  memoryPressureLevel: memoryPressureLevelSchema.nullable().optional(),
  swapUsedBytes: bytes,
  swapTotalBytes: bytes,
  diskBusyPercent: percent,
  diskLatencyMs: z.number().nonnegative().nullable(),
  diskFreeBytes: bytes,
  diskTotalBytes: bytes,
});

export type MachineMetrics = z.infer<typeof machineMetricsSchema>;

export function effectiveMemoryPressurePercent(
  metrics: Pick<
    MachineMetrics,
    "memoryUsedBytes" | "memoryTotalBytes" | "memoryPressurePercent"
  >,
): number | null {
  const usedPercent =
    metrics.memoryUsedBytes !== null &&
    metrics.memoryTotalBytes !== null &&
    metrics.memoryTotalBytes > 0
      ? Math.min(
          100,
          Math.max(
            0,
            (metrics.memoryUsedBytes / metrics.memoryTotalBytes) * 100,
          ),
        )
      : null;

  if (usedPercent !== null && metrics.memoryPressurePercent !== null) {
    return Math.max(usedPercent, metrics.memoryPressurePercent);
  }

  return usedPercent ?? metrics.memoryPressurePercent;
}

export function classifyMemoryPressureLevel(
  metrics: Pick<
    MachineMetrics,
    | "memoryUsedBytes"
    | "memoryTotalBytes"
    | "memoryPressurePercent"
    | "memoryPressureLevel"
  >,
): MemoryPressureLevel | null {
  if (
    metrics.memoryPressureLevel !== null &&
    metrics.memoryPressureLevel !== undefined
  ) {
    return metrics.memoryPressureLevel;
  }

  const effective = effectiveMemoryPressurePercent(metrics);

  if (effective === null) {
    return null;
  }

  if (effective >= 88) {
    return "critical";
  }

  if (effective >= 75) {
    return "warning";
  }

  return "normal";
}

export type MachineSample = MachineMetrics & { at: number };

export interface MachineHealth {
  hostId: string;
  /** The admission guard's current reason for refusing a new start, when available. */
  startPressure?: string | null;
  status: "healthy" | "busy" | "degraded" | "unreachable" | "unknown";
  lastPingAt: number | null;
  lastWorkerAt: number | null;
  lastCommandAt: number | null;
  reason: string | null;
  samples: MachineSample[];
}
