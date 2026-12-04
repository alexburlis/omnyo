import { spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { experimental_killProcessesWithCwdUnder } from "@omnyo/plugin-sdk/host";
import { z } from "zod";

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/u);

const pullRequestsSchema = z.array(
  z.object({
    number: z.number(),
    url: z.url(),
    headRefName: z.string(),
    baseRefName: z.string(),
    headRefOid: shaSchema,
    isDraft: z.boolean(),
    body: z.string(),
    state: z.string(),
  }),
);

const statusRollupItemSchema = z.object({
  conclusion: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  context: z.string().nullable().optional(),
});

const mergePullSchema = z.object({
  number: z.number().int(),
  url: z.url(),
  headRefOid: shaSchema,
  headRefName: z.string(),
  baseRefName: z.string(),
  body: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  mergeCommit: z.object({ oid: shaSchema }).nullable(),
  createdAt: z.string(),
  statusCheckRollup: z.array(statusRollupItemSchema).default([]),
});

export function runMarker(runId: string): string {
  return `<!-- omnyo-github-auto-run:${runId} -->`;
}

export function hasRunMarker(body: string, runId: string): boolean {
  return body.split(/\r?\n/u).some((line) => line.trim() === runMarker(runId));
}

export function streamMarker(streamKey: string): string {
  return `<!-- omnyo-github-auto-stream:${streamKey} -->`;
}

export function hasStreamMarker(body: string, streamKey: string): boolean {
  return body.split(/\r?\n/u).some((line) => line.trim() === streamMarker(streamKey));
}

export const LARGE_DIFF_FILE_LIMIT = 25;

export type LargeDiffGuardResult = {
  draft: boolean;
  body: string;
  largeDiff: boolean;
};

export function applyLargeDiffGuard(
  files: readonly string[],
  draft: boolean,
  body: string,
  maxNonDraftFiles = LARGE_DIFF_FILE_LIMIT,
): LargeDiffGuardResult {
  if (files.length <= maxNonDraftFiles) {
    return { draft, body, largeDiff: false };
  }

  const guardedBody = body.includes("Large Diff Notice:")
    ? body
    : `> **Large Diff Notice:** This PR modifies ${files.length} files. Review scope carefully before marking ready or merging.\n\n${body}`;

  return { draft: true, body: guardedBody, largeDiff: true };
}

export function resolvePrTitle(
  fallbackTitle: string,
  commitSubject: string,
  isCiConfigDefect: boolean,
): string {
  const subject = commitSubject.trim();

  if (subject && /^fix(?:\(ci\))?:\s+(?:\[CI Config\]\s+)?.* failed on /iu.test(fallbackTitle)) {
    if (isCiConfigDefect) {
      const cleaned = subject
        .replace(/^(?:fix(?:\([^)]+\))?:\s*)?(?:\[CI Config\]\s*)?/iu, "")
        .trim();

      return `fix(ci): [CI Config] ${cleaned || subject}`.slice(0, 190);
    }

    if (/^[a-z]+(?:\([^)]+\))?:\s+/u.test(subject)) {
      return subject.slice(0, 190);
    }

    return `fix: ${subject}`.slice(0, 190);
  }

  return fallbackTitle.slice(0, 190);
}

export function assertSafeChangedFiles(files: readonly string[]): void {
  for (const name of files) {
    if (
      (/^\.env(?:\.|$)/u.test(name) && !name.endsWith(".example")) ||
      /(?:^|\/)(?:id_rsa|id_ed25519)$|\.(?:p12|pfx|key)$/u.test(name)
    ) {
      throw new Error("Sensitive file cannot be included in an automatic PR");
    }
  }
}

export function assertWorkflowPolicy(files: readonly string[], allowWorkflowEdits: boolean): void {
  if (allowWorkflowEdits) return;

  const workflowFile = files.find((name) => name.toLowerCase().startsWith(".github/workflows/"));

  if (workflowFile) {
    throw new Error(
      `Code-fix PR cannot modify ${workflowFile}; put CI suggestions in ciSuggestions instead`,
    );
  }
}

export function assertSafeDiffContent(content: string): void {
  if (
    /\bBearer\s+[A-Za-z0-9._~-]{12,}|\b(?:sk|ghp|gho|ghs)[_-][A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(
      content,
    )
  ) {
    throw new Error("Potential credential material in the proposed change");
  }
}

function githubRepoFromRemote(remote: string): string | null {
  const ssh = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/u.exec(remote);

  if (ssh?.[1]) return ssh[1];

  try {
    const url = new URL(remote);

    if (
      url.protocol !== "https:" ||
      url.hostname !== "github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    return url.pathname.replace(/^\//u, "").replace(/\.git$/u, "");
  } catch {
    return null;
  }
}

function childEnvironment(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GCM_INTERACTIVE: "never",
    GH_HOST: "github.com",
  };

  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "SSH_AUTH_SOCK",
    "SystemRoot",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PATHEXT",
  ]) {
    if (process.env[key]) result[key] = process.env[key];
  }

  return result;
}

type CommandExecution = {
  exitCode: number | null;
  output: string;
};

async function execute(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CommandExecution> {
  signal?.throwIfAborted();

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: childEnvironment(),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let bytes = 0;
    let settled = false;
    let failedReason: string | null = null;

    const killChild = (sig: NodeJS.Signals) => {
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {}
    };

    const abortRun = (reason: string) => {
      if (settled) return;
      failedReason = reason;
      clearTimeout(timer);
      killChild("SIGTERM");
      const grace = setTimeout(() => killChild("SIGKILL"), 1500);
      grace.unref();
    };

    const timer = setTimeout(() => abortRun("Local operation timed out"), timeoutMs);

    const onAbort = () => abortRun("Local operation cancelled");

    const collect = (chunk: Buffer) => {
      bytes += chunk.byteLength;

      if (bytes > 4 * 1024 * 1024) {
        abortRun("Local operation exceeded output limit");

        return;
      }

      output += chunk.toString("utf8");
    };

    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    signal?.addEventListener("abort", onAbort, { once: true });

    if (signal?.aborted) onAbort();

    child.on("error", () => {
      failedReason = `Required executable is unavailable: ${command}`;
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);

      if (settled) return;
      settled = true;

      if (failedReason) {
        reject(new Error(failedReason));

        return;
      }

      resolvePromise({ exitCode: code, output });
    });
  });
}

async function runGit(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const result = await execute("git", args, cwd, 60_000, signal);

  if (result.exitCode !== 0) {
    const detail = result.output.trim().slice(0, 300);
    throw new Error(`Git ${args[0] ?? "operation"} failed${detail ? `: ${detail}` : ""}`);
  }

  return result.output.trim();
}

async function resolveDefaultBaseBranch(
  repoPath: string,
  requested: string,
  signal?: AbortSignal,
): Promise<string> {
  const trimmed = requested.trim();

  if (trimmed) return trimmed;

  const sym = await execute(
    "git",
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    repoPath,
    15_000,
    signal,
  );

  if (sym.exitCode === 0 && sym.output.trim().startsWith("origin/")) {
    return sym.output.trim().slice("origin/".length);
  }

  for (const candidate of ["main", "master"]) {
    const probe = await execute(
      "git",
      ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${candidate}^{commit}`],
      repoPath,
      15_000,
      signal,
    );

    if (probe.exitCode === 0) return candidate;
  }

  const head = await execute(
    "git",
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    repoPath,
    15_000,
    signal,
  );

  if (head.exitCode === 0 && head.output.trim()) return head.output.trim();

  return "main";
}

export async function prepareWorktree(input: {
  sourcePath: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  expectedRepository: string;
  signal?: AbortSignal;
}): Promise<{ path: string; branch: string; baseBranch: string; baseSha: string }> {
  const repoPath = await realpath(input.sourcePath);

  const top = await realpath(
    await runGit(repoPath, ["rev-parse", "--show-toplevel"], input.signal),
  );

  if (top !== repoPath) throw new Error("Choose the exact repository root");

  await runGit(repoPath, ["check-ref-format", "--branch", input.branch], input.signal);

  const remote = githubRepoFromRemote(
    await runGit(repoPath, ["remote", "get-url", "origin"], input.signal),
  );

  if (!remote || remote.toLowerCase() !== input.expectedRepository.toLowerCase()) {
    throw new Error("Repository origin remote does not match the target GitHub repository");
  }

  const baseBranch = await resolveDefaultBaseBranch(repoPath, input.baseBranch, input.signal);

  const fetched = await execute(
    "git",
    ["fetch", "--no-tags", "origin", `refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`],
    repoPath,
    60_000,
    input.signal,
  );

  const refCandidate =
    fetched.exitCode === 0
      ? `refs/remotes/origin/${baseBranch}^{commit}`
      : `${baseBranch}^{commit}`;

  const baseSha = shaSchema.parse(
    await runGit(repoPath, ["rev-parse", "--verify", refCandidate], input.signal),
  );

  const exists = await lstat(input.worktreePath).then(
    () => true,
    () => false,
  );

  if (exists) {
    throw new Error("Worktree destination already exists before preparation");
  }

  await mkdir(dirname(input.worktreePath), { recursive: true });
  await runGit(
    repoPath,
    ["worktree", "add", "-b", input.branch, input.worktreePath, baseSha],
    input.signal,
  );

  return {
    path: await realpath(input.worktreePath),
    branch: input.branch,
    baseBranch,
    baseSha,
  };
}

export async function publishPr(input: {
  path: string;
  repository: string;
  baseSha: string;
  head: string;
  branch: string;
  baseBranch: string;
  runId: string;
  title: string;
  body: string;
  draft: boolean;
  allowWorkflowEdits: boolean;
  signal?: AbortSignal;
}): Promise<{
  url: string;
  number: number;
  head: string;
  branch: string;
  baseBranch: string;
  draft: boolean;
}> {
  shaSchema.parse(input.baseSha);
  shaSchema.parse(input.head);

  const remote = githubRepoFromRemote(
    await runGit(input.path, ["remote", "get-url", "origin"], input.signal),
  );

  if (!remote || remote.toLowerCase() !== input.repository.toLowerCase()) {
    throw new Error("Publication repository does not match origin remote");
  }

  if (
    (await runGit(input.path, ["rev-parse", "HEAD"], input.signal)) !== input.head ||
    (await runGit(input.path, ["branch", "--show-current"], input.signal)) !== input.branch ||
    (await runGit(input.path, ["status", "--porcelain", "--untracked-files=all"], input.signal))
  ) {
    throw new Error("Worktree state changed or has uncommitted files before PR publication");
  }

  if (
    !input.branch.startsWith("github/auto-") ||
    input.branch === input.baseBranch ||
    !hasRunMarker(input.body, input.runId)
  ) {
    throw new Error("Publication branch or run marker is invalid");
  }

  await runGit(
    input.path,
    ["merge-base", "--is-ancestor", input.baseSha, input.head],
    input.signal,
  );

  const files = (
    await runGit(input.path, ["diff", "--name-only", input.baseSha, input.head], input.signal)
  )
    .split("\n")
    .filter(Boolean);

  if (!files.length) throw new Error("No committed changes found for pull request");

  assertSafeChangedFiles(files);
  assertWorkflowPolicy(files, input.allowWorkflowEdits);

  const diff = await runGit(
    input.path,
    ["diff", "--no-ext-diff", "--no-color", input.baseSha, input.head],
    input.signal,
  );

  assertSafeDiffContent(diff);
  assertSafeDiffContent(input.body);

  const guarded = applyLargeDiffGuard(files, input.draft, input.body);
  let commitSubject = "";

  try {
    commitSubject = (
      await runGit(input.path, ["log", "-1", "--format=%s", input.head], input.signal)
    ).trim();
  } catch {
    // Fall back to supplied title if git log lookup fails
  }

  const effectiveTitle = resolvePrTitle(
    input.title,
    commitSubject,
    input.allowWorkflowEdits && input.title.includes("[CI Config]"),
  );

  const readPulls = async () => {
    const result = await execute(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        input.repository,
        "--head",
        input.branch,
        "--state",
        "all",
        "--json",
        "number,url,headRefName,baseRefName,headRefOid,isDraft,body,state",
      ],
      input.path,
      60_000,
      input.signal,
    );

    if (result.exitCode !== 0) throw new Error("Cannot inspect existing pull requests");

    return pullRequestsSchema.parse(JSON.parse(result.output));
  };

  const existing = await readPulls();

  if (existing.some((item) => !hasRunMarker(item.body, input.runId))) {
    throw new Error("A different owner already has a pull request for this branch");
  }

  if (existing.some((item) => item.state !== "OPEN")) {
    throw new Error("The existing pull request was closed; owner action is required");
  }

  await runGit(
    input.path,
    ["push", "origin", `${input.head}:refs/heads/${input.branch}`],
    input.signal,
  );

  const remoteHead = (
    await runGit(
      input.path,
      ["ls-remote", "--heads", "origin", `refs/heads/${input.branch}`],
      input.signal,
    )
  ).split(/\s/u)[0];

  if (remoteHead !== input.head) {
    throw new Error("The remote fix ref did not match the verified commit");
  }

  if (!existing.length) {
    const scratch = await mkdtemp(join(tmpdir(), "omnyo-github-pr-"));

    try {
      const bodyFile = join(scratch, "body.md");
      await writeFile(bodyFile, guarded.body, { mode: 0o600 });

      const createArgs = [
        "pr",
        "create",
        "--repo",
        input.repository,
        "--head",
        input.branch,
        "--base",
        input.baseBranch,
        "--title",
        effectiveTitle.slice(0, 200),
        "--body-file",
        bodyFile,
      ];

      if (guarded.draft) createArgs.push("--draft");

      const created = await execute("gh", createArgs, input.path, 60_000, input.signal);

      if (created.exitCode !== 0) {
        const recovered = await readPulls();

        if (!recovered.length) {
          throw new Error(
            guarded.draft
              ? "Fix branch pushed; draft PR creation needs a retry"
              : "Fix branch pushed; PR creation needs a retry",
          );
        }
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  const pulls = await readPulls();
  const pr = pulls.find((item) => hasRunMarker(item.body, input.runId));

  if (
    !pr ||
    pr.headRefOid !== input.head ||
    pr.headRefName !== input.branch ||
    pr.baseRefName !== input.baseBranch ||
    pr.isDraft !== guarded.draft ||
    pr.state !== "OPEN"
  ) {
    throw new Error("Pull request readback did not match the verified target");
  }

  return {
    url: pr.url,
    number: pr.number,
    head: input.head,
    branch: input.branch,
    baseBranch: input.baseBranch,
    draft: guarded.draft,
  };
}

export async function mergePr(input: {
  runId: string;
  path: string;
  repository: string;
  prNumber: number;
  head: string;
  branch: string;
  baseBranch: string;
  mergeMethod: "squash" | "merge" | "rebase";
  signal?: AbortSignal;
}): Promise<{
  status: "merged" | "pending" | "checks-failed" | "blocked";
  head: string;
  mergeCommit: string | null;
  prUrl: string;
  reason: string | null;
}> {
  const remote = githubRepoFromRemote(
    await runGit(input.path, ["remote", "get-url", "origin"], input.signal),
  );

  if (!remote || remote.toLowerCase() !== input.repository.toLowerCase()) {
    throw new Error("Merge repository does not match configuration");
  }

  if (!input.branch.startsWith("github/auto-") || input.branch === input.baseBranch) {
    throw new Error("Invalid GitHub repair branch for auto-merge");
  }

  const read = async () => {
    const res = await execute(
      "gh",
      [
        "pr",
        "view",
        String(input.prNumber),
        "--repo",
        input.repository,
        "--json",
        "number,url,headRefOid,headRefName,baseRefName,body,state,isDraft,mergeCommit,createdAt,statusCheckRollup",
      ],
      input.path,
      60_000,
      input.signal,
    );

    if (res.exitCode !== 0) throw new Error("Cannot inspect pull request for merge");

    return mergePullSchema.parse(JSON.parse(res.output));
  };

  let pull = await read();

  if (
    pull.number !== input.prNumber ||
    pull.headRefOid !== input.head ||
    pull.headRefName !== input.branch ||
    pull.baseRefName !== input.baseBranch ||
    !hasRunMarker(pull.body, input.runId)
  ) {
    throw new Error("Pull request identity does not match the owned auto-solve repair");
  }

  if (pull.state === "MERGED") {
    if (!pull.mergeCommit) throw new Error("Merged pull request has no merge commit");

    return {
      status: "merged",
      head: input.head,
      mergeCommit: pull.mergeCommit.oid,
      prUrl: pull.url,
      reason: null,
    };
  }

  if (pull.state === "CLOSED") {
    return {
      status: "blocked",
      head: input.head,
      mergeCommit: null,
      prUrl: pull.url,
      reason: "Pull request was closed externally",
    };
  }

  if (pull.isDraft) {
    const ready = await execute(
      "gh",
      ["pr", "ready", String(input.prNumber), "--repo", input.repository],
      input.path,
      60_000,
      input.signal,
    );

    if (ready.exitCode !== 0) throw new Error("Could not mark draft pull request ready for review");
    pull = await read();
  }

  const failedCheck = pull.statusCheckRollup.find((item) => {
    const conclusion = (item.conclusion ?? "").toUpperCase();
    const state = (item.state ?? "").toUpperCase();

    return (
      ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
        conclusion,
      ) || ["FAILURE", "ERROR"].includes(state)
    );
  });

  if (failedCheck) {
    const label = failedCheck.name ?? failedCheck.context ?? "CI check";

    return {
      status: "checks-failed",
      head: input.head,
      mergeCommit: null,
      prUrl: pull.url,
      reason: `Pull request check failed: ${label}`,
    };
  }

  const pendingCheck = pull.statusCheckRollup.find((item) => {
    const status = (item.status ?? "").toUpperCase();
    const conclusion = (item.conclusion ?? "").toUpperCase();
    const state = (item.state ?? "").toUpperCase();

    return (
      ["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"].includes(status) ||
      state === "PENDING" ||
      (status === "" && conclusion === "" && state === "")
    );
  });

  const createdMs = Date.parse(pull.createdAt);

  if (
    pendingCheck ||
    (pull.statusCheckRollup.length === 0 &&
      Number.isFinite(createdMs) &&
      Date.now() - createdMs < 180_000)
  ) {
    return {
      status: "pending",
      head: input.head,
      mergeCommit: null,
      prUrl: pull.url,
      reason: "Waiting for CI checks to finish",
    };
  }

  const mergeRes = await execute(
    "gh",
    [
      "pr",
      "merge",
      String(input.prNumber),
      "--repo",
      input.repository,
      `--${input.mergeMethod}`,
      "--match-head-commit",
      input.head,
    ],
    input.path,
    60_000,
    input.signal,
  );

  pull = await read();

  if (pull.state === "MERGED") {
    if (!pull.mergeCommit) throw new Error("Merged pull request has no merge commit");

    return {
      status: "merged",
      head: input.head,
      mergeCommit: pull.mergeCommit.oid,
      prUrl: pull.url,
      reason: null,
    };
  }

  const detail = mergeRes.output.trim();

  if (/(?:pending|in progress|checks|review|not mergeable)/iu.test(detail)) {
    return {
      status: "pending",
      head: input.head,
      mergeCommit: null,
      prUrl: pull.url,
      reason: detail.slice(0, 400) || "Waiting for branch protection requirements",
    };
  }

  return {
    status: "blocked",
    head: input.head,
    mergeCommit: null,
    prUrl: pull.url,
    reason: detail.slice(0, 400) || "Pull request could not be merged",
  };
}

export async function cleanupWorktree(input: {
  sourcePath: string;
  path: string;
  branch: string;
  forceDiscard: boolean;
  signal?: AbortSignal;
}): Promise<{ removed: true; preservedSha: string | null }> {
  const exists = await lstat(input.path).then(
    () => true,
    () => false,
  );

  if (!exists) return { removed: true, preservedSha: null };

  const sourceCommon = await realpath(
    resolve(
      input.sourcePath,
      await runGit(input.sourcePath, ["rev-parse", "--git-common-dir"], input.signal),
    ),
  );

  const worktreeCommon = await realpath(
    resolve(input.path, await runGit(input.path, ["rev-parse", "--git-common-dir"], input.signal)),
  );

  if (
    sourceCommon !== worktreeCommon ||
    (await runGit(input.path, ["branch", "--show-current"], input.signal)) !== input.branch
  ) {
    throw new Error("Worktree ownership differs");
  }

  let preservedSha: string | null = null;

  if (!input.forceDiscard) {
    if (
      await runGit(input.path, ["status", "--porcelain", "--untracked-files=all"], input.signal)
    ) {
      throw new Error("Worktree contains uncommitted or untracked content");
    }

    const head = await runGit(input.path, ["rev-parse", "HEAD"], input.signal);

    const retained = await runGit(
      input.sourcePath,
      ["rev-parse", "--verify", `refs/heads/${input.branch}`],
      input.signal,
    );

    if (retained !== head) throw new Error("Unique source commit has not been preserved");
    preservedSha = head;
  }

  await experimental_killProcessesWithCwdUnder({ directories: [input.path] });
  await runGit(input.sourcePath, ["worktree", "remove", "--force", input.path], input.signal);
  await execute("git", ["worktree", "prune"], input.sourcePath, 30_000, input.signal);

  if (input.forceDiscard && input.branch.startsWith("github/auto-")) {
    await execute("git", ["branch", "-D", input.branch], input.sourcePath, 30_000, input.signal);
  }

  if (
    await lstat(input.path).then(
      () => true,
      () => false,
    )
  ) {
    throw new Error("Worktree cleanup was not confirmed");
  }

  return { removed: true, preservedSha };
}
