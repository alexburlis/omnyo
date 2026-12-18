import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";
import { needsNativeOverlayForMerge } from "./lib/overlay-inputs.mjs";

const execute = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

async function run(command, args) {
  const { stdout, stderr } = await execute(command, args, {
    cwd: repoRoot,
    timeout: command === "pnpm" ? 300_000 : 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (stderr) process.stderr.write(stderr);

  return stdout.trim();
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

export async function checkMerge(args, invoke = run) {
  const [number] = args;

  if (args.length !== 1 || !/^[1-9]\d*$/u.test(number))
    throw new Error("Usage: pnpm check:merge <PR number>");

  async function snapshot() {
    const [head, changes, metadata] = await Promise.all([
      invoke("git", ["rev-parse", "HEAD"]),
      invoke("git", ["status", "--porcelain", "--untracked-files=normal"]),
      invoke("gh", [
        "pr",
        "view",
        number,
        "--repo",
        RELEASES_REPOSITORY,
        "--json",
        "state,isDraft,baseRefName,headRefOid,baseRefOid",
      ]),
    ]);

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
    await invoke("git", ["merge-base", "--is-ancestor", pr.baseRefOid, head]);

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

  const staticOutput = await invoke("pnpm", ["run", "check:overlays"]);

  if (staticOutput) console.log(staticOutput);

  if (nativeOverlayChecked) {
    const nativeOutput = await invoke("pnpm", ["run", "check:overlays:native"]);

    if (nativeOutput) console.log(nativeOutput);
  } else {
    console.log(
      "Skipping check:overlays:native (no UI, desktop, overlay, or dependency inputs changed).",
    );
  }

  const after = await snapshot();

  if (before.head !== after.head || before.base !== after.base)
    throw new Error("The pull request changed during overlay verification.");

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
