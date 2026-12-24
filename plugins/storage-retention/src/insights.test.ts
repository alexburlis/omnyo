import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, afterEach } from "vitest";
import { createTempDirTracker } from "@omnyo/plugin-sdk/testing";
import { appendSample, insights, historySchema } from "./insights.js";
import { inspectCaches } from "./cache-inventory.js";

const hour = 3600000;

const names = new Map([["project", "Example"]]);

function sample(at: number) {
  return {
    at,
    free: 1000 - (at / hour) * 4,
    threads: (at / hour) * 4,
    projects: [["project", (at / hour) * 4] as [string, number]],
    caches: [{ name: "npm", allocatedBytes: (at / hour) * 4, error: null }],
  };
}

it("keeps bounded, machine-local scan history and compares actual baselines", () => {
  let history = appendSample(undefined, "root", 10000, sample(0));

  for (let step = 1; step <= 900; step++) {
    history = appendSample(history, "root", 10000, sample((step * hour) / 4));
  }

  expect(history.samples.length).toBeLessThanOrEqual(34);
  const report = insights(historySchema.parse(history), names);
  expect(report.lowSpace).toBe(true);
  expect(report.changes).toHaveLength(3);
  expect(report.changes[0]).toMatchObject({
    freeDelta: -1,
    threadDelta: 1,
    projects: [{ name: "Example", delta: 1 }],
    cacheGrowth: [{ name: "npm", delta: 1 }],
  });

  for (const [index, age] of [
    [1, 24],
    [2, 168],
  ] as const) {
    const interval = 225 - report.changes[index].since / hour;
    expect(interval).toBeGreaterThanOrEqual(age);
    expect(interval).toBeLessThanOrEqual(age + 6);
  }

  expect(
    appendSample(history, "moved", 10000, sample(226 * hour)).samples,
  ).toHaveLength(1);
  expect(
    appendSample(history, "root", 500, sample(226 * hour)).samples,
  ).toHaveLength(1);
});

it("warns below the host's available space threshold, including the default", () => {
  const low = (free: number, minimumFreePercent?: number) =>
    insights(
      appendSample(undefined, "root", 100, {
        ...sample(0),
        free,
        minimumFreePercent,
      }),
      names,
    ).lowSpace;

  expect(low(2)).toBe(true);
  expect(low(3)).toBe(false);
  expect(low(9)).toBe(false);
  expect(low(4, 5)).toBe(true);
});

it("starts a fresh comparison when switching from raw blocks to available space", () => {
  const prior = appendSample(undefined, "root", 10000, sample(0));

  const first = appendSample(prior, "root", 10000, {
    ...sample(hour),
    free: 5000,
    minimumFreePercent: 3,
  });

  expect(insights(first, names).changes).toEqual([]);

  const next = appendSample(first, "root", 10000, {
    ...sample(2 * hour),
    free: 5100,
    minimumFreePercent: 4,
  });

  expect(
    insights(next, names).changes.map((change) => change.freeDelta),
  ).toEqual([100]);
});

it("does not turn a missing or partial measurement into growth", () => {
  const start = appendSample(undefined, "root", 10000, {
    ...sample(0),
    projects: null,
    threads: null,
    caches: [{ name: "npm", allocatedBytes: null, error: "held" }],
  });

  const next = appendSample(start, "root", 10000, sample(2 * hour));
  expect(insights(next, names).changes).toEqual([
    {
      since: 0,
      freeDelta: -8,
      threadDelta: null,
      projects: [],
      cacheGrowth: [],
    },
  ]);
});

const temp = createTempDirTracker("storage-cache-report-");

afterEach(() => temp.cleanup());

it("only measures fixed cache locations and refuses linked targets", async () => {
  const root = await fs.realpath(temp.create());
  const npm = path.join(root, ".npm");
  await fs.mkdir(path.join(npm, "_cacache"), { recursive: true });
  const file = path.join(npm, "_cacache", "entry");
  await fs.writeFile(file, "owned by npm");
  await fs.symlink(root, path.join(npm, "_npx"), "junction");
  const rows = await inspectCaches(root, "linux", new AbortController().signal);
  expect(rows).toHaveLength(2);
  expect(rows.find((r) => r.name === "npm downloads")).toMatchObject({
    allocatedBytes: expect.any(Number),
    error: null,
  });
  expect(rows.find((r) => r.name === "npm executions")).toMatchObject({
    allocatedBytes: null,
    error: expect.any(String),
  });
  expect(await fs.readFile(file, "utf8")).toBe("owned by npm");
});

it("keeps the original timestamp and valid per-cache samples through ordinary and failed scans", () => {
  let history = appendSample(undefined, "root", 10000, sample(0));
  history = appendSample(history, "root", 10000, {
    ...sample(hour),
    caches: null,
  });
  history = appendSample(history, "root", 10000, {
    ...sample(2 * hour),
    caches: [{ name: "npm", allocatedBytes: null, error: "timeout" }],
  });

  const report = insights(
    appendSample(history, "root", 10000, sample(3 * hour)),
    names,
  );

  expect(report.changes.map((c) => [c.since, c.cacheGrowth])).toEqual([
    [2 * hour, []],
    [0, [{ name: "npm", delta: 12 }]],
  ]);
});

it("retains separate successful baselines when only one cache can be read", () => {
  const ok = (name: string, allocatedBytes: number) => ({
    name,
    allocatedBytes,
    error: null,
  });

  const failed = (name: string) => ({
    name,
    allocatedBytes: null,
    error: "held",
  });

  const first = appendSample(undefined, "root", 10000, {
    ...sample(0),
    caches: [ok("npm", 2), failed("pnpm")],
  });

  const next = appendSample(first, "root", 10000, {
    ...sample(hour),
    caches: [failed("npm"), ok("pnpm", 4)],
  });

  const ordinary = appendSample(next, "root", 10000, {
    ...sample(2 * hour),
    caches: null,
  });

  const current = appendSample(ordinary, "root", 10000, {
    ...sample(3 * hour),
    caches: [ok("npm", 7), ok("pnpm", 10)],
  });

  expect(
    insights(current, names).changes.map((c) => [c.since, c.cacheGrowth]),
  ).toEqual([
    [2 * hour, []],
    [hour, [{ name: "pnpm", delta: 6 }]],
    [0, [{ name: "npm", delta: 5 }]],
  ]);
});
