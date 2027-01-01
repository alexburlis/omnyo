import assert from "node:assert/strict";
import test from "node:test";
import { overlayRuns } from "../apps/app/tests/overlay-registry.mjs";
import { rendererRunsByViewport } from "../apps/desktop/test/overlay-viewport.mjs";

test("each renderer viewport settles once without losing or duplicating a fixture or placement", async () => {
  const runs = overlayRuns();
  const sizes = [];
  const visited = [];
  let current;

  const ordered = rendererRunsByViewport(
    runs,
    (viewport) => {
      sizes.push(viewport);
      current = viewport;
    },
    (viewport) => viewport.join() === current.join(),
  );

  for await (const run of ordered) {
    assert.deepEqual(run.viewport, current);
    visited.push(run);
  }

  assert.deepEqual(
    sizes.map((v) => v.join()),
    [...new Set(runs.map((run) => run.viewport.join()))],
  );
  const cases = (list) => list.map((run) => JSON.stringify(run)).sort();
  assert.deepEqual(cases(visited), cases(runs));
});

test("a fixture that changes the viewport forces it to settle again", async () => {
  const runs = ["first", "second", "third"].map((id) => ({
    id,
    viewport: [920, 480, 1],
  }));

  const events = [];
  let matches = false;

  const ordered = rendererRunsByViewport(
    runs,
    () => {
      events.push("settle");
      matches = true;
    },
    async () => matches,
  );

  for await (const run of ordered) {
    events.push(run.id);

    if (run.id === "first") matches = false;
  }

  assert.deepEqual(events, ["settle", "first", "settle", "second", "third"]);
});
