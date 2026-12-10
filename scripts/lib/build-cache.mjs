import { randomUUID, createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

export function resolveGitDirsSync(startDir) {
  let current = resolve(startDir);

  while (true) {
    const dotGit = join(current, ".git");

    if (existsSync(dotGit)) {
      const info = statSync(dotGit);

      if (info.isDirectory()) {
        return { gitDir: dotGit, gitCommonDir: dotGit };
      }

      if (info.isFile()) {
        const content = readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)$/mu.exec(content);

        if (match?.[1]) {
          const gitDir = resolve(current, match[1].trim());
          const commonDirFile = join(gitDir, "commondir");

          const gitCommonDir = existsSync(commonDirFile)
            ? resolve(gitDir, readFileSync(commonDirFile, "utf8").trim())
            : gitDir;

          return { gitDir, gitCommonDir };
        }
      }
    }

    const parent = dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }
}

/**
 * @param {string} startDir
 * @param {string} namespace
 * @param {string | null} [fallbackDir]
 * @returns {string | null}
 */
export function resolveGitCommonCacheDir(
  startDir,
  namespace,
  fallbackDir = null,
) {
  const dirs = resolveGitDirsSync(startDir);

  if (dirs === null) {
    return fallbackDir;
  }

  return join(dirs.gitCommonDir, "omnyo-cache", namespace);
}

export function readGitHeadRevisionSync(startDir) {
  const dirs = resolveGitDirsSync(startDir);

  if (dirs === null) {
    return null;
  }

  const headPath = join(dirs.gitDir, "HEAD");

  if (!existsSync(headPath)) {
    return null;
  }

  const head = readFileSync(headPath, "utf8").trim();

  if (/^[a-f0-9]{40,64}$/u.test(head)) {
    return head;
  }

  if (!head.startsWith("ref:")) {
    return null;
  }

  const ref = head.slice(4).trim();

  for (const baseDir of [dirs.gitDir, dirs.gitCommonDir]) {
    const refPath = join(baseDir, ref);

    if (existsSync(refPath)) {
      const revision = readFileSync(refPath, "utf8").trim();

      if (/^[a-f0-9]{40,64}$/u.test(revision)) {
        return revision;
      }
    }
  }

  const packedRefsPath = join(dirs.gitCommonDir, "packed-refs");

  if (existsSync(packedRefsPath)) {
    const packedRefs = readFileSync(packedRefsPath, "utf8").split("\n");

    for (const line of packedRefs) {
      if (line.length === 0 || line.startsWith("#") || line.startsWith("^")) {
        continue;
      }

      const space = line.indexOf(" ");

      if (space <= 0) {
        continue;
      }

      if (line.slice(space + 1).trim() === ref) {
        const revision = line.slice(0, space).trim();

        if (/^[a-f0-9]{40,64}$/u.test(revision)) {
          return revision;
        }
      }
    }
  }

  return null;
}

export async function atomicWriteFile(targetPath, data) {
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await writeFile(tempPath, data);
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function mapLimit(items, concurrency, fn) {
  if (items.length === 0) {
    return [];
  }

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await fn(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return results;
}

function packageNameFromSpecifier(specifier) {
  if (specifier.startsWith("@")) {
    const secondSlash = specifier.indexOf("/", specifier.indexOf("/") + 1);

    return secondSlash < 0 ? specifier : specifier.slice(0, secondSlash);
  }

  const firstSlash = specifier.indexOf("/");

  return firstSlash < 0 ? specifier : specifier.slice(0, firstSlash);
}

export async function readPackageVersion(req, specifier) {
  const pkgName = packageNameFromSpecifier(specifier);

  try {
    let current = dirname(req.resolve(specifier));

    while (true) {
      const candidate = join(current, "package.json");

      if (existsSync(candidate)) {
        const parsed = JSON.parse(await readFile(candidate, "utf8"));

        if (
          parsed !== null &&
          typeof parsed === "object" &&
          parsed.name === pkgName &&
          typeof parsed.version === "string"
        ) {
          return parsed.version;
        }
      }

      const parent = dirname(current);

      if (parent === current) {
        return "unknown";
      }

      current = parent;
    }
  } catch {
    const searchPaths = req.resolve.paths?.(pkgName) ?? [];

    for (const searchDir of searchPaths) {
      const candidate = join(searchDir, pkgName, "package.json");

      if (!existsSync(candidate)) {
        continue;
      }

      try {
        const parsed = JSON.parse(await readFile(candidate, "utf8"));

        if (
          parsed !== null &&
          typeof parsed === "object" &&
          parsed.name === pkgName &&
          typeof parsed.version === "string"
        ) {
          return parsed.version;
        }
      } catch {}
    }

    return "missing";
  }
}
