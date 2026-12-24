import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile } from "./build-cache.mjs";

const classes = new Set([
  "test",
  "test-full",
  "typecheck",
  "verification",
  "merge",
  "build",
  "overlays",
  "overlays-native",
  "typecheck-full",
]);

const historyFile = "occupancy.json";

const week = 7 * 24 * 60 * 60_000;

export function knownTaskClass(value) {
  return classes.has(value) ? value : null;
}

async function readHistory(dir) {
  try {
    const samples = JSON.parse(await readFile(join(dir, historyFile), "utf8"));

    if (
      !Array.isArray(samples) ||
      samples.length > 100 ||
      !samples.every(
        (sample) =>
          knownTaskClass(sample?.taskClass) &&
          Object.keys(sample).length === 3 &&
          Number.isSafeInteger(sample.elapsedMs) &&
          sample.elapsedMs > 0 &&
          Number.isSafeInteger(sample.completedAtMs) &&
          sample.completedAtMs > 0,
      )
    )
      return { reason: "invalid history" };

    return { samples };
  } catch (error) {
    if (error.code === "ENOENT") return { samples: [] };

    return {
      reason:
        error instanceof SyntaxError
          ? "invalid history"
          : "history unavailable",
    };
  }
}

export async function recordOccupancy(dir, taskClass, startedMs) {
  if (!knownTaskClass(taskClass)) return;
  const completedAtMs = Date.now();
  const elapsedMs = completedAtMs - startedMs;

  if (!Number.isSafeInteger(elapsedMs) || elapsedMs <= 0) return;

  try {
    const { samples, reason } = await readHistory(dir);

    if (reason) throw new Error(reason);

    const latest = [
      ...samples.slice(-99),
      { taskClass, elapsedMs, completedAtMs },
    ];

    await atomicWriteFile(
      join(dir, historyFile),
      JSON.stringify(latest) + "\n",
    );
  } catch (error) {
    process.stderr.write(
      "[omnyo-build-queue] estimate unavailable: " +
        (error.code ?? error.message) +
        "\n",
    );
  }
}

function addJob(estimate, job, samples, now, active) {
  if (estimate.reason) return estimate;
  const unknown = (reason, sampleCount = 0) => ({ reason, sampleCount });

  if (!knownTaskClass(job.taskClass)) return unknown("unknown task class");
  const elapsed = active ? now - Date.parse(job.acquiredAt) : 0;

  if (!Number.isFinite(elapsed) || elapsed < 0)
    return unknown("unknown owner start");

  const recent = samples.filter(
    (s) =>
      s.taskClass === job.taskClass &&
      now >= s.completedAtMs &&
      now - s.completedAtMs <= week,
  );

  const remaining = recent
    .filter((s) => s.elapsedMs > elapsed)
    .map((s) => s.elapsedMs - elapsed)
    .sort((a, b) => a - b);

  const n = remaining.length;

  if (n < 5)
    return unknown(
      recent.length < 5
        ? "too few recent samples"
        : "too few samples outlasting active job",
      n,
    );

  const median =
    (remaining[Math.floor((n - 1) / 2)] + remaining[Math.floor(n / 2)]) / 2;

  return {
    lowMs: estimate.lowMs + median,
    highMs: estimate.highMs + remaining[Math.ceil(n * 0.9) - 1],
    sampleCount:
      estimate.sampleCount === 0 ? n : Math.min(estimate.sampleCount, n),
    reason: null,
  };
}

export async function describeWaiters(
  queueDir,
  lock,
  waiting,
  now = Date.now(),
) {
  if (!waiting.length) return [];
  const { samples, reason } = await readHistory(queueDir);

  let estimate = reason
    ? { reason, sampleCount: 0 }
    : { lowMs: 0, highMs: 0, sampleCount: 0, reason: null };

  if (lock.locked)
    estimate = lock.owner
      ? addJob(estimate, lock.owner, samples, now, true)
      : { reason: "unknown owner", sampleCount: 0 };

  return waiting.map((entry, index) => {
    const start = entry.createdAtMs ?? Date.parse(entry.createdAt);

    const elapsedWaitMs = Number.isFinite(start)
      ? Math.max(0, now - start)
      : null;

    const remainingWaitMs =
      Number.isFinite(entry.timeoutMs) && elapsedWaitMs !== null
        ? Math.max(0, entry.timeoutMs - elapsedWaitMs)
        : null;

    const startEstimate = entry.diskWait
      ? { reason: "disk space", sampleCount: 0 }
      : estimate;

    const row = {
      ...entry,
      position: index + 1,
      ahead: index + Number(lock.locked),
      elapsedWaitMs,
      remainingWaitMs,
      estimate: startEstimate,
      deadlineWarning:
        remainingWaitMs !== null &&
        !startEstimate.reason &&
        startEstimate.highMs >= remainingWaitMs,
    };

    if (!entry.diskWait)
      estimate = addJob(estimate, entry, samples, now, false);

    return row;
  });
}

function duration(ms) {
  if (ms === null) return "unknown";
  const seconds = Math.ceil(ms / 1000);

  return seconds < 60
    ? seconds + "s"
    : Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}

export function formatWait(row) {
  const { estimate, elapsedWaitMs, remainingWaitMs, ahead, deadlineWarning } =
    row;

  const eta = estimate.reason
    ? "start unavailable (" + estimate.reason + ")"
    : "rough start in " +
      duration(estimate.lowMs) +
      "–" +
      duration(estimate.highMs) +
      " at current order";

  return (
    ahead +
    " ahead, waited " +
    duration(elapsedWaitMs) +
    ", remaining " +
    duration(remainingWaitMs) +
    ", " +
    eta +
    ", n=" +
    estimate.sampleCount +
    (deadlineWarning ? ", deadline at risk" : "")
  );
}
