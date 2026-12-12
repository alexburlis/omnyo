import { expect, it } from "vitest";
import {
  gitRetentionUpdate,
  type GitReview,
  type SavedScan,
} from "../contract.js";
import {
  type Evidence,
  initialRetention,
  mergeEvidence,
  projectPolicy,
  selectCandidates,
  updateRetention,
  verifiedCandidate,
} from "../retention-policy.js";

const now = Date.parse("2026-12-12T12:00:00Z");

const day = 86_400_000;

const projectId = "alpha";

const topicHead = "a".repeat(40);

const defaultHead = "b".repeat(40);

const onboarding = { kind: "onboarding" } as const;

type Repository = NonNullable<SavedScan["entries"][number]["repo"]>;

type Branch = Repository["branches"][number];

function branch(name: string, changes: Partial<Branch> = {}): Branch {
  return {
    name,
    head: topicHead,
    lastActivityAt: now - 7 * day,
    ahead: 1,
    behind: 1,
    worktrees: [],
    deleteBase: null,
    deleteReady: false,
    reasons: ["Not merged into another retained local branch"],
    ...changes,
  };
}

function fixture() {
  const local = branch("topic");
  const base = branch("trunk", { head: defaultHead });

  const repo: Repository = {
    githubRepo: "owner/repo",
    path: "/repo",
    base: "origin/trunk",
    baseRef: "refs/remotes/origin/trunk",
    branches: [base, local],
    worktrees: [],
  };

  const entry = {
    projectId,
    projectName: "Alpha",
    repo,
    path: repo.path,
    error: null,
  };

  const pull = {
    branch: local.name,
    base: base.name,
    number: 42,
    head: topicHead,
    merge: "c".repeat(40),
    mergedAt: new Date(now - 6 * day).toISOString(),
    live: false,
  };

  const proof: Evidence = {
    repo: "Owner/Repo",
    defaultBranch: base.name,
    defaultHead,
    open: [],
    merged: [pull],
    hasOlderMerges: false,
  };

  const review: GitReview = {
    checkedAt: new Date(now).toISOString(),
    items: [],
    issues: [],
  };

  const policy = projectPolicy(
    updateRetention(initialRetention, { revision: 0, change: onboarding }),
    projectId,
  );

  return {
    repo,
    local,
    base,
    pull,
    proof,
    review,
    policy,
    select: () => selectCandidates(entry, policy, proof, review, now),
  };
}

it("starts off, checks revisions and preserves project choices and protected names through onboarding", () => {
  expect(initialRetention).toEqual({
    revision: 0,
    defaults: { branches: false, folders: false, protectedBranches: [] },
    projects: [],
  });

  const defaults = updateRetention(initialRetention, {
    revision: 0,
    change: {
      kind: "defaults",
      branches: false,
      folders: false,
      protectedBranches: ["stable"],
    },
  });

  const custom = updateRetention(defaults, {
    revision: 1,
    change: {
      kind: "project",
      projectId,
      branches: false,
      folders: null,
      protectedBranches: ["deploy"],
    },
  });

  expect(() =>
    updateRetention(custom, { revision: 1, change: onboarding }),
  ).toThrow(/changed/i);
  const optedIn = updateRetention(custom, { revision: 2, change: onboarding });
  expect(projectPolicy(optedIn, projectId)).toEqual({
    branches: false,
    folders: true,
    protectedBranches: new Set(["stable", "deploy"]),
  });
  expect(projectPolicy(optedIn, "new-project")).toEqual({
    branches: true,
    folders: true,
    protectedBranches: new Set(["stable"]),
  });
  expect(() =>
    updateRetention(optedIn, { revision: 3, change: onboarding }),
  ).toThrow(/already/i);

  const reset = updateRetention(optedIn, {
    revision: 3,
    change: {
      kind: "project",
      projectId,
      branches: null,
      folders: null,
      protectedBranches: [],
    },
  });

  expect(reset.projects).toEqual([]);
  expect(projectPolicy(reset, projectId)).toEqual(
    projectPolicy(optedIn, "new-project"),
  );
  expect(optedIn.projects).toHaveLength(1);
});

it("rejects incomplete opt-ins, wildcard protections and malformed merge evidence", () => {
  const { proof, pull, select } = fixture();
  const defaults = { kind: "defaults", branches: true, folders: true };

  for (const change of [
    defaults,
    { ...defaults, protectedBranches: ["release/*"] },
    { kind: "onboarding", folders: false },
  ]) {
    expect(gitRetentionUpdate.safeParse({ revision: 0, change }).success).toBe(
      false,
    );
  }

  expect(mergeEvidence.parse(proof)).toEqual(proof);

  for (const bad of [
    { defaultHead: "b" },
    { open: undefined },
    { open: [{ number: 5, branch: "topic", base: "trunk" }] },
    { merged: [{ ...pull, head: "abc" }] },
    { merged: [{ ...pull, merge: undefined }] },
  ]) {
    expect(mergeEvidence.safeParse({ ...proof, ...bad }).success).toBe(false);
  }

  const [candidate] = select();
  expect(verifiedCandidate.parse(candidate)).toEqual(candidate);
  expect(
    verifiedCandidate.safeParse({ ...candidate, retainedHead: undefined })
      .success,
  ).toBe(false);
});

it("keeps local removal categories independent, including checked out branches", () => {
  const { local, policy, select, pull, repo } = fixture();
  policy.branches = false;
  policy.folders = false;
  expect(select()).toEqual([]);
  policy.folders = true;
  expect(select()).toEqual([]);
  local.worktrees.push("/work/topic");
  expect(select()).toEqual([]);

  const checkout: Repository["worktrees"][number] = {
    path: "/work/topic",
    branch: local.name,
    head: local.head,
    locked: false,
    missing: false,
    bare: false,
    error: null,
    dirty: false,
    dirtyFiles: [],
    ignored: false,
    lastActivityAt: now,
    unsavedCommitCount: 0,
    ahead: 1,
    behind: 1,
    storage: {
      status: "unavailable",
      allocatedBytes: null,
      reclaimableBytes: null,
      measuredAt: new Date(now).toISOString(),
      error: null,
    },
    purgeReady: false,
    preserveIn: null,
    reasons: [],
  };

  repo.worktrees.push(checkout);
  expect(select()).toEqual([]);
  checkout.lastActivityAt = now - 7 * day;
  expect(select()).toEqual([
    {
      projectId,
      projectName: "Alpha",
      repo: "/repo",
      githubRepo: "owner/repo",
      pull,
      retainedHead: defaultHead,
      folder: "/work/topic",
      removeBranch: false,
    },
  ]);
  policy.branches = true;
  expect(select()).toMatchObject([
    { folder: "/work/topic", removeBranch: true },
  ]);
  local.worktrees.push("/work/second");
  expect(select()).toEqual([]);
  policy.folders = false;
  local.worktrees.pop();
  expect(select()).toEqual([]);
  local.worktrees.pop();
  expect(select()).toMatchObject([{ folder: null, removeBranch: true }]);
});

it("requires the same repository, matching local default branch, correct target and exact PR head", () => {
  const { repo, proof, base, pull, select, review } = fixture();
  proof.repo = "other/repo";
  expect(select()).toEqual([]);
  proof.repo = "owner/repo";
  repo.githubRepo = null;
  expect(select()).toEqual([]);
  repo.githubRepo = "owner/repo";
  repo.branches.shift();
  expect(select()).toEqual([]);
  repo.branches.unshift(base);
  base.head = "d".repeat(40);
  expect(select()).toEqual([]);
  expect(review.items[0]?.reason).toMatch(/default branch/i);
  base.head = defaultHead;
  pull.base = "other";
  expect(select()).toEqual([]);
  pull.base = "trunk";
  pull.head = "e".repeat(40);
  expect(select()).toEqual([]);
  pull.head = topicHead;
  expect(select()).toHaveLength(1);
});

it("keeps reused branches and branches whose activity cannot be dated", () => {
  const { local, select, proof, pull } = fixture();
  local.lastActivityAt = now;
  expect(select()).toEqual([]);
  local.lastActivityAt = null;
  expect(select()).toEqual([]);
  local.lastActivityAt = now - 7 * day;
  proof.merged.push({ ...pull, number: 87, head: "f".repeat(40) });
  expect(select()).toEqual([]);
});

it("keeps reserved names, project exceptions and the configured default branch", () => {
  const { repo, policy, proof, pull, select, review } = fixture();

  const protectedNames = [
    "main",
    "master",
    "private-release/old",
    "release/final",
    "storage-keepers/archive",
    "deploy",
  ];

  policy.protectedBranches.add("deploy");
  repo.branches.push(...protectedNames.map((name) => branch(name)));
  proof.merged = repo.branches.map(({ name, head }) => ({
    ...pull,
    branch: name,
    head,
  }));
  expect(select().map((candidate) => candidate.pull.branch)).toEqual(["topic"]);
  expect(review.items).toEqual([]);
});

it("holds both ends of open PRs across other targets and reports stale PRs only at 14 days", () => {
  const { repo, proof, pull, select, review } = fixture();
  repo.branches.push(branch("stack"));
  proof.merged.push({ ...pull, branch: "stack", number: 43 });

  const open = {
    number: 44,
    branch: "topic",
    base: "stack",
    updatedAt: new Date(now - 14 * day + 1).toISOString(),
  };

  proof.open.push(open);
  expect(select()).toEqual([]);
  expect(review.items).toEqual([]);
  open.updatedAt = new Date(now - 14 * day).toISOString();
  expect(select()).toEqual([]);
  expect(review.items).toMatchObject([
    { projectId, branch: "topic", reason: expect.stringMatching(/#44/) },
  ]);
});

it("flags seven-day idle branches for review without deleting them or guessing missing dates", () => {
  const { proof, repo, review, select } = fixture();
  proof.merged = [];
  repo.branches.push(
    branch("recent", { lastActivityAt: now - 7 * day + 1 }),
    branch("unknown", { lastActivityAt: null }),
  );
  expect(select()).toEqual([]);
  expect(review.items).toEqual([
    expect.objectContaining({
      projectId,
      repo: "owner/repo",
      branch: "topic",
      reason: expect.stringMatching(/7 days/),
    }),
  ]);
});
