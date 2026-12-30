import {
  execPortableFile,
  sanitizeInheritedChildProcessEnv,
  spawnPortableOutputProcess,
  type VcsProcessPriority,
} from "@omnyo/process-utils";
import fs from "node:fs/promises";
import path from "node:path";
import { toWatchErrorMessage } from "./watch-error.js";
import { resolveMetadataWatchSpecs } from "./watch-specs.js";

const WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS = [
  "*/**/.git/**",
  "**/node_modules/**",
  "**/.cache/**",
  "**/__pycache__/**",
  "**/.turbo/**",
  "**/.next/**",
  "**/DerivedData/**",
  "**/.build/**",
  "**/target/**",
];

const NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES = new Set([
  ".git",
  "node_modules",
  ".cache",
  "__pycache__",
  ".turbo",
  ".next",
  "DerivedData",
  ".build",
  "target",
  "SourcePackages",
  ".week-verify",
  "Pods",
  "Carthage",
  "vendor",
  "dist",
  "build",
]);

const NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES = 5_000;

const REPOSITORY_STATUS_CONCURRENCY = 4;

const REPOSITORY_STATUS_TIMEOUT_MS = 5_000;

const REPOSITORY_STATUS_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

const REPOSITORY_LS_FILES_MAX_BYTES = 2 * 1024 * 1024;

const REPOSITORY_LS_FILES_MAX_DIRECTORIES = 4_096;

const IGNORE_DISCOVERY_FAILURE_BASE_BACKOFF_MS = 30_000;

const IGNORE_DISCOVERY_FAILURE_MAX_BACKOFF_MS = 5 * 60_000;

const MAX_IGNORE_DISCOVERY_FAILURE_CACHE_ENTRIES = 512;

interface IgnoreDiscoveryFailureEntry {
  error: string;
  attempts: number;
  retryAfterMs: number;
}

const ignoreDiscoveryFailureCache = new Map<
  string,
  IgnoreDiscoveryFailureEntry
>();

export function clearIgnoreDiscoveryFailureCache(): void {
  ignoreDiscoveryFailureCache.clear();
}

function recordIgnoreDiscoveryFailure(
  repositoryPath: string,
  error: string,
  now = Date.now(),
): void {
  const existing = ignoreDiscoveryFailureCache.get(repositoryPath);
  const attempts = (existing?.attempts ?? 0) + 1;

  const backoffMs = Math.min(
    IGNORE_DISCOVERY_FAILURE_MAX_BACKOFF_MS,
    IGNORE_DISCOVERY_FAILURE_BASE_BACKOFF_MS * 2 ** Math.min(attempts - 1, 4),
  );

  if (ignoreDiscoveryFailureCache.has(repositoryPath)) {
    ignoreDiscoveryFailureCache.delete(repositoryPath);
  } else if (
    ignoreDiscoveryFailureCache.size >=
    MAX_IGNORE_DISCOVERY_FAILURE_CACHE_ENTRIES
  ) {
    const oldest = ignoreDiscoveryFailureCache.keys().next().value;

    if (oldest !== undefined) ignoreDiscoveryFailureCache.delete(oldest);
  }

  ignoreDiscoveryFailureCache.set(repositoryPath, {
    error,
    attempts,
    retryAfterMs: now + backoffMs,
  });
}

function isIgnoreDiscoveryBackedOff(
  repositoryPath: string,
  now = Date.now(),
): boolean {
  const entry = ignoreDiscoveryFailureCache.get(repositoryPath);

  if (entry === undefined) return false;

  if (now >= entry.retryAfterMs) {
    return false;
  }

  return true;
}

interface RepositoryStatusDirectories {
  ignored: string[];
  untracked: string[];
}

interface DirectorySearchBudget {
  remaining: number;
}

export interface IgnoredPathFilter {
  dropIgnoredPaths: (changedPaths: string[]) => Promise<string[]>;
  forgetLateClassifications: () => void;
}

interface WorkspaceRootIgnores {
  failures: string[];
  ignore: string[];
  ignoredPathFilter: IgnoredPathFilter;
}

async function runGit(args: {
  cwd: string;
  gitArgs: string[];
  input?: string;
  priority: VcsProcessPriority;
}): Promise<string> {
  const result = await execPortableFile("git", args.gitArgs, {
    cwd: args.cwd,
    env: sanitizeInheritedChildProcessEnv({ env: process.env }),
    input: args.input,
    maxBuffer: REPOSITORY_STATUS_MAX_BUFFER_BYTES,
    priority: args.priority,
    timeout: REPOSITORY_STATUS_TIMEOUT_MS,
  });

  return result.stdout;
}

function runBoundedGitLsFilesDirectories(
  cwd: string,
  ignored: boolean,
): Promise<string[]> {
  const gitArgs = [
    "--no-optional-locks",
    "ls-files",
    "--others",
    ...(ignored ? ["--ignored"] : []),
    "--exclude-standard",
    "--directory",
    "-z",
  ];

  return new Promise((resolve, reject) => {
    const child = spawnPortableOutputProcess({
      command: "git",
      args: gitArgs,
      cwd,
      env: sanitizeInheritedChildProcessEnv({ env: process.env }),
      qosClamp: "utility",
    });

    const directories = new Set<string>();
    const stderrChunks: Buffer[] = [];
    let pending = Buffer.alloc(0);
    let totalBytes = 0;
    let stderrBytes = 0;
    let limitReached = false;
    let timedOut = false;
    let settled = false;

    const finish = (outcome: { ok: true } | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (outcome.ok) resolve(Array.from(directories).sort());
      else reject(outcome.error);
    };

    const stopForLimit = () => {
      if (limitReached) return;
      limitReached = true;
      child.stdout.destroy();
      child.stderr.destroy();

      try {
        child.kill();
      } catch {}
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.stdout.destroy();
      child.stderr.destroy();

      try {
        child.kill();
      } catch {}
    }, REPOSITORY_STATUS_TIMEOUT_MS);

    timer.unref?.();

    const recordDirectory = (raw: Buffer): void => {
      if (raw.length === 0 || raw[raw.length - 1] !== 0x2f) return;
      const directory = raw.toString("utf8").replace(/\/+$/u, "");

      if (directory.length === 0) return;

      if (directories.size >= REPOSITORY_LS_FILES_MAX_DIRECTORIES) {
        stopForLimit();

        return;
      }

      directories.add(directory);
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (limitReached || timedOut) return;
      totalBytes += chunk.length;

      if (totalBytes > REPOSITORY_LS_FILES_MAX_BYTES) {
        const remainingBudget =
          REPOSITORY_LS_FILES_MAX_BYTES - (totalBytes - chunk.length);

        if (remainingBudget > 0) {
          const combined = Buffer.concat([
            pending,
            chunk.subarray(0, remainingBudget),
          ]);

          let offset = 0;

          while (offset < combined.length) {
            const nullIndex = combined.indexOf(0x00, offset);

            if (nullIndex === -1) break;
            recordDirectory(combined.subarray(offset, nullIndex));
            offset = nullIndex + 1;

            if (limitReached) break;
          }
        }

        stopForLimit();

        return;
      }

      let combined =
        pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);

      let offset = 0;

      while (offset < combined.length) {
        const nullIndex = combined.indexOf(0x00, offset);

        if (nullIndex === -1) break;
        recordDirectory(combined.subarray(offset, nullIndex));
        offset = nullIndex + 1;

        if (limitReached) return;
      }

      pending =
        offset < combined.length
          ? Buffer.from(combined.subarray(offset))
          : Buffer.alloc(0);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= 16 * 1024) return;
      const slice = chunk.subarray(0, 16 * 1024 - stderrBytes);
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    child.on("error", (error) => {
      finish({ ok: false, error });
    });

    child.on("close", (code, signal) => {
      if (timedOut) {
        finish({
          ok: false,
          error: new Error(
            `git ls-files timed out after ${REPOSITORY_STATUS_TIMEOUT_MS}ms`,
          ),
        });

        return;
      }

      if (limitReached) {
        finish({ ok: true });

        return;
      }

      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();

        finish({
          ok: false,
          error: new Error(
            stderr.length > 0
              ? stderr
              : `git ls-files exited with ${signal ?? code}`,
          ),
        });

        return;
      }

      if (pending.length > 0) recordDirectory(pending);
      finish({ ok: true });
    });
  });
}

async function discoverRepositoryDirectories(
  cwd: string,
): Promise<RepositoryStatusDirectories> {
  const [ignored, untracked] = await Promise.all([
    runBoundedGitLsFilesDirectories(cwd, true),
    runBoundedGitLsFilesDirectories(cwd, false),
  ]);

  return { ignored, untracked };
}

async function runGitCheckIgnore(
  cwd: string,
  relativePaths: string[],
): Promise<string[]> {
  let stdout: string;

  try {
    stdout = await runGit({
      cwd,
      gitArgs: ["--no-optional-locks", "check-ignore", "--stdin", "-z"],
      input: `${relativePaths.join("\0")}\0`,
      priority: "status",
    });
  } catch (error) {
    if (isExecExitCode(error, 1)) {
      return [];
    }

    throw error;
  }

  return stdout.split("\0").filter((record) => record.length > 0);
}

function isExecExitCode(error: unknown, code: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function joinRelativePath(parent: string, child: string): string {
  return parent.length === 0 ? child : `${parent}/${child}`;
}

function hasSkippedSearchSegment(relativeDirectory: string): boolean {
  if (relativeDirectory.length === 0) return false;

  return relativeDirectory
    .split("/")
    .some(
      (segment) =>
        segment.startsWith(".") ||
        NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES.has(segment),
    );
}

async function findRepositories(args: {
  budget: DirectorySearchBudget;
  rootPath: string;
  startDirectories: string[];
}): Promise<string[]> {
  const repositories: string[] = [];
  const queue = [...args.startDirectories];

  while (queue.length > 0 && args.budget.remaining > 0) {
    const relativeDirectory = queue.shift() ?? "";

    if (hasSkippedSearchSegment(relativeDirectory)) {
      continue;
    }

    args.budget.remaining -= 1;
    let entries;

    try {
      entries = await fs.readdir(path.join(args.rootPath, relativeDirectory), {
        withFileTypes: true,
      });
    } catch {
      continue;
    }

    if (
      entries.some((entry) => entry.name === ".git") &&
      (await resolveMetadataWatchSpecs(
        path.join(args.rootPath, relativeDirectory),
      )) !== null
    ) {
      repositories.push(relativeDirectory);
      continue;
    }

    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !NESTED_REPOSITORY_SEARCH_SKIPPED_NAMES.has(entry.name)
      ) {
        queue.push(joinRelativePath(relativeDirectory, entry.name));
      }
    }
  }

  return repositories;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const pending = items.entries();

  async function worker(): Promise<void> {
    for (const [index, item] of pending) {
      results[index] = await map(item);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );

  return results;
}

function isWithinRepository(
  repository: string,
  relativeDirectory: string,
): boolean {
  return (
    repository.length === 0 || relativeDirectory.startsWith(`${repository}/`)
  );
}

function findDeepestRepository(
  repositories: readonly string[],
  relativeDirectory: string,
): string | undefined {
  let deepest: string | undefined;

  for (const repository of repositories) {
    if (
      isWithinRepository(repository, relativeDirectory) &&
      (deepest === undefined || repository.length > deepest.length)
    ) {
      deepest = repository;
    }
  }

  return deepest;
}

function listAncestorDirectories(relativePath: string): string[] {
  const segments = relativePath.split("/");

  return segments
    .slice(0, -1)
    .map((_segment, index) => segments.slice(0, index + 1).join("/"));
}

const MAX_IGNORE_CLASSIFICATION_ENTRIES = 4_096;

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_IGNORE_CLASSIFICATION_ENTRIES) {
    const oldest = map.keys().next().value;

    if (oldest !== undefined) map.delete(oldest);
  }

  map.set(key, value);
}

function addBoundedSet<T>(set: Set<T>, value: T): void {
  if (set.has(value)) {
    return;
  }

  if (set.size >= MAX_IGNORE_CLASSIFICATION_ENTRIES) {
    const oldest = set.values().next().value;

    if (oldest !== undefined) set.delete(oldest);
  }

  set.add(value);
}

function createIgnoredPathFilter(args: {
  cwd: string;
  repositories: readonly string[];
  rootPath: string;
  startIgnoredDirectories: ReadonlySet<string>;
}): IgnoredPathFilter {
  const classifications = new Map<string, Promise<void>>();
  const lateIgnoredDirectories = new Set<string>();
  let generation = 0;

  function isIgnoredDirectory(directory: string): boolean {
    return (
      args.startIgnoredDirectories.has(directory) ||
      lateIgnoredDirectories.has(directory)
    );
  }

  function classifyDirectories(
    repository: string,
    relativeDirectories: string[],
  ): Promise<void> {
    const classificationGeneration = generation;

    const classification = runGitCheckIgnore(
      path.join(args.cwd, repository),
      relativeDirectories.map((relativeDirectory) =>
        repository.length === 0
          ? relativeDirectory
          : relativeDirectory.slice(repository.length + 1),
      ),
    ).then(
      (ignored) => {
        if (classificationGeneration !== generation) {
          return;
        }

        for (const ignoredDirectory of ignored) {
          addBoundedSet(
            lateIgnoredDirectories,
            joinRelativePath(repository, ignoredDirectory),
          );
        }
      },
      () => {
        if (classificationGeneration !== generation) {
          return;
        }

        for (const relativeDirectory of relativeDirectories) {
          classifications.delete(relativeDirectory);
        }
      },
    );

    for (const relativeDirectory of relativeDirectories) {
      setBoundedMap(classifications, relativeDirectory, classification);
    }

    return classification;
  }

  function hasIgnoredAncestor(relativePath: string): boolean {
    return [...listAncestorDirectories(relativePath), relativePath].some(
      isIgnoredDirectory,
    );
  }

  async function dropIgnoredPaths(changedPaths: string[]): Promise<string[]> {
    const relativePaths = changedPaths.map((changedPath) =>
      path.relative(args.rootPath, changedPath).split(path.sep).join("/"),
    );

    const pending = new Set<Promise<void>>();
    const unclassifiedByRepository = new Map<string, Set<string>>();

    for (const relativePath of relativePaths) {
      for (const directory of listAncestorDirectories(relativePath)) {
        if (isIgnoredDirectory(directory)) {
          break;
        }

        const classification = classifications.get(directory);

        if (classification) {
          pending.add(classification);
          continue;
        }

        const repository = findDeepestRepository(args.repositories, directory);

        if (repository === undefined) {
          setBoundedMap(classifications, directory, Promise.resolve());
          continue;
        }

        const unclassified =
          unclassifiedByRepository.get(repository) ?? new Set<string>();

        unclassified.add(directory);
        unclassifiedByRepository.set(repository, unclassified);
      }
    }

    for (const [repository, directories] of unclassifiedByRepository) {
      pending.add(classifyDirectories(repository, Array.from(directories)));
    }

    await Promise.all(pending);

    return changedPaths.filter(
      (_changedPath, index) => !hasIgnoredAncestor(relativePaths[index] ?? ""),
    );
  }

  function forgetLateClassifications(): void {
    generation += 1;
    classifications.clear();
    lateIgnoredDirectories.clear();
  }

  return { dropIgnoredPaths, forgetLateClassifications };
}

function createWorkspaceRootBaseIgnores(gitRoot: boolean): string[] {
  return gitRoot
    ? [".git", ...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS]
    : [...WORKSPACE_ROOT_ALWAYS_IGNORED_GLOBS];
}

export async function resolveWorkspaceRootIgnores(args: {
  cwd: string;
  gitRoot: boolean;
  rootPath?: string;
}): Promise<WorkspaceRootIgnores> {
  const ignore = new Set(createWorkspaceRootBaseIgnores(args.gitRoot));
  const startIgnoredDirectories = new Set<string>();
  const statusRepositories: string[] = [];
  const failures: string[] = [];

  const budget: DirectorySearchBudget = {
    remaining: NESTED_REPOSITORY_SEARCH_MAX_DIRECTORIES,
  };

  let repositories = args.gitRoot
    ? [""]
    : await findRepositories({
        budget,
        rootPath: args.cwd,
        startDirectories: [""],
      });

  while (repositories.length > 0) {
    const discovered = await mapWithConcurrency(
      repositories,
      REPOSITORY_STATUS_CONCURRENCY,
      async (repository) => {
        const repositoryPath = path.join(args.cwd, repository);

        if (isIgnoreDiscoveryBackedOff(repositoryPath)) {
          return [];
        }

        let directories: RepositoryStatusDirectories;

        try {
          directories = await discoverRepositoryDirectories(repositoryPath);
          ignoreDiscoveryFailureCache.delete(repositoryPath);
        } catch (error) {
          const message = toWatchErrorMessage(error);
          recordIgnoreDiscoveryFailure(repositoryPath, message);
          failures.push(
            repository.length === 0 ? message : `${repository}: ${message}`,
          );

          return [];
        }

        statusRepositories.push(repository);

        for (const ignoredDirectory of directories.ignored) {
          const relativeDirectory = joinRelativePath(
            repository,
            ignoredDirectory,
          );

          ignore.add(relativeDirectory);
          startIgnoredDirectories.add(relativeDirectory);
        }

        return findRepositories({
          budget,
          rootPath: args.cwd,
          startDirectories: directories.untracked.map((directory) =>
            joinRelativePath(repository, directory),
          ),
        });
      },
    );

    repositories = discovered.flat();
  }

  return {
    failures,
    ignore: Array.from(ignore),
    ignoredPathFilter: createIgnoredPathFilter({
      cwd: args.cwd,
      repositories: statusRepositories,
      rootPath: args.rootPath ?? args.cwd,
      startIgnoredDirectories,
    }),
  };
}
