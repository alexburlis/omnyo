#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  computeWebCompatibilityHash,
  runtimeInputPaths,
  uncommittedBuildInputs,
  writeWebBuildManifest,
} from "./web-build-manifest.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const distDirectory = join(repoRoot, "apps", "app", "dist");

const sourcemapsDirectory = join(repoRoot, "apps", "app", ".sourcemaps");

const uploadSourcemapsScript = join(
  repoRoot,
  "scripts",
  "upload-web-sourcemaps.mjs",
);

const DEFAULT_SENTRY_ORG = "burlis-management-gmbh";

const omnyo = process.env.OMNYO_CLI || "omnyo";

function fail(message) {
  process.stderr.write(`private:web: ${message}\n`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: "inherit",
      ...options,
    });

    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`${command} ${args.join(" ")} exited with ${code}`)),
    );
  });
}

/** Parses CLI flags for `private:web` and rejects unknown or conflicting options. */
export function parsePrivateWebArgs(argv) {
  let prepareOnly = false;
  let skipSourcemaps = false;
  let requireSourcemaps = false;

  for (const arg of argv) {
    if (arg === "--prepare") {
      prepareOnly = true;
    } else if (arg === "--skip-sourcemaps") {
      skipSourcemaps = true;
    } else if (arg === "--require-sourcemaps") {
      requireSourcemaps = true;
    } else {
      throw new Error(`unknown option ${arg}`);
    }
  }

  if (skipSourcemaps && requireSourcemaps) {
    throw new Error(
      "--skip-sourcemaps and --require-sourcemaps cannot be combined",
    );
  }

  return { prepareOnly, skipSourcemaps, requireSourcemaps };
}

/**
 * Uploads prepared web sourcemaps to Sentry unless skipped or unconfigured.
 * Missing tokens or transient failures warn unless `requireSourcemaps` is set.
 */
export async function uploadPrivateWebSourcemaps({
  distDirectory: targetDistDir = distDirectory,
  sourcemapsDirectory: targetSourcemapsDir = sourcemapsDirectory,
  skipSourcemaps = false,
  requireSourcemaps = false,
  env = process.env,
  exists = existsSync,
  runCommand = run,
  warn = (message) => process.stderr.write(`${message}\n`),
  uploadScriptPath = uploadSourcemapsScript,
  nodeExecutable = process.execPath,
} = {}) {
  if (skipSourcemaps) {
    return { status: "skipped", reason: "flag" };
  }

  if (!exists(targetSourcemapsDir)) {
    if (requireSourcemaps) {
      throw new Error(`missing sourcemaps directory ${targetSourcemapsDir}`);
    }

    return { status: "skipped", reason: "missing-dir" };
  }

  const authToken = env.SENTRY_AUTH_TOKEN?.trim() ?? "";

  if (authToken.length === 0) {
    if (requireSourcemaps) {
      throw new Error(
        "SENTRY_AUTH_TOKEN is required when --require-sourcemaps is set",
      );
    }

    warn(
      "private:web: skipping Sentry sourcemap upload (SENTRY_AUTH_TOKEN not set)",
    );

    return { status: "skipped", reason: "missing-token" };
  }

  const org = env.SENTRY_ORG?.trim() || DEFAULT_SENTRY_ORG;

  try {
    await runCommand(
      nodeExecutable,
      [
        uploadScriptPath,
        "--dist",
        targetDistDir,
        "--sourcemaps",
        targetSourcemapsDir,
        "--org",
        org,
      ],
      { env },
    );

    return { status: "uploaded", org };
  } catch (error) {
    if (requireSourcemaps) {
      throw error;
    }

    const detail = error instanceof Error ? error.message : String(error);
    warn(`private:web: Sentry sourcemap upload failed: ${detail}`);

    return { status: "failed", org, error };
  }
}

async function webStatus() {
  const { stdout } = await execFileAsync(
    omnyo,
    ["updates", "web", "status", "--json"],
    { cwd: repoRoot },
  );

  return JSON.parse(stdout);
}

async function appUpdateStatus() {
  for (const args of [
    ["updates", "app", "status", "--no-check", "--json"],
    ["updates", "app", "--json"],
  ]) {
    try {
      const { stdout } = await execFileAsync(omnyo, args, { cwd: repoRoot });

      return JSON.parse(stdout);
    } catch (error) {
      const stderr = error?.stderr ? String(error.stderr) : "";

      if (
        args.includes("--no-check") &&
        /unknown option '--no-check'/u.test(stderr)
      ) {
        continue;
      }

      return null;
    }
  }

  return null;
}

async function isAncestor(ancestor, commit) {
  try {
    await execFileAsync(
      "git",
      ["merge-base", "--is-ancestor", ancestor, commit],
      { cwd: repoRoot },
    );

    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { prepareOnly, skipSourcemaps, requireSourcemaps } =
    parsePrivateWebArgs(process.argv.slice(2));

  const commit = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot })
  ).stdout.trim();

  const runtimeInputs = await runtimeInputPaths({ repoRoot, commit });

  const [uncommitted, compatibilityHash, status, appStatus] = await Promise.all(
    [
      uncommittedBuildInputs({ repoRoot, commit, runtimeInputs }),
      computeWebCompatibilityHash({ repoRoot, commit, runtimeInputs }),
      prepareOnly ? Promise.resolve(null) : webStatus(),
      prepareOnly ? Promise.resolve(null) : appUpdateStatus(),
    ],
  );

  if (uncommitted.length > 0)
    fail(
      `commit or remove these build input changes first:\n  ${uncommitted.join("\n  ")}`,
    );

  if (!prepareOnly) {
    const activityPhase = appStatus?.activity?.phase;

    const isDrainingOrRestarting =
      appStatus?.newTurnsPausedForUpdate === true ||
      activityPhase === "draining" ||
      activityPhase === "restarting" ||
      (activityPhase === "preparing" &&
        appStatus?.activity?.step === "Draining for restart");

    if (isDrainingOrRestarting)
      fail(
        `an app update is already in progress (${activityPhase ?? "draining"}); wait for restart before publishing a web update.`,
      );

    if (!status.supported)
      fail(
        "the server's runtime has no packaged web-build.json, so it cannot take web-only updates. Ship a full Omnyo release.",
      );

    if (compatibilityHash !== status.compatibilityHash)
      fail(
        `runtime inputs changed since the server's runtime (${status.packagedSourceCommit}). This change needs a full Omnyo release.`,
      );

    if (
      status.active &&
      !(await isAncestor(status.active.sourceCommit, commit))
    )
      fail(
        `the active web update (${status.active.sourceCommit}) is not part of ${commit}. Rebase onto it before publishing.`,
      );
  }

  await run("pnpm", ["exec", "turbo", "run", "topo", "--filter=@omnyo/app"]);

  await run("pnpm", ["--filter", "@omnyo/app", "run", "build"]);

  const build = await writeWebBuildManifest({
    repoRoot,
    distDirectory,
    runtimeInputs,
    compatibilityHash,
    compatibilityHashCommit: commit,
  });

  if (build.sourceCommit !== commit)
    fail(`the web build is stamped ${build.sourceCommit}, not ${commit}`);

  process.stdout.write(
    `private:web: prepared ${build.files.length} files for ${commit} (compatibility ${build.compatibilityHash.slice(0, 12)})\n`,
  );

  if (prepareOnly) return;

  const applyUpdate = async () => {
    const { stdout } = await execFileAsync(
      omnyo,
      [
        "updates",
        "web",
        "apply",
        "--directory",
        distDirectory,
        "--json",
        ...(status.active ? ["--replace-active", status.active.id] : []),
      ],
      { cwd: repoRoot, maxBuffer: 10 * 1024 ** 2 },
    );

    return JSON.parse(stdout);
  };

  let applied;

  if (requireSourcemaps) {
    await uploadPrivateWebSourcemaps({
      distDirectory,
      sourcemapsDirectory,
      skipSourcemaps,
      requireSourcemaps,
    });
    applied = await applyUpdate();
  } else {
    const [, applyOutcome] = await Promise.allSettled([
      uploadPrivateWebSourcemaps({
        distDirectory,
        sourcemapsDirectory,
        skipSourcemaps,
        requireSourcemaps,
      }),
      applyUpdate(),
    ]);

    if (applyOutcome.status === "rejected") throw applyOutcome.reason;
    applied = applyOutcome.value;
  }

  if (applied.active?.sourceCommit !== commit)
    fail(
      `the server reports ${applied.active?.sourceCommit ?? "the packaged interface"} as active, not ${commit}`,
    );

  process.stdout.write(
    `private:web: web update ${applied.active.id.slice(0, 12)} for ${commit} is active. Reload open Omnyo windows to use it.\n`,
  );
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  main().catch((error) => {
    fail(error instanceof Error ? error.message : String(error));
  });
}
