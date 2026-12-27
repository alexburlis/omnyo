import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { eq, isNull } from "drizzle-orm";
import {
  installedPlugins,
  pluginArtifacts,
  type DbQueryConnection,
} from "@omnyo/db";

export const DATA_DIR_RETENTION_SWEEP_CADENCE_MS = 60 * 60_000;

export const DEFAULT_LOCAL_BUILDS_KEEP_PER_PLUGIN = 2;

export const DEFAULT_LOCAL_BUILD_MIN_AGE_MS = 60 * 60_000;

export const DEFAULT_WORKFLOW_ARTIFACT_RETENTION_MS = 14 * 24 * 60 * 60_000;

export const DEFAULT_COW_BASE_RETENTION_MS = 7 * 24 * 60 * 60_000;

export const DEFAULT_DATA_DIR_RETENTION_MAX_REMOVALS = 64;

export const DEFAULT_DATA_DIR_RETENTION_BUDGET_MS = 1_000;

const WORKFLOW_ARTIFACT_SUBDIRS = [
  "evidence",
  "runs",
  "tmp",
  "cache",
  ".ruff_cache",
  "__pycache__",
] as const;

const WORKFLOW_WHOLE_DIR_CACHES = new Set([".ruff_cache", "__pycache__"]);

export type RetentionSkipReason =
  | "missing"
  | "budget-exhausted"
  | "active-lock"
  | "active-staging"
  | "unreadable-instance-manifest";

export interface RetentionCategoryReport {
  scanned: number;
  pruned: number;
  reclaimedBytes: number;
  skippedActive: number;
  skippedRecent: number;
  prunedPaths: string[];
  skippedReason: RetentionSkipReason | null;
}

export interface DataDirRetentionReport {
  dryRun: boolean;
  localBuilds: RetentionCategoryReport;
  automationWorkflows: RetentionCategoryReport;
  cowWorkspaceBases: RetentionCategoryReport;
}

export interface RunDataDirRetentionOptions {
  dataDir: string;
  db?: DbQueryConnection;
  now?: number;
  dryRun?: boolean;
  keepBuildsPerPlugin?: number;
  minBuildAgeMs?: number;
  workflowArtifactRetentionMs?: number;
  cowBaseRetentionMs?: number;
  maxRemovals?: number;
  elapsedBudgetMs?: number;
  activeBuildPaths?: ReadonlySet<string>;
  activeWorkflowIds?: ReadonlySet<string>;
  referencedBaseHashes?: ReadonlySet<string>;
}

interface SweepBudget {
  remainingRemovals: number;
  deadlineMs: number;
}

function emptyReport(): RetentionCategoryReport {
  return {
    scanned: 0,
    pruned: 0,
    reclaimedBytes: 0,
    skippedActive: 0,
    skippedRecent: 0,
    prunedPaths: [],
    skippedReason: null,
  };
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function isBudgetExhausted(budget: SweepBudget): boolean {
  return (
    budget.remainingRemovals <= 0 || performance.now() >= budget.deadlineMs
  );
}

async function readDirSafe(dirPath: string): Promise<Dirent[] | null> {
  try {
    return await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

async function measureEntrySizeBytes(
  targetPath: string,
  budget: SweepBudget,
): Promise<number> {
  let stat;

  try {
    stat = await fs.lstat(targetPath);
  } catch {
    return 0;
  }

  if (stat.isSymbolicLink()) return 0;

  if (!stat.isDirectory()) return stat.size;

  const entries = await readDirSafe(targetPath);

  if (!entries) return 0;

  let total = 0;

  for (const entry of entries) {
    if (performance.now() >= budget.deadlineMs) break;
    total += await measureEntrySizeBytes(
      path.join(targetPath, entry.name),
      budget,
    );
  }

  return total;
}

async function newestMtimeMs(dirPath: string): Promise<number> {
  const dirStat = await fs.lstat(dirPath);
  let newest = dirStat.mtimeMs;

  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    return newest;
  }

  const entries = await readDirSafe(dirPath);

  if (!entries) return newest;

  for (const entry of entries) {
    try {
      const childStat = await fs.lstat(path.join(dirPath, entry.name));

      if (childStat.mtimeMs > newest) newest = childStat.mtimeMs;
    } catch {
      continue;
    }
  }

  return newest;
}

function normalizePathForCompare(rawPath: string): string {
  const stripped = rawPath.startsWith("path:")
    ? rawPath.slice("path:".length)
    : rawPath;

  return path.resolve(stripped);
}

function collectActiveLocalBuildPaths(
  db: DbQueryConnection | undefined,
  extra: ReadonlySet<string> | undefined,
): Set<string> {
  const active = new Set<string>();

  if (extra) {
    for (const candidate of extra) {
      active.add(normalizePathForCompare(candidate));
    }
  }

  if (!db) return active;

  const rows = db
    .select({
      source: installedPlugins.source,
      sourcePath: installedPlugins.sourcePath,
      rootDir: installedPlugins.rootDir,
      artifactPath: pluginArtifacts.path,
    })
    .from(installedPlugins)
    .leftJoin(
      pluginArtifacts,
      eq(installedPlugins.activeArtifactId, pluginArtifacts.id),
    )
    .where(isNull(installedPlugins.removedAt))
    .all();

  for (const row of rows) {
    if (row.source.startsWith("path:")) {
      active.add(normalizePathForCompare(row.source));
    }

    if (row.sourcePath !== null && row.sourcePath.length > 0) {
      active.add(normalizePathForCompare(row.sourcePath));
    }

    if (row.rootDir.length > 0) {
      active.add(normalizePathForCompare(row.rootDir));
    }

    if (row.artifactPath !== null && row.artifactPath.length > 0) {
      active.add(normalizePathForCompare(row.artifactPath));
    }
  }

  return active;
}

function isPathInsideOrEqual(candidate: string, activePath: string): boolean {
  return (
    activePath === candidate || activePath.startsWith(`${candidate}${path.sep}`)
  );
}

function isBuildActive(
  buildPath: string,
  activePaths: ReadonlySet<string>,
): boolean {
  const normalized = path.resolve(buildPath);

  for (const activePath of activePaths) {
    if (isPathInsideOrEqual(normalized, activePath)) {
      return true;
    }
  }

  return false;
}

async function removeOrPlanEntry(
  entryPath: string,
  dryRun: boolean,
  budget: SweepBudget,
  report: RetentionCategoryReport,
): Promise<void> {
  const bytes = await measureEntrySizeBytes(entryPath, budget);

  if (!dryRun) {
    await fs.rm(entryPath, { recursive: true, force: true });
  }

  budget.remainingRemovals -= 1;
  report.pruned += 1;
  report.reclaimedBytes += bytes;
  report.prunedPaths.push(entryPath);
}

async function pruneLocalBuilds(
  options: {
    dataDir: string;
    now: number;
    dryRun: boolean;
    keepBuildsPerPlugin: number;
    minBuildAgeMs: number;
    activeBuildPaths: ReadonlySet<string>;
  },
  budget: SweepBudget,
): Promise<RetentionCategoryReport> {
  const report = emptyReport();
  const root = path.join(options.dataDir, "plugins", "local-builds");
  const pluginEntries = await readDirSafe(root);

  if (pluginEntries === null) {
    report.skippedReason = "missing";

    return report;
  }

  for (const pluginEntry of pluginEntries) {
    if (isBudgetExhausted(budget)) {
      report.skippedReason = "budget-exhausted";
      break;
    }

    if (!pluginEntry.isDirectory() || pluginEntry.isSymbolicLink()) continue;

    const pluginDir = path.join(root, pluginEntry.name);
    const buildEntries = await readDirSafe(pluginDir);

    if (!buildEntries) continue;

    const builds: Array<{
      fullPath: string;
      mtimeMs: number;
      active: boolean;
    }> = [];

    for (const buildEntry of buildEntries) {
      if (!buildEntry.isDirectory() || buildEntry.isSymbolicLink()) continue;

      const buildPath = path.join(pluginDir, buildEntry.name);
      report.scanned += 1;

      try {
        const stat = await fs.lstat(buildPath);

        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;

        const active = isBuildActive(buildPath, options.activeBuildPaths);
        builds.push({ fullPath: buildPath, mtimeMs: stat.mtimeMs, active });
      } catch {
        continue;
      }
    }

    builds.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const keepCount = Math.max(1, options.keepBuildsPerPlugin);

    for (const [index, build] of builds.entries()) {
      if (isBudgetExhausted(budget)) {
        report.skippedReason = "budget-exhausted";
        break;
      }

      if (build.active) {
        report.skippedActive += 1;
        continue;
      }

      if (index < keepCount) {
        report.skippedRecent += 1;
        continue;
      }

      if (options.now - build.mtimeMs < options.minBuildAgeMs) {
        report.skippedRecent += 1;
        continue;
      }

      await removeOrPlanEntry(build.fullPath, options.dryRun, budget, report);
    }
  }

  return report;
}

async function pruneAutomationWorkflowArtifacts(
  options: {
    dataDir: string;
    now: number;
    dryRun: boolean;
    retentionMs: number;
    activeWorkflowIds: ReadonlySet<string>;
  },
  budget: SweepBudget,
): Promise<RetentionCategoryReport> {
  const report = emptyReport();
  const root = path.join(options.dataDir, "automation-workflows");
  const workflowEntries = await readDirSafe(root);

  if (workflowEntries === null) {
    report.skippedReason = "missing";

    return report;
  }

  const cutoffMs = options.now - Math.max(0, options.retentionMs);

  for (const workflowEntry of workflowEntries) {
    if (isBudgetExhausted(budget)) {
      report.skippedReason = "budget-exhausted";
      break;
    }

    if (!workflowEntry.isDirectory() || workflowEntry.isSymbolicLink()) {
      continue;
    }

    if (options.activeWorkflowIds.has(workflowEntry.name)) {
      report.skippedActive += 1;
      continue;
    }

    const workflowDir = path.join(root, workflowEntry.name);

    for (const subdir of WORKFLOW_ARTIFACT_SUBDIRS) {
      if (isBudgetExhausted(budget)) {
        report.skippedReason = "budget-exhausted";
        break;
      }

      const artifactRoot = path.join(workflowDir, subdir);

      let rootStat;

      try {
        rootStat = await fs.lstat(artifactRoot);
      } catch (error) {
        if (isEnoent(error)) continue;
        continue;
      }

      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;

      if (WORKFLOW_WHOLE_DIR_CACHES.has(subdir)) {
        report.scanned += 1;
        const mtime = await newestMtimeMs(artifactRoot);

        if (mtime > cutoffMs) {
          report.skippedRecent += 1;
          continue;
        }

        await removeOrPlanEntry(artifactRoot, options.dryRun, budget, report);
        continue;
      }

      const children = await readDirSafe(artifactRoot);

      if (!children) continue;

      for (const child of children) {
        if (isBudgetExhausted(budget)) {
          report.skippedReason = "budget-exhausted";
          break;
        }

        if (child.isSymbolicLink()) continue;

        const childPath = path.join(artifactRoot, child.name);
        report.scanned += 1;

        let childStat;

        try {
          childStat = await fs.lstat(childPath);
        } catch {
          continue;
        }

        if (childStat.isSymbolicLink()) continue;

        const mtime = childStat.isDirectory()
          ? await newestMtimeMs(childPath)
          : childStat.mtimeMs;

        if (mtime > cutoffMs) {
          report.skippedRecent += 1;
          continue;
        }

        await removeOrPlanEntry(childPath, options.dryRun, budget, report);
      }
    }
  }

  return report;
}

type CowReferenceState =
  | { kind: "blocked"; reason: RetentionSkipReason }
  | { kind: "ready"; referencedHashes: Set<string> };

async function inspectCowWorkspaceReferences(
  cowRoot: string,
  extraReferencedHashes: ReadonlySet<string> | undefined,
): Promise<CowReferenceState> {
  const locksEntries = await readDirSafe(path.join(cowRoot, "locks"));

  if (locksEntries && locksEntries.length > 0) {
    return { kind: "blocked", reason: "active-lock" };
  }

  const stagingEntries = await readDirSafe(path.join(cowRoot, "staging"));

  if (stagingEntries && stagingEntries.length > 0) {
    return { kind: "blocked", reason: "active-staging" };
  }

  const referencedHashes = new Set<string>(extraReferencedHashes ?? []);
  const instancesDir = path.join(cowRoot, "instances");
  const instanceEntries = await readDirSafe(instancesDir);

  if (instanceEntries) {
    for (const entry of instanceEntries) {
      if (!entry.name.endsWith(".json")) {
        return { kind: "blocked", reason: "unreadable-instance-manifest" };
      }

      try {
        const raw = await fs.readFile(
          path.join(instancesDir, entry.name),
          "utf8",
        );

        const parsed: unknown = JSON.parse(raw);

        if (
          typeof parsed !== "object" ||
          parsed === null ||
          !("repoHash" in parsed) ||
          typeof parsed.repoHash !== "string" ||
          parsed.repoHash.length === 0
        ) {
          return { kind: "blocked", reason: "unreadable-instance-manifest" };
        }

        referencedHashes.add(parsed.repoHash);
      } catch {
        return { kind: "blocked", reason: "unreadable-instance-manifest" };
      }
    }
  }

  return { kind: "ready", referencedHashes };
}

async function pruneCowWorkspaceBases(
  options: {
    dataDir: string;
    now: number;
    dryRun: boolean;
    retentionMs: number;
    referencedBaseHashes: ReadonlySet<string> | undefined;
  },
  budget: SweepBudget,
): Promise<RetentionCategoryReport> {
  const report = emptyReport();
  const cowRoot = path.join(options.dataDir, "cow-workspaces");
  const basesDir = path.join(cowRoot, "bases");
  const baseEntries = await readDirSafe(basesDir);

  if (baseEntries === null) {
    report.skippedReason = "missing";

    return report;
  }

  const referenceState = await inspectCowWorkspaceReferences(
    cowRoot,
    options.referencedBaseHashes,
  );

  if (referenceState.kind === "blocked") {
    report.skippedReason = referenceState.reason;

    return report;
  }

  const cutoffMs = options.now - Math.max(0, options.retentionMs);

  for (const entry of baseEntries) {
    if (isBudgetExhausted(budget)) {
      report.skippedReason = "budget-exhausted";
      break;
    }

    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;

    const basePath = path.join(basesDir, entry.name);
    report.scanned += 1;

    if (referenceState.referencedHashes.has(entry.name)) {
      report.skippedActive += 1;
      continue;
    }

    let mtime;

    try {
      mtime = await newestMtimeMs(basePath);
    } catch {
      continue;
    }

    if (mtime > cutoffMs) {
      report.skippedRecent += 1;
      continue;
    }

    await removeOrPlanEntry(basePath, options.dryRun, budget, report);
  }

  return report;
}

export async function runDataDirRetentionSweep(
  options: RunDataDirRetentionOptions,
): Promise<DataDirRetentionReport> {
  const now = options.now ?? Date.now();
  const dryRun = options.dryRun ?? false;

  const maxRemovals =
    options.maxRemovals ?? DEFAULT_DATA_DIR_RETENTION_MAX_REMOVALS;

  const elapsedBudgetMs =
    options.elapsedBudgetMs ?? DEFAULT_DATA_DIR_RETENTION_BUDGET_MS;

  const budget: SweepBudget = {
    remainingRemovals: Math.max(0, maxRemovals),
    deadlineMs: performance.now() + Math.max(0, elapsedBudgetMs),
  };

  const activeBuildPaths = collectActiveLocalBuildPaths(
    options.db,
    options.activeBuildPaths,
  );

  const localBuilds = await pruneLocalBuilds(
    {
      dataDir: options.dataDir,
      now,
      dryRun,
      keepBuildsPerPlugin:
        options.keepBuildsPerPlugin ?? DEFAULT_LOCAL_BUILDS_KEEP_PER_PLUGIN,
      minBuildAgeMs: options.minBuildAgeMs ?? DEFAULT_LOCAL_BUILD_MIN_AGE_MS,
      activeBuildPaths,
    },
    budget,
  );

  const automationWorkflows = await pruneAutomationWorkflowArtifacts(
    {
      dataDir: options.dataDir,
      now,
      dryRun,
      retentionMs:
        options.workflowArtifactRetentionMs ??
        DEFAULT_WORKFLOW_ARTIFACT_RETENTION_MS,
      activeWorkflowIds: options.activeWorkflowIds ?? new Set<string>(),
    },
    budget,
  );

  const cowWorkspaceBases = await pruneCowWorkspaceBases(
    {
      dataDir: options.dataDir,
      now,
      dryRun,
      retentionMs: options.cowBaseRetentionMs ?? DEFAULT_COW_BASE_RETENTION_MS,
      referencedBaseHashes: options.referencedBaseHashes,
    },
    budget,
  );

  return {
    dryRun,
    localBuilds,
    automationWorkflows,
    cowWorkspaceBases,
  };
}
