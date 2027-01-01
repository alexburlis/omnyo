import { lstat, readdir, readFile, rm, stat } from "node:fs/promises";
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
        } catch {}
      }
    }
  } catch {}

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

const IOS_VARIANT_DIR_RE = /^ios-([1-9]\d*)$/u;

const IOS_RECEIPT_FILES = ["ios-verify.json", "ios-publish.json"];

const MAX_IOS_RECEIPT_BYTES = 1024 * 1024;

function isValidIosBaselineReceipt(receipt) {
  return (
    receipt?.status === "complete" &&
    receipt.surface === "ios" &&
    (receipt.phase === "verify" || receipt.phase === "publish") &&
    receipt.availability?.ok === true &&
    Number.isSafeInteger(receipt.iosBuild) &&
    receipt.iosBuild > 0 &&
    /^[a-f0-9]{40}$/u.test(receipt.sourceCommit ?? "") &&
    typeof receipt.version === "string" &&
    receipt.version.length > 0
  );
}

export async function findProtectedPrivateShipBaselinePaths(privateShipDir) {
  let versionEntries;

  try {
    versionEntries = await readdir(privateShipDir, { withFileTypes: true });
  } catch {
    return [];
  }

  let bestBuild = -1;
  let bestVersionDirs = new Set();

  for (const versionEntry of versionEntries) {
    if (!versionEntry.isDirectory()) continue;

    if (extractReleaseVersionFromEntryName(versionEntry.name) === null)
      continue;
    const versionPath = join(privateShipDir, versionEntry.name);
    let variantEntries;

    try {
      variantEntries = await readdir(versionPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const variantEntry of variantEntries) {
      if (
        !variantEntry.isDirectory() ||
        !IOS_VARIANT_DIR_RE.test(variantEntry.name)
      )
        continue;
      const resultsDir = join(versionPath, variantEntry.name, "results");
      let matchedReceipt = null;

      for (const file of IOS_RECEIPT_FILES) {
        const receiptPath = join(resultsDir, file);
        let receipt;

        try {
          const info = await lstat(receiptPath);

          if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            info.size > MAX_IOS_RECEIPT_BYTES
          )
            continue;
          receipt = JSON.parse(await readFile(receiptPath, "utf8"));
        } catch {
          continue;
        }

        if (!isValidIosBaselineReceipt(receipt)) continue;
        matchedReceipt = receipt;
        break;
      }

      if (!matchedReceipt) continue;

      if (matchedReceipt.iosBuild > bestBuild) {
        bestBuild = matchedReceipt.iosBuild;
        bestVersionDirs = new Set([versionPath]);
      } else if (matchedReceipt.iosBuild === bestBuild) {
        bestVersionDirs.add(versionPath);
      }
    }
  }

  return [...bestVersionDirs].sort();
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

  if (basename(resolvedParent) === "private-ship") {
    const baselinePaths =
      await findProtectedPrivateShipBaselinePaths(resolvedParent);

    protectedResolved.push(...baselinePaths);
  }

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
