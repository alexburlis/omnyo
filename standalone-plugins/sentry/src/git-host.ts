import { realpath, lstat, mkdtemp, writeFile, rm, readdir, readFile } from "node:fs/promises";
import { join, resolve, basename, dirname, relative, isAbsolute, sep } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { experimental_inspectDirectoryProcesses } from "@omnyo/plugin-sdk/host";
import { publicationSchema, type Route, type Verification } from "../contract";
import { sha as shaSchema } from "./contract-fields";
import { execute } from "./host-execution";
import { publicTitle } from "./public-text";
import { hasRunMarker, publicBody } from "./publication-identity";
import { checkPassed } from "./repair-result-contract";

const pullRequests = z.array(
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

type PublicationTarget = {
  runId: string;
  repository: string;
  branch: string;
  baseBranch: string;
  head: string;
  signal?: AbortSignal;
};

export type PublishedPullRequests = z.infer<typeof pullRequests>;

// Implementations own credential custody. Only the verified target and public
// contents cross this interface. Push returns the SHA read back from the remote.
export interface DraftPullRequestPublisher {
  list(target: PublicationTarget): Promise<PublishedPullRequests>;
  push(target: PublicationTarget & { path: string }): Promise<string>;
  create(input: PublicationTarget & { title: string; body: string; draft: true }): Promise<void>;
}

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

function assertSafeChangedFiles(files: readonly string[]) {
  for (const name of files) {
    if (
      (/(?:^|\/)\.env(?:\.|$)/u.test(name) && !name.endsWith(".example")) ||
      /(?:^|\/)(?:id_rsa|id_ed25519)$|\.(?:p12|pfx|key|pem)$/iu.test(name)
    ) {
      throw new Error("Sensitive file cannot be included in an automatic repair");
    }
  }
}

const packageManagers = ["pnpm", "yarn", "bun", "npm"] as const;

const lockfiles = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
] as const;

async function packageManager(repositoryPath: string, declared: string | undefined) {
  const named = packageManagers.find((name) => declared?.split("@")[0] === name);

  if (named) return named;

  const present = await Promise.all(
    lockfiles.map(async ([file]) =>
      Boolean((await lstat(join(repositoryPath, file)).catch(() => null))?.isFile()),
    ),
  );

  return lockfiles.find((_entry, index) => present[index])?.[1] ?? "npm";
}

function githubName(remote: string) {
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
    )
      return null;

    return url.pathname.replace(/^\//u, "").replace(/\.git$/u, "");
  } catch {
    return null;
  }
}

function safeDiff(content: string) {
  if (
    /\bBearer\s+[A-Za-z0-9._~-]{12,}|\b(?:sk|ghp|gho|ghs)[_-][A-Za-z0-9]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(
      content,
    )
  ) {
    throw new Error("Potential credential material in the proposed change");
  }
}

const REGENERABLE_IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".turbo",
  ".next",
  ".cache",
  ".sourcemaps",
  "coverage",
  "__pycache__",
  ".pytest_cache",
  ".vitest",
  ".parcel-cache",
  ".venv",
  "target",
  ".bundled-runtime",
  ".expo",
  ".gradle",
  "DerivedData",
  "Pods",
  ".build",
  ".swiftpm",
]);

const REGENERABLE_IGNORED_FILES = new Set([
  "bundle-stats.json",
  "next-env.d.ts",
  "tsconfig.tsbuildinfo",
  ".DS_Store",
]);

// Git status collapses each ignored root. Inspect its actual entries before removal.
type GeneratedOutputSpec = {
  files: readonly string[];
  patterns?: readonly RegExp[];
};

const OMNYO_GENERATED_OUTPUTS = new Map<string, GeneratedOutputSpec>([
  ["apps/server/src/generated/", { files: ["omnyo-official-marketplace/marketplace.json"] }],
  [
    "packages/plugin-build/src/generated/",
    { files: ["plugin-theme.generated.ts", "runtime-export-manifest.generated.ts"] },
  ],
  [
    "packages/templates/src/generated/",
    { files: ["plugin-starter-files.generated.ts", "templates.generated.ts"] },
  ],
  [
    "packages/plugin-sdk/bundled-types/",
    { files: [], patterns: [/^omnyo-plugin-sdk(?:-[a-z0-9-]+)?\.d\.ts$/u] },
  ],
  [
    "packages/plugin-sdk/private-artifact/",
    {
      files: ["manifest.json"],
      patterns: [/^omnyo-plugin-sdk-\d+\.\d+\.\d+-[0-9a-f]{12}\.tgz$/u],
    },
  ],
  ["packages/omnyo-app/bundled-types/", { files: ["index.d.ts", "index.d.ts.meta.json"] }],
]);

const OMNYO_DIST_ONLY_ROOTS = new Set([
  "packages/omnyo-app/app/",
  "packages/omnyo-app/host-daemon/",
  "packages/omnyo-app/server/",
]);

function matchesGeneratedEntry(name: string, spec: GeneratedOutputSpec): boolean {
  return (
    spec.files.includes(name) || (spec.patterns?.some((pattern) => pattern.test(name)) ?? false)
  );
}

async function isDistOnlyDirectory(directory: string): Promise<boolean> {
  if (!(await lstat(directory)).isDirectory()) return false;
  const entries = await readdir(directory, { withFileTypes: true });

  return (
    entries.length === 1 &&
    entries[0]!.name === "dist" &&
    entries[0]!.isDirectory() &&
    !entries[0]!.isSymbolicLink()
  );
}

async function hasOnlyGeneratedOutputs(
  directory: string,
  spec: GeneratedOutputSpec,
): Promise<boolean> {
  if (!(await lstat(directory)).isDirectory()) return false;

  const entries = await readdir(directory, { withFileTypes: true });

  if (entries.length === 0) return false;

  for (const entry of entries) {
    if (entry.isFile() && matchesGeneratedEntry(entry.name, spec)) continue;

    if (!entry.isDirectory()) return false;

    const prefix = entry.name + "/";

    const children = spec.files.flatMap((file) =>
      file.startsWith(prefix) ? [file.slice(prefix.length)] : [],
    );

    if (
      children.length === 0 ||
      !(await hasOnlyGeneratedOutputs(join(directory, entry.name), { files: children }))
    )
      return false;
  }

  return true;
}

function isRegenerableIgnoredPath(relPath: string): boolean {
  const normalized = relPath.replace(/\/+$/u, "");

  if (normalized === "") return false;

  const parts = normalized.split("/");

  if (parts.some((part) => part === "" || part === "." || part === "..")) return false;

  const fileName = parts[parts.length - 1];

  return (
    (fileName !== undefined && REGENERABLE_IGNORED_FILES.has(fileName)) ||
    parts.some((segment) => REGENERABLE_IGNORED_DIRS.has(segment))
  );
}

const REV_PARSE_NEGATIVE_CACHE_TTL_MS = 5 * 60_000;

const REV_PARSE_NEGATIVE_CACHE_MAX_TTL_MS = 60 * 60_000;

const MISSING_REF_NEGATIVE_CACHE_TTL_MS = 2 * 60_000;

const MISSING_REF_NEGATIVE_CACHE_MAX_TTL_MS = 15 * 60_000;

const REV_PARSE_NEGATIVE_CACHE_MAX_ENTRIES = 512;

type NegativeCacheEntry = {
  expiresAt: number;
  failures: number;
};

export type RevParseProbeOutcome =
  | { kind: "ok"; value: string }
  | { kind: "not-git-repository"; path: string }
  | { kind: "missing-ref"; path: string; ref: string };

export class GitValidationError extends Error {
  constructor(
    readonly code: "not-git-repository" | "missing-ref",
    message: string,
  ) {
    super(message);
    this.name = "GitValidationError";
  }
}

const revParseNegativeCache = new Map<string, NegativeCacheEntry>();

const missingRefNegativeCache = new Map<string, NegativeCacheEntry>();

export function clearRevParseNegativeCacheForTests(): void {
  revParseNegativeCache.clear();
  missingRefNegativeCache.clear();
}

function backoffDelayMs(baseMs: number, maxMs: number, failures: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1));
}

function hasCachedNegativeEntry(
  cache: Map<string, NegativeCacheEntry>,
  key: string,
  nowMs = Date.now(),
): boolean {
  const entry = cache.get(key);

  if (entry === undefined) return false;

  // Keep the expired entry so recordNegativeEntry can double its backoff on repeat failures.
  return nowMs < entry.expiresAt;
}

function recordNegativeEntry(
  cache: Map<string, NegativeCacheEntry>,
  key: string,
  baseMs: number,
  maxMs: number,
  nowMs = Date.now(),
): void {
  const previous = cache.get(key);
  const failures = (previous?.failures ?? 0) + 1;
  cache.delete(key);
  cache.set(key, {
    expiresAt: nowMs + backoffDelayMs(baseMs, maxMs, failures),
    failures,
  });

  while (cache.size > REV_PARSE_NEGATIVE_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next();

    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

async function canonicalCachePath(cwd: string): Promise<string> {
  return realpath(cwd).catch(() => cwd);
}

function getCachedRevParseFailure(cwd: string, nowMs = Date.now()): boolean {
  return hasCachedNegativeEntry(revParseNegativeCache, cwd, nowMs);
}

function cacheRevParseFailure(cwd: string, nowMs = Date.now()): void {
  recordNegativeEntry(
    revParseNegativeCache,
    cwd,
    REV_PARSE_NEGATIVE_CACHE_TTL_MS,
    REV_PARSE_NEGATIVE_CACHE_MAX_TTL_MS,
    nowMs,
  );
}

function missingRefCacheKey(cwd: string, ref: string): string {
  return JSON.stringify([cwd, ref]);
}

function getCachedMissingRefFailure(cwd: string, ref: string, nowMs = Date.now()): boolean {
  return hasCachedNegativeEntry(missingRefNegativeCache, missingRefCacheKey(cwd, ref), nowMs);
}

function cacheMissingRefFailure(cwd: string, ref: string, nowMs = Date.now()): void {
  recordNegativeEntry(
    missingRefNegativeCache,
    missingRefCacheKey(cwd, ref),
    MISSING_REF_NEGATIVE_CACHE_TTL_MS,
    MISSING_REF_NEGATIVE_CACHE_MAX_TTL_MS,
    nowMs,
  );
}

export class GitHost {
  constructor(
    private signal?: AbortSignal,
    private teamPublisher?: DraftPullRequestPublisher,
    private runCommand: typeof execute = execute,
  ) {}

  async probeRepositoryRoot(cwd: string, timeoutMs = 60_000): Promise<RevParseProbeOutcome> {
    const cacheKey = await canonicalCachePath(cwd);

    if (getCachedRevParseFailure(cacheKey)) {
      return { kind: "not-git-repository", path: cwd };
    }

    const result = await this.runCommand(
      "git",
      ["rev-parse", "--show-toplevel"],
      cwd,
      timeoutMs,
      true,
      this.signal,
    );

    if (result.exitCode !== 0) {
      cacheRevParseFailure(cacheKey);

      return { kind: "not-git-repository", path: cwd };
    }

    revParseNegativeCache.delete(cacheKey);

    return { kind: "ok", value: result.output.trim() };
  }

  async probeCommitRef(
    cwd: string,
    ref: string,
    timeoutMs = 60_000,
  ): Promise<RevParseProbeOutcome> {
    const cacheKey = await canonicalCachePath(cwd);

    if (getCachedMissingRefFailure(cacheKey, ref)) {
      return { kind: "missing-ref", path: cwd, ref };
    }

    const result = await this.runCommand(
      "git",
      ["rev-parse", "--verify", ref + "^{commit}"],
      cwd,
      timeoutMs,
      true,
      this.signal,
    );

    if (result.exitCode !== 0) {
      cacheMissingRefFailure(cacheKey, ref);

      return { kind: "missing-ref", path: cwd, ref };
    }

    missingRefNegativeCache.delete(missingRefCacheKey(cacheKey, ref));

    return { kind: "ok", value: result.output.trim() };
  }

  private async gitRawWithSignal(cwd: string, signal: AbortSignal | undefined, ...args: string[]) {
    const isRevParseToplevel = args[0] === "rev-parse" && args[1] === "--show-toplevel";
    const cacheKey = isRevParseToplevel ? await canonicalCachePath(cwd) : cwd;

    if (isRevParseToplevel && getCachedRevParseFailure(cacheKey)) {
      throw new GitValidationError("not-git-repository", `Not a git repository: ${cwd}`);
    }

    // Removing a populated checkout can take longer than the read-only Git probes.
    const timeoutMs = args[0] === "worktree" && args[1] === "remove" ? 240_000 : 60_000;
    const result = await this.runCommand("git", args, cwd, timeoutMs, true, signal);

    if (result.exitCode !== 0) {
      if (isRevParseToplevel) {
        cacheRevParseFailure(cacheKey);

        throw new GitValidationError("not-git-repository", `Not a git repository: ${cwd}`);
      }

      throw new Error("Git validation failed: " + (args[0] ?? "operation"));
    }

    if (isRevParseToplevel) {
      revParseNegativeCache.delete(cacheKey);
    }

    return result.output;
  }

  private gitRaw(cwd: string, ...args: string[]) {
    return this.gitRawWithSignal(cwd, this.signal, ...args);
  }

  private async gitWithSignal(cwd: string, signal: AbortSignal | undefined, ...args: string[]) {
    return (await this.gitRawWithSignal(cwd, signal, ...args)).trim();
  }

  private async git(cwd: string, ...args: string[]) {
    return (await this.gitRaw(cwd, ...args)).trim();
  }

  async discoverRepositories(rootPath: string) {
    const root = await realpath(rootPath);

    const ownership = await this.probeRepositoryRoot(root, 15000);

    const isRepository = ownership.kind === "ok" && (await realpath(ownership.value)) === root;

    const paths = isRepository
      ? [root]
      : (await readdir(root, { withFileTypes: true }))
          .filter(
            (entry) =>
              entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules",
          )
          .map((entry) => join(root, entry.name));

    const repositories = [];

    for (const path of paths.sort()) {
      if (!(await lstat(join(path, ".git")).catch(() => null))) continue;
      const canonical = await realpath(path);
      const top = await realpath(await this.git(canonical, "rev-parse", "--show-toplevel"));

      if (top !== canonical) continue;
      const branch = await this.git(canonical, "symbolic-ref", "--short", "HEAD");

      const remote = await execute(
        "git",
        ["remote", "get-url", "origin"],
        canonical,
        15000,
        true,
        this.signal,
      );

      const githubRepository = remote.exitCode === 0 ? githubName(remote.output.trim()) : null;
      const checks: Route["checks"] = [];
      const manifestPath = join(canonical, "package.json");
      const manifestInfo = await lstat(manifestPath).catch(() => null);

      if (manifestInfo?.isFile() && manifestInfo.size < 100000) {
        const manifest = z
          .object({
            scripts: z.record(z.string(), z.string()).optional(),
            packageManager: z.string().optional().catch(undefined),
          })
          .parse(JSON.parse(await readFile(manifestPath, "utf8")));

        const script = ["test:unit", "test"].find((name) => manifest.scripts?.[name]);

        if (script) {
          const manager = await packageManager(canonical, manifest.packageManager);
          checks.push({
            name: "Repository tests",
            command: manager,
            args: manager === "pnpm" || manager === "yarn" ? [script] : ["run", script],
            timeoutMs: 600000,
          });
        }
      }

      const instructionPaths = [join(root, "AGENTS.md"), join(canonical, "AGENTS.md")];
      const instructions = [];

      for (const file of new Set(instructionPaths))
        if ((await lstat(file).catch(() => null))?.isFile()) instructions.push(file);
      repositories.push({
        name: basename(canonical),
        path: canonical,
        baseRef: branch,
        githubRepository,
        checks,
        instructionPaths: instructions,
      });
    }

    return repositories;
  }

  async inspectRepository(
    repositoryPath: string,
    baseRef: string,
    expectedRepository: string | null,
  ) {
    const path = await realpath(repositoryPath);
    const rootProbe = await this.probeRepositoryRoot(path);

    if (rootProbe.kind !== "ok") {
      throw new GitValidationError("not-git-repository", `Not a git repository: ${path}`);
    }

    const top = await realpath(rootProbe.value);

    if (top !== path) throw new Error("Choose the exact repository root");
    await this.git(path, "check-ref-format", "--branch", baseRef);

    const commonDirectory = await realpath(
      resolve(path, await this.git(path, "rev-parse", "--git-common-dir")),
    );

    const remote = await execute(
      "git",
      ["remote", "get-url", "origin"],
      path,
      15000,
      true,
      this.signal,
    );

    const remoteName = remote.exitCode === 0 ? githubName(remote.output.trim()) : null;

    if (expectedRepository && remoteName?.toLowerCase() !== expectedRepository.toLowerCase())
      throw new Error("Repository remote does not match the configured GitHub repository");

    if (baseRef.startsWith("origin/")) {
      const branch = baseRef.slice(7);
      await this.git(
        path,
        "fetch",
        "--no-tags",
        "origin",
        "refs/heads/" + branch + ":refs/remotes/origin/" + branch,
      );
    }

    const refProbe = await this.probeCommitRef(path, baseRef);

    if (refProbe.kind !== "ok") {
      throw new GitValidationError("missing-ref", `Git ref not found: ${baseRef}`);
    }

    const baseSha = shaSchema.parse(refProbe.value);

    const branch = await this.git(path, "symbolic-ref", "--quiet", "--short", "HEAD");

    const dirty = await this.git(
      path,
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignored=matching",
    );

    return {
      repositoryPath: path,
      commonDirectory,
      baseSha,
      branch,
      remoteUrl: remoteName,
      dirtyPaths: dirty ? dirty.split("\n") : [],
    };
  }

  async createWorktree(
    sourcePath: string,
    path: string,
    branch: string,
    baseSha: string,
    restore = false,
  ) {
    shaSchema.parse(baseSha);
    await this.git(sourcePath, "check-ref-format", "--branch", branch);

    const exists = await lstat(path).then(
      () => true,
      () => false,
    );

    if (exists) {
      if (!restore)
        throw new Error(
          "Worktree destination already exists; inspect its recorded owner before recovery",
        );

      const sourceCommon = await realpath(
        resolve(sourcePath, await this.git(sourcePath, "rev-parse", "--git-common-dir")),
      );

      const existingCommon = await realpath(
        resolve(path, await this.git(path, "rev-parse", "--git-common-dir")),
      );

      if (
        sourceCommon !== existingCommon ||
        (await this.git(path, "branch", "--show-current")) !== branch
      )
        throw new Error("Existing worktree ownership differs");
      await this.git(path, "merge-base", "--is-ancestor", baseSha, "HEAD");

      return { path: await realpath(path), baseSha, branch };
    }

    if (restore) {
      await this.git(sourcePath, "merge-base", "--is-ancestor", baseSha, "refs/heads/" + branch);
      await this.git(sourcePath, "worktree", "add", path, branch);
    } else {
      const present = await execute(
        "git",
        ["cat-file", "-e", baseSha + "^{commit}"],
        sourcePath,
        15000,
        true,
        this.signal,
      );

      if (present.exitCode !== 0)
        await this.git(sourcePath, "fetch", "--no-tags", "origin", baseSha);
      await this.git(sourcePath, "worktree", "add", "-b", branch, path, baseSha);
    }

    return { path: await realpath(path), baseSha, branch };
  }

  async verify(
    path: string,
    baseSha: string,
    reportedHead: string,
    changedFiles: string[],
    checks: Route["checks"],
    repairBranch?: string,
  ): Promise<Verification> {
    shaSchema.parse(baseSha);
    shaSchema.parse(reportedHead);
    const head = shaSchema.parse(await this.git(path, "rev-parse", "HEAD"));

    if (repairBranch && (await this.git(path, "symbolic-ref", "--short", "HEAD")) !== repairBranch)
      throw new Error("The repair worktree is on a different branch");

    if (head !== reportedHead) {
      if (!repairBranch || (await this.git(path, "show", "-s", "--format=%P", head)) !== baseSha)
        throw new Error("The proposed commit is not the worktree head");

      const proposed = await execute(
        "git",
        ["rev-parse", "--verify", "--quiet", reportedHead + "^{commit}"],
        path,
        15000,
        true,
        this.signal,
      );

      if (proposed.exitCode !== 1 || proposed.signal || proposed.termination)
        throw new Error("The proposed commit is not the worktree head");
    }

    if (await this.git(path, "status", "--porcelain", "--untracked-files=all"))
      throw new Error("Commit only owned changes before verification");
    await this.git(path, "merge-base", "--is-ancestor", baseSha, head);

    const actual = (await this.git(path, "diff", "--name-only", baseSha, head))
      .split("\n")
      .filter(Boolean);

    if (!actual.length || [...actual].sort().join("\n") !== [...changedFiles].sort().join("\n"))
      throw new Error("The committed change differs from the completion proposal");

    assertSafeChangedFiles(actual);

    safeDiff(await this.git(path, "diff", "--no-ext-diff", "--no-color", baseSha, head));
    const tree = shaSchema.parse(await this.git(path, "rev-parse", head + "^{tree}"));
    const receipts: Verification["checks"] = [];

    for (const check of checks) {
      const result = await execute(
        check.command,
        check.args,
        path,
        check.timeoutMs,
        false,
        this.signal,
      );

      const failed = !checkPassed(result);
      receipts.push({
        name: check.name,
        ...result,
        output: failed
          ? `Process exit: ${result.exitCode ?? "none"}; signal: ${result.signal ?? "none"}; termination: ${result.termination ?? "none"}; drained output: ${result.outputBytes} bytes.`
          : "",
      });

      if (failed) return { head, tree, changedFiles: actual, checks: receipts };
    }

    if (
      (await this.git(path, "rev-parse", "HEAD")) !== head ||
      (await this.git(path, "status", "--porcelain", "--untracked-files=all"))
    )
      throw new Error("The worktree changed during verification");

    return { head, tree, changedFiles: actual, checks: receipts };
  }

  private async publishPullRequest(input: {
    path: string;
    repository: string;
    head: string;
    branch: string;
    baseBranch: string;
    runId: string;
    title: string;
    body: string;
    draft?: boolean;
    publisher?: Route["publisher"];
  }) {
    const { path, repository, head, branch, baseBranch, runId } = input;
    const app = input.publisher === "github-app" ? this.teamPublisher : undefined;

    if (input.publisher === "github-app" && !app)
      throw new Error("The GitHub App draft publisher is unavailable for this route");
    const draft = app ? true : (input.draft ?? true);
    const title = publicTitle(input.title);
    const body = publicBody(input.body, runId);
    const remote = githubName(await this.git(path, "remote", "get-url", "origin"));

    if (remote?.toLowerCase() !== repository.toLowerCase())
      throw new Error("Publication repository changed");

    if (
      (await this.git(path, "rev-parse", "HEAD")) !== head ||
      (await this.git(path, "branch", "--show-current")) !== branch ||
      (await this.git(path, "status", "--porcelain", "--untracked-files=all"))
    )
      throw new Error("Publication worktree changed");

    if (!branch.startsWith("sentry/") || branch === baseBranch || !hasRunMarker(body, runId))
      throw new Error("Publication branch or incident marker is invalid");
    safeDiff(body);

    const query = [
      "pr",
      "list",
      "--repo",
      repository,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "number,url,headRefName,baseRefName,headRefOid,isDraft,body,state",
    ];

    const target = { runId, repository, branch, baseBranch, head, signal: this.signal };

    const read = async () => {
      if (app) return pullRequests.parse(await app.list(target));
      const result = await execute("gh", query, path, 60000, true, this.signal);

      if (result.exitCode !== 0) throw new Error("Cannot inspect existing pull requests");

      return pullRequests.parse(JSON.parse(result.output));
    };

    const existing = await read();
    const other = existing.find((item) => !hasRunMarker(item.body, runId));

    if (other) throw new Error("A different owner already has a pull request for this branch");

    if (existing.some((item) => item.state !== "OPEN"))
      throw new Error("The existing pull request was closed; owner action is required");

    if (!app) await this.git(path, "push", "origin", head + ":refs/heads/" + branch);

    const remoteHead = app
      ? await app.push({ ...target, path })
      : (await this.git(path, "ls-remote", "--heads", "origin", "refs/heads/" + branch)).split(
          /\s/u,
        )[0];

    if (remoteHead !== head)
      throw new Error("The remote fix ref did not match the verified commit");

    if (!existing.length && app) {
      try {
        await app.create({ ...target, title, body, draft: true });
      } catch {
        // The provider may have accepted the request before the response was lost.
        if (!(await read()).some((pr) => hasRunMarker(pr.body, runId)))
          throw new Error("Fix branch pushed; draft PR creation needs a targeted retry");
      }
    } else if (!existing.length) {
      const scratch = await mkdtemp(join(tmpdir(), "omnyo-sentry-pr-"));

      try {
        const file = join(scratch, "body.md");
        await writeFile(file, body, { mode: 0o600 });

        const createArgs = [
          "pr",
          "create",
          "--repo",
          repository,
          "--head",
          branch,
          "--base",
          baseBranch,
          "--title",
          title.slice(0, 200),
          "--body-file",
          file,
        ];

        if (draft) createArgs.push("--draft");

        const created = await execute("gh", createArgs, path, 60000, true, this.signal);

        if (created.exitCode !== 0) {
          const recovered = await read();

          if (!recovered.length)
            throw new Error(
              draft
                ? "Fix branch pushed; draft PR creation needs a targeted retry"
                : "Fix branch pushed; PR creation needs a targeted retry",
            );
        }
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }

    const pulls = await read();
    const pr = pulls.find((item) => hasRunMarker(item.body, runId));

    if (
      !pr ||
      pr.url.toLowerCase() !== `https://github.com/${repository.toLowerCase()}/pull/${pr.number}` ||
      pr.headRefOid !== head ||
      pr.headRefName !== branch ||
      pr.baseRefName !== baseBranch ||
      pr.isDraft !== draft ||
      pr.state !== "OPEN"
    )
      throw new Error("Pull request readback did not match the verified target");

    return {
      url: pr.url,
      number: pr.number,
      head,
      branch,
      baseBranch,
      draft,
    };
  }

  async publish(
    path: string,
    repository: string,
    head: string,
    branch: string,
    baseBranch: string,
    runId: string,
    title: string,
    body: string,
    publisher: Route["publisher"] = "personal",
  ) {
    const result = await this.publishPullRequest({
      path,
      repository,
      head,
      branch,
      baseBranch,
      runId,
      title,
      body,
      draft: true,
      publisher,
    });

    return publicationSchema.parse(result);
  }

  async autoSolvePublish(input: {
    path: string;
    repository: string;
    baseSha: string;
    head: string;
    branch: string;
    baseBranch: string;
    runId: string;
    title: string;
    body: string;
    draft?: boolean;
    publisher?: Route["publisher"];
    checks: Route["checks"];
  }) {
    shaSchema.parse(input.baseSha);
    shaSchema.parse(input.head);
    await this.git(input.path, "merge-base", "--is-ancestor", input.baseSha, input.head);

    const actual = (await this.git(input.path, "diff", "--name-only", input.baseSha, input.head))
      .split("\n")
      .filter(Boolean);

    if (!actual.length) throw new Error("No committed changes found for pull request");
    assertSafeChangedFiles(actual);
    safeDiff(
      await this.git(input.path, "diff", "--no-ext-diff", "--no-color", input.baseSha, input.head),
    );

    for (const check of input.checks) {
      const result = await execute(
        check.command,
        check.args,
        input.path,
        check.timeoutMs,
        false,
        this.signal,
      );

      if (!checkPassed(result)) {
        throw new Error(
          `Verification check "${check.name}" failed (exit ${result.exitCode ?? "none"})`,
        );
      }
    }

    return this.publishPullRequest(input);
  }

  async autoSolveMerge(input: {
    runId: string;
    path: string;
    repository: string;
    prNumber: number;
    head: string;
    branch: string;
    baseBranch: string;
    mergeMethod: "squash" | "merge" | "rebase";
  }) {
    const remote = githubName(await this.git(input.path, "remote", "get-url", "origin"));

    if (remote?.toLowerCase() !== input.repository.toLowerCase())
      throw new Error("Merge repository does not match configuration");

    if (!input.branch.startsWith("sentry/") || input.branch === input.baseBranch)
      throw new Error("Invalid Sentry repair branch for auto-merge");

    const viewArgs = [
      "pr",
      "view",
      String(input.prNumber),
      "--repo",
      input.repository,
      "--json",
      "number,url,headRefOid,headRefName,baseRefName,body,state,isDraft,mergeCommit,createdAt,statusCheckRollup",
    ];

    const read = async () => {
      const res = await execute("gh", viewArgs, input.path, 60000, true, this.signal);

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
    )
      throw new Error("Pull request identity does not match the owned auto-solve repair");

    if (pull.state === "MERGED") {
      if (!pull.mergeCommit) throw new Error("Merged pull request has no merge commit");

      return {
        status: "merged" as const,
        head: input.head,
        mergeCommit: pull.mergeCommit.oid,
        prUrl: pull.url,
        reason: null,
      };
    }

    if (pull.state === "CLOSED") {
      return {
        status: "blocked" as const,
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
        60000,
        true,
        this.signal,
      );

      if (ready.exitCode !== 0)
        throw new Error("Could not mark draft pull request ready for review");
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
        status: "checks-failed" as const,
        head: input.head,
        mergeCommit: null,
        prUrl: pull.url,
        reason: publicTitle(`Pull request check failed: ${label}`),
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
        status: "pending" as const,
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
      60000,
      true,
      this.signal,
    );

    pull = await read();

    if (pull.state === "MERGED") {
      if (!pull.mergeCommit) throw new Error("Merged pull request has no merge commit");

      return {
        status: "merged" as const,
        head: input.head,
        mergeCommit: pull.mergeCommit.oid,
        prUrl: pull.url,
        reason: null,
      };
    }

    const detail = (mergeRes.output || "").trim();

    if (/(?:pending|in progress|checks|review|not mergeable)/iu.test(detail)) {
      return {
        status: "pending" as const,
        head: input.head,
        mergeCommit: null,
        prUrl: pull.url,
        reason: "Waiting for branch protection requirements",
      };
    }

    return {
      status: "blocked" as const,
      head: input.head,
      mergeCommit: null,
      prUrl: pull.url,
      reason: "Pull request could not be merged",
    };
  }

  async autoSolveCleanupWorktree(
    sourcePath: string,
    path: string,
    branch: string,
    baseSha: string,
    protectedPaths: readonly string[] = [],
  ) {
    return this.retireWorktree(sourcePath, path, branch, shaSchema.parse(baseSha), protectedPaths);
  }

  async removeWorktree(sourcePath: string, path: string, branch: string) {
    return this.retireWorktree(sourcePath, path, branch, null);
  }

  private async retireWorktree(
    sourcePath: string,
    path: string,
    branch: string,
    baseSha: string | null,
    protectedPaths: readonly string[] = [],
  ) {
    const source = await realpath(sourcePath);
    const target = join(await realpath(dirname(path)), basename(path));

    if (source === target || resolve(path) !== path)
      throw new Error("Cannot verify the worktree cleanup path");

    const isWithinTarget = (path: string) => {
      const suffix = relative(target, path);

      return (
        suffix === "" || (suffix !== ".." && !suffix.startsWith(".." + sep) && !isAbsolute(suffix))
      );
    };

    for (const workspace of protectedPaths) {
      this.signal?.throwIfAborted();

      if (!isAbsolute(workspace)) throw new Error("A workspace lease path is not absolute");

      if (isWithinTarget(workspace))
        throw new Error("An Omnyo environment still uses this checkout");

      try {
        if (isWithinTarget(await realpath(workspace)))
          throw new Error("An Omnyo environment or chat still uses this checkout");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }

    // ENOTDIR, EACCES and all other failures are evidence of uncertainty.
    const statTarget = async () => {
      try {
        return await lstat(target);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      }
    };

    const sourceBranch = "refs/heads/" + branch;

    const branchHead = (signal: AbortSignal | null = this.signal ?? null) =>
      this.gitWithSignal(source, signal ?? undefined, "rev-parse", "--verify", sourceBranch);

    const registered = async (signal: AbortSignal | null = this.signal ?? null) =>
      (
        await this.gitWithSignal(
          source,
          signal ?? undefined,
          "worktree",
          "list",
          "--porcelain",
          "-z",
        )
      )
        .split("\0\0")
        .map((record) => record.split("\0"))
        .filter((record) => record[0] === "worktree " + target);

    const initial = await statTarget();

    if (initial === null) {
      if ((await registered()).length > 0)
        throw new Error("The absent checkout still has a Git registration");

      if (baseSha === null) return { removed: true as const, preservedSha: null };

      const refCheck = await this.runCommand(
        "git",
        ["show-ref", "--verify", "--quiet", sourceBranch],
        source,
        15_000,
        true,
        this.signal,
      );

      if (refCheck.exitCode === 1) return { removed: true as const, preservedSha: null };

      if (refCheck.exitCode !== 0) throw new Error("Git validation failed: show-ref");
      const retained = shaSchema.parse(await branchHead());
      await this.git(source, "merge-base", "--is-ancestor", baseSha, retained);

      return { removed: true as const, preservedSha: retained };
    }

    if (!initial.isDirectory() || (await realpath(target)) !== target)
      throw new Error("The worktree path is not a canonical directory");

    const inspect = async () => {
      if ((await this.git(target, "symbolic-ref", "-q", "HEAD")) !== sourceBranch)
        throw new Error("Worktree branch changed");
      const head = shaSchema.parse(await this.git(target, "rev-parse", "HEAD"));

      if ((await branchHead()) !== head)
        throw new Error("Unique source has not been preserved and recorded");

      const [registration] = await registered();

      const common = (cwd: string) =>
        this.git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");

      if (
        !registration ||
        (await realpath(await common(target))) !== (await realpath(await common(source))) ||
        (await realpath(await this.git(target, "rev-parse", "--show-toplevel"))) !== target ||
        !registration.includes("branch " + sourceBranch) ||
        !registration.includes("HEAD " + head) ||
        registration.some((field) => /^(?:locked|prunable)(?: |$)/u.test(field)) ||
        !(await lstat(join(target, ".git"))).isFile()
      )
        throw new Error("The exact unlocked linked checkout could not be verified");

      if (baseSha !== null) await this.git(source, "merge-base", "--is-ancestor", baseSha, head);

      const status = await this.gitRaw(
        target,
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "status",
        "--porcelain",
        "-z",
        "--untracked-files=normal",
        "--ignored=traditional",
        "--ignore-submodules=none",
      );

      for (const entry of status.split("\0")) {
        if (entry === "") continue;

        if (entry.startsWith("!! ")) {
          const relPath = entry.slice(3);
          const outputs = OMNYO_GENERATED_OUTPUTS.get(relPath);

          if (
            isRegenerableIgnoredPath(relPath) ||
            (outputs && (await hasOnlyGeneratedOutputs(resolve(target, relPath), outputs))) ||
            (OMNYO_DIST_ONLY_ROOTS.has(relPath) &&
              (await isDistOnlyDirectory(resolve(target, relPath))))
          )
            continue;
        }

        throw new Error(
          "Worktree contains uncommitted, untracked or ignored content, or a submodule",
        );
      }

      if (/(?:^|\n)160000 /u.test(await this.git(target, "ls-files", "--stage")))
        throw new Error(
          "Worktree contains uncommitted, untracked or ignored content, or a submodule",
        );

      return head;
    };

    const head = await inspect();
    const consumers = await experimental_inspectDirectoryProcesses(target, this.signal);

    if (consumers.kind !== "idle")
      throw new Error("Could not verify an idle worktree process state: " + consumers.message);

    const current = await statTarget();

    if (
      !current ||
      current.dev !== initial.dev ||
      current.ino !== initial.ino ||
      (await realpath(dirname(path))) !== dirname(target) ||
      (await inspect()) !== head
    )
      throw new Error("The worktree changed during cleanup inspection");

    this.signal?.throwIfAborted();

    // Point of no return: unrelated thread/lease events must not kill `git worktree remove`
    // mid-flight and leave a half-deleted checkout.
    const removal = await this.runCommand(
      "git",
      ["worktree", "remove", "--", target],
      source,
      240_000,
      true,
      undefined,
    );

    if (removal.exitCode !== 0) throw new Error("Git validation failed: worktree");

    if (
      (await statTarget()) !== null ||
      (await registered(null)).length > 0 ||
      (await branchHead(null)) !== head
    )
      throw new Error("Worktree cleanup and branch preservation were not confirmed");

    return { removed: true as const, preservedSha: head };
  }
}
