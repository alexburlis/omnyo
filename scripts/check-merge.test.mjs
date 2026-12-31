import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMerge } from "./check-merge.mjs";

const head = "a".repeat(40);

const base = "b".repeat(40);

function fixture({
  fail,
  change,
  dirty = false,
  whileWaiting = {},
  timers,
  diff,
  changedFiles = ["apps/app/src/Dialog.tsx"],
  blobs = {},
} = {}) {
  const commands = [];
  const admissions = [];
  const checks = [];
  const githubInQueue = [];

  async function run(tool, args, admitted = false) {
    commands.push([tool, ...args]);
    const changed = checks.length > 0;

    if (tool === "gh" && args[1] === "view") {
      githubInQueue.push(admitted);

      return JSON.stringify({
        headRefOid: head,
        baseRefOid: base,
        baseRefName: "main",
        isDraft: false,
        state: "OPEN",
        ...(changed ? change : {}),
        ...(admitted ? whileWaiting.pr : {}),
      });
    }

    if (args[0] === "rev-parse")
      return admitted ? (whileWaiting.head ?? head) : head;

    if (args[0] === "status")
      return (admitted && whileWaiting.dirty) || (dirty && changed)
        ? " M edited.tsx"
        : "";

    if (args[0] === "merge-base") {
      if (fail === "behind") throw new Error("Missing main changes");

      return "";
    }

    if (args[0] === "diff") {
      assert.ok(args.includes("--name-status"));

      return diff ?? changedFiles.map((file) => "M\0" + file + "\0").join("");
    }

    if (args[0] === "show") {
      if (Object.hasOwn(blobs, args[1])) return blobs[args[1]];

      throw new Error("Missing blob " + args[1]);
    }

    throw new Error("Unexpected command");
  }

  async function queue(options, verify) {
    admissions.push(options);

    if (fail === "wait") throw new Error("Wait expired");

    const waitedMs = 360_000;
    timers?.tick(waitedMs);

    return verify({
      waitedMs,
      async runCommand(tool, args, { timeoutMs }) {
        if (tool !== "pnpm")
          return { code: 0, stdout: await run(tool, args, true) };

        commands.push([tool, ...args]);
        const script = args[0] === "run" ? args[1] : args[0];

        checks.push({ script, start: Date.now(), timeoutMs });
        await Promise.resolve();
        timers?.tick(299_999);

        if (fail === "execution") throw new Error("Execution expired");

        if (fail === "signal") return { code: null, signal: "SIGTERM" };

        return { code: script === fail ? 1 : 0 };
      },
    });
  }

  return {
    verify: (args = ["204"]) => checkMerge(args, run, queue),
    commands,
    admissions,
    checks,
    githubInQueue,
  };
}

test("UI, desktop, overlay, or dependency PRs run both check:overlays and check:overlays:native", async () => {
  for (const changedFiles of [
    ["apps/app/src/Dialog.tsx"],
    ["apps/desktop/src/main.ts"],
    ["plugins/tasks/shell/data.ts"],
    ["packages/plugin-sdk/src/testing/stable-transition.ts"],
    ["pnpm-lock.yaml"],
    ["DESIGN.md"],
  ]) {
    const f = fixture({ changedFiles });
    assert.deepEqual(await f.verify(), {
      pr: "204",
      head,
      base,
      nativeOverlayChecked: true,
      inboxOrderChecked: false,
      tasksBoardChecked: false,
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
        read,
        ["pnpm", "run", "check:overlays"],
        ["pnpm", "run", "check:overlays:native"],
        read,
      ],
    );
    assert.deepEqual(
      f.commands.filter(([, op]) => op === "merge-base"),
      Array(3).fill(["git", "merge-base", "--is-ancestor", base, head]),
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
    assert.deepEqual(await f.verify(), {
      pr: "204",
      head,
      base,
      nativeOverlayChecked: false,
      inboxOrderChecked: false,
      tasksBoardChecked: false,
    });
    assert.deepEqual(
      f.commands
        .filter(([tool]) => tool === "pnpm")
        .map(([, , script]) => script),
      ["check:overlays"],
    );
  }
});

const topics = "standalone-plugins/chat-topics";

test("Inbox inputs select the ordering check even without a native overlay change", async () => {
  for (const file of [
    `${topics}/app.tsx`,
    `${topics}/app.css`,
    `${topics}/components/section-drag.ts`,
    `${topics}/components/feed.tsx`,
    `${topics}/components/inbox-settings.tsx`,
    `${topics}/lib/inbox-order.ts`,
    `${topics}/lib/inbox-groups.ts`,
    `${topics}/lib/use-inbox-sync.ts`,
    `${topics}/lib/storage.ts`,
    `${topics}/server.ts`,
    `${topics}/package.json`,
    `${topics}/tests/inbox-groups.test.ts`,
    `${topics}/tests/ui-sm.test.ts`,
    `${topics}/tests/row-interactions.e2e.mjs`,
    "standalone-plugins/test-harness/playwright-plugin-app.mjs",
    "packages/domain/src/inbox.ts",
    "packages/plugin-sdk/src/index.ts",
    "apps/app/src/hooks/cache-owners/inbox-snapshot-cache-owner.ts",
    "apps/server/src/services/inbox/store.ts",
  ]) {
    const f = fixture({
      changedFiles: [file],
      blobs: {
        [base + ":" + file]: "export {};",
        [head + ":" + file]: "export {};",
      },
    });

    const result = await f.verify();

    assert.equal(result.inboxOrderChecked, true, file);
    assert.deepEqual(
      f.checks.map(({ script }) => script),
      [
        "check:overlays",
        "check:inbox-order",
        ...(result.nativeOverlayChecked ? ["check:overlays:native"] : []),
      ],
      file,
    );

    if (file === "packages/domain/src/inbox.ts")
      assert.equal(result.nativeOverlayChecked, false);
  }
});

test("a move out of the Inbox still checks the deleted input", async () => {
  const f = fixture({
    diff: [
      "D",
      `${topics}/components/section-drag.ts`,
      "A",
      "other.ts",
      "",
    ].join("\0"),
  });

  assert.equal((await f.verify()).inboxOrderChecked, true);
});

test("one diff and one queue slot cover mixed changes", async () => {
  const f = fixture({
    diff: [
      "M",
      "apps/app/src/Dialog.tsx",
      "M",
      `${topics}/lib/inbox-order.ts`,
      "A",
      `${topics}/tests/inbox-new.test.ts`,
      "D",
      "plugins/tasks/views/work/board.tsx",
      "M",
      "plugins/tasks/views/board/index.tsx",
      "",
    ].join("\0"),
  });

  const result = await f.verify();
  assert.equal(result.inboxOrderChecked, true);
  assert.equal(result.tasksBoardChecked, true);
  assert.equal(result.nativeOverlayChecked, true);
  assert.equal(f.admissions.length, 1);
  assert.equal(f.admissions[0].build, true);
  assert.deepEqual(
    f.commands.filter(([, op]) => op === "diff"),
    [
      [
        "git",
        "diff",
        "--no-ext-diff",
        "--no-renames",
        "--name-status",
        "-z",
        base,
        head,
        "--",
      ],
    ],
  );
  assert.deepEqual(
    f.checks.map(({ script }) => script),
    ["check:overlays", "check:inbox-order", "test", "check:overlays:native"],
  );
  assert.deepEqual(f.githubInQueue, [false, true, false]);
});

test("unrelated changes skip Inbox ordering and Tasks board tests", async () => {
  const f = fixture({
    changedFiles: [
      `${topics}/README.md`,
      `${topics}/lib/tags.ts`,
      "apps/web/src/features/pages/inbox.ts",
      "docs/inbox.md",
      "plugins/tasks/views/work/detail.tsx",
      "plugins/tasks/tests/dashboard.test.tsx",
      "apps/app/src/Page.tsx",
    ],
  });

  const result = await f.verify();
  assert.equal(result.inboxOrderChecked, false);
  assert.equal(result.tasksBoardChecked, false);
  assert.equal(f.admissions[0].build, false);
  assert.deepEqual(
    f.checks.map(({ script }) => script),
    ["check:overlays", "check:overlays:native"],
  );
});

test("an ordering failure rejects the merge check before native smoke runs", async () => {
  const f = fixture({
    changedFiles: [`${topics}/app.css`],
    fail: "check:inbox-order",
  });

  await assert.rejects(f.verify(), /check:inbox-order failed/u);
  assert.deepEqual(
    f.checks.map(({ script }) => script),
    ["check:overlays", "check:inbox-order"],
  );
});

const boardCommand = [
  "pnpm",
  "test",
  "--",
  "plugins/tasks/views/board/drop-position.test.ts",
  "plugins/tasks/views/board/board-drag.test.tsx",
];

const pnpmCommands = (f) => f.commands.filter(([tool]) => tool === "pnpm");

test("Tasks board edits require both suites even without native overlays", async () => {
  for (const file of [
    "plugins/tasks/views/board/drop-position.ts",
    "plugins/tasks/views/board/drop-position.test.ts",
    "plugins/tasks/views/board/board-drag.test.tsx",
    "plugins/tasks/views/work/board.tsx",
    "plugins/tasks/tests/board-stability.ts",
    "plugins/tasks/tests/board-stability.test.tsx",
    "plugins/tasks/tests/project-board.tsx",
    "plugins/tasks/tests/work-board.tsx",
  ]) {
    const f = fixture({
      changedFiles: [file],
      blobs: {
        [base + ":" + file]: "export const offset = 1;",
        [head + ":" + file]: "export const offset = 2;",
      },
    });

    const result = await f.verify();
    assert.equal(result.tasksBoardChecked, true, file);
    assert.equal(result.nativeOverlayChecked, file.endsWith(".tsx"), file);
    assert.equal(f.admissions[0].build, true, file);
    assert.deepEqual(
      pnpmCommands(f),
      [
        ["pnpm", "run", "check:overlays"],
        boardCommand,
        ...(result.nativeOverlayChecked
          ? [["pnpm", "run", "check:overlays:native"]]
          : []),
      ],
      file,
    );
  }
});

test("a failed board check stops merge verification before native smoke", async () => {
  const changedFiles = ["plugins/tasks/views/board/index.tsx"];
  const expected = [["pnpm", "run", "check:overlays"], boardCommand];

  const ok = fixture({ changedFiles });
  await ok.verify();
  assert.deepEqual(pnpmCommands(ok), [
    ...expected,
    ["pnpm", "run", "check:overlays:native"],
  ]);

  const failed = fixture({ changedFiles, fail: "test" });
  await assert.rejects(failed.verify(), {
    message: `${boardCommand.join(" ")} failed (exit 1).`,
  });
  assert.deepEqual(pnpmCommands(failed), expected);
});

test("ambiguous git changes keep all conditional checks enabled", async () => {
  for (const diff of ["M\0truncated.ts", "U\0unknown.ts\0"]) {
    const f = fixture({ diff });
    const result = await f.verify();
    assert.equal(result.tasksBoardChecked, true);
    assert.deepEqual(pnpmCommands(f), [
      ["pnpm", "run", "check:overlays"],
      ["pnpm", "run", "check:inbox-order"],
      boardCommand,
      ["pnpm", "run", "check:overlays:native"],
    ]);
    assert.equal(result.inboxOrderChecked, true);
    assert.equal(result.nativeOverlayChecked, true);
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
    await assert.rejects(f.verify());
  }
});

test("one normal admission after a six-minute wait gives each overlay five full minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const f = fixture({ timers: t.mock.timers });
  await f.verify();
  assert.equal(f.admissions.length, 1);
  const [request] = f.admissions;
  assert.equal(request.priority ?? "normal", "normal");
  assert.equal(request.taskClass, "merge");
  assert.equal(request.pr, 204);
  assert.equal(request.supersedeScope ?? null, null);
  assert.deepEqual(f.githubInQueue, [false, true, false]);
  assert.deepEqual(f.checks, [
    { script: "check:overlays", start: 360_000, timeoutMs: 300_000 },
    { script: "check:overlays:native", start: 659_999, timeoutMs: 300_000 },
  ]);
});

test("fails fast with pr_already_closed before checking git or queueing when PR is already CLOSED or MERGED", async () => {
  for (const state of ["CLOSED", "MERGED"]) {
    const commands = [];
    let queued = false;

    const invoke = async (tool, args) => {
      commands.push([tool, ...args]);

      if (tool === "gh" && args[1] === "view") {
        return JSON.stringify({
          headRefOid: head,
          baseRefOid: base,
          baseRefName: "main",
          isDraft: false,
          state,
        });
      }

      throw new Error(`Unexpected command: ${tool} ${args.join(" ")}`);
    };

    const queue = async () => {
      queued = true;
    };

    await assert.rejects(
      checkMerge(["513"], invoke, queue),
      new RegExp(`pr_already_closed: PR #513 is ${state}`, "u"),
    );

    assert.equal(queued, false);
    assert.equal(commands.length, 1);
    assert.equal(commands[0][0], "gh");
  }
});

test("changes while waiting invalidate the snapshot before any check starts", async () => {
  const moved = "c".repeat(40);

  for (const whileWaiting of [
    { dirty: true },
    { head: moved },
    { pr: { headRefOid: moved } },
    { head: moved, pr: { headRefOid: moved } },
    { pr: { baseRefOid: moved } },
    { pr: { isDraft: true } },
  ]) {
    const f = fixture({ whileWaiting, changedFiles: [`${topics}/app.tsx`] });
    await assert.rejects(f.verify(), /clean checkout|changed|open, ready/u);
    assert.deepEqual(f.checks, []);
  }
});

test("an expired wait starts nothing and an interrupted static check stops the sequence", async () => {
  for (const fail of ["wait", "execution", "signal", "check:overlays"]) {
    const f = fixture({ fail });
    await assert.rejects(f.verify(), /expired|failed/u);
    assert.equal(f.checks.length, fail === "wait" ? 0 : 1);
  }
});

test("only accepts a pull request number", async () => {
  for (const args of [[], ["--help"], ["204", "extra"]]) {
    const f = fixture();
    await assert.rejects(f.verify(args), /Usage/u);
    assert.deepEqual(f.commands, []);
  }
});

test("settles mandatory and unrelated paths without fetching any blobs", async () => {
  const sources = Array.from(
    { length: 25 },
    (_, n) => "apps/server/src/" + n + ".ts",
  );

  for (const [changedFiles, expected] of [
    [[sources[0], "apps/desktop/package.json", "apps/app/src/Page.tsx"], true],
    [sources, true],
    [["scripts/tasks.mjs", "README.md"], false],
  ]) {
    const f = fixture({ changedFiles });
    assert.equal((await f.verify()).nativeOverlayChecked, expected);
    assert.deepEqual(
      f.commands.filter(([, op]) => op === "show"),
      [],
    );
  }
});

test("inspects both revisions, stops at a site and keeps native coverage on read failure", async () => {
  const file = "apps/server/src/window.ts";
  const plain = "export const value = 0;";
  const site = "new BrowserWindow({ alwaysOnTop: true });";

  for (const [before, after] of [
    [site, plain],
    [plain, site],
    [undefined, plain],
  ]) {
    const blobs = { [head + ":" + file]: after };

    if (before) blobs[base + ":" + file] = before;

    const f = fixture({
      changedFiles: [file, "apps/server/src/other.ts"],
      blobs,
    });

    assert.equal((await f.verify()).nativeOverlayChecked, true);
    assert.deepEqual(
      f.commands
        .filter(([, op]) => op === "show")
        .map(([, , ref]) => ref)
        .sort(),
      [head + ":" + file, base + ":" + file].sort(),
    );
  }
});
