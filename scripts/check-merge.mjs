import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";

const execute = promisify(execFile);

async function run(command, args) {
  const { stdout, stderr } = await execute(command, args, {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    timeout: command === "pnpm" ? 300_000 : 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });

  if (stderr) process.stderr.write(stderr);

  return stdout.trim();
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

  for (const script of ["check:overlays", "check:overlays:native"]) {
    const output = await invoke("pnpm", ["run", script]);

    if (output) console.log(output);
  }

  const after = await snapshot();

  if (before.head !== after.head || before.base !== after.base)
    throw new Error("The pull request changed during overlay verification.");

  return { pr: number, ...before };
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
