import { access } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

interface ResolveContainedPathArgs {
  rootPath: string;
  candidatePath: string;
}

export function resolveContainedPath(
  args: ResolveContainedPathArgs,
): string | null {
  const resolvedRootPath = resolve(args.rootPath);
  const resolvedCandidatePath = resolve(args.candidatePath);
  const relativePath = relative(resolvedRootPath, resolvedCandidatePath);

  if (relativePath === "") {
    return null;
  }

  if (!isPathWithinDirectory(resolvedRootPath, resolvedCandidatePath)) {
    return null;
  }

  return resolvedCandidatePath;
}

export function isPathWithinDirectory(
  directoryPath: string,
  candidatePath: string,
): boolean {
  const relativePath = relative(directoryPath, candidatePath);

  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);

    return true;
  } catch {
    return false;
  }
}

export function generatedDirectoryName(
  name: string,
  platform = process.platform,
) {
  return platform === "darwin" ? name + ".noindex" : name;
}

export function generatedCacheDirectory(
  root: string,
  platform = process.platform,
) {
  return platform === "darwin"
    ? join(root, generatedDirectoryName("generated", platform))
    : root;
}
