import { setDefaultResultOrder } from "node:dns";
import { MACHINE_PING_MS, type MachineMetrics } from "@omnyo/domain";

try {
  setDefaultResultOrder("ipv4first");
} catch {}

import { createMachineSampler } from "./machine-metrics.js";
import type { MachineMonitorConfig } from "./machine-monitor.js";

function monitor(config: MachineMonitorConfig) {
  const endpoint = new URL("/internal/machine-health", config.serverUrl);
  const sample = createMachineSampler();

  type Reading = { startedAt: number; metrics: MachineMetrics };

  let latest: Reading | null = null;
  let sending = false;
  let sampling = false;
  let unreachable = false;
  let samplingFailed = false;

  function received(reading: Reading | null) {
    if (!reading && !samplingFailed) process.send?.("sampling-error");
    samplingFailed = reading === null;
    latest = reading;
  }

  async function runSample() {
    if (sampling) return;
    sampling = true;

    try {
      const signal = AbortSignal.timeout(MACHINE_PING_MS - 500);
      const startedAt = performance.now();
      const metrics = await sample(signal);
      received({ startedAt, metrics });
    } catch {
      received(null);
    } finally {
      sampling = false;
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
  setTimeout(() => {
    setInterval(() => void runSample(), MACHINE_PING_MS);
    void runSample();
  }, 1500);
}

process.once("disconnect", () => process.exit(0));

process.once("message", (config: MachineMonitorConfig) => {
  monitor(config);
  process.on("message", (message) => {
    if (message === "stop") process.exit(0);
  });
});
