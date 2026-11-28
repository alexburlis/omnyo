import fs from "node:fs/promises";
import path from "node:path";

export interface GitProcessOptions {
  shellPath?: string;
}

export interface GitTimeoutOptions extends GitProcessOptions {
  timeoutMs?: number;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type GitRepoKind = "work-tree" | "bare" | "none";

export type DefaultBranchRelation =
  | "equal"
  | "local-behind"
  | "local-ahead"
  | "diverged"
  | "unknown";

export interface DefaultBranchRefs {
  defaultBranch: string | undefined;
  defaultBranchRelation: DefaultBranchRelation | undefined;
  originDefaultBranch: string | undefined;
}

export type GitCheckoutRef =
  | { kind: "branch"; branchName: string; headSha: string }
  | { kind: "unborn"; branchName: string }
  | { kind: "detached"; headSha: string }
  | { kind: "unknown"; reason: string };

export type WorkspaceGitOperation =
  | { kind: "none" }
  | { kind: "rebase"; hasConflicts: boolean }
  | { kind: "merge"; hasConflicts: boolean }
  | { kind: "cherry-pick"; hasConflicts: boolean }
  | { kind: "revert"; hasConflicts: boolean }
  | { kind: "unknown"; reason: string };

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  isMain: boolean;
  isBare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitWorktreeEntryWithHead extends GitWorktreeEntry {
  head: string | null;
}

export const CONFLICT_PORCELAIN_STATUSES = new Set([
  "DD",
  "AU",
  "UD",
  "UA",
  "DU",
  "AA",
  "UU",
]);

export const WORKSPACE_GIT_OPERATION_MARKERS: ReadonlyArray<{
  kind: "rebase" | "merge" | "cherry-pick" | "revert";
  markerNames: readonly string[];
}> = [
  { kind: "rebase", markerNames: ["rebase-merge", "rebase-apply"] },
  { kind: "merge", markerNames: ["MERGE_HEAD"] },
  { kind: "cherry-pick", markerNames: ["CHERRY_PICK_HEAD"] },
  { kind: "revert", markerNames: ["REVERT_HEAD"] },
];

const MAX_WORKTREE_LIST_ENTRIES = 500;

export function assertSafeGitRefArgument(
  value: string,
  label = "Git ref",
): string {
  if (
    value.length === 0 ||
    value.trimStart().startsWith("-") ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`Invalid ${label}: ${value}`);
  }

  return value;
}

export function isPathInsideRoot(root: string, candidate: string): boolean {
  const relativePath = path.relative(
    path.resolve(root),
    path.resolve(candidate),
  );

  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

export function parseWorktreeListPorcelainWithHead(
  stdout: string,
): GitWorktreeEntryWithHead[] {
  const entries: GitWorktreeEntryWithHead[] = [];
  let current: GitWorktreeEntryWithHead | null = null;

  const flush = () => {
    if (current !== null) entries.push(current);
    current = null;
  };

  for (const field of stdout.split("\0")) {
    if (field === "") {
      flush();
      continue;
    }

    if (entries.length >= MAX_WORKTREE_LIST_ENTRIES) break;
    const separator = field.indexOf(" ");
    const key = separator === -1 ? field : field.slice(0, separator);
    const value = separator === -1 ? "" : field.slice(separator + 1);

    if (key === "worktree") {
      flush();
      current = {
        path: path.sep === "\\" ? value.replaceAll("/", path.sep) : value,
        head: null,
        branch: null,
        isMain: entries.length === 0,
        isBare: false,
        locked: false,
        prunable: false,
      };
      continue;
    }

    if (current === null) continue;

    if (key === "HEAD") {
      current.head = value || null;
    } else if (key === "branch") {
      current.branch = value.startsWith("refs/heads/")
        ? value.slice("refs/heads/".length)
        : value;
    } else if (key === "bare") {
      current.isBare = true;
    } else if (key === "locked") {
      current.locked = true;
    } else if (key === "prunable") {
      current.prunable = true;
    }
  }

  flush();

  return entries.slice(0, MAX_WORKTREE_LIST_ENTRIES);
}

export function parseWorktreeListPorcelain(stdout: string): GitWorktreeEntry[] {
  return parseWorktreeListPorcelainWithHead(stdout).map(
    ({ head: _head, ...entry }) => entry,
  );
}

export function selectAdoptableWorktrees<T extends GitWorktreeEntry>(args: {
  entries: readonly T[];
  managedRoot: string;
}): T[] {
  return args.entries.filter((entry) => {
    if (entry.isMain || entry.isBare) return false;

    if (entry.path === "") return false;

    return !isPathInsideRoot(args.managedRoot, entry.path);
  });
}

export function findWorktreeEntry<T extends GitWorktreeEntry>(
  entries: readonly T[],
  targetPath: string,
): T | null {
  return (
    entries.find(
      (entry) =>
        entry.path !== "" && path.relative(entry.path, targetPath) === "",
    ) ?? null
  );
}

export function hasPorcelainConflicts(status: string): boolean {
  return status
    .split("\n")
    .filter((line) => line.length >= 2)
    .some(
      (line) =>
        line[0] === "U" ||
        line[1] === "U" ||
        CONFLICT_PORCELAIN_STATUSES.has(line.slice(0, 2)),
    );
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);

    return true;
  } catch {
    return false;
  }
}

type GitQueryRunner = (
  args: string[],
  options: GitTimeoutOptions & {
    cwd: string;
    allowFailure?: boolean;
    signal?: AbortSignal;
  },
) => Promise<GitCommandResult>;

export function resolvePreferredLocalDefaultBranch(
  localBranches: readonly string[],
  originDefaultBranchName: string | undefined,
): string | undefined {
  if (
    originDefaultBranchName &&
    localBranches.includes(originDefaultBranchName)
  ) {
    return originDefaultBranchName;
  }

  if (localBranches.includes("main")) {
    return "main";
  }

  if (localBranches.includes("master")) {
    return "master";
  }

  return localBranches[0];
}

export function parseOriginHeadBranchName(output: string): string | undefined {
  const remoteHead = output.trim();

  if (remoteHead.startsWith("refs/remotes/origin/")) {
    return remoteHead.replace("refs/remotes/origin/", "");
  }

  return undefined;
}

export function createGitQueries(
  runGit: GitQueryRunner,
  WorkspaceError: new (code: string, message: string) => Error,
) {
  async function getGitCommonDir(
    cwd: string,
    options: GitProcessOptions & { signal?: AbortSignal } = {},
  ): Promise<string> {
    const result = await runGit(["rev-parse", "--git-common-dir"], {
      cwd,
      ...options,
    });

    const commonDir = result.stdout.trim();

    if (!commonDir) {
      throw new WorkspaceError(
        "git_command_failed",
        `git rev-parse --git-common-dir returned no path for ${cwd}`,
      );
    }

    return path.resolve(cwd, commonDir);
  }

  async function detectGitRepoKind(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<GitRepoKind> {
    const result = await runGit(
      ["rev-parse", "--is-inside-work-tree", "--is-bare-repository"],
      { cwd, ...options, allowFailure: true },
    );

    if (result.exitCode !== 0) {
      return "none";
    }

    const [insideWorkTree, bare] = result.stdout.trim().split("\n");

    if (insideWorkTree === "true") {
      return "work-tree";
    }

    if (bare === "true") {
      return "bare";
    }

    return "none";
  }

  async function detectGitRepo(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    return (await detectGitRepoKind(cwd, options)) === "work-tree";
  }

  async function detectGitSource(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    return (await detectGitRepoKind(cwd, options)) !== "none";
  }

  async function ensureGitRepo(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<void> {
    if (await detectGitSource(cwd, options)) {
      return;
    }

    throw new WorkspaceError(
      "not_git_repo",
      `Path is not a git repository: ${cwd}`,
    );
  }

  async function getCurrentBranch(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    if (!(await detectGitRepo(cwd, options))) {
      return undefined;
    }

    const result = await runGit(
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      {
        cwd,
        ...options,
        allowFailure: true,
      },
    );

    if (result.exitCode !== 0) {
      return undefined;
    }

    const branchName = result.stdout.trim();

    return branchName || undefined;
  }

  async function readLocalBranches(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string[]> {
    const branches = await runGit(
      ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
      { cwd, ...options },
    );

    return branches.stdout
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean);
  }

  async function readOriginHeadBranchName(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const originHead = await runGit(
      ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
      { cwd, ...options, allowFailure: true },
    );

    return parseOriginHeadBranchName(originHead.stdout);
  }

  async function hasRef(
    cwd: string,
    ref: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    await ensureGitRepo(cwd, options);

    const result = await runGit(["show-ref", "--verify", "--quiet", ref], {
      cwd,
      ...options,
      allowFailure: true,
    });

    return result.exitCode === 0;
  }

  async function revParseRef(
    cwd: string,
    ref: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const result = await runGit(["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd,
      ...options,
      allowFailure: true,
    });

    if (result.exitCode !== 0) {
      return undefined;
    }

    return result.stdout.trim() || undefined;
  }

  async function isAncestorRef(
    cwd: string,
    ancestorRef: string,
    descendantRef: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean | undefined> {
    const result = await runGit(
      ["merge-base", "--is-ancestor", ancestorRef, descendantRef],
      { cwd, ...options, allowFailure: true },
    );

    if (result.exitCode === 0) {
      return true;
    }

    if (result.exitCode === 1) {
      return false;
    }

    return undefined;
  }

  async function readBranchRelationWithShas(
    cwd: string,
    localDefaultBranch: string | undefined,
    originDefaultBranch: string | undefined,
    localSha: string | undefined,
    originSha: string | undefined,
    options: GitTimeoutOptions = {},
  ): Promise<DefaultBranchRelation | undefined> {
    if (!localDefaultBranch || !originDefaultBranch) {
      return undefined;
    }

    const localRef = `refs/heads/${localDefaultBranch}`;
    const originRef = `refs/remotes/${originDefaultBranch}`;

    const resolvedLocalSha =
      localSha ?? (await revParseRef(cwd, localRef, options));

    const resolvedOriginSha =
      originSha ?? (await revParseRef(cwd, originRef, options));

    if (!resolvedLocalSha || !resolvedOriginSha) {
      return "unknown";
    }

    if (resolvedLocalSha === resolvedOriginSha) {
      return "equal";
    }

    const localIsAncestor = await isAncestorRef(
      cwd,
      localRef,
      originRef,
      options,
    );

    if (localIsAncestor === true) {
      return "local-behind";
    }

    if (localIsAncestor === undefined) {
      return "unknown";
    }

    const originIsAncestor = await isAncestorRef(
      cwd,
      originRef,
      localRef,
      options,
    );

    if (originIsAncestor === true) {
      return "local-ahead";
    }

    if (originIsAncestor === undefined) {
      return "unknown";
    }

    return "diverged";
  }

  async function readBranchRelation(
    cwd: string,
    localDefaultBranch: string | undefined,
    originDefaultBranch: string | undefined,
    options: GitTimeoutOptions = {},
  ): Promise<DefaultBranchRelation | undefined> {
    if (!localDefaultBranch || !originDefaultBranch) {
      return undefined;
    }

    const localRef = `refs/heads/${localDefaultBranch}`;
    const originRef = `refs/remotes/${originDefaultBranch}`;

    const [localSha, originSha] = await Promise.all([
      revParseRef(cwd, localRef, options),
      revParseRef(cwd, originRef, options),
    ]);

    return readBranchRelationWithShas(
      cwd,
      localDefaultBranch,
      originDefaultBranch,
      localSha,
      originSha,
      options,
    );
  }

  async function readRepoDefaultBranch(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | undefined> {
    const refs = await runGit(
      [
        "for-each-ref",
        "--format=%(refname)%00%(refname:short)%00%(symref)",
        "refs/remotes/origin/HEAD",
        "refs/heads",
      ],
      { cwd, ...options },
    );

    const records = refs.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\0"));

    const originHeadBranch = parseOriginHeadBranchName(
      records.find(
        ([refname]) => refname === "refs/remotes/origin/HEAD",
      )?.[2] ?? "",
    );

    if (originHeadBranch !== undefined) {
      return originHeadBranch;
    }

    return resolvePreferredLocalDefaultBranch(
      records
        .filter(([refname]) => refname?.startsWith("refs/heads/"))
        .map(([, shortName]) => shortName ?? "")
        .filter(Boolean),
      undefined,
    );
  }

  async function readDefaultBranchRefs(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<DefaultBranchRefs> {
    await ensureGitRepo(cwd, options);

    const refs = await runGit(
      [
        "for-each-ref",
        "--format=%(refname)%00%(refname:short)%00%(symref)%00%(objectname)",
        "refs/remotes/origin/HEAD",
        "refs/heads",
        "refs/remotes/origin",
      ],
      { cwd, ...options },
    );

    const localBranches: string[] = [];
    const localShaByName = new Map<string, string>();
    const originShaByName = new Map<string, string>();
    let originHeadBranch: string | undefined;

    for (const line of refs.stdout.split("\n")) {
      if (!line) continue;
      const [refname, shortName, symref, objectname] = line.split("\0");

      if (refname === "refs/remotes/origin/HEAD") {
        originHeadBranch = parseOriginHeadBranchName(symref ?? "");
        continue;
      }

      if (refname?.startsWith("refs/heads/") && shortName) {
        localBranches.push(shortName);

        if (objectname) localShaByName.set(shortName, objectname);
        continue;
      }

      if (refname?.startsWith("refs/remotes/origin/")) {
        const remoteBranchName = refname.slice("refs/remotes/origin/".length);

        if (remoteBranchName && remoteBranchName !== "HEAD" && objectname) {
          originShaByName.set(remoteBranchName, objectname);
        }
      }
    }

    const defaultBranch = resolvePreferredLocalDefaultBranch(
      localBranches,
      originHeadBranch,
    );

    const originDefaultBranch =
      originHeadBranch && originShaByName.has(originHeadBranch)
        ? `origin/${originHeadBranch}`
        : defaultBranch && originShaByName.has(defaultBranch)
          ? `origin/${defaultBranch}`
          : undefined;

    const originBranchName = originDefaultBranch?.slice("origin/".length);

    const defaultBranchRelation = await readBranchRelationWithShas(
      cwd,
      defaultBranch,
      originDefaultBranch,
      defaultBranch ? localShaByName.get(defaultBranch) : undefined,
      originBranchName ? originShaByName.get(originBranchName) : undefined,
      options,
    );

    return {
      defaultBranch,
      defaultBranchRelation,
      originDefaultBranch,
    };
  }

  async function listGitWorktreesWithHead(
    cwd: string,
    options: GitTimeoutOptions & { signal?: AbortSignal } = {},
  ): Promise<GitWorktreeEntryWithHead[]> {
    const result = await runGit(["worktree", "list", "--porcelain", "-z"], {
      cwd,
      ...options,
    });

    return parseWorktreeListPorcelainWithHead(result.stdout);
  }

  async function listGitWorktrees(
    cwd: string,
    options: GitTimeoutOptions & { signal?: AbortSignal } = {},
  ): Promise<GitWorktreeEntry[]> {
    return (await listGitWorktreesWithHead(cwd, options)).map(
      ({ head: _head, ...entry }) => entry,
    );
  }

  async function readHeadSha(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string | null> {
    const result = await runGit(["rev-parse", "--verify", "HEAD"], {
      cwd,
      ...options,
      allowFailure: true,
    });

    if (result.exitCode !== 0) {
      return null;
    }

    const sha = result.stdout.trim();

    return sha || null;
  }

  async function getCheckoutRef(
    cwd: string,
    options: GitTimeoutOptions & { requireWorkTree?: boolean } = {},
  ): Promise<GitCheckoutRef> {
    const isValidRepo = options.requireWorkTree
      ? await detectGitRepo(cwd, options)
      : await detectGitSource(cwd, options);

    if (!isValidRepo) {
      return { kind: "unknown", reason: "Path is not a git repository" };
    }

    const [symbolicRef, headSha] = await Promise.all([
      runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], {
        cwd,
        ...options,
        allowFailure: true,
      }),
      readHeadSha(cwd, options),
    ]);

    const branchName = symbolicRef.stdout.trim();

    if (symbolicRef.exitCode === 0 && branchName) {
      return headSha === null
        ? { kind: "unborn", branchName }
        : { kind: "branch", branchName, headSha };
    }

    if (headSha !== null) {
      return { kind: "detached", headSha };
    }

    return {
      kind: "unknown",
      reason: "HEAD is not symbolic and no commit is checked out",
    };
  }

  async function readPorcelainStatus(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<string> {
    const status = await runGit(
      [
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
      ],
      { cwd, ...options },
    );

    return status.stdout;
  }

  async function hasUncommittedChanges(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<boolean> {
    return (await readPorcelainStatus(cwd, options)).trim().length > 0;
  }

  async function getWorkspaceGitOperation(
    cwd: string,
    options: GitTimeoutOptions = {},
  ): Promise<WorkspaceGitOperation> {
    const [gitDirResult, status] = await Promise.all([
      runGit(["rev-parse", "--absolute-git-dir"], { cwd, ...options }),
      readPorcelainStatus(cwd, options),
    ]);

    const gitDir = gitDirResult.stdout.trim();
    const hasConflicts = hasPorcelainConflicts(status);

    const operations = await Promise.all(
      WORKSPACE_GIT_OPERATION_MARKERS.map(async (marker) => {
        const present = await Promise.all(
          marker.markerNames.map((name) => pathExists(path.join(gitDir, name))),
        );

        return present.some(Boolean) ? marker.kind : null;
      }),
    );

    const kind = operations.find((operation) => operation !== null);

    if (kind !== undefined) return { kind, hasConflicts };

    return { kind: "none" };
  }

  return {
    getGitCommonDir,
    detectGitRepoKind,
    detectGitRepo,
    detectGitSource,
    ensureGitRepo,
    getCurrentBranch,
    readLocalBranches,
    readOriginHeadBranchName,
    hasRef,
    isAncestorRef,
    readBranchRelation,
    readRepoDefaultBranch,
    readDefaultBranchRefs,
    listGitWorktrees,
    listGitWorktreesWithHead,
    getCheckoutRef,
    hasUncommittedChanges,
    getWorkspaceGitOperation,
  };
}
