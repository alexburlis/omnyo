#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  computeWebCompatibilityHash,
  uncommittedBuildInputs,
  writeWebBuildManifest,
} from "./web-build-manifest.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const distDirectory = join(repoRoot, "apps", "app", "dist");

const omnyo = process.env.OMNYO_CLI || "omnyo";

/**
 * Retained web assets keep their names across publishes, so their .br and .gz
 * bytes must match earlier publishes, which used these settings.
 */
const RETAINED_ASSET_PRECOMPRESSION = {
  OMNYO_PRECOMPRESS_BROTLI_QUALITY: "10",
  OMNYO_PRECOMPRESS_GZIP_LEVEL: "9",
};

function fail(message) {
  process.stderr.write(`private:web: ${message}\n`);
  process.exit(1);
}

function run(command, args, env = process.env) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env,
      stdio: "inherit",
    });

    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`${command} ${args.join(" ")} exited with ${code}`)),
    );
  });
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
  const { stdout } = await execFileAsync(
    omnyo,
    ["updates", "app", "status", "--json"],
    { cwd: repoRoot },
  );

  return JSON.parse(stdout);
}

function appDrainingOrRestartingMessage(appStatus) {
  const activity = appStatus?.activity;
  const phase = activity?.phase;

  if (!["idle", "preparing", "draining", "restarting"].includes(phase)) {
    fail(
      "cannot verify the coordinator update state. Retry after its status is available.",
    );
  }

  const step = activity?.step;

  if (phase === "restarting") {
    return "the server is restarting into an Omnyo release";
  }

  if (
    phase === "draining" ||
    appStatus.newTurnsPausedForUpdate === true ||
    step === "Draining for restart" ||
    step === "Restarting Omnyo" ||
    step === "Pausing chats" ||
    step === "Stopping running chats" ||
    step === "Restarting"
  ) {
    return "the server is draining for an Omnyo release";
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

const args = new Set(process.argv.slice(2));

for (const arg of args) if (arg !== "--prepare") fail(`unknown option ${arg}`);

const prepareOnly = args.has("--prepare");

const commit = (
  await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot })
).stdout.trim();

const uncommitted = await uncommittedBuildInputs({ repoRoot, commit });

if (uncommitted.length > 0)
  fail(
    `commit or remove these build input changes first:\n  ${uncommitted.join("\n  ")}`,
  );

let status = null;

if (!prepareOnly) {
  const appDrainMessage = appDrainingOrRestartingMessage(
    await appUpdateStatus(),
  );

  if (appDrainMessage !== null)
    fail(
      `${appDrainMessage}; retry after restart or verify a new approved runtime offer containing your change.`,
    );

  status = await webStatus();

  if (!status.supported)
    fail(
      "the server's runtime has no packaged web-build.json, so it cannot take web-only updates. Ship a full Omnyo release.",
    );

  const compatibilityHash = await computeWebCompatibilityHash({
    repoRoot,
    commit,
  });

  if (compatibilityHash !== status.compatibilityHash)
    fail(
      `runtime inputs changed since the server's runtime (${status.packagedSourceCommit}). This change needs a full Omnyo release.`,
    );

  if (status.active && !(await isAncestor(status.active.sourceCommit, commit)))
    fail(
      `the active web update (${status.active.sourceCommit}) is not part of ${commit}. Rebase onto it before publishing.`,
    );
}

await run("pnpm", ["exec", "turbo", "run", "build", "--filter=@omnyo/app^..."]);

await run("pnpm", ["--filter", "@omnyo/app", "run", "build"], {
  ...process.env,
  ...RETAINED_ASSET_PRECOMPRESSION,
});

const build = await writeWebBuildManifest({ repoRoot, distDirectory });

if (build.sourceCommit !== commit)
  fail(`the web build is stamped ${build.sourceCommit}, not ${commit}`);

process.stdout.write(
  `private:web: prepared ${build.files.length} files for ${commit} (compatibility ${build.compatibilityHash.slice(0, 12)})\n`,
);

if (prepareOnly) process.exit(0);

await run(omnyo, [
  "updates",
  "web",
  "apply",
  "--directory",
  distDirectory,
  ...(status.active ? ["--replace-active", status.active.id] : []),
]);

const applied = await webStatus();

if (applied.active?.sourceCommit !== commit)
  fail(
    `the server reports ${applied.active?.sourceCommit ?? "the packaged interface"} as active, not ${commit}`,
  );

process.stdout.write(
  `private:web: web update ${applied.active.id.slice(0, 12)} for ${commit} is active. Reload open Omnyo windows to use it.\n`,
);
