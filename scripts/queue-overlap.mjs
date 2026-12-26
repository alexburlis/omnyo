import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkMemoryPressure } from "../packages/environment-provider-host/src/storage-pressure.mjs";
import { readBuildQueueStatus } from "./build-queue.mjs";
import { mapLimit } from "./lib/build-cache.mjs";

const exec = promisify(execFile);

const inputs = [
  "build-queue.mjs",
  "lib/queue-command.mjs",
  "lib/queue-estimate.mjs",
  "lib/queue-metrics.mjs",
].map((name) => join(import.meta.dirname, name));

async function pressure() {
  if (process.platform !== "darwin") return null;

  const { stdout } = await exec(
    "/usr/sbin/sysctl",
    ["-n", "kern.memorystatus_vm_pressure_level"],
    {
      timeout: 2000,
    },
  );

  checkMemoryPressure(stdout);

  return "normal";
}

async function trial(width) {
  const before = await pressure();
  const waits = [];
  let previous = performance.now();
  const lag = [];

  const timer = setInterval(() => {
    const now = performance.now();
    lag.push(Math.max(0, now - previous - 5));
    previous = now;
  }, 5);

  const start = performance.now();

  const results = await mapLimit(inputs, width, async (file) => {
    waits.push(performance.now() - start);

    try {
      await exec(process.execPath, ["--check", file], { timeout: 3000 });

      return null;
    } catch (error) {
      return { file, reason: error.signal ?? error.code ?? "unknown" };
    }
  }).finally(() => clearInterval(timer));

  const elapsedMs = performance.now() - start;
  const failures = results.filter(Boolean);

  if (failures.length)
    throw new Error(
      failures.length +
        " syntax check(s) failed, first " +
        failures[0].file +
        " (" +
        failures[0].reason +
        ")",
    );

  return { elapsedMs, waits, lag, before, after: await pressure() };
}

function summary(runs) {
  const times = runs.map((r) => r.elapsedMs).sort((a, b) => a - b);
  const mid = times.length / 2;
  const lag = runs.flatMap((r) => r.lag);
  const waits = runs.flatMap((r) => r.waits).sort((a, b) => a - b);

  return {
    trials: times.length,
    completedChecks: waits.length,
    minMs: times[0],
    medianMs: (times[mid - 1] + times[mid]) / 2,
    maxMs: times.at(-1),
    p95DispatchWaitMs: waits[Math.ceil(waits.length * 0.95) - 1],
    maxRunnerTimerLagMs: lag.length ? Math.max(...lag) : null,
    macPressureSamples: runs.flatMap((r) => [r.before, r.after]),
  };
}

const { owner } = await readBuildQueueStatus();

if (
  !owner ||
  owner.pid !== process.ppid ||
  owner.ticketId !== process.env.OMNYO_BUILD_QUEUE_HELD ||
  process.env.OMNYO_BUILD_QUEUE_BYPASS === "1"
)
  throw new Error("Run directly under scripts/build-queue.mjs.");

const snapshot = () => Promise.all(inputs.map((file) => readFile(file)));

const original = await snapshot();

const loadBefore = loadavg();

const serial = [];

const paired = [];

for (let round = 0; round < 6; round++) {
  for (const width of round % 2 ? [2, 1] : [1, 2]) {
    const result = await trial(width);
    (width === 1 ? serial : paired).push(result);
  }
}

if ((await snapshot()).some((file, i) => !file.equals(original[i])))
  throw new Error("Inputs changed during measurement.");

process.stdout.write(
  JSON.stringify(
    {
      workload:
        "Four node --check processes per batch, including startup, after admission",
      responsivenessProxy:
        "5 ms runner timer lag, desktop responsiveness unknown",
      availableParallelism: availableParallelism(),
      loadBefore,
      loadAfter: loadavg(),
      serial: summary(serial),
      paired: summary(paired),
    },
    null,
    2,
  ) + "\n",
);
