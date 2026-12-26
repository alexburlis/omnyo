import { randomBytes } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, mapLimit } from "./build-cache.mjs";

const hour = 3_600_000;

const week = 7 * 24 * hour;

const limit = 100;

const sampleName = /^\d{13}-[a-f0-9]{24}\.json$/u;

function validate(sample) {
  const outcomes = [
    "completed",
    "failed",
    "cancelled",
    "wait-timeout",
    "execution-timeout",
  ];

  if (
    !outcomes.includes(sample?.outcome) ||
    ![
      sample.waitMs,
      sample.executionMs,
      sample.memoryRetries,
      sample.diskRetries,
    ].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error("invalid queue sample");

  return sample;
}

async function listSamples(dir, now) {
  const files = await readdir(dir).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });

  const retained = [];
  const expired = [];

  for (const name of files
    .filter((f) => sampleName.test(f))
    .sort()
    .reverse()) {
    const ended = Number(name.slice(0, 13));

    if (ended > now) continue;

    if (now - ended > week || retained.length >= limit) expired.push(name);
    else retained.push({ name, ended });
  }

  return { retained, expired };
}

// INVARIANT: Waiters can finish concurrently, so each publishes an independent sample.
export async function recordQueueSample(dir, state, now = Date.now()) {
  const path = join(dir, "metrics");
  const { outcome, waitMs, executionMs, memoryRetries, diskRetries } = state;

  try {
    const sample = validate({
      outcome,
      waitMs,
      executionMs,
      memoryRetries,
      diskRetries,
    });

    const name = now + "-" + randomBytes(12).toString("hex") + ".json";
    await atomicWriteFile(join(path, name), JSON.stringify(sample) + "\n");
    const { expired } = await listSamples(path, now);
    await mapLimit(expired, 4, (file) => rm(join(path, file), { force: true }));
  } catch (error) {
    process.stderr.write(
      "[omnyo-build-queue] metrics unavailable: " +
        (error.code ?? "invalid sample") +
        "\n",
    );
  }
}

export async function readQueueMetrics(dir, now = Date.now()) {
  const path = join(dir, "metrics");

  try {
    const { retained } = await listSamples(path, now);

    if (!retained.length)
      return { sampleCount: 0, reason: "no recent samples" };

    const samples = await mapLimit(retained, 4, async ({ name, ended }) => {
      const row = validate(
        JSON.parse(await readFile(join(path, name), "utf8")),
      );

      return { ...row, ended };
    });

    const waits = samples.map((s) => s.waitMs).sort((a, b) => a - b);

    const start = Math.min(
      ...samples.map((s) => s.ended - s.waitMs - s.executionMs),
    );

    const windowMs = samples[0].ended - start;
    const completed = samples.filter((s) => s.outcome === "completed").length;

    const discarded = samples.filter(
      (s) => s.outcome === "cancelled" || s.outcome === "execution-timeout",
    );

    return {
      sampleCount: samples.length,
      windowMs,
      completed,
      completedPerHour: windowMs < hour ? null : (completed * hour) / windowMs,
      failed: samples.filter((s) => s.outcome === "failed").length,
      p95WaitMs: waits[Math.ceil(waits.length * 0.95) - 1],
      discardedExecutionMs: discarded.reduce((ms, s) => ms + s.executionMs, 0),
      memoryRetries: samples.reduce((n, s) => n + s.memoryRetries, 0),
      diskRetries: samples.reduce((n, s) => n + s.diskRetries, 0),
    };
  } catch (error) {
    return { reason: error.code ?? "invalid metrics" };
  }
}

export function formatQueueMetrics(metrics) {
  if (metrics.reason)
    return "Queue metrics unavailable (" + metrics.reason + ")";
  const rate = metrics.completedPerHour?.toFixed(2) ?? "unknown (<1h)";

  return [
    "Queue metrics (n=" +
      metrics.sampleCount +
      ", " +
      Math.ceil(metrics.windowMs / 1000) +
      "s)",
    "completed/h=" + rate,
    "p95 wait=" + metrics.p95WaitMs + "ms",
    "discarded=" + metrics.discardedExecutionMs + "ms",
    "memory retries=" + metrics.memoryRetries,
    "disk retries=" + metrics.diskRetries,
  ].join(", ");
}
