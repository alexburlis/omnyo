import assert from "node:assert/strict";
import { test } from "node:test";
import type { Target } from "../contract";
import {
  groupAndFilterTargets,
  isOmnyoTarget,
  isSecondaryTarget,
  pickDefaultTarget,
  shortPath,
  targetDisplay,
} from "../target-ranking";

const targets: Target[] = [
  {
    id: "wt-1",
    projectId: "proj-omnyo",
    projectName: "Omnyo",
    hostId: "host-mac",
    hostName: "Mac Pro",
    path: "/Users/alex/worktrees/omnyo/feat-something",
    name: "feat-something",
    isWorktree: true,
    branchName: "feat/something",
  },
  {
    id: "paraspeech",
    projectId: "proj-ps",
    projectName: "Paraspeech",
    hostId: "host-mac",
    hostName: "Mac Pro",
    path: "/Users/alex/projects/paraspeech",
    name: "paraspeech",
    isWorktree: false,
  },
  {
    id: "omnyo-main",
    projectId: "proj-omnyo",
    projectName: "Omnyo",
    hostId: "host-mac",
    hostName: "Mac Pro",
    path: "/Users/alex/projects/omnyo",
    name: "omnyo",
    isWorktree: false,
    branchName: "main",
  },
  {
    id: "scratch-1",
    projectId: "proj-omnyo",
    path: "/Users/alex/scratch/omnyo/run-1",
    name: "run-1",
  },
  {
    id: "tmp-1",
    projectId: "proj-ps",
    path: "/private/tmp/check-1",
    name: "check-1",
  },
];

test("classifies worktrees, scratch, and temp paths as secondary", () => {
  assert.equal(isSecondaryTarget(targets[0]), true);
  assert.equal(isSecondaryTarget(targets[1]), false);
  assert.equal(isSecondaryTarget(targets[2]), false);
  assert.equal(isSecondaryTarget(targets[3]), true);
  assert.equal(isSecondaryTarget(targets[4]), true);
  assert.equal(isOmnyoTarget(targets[0]), false);
  assert.equal(isOmnyoTarget(targets[2]), true);
});

test("shortens home paths and formats target display metadata", () => {
  assert.equal(shortPath("/Users/alex/projects/omnyo"), "~/projects/omnyo");
  assert.equal(shortPath("/home/omnyo/projects/app"), "~/projects/app");
  assert.deepEqual(targetDisplay(targets[2]), {
    title: "omnyo",
    subtitle: "~/projects/omnyo",
    branch: "main",
    hostName: "Mac Pro",
  });
});

test("picks the primary Omnyo checkout as default ahead of other folders and worktrees", () => {
  assert.equal(pickDefaultTarget(targets)?.id, "omnyo-main");
  assert.equal(pickDefaultTarget([targets[0], targets[1]])?.id, "paraspeech");
  assert.equal(pickDefaultTarget([targets[0]])?.id, "wt-1");
  assert.equal(pickDefaultTarget([]), null);
});

test("groups, ranks, filters, and auto-expands secondary folders when needed", () => {
  const initial = groupAndFilterTargets(targets, "", "omnyo-main");
  assert.deepEqual(
    initial.primary.map((item) => item.id),
    ["omnyo-main", "paraspeech"],
  );
  assert.equal(initial.secondary.length, 3);
  assert.equal(initial.expandSecondary, false);

  const selectedSecondary = groupAndFilterTargets(targets, "", "wt-1");
  assert.equal(selectedSecondary.expandSecondary, true);

  const searched = groupAndFilterTargets(targets, "feat something", "omnyo-main");
  assert.deepEqual(searched.primary, []);
  assert.deepEqual(
    searched.secondary.map((item) => item.id),
    ["wt-1"],
  );
  assert.equal(searched.expandSecondary, true);
});
