import type { Target } from "./contract";

const SECONDARY_PATH_PATTERN =
  /(?:^|\/)(?:worktrees|\.worktrees|scratch|tmp|thread-storage|host-data\/(?:worktrees|copies))(?:\/|$)|^\/private\/tmp\//i;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

function basename(path: string): string {
  const parts = normalizePath(path).split("/").filter(Boolean);

  return parts.at(-1) ?? path;
}

export function isSecondaryTarget(target: Target): boolean {
  if (target.isWorktree === true) return true;

  return SECONDARY_PATH_PATTERN.test(normalizePath(target.path));
}

export function isOmnyoTarget(target: Target): boolean {
  if (isSecondaryTarget(target)) return false;

  const folder = basename(target.path).toLowerCase();
  const project = target.projectName?.trim().toLowerCase() ?? "";

  return folder === "omnyo" || project === "omnyo";
}

export function shortPath(path: string): string {
  const normalized = normalizePath(path);

  return normalized.replace(/^\/(?:Users|home)\/[^/]+\//, "~/");
}

export interface TargetDisplay {
  title: string;
  subtitle: string;
  branch: string | null;
  hostName: string | null;
}

export function targetDisplay(target: Target): TargetDisplay {
  const folder = basename(target.path);
  const project = target.projectName?.trim() || "";
  const title = folder || project || target.name || target.path;

  return {
    title,
    subtitle: shortPath(target.path),
    branch: target.branchName?.trim() || null,
    hostName: target.hostName?.trim() || null,
  };
}

function compareTargets(a: Target, b: Target): number {
  const aOmnyo = isOmnyoTarget(a);
  const bOmnyo = isOmnyoTarget(b);

  if (aOmnyo !== bOmnyo) return aOmnyo ? -1 : 1;

  const aDisplay = targetDisplay(a);
  const bDisplay = targetDisplay(b);

  const byTitle = aDisplay.title.localeCompare(bDisplay.title, undefined, {
    sensitivity: "base",
  });

  if (byTitle !== 0) return byTitle;

  return a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
}

export function pickDefaultTarget(targets: readonly Target[]): Target | null {
  if (targets.length === 0) return null;

  const sortedPrimary = targets.filter((target) => !isSecondaryTarget(target)).sort(compareTargets);

  if (sortedPrimary[0] !== undefined) return sortedPrimary[0];

  return targets[0] ?? null;
}

function matchesQuery(target: Target, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;

  const haystack = [
    target.projectName ?? "",
    target.name,
    target.path,
    target.hostName ?? "",
    target.branchName ?? "",
  ]
    .join(" ")
    .toLowerCase();

  return tokens.every((token) => haystack.includes(token));
}

export interface GroupedTargets {
  primary: Target[];
  secondary: Target[];
  expandSecondary: boolean;
}

export function groupAndFilterTargets(
  targets: readonly Target[],
  query: string,
  selectedId: string,
): GroupedTargets {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const primary: Target[] = [];
  const secondary: Target[] = [];

  for (const target of targets) {
    if (!matchesQuery(target, tokens)) continue;

    if (isSecondaryTarget(target)) {
      secondary.push(target);
    } else {
      primary.push(target);
    }
  }

  primary.sort(compareTargets);
  secondary.sort(compareTargets);

  const selectedIsSecondary = secondary.some((target) => target.id === selectedId);

  return {
    primary,
    secondary,
    expandSecondary: tokens.length > 0 || primary.length === 0 || selectedIsSecondary,
  };
}
