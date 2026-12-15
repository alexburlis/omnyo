import { expect, it } from "vitest";
import { reviewedChecks } from "./bot-suggestion-checks.js";

it("reuses the current issuer's watch and occurrence without guessing missing completion times", () => {
  const check = {
    provider: "actions",
    id: 12,
    name: "Build",
    attempt: 1,
    revision: "revision",
    pending: false,
    conclusion: "failure",
  };

  const row = { key: "build-stream", revision: check.revision, completedAt: 1 };

  const w = {
    watchId: "watch",
    grantId: "grant",
    grantRevision: 1,
    connectionRevision: "one",
    epoch: 2,
    head: "a".repeat(40),
    target: { repo: "acme/web", number: 3, repositoryId: 42 },
    complete: true,
    ready: true,
    checks: [check],
    occurrences: [row],
  };

  const items = reviewedChecks(w)!;
  expect(items).toMatchObject([
    {
      watchId: "watch",
      epoch: 2,
      revision: "revision",
      observedAt: 1,
      head: w.head,
    },
  ]);
  expect(reviewedChecks({ ...w, ready: false })).toBeNull();
  expect(reviewedChecks({ ...w, occurrences: [] })).toBeNull();
  expect(reviewedChecks({ ...w, occurrences: [row, row] })).toBeNull();
  expect(
    reviewedChecks({
      ...w,
      occurrences: [{ ...row, completedAt: Date.now() + 60000 }],
    }),
  ).toBeNull();
  expect(reviewedChecks({ ...w, epoch: 3 })![0]!.reference).not.toBe(
    items[0]!.reference,
  );
  expect(
    reviewedChecks({ ...w, checks: [{ ...check, pending: true }] }),
  ).toEqual([]);
});
