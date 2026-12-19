import { z } from "zod";

export const MACHINE_PING_MS = 5_000;

export const MACHINE_STALE_MS = 3 * MACHINE_PING_MS;

export const MACHINE_HISTORY_MS = 15 * 60_000;

export const MACHINE_HISTORY_COUNT = MACHINE_HISTORY_MS / MACHINE_PING_MS;

const percent = z.number().min(0).max(100).nullable();

const bytes = z.number().int().nonnegative().nullable();

export const machineMetricsSchema = z.strictObject({
  cpuPercent: percent,
  gpuPercent: percent,
  vramUsedBytes: bytes,
  vramTotalBytes: bytes,
  memoryUsedBytes: bytes,
  memoryTotalBytes: bytes,
  memoryPressurePercent: percent,
  swapUsedBytes: bytes,
  swapTotalBytes: bytes,
  diskBusyPercent: percent,
  diskLatencyMs: z.number().nonnegative().nullable(),
  diskFreeBytes: bytes,
  diskTotalBytes: bytes,
});

export type MachineMetrics = z.infer<typeof machineMetricsSchema>;

export type MachineSample = MachineMetrics & { at: number };

export interface MachineHealth {
  hostId: string;
  status: "healthy" | "busy" | "degraded" | "unreachable" | "unknown";
  lastPingAt: number | null;
  lastWorkerAt: number | null;
  lastCommandAt: number | null;
  reason: string | null;
  samples: MachineSample[];
}
