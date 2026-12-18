import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMerge } from "./check-merge.mjs";

const head = "a".repeat(40);

const base = "b".repeat(40);

function fixture({
  fail,
  change,
  dirty = false,
  changedFiles = ["apps/app/src/Dialog.tsx"],
  blobs = {},
} = {}) {
  const commands = [];
  let checks = 0;

  async function run(tool, args) {
    commands.push([tool, ...args]);
    const changed = checks > 0;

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

    if (args[0] === "diff") {
      return changedFiles.join("\0");
    }

    if (args[0] === "show") {
      if (Object.hasOwn(blobs, args[1])) return blobs[args[1]];

      throw new Error("Missing blob " + args[1]);
    }

    throw new Error("Unexpected command");
  }

  return { run, commands };
}

test("UI, desktop, overlay, or dependency PRs run both check:overlays and check:overlays:native", async () => {
  for (const changedFiles of [
    ["apps/app/src/Dialog.tsx"],
    ["apps/desktop/src/main.ts"],
    ["pnpm-lock.yaml"],
    ["DESIGN.md"],
  ]) {
    const f = fixture({ changedFiles });
    assert.deepEqual(await checkMerge(["204"], f.run), {
      pr: "204",
      head,
      base,
      nativeOverlayChecked: true,
    });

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
  }
});

test("backend, relay, docs, or plain release version-bump PRs skip check:overlays:native", async () => {
  const versionBumpBlobs = {
    [`${base}:apps/desktop/package.json`]: JSON.stringify({
      name: "@omnyo/desktop",
      version: "1.0.371",
    }),
    [`${head}:apps/desktop/package.json`]: JSON.stringify({
      name: "@omnyo/desktop",
      version: "1.0.372",
    }),
    [`${base}:packages/omnyo-app/package.json`]: JSON.stringify({
      name: "omnyo-app",
      version: "1.0.371",
    }),
    [`${head}:packages/omnyo-app/package.json`]: JSON.stringify({
      name: "omnyo-app",
      version: "1.0.372",
    }),
  };

  for (const options of [
    {
      changedFiles: [
        "apps/server/src/routes/threads.ts",
        "apps/relay/src/main.ts",
        "standalone-plugins/sentry/src/auto-solve.ts",
        "README.md",
      ],
      blobs: {
        [`${base}:apps/server/src/routes/threads.ts`]: "export const a = 1;",
        [`${head}:apps/server/src/routes/threads.ts`]: "export const a = 2;",
        [`${base}:apps/relay/src/main.ts`]: "export const b = 1;",
        [`${head}:apps/relay/src/main.ts`]: "export const b = 2;",
        [`${base}:standalone-plugins/sentry/src/auto-solve.ts`]:
          "export const c = 1;",
        [`${head}:standalone-plugins/sentry/src/auto-solve.ts`]:
          "export const c = 2;",
      },
    },
    {
      changedFiles: [
        "apps/desktop/package.json",
        "packages/omnyo-app/package.json",
      ],
      blobs: versionBumpBlobs,
    },
  ]) {
    const f = fixture(options);
    assert.deepEqual(await checkMerge(["204"], f.run), {
      pr: "204",
      head,
      base,
      nativeOverlayChecked: false,
    });
    assert.deepEqual(
      f.commands
        .filter(([tool]) => tool === "pnpm")
        .map(([, , script]) => script),
      ["check:overlays"],
    );
  }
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
