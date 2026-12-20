import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";
import { withBuildQueue } from "./build-queue.mjs";
import { needsNativeOverlayForMerge } from "./lib/overlay-inputs.mjs";

const execute = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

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
  const overlay = command === "pnpm";

  const { code, signal, stdout, stderr } = await context.runCommand(
    command,
    args,
    {
      cwd: repoRoot,
      timeoutMs: overlay ? 300_000 : 60_000,
      stdio: overlay ? "inherit" : "pipe",
    },
  );

  if (stderr) process.stderr.write(stderr);

  if (signal || code !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed (${signal || "exit " + code}).`,
    );

  return stdout?.toString().trim() ?? "";
}

async function readDiffFiles(invoke, base, head) {
  const raw = await invoke("git", [
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    head,
    "--",
  ]);

  return raw ? raw.split("\0").filter(Boolean) : [];
}

async function readCommittedFile(invoke, revision, file) {
  try {
    return await invoke("git", ["show", `${revision}:${file}`]);
  } catch {
    return null;
  }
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

    const [head, changes, metadata] = context
      ? [await localHead(), await status(), await pullRequest()]
      : await Promise.all([localHead(), status(), pullRequest()]);

    const pr = JSON.parse(metadata);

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
  const changedFiles = await readDiffFiles(invoke, before.base, before.head);
  const blobCache = new Map();

  for (const revision of [before.base, before.head]) {
    for (const file of changedFiles) {
      const cacheKey = `${revision}:${file}`;

      if (
        !blobCache.has(cacheKey) &&
        (/^(?:apps\/desktop|packages\/omnyo-app)\/package\.json$/u.test(file) ||
          /\.[cm]?[jt]s$/u.test(file))
      ) {
        blobCache.set(
          cacheKey,
          await readCommittedFile(invoke, revision, file),
        );
      }
    }
  }

  const nativeOverlayChecked = needsNativeOverlayForMerge({
    files: changedFiles,
    base: before.base,
    head: before.head,
    readFileAtCommit: (revision, file) => {
      const key = `${revision}:${file}`;

      return blobCache.has(key) ? blobCache.get(key) : null;
    },
  });

  async function revalidate(context) {
    const current = await snapshot(context);

    if (before.head !== current.head || before.base !== current.base)
      throw new Error("The pull request changed during overlay verification.");
  }

  await queue(
    { label: "check:merge", cwd: repoRoot, taskClass: "merge" },
    async (context) => {
      await revalidate(context);
      await runQueued(context, "pnpm", ["run", "check:overlays"]);

      if (nativeOverlayChecked)
        await runQueued(context, "pnpm", ["run", "check:overlays:native"]);
    },
  );

  if (!nativeOverlayChecked)
    console.log(
      "Skipping check:overlays:native (no UI, desktop, overlay, or dependency inputs changed).",
    );

  await revalidate();

  return { pr: number, ...before, nativeOverlayChecked };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(
      "Overlay verification passed",
      await checkMerge(process.argv.slice(2)),
    );
  } catch (error) {
    if (error.stdout) process.stderr.write(error.stdout);
    console.error(error.message);
    process.exitCode = 1;
  }
}
