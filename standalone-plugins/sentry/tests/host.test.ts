import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRevParseNegativeCacheForTests, GitHost, GitValidationError } from "../src/git-host";

const scratch: string[] = [];

afterEach(async () => {
  clearRevParseNegativeCacheForTests();

  for (const path of scratch.splice(0)) await rm(path, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "sentry-host-test-"));
  scratch.push(root);
  const source = join(root, "umbrella", "client");
  const sibling = join(root, "umbrella", "server");
  await mkdir(source, { recursive: true });
  await mkdir(sibling);
  git(source, "init", "-b", "main");
  git(source, "config", "commit.gpgsign", "false");
  git(sibling, "init", "-b", "main");
  await writeFile(join(source, "source.txt"), "base\n");
  await writeFile(join(source, ".gitignore"), "ignored.txt\n");
  git(source, "add", "source.txt", ".gitignore");
  git(
    source,
    "-c",
    "user.name=Sentry Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "baseline",
  );
  await writeFile(join(source, "source.txt"), "foreign edit\n");
  await writeFile(join(source, "untracked.txt"), "foreign untracked\n");
  await writeFile(join(source, "ignored.txt"), "foreign ignored\n");

  return { root, source, sibling };
}

describe("repository resource and verification boundary", () => {
  it("creates from the exact child base while preserving all canonical dirty content", async () => {
    const f = await fixture();
    const host = new GitHost();
    const info = await host.inspectRepository(f.source, "main", null);
    const path = join(f.root, "owned-worktree");
    await host.createWorktree(f.source, path, "sentry/example", info.baseSha);
    expect(await readFile(join(path, "source.txt"), "utf8")).toBe("base\n");
    expect(await readFile(join(f.source, "source.txt"), "utf8")).toBe("foreign edit\n");
    expect(await readFile(join(f.source, "untracked.txt"), "utf8")).toBe("foreign untracked\n");
    expect(await readFile(join(f.source, "ignored.txt"), "utf8")).toBe("foreign ignored\n");
    expect(git(f.sibling, "status", "--porcelain")).toBe("");
  });

  it("refuses an unknown existing worktree path and an unrelated remote", async () => {
    const f = await fixture();
    const host = new GitHost();
    await expect(host.inspectRepository(f.source, "main", "owner/other")).rejects.toThrow();
    const info = await host.inspectRepository(f.source, "main", null);
    await expect(
      host.createWorktree(f.source, f.sibling, "sentry/example", info.baseSha),
    ).rejects.toThrow();
  });

  it("requires a committed unchanged head and passing fixed verifier before success", async () => {
    const f = await fixture();
    const host = new GitHost();
    const info = await host.inspectRepository(f.source, "main", null);
    const path = join(f.root, "owned-worktree");
    await host.createWorktree(f.source, path, "sentry/example", info.baseSha);
    await writeFile(join(path, "source.txt"), "fixed\n");
    git(path, "add", "source.txt");
    git(
      path,
      "-c",
      "user.name=Sentry Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "fix",
    );
    const head = git(path, "rev-parse", "HEAD");

    const checks = [
      {
        name: "real check",
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        timeoutMs: 10000,
      },
    ];

    const receipt = await host.verify(path, info.baseSha, head, ["source.txt"], checks);
    expect(receipt.head).toBe(head);
    expect(receipt.checks[0]?.exitCode).toBe(0);
    await writeFile(join(path, "source.txt"), "late mutation\n");
    await expect(host.verify(path, info.baseSha, head, ["source.txt"], checks)).rejects.toThrow();
  });

  it("refuses cleanup of unique changes and preserves the run branch", async () => {
    const f = await fixture();
    const host = new GitHost();
    const info = await host.inspectRepository(f.source, "main", null);
    const path = join(f.root, "owned-worktree");
    await host.createWorktree(f.source, path, "sentry/example", info.baseSha);
    await writeFile(join(path, "unique.txt"), "unique\n");
    await expect(host.removeWorktree(f.source, path, "sentry/example")).rejects.toThrow();
    expect(await readFile(join(path, "unique.txt"), "utf8")).toBe("unique\n");
    expect(git(f.source, "show-ref", "--verify", "refs/heads/sentry/example")).toContain(
      info.baseSha,
    );
  });

  it("retains a failed worktree with unsaved files and rejects sensitive diffs in autoSolvePublish", async () => {
    const f = await fixture();
    const host = new GitHost();
    git(f.source, "remote", "add", "origin", "https://github.com/acme/custom-app.git");
    const info = await host.inspectRepository(f.source, "main", "acme/custom-app");
    const path = join(f.root, "auto-worktree");
    await host.createWorktree(f.source, path, "sentry/auto-fix", info.baseSha);

    await mkdir(join(path, "config"));
    await writeFile(join(path, "config", ".env"), "EXAMPLE_SETTING=example\n");
    git(path, "add", "config/.env");
    git(
      path,
      "-c",
      "user.name=Sentry Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "bad secret",
    );
    const badHead = git(path, "rev-parse", "HEAD");

    await expect(
      host.autoSolvePublish({
        path,
        repository: "acme/custom-app",
        baseSha: info.baseSha,
        head: badHead,
        branch: "sentry/auto-fix",
        baseBranch: "main",
        runId: "asrun_1",
        title: "fix: test",
        body: "Body [omnyo-sentry-run:asrun_1]",
        draft: false,
        checks: [],
      }),
    ).rejects.toThrow("Sensitive file");

    await writeFile(join(path, "dirty.txt"), "leftover debug\n");
    await expect(
      host.autoSolveCleanupWorktree(f.source, path, "sentry/auto-fix", info.baseSha),
    ).rejects.toThrow("uncommitted, untracked or ignored content");
    await expect(readFile(join(path, "dirty.txt"), "utf8")).resolves.toBe("leftover debug\n");
  });

  it("negative-caches failing rev-parse --show-toplevel checks across GitHost instances with backoff", async () => {
    vi.useFakeTimers();

    try {
      const root = await mkdtemp(join(tmpdir(), "sentry-neg-cache-"));
      scratch.push(root);

      const runCommand = vi.fn(async () => ({
        exitCode: 128,
        output: "fatal: not a git repository",
        durationMs: 1,
        outputBytes: 27,
      }));

      const firstHost = new GitHost(undefined, undefined, runCommand);
      expect(await firstHost.discoverRepositories(root)).toEqual([]);
      expect(runCommand).toHaveBeenCalledTimes(1);

      const secondHost = new GitHost(undefined, undefined, runCommand);
      expect(await secondHost.discoverRepositories(root)).toEqual([]);
      expect(runCommand).toHaveBeenCalledTimes(1);

      await expect(secondHost.inspectRepository(root, "main", null)).rejects.toThrow(
        "Not a git repository",
      );
      expect(runCommand).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(await secondHost.probeRepositoryRoot(root)).toEqual({
        kind: "not-git-repository",
        path: root,
      });
      expect(runCommand).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(await secondHost.probeRepositoryRoot(root)).toEqual({
        kind: "not-git-repository",
        path: root,
      });
      expect(runCommand).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(5 * 60_000);
      expect(await secondHost.probeRepositoryRoot(root)).toEqual({
        kind: "not-git-repository",
        path: root,
      });
      expect(runCommand).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes missing baseRef from non-git directories without poisoning root cache", async () => {
    const f = await fixture();
    const host = new GitHost();

    expect(await host.probeRepositoryRoot(f.source)).toEqual({
      kind: "ok",
      value: await host.probeRepositoryRoot(f.source).then((r) => (r.kind === "ok" ? r.value : "")),
    });
    expect(await host.probeCommitRef(f.source, "does-not-exist")).toEqual({
      kind: "missing-ref",
      path: f.source,
      ref: "does-not-exist",
    });

    await expect(host.inspectRepository(f.source, "does-not-exist", null)).rejects.toMatchObject({
      name: "GitValidationError",
      code: "missing-ref",
      message: "Git ref not found: does-not-exist",
    } satisfies Partial<GitValidationError>);

    const valid = await host.inspectRepository(f.source, "main", null);
    expect(valid.branch).toBe("main");
  });
});
