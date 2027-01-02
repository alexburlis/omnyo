import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  getCurrentBranch,
  getGitCommonDir,
  findWorktreeForBranch,
  hasRef,
  runGit,
} from "omnyo-environment-provider-host/git";
import {
  tryWithCheckoutMutationLock,
  runGitWithWorktreeMetadataLock,
} from "omnyo-environment-provider-host/locks";
import type {
  RepositoryRequest,
  RepositoryResult,
  PinnedRepository,
} from "@omnyo/plugin-sdk/environment-provider";
import {
  hasUnpreservedIgnoredFiles,
  type CowWorkspaceEngine,
  type CowWorkspaceInstance,
} from "omnyo-environment-provider-host/cow-workspace";
import {
  forkPreparedWorktree,
  recoverWorktreeImage,
} from "./automatic-worktree.js";
import { resolveWorktreeTargetPath } from "./paths.js";

class ReviewRequired extends Error {}

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ReviewRequired(reason);
}

function digest(parts: unknown) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function identity(p: string) {
  const stat = await fs.lstat(p, { bigint: true });
  check(stat.isDirectory(), "Use a repository directory, without a symlink.");

  return [p, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

async function ensureAbsent(target: string) {
  try {
    await fs.lstat(target);
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return;
    throw e;
  }

  throw new ReviewRequired(
    "This destination is already occupied. Nothing was replaced.",
  );
}

function pathKey(value: string) {
  const key = path.resolve(value).normalize("NFC");

  return process.platform === "linux" ? key : key.toLowerCase();
}

function distinct(paths: string[]) {
  const seen: string[] = [];

  for (const raw of paths) {
    const key = pathKey(raw);
    check(
      !seen.some(
        (p) =>
          p === key ||
          p.startsWith(key + path.sep) ||
          key.startsWith(p + path.sep),
      ),
      "Select distinct, non-nested repository roots.",
    );
    seen.push(key);
  }
}

type Draft = Extract<RepositoryRequest, { kind: "preview" }>["members"][number];

async function identifySource(
  source: string,
  remote: string,
  common: string,
  signal: AbortSignal,
) {
  const remoteUrl =
    remote === "local"
      ? "local"
      : (
          await runGit(["remote", "get-url", remote], { cwd: source, signal })
        ).stdout.trim();

  return digest([
    await identity(source),
    await identity(common),
    remote,
    remoteUrl,
  ]);
}

async function preview(
  member: Draft,
  dataDir: string,
  signal: AbortSignal,
): Promise<PinnedRepository> {
  const { source, base, remote, branch } = member;
  check(
    path.isAbsolute(source) &&
      path.resolve(source) === source &&
      (await fs.realpath(source)) === source,
    "Select the real, absolute repository root.",
  );
  const opts = { cwd: source, signal };

  const git = async (...args: string[]) =>
    (await runGit(args, opts)).stdout.trim();

  check(
    (await git("rev-parse", "--show-toplevel")) === source,
    "Select the repository root.",
  );

  for (const value of [base, remote, branch])
    check(/^[\w][\w./-]*$/u.test(value), "Invalid Git name.");
  const common = await fs.realpath(await getGitCommonDir(source, { signal }));

  const ref =
    base === "HEAD"
      ? "HEAD"
      : remote === "local"
        ? base
        : "refs/remotes/" + remote + "/" + base;

  const pin = await git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  );

  const sourceIdentity = await identifySource(source, remote, common, signal);

  if (member.ownership === "adopt") {
    check(
      (await getCurrentBranch(source, { timeoutMs: 10000 })) === branch,
      "Confirm the current branch before adopting this checkout.",
    );

    return { ...member, sourceIdentity, path: source, pin };
  }

  await git("check-ref-format", "--branch", branch);
  check(
    !(await hasRef(source, "refs/heads/" + branch, { timeoutMs: 10000 })) &&
      !(await findWorktreeForBranch(source, branch, { timeoutMs: 10000 })),
    "Choose a new branch. Existing branches and checkouts are retained.",
  );

  const destination = resolveWorktreeTargetPath({
    dataDir,
    pathKey: "repo-" + member.id,
    sourcePath: source,
  });

  await ensureAbsent(destination);

  return { ...member, sourceIdentity, path: destination, pin };
}

async function proof(
  m: PinnedRepository,
  register: boolean,
  signal: AbortSignal,
  instance: CowWorkspaceInstance | null,
) {
  const commonDir = await fs.realpath(
    await getGitCommonDir(m.source, { signal }),
  );

  check(
    (await identifySource(m.source, m.remote, commonDir, signal)) ===
      m.sourceIdentity,
    "The repository or remote changed. Review it before continuing.",
  );
  const target = m.path;
  check(
    (await fs.realpath(target)) === target &&
      (
        await runGit(["rev-parse", "--show-toplevel"], { cwd: target, signal })
      ).stdout.trim() === target,
    "Checkout moved.",
  );
  check(
    (await fs.realpath(await getGitCommonDir(target, { signal }))) ===
      commonDir,
    "Repository changed.",
  );

  const dir = (
    await runGit(["rev-parse", "--absolute-git-dir"], { cwd: target, signal })
  ).stdout.trim();

  let stamp = "";

  if (m.ownership === "create") {
    check(
      path.dirname(dir) === path.join(commonDir, "worktrees"),
      "Registration changed.",
    );
    check(
      (await fs.readFile(path.join(dir, "gitdir"), "utf8")).trim() ===
        path.join(target, ".git"),
      "Registration moved.",
    );
    const marker = path.join(dir, "omnyo-member-receipt");

    if (register)
      await fs.writeFile(marker, randomUUID(), { flag: "wx", mode: 0o600 });
    stamp = await fs.readFile(marker, "utf8");
  }

  const targetIdentity = await identity(target);

  if (instance) {
    check(
      instance.sourcePath === m.source &&
        instance.targetCommit === m.pin &&
        instance.branchName === m.branch &&
        instance.gitDir === dir &&
        instance.ownership,
      "The worktree image changed. Reconcile this checkout.",
    );

    targetIdentity[1] = instance.ownership.dev;
  }

  return digest([
    m.id,
    m.pin,
    m.sourceIdentity,
    await identity(m.source),
    await identity(commonDir),
    targetIdentity,
    await identity(dir),
    stamp,
  ]);
}

async function inspect(
  m: PinnedRepository,
  receipt: string,
  signal: AbortSignal,
  instance: CowWorkspaceInstance | null,
) {
  check(
    (await proof(m, false, signal, instance)) === receipt,
    "Ownership changed. Reconcile this checkout.",
  );

  const git = async (...args: string[]) =>
    (await runGit(args, { cwd: m.path, signal })).stdout.trim();

  const branch = await getCurrentBranch(m.path, { timeoutMs: 10000 });
  check(
    branch === m.branch,
    "The checked out branch changed. Reconcile it before continuing.",
  );
  const head = await git("rev-parse", "HEAD");

  const counts = (
    await git("rev-list", "--left-right", "--count", m.pin + "..." + head)
  )
    .split(/\s+/u)
    .map(Number);

  const status = await runGit(
    [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignored=matching",
      "-z",
    ],
    { cwd: m.path, signal },
  );

  const dirty =
    status.stdout
      .split("\0")
      .some((entry) => entry !== "" && !entry.startsWith("!! ")) ||
    (await hasUnpreservedIgnoredFiles(m.path, status.stdout, instance, signal));

  return {
    kind: "inspected" as const,
    head,
    dirty,
    branch,
    ahead: counts[1]!,
    behind: counts[0]!,
  };
}

export async function repositoryOperation(
  input: RepositoryRequest,
  dataDir: string,
  signal: AbortSignal,
  options?: { cowEngine?: CowWorkspaceEngine; cowImageWorktrees?: boolean },
): Promise<RepositoryResult> {
  let uncertain = input.kind === "inspect" || input.kind === "remove";

  try {
    if (input.kind === "preview") {
      const members = await Promise.all(
        input.members.map((m) => preview(m, dataDir, signal)),
      );

      distinct(
        members.flatMap((m) =>
          m.ownership === "create" ? [m.source, m.path] : [m.source],
        ),
      );

      return { kind: "preview", members };
    }

    const m = input.member;

    if (input.kind === "prepare") {
      const current = await preview(m, dataDir, signal);
      check(
        current.pin === m.pin &&
          current.sourceIdentity === m.sourceIdentity &&
          current.path === m.path,
        "Base or source changed. Review the repositories again.",
      );

      let instance: CowWorkspaceInstance | null = null;

      if (m.ownership === "create") {
        await fs.mkdir(path.dirname(m.path), { recursive: true });
        check(
          (await fs.realpath(path.dirname(m.path))) === path.dirname(m.path),
          "Destination moved.",
        );
        uncertain = true;

        const cowEngine = options?.cowEngine;

        instance =
          cowEngine && options?.cowImageWorktrees
            ? await forkPreparedWorktree(cowEngine, {
                sourcePath: m.source,
                targetPath: m.path,
                branchName: m.branch,
                targetCommit: m.pin,

                allowPreparation: false,
                signal,
              })
            : null;

        if (!instance) {
          await fs.mkdir(m.path);
          await runGitWithWorktreeMetadataLock(
            ["worktree", "add", "-b", m.branch, "--", m.path, m.pin],
            { cwd: m.source, signal },
          );
        }

        check(
          (
            await runGit(["rev-parse", "HEAD"], { cwd: m.path, signal })
          ).stdout.trim() === m.pin,
          "Base changed during creation.",
        );
      }

      check(
        (await getCurrentBranch(m.path, { timeoutMs: 10000 })) === m.branch,
        "The target branch changed.",
      );

      return { kind: "ready", receipt: await proof(m, true, signal, instance) };
    }

    if (m.ownership === "create") {
      check(
        m.path ===
          resolveWorktreeTargetPath({
            dataDir,
            pathKey: "repo-" + m.id,
            sourcePath: m.source,
          }),
        "Unrecognized checkout retained.",
      );
    }

    const instance =
      m.ownership === "create"
        ? await recoverWorktreeImage(options?.cowEngine, m.path, signal)
        : null;

    if (input.kind === "inspect")
      return await inspect(m, input.receipt, signal, instance);
    check(m.ownership === "create", "Adopted checkout retained.");

    const removed = await tryWithCheckoutMutationLock(
      m.path,
      async () => {
        const status = await inspect(m, input.receipt, signal, instance);

        if (status.dirty || status.head !== input.expectedHead) return false;

        if (instance && options?.cowEngine) {
          await options.cowEngine.retireWorkspace({
            targetOrId: instance.instanceId,
            force: false,
            signal,
          });

          return true;
        }

        await runGitWithWorktreeMetadataLock(
          ["worktree", "remove", "--", m.path],
          { cwd: m.source, signal },
        );

        return true;
      },
      signal,
    );

    if (removed === false)
      return {
        kind: "failed",
        message: "Checkout changed. Review cleanup again.",
      };
    check(removed, "Cannot verify this registration. Checkout retained.");

    return { kind: "removed" };
  } catch (error) {
    return {
      kind: uncertain ? "uncertain" : "failed",
      message:
        error instanceof ReviewRequired
          ? error.message
          : uncertain
            ? "Verify the checkout and its registration before continuing."
            : "Verify the source, remote and base. No checkout was claimed.",
    };
  }
}
