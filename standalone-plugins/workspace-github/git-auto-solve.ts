import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { constants } from "node:fs";
import { open, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { experimental_inspectDirectoryProcesses } from "@omnyo/plugin-sdk/host";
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

export function publicationPayload(
  input: {
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
    draft: boolean;
    allowWorkflowEdits: boolean;
  },
  files: string[],
  subject: string,
) {
  const { body, draft } = applyLargeDiffGuard(files, input.draft, input.body);

  return {
    head: input.branch,
    base: input.baseBranch,
    title: resolvePrTitle(input.title, subject, input.allowWorkflowEdits),
    body,
    draft,
  };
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
    GIT_NO_LAZY_FETCH: "1",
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
  stderr?: string;
};

export async function execute(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  environment?: NodeJS.ProcessEnv,
  streams: "combined" | "separate" = "combined",
): Promise<CommandExecution> {
  signal?.throwIfAborted();

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: environment ?? childEnvironment(),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const output: Buffer[] = [];
    const stderr: Buffer[] = [];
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

    const collect = (chunk: Buffer, diagnostic = false) => {
      bytes += chunk.byteLength;

      if (bytes > 4 * 1024 * 1024) {
        abortRun("Local operation exceeded output limit");

        return;
      }

      (diagnostic ? stderr : output).push(chunk);
    };

    child.stdout.on("data", collect);
    child.stderr.on("data", (chunk: Buffer) => collect(chunk, streams === "separate"));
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

      resolvePromise({
        exitCode: code,
        output: Buffer.concat(output).toString("utf8"),
        ...(streams === "separate" && { stderr: Buffer.concat(stderr).toString("utf8") }),
      });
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

async function inspectTogether<T extends readonly unknown[]>(reads: readonly [...T]) {
  const outcomes = await Promise.allSettled(reads);

  for (const entry of outcomes) if (entry.status === "rejected") throw entry.reason;

  return Promise.all(reads);
}

export async function inspectEditSource(
  source: string,
  repository: string,
  head: string,
  signal: AbortSignal,
) {
  const [top, remote, actual] = await inspectTogether([
    runGit(source, ["rev-parse", "--show-toplevel"], signal),
    runGit(source, ["remote", "get-url", "origin"], signal),
    runGit(source, ["rev-parse", "--verify", shaSchema.parse(head) + "^{commit}"], signal),
  ]);

  if (
    (await realpath(source)) !== source ||
    top !== source ||
    githubRepoFromRemote(remote)?.toLowerCase() !== repository.toLowerCase() ||
    actual !== head
  )
    throw new Error("The project checkout must have the verified pull request head.");
}

export async function placeEditCheckout(
  source: string,
  path: string,
  head: string,
  signal: AbortSignal,
) {
  await runGit(
    source,
    ["worktree", "add", "--no-checkout", "--detach", path, shaSchema.parse(head)],
    signal,
  );
  const filters = await disabledFilterArgs(path, signal);
  await runGit(path, [...filters, "read-tree", "--reset", "-u", head], signal);
}

// Placement owns provisioning and cleanup. Never switch or reset an existing checkout here.
export async function prepareInvestigationHead(
  input: {
    sourcePath: string;
    path: string;
    identity: string;
    placementId: string;
    repository: string;
    head: string;
    setup: never[];
  },
  signal?: AbortSignal,
) {
  const { sourcePath, path, head, identity, placementId } = input;
  shaSchema.parse(head);

  const [source, root, entry] = await Promise.all([
    realpath(sourcePath),
    realpath(path),
    lstat(path, { bigint: true }),
  ]);

  if (
    input.setup.length ||
    source === root ||
    root !== path ||
    !entry.isDirectory() ||
    !placementId ||
    [entry.dev, entry.ino, entry.birthtimeNs].join("-") !== identity
  )
    throw new Error("Review the isolated checkout and setup.");

  const common = async (directory: string) =>
    realpath(
      resolve(directory, await runGit(directory, ["rev-parse", "--git-common-dir"], signal)),
    );

  const [sourceCommon, targetCommon, gitDir, top, remote, actual, filters] = await inspectTogether([
    common(source),
    common(root),
    runGit(root, ["rev-parse", "--absolute-git-dir"], signal).then((value) => realpath(value)),
    runGit(root, ["rev-parse", "--show-toplevel"], signal).then((value) => realpath(value)),
    runGit(root, ["remote", "get-url", "origin"], signal),
    runGit(root, ["rev-parse", "--verify", "HEAD^{commit}"], signal),
    disabledFilterArgs(root, signal),
  ]);

  if (
    sourceCommon !== targetCommon ||
    gitDir === targetCommon ||
    top !== root ||
    githubRepoFromRemote(remote)?.toLowerCase() !== input.repository.toLowerCase() ||
    actual !== head
  )
    throw new Error("The checkout does not match the reviewed pull request.");

  const status = await runGit(
    root,
    [
      ...filters,
      "--no-optional-locks",
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignored",
    ],
    signal,
  );

  if (status) throw new Error("Preserve local changes and review a clean checkout.");

  return { path, head, identity, placementId };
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
  baseSha: string;
  protectedPaths: string[];
  signal?: AbortSignal;
}): Promise<{ removed: true; preservedSha: string }> {
  const { signal } = input;
  const source = await realpath(input.sourcePath);
  const target = join(await realpath(dirname(input.path)), basename(input.path));
  const baseSha = shaSchema.parse(input.baseSha);
  const branch = "refs/heads/" + input.branch;
  const read = (cwd: string, ...args: string[]) => runGit(cwd, args, signal);

  if (source === target || resolve(input.path) !== input.path)
    throw new Error("Cannot verify the worktree cleanup path");

  const within = (path: string) => {
    const suffix = relative(target, path);

    return (
      suffix === "" || (suffix !== ".." && !suffix.startsWith(".." + sep) && !isAbsolute(suffix))
    );
  };

  for (const workspace of input.protectedPaths) {
    signal?.throwIfAborted();

    if (!isAbsolute(workspace)) throw new Error("A workspace lease path is not absolute");

    if (within(workspace)) throw new Error("An Omnyo workspace lease protects this checkout");

    try {
      if (within(await realpath(workspace)))
        throw new Error("An Omnyo workspace lease protects this checkout");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  const statTarget = async () => {
    try {
      return await lstat(target);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  };

  const branchHead = async () =>
    shaSchema.parse(await read(source, "rev-parse", "--verify", branch));

  const registration = async () =>
    (await read(source, "worktree", "list", "--porcelain", "-z"))
      .split("\0\0")
      .map((record) => record.split("\0"))
      .find((record) => record[0] === "worktree " + target);

  const first = await statTarget();
  const head = await branchHead();
  await read(source, "merge-base", "--is-ancestor", baseSha, head);

  if (!first) {
    if (await registration()) throw new Error("The absent checkout still has a Git registration");

    return { removed: true, preservedSha: head };
  }

  if (!first.isDirectory() || (await realpath(target)) !== target)
    throw new Error("The worktree path is not a canonical directory");

  const commonDirectory = async (cwd: string) =>
    realpath(resolve(cwd, await read(cwd, "rev-parse", "--git-common-dir")));

  const verify = async () => {
    const record = await registration();

    if (
      !record?.includes("branch " + branch) ||
      !record.includes("HEAD " + head) ||
      record.some((field) => /^(?:locked|prunable)(?: |$)/u.test(field)) ||
      (await commonDirectory(source)) !== (await commonDirectory(target)) ||
      (await read(target, "symbolic-ref", "-q", "HEAD")) !== branch ||
      (await read(target, "rev-parse", "HEAD")) !== head ||
      (await realpath(await read(target, "rev-parse", "--show-toplevel"))) !== target ||
      !(await lstat(join(target, ".git"))).isFile()
    )
      throw new Error("The exact unlocked linked checkout could not be verified");

    const filters = await disabledFilterArgs(target, signal);

    if (
      (await read(
        target,
        "--no-optional-locks",
        ...filters,
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--ignored=matching",
        "--ignore-submodules=none",
      )) ||
      /(?:^|\n)160000 /u.test(await read(target, "ls-files", "--stage"))
    )
      throw new Error(
        "Worktree contains uncommitted, untracked or ignored content, or a submodule",
      );
  };

  await verify();
  const consumers = await experimental_inspectDirectoryProcesses(target, signal);

  if (consumers.kind !== "idle")
    throw new Error("Could not verify an idle worktree process state: " + consumers.message);

  const current = await statTarget();

  if (
    !current ||
    current.dev !== first.dev ||
    current.ino !== first.ino ||
    (await realpath(dirname(input.path))) !== dirname(target) ||
    (await branchHead()) !== head
  )
    throw new Error("The worktree changed during cleanup inspection");

  await verify();
  signal?.throwIfAborted();
  await read(
    source,
    ...(await disabledFilterArgs(target, signal)),
    "worktree",
    "remove",
    "--",
    target,
  );

  if ((await statTarget()) !== null || (await registration()) || (await branchHead()) !== head)
    throw new Error("Worktree cleanup and branch preservation were not confirmed");

  return { removed: true, preservedSha: head };
}

type PatchSource = {
  path: string;
  head: string;
  files: string[];
  privateDirectory: string;
};

async function requirePrivateDirectory(privateDirectory: string) {
  const entry = await lstat(privateDirectory);

  if (
    !entry.isDirectory() ||
    entry.mode & 0o077 ||
    entry.uid !== process.getuid?.() ||
    (await realpath(privateDirectory)) !== privateDirectory
  )
    throw new Error("Review patch retention and checkout identity.");
}

export async function readInvestigationPatch(privateDirectory: string, diffDigest: string) {
  if (!/^[a-f0-9]{64}$/u.test(diffDigest)) throw new Error("Invalid patch digest.");
  await requirePrivateDirectory(privateDirectory);

  const file = await open(
    resolve(privateDirectory, diffDigest + ".patch"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );

  try {
    const stat = await file.stat();

    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid?.() ||
      stat.size < 1 ||
      stat.size > 4 * 1024 * 1024
    )
      throw new Error("Retained patch unavailable.");
    const bytes = await file.readFile();

    if (createHash("sha256").update(bytes).digest("hex") !== diffDigest)
      throw new Error("The retained patch changed.");

    return bytes.toString("utf8");
  } finally {
    await file.close();
  }
}

// Use a throwaway index and object directory. Keep both the shared index and object store unchanged.
export async function captureInvestigationPatch(input: PatchSource) {
  const { path, head, files, privateDirectory } = input;
  shaSchema.parse(head);
  await requirePrivateDirectory(privateDirectory);

  if (
    (await realpath(path)) !== path ||
    privateDirectory === path ||
    privateDirectory.startsWith(path + "/") ||
    (await runGit(path, ["rev-parse", "HEAD"])) !== head
  )
    throw new Error("Review patch retention and checkout identity.");

  const objects = await realpath(
    resolve(path, await runGit(path, ["rev-parse", "--git-path", "objects"])),
  );

  const filters = await disabledFilterArgs(path);
  const scratch = await mkdtemp(resolve(privateDirectory, "index-"));

  try {
    const env = {
      ...childEnvironment(),
      GIT_INDEX_FILE: resolve(scratch, "index"),
      GIT_OBJECT_DIRECTORY: scratch,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
      GIT_NO_LAZY_FETCH: "1",
    };

    const git = async (...argv: string[]) => {
      const { stdout } = await promisify(execFile)("git", safeGitArgs([...filters, ...argv]), {
        cwd: path,
        env,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 15000,
        encoding: "utf8",
      });

      return stdout;
    };

    await git("read-tree", head);
    await git("add", "--all", "--", ".");
    const tree = shaSchema.parse((await git("write-tree")).trim());
    const diff = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
    const names = (await git(...diff, "--name-only", "-z", head, tree)).split("\0").filter(Boolean);

    if (!names.length || names.some((name) => !files.includes(name)))
      throw new Error("The changes do not match the reviewed files.");
    assertSafeChangedFiles(names);
    const patch = await git(...diff, "--binary", head, tree);
    assertSafeDiffContent(patch);

    if (patch.includes("\uFFFD")) throw new Error("Cannot verify the patch encoding.");
    const diffDigest = createHash("sha256").update(patch).digest("hex");
    const target = resolve(privateDirectory, diffDigest + ".patch");
    await writeFile(target, patch, { mode: 0o600, flag: "wx", flush: true }).catch(
      async (error: NodeJS.ErrnoException) => {
        if (
          error.code !== "EEXIST" ||
          (await readInvestigationPatch(privateDirectory, diffDigest)) !== patch
        )
          throw error;
      },
    );

    return { kind: "patch" as const, tree, diffDigest, files: names };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
