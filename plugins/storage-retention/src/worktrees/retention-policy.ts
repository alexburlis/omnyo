import { z } from "zod";
import type {
  GitRetention,
  GitRetentionUpdate,
  GitReview,
  SavedScan,
} from "./contract.js";

export const initialRetention: GitRetention = {
  revision: 0,
  defaults: { branches: false, folders: false, protectedBranches: [] },
  projects: [],
};

export function updateRetention(
  current: GitRetention,
  { change, revision }: GitRetentionUpdate,
): GitRetention {
  if (revision !== current.revision)
    throw new Error("Cleanup settings changed. Refresh and try again.");
  const next = { ...current, revision: revision + 1 };

  switch (change.kind) {
    case "onboarding":
      if (current.defaults.branches || current.defaults.folders)
        throw new Error("Cleanup is already configured.");

      return {
        ...next,
        defaults: { ...current.defaults, branches: true, folders: true },
      };
    case "defaults":
      return {
        ...next,
        defaults: {
          branches: change.branches,
          folders: change.folders,
          protectedBranches: change.protectedBranches,
        },
      };
    case "project": {
      const { projectId, branches, folders, protectedBranches } = change;

      const projects = current.projects.filter(
        (row) => row.projectId !== projectId,
      );

      if (branches !== null || folders !== null || protectedBranches.length)
        projects.push({ projectId, branches, folders, protectedBranches });

      return { ...next, projects };
    }
  }
}

export function projectPolicy(policy: GitRetention, projectId: string) {
  const override = policy.projects.find((p) => p.projectId === projectId);

  return {
    branches: override?.branches ?? policy.defaults.branches,
    folders: override?.folders ?? policy.defaults.folders,
    protectedBranches: new Set([
      ...policy.defaults.protectedBranches,
      ...(override?.protectedBranches ?? []),
    ]),
  };
}

const oid = z.string().regex(/^[0-9a-f]{40}$/);

const branch = z
  .string()
  .min(1)
  .refine((name) => !/[\s\0]/u.test(name));

const pull = z.object({
  number: z.number().int().positive(),
  branch,
  base: branch,
});

const merged = pull.extend({
  head: oid,
  merge: oid,
  mergedAt: z.iso.datetime({ offset: true }),
  live: z.boolean(),
});

export const mergeEvidence = z.object({
  repo: z.string().min(1),
  defaultBranch: branch,
  defaultHead: oid,
  open: z.array(pull.extend({ updatedAt: z.iso.datetime({ offset: true }) })),
  merged: z.array(merged),
  hasOlderMerges: z.boolean(),
});

export type Evidence = z.infer<typeof mergeEvidence>;

export const verificationResult = z.union([
  z
    .object({
      repo: z.string().min(1),
      blocked: z.enum(["excluded", "app-access"]),
    })
    .strict(),
  mergeEvidence.strict(),
]);

export const verifiedCandidate = z
  .object({
    projectId: z.string().min(1),
    projectName: z.string(),
    repo: z.string().min(1),
    githubRepo: z.string().min(1),
    pull: merged,
    retainedHead: oid,
    folder: z.string().nullable(),
    removeBranch: z.boolean(),
  })
  .strict();

export type Candidate = z.infer<typeof verifiedCandidate>;

export function protectedName(name: string) {
  return (
    ["main", "master", "HEAD"].includes(name) ||
    /^(?:private-release|storage-keepers|release)\//u.test(name)
  );
}

type Entry = SavedScan["entries"][number];

export function selectCandidates(
  entry: Entry,
  policy: ReturnType<typeof projectPolicy>,
  evidence: Evidence,
  review: GitReview,
  now: number,
) {
  const { repo, projectId, projectName } = entry;
  const selected: Candidate[] = [];

  if (
    !repo?.githubRepo ||
    repo.githubRepo !== evidence.repo.toLowerCase() ||
    (!policy.branches && !policy.folders)
  )
    return selected;
  const base = repo.branches.find((b) => b.name === evidence.defaultBranch);
  const day = 86400000;

  const report = (branch: string, reason: string) =>
    review.items.push({ projectId, repo: repo.githubRepo!, branch, reason });

  const open = new Set(evidence.open.flatMap((pr) => [pr.branch, pr.base]));

  for (const pr of evidence.open) {
    if (Date.parse(pr.updatedAt) <= now - 14 * day)
      report(
        pr.branch,
        `PR #${pr.number} has been inactive for 14 days or more.`,
      );
  }

  for (const b of repo.branches) {
    const { name, head } = b;

    if (
      protectedName(name) ||
      policy.protectedBranches.has(name) ||
      name === evidence.defaultBranch ||
      open.has(name)
    )
      continue;
    const matches = evidence.merged.filter((pr) => pr.branch === name);
    const pull = matches[0];

    if (!pull) {
      if (b.lastActivityAt && b.lastActivityAt <= now - 7 * day)
        report(
          name,
          evidence.hasOlderMerges
            ? "No open PR or local updates for 7 days. Only the 100 most recently updated merged PRs were checked."
            : "No open PR and no local branch updates for at least 7 days.",
        );
      continue;
    }

    if (
      matches.length > 1 ||
      pull.head !== head ||
      pull.base !== evidence.defaultBranch
    ) {
      if (b.lastActivityAt && b.lastActivityAt <= now - 7 * day)
        report(
          name,
          "Could not match this branch tip to a single merge into the default branch.",
        );
      continue;
    }

    if (!b.lastActivityAt || b.lastActivityAt > Date.parse(pull.mergedAt)) {
      report(
        name,
        "Local branch activity is newer than the merge or unavailable.",
      );
      continue;
    }

    if (!base || base.head !== evidence.defaultHead) {
      report(name, "Update the local default branch before cleanup.");
      continue;
    }

    if (
      b.worktrees.length > 1 ||
      (!policy.folders && b.worktrees.length) ||
      (!policy.branches && !b.worktrees.length)
    )
      continue;
    const folder = b.worktrees[0] ?? null;

    if (folder) {
      const worktree = repo.worktrees.find((item) => item.path === folder);

      if (
        !worktree?.lastActivityAt ||
        worktree.lastActivityAt > Date.parse(pull.mergedAt)
      ) {
        report(
          name,
          "Worktree activity is newer than the merge or unavailable.",
        );
        continue;
      }
    }

    selected.push({
      projectId,
      projectName,
      repo: repo.path,
      githubRepo: repo.githubRepo,
      pull,
      retainedHead: base.head,
      folder,
      removeBranch: policy.branches,
    });
  }

  return selected;
}
