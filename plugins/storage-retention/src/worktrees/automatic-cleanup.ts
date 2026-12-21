import { realpath, stat } from "node:fs/promises";
import { experimental_inspectDirectoryProcesses as inspectProcesses } from "@omnyo/plugin-sdk/host";
import {
  git,
  githubOrigin,
  inspectIntegration,
  assertBranchUnused,
} from "./git.js";
import { invalidateWorktreeStorage } from "./storage.js";
import {
  CowWorkspaceEngine,
  readInstanceMountMetadataForWorktree,
} from "omnyo-environment-provider-host/cow-workspace";
import { protectedName, type Candidate } from "./retention-policy.js";
import type { CleanupItem, CleanupResult } from "./cleanup-plan.js";
import { proveLanding } from "./merge-proof.js";

async function verifyLanding({
  repo,
  pull,
  retainedHead,
  githubRepo,
}: Candidate) {
  const { branch, head, base, merge } = pull;

  if (
    protectedName(branch) ||
    branch === base ||
    (await githubOrigin(repo)) !== githubRepo
  )
    throw new Error("Protected branch or repository changed.");

  const [kind, subject] = await Promise.all([
    proveLanding(repo, head, retainedHead, merge),
    git(repo, [
      "for-each-ref",
      "--format=%(symref)",
      "refs/heads/" + branch,
      "refs/heads/" + base,
    ]),
  ]);

  if (subject.trim() || kind === null)
    throw new Error("Cannot verify all merged changes.");

  return kind;
}

async function retireBranch(candidate: Candidate, kind: "ancestor" | "squash") {
  const {
    repo,
    pull: { head, branch, base },
    retainedHead,
  } = candidate;

  const destination = "refs/heads/" + base;
  const source = "refs/heads/" + branch;
  const verify = [`verify ${destination}`, retainedHead];

  if (kind === "squash") {
    const anchor = "refs/omnyo/merged/" + head;

    const previous = (
      await git(repo, ["for-each-ref", "--format=%(objectname)", anchor])
    ).trim();

    verify.push(`${previous ? "verify" : "create"} ${anchor}`, head);
  }

  await assertBranchUnused(repo, branch);
  await git(
    repo,
    ["update-ref", "--no-deref", "--stdin", "-z"],
    undefined,
    {},
    [...verify, `delete ${source}`, head, ""].join("\0"),
  );
}

export async function cleanIntegrated(
  candidate: Candidate,
  protectedPaths: string[],
  chatTargets: ReadonlySet<string>,
  inspect = inspectProcesses,
): Promise<CleanupResult> {
  const { repo, projectId, projectName, folder, pull, removeBranch } =
    candidate;

  const result: CleanupResult = { removed: [], skipped: [] };

  const scope = {
    repo,
    projectId,
    projectName,
    head: pull.head,
    base: pull.base,
    estimatedBytes: null,
  };

  const items: CleanupItem[] = [];

  if (folder) items.push({ ...scope, kind: "folder", target: folder });

  if (removeBranch)
    items.push({ ...scope, kind: "branch", target: pull.branch });
  let hold = "Could not verify local Git history.";

  try {
    const kind = await verifyLanding(candidate);

    for (const item of items) {
      const removingFolder = item.kind === "folder";

      if (removingFolder) {
        hold =
          "A process uses this worktree or its activity could not be verified.";

        if ((await inspect(item.target)).kind !== "idle") throw new Error(hold);
      }

      hold = "The branch, worktree, upstream or project changed.";

      const state = await inspectIntegration(
        candidate,
        protectedPaths,
        chatTargets,
      );

      const b = state.branches.find((entry) => entry.name === pull.branch);

      if (
        !b ||
        b.head !== pull.head ||
        b.deleteBase !== pull.base ||
        b.worktrees.length !== (removingFolder ? 1 : 0)
      )
        throw new Error(hold);

      const reason = b.reasons.find(
        (reason) =>
          !removingFolder || reason !== "Checked out in a working folder",
      );

      if (reason) {
        hold = reason;
        throw new Error(reason);
      }

      if (!b.lastActivityAt || b.lastActivityAt > Date.parse(pull.mergedAt)) {
        hold = "Local branch activity is newer than the merge or unavailable.";
        throw new Error(hold);
      }

      if (removingFolder) {
        const w = state.worktrees.find((w) => w.path === item.target);

        if (
          !w?.purgeReady ||
          w.head !== pull.head ||
          w.branch !== pull.branch ||
          w.preserveIn !== pull.base
        ) {
          hold = w?.reasons[0] ?? hold;
          throw new Error(hold);
        }

        if (!w.lastActivityAt || w.lastActivityAt > Date.parse(pull.mergedAt)) {
          hold = "Worktree activity is newer than the merge or unavailable.";
          throw new Error(hold);
        }

        if (
          (await realpath(w.path)) !== w.path ||
          !(await stat(w.path)).isDirectory()
        )
          throw new Error(hold);

        const [current, liveBase, liveName] = await Promise.all([
          git(w.path, ["rev-parse", "HEAD"]),
          git(repo, ["rev-parse", "refs/heads/" + pull.base]),
          git(w.path, ["symbolic-ref", "HEAD"]),
        ]);

        if (
          current.trim() !== pull.head ||
          liveBase.trim() !== candidate.retainedHead ||
          liveName.trim() !== "refs/heads/" + pull.branch
        )
          throw new Error(hold);
        hold = "Worktree activity changed during cleanup.";

        if ((await inspect(w.path)).kind !== "idle") throw new Error(hold);

        if (
          await git(w.path, [
            "status",
            "--porcelain=v1",
            "--ignored",
            "--untracked-files=all",
            "-z",
          ])
        )
          throw new Error(hold);
        hold = "Git refused to remove the worktree.";
        const cowMeta = await readInstanceMountMetadataForWorktree(w.path);

        if (cowMeta !== null) {
          const engine = new CowWorkspaceEngine({ cowRoot: cowMeta.cowRoot });
          await engine.retireWorkspace({
            targetOrId: cowMeta.instanceId,
            force: false,
          });
        } else {
          await git(repo, ["worktree", "remove", "--", w.path]);
        }

        invalidateWorktreeStorage(w.path);
      } else {
        hold = "Git could not confirm and remove this branch.";
        await retireBranch(candidate, kind);
      }

      result.removed.push({ ...item, freedBytes: null });
    }
  } catch {
    result.skipped = items
      .slice(result.removed.length)
      .map((item) => ({ ...item, reason: hold }));
  }

  return result;
}
