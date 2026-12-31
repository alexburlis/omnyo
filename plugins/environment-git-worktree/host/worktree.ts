import {
  experimental_inspectDirectoryProcesses,
  experimental_killProcessesWithCwdUnder,
} from "@omnyo/plugin-sdk/host";
import {
  findWorktreeEntry,
  selectAdoptableWorktrees,
  type GitWorktreeEntry,
} from "./worktree-list.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  assertSafeGitRefArgument,
  findWorktreeForBranch,
  getGitCommonDir,
  hasRef,
  listGitWorktrees as listHostGitWorktrees,
  readDefaultBranch,
  readGitRepositoryState,
  runGit,
  WorkspaceError,
  type GitProcessOptions,
} from "omnyo-environment-provider-host/git";
import {
  ProcessLocalQueuedLockTimeoutError,
  runGitWithWorktreeMetadataLock,
  tryWithCheckoutMutationLock,
  withCheckoutMutationAdmission,
  withGitRefMutationLock,
  withWorktreeMetadataLock,
} from "omnyo-environment-provider-host/locks";
import { removeTree } from "omnyo-environment-provider-host/remove-tree";
import {
  findUnreportedChanges,
  WORKTREE_INDEX_LISTING_MAX_BYTES,
  WORKTREE_OPERATION_MARKERS,
  WORKTREE_PRIVATE_REF_NAMESPACES,
} from "omnyo-environment-provider-host/worktree-local-state";
import {
  createProvisionCancelledError,
  emitCwd,
  emitGitOutput,
  emitOutput,
  emitStep,
  isProvisionAbortError,
  throwIfProvisionAborted,
  type ProgressCallback,
} from "omnyo-environment-provider-host/transcript";
import {
  copyWorktreeIncludeFiles,
  WORKTREE_INCLUDE_FILE_NAME,
  type CopyWorktreeIncludeFilesResult,
} from "./worktree-include.js";
import type { ResolvedWorktreeBaseBranch } from "./base-branch.js";
import { setupOutputCleanup } from "./setup-outputs.js";
import {
  CowWorkspaceEngine,
  inspectFileStorage,
  readInstanceMountMetadataForWorktree,
  type CowWorkspaceSummary,
} from "omnyo-environment-provider-host/cow-workspace";

export { repositoryOperation } from "./repository-member.js";

export type BranchMode = "reset" | "reuse-existing";

interface CreateWorktreeArgs {
  sourcePath: string;
  targetPath: string;
  completionPath: string;
  ownWorktreesRoot: string;
  branchName: string;
  baseBranch: ResolvedWorktreeBaseBranch | null;
  branchMode: BranchMode;
  shareStorage?: () => Promise<void>;
  cowEngine?: CowWorkspaceEngine;
  cowImageWorktrees?: boolean;
  onProgress?: ProgressCallback | undefined;
  signal?: AbortSignal | undefined;
}

interface RemoveWorktreeArgs {
  path: string;
  completionPath?: string;
  verifyIdentity?: (path: string) => Promise<void>;
  stopWorkspaceProcesses?: boolean;
  cowEngine?: CowWorkspaceEngine;
  onProgress?: ProgressCallback | undefined;
  signal?: AbortSignal | undefined;
}

const REMOTE_BASE_FETCH_TIMEOUT_MS = 60_000;

const CREATE_CLEANUP_TIMEOUT_MS = 4_000;

const REMOTE_REF_LOCK_RETRY_INTERVAL_MS = 200;

const REMOTE_REF_LOCK_RETRY_TIMEOUT_MS = 2_000;

const WORKTREE_INCLUDE_TRANSCRIPT_PATH_LIMIT = 20;

type ConcurrentRemoteRefUpdateErrorKind = "stale-value" | "lock-file-exists";

function signalOptions(
  signal: AbortSignal | undefined,
): GitProcessOptions & { signal?: AbortSignal } {
  return signal !== undefined ? { signal } : {};
}

function classifyConcurrentRemoteRefUpdateError(
  error: unknown,
  remoteRef: string,
): ConcurrentRemoteRefUpdateErrorKind | null {
  if (
    !(error instanceof WorkspaceError) ||
    error.code !== "git_command_failed"
  ) {
    return null;
  }

  if (
    error.message.endsWith(
      `error: fetching ref ${remoteRef} failed: reference already exists`,
    )
  ) {
    return "lock-file-exists";
  }

  const lockFailurePrefix = `cannot lock ref '${remoteRef}': `;
  const lockFailureDetail = error.message.split(lockFailurePrefix)[1];

  if (lockFailureDetail === undefined) {
    return null;
  }

  if (
    /^is at [0-9a-f]+ but expected [0-9a-f]+(?:\n|$)/u.test(lockFailureDetail)
  ) {
    return "stale-value";
  }

  if (
    /^Unable to create '.+\.lock': File exists\.(?:\n|$)/u.test(
      lockFailureDetail,
    )
  ) {
    return "lock-file-exists";
  }

  return null;
}

async function ensureExistingWorkspaceMatches(
  sourcePath: string,
  targetPath: string,
  branchName: string,
  signal: AbortSignal | undefined,
): Promise<boolean | null> {
  const target = await fs.lstat(targetPath).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });

  if (target === null) return null;

  const mismatch = () =>
    new WorkspaceError(
      "worktree_identity",
      `Cannot reuse ${targetPath}: it is not an unlocked worktree of the selected repository.`,
    );

  if (!target.isDirectory()) throw mismatch();
  const options = signalOptions(signal);

  const [entries, physicalTarget, sourceGitDir, targetGitDir] =
    await Promise.all([
      listGitWorktrees({ sourcePath, ...options }),
      fs.realpath(targetPath),
      getGitCommonDir(sourcePath, options).then((dir) => fs.realpath(dir)),
      getGitCommonDir(targetPath, options)
        .then((dir) => fs.realpath(dir))
        .catch(() => null),
    ]);

  const entry = findWorktreeEntry(entries, physicalTarget);
  throwIfProvisionAborted(signal);

  if (
    !entry ||
    entry.isMain ||
    entry.locked ||
    entry.prunable ||
    targetGitDir === null ||
    sourceGitDir !== targetGitDir
  ) {
    throw mismatch();
  }

  return entry.branch === branchName;
}

async function realpathOrResolved(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    return path.resolve(target);
  }
}

async function isPathInside(root: string, target: string): Promise<boolean> {
  const relative = path.relative(
    await realpathOrResolved(root),
    await realpathOrResolved(target),
  );

  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

async function removeAbandonedAttemptWorktree(args: {
  sourcePath: string;
  ownWorktreesRoot: string;
  branchName: string;
  onProgress: ProgressCallback | undefined;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const holder = await findWorktreeForBranch(args.sourcePath, args.branchName);

  if (holder === null || !(await isPathInside(args.ownWorktreesRoot, holder))) {
    return;
  }

  throwIfProvisionAborted(args.signal);

  const status = await runGit(["status", "--porcelain"], {
    cwd: holder,
    ...(args.signal !== undefined ? { signal: args.signal } : {}),
  });

  if (status.stdout.trim() !== "") {
    throw new WorkspaceError(
      "abandoned_worktree_dirty",
      `Branch ${args.branchName} is still checked out at ${holder} by an earlier attempt, and that worktree has uncommitted changes, so it was left alone. Remove it to retry.`,
    );
  }

  const completionPath = `${holder}.completed`;

  const verifyOwnership = (target: string) =>
    assertWorktreeProvisioningOwnership({
      path: target,
      completionPath,
      branchName: args.branchName,
      signal: args.signal,
    });

  await verifyOwnership(holder);

  const startedAt = Date.now();
  emitStep({
    onProgress: args.onProgress,
    key: "abandoned-worktree-started",
    text: "Removing the worktree an earlier attempt left behind",
    status: "started",
    startedAt,
  });
  await removeWorktree({
    path: holder,
    completionPath,
    verifyIdentity: verifyOwnership,
    stopWorkspaceProcesses: false,
    ...(args.signal !== undefined ? { signal: args.signal } : {}),
  });
  emitStep({
    onProgress: args.onProgress,
    key: "abandoned-worktree-completed",
    text: "Removed the worktree an earlier attempt left behind",
    status: "completed",
    startedAt,
    metadata: { durationMs: Date.now() - startedAt },
  });
}

async function ensureWorkspaceParentDirectory(
  targetPath: string,
): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
}

async function waitForProvisionRetry(
  delayMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  try {
    await delay(
      delayMs,
      undefined,
      signal !== undefined ? { signal } : undefined,
    );
  } catch (error) {
    if (signal?.aborted) {
      throw createProvisionCancelledError(error);
    }

    throw error;
  }
}

function isFetchFailureWithFallback(error: unknown): boolean {
  return (
    error instanceof WorkspaceError &&
    (error.code === "git_command_failed" ||
      error.code === "git_command_timeout")
  );
}

async function readCommit(
  sourcePath: string,
  ref: string,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const result = await runGit(
    ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    { cwd: sourcePath, ...signalOptions(signal), allowFailure: true },
  );

  const commit = result.stdout.trim();

  return result.exitCode === 0 && commit !== "" ? commit : null;
}

async function fetchRemoteBaseBranch(args: {
  sourcePath: string;
  baseBranch: Extract<ResolvedWorktreeBaseBranch, { kind: "remote" }>;
  onProgress: ProgressCallback | undefined;
  signal: AbortSignal | undefined;
}): Promise<string> {
  const {
    name,
    ref: remoteRef,
    remote,
    fetchFailureFallback,
  } = args.baseBranch;

  if (!remote) {
    if (fetchFailureFallback) {
      const commit = await readCommit(args.sourcePath, remoteRef, args.signal);

      if (commit !== null) return commit;
    }

    throw new WorkspaceError(
      "worktree_remote_missing",
      `The remote for ${name} is not configured in the project checkout.`,
    );
  }

  const startedAt = Date.now();
  emitStep({
    onProgress: args.onProgress,
    key: "git-fetch-started",
    text: `Fetching ${name}`,
    status: "started",
    startedAt,
  });

  const sourceRef = `refs/heads/${remote.branch}`;
  const refspec = `+${sourceRef}:${remoteRef}`;
  const gitProcessOptions = signalOptions(args.signal);

  try {
    throwIfProvisionAborted(args.signal);

    const [, commonDir] = await Promise.all([
      runGit(["check-ref-format", sourceRef], {
        cwd: args.sourcePath,
        ...gitProcessOptions,
      }),
      getGitCommonDir(args.sourcePath, gitProcessOptions),
    ]);

    const fetchBaseBranch = async (): Promise<string> => {
      try {
        return await withGitRefMutationLock(
          commonDir,
          async () => {
            await runGit(["fetch", "--quiet", "--", remote.name, refspec], {
              cwd: args.sourcePath,
              ...gitProcessOptions,
              env: { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
              timeoutMs: REMOTE_BASE_FETCH_TIMEOUT_MS,
            });

            const commit = await readCommit(
              args.sourcePath,
              remoteRef,
              args.signal,
            );

            if (commit === null)
              throw new WorkspaceError(
                "worktree_base_unresolved",
                `The fetched base ${name} did not resolve to a commit.`,
              );

            return commit;
          },
          args.signal !== undefined ? { signal: args.signal } : {},
        );
      } catch (error) {
        if (args.signal?.aborted && !isProvisionAbortError(error)) {
          throw createProvisionCancelledError(error);
        }

        if (error instanceof ProcessLocalQueuedLockTimeoutError) {
          throw new WorkspaceError(
            "git_command_timeout",
            `Timed out waiting to fetch ${name} because another Git ref update is still running`,
            { cause: error },
          );
        }

        throw error;
      }
    };

    let staleValueRetried = false;
    let lockFileRetryDeadline: number | undefined;

    while (true) {
      try {
        const commit = await fetchBaseBranch();
        emitStep({
          onProgress: args.onProgress,
          key: "git-fetch-completed",
          text: `Fetched ${name}`,
          status: "completed",
          startedAt,
          metadata: { durationMs: Date.now() - startedAt },
        });

        return commit;
      } catch (error) {
        const errorKind = classifyConcurrentRemoteRefUpdateError(
          error,
          remoteRef,
        );

        if (errorKind === null) {
          throw error;
        }

        if (errorKind === "stale-value") {
          if (staleValueRetried) {
            throw error;
          }

          staleValueRetried = true;
          throwIfProvisionAborted(args.signal);
          continue;
        }

        lockFileRetryDeadline ??= Date.now() + REMOTE_REF_LOCK_RETRY_TIMEOUT_MS;
        const remainingRetryMs = lockFileRetryDeadline - Date.now();

        if (remainingRetryMs <= 0) {
          throw error;
        }

        throwIfProvisionAborted(args.signal);
        await waitForProvisionRetry(
          Math.min(REMOTE_REF_LOCK_RETRY_INTERVAL_MS, remainingRetryMs),
          args.signal,
        );
      }
    }
  } catch (error) {
    emitStep({
      onProgress: args.onProgress,
      key: "git-fetch-failed",
      text: `Failed to fetch ${name}`,
      status: "failed",
      startedAt,
      metadata: { durationMs: Date.now() - startedAt },
    });

    if (
      !fetchFailureFallback ||
      args.signal?.aborted ||
      !isFetchFailureWithFallback(error)
    ) {
      throw error;
    }

    const fallbackCommit = await readCommit(
      args.sourcePath,
      remoteRef,
      args.signal,
    );

    if (fallbackCommit === null) {
      throw error;
    }

    emitOutput(
      args.onProgress,
      "git-fetch",
      error instanceof Error ? error.message : String(error),
    );
    emitStep({
      onProgress: args.onProgress,
      key: "git-fetch-fallback",
      text: `Using the last fetched ${name} (${fallbackCommit.slice(0, 7)}); it may be out of date`,
      status: "completed",
    });

    return fallbackCommit;
  }
}

function summarizePaths(paths: readonly string[]): string {
  const shown = paths.slice(0, WORKTREE_INCLUDE_TRANSCRIPT_PATH_LIMIT);
  const hiddenCount = paths.length - shown.length;
  const suffix = hiddenCount > 0 ? `, and ${hiddenCount} more` : "";

  return `${shown.join(", ")}${suffix}`;
}

async function copyIncludedFiles(args: {
  sourcePath: string;
  targetPath: string;
  onProgress: ProgressCallback | undefined;
  signal: AbortSignal | undefined;
}): Promise<void> {
  throwIfProvisionAborted(args.signal);
  const startedAt = Date.now();
  let result: CopyWorktreeIncludeFilesResult;

  try {
    result = await copyWorktreeIncludeFiles({
      sourcePath: args.sourcePath,
      targetPath: args.targetPath,
      signal: args.signal,
    });
  } catch (error) {
    if (isProvisionAbortError(error)) {
      throw error;
    }

    emitOutput(
      args.onProgress,
      "worktree-include",
      `Skipped ${WORKTREE_INCLUDE_FILE_NAME}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return;
  }

  if (!result.ran) {
    return;
  }

  for (const skipped of result.skipped.slice(
    0,
    WORKTREE_INCLUDE_TRANSCRIPT_PATH_LIMIT,
  )) {
    emitOutput(args.onProgress, "worktree-include", `Skipped ${skipped}`);
  }

  const hiddenSkipCount =
    result.skipped.length - WORKTREE_INCLUDE_TRANSCRIPT_PATH_LIMIT;

  if (hiddenSkipCount > 0) {
    emitOutput(
      args.onProgress,
      "worktree-include",
      `Skipped ${hiddenSkipCount} more file(s)`,
    );
  }

  if (result.copied.length > 0) {
    emitOutput(
      args.onProgress,
      "worktree-include",
      `Copied ${result.copied.length} file(s): ${summarizePaths(result.copied)}`,
    );
  }

  emitStep({
    onProgress: args.onProgress,
    key: "worktree-include-completed",
    text: `Copied ${result.copied.length} file(s) from ${WORKTREE_INCLUDE_FILE_NAME}`,
    status: "completed",
    startedAt,
    metadata: { durationMs: Date.now() - startedAt },
  });
}

const checkoutOwnershipSchema = z
  .object({
    branchName: z.string().min(1),
    commonDir: z.string().refine((value) => path.isAbsolute(value)),
    dev: z.string().regex(/^\d+$/u),
    ino: z.string().regex(/^\d+$/u),
    birthtimeNs: z.string().regex(/^-?\d+$/u),
    head: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
  })
  .strict();

type CheckoutOwnership = z.infer<typeof checkoutOwnershipSchema>;

function ownershipPathForCompletion(completionPath: string): string {
  return `${completionPath}.owned`;
}

async function readWorktreeMarker(markerPath: string): Promise<string | null> {
  try {
    if (!(await fs.lstat(markerPath)).isFile())
      throw new WorkspaceError(
        "worktree_identity",
        `The worktree marker ${markerPath} is not a regular file.`,
      );

    return (await fs.readFile(markerPath, "utf8")).trim();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}

async function readCompletedBranch(
  completionPath: string,
): Promise<string | null> {
  return (await readWorktreeMarker(completionPath)) || null;
}

function checkoutIdentityError(targetPath: string): WorkspaceError {
  return new WorkspaceError(
    "worktree_identity",
    `The provisioning ownership of ${targetPath} could not be verified. Its contents were preserved.`,
  );
}

async function captureCheckoutOwnership(
  args: CreateWorktreeArgs,
): Promise<CheckoutOwnership> {
  const signal = AbortSignal.timeout(CREATE_CLEANUP_TIMEOUT_MS);

  const [directory, commonDir, head] = await Promise.all([
    fs.lstat(args.targetPath, { bigint: true }),
    getGitCommonDir(args.sourcePath, signalOptions(signal)).then((dir) =>
      fs.realpath(dir),
    ),
    readCommit(args.targetPath, "HEAD", signal),
  ]);

  if (!directory.isDirectory() || head === null)
    throw checkoutIdentityError(args.targetPath);

  return {
    branchName: args.branchName,
    commonDir,
    dev: String(directory.dev),
    ino: String(directory.ino),
    birthtimeNs: String(directory.birthtimeNs),
    head,
  };
}

async function verifyCheckoutOwnership(
  targetPath: string,
  ownership: CheckoutOwnership,
  signal: AbortSignal | undefined,
): Promise<void> {
  const directory = await fs.lstat(targetPath, { bigint: true });

  if (
    !directory.isDirectory() ||
    String(directory.dev) !== ownership.dev ||
    String(directory.ino) !== ownership.ino ||
    String(directory.birthtimeNs) !== ownership.birthtimeNs
  )
    throw checkoutIdentityError(targetPath);

  const [matches, head] = await Promise.all([
    ensureExistingWorkspaceMatches(
      ownership.commonDir,
      targetPath,
      ownership.branchName,
      signal,
    ),
    readCommit(targetPath, "HEAD", signal),
  ]);

  if (!matches || head !== ownership.head)
    throw checkoutIdentityError(targetPath);
}

async function readWorktreeOwnership(
  targetPath: string,
  completionPath: string,
): Promise<CheckoutOwnership | null> {
  const marker = await readWorktreeMarker(
    ownershipPathForCompletion(completionPath),
  );

  if (marker === null) return null;

  let value: unknown;

  try {
    value = JSON.parse(marker);
  } catch {
    throw checkoutIdentityError(targetPath);
  }

  const parsed = checkoutOwnershipSchema.safeParse(value);

  if (!parsed.success) throw checkoutIdentityError(targetPath);

  return parsed.data;
}

export async function assertWorktreeProvisioningOwnership(args: {
  path: string;
  completionPath: string;
  branchName?: string;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const completedBranch = await readCompletedBranch(args.completionPath);

  if (completedBranch !== null) {
    if (args.branchName === undefined || completedBranch === args.branchName)
      return;
    throw checkoutIdentityError(args.path);
  }

  const ownership = await readWorktreeOwnership(args.path, args.completionPath);

  if (ownership === null)
    throw new WorkspaceError(
      "worktree_identity",
      `The provisioning marker for ${args.path} is missing. Its contents were preserved.`,
    );

  if (args.branchName !== undefined && ownership.branchName !== args.branchName)
    throw checkoutIdentityError(args.path);

  await verifyCheckoutOwnership(args.path, ownership, args.signal);
}

async function finishWorktreeSetup(args: CreateWorktreeArgs): Promise<void> {
  emitCwd({
    onProgress: args.onProgress,
    keySuffix: "target",
    cwd: args.targetPath,
  });
  await copyIncludedFiles({
    sourcePath: args.sourcePath,
    targetPath: args.targetPath,
    onProgress: args.onProgress,
    signal: args.signal,
  });
  throwIfProvisionAborted(args.signal);
  await publishWorktreeMarker(args.completionPath, args.branchName, true);
}

async function publishWorktreeMarker(
  markerPath: string,
  content: string,
  replaceEmpty = false,
): Promise<void> {
  const tempPath = `${markerPath}.${randomUUID()}`;
  const file = await fs.open(tempPath, "wx", 0o600);

  try {
    try {
      await file.writeFile(`${content}\n`);
      await file.sync();
    } finally {
      await file.close();
    }

    const previous = await readWorktreeMarker(markerPath);

    if (previous === content) return;

    if (previous !== null && !(replaceEmpty && previous === ""))
      throw new WorkspaceError(
        "worktree_identity",
        `The worktree marker ${markerPath} already contains a different record.`,
      );

    await fs.rename(tempPath, markerPath);
  } finally {
    await fs.rm(tempPath, { force: true });
  }
}

async function removeCreateTarget(args: CreateWorktreeArgs): Promise<void> {
  await removeWorktree({
    path: args.targetPath,
    completionPath: args.completionPath,
    stopWorkspaceProcesses: false,
    ...signalOptions(args.signal),
  });
}

export async function createWorktree(
  args: CreateWorktreeArgs,
): Promise<{ path: string; cowWorkspace?: CowWorkspaceSummary }> {
  return withCheckoutMutationAdmission(
    args.targetPath,
    () => createWorktreeUnderAdmission(args),
    args.signal,
  );
}

async function createWorktreeUnderAdmission(
  args: CreateWorktreeArgs,
): Promise<{ path: string; cowWorkspace?: CowWorkspaceSummary }> {
  throwIfProvisionAborted(args.signal);

  const existingWorkspaceMatches = await ensureExistingWorkspaceMatches(
    args.sourcePath,
    args.targetPath,
    args.branchName,
    args.signal,
  );

  const completedBranch = await readCompletedBranch(args.completionPath);

  if (
    existingWorkspaceMatches === false &&
    completedBranch !== args.branchName
  ) {
    throw new WorkspaceError(
      "worktree_identity",
      `Cannot replace ${args.targetPath}: its provisioning ownership could not be verified.`,
    );
  }

  if (existingWorkspaceMatches) {
    if (completedBranch !== args.branchName) {
      if (completedBranch !== null)
        throw new WorkspaceError(
          "worktree_identity",
          `The completion marker for ${args.targetPath} belongs to another branch.`,
        );

      const ownership = await readWorktreeOwnership(
        args.targetPath,
        args.completionPath,
      );

      if (ownership)
        await verifyCheckoutOwnership(args.targetPath, ownership, args.signal);

      await finishWorktreeSetup(args);
    }

    return { path: args.targetPath };
  }

  await removeCreateTarget(args);

  throwIfProvisionAborted(args.signal);

  switch (
    await readGitRepositoryState(args.sourcePath, signalOptions(args.signal))
  ) {
    case "not_git":
      throw new WorkspaceError(
        "not_git_repo",
        `Cannot create a worktree because the source is not a Git repository: ${args.sourcePath}. Initialize it and create at least one commit, then try again.`,
      );
    case "no_commits":
      throw new WorkspaceError(
        "unborn_head",
        `Cannot create a worktree because the repository has no commits: ${args.sourcePath}. Create an initial commit, then try again.`,
      );
    case "has_commits":
      break;
  }

  throwIfProvisionAborted(args.signal);

  if (args.branchMode === "reset") {
    await removeAbandonedAttemptWorktree({
      sourcePath: args.sourcePath,
      ownWorktreesRoot: args.ownWorktreesRoot,
      branchName: args.branchName,
      onProgress: args.onProgress,
      signal: args.signal,
    });
  }

  throwIfProvisionAborted(args.signal);
  await ensureWorkspaceParentDirectory(args.targetPath);

  throwIfProvisionAborted(args.signal);

  const reuseExistingBranch =
    args.branchMode === "reuse-existing" &&
    (await hasRef(args.sourcePath, `refs/heads/${args.branchName}`));

  const safeBranchName = assertSafeGitRefArgument(
    args.branchName,
    "worktree branch name",
  );

  let gitArgs: string[];
  let cowStartRef: string | null = null;

  if (reuseExistingBranch) {
    gitArgs = ["worktree", "add", "--", args.targetPath, safeBranchName];
  } else {
    const defaultBranch =
      args.baseBranch === null
        ? await readDefaultBranch(args.sourcePath)
        : undefined;

    const baseBranch: ResolvedWorktreeBaseBranch | null =
      args.baseBranch ??
      (defaultBranch ? { kind: "ref", ref: defaultBranch } : null);

    if (!baseBranch) {
      throw new WorkspaceError(
        "missing_default_branch",
        `Cannot resolve default branch for source: ${args.sourcePath}`,
      );
    }

    const safeBaseRef = assertSafeGitRefArgument(
      baseBranch.ref,
      "worktree base branch",
    );

    throwIfProvisionAborted(args.signal);

    const startPoint =
      baseBranch.kind === "remote"
        ? await fetchRemoteBaseBranch({
            sourcePath: args.sourcePath,
            baseBranch,
            onProgress: args.onProgress,
            signal: args.signal,
          })
        : safeBaseRef;

    cowStartRef = startPoint;
    gitArgs = [
      "worktree",
      "add",
      "--no-track",
      "-B",
      safeBranchName,
      "--",
      args.targetPath,
      startPoint,
    ];
  }

  const worktreeStartedAt = Date.now();
  emitStep({
    onProgress: args.onProgress,
    key: "git-worktree-started",
    text: "Creating worktree",
    status: "started",
    startedAt: worktreeStartedAt,
  });
  let ownership: CheckoutOwnership | undefined;
  let cowWorkspace: CowWorkspaceSummary | undefined;

  try {
    if (
      args.cowEngine &&
      args.cowImageWorktrees &&
      !reuseExistingBranch &&
      cowStartRef
    ) {
      const targetCommit = await readCommit(
        args.sourcePath,
        cowStartRef,
        args.signal,
      );

      if (targetCommit !== null) {
        const compatibleBase = await args.cowEngine.findCompatibleBase({
          sourcePath: args.sourcePath,
          targetCommit,
          prepareDependencies: "auto",
          signal: args.signal,
        });

        if (compatibleBase) {
          const instance = await args.cowEngine.forkWorkspace({
            sourcePath: args.sourcePath,
            targetPath: args.targetPath,
            branchName: safeBranchName,
            baseRef: targetCommit,
            branchMode: "reset",
            basePolicy: "require-existing",
            signal: args.signal,
          });

          const storage = await inspectFileStorage(
            instance.imagePath,
            args.signal,
          );

          cowWorkspace = {
            backendKind: instance.backendKind,
            baseId: instance.baseId,
            instanceId: instance.instanceId,
            privateBytes: storage.privateBytes,
          };

          ownership = await captureCheckoutOwnership(args);
          await publishWorktreeMarker(
            ownershipPathForCompletion(args.completionPath),
            JSON.stringify(ownership),
          );
          emitStep({
            onProgress: args.onProgress,
            key: "git-worktree-completed",
            text: `Created CoW worktree (${instance.backendKind})`,
            status: "completed",
            startedAt: worktreeStartedAt,
            metadata: { durationMs: Date.now() - worktreeStartedAt },
          });
          throwIfProvisionAborted(args.signal);
          await finishWorktreeSetup(args);

          return { path: args.targetPath, cowWorkspace };
        }

        emitOutput(
          args.onProgress,
          "worktree-cow-image",
          "No sealed copy-on-write base image exists yet; using conventional worktree.",
        );
      }
    }

    const result = await runGitWithWorktreeMetadataLock(gitArgs, {
      cwd: args.sourcePath,
      ...(args.signal !== undefined ? { signal: args.signal } : {}),
    });

    ownership = await captureCheckoutOwnership(args);
    await publishWorktreeMarker(
      ownershipPathForCompletion(args.completionPath),
      JSON.stringify(ownership),
    );
    emitGitOutput(args.onProgress, "git-worktree", result);
    emitStep({
      onProgress: args.onProgress,
      key: "git-worktree-completed",
      text: "Created worktree",
      status: "completed",
      startedAt: worktreeStartedAt,
      metadata: { durationMs: Date.now() - worktreeStartedAt },
    });

    if (args.shareStorage) {
      try {
        await args.shareStorage();
      } catch (error) {
        throwIfProvisionAborted(args.signal);
        emitOutput(
          args.onProgress,
          "worktree-storage-sharing",
          `Storage sharing failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    throwIfProvisionAborted(args.signal);
    await finishWorktreeSetup(args);

    return { path: args.targetPath };
  } catch (error) {
    if (!ownership) {
      emitStep({
        onProgress: args.onProgress,
        key: "git-worktree-failed",
        text: "Worktree setup failed",
        status: "failed",
        startedAt: worktreeStartedAt,
        metadata: { durationMs: Date.now() - worktreeStartedAt },
      });
    }

    if (ownership) {
      const expected = ownership;
      const signal = AbortSignal.timeout(CREATE_CLEANUP_TIMEOUT_MS);

      try {
        await removeWorktree({
          path: args.targetPath,
          completionPath: args.completionPath,
          stopWorkspaceProcesses: false,
          cowEngine: args.cowEngine,
          signal,
          verifyIdentity: (targetPath) =>
            verifyCheckoutOwnership(targetPath, expected, signal),
        });
      } catch (cleanupError) {
        emitOutput(
          args.onProgress,
          "worktree-cleanup",
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError),
        );
      }
    }

    throw error;
  }
}

async function removeDirectoryIfEmpty(pathToRemove: string): Promise<void> {
  try {
    await fs.rmdir(pathToRemove);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      ["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)
    ) {
      return;
    }

    throw error;
  }
}

async function assertNoWorktreeLocalState(
  workspacePath: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const options = { cwd: workspacePath, ...signalOptions(signal) };

  const localRefs = await runGit(
    ["for-each-ref", "--format=%(refname)", ...WORKTREE_PRIVATE_REF_NAMESPACES],
    options,
  );

  if (localRefs.stdout.trim()) {
    throw new WorkspaceError(
      "worktree_local_refs",
      `Cannot remove ${workspacePath}: preserve or delete its worktree-local Git refs first.`,
    );
  }

  const gitDir = await runGit(["rev-parse", "--absolute-git-dir"], options);
  const directory = gitDir.stdout.trim();
  const entries = new Set(await fs.readdir(directory));

  const operation = WORKTREE_OPERATION_MARKERS.find((entry) =>
    entries.has(entry),
  );

  if (operation) {
    throw new WorkspaceError(
      "worktree_git_operation",
      `Cannot remove ${workspacePath}: finish or abort the Git operation (${operation}) first.`,
    );
  }

  const unreported = await findUnreportedChanges(
    workspacePath,
    async (args) =>
      (
        await runGit(args, {
          ...options,
          maxOutputBytes: WORKTREE_INDEX_LISTING_MAX_BYTES,
        })
      ).stdout,
    () => throwIfProvisionAborted(signal),
  );

  if (unreported.submodules.length > 0) {
    throw new WorkspaceError(
      "worktree_submodule_files",
      `Cannot remove ${workspacePath}: preserve the files inside the uninitialized submodule folder ${describeFiles(unreported.submodules)} first.`,
    );
  }

  if (unreported.hidden.length > 0) {
    throw new WorkspaceError(
      "worktree_hidden_changes",
      `Cannot remove ${workspacePath}: preserve the changes Git status hides in ${describeFiles(unreported.hidden)} (assume-unchanged or skip-worktree) first.`,
    );
  }

  return directory;
}

function describeFiles(files: readonly string[]): string {
  return files.length > 1
    ? `${files[0]} and ${files.length - 1} more`
    : (files[0] ?? "");
}

async function removeWorktreeMarkers(completionPath: string): Promise<void> {
  await Promise.all([
    fs.rm(completionPath, { force: true }),
    fs.rm(ownershipPathForCompletion(completionPath), { force: true }),
  ]);
}

export async function removeWorktree(args: RemoveWorktreeArgs): Promise<void> {
  throwIfProvisionAborted(args.signal);
  let workspacePath = path.resolve(args.path);
  const parentPath = path.dirname(workspacePath);

  const cowInstance = args.cowEngine
    ? await args.cowEngine.findInstanceByWorktreePath(workspacePath)
    : null;

  const cowMeta =
    cowInstance === null
      ? await readInstanceMountMetadataForWorktree(workspacePath)
      : null;

  if (cowInstance || cowMeta) {
    const engine =
      cowInstance && args.cowEngine
        ? args.cowEngine
        : new CowWorkspaceEngine({
            cowRoot: cowMeta!.cowRoot,
          });

    const targetId = cowInstance?.instanceId ?? cowMeta!.instanceId;
    await args.verifyIdentity?.(workspacePath).catch((error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return;
      }

      throw error;
    });

    await engine.retireWorkspace({
      targetOrId: targetId,
      force: false,
      stopWorkspaceProcesses:
        args.stopWorkspaceProcesses !== false
          ? async () => {
              await experimental_killProcessesWithCwdUnder({
                directories: [workspacePath],
              });
            }
          : undefined,
      signal: args.signal,
    });

    if (args.completionPath) await removeWorktreeMarkers(args.completionPath);
    await removeDirectoryIfEmpty(parentPath);

    return;
  }

  try {
    const entry = await fs.lstat(workspacePath);

    if (!entry.isDirectory())
      throw new WorkspaceError(
        "worktree_identity",
        `Cannot remove ${workspacePath}: its physical directory identity is unconfirmed.`,
      );
    workspacePath = await fs.realpath(workspacePath);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;

    if (args.completionPath) await removeWorktreeMarkers(args.completionPath);
    await removeDirectoryIfEmpty(parentPath);

    return;
  }

  const commonDirResult = await runGit(["rev-parse", "--git-common-dir"], {
    cwd: workspacePath,
    ...(args.signal !== undefined ? { signal: args.signal } : {}),
  });

  if (commonDirResult.exitCode === 0) {
    const commonDir = await fs.realpath(
      path.resolve(workspacePath, commonDirResult.stdout.trim()),
    );

    if (
      commonDir === workspacePath ||
      commonDir.startsWith(`${workspacePath}${path.sep}`)
    )
      throw new WorkspaceError(
        "worktree_source_preservation",
        `Cannot remove ${workspacePath}: the surviving Git store is inside it.`,
      );

    const removal = await tryWithCheckoutMutationLock(
      workspacePath,
      () =>
        withWorktreeMetadataLock(
          commonDir,
          async () => {
            const inspect = async (allowSetupOutputs = true) => {
              await args.verifyIdentity?.(workspacePath);

              const gitDir = await assertNoWorktreeLocalState(
                workspacePath,
                args.signal,
              );

              const options = {
                cwd: workspacePath,
                ...signalOptions(args.signal),
              };

              const status = await runGit(
                [
                  "status",
                  "--porcelain=v1",
                  "--untracked-files=all",
                  "--ignored=matching",
                  "-z",
                ],
                options,
              );

              const cleanup =
                allowSetupOutputs && status.stdout
                  ? await setupOutputCleanup(
                      workspacePath,
                      gitDir,
                      status.stdout,
                      args.signal,
                    )
                  : null;

              if (status.stdout && cleanup === null)
                throw new WorkspaceError(
                  "worktree_unpreserved_files",
                  `Cannot remove ${workspacePath}: preserve changed, untracked and ignored files first.`,
                );
              const head = await runGit(["rev-parse", "HEAD"], options);

              const references = await runGit(
                [
                  "for-each-ref",
                  "--contains",
                  head.stdout.trim(),
                  "--format=%(refname)",
                  "refs/heads/",
                  "refs/tags/",
                  "refs/remotes/",
                ],
                options,
              );

              if (!references.stdout.trim())
                throw new WorkspaceError(
                  "worktree_source_preservation",
                  `Cannot remove ${workspacePath}: retain its tip in a named branch or tag first.`,
                );

              const entries = await listGitWorktrees({
                sourcePath: workspacePath,
                ...signalOptions(args.signal),
              });

              const entry = findWorktreeEntry(entries, workspacePath);

              if (!entry || entry.locked || entry.prunable)
                throw new WorkspaceError(
                  "worktree_identity",
                  `Cannot remove ${workspacePath}: its unlocked Git registration is unconfirmed.`,
                );

              return cleanup;
            };

            await inspect();

            if (args.stopWorkspaceProcesses !== false)
              await experimental_killProcessesWithCwdUnder({
                directories: [workspacePath],
              });
            else {
              const consumers = await experimental_inspectDirectoryProcesses(
                workspacePath,
                args.signal,
              );

              if (consumers.kind !== "idle")
                throw new WorkspaceError(
                  "worktree_consumer",
                  `Cannot remove ${workspacePath}: ${consumers.message}`,
                );
            }

            throwIfProvisionAborted(args.signal);
            const cleanup = await inspect();

            if (cleanup) {
              await cleanup();
              await inspect(false);
            }

            try {
              return await runGit(
                ["--git-dir", commonDir, "worktree", "remove", workspacePath],
                {
                  cwd: path.dirname(workspacePath),
                  ...(args.signal !== undefined ? { signal: args.signal } : {}),
                },
              );
            } catch (error) {
              if (
                !(error instanceof WorkspaceError) ||
                error.code !== "git_command_failed" ||
                !/permission denied|operation not permitted|eacces|eperm/i.test(
                  error.message,
                )
              )
                throw error;
              await removeTree(workspacePath);

              return runGit(["--git-dir", commonDir, "worktree", "prune"], {
                cwd: commonDir,
                ...(args.signal !== undefined ? { signal: args.signal } : {}),
              });
            }
          },
          args.signal,
        ),
      args.signal,
      signalOptions(args.signal),
    );

    if (removal === null) {
      throw new WorkspaceError(
        "worktree_git_unavailable",
        `Cannot inspect Git state for ${workspacePath}; refusing removal.`,
      );
    }
  }

  throwIfProvisionAborted(args.signal);

  const remaining = await fs.lstat(workspacePath).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });

  if (remaining)
    throw new WorkspaceError(
      "worktree_remove_failed",
      `Git did not remove ${workspacePath}; its contents were preserved.`,
    );

  const entries = await listGitWorktrees({
    sourcePath: path.resolve(workspacePath, commonDirResult.stdout.trim()),
    ...signalOptions(args.signal),
  });

  if (findWorktreeEntry(entries, workspacePath))
    throw new WorkspaceError(
      "worktree_remove_failed",
      `Git still registers ${workspacePath}; inspect its metadata.`,
    );

  if (args.completionPath) await removeWorktreeMarkers(args.completionPath);
  await removeDirectoryIfEmpty(parentPath);
}

export async function listGitWorktrees(args: {
  sourcePath: string;
  signal?: AbortSignal;
}): Promise<GitWorktreeEntry[]> {
  return listHostGitWorktrees(args.sourcePath, signalOptions(args.signal));
}

export async function listAdoptableWorktrees(args: {
  sourcePath: string;
  managedRoot: string;
  signal?: AbortSignal;
}): Promise<GitWorktreeEntry[]> {
  const entries = await listGitWorktrees(args);

  return selectAdoptableWorktrees({
    entries,
    managedRoot: await realpathOrResolved(args.managedRoot),
  });
}

export async function resolveAdoptableWorktree(args: {
  sourcePath: string;
  path: string;
  managedRoot: string;
  signal?: AbortSignal;
}): Promise<
  | { status: "resolved"; path: string; branch: string | null }
  | { status: "failed"; message: string }
> {
  const adoptable = await listAdoptableWorktrees(args);

  const entry = findWorktreeEntry(
    adoptable,
    await realpathOrResolved(args.path),
  );

  if (entry === null) {
    return {
      status: "failed",
      message: `${args.path} is not a worktree of this repository that Omnyo can adopt.`,
    };
  }

  if (entry.prunable) {
    return {
      status: "failed",
      message: `${args.path} is a prunable worktree; run \`git worktree prune\` or repair it first.`,
    };
  }

  return { status: "resolved", path: entry.path, branch: entry.branch };
}
