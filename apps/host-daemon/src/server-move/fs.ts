import { access, realpath, rmdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeAtomicFile } from "../lib/atomic-json.js";

interface WriteFileAtomicallyArgs {
  path: string;
  content: string;
  mode: number;
}

export async function writeFileAtomically(
  args: WriteFileAtomicallyArgs,
): Promise<void> {
  await writeAtomicFile(args.path, args.content, {
    ensureDir: true,
    mode: args.mode,
    sync: true,
  });
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);

    return true;
  } catch {
    return false;
  }
}

export function expandHomePath(path: string, homeDir: string): string {
  if (path === "~") {
    return homeDir;
  }

  return path.startsWith("~/") ? join(homeDir, path.slice(2)) : path;
}

export async function canonicalPath(path: string): Promise<string> {
  const resolved = resolve(path);

  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

export async function isSameOrInsidePath(
  candidate: string,
  root: string,
): Promise<boolean> {
  const relativePath = relative(
    await canonicalPath(root),
    await canonicalPath(candidate),
  );

  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

export async function removeEmptyDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch (error) {
    if (
      !isFileNotFoundError(error) &&
      !(
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOTEMPTY" || error.code === "EEXIST")
      )
    ) {
      throw error;
    }
  }
}

export function isFileNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
