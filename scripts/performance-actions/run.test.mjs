import assert from "node:assert/strict";
import test from "node:test";
import { groups, summarize } from "./run.mjs";

const rows = Array.from({ length: 10 }, (_, round) =>
  Object.entries(groups).flatMap(([group, count]) =>
    Array.from({ length: count }, (_, i) => ({
      round,
      group,
      name: group + "-" + i,
      ms: round + 1,
    })),
  ),
).flat();

test("every action must have all samples strictly under 300 ms", () => {
  const report = summarize(rows, 10);
  assert.deepEqual(report.failed, []);
  assert.equal(report.metrics.length, 100);
  assert.deepEqual(report.metrics[0], {
    group: "navigation",
    name: "navigation-0",
    min: 1,
    median: 5.5,
    p90: 9,
    max: 10,
  });

  for (const ms of [300, 300.001, NaN, Infinity, -1, 0]) {
    const miss = summarize([...rows.slice(0, -1), { ...rows.at(-1), ms }], 10);
    assert.deepEqual(miss.failed, ["messages/messages-4"]);
  }
});

test("rejects incomplete or duplicated action data", () => {
  assert.throws(() => summarize([], 0));

  for (const invalid of [
    rows.slice(1),
    [...rows, rows[0]],
    rows.with(0, rows[1]),
    rows.with(0, { ...rows[0], round: 1 }),
    rows.with(0, { ...rows[0], group: "wrong" }),
  ]) {
    assert.ok(summarize(invalid, 10).failed.length);
  }
});
