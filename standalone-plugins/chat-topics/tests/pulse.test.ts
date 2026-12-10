import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  pulseCells,
  pulseFilter,
  pulseSections,
  pulseShows,
  pulseSummary,
  type PulseCounts,
} from "../lib/pulse.ts";

function counts(change: Partial<PulseCounts> = {}): PulseCounts {
  return { need: 0, failed: 0, finished: 0, ready: 0, run: 0, waiting: 0, shelf: 0, ...change };
}

describe("pulse header", () => {
  it("folds failed into needs you and ready into finished, and leaves the shelf out", () => {
    const cells = pulseCells(
      counts({ need: 2, failed: 1, finished: 3, ready: 4, run: 5, waiting: 6, shelf: 9 }),
    );

    assert.deepEqual(
      cells.map((cell) => [cell.key, cell.count, cell.failedCount]),
      [
        ["need", 3, 1],
        ["run", 5, 0],
        ["done", 7, 0],
        ["wait", 6, 0],
      ],
    );
  });

  it("shares the bar by count, keeps a small state visible and sums to one", () => {
    const cells = pulseCells(counts({ need: 1, run: 99 }));
    const total = cells.reduce((sum, cell) => sum + cell.share, 0);

    assert.ok(Math.abs(total - 1) < 1e-9);
    assert.ok((cells[0]?.share ?? 0) >= 0.05);
    assert.equal(cells[2]?.share, 0);
  });

  it("gives every state a zero share when nothing is listed", () => {
    assert.deepEqual(
      pulseCells(counts()).map((cell) => cell.share),
      [0, 0, 0, 0],
    );
  });

  it("filters sections by state and keeps the reader's order", () => {
    assert.deepEqual(pulseSections(null, ["run", "need"]), ["run", "need"]);
    assert.deepEqual(pulseSections("done", ["ready", "need", "finished"]), ["ready", "finished"]);
    assert.deepEqual(pulseSections("need", ["need"]), ["need", "failed"]);
    assert.equal(pulseShows("run", "run"), true);
    assert.equal(pulseShows("run", "waiting"), false);
    assert.equal(pulseShows(null, "shelf"), true);
  });

  it("drops a filter whose state emptied", () => {
    const cells = pulseCells(counts({ run: 2 }));

    assert.equal(pulseFilter("run", cells), "run");
    assert.equal(pulseFilter("wait", cells), null);
    assert.equal(pulseFilter(null, cells), null);
  });

  it("summarises the counts for assistive technology", () => {
    assert.equal(
      pulseSummary(pulseCells(counts({ need: 1, run: 2 }))),
      "1 needs you, 2 running, 0 finished, 0 waiting",
    );
  });
});
