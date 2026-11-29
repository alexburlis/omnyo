import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

export const CACHE_VERSION = 1;

const SHARED_FORK_DIRECTORIES = [
  "packages/plugin-sdk/dist",
  "packages/plugin-sdk/bundled-types",
  "apps/cli/dist",
];

const SHARED_FORK_FILES = [
  "packages/plugin-sdk/package.json",
  "packages/plugin-build/src/runtime-shims.mjs",
  "scripts/check-plugin-forks.mjs",
  "scripts/lib/plugin-fork.mjs",
  "scripts/lib/plugin-fork-cache.mjs",
  "scripts/forkable-plugins.json",
];

export function resolveForkCacheDir(repoRoot) {
  const override = process.env.OMNYO_PLUGIN_FORK_CACHE_DIR?.trim();

  if (override) return resolve(override);

  try {
    const gitCommonDir = execFileSync(
      "git",
      ["rev-parse", "--git-common-dir"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();

    if (gitCommonDir) {
      return join(
        resolve(repoRoot, gitCommonDir),
        "omnyo-cache",
        "plugin-forks",
      );
    }
  } catch {}

  return join(tmpdir(), "omnyo-plugin-fork-cache");
}

async function collectTreeEntries(dir, excludedNames) {
  const entries = [];

  async function walk(currentDir) {
    const dirEntries = await readdir(currentDir, { withFileTypes: true });

    for (const entry of dirEntries) {
      if (excludedNames.has(entry.name)) continue;

      const fullPath = join(currentDir, entry.name);
      const relPath = relative(dir, fullPath).replaceAll("\\", "/");

      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isSymbolicLink()) {
        entries.push({ kind: "symlink", fullPath, relPath });
      } else if (entry.isFile()) {
        entries.push({ kind: "file", fullPath, relPath });
      }
    }
  }

  await walk(dir);
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath));

  return entries;
}

export async function hashDirectoryTree(dir, excludedNames = new Set()) {
  const hash = createHash("sha256");

  try {
    const entries = await collectTreeEntries(dir, excludedNames);

    for (const entry of entries) {
      hash.update(`${entry.kind}:${entry.relPath}\0`);

      if (entry.kind === "symlink") {
        hash.update(await readlink(entry.fullPath));
      } else {
        hash.update(await readFile(entry.fullPath));
      }

      hash.update("\0");
    }
  } catch (error) {
    if (error?.code === "ENOENT") {
      hash.update("missing");
    } else {
      throw error;
    }
  }

  return hash.digest("hex");
}

export async function hashSharedForkInputs(repoRoot) {
  const hash = createHash("sha256");

  const dirHashes = await Promise.all(
    SHARED_FORK_DIRECTORIES.map(async (dir) => ({
      dir,
      digest: await hashDirectoryTree(join(repoRoot, dir)),
    })),
  );

  for (const { dir, digest } of dirHashes) {
    hash.update(`dir:${dir}=${digest}\0`);
  }

  const fileContents = await Promise.all(
    SHARED_FORK_FILES.map(async (file) => ({
      file,
      content: await readFile(join(repoRoot, file)),
    })),
  );

  for (const { file, content } of fileContents) {
    hash.update(`file:${file}\0`);
    hash.update(content);
    hash.update("\0");
  }

  return hash.digest("hex");
}

export function computePluginForkCacheKey({
  sharedHash,
  pluginDir,
  pluginTreeHash,
  registryItems,
  forkedManifest,
  forkedTsconfig,
  installer,
}) {
  const payload = {
    version: CACHE_VERSION,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    installer,
    sharedHash,
    pluginDir,
    pluginTreeHash,
    registryItems: registryItems.map((item) => ({
      name: item.name,
      files: item.files,
    })),
    forkedManifest,
    forkedTsconfig,
  };

  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function cacheEntryPath(cacheDir, pluginDir) {
  return join(cacheDir, `${basename(pluginDir)}.json`);
}

export async function readPluginForkCache(
  cacheDir,
  pluginDir,
  cacheKey,
  { skipTests = false } = {},
) {
  try {
    const raw = await readFile(cacheEntryPath(cacheDir, pluginDir), "utf8");
    const entry = JSON.parse(raw);

    if (
      entry?.version === CACHE_VERSION &&
      entry?.key === cacheKey &&
      (skipTests || entry?.testsPassed === true)
    ) {
      return { hit: true, testsPassed: Boolean(entry.testsPassed) };
    }
  } catch {}

  return { hit: false, testsPassed: false };
}

export async function writePluginForkCache(
  cacheDir,
  pluginDir,
  cacheKey,
  { testsPassed },
) {
  await mkdir(cacheDir, { recursive: true });
  const filePath = cacheEntryPath(cacheDir, pluginDir);

  let finalTestsPassed = Boolean(testsPassed);

  if (!finalTestsPassed) {
    try {
      const existing = JSON.parse(await readFile(filePath, "utf8"));

      if (
        existing?.version === CACHE_VERSION &&
        existing?.key === cacheKey &&
        existing?.testsPassed === true
      ) {
        finalTestsPassed = true;
      }
    } catch {}
  }

  const payload = `${JSON.stringify(
    {
      version: CACHE_VERSION,
      key: cacheKey,
      testsPassed: finalTestsPassed,
      pluginDir,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;

  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await writeFile(tempPath, payload, "utf8");
    await rename(tempPath, filePath);
  } catch {
    await rm(tempPath, { force: true }).catch(() => {});
    await writeFile(filePath, payload, "utf8");
  }
}

export function sortPreparedPluginsHeaviestFirst(prepared) {
  const weightOf = (entry) =>
    entry.registry.items.length * 10 +
    entry.sourceFileCount +
    Object.keys(entry.forkedForHash.manifest.dependencies ?? {}).length +
    Object.keys(entry.forkedForHash.manifest.devDependencies ?? {}).length;

  return [...prepared].sort(
    (a, b) =>
      weightOf(b) - weightOf(a) || a.pluginDir.localeCompare(b.pluginDir),
  );
}
