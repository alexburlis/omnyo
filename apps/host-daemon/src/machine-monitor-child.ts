import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { MACHINE_PING_MS, type MachineMetrics } from "@omnyo/domain";
import { createSourceWorker } from "@omnyo/process-utils";
import { createMachineSampler } from "./machine-metrics.js";
import type { MachineMonitorConfig } from "./machine-monitor.js";

function collect() {
  const sample = createMachineSampler();
  let active = false;

  async function run() {
    if (active) return;
    active = true;

    try {
      const signal = AbortSignal.timeout(MACHINE_PING_MS - 500);
      const startedAt = performance.now();
      const metrics = await sample(signal);
      parentPort!.postMessage({ startedAt, metrics });
    } catch {
      parentPort!.postMessage(null);
    } finally {
      active = false;
    }
  }

  setInterval(() => void run(), MACHINE_PING_MS);
  void run();
}

function monitor(config: MachineMonitorConfig) {
  const endpoint = new URL("/internal/machine-health", config.serverUrl);
  const entry = new URL(import.meta.url);

  type Reading = { startedAt: number; metrics: MachineMetrics };

  let latest: Reading | null = null;
  let sending = false;
  let unreachable = false;
  let samplingFailed = false;

  function received(reading: Reading | null) {
    if (!reading && !samplingFailed) process.send?.("sampling-error");
    samplingFailed = reading === null;
    latest = reading;
  }

  function restartSampler() {
    received(null);
    setTimeout(startSampler, MACHINE_PING_MS);
  }

  function startSampler() {
    try {
      const worker = entry.pathname.endsWith(".ts")
        ? createSourceWorker(entry, {
            env: process.env,
            resourceLimits: { maxOldGenerationSizeMb: 64 },
          })
        : new Worker(entry, {
            execArgv: [],
            resourceLimits: { maxOldGenerationSizeMb: 64 },
          });

      worker.on("message", received);
      worker.once("error", () => received(null));
      worker.once("exit", restartSampler);
    } catch {
      restartSampler();
    }
  }

  async function ping() {
    if (sending) return;
    sending = true;

    const ageMs = latest
      ? Math.max(0, Math.round(performance.now() - latest.startedAt))
      : 0;

    const metrics =
      latest && ageMs < 2 * MACHINE_PING_MS ? latest.metrics : null;

    latest = null;

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(MACHINE_PING_MS - 500),
        headers: {
          authorization: `Bearer ${config.hostKey}`,
          "content-type": "application/json",
          ...config.serverHeaders,
        },
        body: JSON.stringify({
          instanceId: config.instanceId,
          metrics,
          ...(metrics ? { ageMs } : {}),
        }),
      });

      await response.body?.cancel();

      if (!response.ok) throw new Error("Report rejected");
      unreachable = false;
    } catch {
      if (!unreachable) process.send?.("unreachable");
      unreachable = true;
    } finally {
      sending = false;
    }
  }

  setInterval(() => void ping(), MACHINE_PING_MS);
  void ping();
  setTimeout(startSampler, 1500);
}

if (isMainThread) {
  process.once("disconnect", () => process.exit(0));
  process.once("message", (config: MachineMonitorConfig) => {
    monitor(config);
    process.on("message", (message) => {
      if (message === "stop") process.exit(0);
    });
  });
} else collect();
