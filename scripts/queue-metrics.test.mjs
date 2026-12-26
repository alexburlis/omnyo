import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  formatQueueMetrics,
  readQueueMetrics,
  recordQueueSample,
} from "./lib/queue-metrics.mjs";

const now = 1_800_000_000_000;

const hour = 3_600_000;

const completed = {
  outcome: "completed",
  waitMs: 0,
  executionMs: 10,
  diskRetries: 0,
  memoryRetries: 0,
};

async function queue(t) {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-queue-metrics-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  return dir;
}

test("all terminal waits count, cancellations and execution timeouts alone discard work", async (t) => {
  const dir = await queue(t);

  const rows = [
    { ...completed, executionMs: hour },
    { ...completed, outcome: "cancelled", executionMs: 6, diskRetries: 1 },
    { ...completed, outcome: "execution-timeout", executionMs: 8 },
    { ...completed, outcome: "wait-timeout", executionMs: 0, memoryRetries: 3 },
    { ...completed, outcome: "failed" },
    ...Array(15).fill(completed),
  ];

  await Promise.all(
    rows.map((row, waitMs) =>
      recordQueueSample(
        dir,
        { ...row, waitMs, command: "private", ticketId: "private" },
        now,
      ),
    ),
  );

  const metrics = await readQueueMetrics(dir, now);

  assert.deepEqual(metrics, {
    sampleCount: 20,
    windowMs: hour,
    completed: 16,
    completedPerHour: 16,
    failed: 1,
    p95WaitMs: 18,
    discardedExecutionMs: 14,
    memoryRetries: 3,
    diskRetries: 1,
  });
  assert.match(formatQueueMetrics(metrics), /completed\/h=16.00/u);
  const files = await readdir(join(dir, "metrics"));

  for (const file of files) {
    const row = JSON.parse(await readFile(join(dir, "metrics", file), "utf8"));
    assert.deepEqual(Object.keys(row).sort(), Object.keys(completed).sort());
  }
});

test("empty, short and corrupt histories never invent an hourly rate", async (t) => {
  const dir = await queue(t);
  assert.match(
    formatQueueMetrics(await readQueueMetrics(dir)),
    /no recent samples/u,
  );
  await recordQueueSample(dir, completed, now);
  const metrics = await readQueueMetrics(dir, now);
  assert.equal(metrics.completedPerHour, null);
  assert.match(formatQueueMetrics(metrics), /unknown/u);

  const [file] = await readdir(join(dir, "metrics"));
  await writeFile(
    join(dir, "metrics", file),
    JSON.stringify({ ...completed, waitMs: "bad" }),
  );
  assert.deepEqual(await readQueueMetrics(dir, now), {
    reason: "invalid metrics",
  });
  await recordQueueSample(dir, completed, now + 1);
  assert.equal((await readdir(join(dir, "metrics"))).length, 2);
});

test("retain only 100 recent observations and ignore stale data before the next write", async (t) => {
  const dir = await queue(t);

  for (let i = 0; i < 101; i++)
    await recordQueueSample(dir, { ...completed, waitMs: i }, now + i);

  const metrics = await readQueueMetrics(dir, now + 100);
  assert.equal(metrics.sampleCount, 100);
  assert.equal(metrics.p95WaitMs, 95);
  assert.equal((await readdir(join(dir, "metrics"))).length, 100);

  const later = now + 8 * 24 * hour;
  assert.equal((await readQueueMetrics(dir, later)).sampleCount, 0);
  await recordQueueSample(dir, completed, later);
  assert.equal((await readdir(join(dir, "metrics"))).length, 1);
});
