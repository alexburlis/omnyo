import { expect, it } from "vitest";
import { protectedReference } from "../launch-claims.js";
import { resolveAutoTarget, verifyHead } from "../launch-target.js";

const target = { repo: "acme/web", repositoryId: 37, prNumber: 84, head: "a".repeat(40) };

const repo = { id: 37, full_name: "acme/web" };

it.each([
  { ref: "feature", repo: { id: 99, full_name: "other/web" } },
  { ref: "feature", repo: { id: 37, full_name: "other/web" } },
  { ref: "refs/pull/84/merge", repo },
  { ref: "refs/merge-queue/main", repo },
  { ref: "gh-readonly-queue/main/pr-84", repo },
  { ref: "pull/84/merge", repo },
])("holds the same commit from a changed source or synthetic ref %#", async (source) => {
  const read = async () => ({
    number: 84,
    state: "open",
    draft: false,
    head: { sha: target.head, ...source },
    base: { repo },
  });

  await expect(verifyHead(read, target)).rejects.toThrow(/verify/);
  await expect(
    resolveAutoTarget(read, {
      githubRepository: target.repo,
      eventKey: "review",
      eventUrl: "https://github.com/acme/web/pull/84",
    }),
  ).rejects.toThrow(/verify/);
});

it("requires a real assignment generation at the claim boundary", () => {
  expect(
    protectedReference.safeParse({
      kind: "private",
      assignmentId: "a",
      generation: 0,
      requestId: "r",
    }).success,
  ).toBe(false);
  expect(
    protectedReference.safeParse({ kind: "work", taskId: "a", generation: 0, attemptId: "r" })
      .success,
  ).toBe(false);
});
