import type {
  ProvisioningTranscriptEntry,
  WorkspaceStatus,
} from "@omnyo/domain";
import { pathExists } from "@omnyo/process-utils";
import type {
  CommitOptions,
  CommitResult,
  DiffOptions,
  DiffResult,
  DiffFilesArgs,
  DiffFilesResult,
  DiffPatchArgs,
  DiffPatchEntry,
  PullRequestActionOptions,
  StatusOptions,
} from "./workspace.js";
import { Workspace } from "./workspace.js";
import type {
  GitHostCliOptions,
  GitHostPullRequestLookup,
} from "./git-host.js";
import { detectGitRepo, detectLinkedWorktree, WorkspaceError } from "./git.js";

type ProvisionProgressCallback = (entry: ProvisioningTranscriptEntry) => void;

function createProvisionCancelledError(cause?: unknown): WorkspaceError {
  return new WorkspaceError(
    "provision_cancelled",
    "Workspace provisioning was cancelled",
    { cause },
  );
}

export function throwIfProvisionAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw createProvisionCancelledError(signal.reason);
  }
}

export interface ProvisionWorkspaceArgs {
  path: string;
  onProgress?: ProvisionProgressCallback;
  shellPath?: string;
  signal?: AbortSignal;
}

export interface HostWorkspace {
  readonly path: string;
  readonly isGitRepo: boolean;
  readonly isWorktree: boolean;

  getDefaultBranch(): Promise<string | null>;
  getCurrentBranch(): Promise<string | null>;
  getHeadSha(): Promise<string | null>;
  getLocalStateFingerprint(): Promise<string>;
  getSharedGitRefsFingerprint(): Promise<string>;
  getAdditionalWorkspaceWriteRoots(): Promise<string[]>;
  getStatus(options?: StatusOptions): Promise<WorkspaceStatus>;
  getDiff(options?: DiffOptions): Promise<DiffResult>;
  diffFiles(args: DiffFilesArgs): Promise<DiffFilesResult>;
  diffPatch(args: DiffPatchArgs): Promise<DiffPatchEntry[]>;
  getPullRequest(
    options?: GitHostCliOptions,
  ): Promise<GitHostPullRequestLookup>;
  runPullRequestAction(
    action: PullRequestActionOptions,
    options?: GitHostCliOptions,
  ): Promise<void>;

  commit(options: CommitOptions): Promise<CommitResult>;
}

export interface ProvisionedWorkspaceSnapshot {
  path: string;
  isGitRepo: boolean;
  isWorktree: boolean;
  additionalWorkspaceWriteRoots: string[];
}

export function createProvisionedWorkspace(
  snapshot: ProvisionedWorkspaceSnapshot,
  options: Pick<ProvisionWorkspaceArgs, "shellPath">,
): HostWorkspace {
  return new Workspace(snapshot.path, { ...snapshot, ...options });
}

export async function provisionWorkspace(
  opts: ProvisionWorkspaceArgs,
): Promise<HostWorkspace> {
  throwIfProvisionAborted(opts.signal);

  if (!(await pathExists(opts.path))) {
    throw new WorkspaceError(
      "path_not_found",
      `Unmanaged workspace path does not exist: ${opts.path}`,
    );
  }

  const shellOption =
    opts.shellPath !== undefined ? { shellPath: opts.shellPath } : {};

  const isGitRepo = await detectGitRepo(opts.path, shellOption);

  const isWorktree = isGitRepo
    ? await detectLinkedWorktree(opts.path, shellOption)
    : false;

  return new Workspace(opts.path, {
    isGitRepo,
    isWorktree,
    shellPath: opts.shellPath,
  });
}
