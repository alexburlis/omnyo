import path from "node:path";

export const WORKSPACES_DIR_NAME = "workspaces";

export const CORE_WORKSPACES_DIR_NAME = "personal-workspaces";

export class PersonalWorkspacePathError extends Error {}

function isSinglePathSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    path.basename(value) === value
  );
}

export function resolveWorkspacePath(args: {
  dataDir: string;
  pathKey: string;
}): string {
  if (!isSinglePathSegment(args.pathKey)) {
    throw new PersonalWorkspacePathError(
      `Personal workspace key must be a single path segment: ${args.pathKey}`,
    );
  }

  return path.join(args.dataDir, WORKSPACES_DIR_NAME, args.pathKey);
}

export function allowedWorkspaceRoots(dataDir: string): string[] {
  const resolvedDataDir = path.resolve(dataDir);

  const roots = [
    path.resolve(resolvedDataDir, WORKSPACES_DIR_NAME),
    path.resolve(resolvedDataDir, "..", CORE_WORKSPACES_DIR_NAME),
  ];

  const parentDir = path.dirname(resolvedDataDir);
  const grandParentDir = path.dirname(parentDir);

  if (
    path.basename(resolvedDataDir) === "host-data" &&
    path.basename(grandParentDir) === "plugins"
  ) {
    roots.push(path.resolve(grandParentDir, "..", CORE_WORKSPACES_DIR_NAME));
  }

  return roots;
}

export function assertRemovableWorkspacePath(args: {
  dataDir: string;
  path: string;
}): string {
  const target = path.resolve(args.path);
  const parent = path.dirname(target);
  const allowedRoots = allowedWorkspaceRoots(args.dataDir);

  const removable =
    parent !== target &&
    isSinglePathSegment(path.basename(target)) &&
    allowedRoots.includes(parent);

  if (!removable) {
    throw new PersonalWorkspacePathError(
      `Refusing to remove a path outside the personal workspace roots: ${args.path}`,
    );
  }

  return target;
}
