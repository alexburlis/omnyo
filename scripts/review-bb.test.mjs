import assert from "node:assert/strict";
import test from "node:test";
import { reviewCandidates } from "./review-bb.mjs";

test("prioritizes risks and separates commits from open PRs without duplicate topics", () => {
  assert.deepEqual(
    reviewCandidates([
      { id: "abc", title: "Reduce timeline latency" },
      { id: 9, title: "Fix stale timeline cache", draft: true },
      { id: 9, title: "Fix stale timeline cache" },
      { id: 12, title: "Refresh icons" },
      { id: 23, title: "Restore worktrees" },
    ]),
    [
      "[Reliability] [draft] Fix stale timeline cache https://github.com/get-bb/bb/pull/9",
      "[Performance] Reduce timeline latency https://github.com/get-bb/bb/commit/abc",
      "[Shared features] Restore worktrees https://github.com/get-bb/bb/pull/23",
    ],
  );
});

test("keeps titles on one line and ignores bodies", () => {
  assert.deepEqual(
    reviewCandidates([{ id: 7, title: "Fix hangs\u001b\nextra" }]),
    ["[Reliability] Fix hangs  https://github.com/get-bb/bb/pull/7"],
  );
  assert.deepEqual(reviewCandidates([]), []);
});
