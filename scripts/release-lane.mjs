#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { withBuildQueue } from "./build-queue.mjs";
import { resolveGitCommonCacheDir } from "./lib/build-cache.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

const SHA_PATTERN = /^[0-9a-f]{40}$/u;

const LOCK_STAMP_FILE = ".omnyo-lockfile.sha256";

export function defaultLaneDir(home = homedir()) {
  return join(home, "worktrees", "omnyo", "release-lane");
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function run(bin, args, cwd, env = process.env, timeout = 600_000) {
  const { stdout } = await execFileAsync(bin, args, {
    cwd,
    env,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });

  return stdout.trim();
}

export async function prepareReleaseLane({
  sourceRepo = repoRoot,
  laneDir = defaultLaneDir(),
  commit,
  forceInstall = false,
  skipFetch = false,
}) {
  const startedAt = Date.now();
  const targetDir = resolve(laneDir);

  if (commit !== undefined && !SHA_PATTERN.test(commit)) {
    throw new Error("Expected --commit to be a 40-character hex SHA");
  }

  if (!skipFetch) {
    await run("git", ["fetch", "origin", "main"], sourceRepo);
  }

  const targetCommit =
    commit ?? (await run("git", ["rev-parse", "origin/main"], sourceRepo));

  if (!existsSync(targetDir)) {
    await mkdir(dirname(targetDir), { recursive: true });
    await run(
      "git",
      ["worktree", "add", "--detach", targetDir, targetCommit],
      sourceRepo,
    );
  } else {
    const status = await run("git", ["status", "--porcelain"], targetDir);

    if (status) {
      throw new Error(
        `Release lane at ${targetDir} has uncommitted changes; inspect before reusing.`,
      );
    }

    if (!skipFetch) {
      await run("git", ["fetch", "origin", "main"], targetDir);
    }

    const head = await run("git", ["rev-parse", "HEAD"], targetDir);

    if (head !== targetCommit) {
      await run("git", ["switch", "--detach", targetCommit], targetDir);
    }
  }

  const electronCacheDir = resolveGitCommonCacheDir(
    targetDir,
    "electron",
    join(targetDir, ".omnyo-electron-cache"),
  );

  await mkdir(electronCacheDir, { recursive: true });

  const lockBytes = await readFile(join(targetDir, "pnpm-lock.yaml"));
  const lockHash = sha256Hex(lockBytes);
  const stampPath = join(targetDir, "node_modules", LOCK_STAMP_FILE);

  const previousHash = existsSync(stampPath)
    ? (await readFile(stampPath, "utf8")).trim()
    : null;

  const hasNodeModules = existsSync(join(targetDir, "node_modules", ".bin"));

  const installNeeded =
    forceInstall || !hasNodeModules || previousHash !== lockHash;

  if (installNeeded) {
    await withBuildQueue(
      { label: "release-lane-install", cwd: targetDir, priority: "release" },
      async () => {
        await run(
          "pnpm",
          ["install", "--frozen-lockfile"],
          targetDir,
          { ...process.env, ELECTRON_CACHE: electronCacheDir },
          900_000,
        );
      },
    );
    await mkdir(join(targetDir, "node_modules"), { recursive: true });
    await writeFile(stampPath, lockHash + "\n", "utf8");
  }

  return {
    laneDir: targetDir,
    commit: targetCommit,
    lockHash,
    installed: installNeeded,
    electronCacheDir,
    elapsedMs: Date.now() - startedAt,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { values } = parseArgs({
      options: {
        commit: { type: "string" },
        dir: { type: "string" },
        "force-install": { type: "boolean" },
        "skip-fetch": { type: "boolean" },
      },
    });

    const result = await prepareReleaseLane({
      commit: values.commit,
      laneDir: values.dir ?? defaultLaneDir(),
      forceInstall: Boolean(values["force-install"]),
      skipFetch: Boolean(values["skip-fetch"]),
    });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write((error?.message ?? String(error)) + "\n");
    process.exitCode = 1;
  }
}
