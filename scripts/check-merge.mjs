import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";
import { withBuildQueue } from "./build-queue.mjs";
import {
  needsNativeOverlayForMerge,
  readMergeChanges,
} from "./lib/overlay-inputs.mjs";

const execute = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

const chatTopics = "standalone-plugins/chat-topics/";

const chatTopicsOrderInputs = new Set([
  "app.tsx",
  "app.css",
  "server.ts",
  "package.json",
  "components/feed.tsx",
  "components/feed-window.ts",
  "components/section-drag.ts",
  "lib/contract.ts",
  "lib/feed-store.ts",
  "lib/feed.ts",
  "lib/grouping.ts",
  "lib/records.ts",
  "lib/storage.ts",
  "lib/use-order-freeze.ts",
  "tests/row-interactions.e2e.mjs",
  "tests/server.test.ts",
  "tests/ui-sm.test.ts",
  "tests/work-fixtures.ts",
]);

const inboxSourceRoots = [
  chatTopics,
  "apps/app/",
  "apps/desktop/",
  "apps/mobile/",
  "apps/server/",
  "packages/domain/",
  "packages/plugin-sdk/",
  "packages/sdk/",
  "packages/server-contract/",
];

function affectsInboxOrder({ file }) {
  if (
    file === "packages/plugin-sdk/src/index.ts" ||
    file === "standalone-plugins/test-harness/playwright-plugin-app.mjs"
  )
    return true;

  if (
    file.startsWith(chatTopics) &&
    chatTopicsOrderInputs.has(file.slice(chatTopics.length))
  )
    return true;

  return (
    /inbox.*\.(?:[cm]?[jt]sx?|s?css)$/iu.test(file) &&
    inboxSourceRoots.some((root) => file.startsWith(root))
  );
}

function affectsTasksBoard({ file }) {
  return (
    file.startsWith("plugins/tasks/views/board/") ||
    file.startsWith("plugins/tasks/views/work/board.") ||
    /^plugins\/tasks\/tests\/(?:\w+-)?board\b/u.test(file)
  );
}

async function run(command, args) {
  const { stdout, stderr } = await execute(command, args, {
    cwd: repoRoot,
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (stderr) process.stderr.write(stderr);

  return stdout.trim();
}

async function runQueued(context, command, args) {
  const check = command === "pnpm";

  const { code, signal, stdout, stderr } = await context.runCommand(
    command,
    args,
    {
      cwd: repoRoot,
      timeoutMs: check ? 300_000 : 60_000,
      stdio: check ? "inherit" : "pipe",
    },
  );

  if (stderr) process.stderr.write(stderr);

  if (signal || code !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed (${signal || "exit " + code}).`,
    );

  return stdout?.toString().trim() ?? "";
}

export async function checkMerge(args, invoke = run, queue = withBuildQueue) {
  const [number] = args;

  if (args.length !== 1 || !/^[1-9]\d*$/u.test(number))
    throw new Error("Usage: pnpm check:merge <PR number>");

  async function snapshot(context) {
    const read = context
      ? (tool, argv) => runQueued(context, tool, argv)
      : invoke;

    const localHead = () => read("git", ["rev-parse", "HEAD"]);

    const status = () =>
      read("git", ["status", "--porcelain", "--untracked-files=normal"]);

    const pullRequest = () =>
      read("gh", [
        "pr",
        "view",
        number,
        "--repo",
        RELEASES_REPOSITORY,
        "--json",
        "state,isDraft,baseRefName,headRefOid,baseRefOid",
      ]);

    const [metadata, head, changes] = context
      ? [await pullRequest(), await localHead(), await status()]
      : await (async () => {
          const prJson = await pullRequest();
          const parsed = JSON.parse(prJson);

          if (parsed.state === "CLOSED" || parsed.state === "MERGED")
            throw new Error(
              `pr_already_closed: PR #${number} is ${parsed.state}; refusing to run merge checks.`,
            );

          const [local, statusText] = await Promise.all([
            localHead(),
            status(),
          ]);

          return [prJson, local, statusText];
        })();

    const pr = JSON.parse(metadata);

    if (pr.state === "CLOSED" || pr.state === "MERGED")
      throw new Error(
        `pr_already_closed: PR #${number} is ${pr.state}; refusing to run merge checks.`,
      );

    if (changes || !/^[a-f0-9]{40}$/u.test(head) || head !== pr.headRefOid)
      throw new Error("Use a clean checkout of the current pull request head.");

    if (
      pr.state !== "OPEN" ||
      pr.isDraft ||
      pr.baseRefName !== "main" ||
      !/^[a-f0-9]{40}$/u.test(pr.baseRefOid)
    )
      throw new Error("Expected an open, ready pull request targeting main.");
    await read("git", ["merge-base", "--is-ancestor", pr.baseRefOid, head]);

    return { head, base: pr.baseRefOid };
  }

  const before = await snapshot();

  const git = (args) => invoke("git", args);
  const changes = await readMergeChanges(git, before.base, before.head);
  const inboxOrderChecked = changes === null || changes.some(affectsInboxOrder);

  const tasksBoardChecked = changes === null || changes.some(affectsTasksBoard);

  const nativeOverlayChecked = await needsNativeOverlayForMerge(
    git,
    before.base,
    before.head,
    changes,
  );

  async function revalidate(context) {
    const current = await snapshot(context);

    if (before.head !== current.head || before.base !== current.base)
      throw new Error("The pull request changed during merge verification.");
  }

  await queue(
    {
      label: "check:merge",
      cwd: repoRoot,
      taskClass: "merge",
      build: inboxOrderChecked || tasksBoardChecked,
      pr: Number(number),
      prRepo: RELEASES_REPOSITORY,
      prProbe: async (prNum) => {
        try {
          const metadata = await invoke("gh", [
            "pr",
            "view",
            String(prNum),
            "--repo",
            RELEASES_REPOSITORY,
            "--json",
            "state",
          ]);

          const parsed = JSON.parse(metadata);

          const state =
            typeof parsed?.state === "string"
              ? parsed.state.toUpperCase()
              : null;

          if (state === "OPEN" || state === "CLOSED" || state === "MERGED")
            return { ok: true, state };

          return { ok: false, reason: "unexpected_state" };
        } catch {
          return { ok: false, reason: "gh_unavailable" };
        }
      },
    },
    async (context) => {
      await revalidate(context);
      await runQueued(context, "pnpm", ["run", "check:overlays"]);

      if (inboxOrderChecked)
        await runQueued(context, "pnpm", ["run", "check:inbox-order"]);

      if (tasksBoardChecked)
        await runQueued(context, "pnpm", [
          "test",
          "--",
          "plugins/tasks/views/board/drop-position.test.ts",
          "plugins/tasks/views/board/board-drag.test.tsx",
        ]);

      if (nativeOverlayChecked)
        await runQueued(context, "pnpm", ["run", "check:overlays:native"]);
    },
  );

  if (!nativeOverlayChecked)
    console.log(
      "Skipping check:overlays:native (no UI, desktop, overlay, or dependency inputs changed).",
    );

  await revalidate();

  return {
    pr: number,
    ...before,
    nativeOverlayChecked,
    inboxOrderChecked,
    tasksBoardChecked,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(
      "Merge verification passed",
      await checkMerge(process.argv.slice(2)),
    );
  } catch (error) {
    if (error.stdout) process.stderr.write(error.stdout);
    console.error(error.message);
    process.exitCode = 1;
  }
}
