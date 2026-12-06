import { spawn } from "node:child_process";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { experimental_killProcessesWithCwdUnder } from "@omnyo/plugin-sdk/host";
import { z } from "zod";

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/u);

const statusRollupItemSchema = z.object({
  conclusion: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  context: z.string().nullable().optional(),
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
      (/(?:^|\/)\.env(?:\.|$)/u.test(name) && !name.endsWith(".example")) ||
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

export function githubRepoFromRemote(remote: string): string | null {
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

export function childEnvironment(platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GCM_INTERACTIVE: "never",
    GH_HOST: "github.com",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
  };

  for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL", "SystemRoot", "PATHEXT"]) {
    if (process.env[key]) result[key] = process.env[key];
  }

  if (platform === "darwin") {
    const entries = (result.PATH ?? "").split(":").filter(Boolean);

    for (const dir of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      if (!entries.includes(dir)) entries.push(dir);
    }

    result.PATH = entries.join(":");
  }

  return result;
}

type CommandExecution = {
  exitCode: number | null;
  output: string;
};

export async function execute(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  environment?: NodeJS.ProcessEnv,
): Promise<CommandExecution> {
  signal?.throwIfAborted();

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: environment ?? childEnvironment(),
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

export function safeGitArgs(args: string[]): string[] {
  return [
    "--no-pager",
    "-c",
    "log.showSignature=false",
    "-c",
    "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.sshCommand=false",
    "-c",
    "credential.helper=",
    "-c",
    "protocol.file.allow=never",
    "-c",
    "protocol.ext.allow=never",
    "-c",
    "commit.gpgSign=false",
    "-c",
    "tag.gpgSign=false",
    ...args,
  ];
}

async function runGit(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const result = await execute("git", safeGitArgs(args), cwd, 60_000, signal);

  if (result.exitCode !== 0) {
    const detail = result.output.trim().slice(0, 300);
    throw new Error(`Git ${args[0] ?? "operation"} failed${detail ? `: ${detail}` : ""}`);
  }

  return result.output.trim();
}

async function disabledFilterArgs(path: string, signal?: AbortSignal): Promise<string[]> {
  const filters = await execute(
    "git",
    safeGitArgs([
      "config",
      "--null",
      "--name-only",
      "--get-regexp",
      "^filter\\..*\\.(clean|smudge|process|required)$",
    ]),
    path,
    15_000,
    signal,
  );

  if (filters.exitCode !== 0 && filters.exitCode !== 1)
    throw new Error("Cannot inspect checkout filter configuration");

  const prefixes = new Set(
    filters.output
      .split("\0")
      .filter(Boolean)
      .map((key) => key.slice(0, key.lastIndexOf("."))),
  );

  return [...prefixes].flatMap((prefix) => [
    "-c",
    `${prefix}.process=`,
    "-c",
    `${prefix}.smudge=`,
    "-c",
    `${prefix}.clean=`,
    "-c",
    `${prefix}.required=false`,
  ]);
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
    safeGitArgs(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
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
      safeGitArgs([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${candidate}^{commit}`,
      ]),
      repoPath,
      15_000,
      signal,
    );

    if (probe.exitCode === 0) return candidate;
  }

  const head = await execute(
    "git",
    safeGitArgs(["symbolic-ref", "--quiet", "--short", "HEAD"]),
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
  expectedBaseSha?: string;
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
  let baseSha: string;

  if (input.expectedBaseSha) {
    baseSha = shaSchema.parse(input.expectedBaseSha);

    const available = await runGit(
      repoPath,
      ["rev-parse", "--verify", `${baseSha}^{commit}`],
      input.signal,
    );

    if (available !== baseSha)
      throw new Error("The authorized base commit is not available in this checkout");
  } else {
    const fetched = await execute(
      "git",
      safeGitArgs([
        "fetch",
        "--no-tags",
        "origin",
        `refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`,
      ]),
      repoPath,
      60_000,
      input.signal,
    );

    const refCandidate =
      fetched.exitCode === 0
        ? `refs/remotes/origin/${baseBranch}^{commit}`
        : `${baseBranch}^{commit}`;

    baseSha = shaSchema.parse(
      await runGit(repoPath, ["rev-parse", "--verify", refCandidate], input.signal),
    );
  }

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
    ["worktree", "add", "--no-checkout", "-b", input.branch, input.worktreePath, baseSha],
    input.signal,
  );

  const overrides = await disabledFilterArgs(input.worktreePath, input.signal);

  await runGit(input.worktreePath, [...overrides, "reset", "--hard", baseSha], input.signal);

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
  const { PersonalGitHubPublisher } = await import("./personal-publisher.js");

  return new PersonalGitHubPublisher().publish(input, await exportChange(input));
}

export function hasPositiveCheckRollup(
  checks: readonly z.infer<typeof statusRollupItemSchema>[],
): boolean {
  return (
    checks.length > 0 &&
    checks.every(
      (check) =>
        (check.state ?? "").toUpperCase() === "SUCCESS" ||
        ((check.status ?? "").toUpperCase() === "COMPLETED" &&
          (check.conclusion ?? "").toUpperCase() === "SUCCESS"),
    )
  );
}

export async function exportChange(input: {
  path: string;
  repository: string;
  baseSha: string;
  head: string;
  branch: string;
  allowWorkflowEdits: boolean;
  signal?: AbortSignal;
}): Promise<{ patch: string; subject: string; timestamp: string; commitObject: string }> {
  shaSchema.parse(input.baseSha);
  shaSchema.parse(input.head);

  const remote = githubRepoFromRemote(
    await runGit(input.path, ["remote", "get-url", "origin"], input.signal),
  );

  if (
    remote?.toLowerCase() !== input.repository.toLowerCase() ||
    (await runGit(input.path, ["rev-parse", "HEAD"], input.signal)) !== input.head ||
    (await runGit(input.path, ["branch", "--show-current"], input.signal)) !== input.branch
  ) {
    throw new Error("Source change no longer matches the reviewed repository and head");
  }

  await runGit(
    input.path,
    ["merge-base", "--is-ancestor", input.baseSha, input.head],
    input.signal,
  );

  const files = (
    await runGit(
      input.path,
      ["diff", "--no-ext-diff", "--no-textconv", "--name-only", input.baseSha, input.head],
      input.signal,
    )
  )
    .split("\n")
    .filter(Boolean);

  if (!files.length) throw new Error("No committed changes found for pull request");
  assertSafeChangedFiles(files);
  assertWorkflowPolicy(files, input.allowWorkflowEdits);

  const patch = await runGit(
    input.path,
    ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", input.baseSha, input.head],
    input.signal,
  );

  assertSafeDiffContent(patch);

  const commit = await execute(
    "git",
    safeGitArgs(["cat-file", "commit", input.head]),
    input.path,
    15_000,
    input.signal,
  );

  if (commit.exitCode !== 0 || Buffer.byteLength(commit.output) > 128 * 1024)
    throw new Error("Cannot export the reviewed commit object");
  assertSafeDiffContent(commit.output);

  return {
    patch,
    commitObject: commit.output,
    subject: await runGit(input.path, ["log", "-1", "--format=%s", input.head], input.signal),
    timestamp: await runGit(input.path, ["log", "-1", "--format=%cI", input.head], input.signal),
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
  const { PersonalGitHubPublisher } = await import("./personal-publisher.js");

  return new PersonalGitHubPublisher().merge(input);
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
      await runGit(
        input.path,
        [
          ...(await disabledFilterArgs(input.path, input.signal)),
          "status",
          "--porcelain",
          "--untracked-files=all",
        ],
        input.signal,
      )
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
  await execute("git", safeGitArgs(["worktree", "prune"]), input.sourcePath, 30_000, input.signal);

  if (input.forceDiscard && input.branch.startsWith("github/auto-")) {
    await execute(
      "git",
      safeGitArgs(["branch", "-D", input.branch]),
      input.sourcePath,
      30_000,
      input.signal,
    );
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
