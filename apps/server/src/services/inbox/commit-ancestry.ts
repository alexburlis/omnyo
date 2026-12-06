import { execFile } from "node:child_process";
import { devNull } from "node:os";
import { promisify } from "node:util";
import {
  environments,
  hosts,
  threads,
  type DbQueryConnection,
} from "@omnyo/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";
import type { WorkSessionDeps } from "../../types.js";
import { readPrimaryHostIdFromDataDir } from "../hosts/primary-host-id.js";

const execFileAsync = promisify(execFile);

const GIT_ANCESTRY_TIMEOUT_MS = 5_000;

const MAX_REPO_CANDIDATES = 10;

const MAX_CACHE_ENTRIES = 500;

const SHA40_PATTERN = /^[0-9a-f]{40}$/u;

const confirmedAncestorCache = new Map<string, true>();

type GitAncestryOutcome = "ancestor" | "not-ancestor" | "unavailable";

function rememberCache<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.has(key)) cache.delete(key);

  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();

    if (!oldest.done) cache.delete(oldest.value);
  }

  cache.set(key, value);
}

export function resetCommitAncestryCaches(): void {
  confirmedAncestorCache.clear();
}

export function resolveCandidateRepoPaths(
  db: DbQueryConnection,
  dataDir: string,
  threadId: string,
): string[] {
  const primaryHostId = readPrimaryHostIdFromDataDir({ dataDir });

  const thread = db
    .select({
      environmentId: threads.environmentId,
      projectId: threads.projectId,
    })
    .from(threads)
    .where(eq(threads.id, threadId))
    .get();

  const rows = db
    .select({
      id: environments.id,
      projectId: environments.projectId,
      path: environments.path,
      isGitRepo: environments.isGitRepo,
      isWorktree: environments.isWorktree,
      updatedAt: environments.updatedAt,
    })
    .from(environments)
    .innerJoin(hosts, eq(hosts.id, environments.hostId))
    .where(
      and(
        isNull(hosts.destroyedAt),
        isNull(environments.teardownStatus),
        ...(primaryHostId === null
          ? []
          : [eq(environments.hostId, primaryHostId)]),
      ),
    )
    .orderBy(desc(environments.updatedAt))
    .all();

  const valid = rows.filter(
    (row): row is typeof row & { path: string } =>
      row.path !== null && row.path.trim() !== "",
  );

  const prioritized = [
    ...valid.filter(
      (row) =>
        thread?.environmentId !== null &&
        thread?.environmentId !== undefined &&
        row.id === thread.environmentId,
    ),
    ...valid.filter(
      (row) =>
        thread !== undefined &&
        row.projectId === thread.projectId &&
        row.isGitRepo &&
        !row.isWorktree,
    ),
    ...valid.filter(
      (row) =>
        thread !== undefined &&
        row.projectId === thread.projectId &&
        row.isGitRepo,
    ),
    ...valid.filter(
      (row) => thread !== undefined && row.projectId === thread.projectId,
    ),
    ...valid.filter((row) => row.isGitRepo && !row.isWorktree),
    ...valid.filter((row) => row.isGitRepo),
  ];

  const unique: string[] = [];
  const seen = new Set<string>();

  for (const row of prioritized) {
    if (seen.has(row.path)) continue;
    seen.add(row.path);
    unique.push(row.path);

    if (unique.length >= MAX_REPO_CANDIDATES) break;
  }

  return unique;
}

async function execGitIsAncestor(
  repoPath: string,
  targetCommit: string,
  headCommit: string,
): Promise<GitAncestryOutcome> {
  const env = sanitizeInheritedChildProcessEnv({ env: process.env });

  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith("GIT_")) delete env[key];
  }

  Object.assign(env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_GRAFT_FILE: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_NO_LAZY_FETCH: "1",
  });

  try {
    await execFileAsync(
      "git",
      [
        "--no-replace-objects",
        "-C",
        repoPath,
        "merge-base",
        "--is-ancestor",
        targetCommit,
        headCommit,
      ],
      {
        timeout: GIT_ANCESTRY_TIMEOUT_MS,
        env,
      },
    );

    return "ancestor";
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === 1 &&
      !("killed" in error && error.killed === true)
    ) {
      return "not-ancestor";
    }

    return "unavailable";
  }
}

export async function isCommitContainedInHead(
  deps: Pick<WorkSessionDeps, "db" | "config" | "checkCommitAncestor">,
  args: {
    threadId: string;
    targetCommit: string;
    headCommit: string | null;
  },
): Promise<boolean> {
  if (args.headCommit === null) return false;

  const targetCommit = args.targetCommit.toLowerCase();
  const headCommit = args.headCommit.toLowerCase();

  if (!SHA40_PATTERN.test(targetCommit) || !SHA40_PATTERN.test(headCommit)) {
    return false;
  }

  if (targetCommit === headCommit) return true;

  const candidatePaths = resolveCandidateRepoPaths(
    deps.db,
    deps.config.dataDir,
    args.threadId,
  );

  if (deps.checkCommitAncestor !== undefined) {
    const paths = candidatePaths.length > 0 ? candidatePaths : [""];

    for (const repoPath of paths) {
      const cacheKey = `${repoPath}:${targetCommit}:${headCommit}`;

      if (confirmedAncestorCache.get(cacheKey) === true) return true;

      try {
        const contained = await deps.checkCommitAncestor({
          repoPath,
          targetCommit,
          headCommit,
        });

        if (contained) {
          rememberCache(confirmedAncestorCache, cacheKey, true);

          return true;
        }
      } catch {
        continue;
      }
    }

    return false;
  }

  for (const repoPath of candidatePaths) {
    const cacheKey = `${repoPath}:${targetCommit}:${headCommit}`;

    if (confirmedAncestorCache.get(cacheKey) === true) return true;

    const outcome = await execGitIsAncestor(repoPath, targetCommit, headCommit);

    if (outcome === "ancestor") {
      rememberCache(confirmedAncestorCache, cacheKey, true);

      return true;
    }
  }

  return false;
}
