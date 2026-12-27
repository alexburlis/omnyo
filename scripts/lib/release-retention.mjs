import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";

export const DEFAULT_KEEP_RELEASE_VERSIONS = 2;

const PROTECTED_STAGING_PARENTS = new Set([
  "public-mac",
  "private-ship",
  "daily-native",
]);

const VERSIONED_ENTRY_RE =
  /^(?:(?:hosted|hosted-demo|public-hot|batch)-)?(\d+\.\d+\.\d+)(?:$|-)/u;

export function extractReleaseVersionFromEntryName(name) {
  if (typeof name !== "string") return null;
  const match = VERSIONED_ENTRY_RE.exec(name);

  return match ? match[1] : null;
}

export function compareSemverDesc(a, b) {
  const partsA = a.split(".").map(Number);
  const partsB = b.split(".").map(Number);

  for (let index = 0; index < 3; index += 1) {
    const diff = (partsB[index] ?? 0) - (partsA[index] ?? 0);

    if (diff !== 0) return diff;
  }

  return 0;
}

export function isProtectedReleaseStagingParent(parentDir) {
  if (!parentDir || typeof parentDir !== "string") return false;
  const resolved = resolve(parentDir);

  return (
    PROTECTED_STAGING_PARENTS.has(basename(resolved)) &&
    basename(dirname(resolved)) === "omnyo-private-releases"
  );
}

async function computeDirectoryBytes(dirPath) {
  let total = 0;

  try {
    const entries = await readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const childPath = join(dirPath, entry.name);

      if (entry.isDirectory()) {
        total += await computeDirectoryBytes(childPath);
      } else if (entry.isFile()) {
        try {
          total += (await stat(childPath)).size;
        } catch {
          
        }
      }
    }
  } catch {
    
  }

  return total;
}

function isProtectedPath(entryPath, protectedResolved) {
  return protectedResolved.some(
    (protectedPath) =>
      protectedPath === entryPath ||
      protectedPath.startsWith(entryPath + sep) ||
      entryPath.startsWith(protectedPath + sep),
  );
}

export async function pruneReleaseStagingDir(parentDir, options = {}) {
  const {
    keepVersions = DEFAULT_KEEP_RELEASE_VERSIONS,
    protectPaths = [],
    allowAnyParent = false,
  } = options;

  if (!Number.isInteger(keepVersions) || keepVersions < 1) {
    throw new RangeError("keepVersions must be a positive integer");
  }

  if (
    !parentDir ||
    typeof parentDir !== "string" ||
    (!allowAnyParent && !isProtectedReleaseStagingParent(parentDir))
  ) {
    return {
      skipped: true,
      keptVersions: [],
      removedEntries: [],
      reclaimedBytes: 0,
    };
  }

  const resolvedParent = resolve(parentDir);
  let entries;

  try {
    entries = await readdir(resolvedParent, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return {
        skipped: true,
        keptVersions: [],
        removedEntries: [],
        reclaimedBytes: 0,
      };
    }

    throw error;
  }

  const versionedDirs = [];
  const versionSet = new Set();

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const version = extractReleaseVersionFromEntryName(entry.name);

    if (version === null) continue;
    versionSet.add(version);
    versionedDirs.push({ name: entry.name, version });
  }

  const sortedVersions = [...versionSet].sort(compareSemverDesc);
  const keptVersions = sortedVersions.slice(0, keepVersions);
  const keptVersionSet = new Set(keptVersions);
  const protectedResolved = protectPaths.map((p) => resolve(p));
  const removedEntries = [];
  let reclaimedBytes = 0;

  for (const { name, version } of versionedDirs) {
    if (keptVersionSet.has(version)) continue;
    const entryPath = join(resolvedParent, name);

    if (isProtectedPath(entryPath, protectedResolved)) continue;
    reclaimedBytes += await computeDirectoryBytes(entryPath);
    await rm(entryPath, { recursive: true, force: true });
    removedEntries.push(name);
  }

  return {
    skipped: false,
    keptVersions,
    removedEntries: removedEntries.sort(),
    reclaimedBytes,
  };
}
