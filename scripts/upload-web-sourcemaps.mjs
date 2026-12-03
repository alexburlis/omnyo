import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_DIST_DIR = "apps/app/dist";

const DEFAULT_SOURCEMAPS_DIR = "apps/app/.sourcemaps";

const DEFAULT_SENTRY_URL = "https://de.sentry.io";

const DEFAULT_SENTRY_PROJECT = "omnyo";

const RELEASE_PATTERN = /^web-[a-f0-9]{64}$/;

function parseArgs(argv) {
  let distDir = DEFAULT_DIST_DIR;
  let sourcemapsDir = DEFAULT_SOURCEMAPS_DIR;
  let release;
  let org;
  let project;
  let url;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];

    if (arg === "--dist" && next !== undefined) {
      distDir = next;
      index += 1;
    } else if (arg === "--sourcemaps" && next !== undefined) {
      sourcemapsDir = next;
      index += 1;
    } else if (arg === "--release" && next !== undefined) {
      release = next;
      index += 1;
    } else if (arg === "--org" && next !== undefined) {
      org = next;
      index += 1;
    } else if (arg === "--project" && next !== undefined) {
      project = next;
      index += 1;
    } else if (arg === "--url" && next !== undefined) {
      url = next;
      index += 1;
    }
  }

  return {
    distDir: resolve(distDir),
    sourcemapsDir: resolve(sourcemapsDir),
    release,
    org,
    project,
    url,
  };
}

async function readWebReleaseFromDist(distDir) {
  const html = await readFile(join(distDir, "index.html"), "utf8");

  const match = html.match(
    /name="omnyo-web-release"\s+content="(web-[a-f0-9]{64})"/u,
  );

  if (match === null) {
    throw new Error(
      `Could not find valid omnyo-web-release meta tag in ${join(distDir, "index.html")}`,
    );
  }

  return match[1];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!existsSync(args.sourcemapsDir)) {
    throw new Error(`Missing sourcemaps directory ${args.sourcemapsDir}`);
  }

  const release = args.release ?? (await readWebReleaseFromDist(args.distDir));

  if (!RELEASE_PATTERN.test(release)) {
    throw new Error(`Invalid web release identity: ${release}`);
  }

  const org = (args.org ?? process.env.SENTRY_ORG ?? "").trim();

  if (org.length === 0) {
    throw new Error(
      "Missing Sentry organization: pass --org or set SENTRY_ORG",
    );
  }

  const sentryUrl =
    (args.url ?? process.env.SENTRY_URL ?? "").trim() || DEFAULT_SENTRY_URL;

  const project =
    (args.project ?? process.env.SENTRY_PROJECT ?? "").trim() ||
    DEFAULT_SENTRY_PROJECT;

  const { stdout, stderr } = await execFileAsync(
    "sentry-cli",
    [
      "--url",
      sentryUrl,
      "sourcemaps",
      "upload",
      "--org",
      org,
      "--project",
      project,
      "--release",
      release,
      args.sourcemapsDir,
    ],
    { env: process.env },
  );

  if (stdout) process.stdout.write(stdout);

  if (stderr) process.stderr.write(stderr);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
