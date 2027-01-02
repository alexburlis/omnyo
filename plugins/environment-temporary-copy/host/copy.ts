import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pipeline } from "node:stream/promises";
import {
  experimental_runVcsProcess as runVcsProcess,
  experimental_sanitizeInheritedChildProcessEnv as sanitizeInheritedChildProcessEnv,
} from "@omnyo/plugin-sdk/host";
import {
  assertSafeGitRefArgument,
  findWorktreeForBranch,
  listGitWorktreesWithHead,
  readDefaultBranchRefs,
  resolveDefaultBaseBranch,
  runGit,
} from "omnyo-environment-provider-host/git";
import {
  CowWorkspaceEngine,
  readInstanceMountMetadataForWorktree,
} from "omnyo-environment-provider-host/cow-workspace";
import type { WorkspaceSnapshot } from "../contract.js";
import {
  assertStableGitState,
  requireMatchingTrees,
  snapshotObjects,
  withWorkspace,
} from "./workspace.js";

export type CopyBranchSelection =
  | { kind: "default" }
  | { kind: "named"; name: string };

export interface FileDigest {
  size: number;
  sha256: string;
}

export interface CopyRef {
  name: string;
  sha: string;
}

const UNSAVED_REF = "refs/omnyo/unsaved";

const FROM_ORIGIN_REF = "refs/omnyo/from-origin";

const SENT_REF = "refs/worktree/omnyo-sent";

const SENT_INDEX_REF = "refs/worktree/omnyo-sent-index";

const COMPARE_INDEX = "omnyo-compare-index";

const MAX_LISTED_CHANGES = 50;

const INCOMPLETE_HISTORY =
  "The step's commits build on history this copy does not have, so they cannot come back here.";

const WITHOUT_HOOKS = ["-c", "core.hooksPath=/dev/null"];

const STASH_ENTRY_PREFIX = "refs/omnyo/stash-entry/";

const KEEP_MARKER = "omnyo-temporary-copy";

const STALE_KEEP_MS = 60 * 60 * 1000;

const SYNTHETIC_IDENTITY = {
  GIT_AUTHOR_NAME: "Omnyo temporary copy",
  GIT_AUTHOR_EMAIL: "omnyo@localhost",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "Omnyo temporary copy",
  GIT_COMMITTER_EMAIL: "omnyo@localhost",
  GIT_COMMITTER_DATE: "@0 +0000",
};

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function git(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const result = await runGit(args, {
    cwd,
    timeoutMs: 120_000,
    env,
  });

  return result.stdout.trim();
}

async function gitSucceeds(cwd: string, args: string[]): Promise<boolean> {
  const result = await runGit(args, { cwd, allowFailure: true });

  return result.exitCode === 0;
}

async function gitPipe(
  cwd: string,
  args: string[],
  io: {
    stdinText?: string;
    stdinFile?: string;
    stdoutFile?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<string> {
  return runVcsProcess(
    "git",
    args,
    async () => {
      const child = spawn("git", args, {
        cwd,
        env: {
          ...sanitizeInheritedChildProcessEnv({ env: process.env }),
          ...io.env,
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        timeout: 5 * 60_000,
      });

      let stdout = "";
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (text: string) => {
        stderr += text;
      });

      const exited = new Promise<void>((resolveExit, rejectExit) => {
        child.on("error", rejectExit);
        child.on("close", (code) => {
          if (code === 0) resolveExit();
          else
            rejectExit(
              new Error(
                `git ${args[0]} failed: ${stderr.trim() || `exit ${code}`}`,
              ),
            );
        });
      });

      const output =
        io.stdoutFile === undefined
          ? new Promise<void>((resolveOutput) => {
              child.stdout.setEncoding("utf8");
              child.stdout.on("data", (text: string) => {
                stdout += text;
              });
              child.stdout.on("end", () => resolveOutput());
            })
          : pipeline(child.stdout, createWriteStream(io.stdoutFile));

      const input =
        io.stdinFile !== undefined
          ? pipeline(createReadStream(io.stdinFile), child.stdin)
          : new Promise<void>((resolveInput) => {
              child.stdin.end(io.stdinText ?? "", () => resolveInput());
            });

      await Promise.all([exited, output, input]);

      return stdout;
    },
    { priority: "background" },
  );
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

type RefIdentityScope =
  | { kind: "copy" }
  | { kind: "source"; threadId: string }
  | { kind: "origin-checkout" };

interface GitRefState extends CopyRef {
  objectType: string;
  symbolic: string;
}

function assertRefOwner(threadId: string): void {
  if (!/^[A-Za-z0-9_-]+$/u.test(threadId))
    throw new Error("Invalid temporary-copy ref owner");
}

function isOwnedRef(
  name: string,
  scope: RefIdentityScope,
  oid?: string,
): boolean {
  if (scope.kind === "origin-checkout")
    return name === SENT_REF || name === SENT_INDEX_REF;

  if (scope.kind === "source") {
    assertRefOwner(scope.threadId);

    return name.startsWith(`refs/omnyo/temporary-copy/${scope.threadId}/`);
  }

  if (name === UNSAVED_REF || name === FROM_ORIGIN_REF) return true;

  const kept = /^refs\/omnyo\/from-origin@([0-9a-f]{12})$/u.exec(name)?.[1];

  if (kept !== undefined) {
    if (oid !== undefined && !oid.startsWith(kept))
      throw new Error("Invalid owned ref history");

    return true;
  }

  const stash = /^refs\/omnyo\/stash-entry\/([0-9a-f]{40}|[0-9a-f]{64})$/u.exec(
    name,
  )?.[1];

  if (stash !== undefined) {
    if (oid !== undefined && oid !== stash)
      throw new Error("Invalid owned ref history");

    return true;
  }

  if (/^refs\/omnyo\/(?:stash-entry\/|unsaved\/|from-origin[/@])/u.test(name))
    throw new Error("Invalid owned ref namespace");

  return false;
}

async function gitRefStates(cwd: string): Promise<GitRefState[]> {
  const output = await git(cwd, [
    "for-each-ref",
    "--format=%(objectname)%09%(refname)%09%(objecttype)%09%(symref)",
  ]);

  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha, name, objectType, symbolic = "", ...extra] = line.split("\t");

      if (
        sha === undefined ||
        name === undefined ||
        objectType === undefined ||
        extra.length !== 0 ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)
      )
        throw new Error("Invalid Git ref metadata");

      return { sha, name, objectType, symbolic };
    });
}

async function validatedRefStates(
  cwd: string,
  scope: RefIdentityScope,
): Promise<GitRefState[]> {
  const refs = await gitRefStates(cwd);

  for (const ref of refs) {
    if (
      isOwnedRef(ref.name, scope, ref.sha) &&
      (ref.symbolic !== "" || ref.objectType !== "commit")
    )
      throw new Error(
        "Invalid or symbolic owned ref; existing refs were preserved",
      );
  }

  return refs;
}

/** Hash only bytes actually present. A partial target is reusable only
 * when its entire contents match the same prefix on the source. */
export async function relayDigest(
  file: string,
  length?: number,
): Promise<FileDigest | null> {
  try {
    const size = (await stat(file)).size;

    if (length === undefined || size <= length) return await digestFile(file);
    const hash = createHash("sha256");
    await pipeline(createReadStream(file, { end: length - 1 }), hash);

    return { size: length, sha256: hash.digest("hex") };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export async function digestFile(file: string): Promise<FileDigest> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);

  return { size: (await stat(file)).size, sha256: hash.digest("hex") };
}

async function requireDigest(
  file: string,
  expected: FileDigest,
): Promise<void> {
  const actual = await digestFile(file);

  if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
    throw new Error(
      "The copied pack does not match its checksum; nothing was changed.",
    );
  }
}

async function packObjectCount(file: string): Promise<number> {
  const handle = await open(file, "r");

  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, 12, 0);

    if (bytesRead < 12 || header.toString("latin1", 0, 4) !== "PACK") {
      throw new Error("The copied file is not a git pack.");
    }

    return header.readUInt32BE(8);
  } finally {
    await handle.close();
  }
}

async function indexPack(
  cwd: string,
  packFile: string,
  check: "--strict" | "--fsck-objects",
): Promise<string | null> {
  if ((await packObjectCount(packFile)) === 0) return null;

  const output = await gitPipe(
    cwd,
    ["index-pack", check, `--keep=${KEEP_MARKER}`, "--stdin"],
    { stdinFile: packFile },
  );

  const hash = /^keep\t([0-9a-f]+)$/mu.exec(output)?.[1];

  if (hash === undefined) return null;

  return join(await packDirectory(cwd), `pack-${hash}.keep`);
}

async function packDirectory(cwd: string): Promise<string> {
  return resolve(
    cwd,
    await git(cwd, ["rev-parse", "--git-path", "objects/pack"]),
  );
}

async function releaseKeep(keepFile: string | null): Promise<void> {
  if (keepFile !== null) await rm(keepFile, { force: true });
}

async function releaseStaleKeeps(cwd: string, now: number): Promise<void> {
  const directory = await packDirectory(cwd);
  let entries: string[];

  try {
    entries = await readdir(directory);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.endsWith(".keep")) continue;
    const file = join(directory, entry);

    try {
      const [info, contents] = await Promise.all([
        stat(file),
        readFile(file, "utf8"),
      ]);

      if (
        contents.trim() === KEEP_MARKER &&
        now - info.mtimeMs > STALE_KEEP_MS
      ) {
        await rm(file, { force: true });
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
}

export async function resolveBaseCommit(
  sourcePath: string,
  selection: CopyBranchSelection,
): Promise<string> {
  if (selection.kind === "named") {
    const safeName = assertSafeGitRefArgument(selection.name, "branch name");

    return git(
      sourcePath,
      ["rev-parse", "--verify", "--end-of-options", `${safeName}^{commit}`],
      /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(safeName)
        ? { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" }
        : undefined,
    );
  }

  const refs = await readDefaultBranchRefs(sourcePath);

  const base =
    resolveDefaultBaseBranch({
      defaultBranch: refs.defaultBranch ?? null,
      defaultBranchRelation: refs.defaultBranchRelation ?? null,
      originDefaultBranch: refs.originDefaultBranch ?? null,
    }) ?? "HEAD";

  return git(sourcePath, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`,
  ]);
}

export async function writeSnapshotPack(args: {
  sourcePath: string;
  commit: string;
  packFile: string;
  includeLocalEdits?: boolean;
}): Promise<FileDigest & { workspace?: WorkspaceSnapshot }> {
  if (args.includeLocalEdits !== undefined) {
    return withWorkspace(
      {
        ...args,
        includeLocalEdits: args.includeLocalEdits,
        isolateIn: dirname(args.packFile),
      },
      async (trees, env) => {
        const { objects, workspace } = await snapshotObjects(
          args.sourcePath,
          args.commit,
          trees,
          env,
        );

        await gitPipe(args.sourcePath, ["pack-objects", "--stdout", "-q"], {
          stdinText: [...objects].join("\n") + "\n",
          stdoutFile: args.packFile,
          env,
        });

        return { ...(await digestFile(args.packFile)), workspace };
      },
    );
  }

  const tree = await git(args.sourcePath, [
    "rev-parse",
    `${args.commit}^{tree}`,
  ]);

  const listing = await gitPipe(
    args.sourcePath,
    ["ls-tree", "-r", "-t", args.commit],
    {},
  );

  const objects = listing
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const [type, sha] = (line.split("\t")[0] ?? "").split(" ").slice(1);

      return type === "commit" || sha === undefined ? [] : [sha];
    });

  await mkdir(dirname(args.packFile), { recursive: true });
  await gitPipe(args.sourcePath, ["pack-objects", "--stdout", "-q"], {
    stdinText: `${[args.commit, tree, ...objects].join("\n")}\n`,
    stdoutFile: args.packFile,
  });

  return digestFile(args.packFile);
}

export async function verifySnapshot(args: {
  sourcePath: string;
  branch: CopyBranchSelection;
  commit: string;
  includeLocalEdits: boolean;
  workspace: WorkspaceSnapshot;
  isolateIn: string;
}) {
  if ((await resolveBaseCommit(args.sourcePath, args.branch)) !== args.commit) {
    throw new Error("The selected source commit changed during the transfer.");
  }

  await withWorkspace(args, async (trees) =>
    requireMatchingTrees(trees, args.workspace),
  );
}

export async function readChunk(
  file: string,
  offset: number,
  length: number,
): Promise<{ dataBase64: string; sha256: string }> {
  const handle = await open(file, "r");

  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    const chunk = buffer.subarray(0, bytesRead);

    return { dataBase64: chunk.toString("base64"), sha256: sha256(chunk) };
  } finally {
    await handle.close();
  }
}

export async function appendChunk(args: {
  file: string;
  offset: number;
  dataBase64: string;
  sha256: string;
}): Promise<void> {
  const chunk = Buffer.from(args.dataBase64, "base64");

  if (sha256(chunk) !== args.sha256) {
    throw new Error("A copied chunk does not match its checksum.");
  }

  await mkdir(dirname(args.file), { recursive: true });
  const handle = await open(args.file, args.offset === 0 ? "w" : "r+");

  try {
    await handle.truncate(args.offset);
    await handle.write(chunk, 0, chunk.length, args.offset);
  } finally {
    await handle.close();
  }
}

export async function materializeCopy(args: {
  packFile: string;
  digest: FileDigest;
  copyPath: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  workspace?: WorkspaceSnapshot;
}): Promise<void> {
  await requireDigest(args.packFile, args.digest);
  await mkdir(dirname(args.copyPath), { recursive: true });
  await mkdir(args.copyPath);

  try {
    await git(args.copyPath, ["init", "-q"]);

    const keepFile = await indexPack(
      args.copyPath,
      args.packFile,
      "--fsck-objects",
    );

    try {
      await writeFile(
        join(args.copyPath, ".git", "shallow"),
        `${args.baseCommit}\n`,
      );
      await git(args.copyPath, [
        "update-ref",
        `refs/heads/${args.baseRef}`,
        args.baseCommit,
      ]);
      await git(args.copyPath, [
        "update-ref",
        `refs/heads/${args.branch}`,
        args.baseCommit,
      ]);
    } finally {
      await releaseKeep(keepFile);
    }

    const safeBranch = assertSafeGitRefArgument(args.branch, "branch name");
    await git(args.copyPath, [
      ...WITHOUT_HOOKS,
      "checkout",
      "-q",
      safeBranch,
      "--",
    ]);

    if (args.workspace !== undefined) {
      const workspace = args.workspace;
      await git(args.copyPath, [
        ...WITHOUT_HOOKS,
        "read-tree",
        "--reset",
        "-u",
        workspace.workTree,
      ]);
      await git(args.copyPath, [
        ...WITHOUT_HOOKS,
        "read-tree",
        workspace.indexTree,
      ]);
      await withWorkspace(
        {
          sourcePath: args.copyPath,
          commit: args.baseCommit,
          includeLocalEdits: true,
        },
        async (trees) => requireMatchingTrees(trees, workspace),
      );
    }
  } catch (error) {
    await rm(args.copyPath, { recursive: true, force: true });
    throw error;
  }
}

export async function recordUnsavedWork(
  copyPath: string,
): Promise<string | null> {
  const head = await git(copyPath, ["rev-parse", "HEAD"]);

  return withWorkspace(
    { sourcePath: copyPath, commit: head, includeLocalEdits: true },
    async (trees, env) => {
      const base = await git(copyPath, ["rev-parse", head + "^{tree}"]);

      if (trees.indexTree === base && trees.workTree === base) return null;
      await snapshotObjects(copyPath, head, trees, env);

      const save = (tree: string, message: string, index?: string) =>
        git(
          copyPath,
          [
            ...WITHOUT_HOOKS,
            "-c",
            "commit.gpgsign=false",
            "commit-tree",
            tree,
            "-p",
            head,
            ...(index === undefined ? [] : ["-p", index]),
            "-m",
            message,
          ],
          { ...env, ...SYNTHETIC_IDENTITY },
        );

      const index =
        trees.indexTree === base
          ? undefined
          : await save(trees.indexTree, "Temporary copy index");

      const commit = await save(
        trees.workTree,
        "Unsaved work from a temporary copy",
        index,
      );

      await validatedRefStates(copyPath, { kind: "copy" });
      await git(copyPath, [
        ...WITHOUT_HOOKS,
        "update-ref",
        "--no-deref",
        UNSAVED_REF,
        commit,
      ]);

      return commit;
    },
  );
}

export async function listCopyRefs(
  copyPath: string,
  baseRef: string,
  baseCommit: string,
): Promise<CopyRef[]> {
  const states = await validatedRefStates(copyPath, { kind: "copy" });
  const refs: CopyRef[] = [];

  for (const ref of states) {
    const name = ref.name;

    if (name !== `refs/heads/${baseRef}` || ref.sha !== baseCommit)
      refs.push({ name, sha: ref.sha });
  }

  const newestStash = refs.find((ref) => ref.name === "refs/stash")?.sha;

  if (newestStash !== undefined) {
    const stashes = await git(copyPath, ["stash", "list", "--format=%H"]);

    for (const sha of new Set(stashes.split("\n"))) {
      if (sha === "" || sha === newestStash) continue;
      refs.push({ name: `${STASH_ENTRY_PREFIX}${sha}`, sha });
    }
  }

  const head = await runGit(["rev-parse", "--verify", "-q", "HEAD"], {
    cwd: copyPath,
    allowFailure: true,
  });

  if (head.exitCode === 0 && head.stdout.trim() !== "") {
    refs.push({ name: "HEAD", sha: head.stdout.trim() });
  }

  return refs;
}

export async function listSideRefShas(args: {
  sourcePath: string;
  threadId: string;
}): Promise<string[]> {
  const scope: RefIdentityScope = { kind: "source", threadId: args.threadId };
  const states = await validatedRefStates(args.sourcePath, scope);

  return [
    ...new Set(
      states
        .filter((ref) => isOwnedRef(ref.name, scope, ref.sha))
        .map((ref) => ref.sha),
    ),
  ];
}

export async function writeCopyBackPack(args: {
  copyPath: string;
  baseCommit: string;
  refs: readonly CopyRef[];
  haves: readonly string[];
  packFile: string;
}): Promise<FileDigest> {
  const tips = [...new Set(args.refs.map((ref) => ref.sha))];
  const haves = await presentCommits(args.copyPath, args.haves);
  await mkdir(dirname(args.packFile), { recursive: true });
  await gitPipe(args.copyPath, ["pack-objects", "--revs", "--stdout", "-q"], {
    stdinText: `${[...tips, ...[args.baseCommit, ...haves].map((sha) => `^${sha}`)].join("\n")}\n`,
    stdoutFile: args.packFile,
  });

  return digestFile(args.packFile);
}

async function presentCommits(
  cwd: string,
  shas: readonly string[],
): Promise<string[]> {
  if (shas.length === 0) return [];

  const output = await gitPipe(cwd, ["cat-file", "--batch-check"], {
    stdinText: `${shas.map((sha) => `${sha}^{commit}`).join("\n")}\n`,
  });

  return output
    .split("\n")
    .filter((line) => / commit \d+$/u.test(line))
    .map((line) => line.split(" ")[0] ?? "")
    .filter((sha) => sha !== "");
}

export function sideRefName(threadId: string, refName: string): string {
  const short =
    refName === "HEAD"
      ? "HEAD"
      : isOwnedRef(refName, { kind: "copy" })
        ? refName.slice("refs/omnyo/".length)
        : refName.startsWith("refs/")
          ? refName.slice("refs/".length)
          : refName;

  const leaf = short.replaceAll("%", "%25").replaceAll("/", "%2F");

  return `refs/omnyo/temporary-copy/${threadId}/${leaf}`;
}

async function readFirstLine(file: string): Promise<string | null> {
  try {
    return (await readFile(file, "utf8")).split("\n")[0]?.trim() ?? null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function branchBusy(sourcePath: string, branch: string) {
  if ((await findWorktreeForBranch(sourcePath, branch)) !== null) return true;

  const commonDir = resolve(
    sourcePath,
    await git(sourcePath, ["rev-parse", "--git-common-dir"]),
  );

  let linked: string[];

  try {
    linked = await readdir(join(commonDir, "worktrees"));
  } catch (error) {
    if (!isMissing(error)) throw error;
    linked = [];
  }

  const gitDirs = [
    commonDir,
    ...linked.map((name) => join(commonDir, "worktrees", name)),
  ];

  for (const gitDir of gitDirs) {
    for (const marker of ["rebase-merge", "rebase-apply"]) {
      const headName = await readFirstLine(join(gitDir, marker, "head-name"));

      if (headName === `refs/heads/${branch}`) return true;
    }
  }

  return false;
}

async function isAncestor(cwd: string, ancestor: string, descendant: string) {
  return gitSucceeds(cwd, [
    "merge-base",
    "--is-ancestor",
    ancestor,
    descendant,
  ]);
}

async function readRef(cwd: string, ref: string): Promise<string | null> {
  const result = await runGit(["rev-parse", "--verify", "-q", ref], {
    cwd,
    allowFailure: true,
  });

  return result.exitCode === 0 && result.stdout.trim() !== ""
    ? result.stdout.trim()
    : null;
}

async function writeSideRef(cwd: string, ref: string, sha: string) {
  const current = await readRef(cwd, ref);

  if (current === sha) return;

  if (current !== null && !(await isAncestor(cwd, current, sha))) {
    const kept = `${ref}@${current.slice(0, 12)}`;

    if ((await readRef(cwd, kept)) === null) {
      await git(cwd, ["update-ref", kept, current, ""]);
    }
  }

  await git(cwd, ["update-ref", ref, sha, current ?? ""]);
}

async function replaceRef(cwd: string, ref: string, sha: string) {
  const current = await readRef(cwd, ref);

  if (current !== sha) await git(cwd, ["update-ref", ref, sha, current ?? ""]);
}

export async function applyCopyBack(args: {
  sourcePath: string;
  packFile: string;
  digest: FileDigest;
  threadId: string;
  branch: string;
  baseCommit: string;
  refs: readonly CopyRef[];
}): Promise<{ sideRefs: CopyRef[]; branchUpdated: boolean }> {
  await requireDigest(args.packFile, args.digest);
  assertRefOwner(args.threadId);
  await releaseStaleKeeps(args.sourcePath, Date.now());
  const keepFile = await indexPack(args.sourcePath, args.packFile, "--strict");
  const sideRefs: CopyRef[] = [];

  try {
    for (const ref of args.refs) {
      await git(args.sourcePath, [
        "rev-list",
        "--objects",
        "--quiet",
        ref.sha,
        "--not",
        args.baseCommit,
      ]);
    }

    for (const ref of args.refs) {
      const name = sideRefName(args.threadId, ref.name);

      const write = ref.name === UNSAVED_REF ? replaceRef : writeSideRef;

      await write(args.sourcePath, name, ref.sha);
      sideRefs.push({ name, sha: ref.sha });
    }
  } finally {
    await releaseKeep(keepFile);
  }

  const tip = args.refs.find((ref) => ref.name === `refs/heads/${args.branch}`);
  let branchUpdated = false;

  if (tip !== undefined && !(await branchBusy(args.sourcePath, args.branch))) {
    const branchRef = `refs/heads/${args.branch}`;
    const current = await readRef(args.sourcePath, branchRef);

    if (current === tip.sha) {
      branchUpdated = true;
    } else if (
      current === null ||
      (await isAncestor(args.sourcePath, current, tip.sha))
    ) {
      branchUpdated = await gitSucceeds(args.sourcePath, [
        "update-ref",
        branchRef,
        tip.sha,
        current ?? "",
      ]);
    }
  }

  return { sideRefs, branchUpdated };
}

export async function confirmCopyBack(args: {
  sourcePath: string;
  threadId: string;
  baseCommit: string;
  refs: readonly CopyRef[];
}): Promise<boolean> {
  const states = await validatedRefStates(args.sourcePath, {
    kind: "source",
    threadId: args.threadId,
  });

  for (const ref of args.refs) {
    if (
      states.find((row) => row.name === sideRefName(args.threadId, ref.name))
        ?.sha !== ref.sha
    ) {
      return false;
    }

    if (
      !(await gitSucceeds(args.sourcePath, [
        "rev-list",
        "--objects",
        "--quiet",
        ref.sha,
        "--not",
        args.baseCommit,
      ]))
    ) {
      return false;
    }
  }

  return true;
}

export function copiesRoot(dataDir: string): string {
  return join(dataDir, "copies");
}

export function relayRoot(dataDir: string): string {
  return join(dataDir, "relay");
}

export function insideRoot(root: string, path: string): boolean {
  const child = relative(resolve(root), resolve(path));

  return (
    child !== "" &&
    !child.startsWith("..") &&
    !child.startsWith(sep) &&
    !isAbsolute(child)
  );
}

export function requireCopyPath(dataDir: string, path: string): void {
  if (!insideRoot(copiesRoot(dataDir), path)) {
    throw new Error(`Refusing to touch ${path}: it is not a temporary copy.`);
  }
}

export async function copyExists(args: {
  dataDir: string;
  path: string;
}): Promise<boolean> {
  requireCopyPath(args.dataDir, args.path);

  try {
    await stat(args.path);

    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

export async function removeCopy(args: {
  dataDir: string;
  path: string;
  confirmed?: {
    baseRef: string;
    baseCommit: string;
    refs: readonly CopyRef[];
    unsaved: string | null;
  };
}) {
  requireCopyPath(args.dataDir, args.path);

  if (args.confirmed !== undefined) {
    const { baseRef, baseCommit, refs, unsaved } = args.confirmed;
    const current = await recordUnsavedWork(args.path);
    const actual = await listCopyRefs(args.path, baseRef, baseCommit);

    if (
      current !== unsaved ||
      actual.length !== refs.length ||
      actual.some(
        (ref, i) => ref.name !== refs[i]?.name || ref.sha !== refs[i]?.sha,
      )
    ) {
      throw new Error(
        "The temporary copy changed after confirmation. Kept it for recovery.",
      );
    }
  }

  await rm(args.path, { recursive: true, force: true });
}

export function originCheckoutsRoot(dataDir: string): string {
  return join(dataDir, "origin-checkouts");
}

function requireOriginCheckoutPath(dataDir: string, path: string): void {
  if (!insideRoot(originCheckoutsRoot(dataDir), path)) {
    throw new Error(
      `Refusing to touch ${path}: it is not a temporary copy's checkout.`,
    );
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);

    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function originCheckoutPath(dataDir: string, threadId: string): string {
  const path = join(originCheckoutsRoot(dataDir), threadId);
  requireOriginCheckoutPath(dataDir, path);

  return path;
}

function lockReason(threadId: string): string {
  return `omnyo temporary copy ${threadId}`;
}

async function comparablePath(path: string): Promise<string> {
  for (const candidate of [path, dirname(path)]) {
    try {
      const real = await realpath(candidate);

      return candidate === path ? real : join(real, basename(path));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  return resolve(path);
}

async function findLinkedWorktree(
  sourcePath: string,
  path: string,
): Promise<{ head: string | null; locked: boolean } | null> {
  const target = await comparablePath(path);
  const entries = await listGitWorktreesWithHead(sourcePath);

  for (const entry of entries) {
    if ((await comparablePath(entry.path)) !== target) {
      continue;
    }

    return {
      head: entry.head,
      locked: entry.locked,
    };
  }

  return null;
}

async function locateOriginCheckout(args: {
  dataDir: string;
  sourcePath: string;
  threadId: string;
}) {
  assertRefOwner(args.threadId);
  const flatPath = originCheckoutPath(args.dataDir, args.threadId);
  const cowTargetPath = join(flatPath, "workspace");

  const [flat, cow] = await Promise.all([
    findLinkedWorktree(args.sourcePath, flatPath),
    findLinkedWorktree(args.sourcePath, cowTargetPath),
  ]);

  if (flat && cow)
    throw new Error("Ambiguous origin checkouts. Kept both for recovery.");
  const path = cow ? cowTargetPath : flatPath;
  const linked = cow ?? flat;

  if (
    (await exists(flatPath)) &&
    (!linked || !(await exists(join(path, ".git"))))
  ) {
    throw new Error(
      "The origin checkout is no longer registered or is incomplete. Kept it for recovery.",
    );
  }

  return { flatPath, cowTargetPath, path, linked, cow };
}

async function requireTrustedSetup(path: string) {
  for (const hook of [".omnyo-env-setup.sh", ".bb-env-setup.sh"]) {
    const file = await lstat(join(path, hook)).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });

    if (
      file !== null &&
      (!file.isFile() ||
        !(await gitSucceeds(path, ["ls-files", "--error-unmatch", "--", hook])))
    ) {
      throw new Error(
        "Kept the origin checkout because it contains an untrusted setup hook.",
      );
    }
  }
}

async function requireReusableCheckout(path: string) {
  if (!(await exists(path))) return;
  await Promise.all([assertStableGitState(path), requireTrustedSetup(path)]);

  if ((await leftoverChanges(path)).length > 0) {
    throw new Error(
      `The earlier step left uncommitted changes in ${path}. Commit or recover them before continuing.`,
    );
  }
}

async function keepStepCommits(
  sourcePath: string,
  threadId: string,
  head: string | null,
): Promise<{ ref: string; added: boolean } | null> {
  if (head === null) return null;

  const holder = await git(sourcePath, [
    "for-each-ref",
    "--contains",
    head,
    "--count=1",
    "--format=%(refname)",
  ]);

  if (holder !== "") return { ref: holder, added: false };

  const ref = sideRefName(threadId, "origin-HEAD");
  await writeSideRef(sourcePath, ref, head);

  return { ref, added: true };
}

async function keepBeforeDiscarding(
  sourcePath: string,
  threadId: string,
  head: string | null,
): Promise<string | null> {
  const kept = await keepStepCommits(sourcePath, threadId, head);

  return kept?.added === true ? kept.ref : null;
}

export async function prepareOriginCheckout(args: {
  dataDir: string;
  sourcePath: string;
  threadId: string;
  head: string;
  unsaved: string | null;
  baseCommit?: string;
}): Promise<{ path: string; kept: string | null }> {
  const location = await locateOriginCheckout(args);
  const { flatPath, cowTargetPath, linked } = location;
  let { path } = location;

  if (linked) await requireReusableCheckout(path);

  if (
    args.baseCommit !== undefined &&
    !(await gitSucceeds(args.sourcePath, [
      "diff",
      "--quiet",
      args.baseCommit,
      args.unsaved ?? args.head,
      "--",
      ".omnyo-env-setup.sh",
      ".bb-env-setup.sh",
      ".omnyo-env-teardown.sh",
      ".bb-env-teardown.sh",
    ]))
  ) {
    throw new Error(
      "The lifecycle hooks changed in this copy. Recover the changes before running an origin step.",
    );
  }

  const kept = await keepBeforeDiscarding(
    args.sourcePath,
    args.threadId,
    linked?.head ?? null,
  );

  if (linked !== null && (await exists(join(path, ".git")))) {
    if (!linked.locked) {
      await git(args.sourcePath, [
        "worktree",
        "lock",
        "--reason",
        lockReason(args.threadId),
        path,
      ]);
    }
  } else {
    const cowEngine = new CowWorkspaceEngine({
      cowRoot: join(args.dataDir, "cow-workspaces"),
    });

    const compatibleBase = args.unsaved
      ? null
      : await cowEngine.findCompatibleBase({
          sourcePath: args.sourcePath,
          targetCommit: args.head,
          prepareDependencies: "auto",
          requirePreparedBase: true,
        });

    if (compatibleBase) {
      await mkdir(originCheckoutsRoot(args.dataDir), { recursive: true });
      path = cowTargetPath;
      await cowEngine.forkWorkspace({
        sourcePath: args.sourcePath,
        targetPath: cowTargetPath,
        branchName: "HEAD",
        baseRef: args.head,
        branchMode: "detach",
        basePolicy: "require-existing",
        requirePreparedBase: true,
        allowIncrementalSetup: false,
        disableGitHooks: true,
      });
      await git(args.sourcePath, [
        ...WITHOUT_HOOKS,
        "worktree",
        "lock",
        "--reason",
        lockReason(args.threadId),
        cowTargetPath,
      ]);
    } else {
      await mkdir(originCheckoutsRoot(args.dataDir), { recursive: true });
      path = flatPath;
      await git(args.sourcePath, [
        ...WITHOUT_HOOKS,
        "worktree",
        "add",
        "--force",
        "--force",
        "--lock",
        "--reason",
        lockReason(args.threadId),
        "--detach",
        "--quiet",
        flatPath,
        args.head,
      ]);
    }
  }

  await git(path, [...WITHOUT_HOOKS, "clean", "-fd", "--quiet"]);
  await git(path, [
    ...WITHOUT_HOOKS,
    "checkout",
    "--detach",
    "--force",
    "--quiet",
    args.unsaved ?? args.head,
  ]);

  const index =
    args.unsaved === null ? null : await readRef(path, args.unsaved + "^2");

  if (args.unsaved !== null) {
    await git(path, [
      ...WITHOUT_HOOKS,
      "reset",
      "--mixed",
      "--quiet",
      args.head,
    ]);

    if (index !== null) await git(path, [...WITHOUT_HOOKS, "read-tree", index]);
  }

  await git(path, [
    ...WITHOUT_HOOKS,
    "update-ref",
    "--no-deref",
    SENT_INDEX_REF,
    index ?? args.head,
  ]);
  await git(path, [
    ...WITHOUT_HOOKS,
    "update-ref",
    "--no-deref",
    SENT_REF,
    args.unsaved ?? args.head,
  ]);

  await requireTrustedSetup(path);

  return { path, kept };
}

function statusPaths(output: string): string[] {
  const fields = output.split("\0");
  const paths: string[] = [];

  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";

    if (field.length < 4) continue;

    paths.push(field.slice(3));

    if (/^(?:[RC].|.[RC])/u.test(field)) index += 1;
  }

  return paths;
}

async function pathsDifferingFrom(
  cwd: string,
  treeish: string,
): Promise<string[]> {
  const gitPath = async (name: string) =>
    resolve(cwd, await git(cwd, ["rev-parse", "--git-path", name]));

  const indexFile = await gitPath(COMPARE_INDEX);
  const env = { GIT_INDEX_FILE: indexFile };

  await rm(`${indexFile}.lock`, { force: true });
  await copyFile(await gitPath("index"), indexFile);

  try {
    await git(cwd, ["read-tree", "--reset", "-i", treeish], env);
    await git(cwd, ["update-index", "-q", "--refresh"], env);

    const modified = await gitPipe(cwd, ["diff-files", "--name-only", "-z"], {
      env,
    });

    const added = await gitPipe(
      cwd,
      ["ls-files", "--others", "--exclude-standard", "-z"],
      { env },
    );

    return `${modified}${added}`.split("\0").filter((path) => path !== "");
  } finally {
    await rm(indexFile, { force: true });
  }
}

async function leftoverChanges(path: string): Promise<string[]> {
  const uncommitted = statusPaths(
    await gitPipe(
      path,
      [
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=normal",
      ],
      {},
    ),
  );

  const states = await validatedRefStates(path, { kind: "origin-checkout" });
  const sent = states.find((row) => row.name === SENT_REF)?.sha;
  const sentIndex = states.find((row) => row.name === SENT_INDEX_REF)?.sha;

  if (uncommitted.length === 0 || sent === undefined) {
    return uncommitted.slice(0, MAX_LISTED_CHANGES);
  }

  const differing = await pathsDifferingFrom(path, sent);
  const differingFiles = new Set(differing);

  if (
    sentIndex === undefined ||
    !(await gitSucceeds(path, ["diff-index", "--cached", "--quiet", sentIndex]))
  ) {
    for (const file of (
      await gitPipe(
        path,
        ["diff-index", "--cached", "--name-only", "-z", "HEAD"],
        {},
      )
    ).split("\0")) {
      if (file !== "") differingFiles.add(file);
    }
  }

  return uncommitted
    .filter((entry) =>
      entry.endsWith("/")
        ? differing.some((changed) => changed.startsWith(entry))
        : differingFiles.has(entry),
    )
    .slice(0, MAX_LISTED_CHANGES);
}

export async function readOriginCheckout(args: {
  dataDir: string;
  sourcePath: string;
  threadId: string;
  base: string;
}): Promise<{
  head: string;
  changes: string[];
  newCommits: boolean;
  keptAt: string | null;
} | null> {
  const { path, linked } = await locateOriginCheckout(args);

  if (linked === null || linked.head === null) return null;

  const head = linked.head;
  const newCommits = !(await isAncestor(args.sourcePath, head, args.base));

  const kept = newCommits
    ? await keepStepCommits(args.sourcePath, args.threadId, head)
    : null;

  const changes = (await exists(join(path, ".git")))
    ? await leftoverChanges(path)
    : [];

  return { head, changes, newCommits, keptAt: kept?.ref ?? null };
}

export async function writeOriginPack(args: {
  sourcePath: string;
  tip: string;
  base: string;
  packFile: string;
}): Promise<FileDigest> {
  await mkdir(dirname(args.packFile), { recursive: true });
  await gitPipe(args.sourcePath, ["pack-objects", "--revs", "--stdout", "-q"], {
    stdinText: `${args.tip}\n^${args.base}\n`,
    stdoutFile: args.packFile,
  });

  return digestFile(args.packFile);
}

async function filesAlreadyMatch(cwd: string, tip: string): Promise<boolean> {
  const indexMatches =
    (await gitSucceeds(cwd, ["diff-index", "--cached", "--quiet", "HEAD"])) ||
    (await gitSucceeds(cwd, ["diff-index", "--cached", "--quiet", tip]));

  return indexMatches && (await pathsDifferingFrom(cwd, tip)).length === 0;
}

export async function applyOriginPack(args: {
  copyPath: string;
  packFile: string;
  digest: FileDigest;
  tip: string;
  expectedHead: string;
}): Promise<{ fastForwarded: boolean }> {
  await requireDigest(args.packFile, args.digest);

  const keepFile = await indexPack(
    args.copyPath,
    args.packFile,
    "--fsck-objects",
  );

  try {
    if (
      !(await gitSucceeds(args.copyPath, [
        "rev-list",
        "--objects",
        "--quiet",
        args.tip,
        "--not",
        "HEAD",
      ]))
    ) {
      throw new Error(INCOMPLETE_HISTORY);
    }

    const head = await git(args.copyPath, ["rev-parse", "HEAD"]);

    if (
      head === args.expectedHead &&
      (await isAncestor(args.copyPath, head, args.tip))
    ) {
      const merged = await gitSucceeds(args.copyPath, [
        ...WITHOUT_HOOKS,
        "merge",
        "--ff-only",
        "--quiet",
        args.tip,
      ]);

      if (merged && (await readRef(args.copyPath, "HEAD")) === args.tip) {
        return { fastForwarded: true };
      }

      if (await filesAlreadyMatch(args.copyPath, args.tip)) {
        await git(args.copyPath, [
          ...WITHOUT_HOOKS,
          "reset",
          "--mixed",
          "--quiet",
          args.tip,
        ]);

        return { fastForwarded: true };
      }
    }

    await writeSideRef(args.copyPath, FROM_ORIGIN_REF, args.tip);

    return { fastForwarded: false };
  } finally {
    await releaseKeep(keepFile);
  }
}

export async function removeOriginCheckout(args: {
  dataDir: string;
  sourcePath: string;
  threadId: string;
}): Promise<{ kept: string | null }> {
  const {
    flatPath,
    cowTargetPath,
    linked,
    cow: cowLinked,
    path,
  } = await locateOriginCheckout(args);

  if (linked) await requireReusableCheckout(path);

  const cowMeta = cowLinked
    ? await readInstanceMountMetadataForWorktree(cowTargetPath)
    : null;

  const kept = await keepBeforeDiscarding(
    args.sourcePath,
    args.threadId,
    linked?.head ?? null,
  );

  if (cowMeta !== null) {
    if (cowLinked?.locked) {
      await gitSucceeds(args.sourcePath, [
        ...WITHOUT_HOOKS,
        "worktree",
        "unlock",
        cowTargetPath,
      ]);
    }

    const engine = new CowWorkspaceEngine({ cowRoot: cowMeta.cowRoot });
    await engine.retireWorkspace({
      targetOrId: cowMeta.instanceId,
      force: true,
    });
    await rm(flatPath, { recursive: true, force: true });

    return { kept };
  }

  if (linked !== null) {
    await git(args.sourcePath, [
      ...WITHOUT_HOOKS,
      "worktree",
      "remove",
      "--force",
      "--force",
      cowLinked !== null ? cowTargetPath : flatPath,
    ]);
  }

  await rm(flatPath, { recursive: true, force: true });

  return { kept };
}

export async function sweepRelay(
  dataDir: string,
  maxAgeMs: number,
  now: number,
) {
  const root = relayRoot(dataDir);
  let entries: string[];

  try {
    entries = await readdir(root);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.endsWith(".pack")) continue;
    const file = join(root, entry);

    try {
      const info = await stat(file);

      if (now - info.mtimeMs > maxAgeMs) await rm(file, { force: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
}
