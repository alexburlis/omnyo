import {
  MACHINE_HISTORY_COUNT,
  MACHINE_HISTORY_MS,
  MACHINE_STALE_MS,
  MACHINE_PING_MS,
  type MachineHealth,
  type MachineSample,
  type MachineMetrics,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";

type Observation = {
  lastPingAt: number | null;
  disconnectedWorkerAt: number | null;
  startedAt: number;
  lastCommandAt: number | null;
  lastTimeoutAt: number | null;
  samples: MachineSample[];
};

const LOAD_WINDOW = 3;

const TIMEOUT_WINDOW_MS = 30_000;

function pressure(row: Observation, now: number): string | null {
  const recent = row.samples
    .slice(-LOAD_WINDOW)
    .filter((sample) => sample.at >= row.startedAt);

  if (
    recent.length < LOAD_WINDOW ||
    now - recent.at(-1)!.at >= 2 * MACHINE_PING_MS ||
    recent.some(
      (s, i) =>
        i > 0 &&
        (s.at - recent[i - 1]!.at > 1.5 * MACHINE_PING_MS ||
          s.at - recent[i - 1]!.at < 0.5 * MACHINE_PING_MS),
    )
  )
    return null;

  if (recent.every((s) => (s.memoryPressurePercent ?? 0) >= 95))
    return "High memory pressure";

  if (recent.every((s) => (s.cpuPercent ?? 0) >= 98))
    return "Sustained CPU saturation";

  if (
    recent.every(
      (s) => (s.diskBusyPercent ?? 0) >= 98 && (s.diskLatencyMs ?? 0) >= 50,
    )
  )
    return "Sustained disk congestion";

  return null;
}

function classify(
  row: Observation,
  lastWorkerAt: number | null,
  now: number,
  startPressure: string | null,
): Pick<MachineHealth, "status" | "reason"> {
  const pingFresh =
    row.lastPingAt !== null && now - row.lastPingAt < MACHINE_STALE_MS;

  const workerFresh =
    lastWorkerAt !== null && now - lastWorkerAt < MACHINE_STALE_MS;

  if (!workerFresh && !pingFresh)
    return { status: "unreachable", reason: "No recent contact" };

  if (!workerFresh)
    return {
      status: "degraded",
      reason: "Machine alive, worker not responding",
    };

  if (row.lastTimeoutAt !== null && now - row.lastTimeoutAt < TIMEOUT_WINDOW_MS)
    return { status: "degraded", reason: "Recent command timeout" };

  if (!pingFresh)
    return row.lastPingAt === null
      ? { status: "unknown", reason: "Waiting for monitor" }
      : { status: "degraded", reason: "Monitor stopped responding" };
  const last = row.samples.at(-1);

  if (
    !last ||
    last.at < row.startedAt ||
    now - last.at >= MACHINE_STALE_MS ||
    (last.cpuPercent === null && last.memoryUsedBytes === null)
  )
    return { status: "degraded", reason: "Metrics unavailable" };

  if (startPressure) return { status: "busy", reason: startPressure };

  if (last.memoryPressureLevel === "critical")
    return { status: "busy", reason: "High memory pressure" };

  if (
    (last.cpuPercent ?? 0) >= 90 ||
    (last.gpuPercent ?? 0) >= 95 ||
    (last.vramTotalBytes !== null &&
      last.vramTotalBytes > 0 &&
      last.vramUsedBytes !== null &&
      last.vramUsedBytes >= last.vramTotalBytes * 0.95) ||
    (last.diskFreeBytes !== null && last.diskFreeBytes < 1024 ** 3) ||
    (last.diskBusyPercent ?? 0) >= 90 ||
    (last.memoryPressurePercent ?? 0) >= 90
  )
    return { status: "busy", reason: "High utilization" };

  return { status: "healthy", reason: null };
}

/** Coordinator-local history. The monitor never renews the command socket lease. */
export class MachineHealthStore {
  private readonly rows = new Map<string, Observation>();
  private nextSweepAt = 0;

  private row(hostId: string, now: number) {
    if (now >= this.nextSweepAt) {
      this.nextSweepAt = now + 60_000;

      for (const [id, entry] of this.rows) {
        if (
          Math.max(
            entry.startedAt,
            entry.lastPingAt ?? 0,
            entry.lastCommandAt ?? 0,
            entry.lastTimeoutAt ?? 0,
            entry.disconnectedWorkerAt ?? 0,
          ) <=
          now - MACHINE_HISTORY_MS
        )
          this.rows.delete(id);
      }
    }

    let row = this.rows.get(hostId);

    if (!row) {
      row = {
        lastPingAt: null,
        disconnectedWorkerAt: null,
        startedAt: 0,
        lastCommandAt: null,
        lastTimeoutAt: null,
        samples: [],
      };
      this.rows.set(hostId, row);
    }

    while (row.samples.length && row.samples[0]!.at <= now - MACHINE_HISTORY_MS)
      row.samples.shift();

    return row;
  }

  replaced(hostId: string, now = Date.now()) {
    const row = this.row(hostId, now);
    row.startedAt = now;
    row.lastPingAt = null;
    row.lastTimeoutAt = null;
  }

  disconnected(hostId: string, lastWorkerAt: number) {
    this.row(hostId, Date.now()).disconnectedWorkerAt = lastWorkerAt;
  }

  ping(
    hostId: string,
    metrics: MachineMetrics | null,
    now = Date.now(),
    ageMs = 0,
  ) {
    const at = now - ageMs;
    const row = this.row(hostId, now);
    row.lastPingAt = now;

    if (metrics !== null && at > (row.samples.at(-1)?.at ?? -1)) {
      row.samples.push({ ...metrics, at });

      if (row.samples.length > MACHINE_HISTORY_COUNT) row.samples.shift();
    }
  }

  command(hostId: string, outcome: "reply" | "timeout", now = Date.now()) {
    const row = this.row(hostId, now);

    if (outcome === "timeout") row.lastTimeoutAt = now;
    else row.lastCommandAt = now;
  }

  read(
    hostId: string,
    lastWorkerAt: number | null,
    now = Date.now(),
  ): MachineHealth {
    const row = this.row(hostId, now);
    const { samples, lastPingAt, lastCommandAt } = row;
    const startPressure = this.startPressure(hostId, now);

    return {
      hostId,
      startPressure,
      lastWorkerAt: lastWorkerAt ?? row.disconnectedWorkerAt,
      lastPingAt,
      lastCommandAt,
      samples: samples.slice(),
      ...classify(row, lastWorkerAt, now, startPressure),
    };
  }

  startPressure(hostId: string, now = Date.now()): string | null {
    const row = this.rows.get(hostId);

    return row ? pressure(row, now) : null;
  }

  assertCanStart(hostId: string, now = Date.now()) {
    const reason = this.startPressure(hostId, now);

    if (reason)
      throw new ApiError(
        503,
        "machine_busy",
        reason + ". Wait for load to drop or choose another machine.",
        { retryable: true },
      );
  }
}
