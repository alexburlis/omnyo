import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "@omnyo/test-helpers";
import { sdk } from "@/lib/sdk";
import { editReview } from "./edit-review";

vi.mock("@/lib/sdk", () => ({
  sdk: { environments: { diffFiles: vi.fn(), diffPatch: vi.fn() } },
}));

const path = "memory-pressure.ts";

const head = "a".repeat(40);

const base = "b".repeat(40);

const workspace = makeWorkspaceStatus({
  checkout: { kind: "detached", headSha: head },
  workingTree: makeWorkspaceWorkingTree({
    files: [{ path, status: "M", insertions: 1, deletions: 1 }],
  }),
});

const hints = { environmentId: "one", peers: ["two"], shared: [] };

it("checks actual overlapping lines against a fixed base and ignores context, identical edits and incomplete evidence", async () => {
  const review = editReview({ ...workspace, editReview: hints })!;
  expect(sdk.environments.diffFiles).not.toHaveBeenCalled();
  vi.mocked(sdk.environments.diffFiles).mockResolvedValue({
    outcome: "available",
    files: [
      {
        path,
        previousPath: null,
        binary: false,
        origin: "tracked",
        additions: 1,
        deletions: 1,
        changeKind: "modified",
        loadMode: "auto",
      },
    ],
    initialPatches: [],
    truncated: false,
    shortstat: "",
    mergeBaseRef: base,
  });

  const patch = (n: number, v: string) =>
    "@@ -" + n + ",3 +" + n + ",3 @@\n before\n-120\n+" + v + "\n after\n";

  let peer = patch(53, "75");
  vi.mocked(sdk.environments.diffPatch).mockImplementation(async (args) => {
    expect(args.target).toEqual({ type: "all", mergeBaseBranch: base });

    return {
      outcome: "available",
      patches: [
        {
          path,
          truncated: false,
          patch: args.environmentId === "one" ? patch(52, "90") : peer,
        },
      ],
    };
  });
  const signal = new AbortController().signal;
  expect(await review(signal)).toEqual([]);
  peer = patch(52, "90");
  expect(await review(signal)).toEqual([]);
  peer = patch(52, "75").slice(0, -8);
  expect(await review(signal)).toEqual([]);
  peer = patch(52, "75");
  const warnings = await review(signal);
  expect(warnings).toMatchObject([
    { path, line: 53, comparison: { base: "120", local: "90", peer: "75" } },
  ]);
  peer = patch(52, "60");
  expect((await review(signal))[0].revision).not.toEqual(warnings[0].revision);
});

it("checks the live lines before showing a shared-checkout warning", async () => {
  const addedDigest = createHash("sha256")
    .update(JSON.stringify(["both"]))
    .digest("hex");

  const review = editReview({
    ...workspace,
    editReview: {
      ...hints,
      peers: [],
      shared: [{ path, line: 1, revision: "current", addedDigest }],
    },
  })!;

  let replacement = "both";
  vi.mocked(sdk.environments.diffPatch).mockImplementation(async (args) => {
    expect(args.target).toEqual({ type: "uncommitted" });

    return {
      outcome: "available",
      patches: [
        {
          path,
          truncated: false,
          patch: "@@ -1 +1 @@\n-base\n+" + replacement + "\n",
        },
      ],
    };
  });
  const signal = new AbortController().signal;
  expect(await review(signal)).toEqual([
    {
      path,
      line: 1,
      revision: "current",
      comparison: { base: "base", local: "both" },
    },
  ]);
  replacement = "resolved";
  expect(await review(signal)).toEqual([]);
});
