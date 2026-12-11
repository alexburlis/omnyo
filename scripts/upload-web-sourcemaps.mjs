import { execFile } from "node:child_process";
import { constants as fsConstants, existsSync } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  atomicWriteFile,
  mapLimit,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "./lib/build-cache.mjs";

const execFileAsync = promisify(execFile);

const DEFAULT_DIST_DIR = "apps/app/dist";

const DEFAULT_SOURCEMAPS_DIR = "apps/app/.sourcemaps";

const DEFAULT_SENTRY_URL = "https://de.sentry.io";

const DEFAULT_SENTRY_PROJECT = "omnyo";

const SOURCEMAP_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const RELEASE_PATTERN = /^web-[a-f0-9]{64}$/;

function parseArgs(argv) {
  let distDir = DEFAULT_DIST_DIR;
  let sourcemapsDir = DEFAULT_SOURCEMAPS_DIR;
  let release;
  let org;
  let project;
  let url;
  let noCache = process.env.OMNYO_SENTRY_SOURCEMAP_CACHE === "0";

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
    } else if (arg === "--no-cache") {
      noCache = true;
    }
  }

  return {
    distDir: resolve(distDir),
    sourcemapsDir: resolve(sourcemapsDir),
    release,
    org,
    project,
    url,
    noCache,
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

async function collectSourcemapEntries(sourcemapsDir) {
  const mapPaths = [];

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });

    await Promise.all(
      entries.map(async (entry) => {
        const fullPath = join(directory, entry.name);

        if (entry.isDirectory()) {
          await walk(fullPath);

          return;
        }

        if (entry.isFile() && entry.name.endsWith(".map")) {
          mapPaths.push(fullPath);
        }
      }),
    );
  }

  await walk(sourcemapsDir);

  return mapLimit(mapPaths, 32, async (mapPath) => {
    const mapBytes = await readFile(mapPath);
    const mapSha256 = sha256Hex(mapBytes);
    let debugId = null;

    try {
      const parsed = JSON.parse(mapBytes.toString("utf8"));

      if (typeof parsed.debugId === "string" && parsed.debugId.length > 0) {
        debugId = parsed.debugId;
      } else if (
        typeof parsed.debug_id === "string" &&
        parsed.debug_id.length > 0
      ) {
        debugId = parsed.debug_id;
      }
    } catch {}

    const jsPath = mapPath.slice(0, -".map".length);
    const jsBytes = await readFile(jsPath).catch(() => null);
    const jsSha256 = jsBytes === null ? "" : sha256Hex(jsBytes);

    return {
      mapPath,
      relMapPath: relative(sourcemapsDir, mapPath).replaceAll("\\", "/"),
      jsPath: jsBytes === null ? null : jsPath,
      relJsPath:
        jsBytes === null
          ? null
          : relative(sourcemapsDir, jsPath).replaceAll("\\", "/"),
      debugId,
      digest: `${mapSha256}:${jsSha256}`,
    };
  });
}

async function loadSourcemapUploadCache(cachePath) {
  if (cachePath === null) return { schema: 1, entries: {} };

  try {
    const raw = JSON.parse(await readFile(cachePath, "utf8"));

    if (
      raw !== null &&
      typeof raw === "object" &&
      raw.schema === 1 &&
      raw.entries !== null &&
      typeof raw.entries === "object" &&
      !Array.isArray(raw.entries)
    ) {
      return raw;
    }
  } catch {}

  return { schema: 1, entries: {} };
}

async function linkOrCopyFile(from, to) {
  await mkdir(dirname(to), { recursive: true });

  try {
    await link(from, to);
  } catch {
    await copyFile(from, to, fsConstants.COPYFILE_FICLONE);
  }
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

  const cachePath = args.noCache
    ? null
    : resolveGitCommonCacheDir(args.distDir, "sentry-sourcemaps-v1.json");

  const [entries, cache] = await Promise.all([
    collectSourcemapEntries(args.sourcemapsDir),
    loadSourcemapUploadCache(cachePath),
  ]);

  const now = Date.now();
  const scopePrefix = `${sentryUrl}\0${org}\0${project}\0`;

  const isFreshCacheMatch = (cached, digest) =>
    cached !== null &&
    typeof cached === "object" &&
    cached.digest === digest &&
    typeof cached.uploadedAt === "number" &&
    Number.isFinite(cached.uploadedAt) &&
    cached.uploadedAt <= now &&
    now - cached.uploadedAt < SOURCEMAP_CACHE_TTL_MS;

  const uncachedEntries = entries.filter((entry) => {
    if (args.noCache || entry.debugId === null) return true;
    const key = `${scopePrefix}${entry.debugId}\0${entry.relMapPath}`;

    return !isFreshCacheMatch(cache.entries[key], entry.digest);
  });

  if (entries.length > 0 && uncachedEntries.length === 0) {
    process.stdout.write(
      `sentry-sourcemaps: all ${entries.length} sourcemaps already uploaded (cached)\n`,
    );

    return;
  }

  let uploadDir = args.sourcemapsDir;
  let tempStageDir = null;

  try {
    if (
      uncachedEntries.length < entries.length &&
      uncachedEntries.length > 0 &&
      uncachedEntries.every((entry) => entry.debugId !== null)
    ) {
      tempStageDir = await mkdtemp(join(tmpdir(), "omnyo-sourcemaps-stage-"));
      await mapLimit(uncachedEntries, 32, async (entry) => {
        await linkOrCopyFile(
          entry.mapPath,
          join(tempStageDir, entry.relMapPath),
        );

        if (entry.jsPath !== null && entry.relJsPath !== null) {
          await linkOrCopyFile(
            entry.jsPath,
            join(tempStageDir, entry.relJsPath),
          );
        }
      });
      uploadDir = tempStageDir;
    }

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
        uploadDir,
      ],
      { env: process.env },
    );

    if (stdout) process.stdout.write(stdout);

    if (stderr) process.stderr.write(stderr);
  } finally {
    if (tempStageDir !== null) {
      await rm(tempStageDir, { recursive: true, force: true });
    }
  }

  if (cachePath !== null) {
    const latest = await loadSourcemapUploadCache(cachePath);
    const uploadedAt = Date.now();
    const merged = {};

    for (const [key, value] of Object.entries(latest.entries)) {
      if (
        value !== null &&
        typeof value === "object" &&
        typeof value.digest === "string" &&
        typeof value.uploadedAt === "number" &&
        Number.isFinite(value.uploadedAt) &&
        uploadedAt - value.uploadedAt < SOURCEMAP_CACHE_TTL_MS
      ) {
        merged[key] = value;
      }
    }

    for (const entry of uncachedEntries) {
      if (entry.debugId === null) continue;
      const key = `${scopePrefix}${entry.debugId}\0${entry.relMapPath}`;
      merged[key] = { digest: entry.digest, uploadedAt };
    }

    const keys = Object.keys(merged);

    if (keys.length > 10_000) {
      const trimmed = {};

      for (const key of keys.slice(-8_000)) {
        trimmed[key] = merged[key];
      }

      latest.entries = trimmed;
    } else {
      latest.entries = merged;
    }

    await atomicWriteFile(cachePath, `${JSON.stringify(latest)}\n`).catch(
      () => undefined,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
