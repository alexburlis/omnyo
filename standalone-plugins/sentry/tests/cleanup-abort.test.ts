import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitHost } from "../src/git-host";
import { execute } from "../src/host-execution";

const scratch: string[] = [];

afterEach(async () => {
  for (const path of scratch.splice(0)) await rm(path, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

describe("autoSolveCleanupWorktree point-of-no-return removal", () => {
  it("runs git worktree remove without the lease abort signal once started", async () => {
    const root = await mkdtemp(join(tmpdir(), "sentry-cleanup-abort-"));
    scratch.push(root);
    const source = join(root, "source");
    const worktree = join(root, "worktree");
    await mkdir(source);
    git(source, "init", "-b", "main");
    git(source, "config", "commit.gpgsign", "false");
    git(source, "config", "user.name", "Sentry Test");
    git(source, "config", "user.email", "test@example.invalid");
    await writeFile(join(source, "file.txt"), "base\n");
    git(source, "add", "file.txt");
    git(source, "commit", "-m", "baseline");
    const baseSha = git(source, "rev-parse", "HEAD");
    const branch = "sentry/abort-test";
    git(source, "worktree", "add", "-b", branch, worktree, baseSha);
    await writeFile(join(worktree, "file.txt"), "fix\n");
    git(worktree, "add", "file.txt");
    git(worktree, "commit", "-m", "fix");
    const head = git(worktree, "rev-parse", "HEAD");

    const controller = new AbortController();
    const calls: Array<{ args: string[]; signal: AbortSignal | undefined }> = [];

    const runCommand: typeof execute = (command, args, cwd, timeoutMs, capture, signal) => {
      calls.push({ args, signal });

      if (command === "git" && args[0] === "worktree" && args[1] === "remove")
        controller.abort(new Error("unrelated thread change"));

      return execute(command, args, cwd, timeoutMs, capture, signal);
    };

    const result = await new GitHost(
      controller.signal,
      undefined,
      runCommand,
    ).autoSolveCleanupWorktree(source, worktree, branch, baseSha);

    expect(result).toEqual({ removed: true, preservedSha: head });
    await expect(access(worktree)).rejects.toThrow();
    expect(git(source, "rev-parse", "refs/heads/" + branch)).toBe(head);

    const removeCalls = calls.filter(
      (call) => call.args[0] === "worktree" && call.args[1] === "remove",
    );

    expect(removeCalls).toHaveLength(1);
    expect(removeCalls[0]?.signal).toBeUndefined();
    expect(calls.some((call) => call.signal === controller.signal)).toBe(true);
  });
});
