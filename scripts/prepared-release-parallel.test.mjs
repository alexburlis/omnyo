import assert from "node:assert/strict";
import test from "node:test";
import { runChecksInParallel } from "./prepared-release.mjs";

test("runs independent release checks concurrently within bounded concurrency", async () => {
  let active = 0;
  let maxActive = 0;
  const checkList = [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]];

  const result = await runChecksInParallel({
    checkList,
    concurrency: 3,
    runCheck: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 60));
      active -= 1;
    },
  });

  assert.equal(maxActive, 3);
  assert.equal(result.timings.length, 6);

  assert.ok(
    result.totalMs < 260,
    `expected parallel checks <260ms, got ${result.totalMs}ms`,
  );
});
