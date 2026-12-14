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
