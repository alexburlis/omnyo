import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMerge } from "./check-merge.mjs";

const head = "a".repeat(40);

const base = "b".repeat(40);

function fixture({ fail, change, dirty = false } = {}) {
  const commands = [];
  let checks = 0;

  async function run(tool, args) {
    commands.push([tool, ...args]);
    const changed = checks === 2;

    if (tool === "pnpm") {
      if (fail === args[1]) throw new Error("Failed " + fail);
      checks++;

      return "";
    }

    if (tool === "gh" && args[1] === "view")
      return JSON.stringify({
        headRefOid: head,
        baseRefOid: base,
        baseRefName: "main",
        isDraft: false,
        state: "OPEN",
        ...(changed ? change : {}),
      });

    if (args[0] === "rev-parse") return head;

    if (args[0] === "status") return dirty && changed ? " M edited.tsx" : "";

    if (args[0] === "merge-base") {
      if (fail === "behind") throw new Error("Missing main changes");

      return "";
    }

    throw new Error("Unexpected command");
  }

  return { run, commands };
}

test("both overlays must pass between two read-only PR inspections", async () => {
  const f = fixture();
  assert.deepEqual(await checkMerge(["204"], f.run), { pr: "204", head, base });

  const read = [
    "gh",
    "pr",
    "view",
    "204",
    "--repo",
    "alexburlis/omnyo",
    "--json",
    "state,isDraft,baseRefName,headRefOid,baseRefOid",
  ];

  assert.deepEqual(
    f.commands.filter(([tool]) => tool !== "git"),
    [
      read,
      ["pnpm", "run", "check:overlays"],
      ["pnpm", "run", "check:overlays:native"],
      read,
    ],
  );
  assert.deepEqual(
    f.commands.filter(([, op]) => op === "merge-base"),
    Array(2).fill(["git", "merge-base", "--is-ancestor", base, head]),
  );
});

test("rejects failed checks, dirty worktrees, stale heads and changes to main", async () => {
  for (const options of [
    { fail: "check:overlays" },
    { fail: "check:overlays:native" },
    { fail: "behind" },
    { dirty: true },
    { change: { headRefOid: base } },
    { change: { baseRefOid: head } },
    { change: { isDraft: true } },
    { change: { state: "CLOSED" } },
  ]) {
    const f = fixture(options);
    await assert.rejects(checkMerge(["204"], f.run));
  }
});

test("only accepts a pull request number", async () => {
  for (const args of [[], ["--help"], ["204", "extra"]]) {
    const f = fixture();
    await assert.rejects(checkMerge(args, f.run), /Usage/u);
    assert.deepEqual(f.commands, []);
  }
});
