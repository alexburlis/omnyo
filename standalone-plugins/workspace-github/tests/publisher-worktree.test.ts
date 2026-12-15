import { applyInvestigationEdit } from "../investigation-command.js";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  childEnvironment,
  cleanupWorktree,
  exportChange,
  inspectEditSource,
  placeEditCheckout,
  prepareInvestigationHead,
  prepareWorktree,
  safeGitArgs,
} from "../git-auto-solve.js";

it("prepares an exact local base and exports committed objects without checkout helpers", async () => {
  const root = await mkdtemp(join(tmpdir(), "github-publisher-test-"));

  const source = join(root, "source");

  const worktree = join(root, "worktree");

  const marker = join(root, "helper-ran");

  const helper = join(root, "helper.sh");

  const fixtureEmail = `${randomBytes(10).toString("hex")}@${["example", "test"].join(".")}`;

  const env = {
    ...childEnvironment(),
    GIT_AUTHOR_NAME: "Example",
    GIT_COMMITTER_NAME: "Example",
    GIT_AUTHOR_EMAIL: fixtureEmail,
    GIT_COMMITTER_EMAIL: fixtureEmail,
  };

  const git = (cwd: string, args: string[]) =>
    execFileSync("git", safeGitArgs(args), {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  try {
    await mkdir(source);
    git(source, ["init", "--initial-branch=main"]);
    await writeFile(join(source, "file.txt"), "before\n");
    await writeFile(join(source, ".gitattributes"), "*.txt filter=unsafe diff=unsafe\n");
    git(source, ["add", "."]);
    git(source, ["commit", "-m", "Initial"]);

    const base = git(source, ["rev-parse", "HEAD"]);
    await writeFile(helper, `#!/bin/sh\nprintf ran > '${marker}'\nexit 1\n`, { mode: 0o700 });
    git(source, ["config", "filter.unsafe.smudge", helper]);
    git(source, ["config", "filter.unsafe.clean", helper]);
    git(source, ["config", "filter.unsafe.process", helper]);
    git(source, ["config", "filter.unsafe.required", "true"]);
    git(source, ["config", "diff.unsafe.textconv", helper]);
    git(source, ["config", "core.fsmonitor", helper]);
    git(source, ["config", "log.showSignature", "true"]);
    git(source, ["config", "gpg.program", helper]);
    git(source, ["remote", "add", "origin", "https://github.com/sample/repo.git"]);

    const branch = "github/auto-fixture";
    expect(
      await prepareWorktree({
        sourcePath: source,
        worktreePath: worktree,
        branch,
        baseBranch: "main",
        expectedRepository: "sample/repo",
        expectedBaseSha: base,
      }),
    ).toMatchObject({ baseSha: base });
    expect(await readFile(join(worktree, "file.txt"), "utf8")).toBe("before\n");
    await writeFile(join(worktree, "file.txt"), "after\n");

    const noFilter = [
      "-c",
      "filter.unsafe.process=",
      "-c",
      "filter.unsafe.clean=",
      "-c",
      "filter.unsafe.smudge=",
      "-c",
      "filter.unsafe.required=false",
    ];

    git(worktree, [...noFilter, "add", "file.txt"]);
    git(worktree, [...noFilter, "commit", "-m", "Repair"]);

    const head = git(worktree, ["rev-parse", "HEAD"]);

    const exported = await exportChange({
      path: worktree,
      repository: "sample/repo",
      baseSha: base,
      head,
      branch,
      allowWorkflowEdits: false,
    });

    expect(exported.patch).toContain("+after");
    expect(exported.commitObject).toContain("tree ");
    await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("checks the placement receipt at the exact PR head without running setup or changing files", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "investigation-head-")));
  const sourcePath = join(root, "source");
  const path = join(root, "isolated");

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      safeGitArgs(["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", ...args]),
      {
        cwd: sourcePath,
        env: childEnvironment(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();

  try {
    await mkdir(sourcePath);
    git("init", "--initial-branch=main");
    git("remote", "add", "origin", "https://github.com/acme/web.git");
    git("commit", "--allow-empty", "-m", "Green base");
    const base = git("rev-parse", "HEAD");
    await writeFile(join(sourcePath, "log"), "fixture missing");
    git("add", "log");
    git("commit", "-m", "Failure");
    const head = git("rev-parse", "HEAD");
    const signal = new AbortController().signal;
    await expect(inspectEditSource(sourcePath, "acme/other", head, signal)).rejects.toThrow(
      "verified pull request",
    );
    await inspectEditSource(sourcePath, "acme/web", head, signal);
    await placeEditCheckout(sourcePath, path, head, signal);
    expect(await readFile(join(path, "log"), "utf8")).toBe("fixture missing");
    const entry = await stat(path, { bigint: true });

    const request = {
      path,
      sourcePath,
      repository: "acme/web",
      placementId: "placement",
      head,
      identity: [entry.dev, entry.ino, entry.birthtimeNs].join("-"),
      setup: [],
    };

    expect(await prepareInvestigationHead(request)).toMatchObject({ head, path });
    await expect(prepareInvestigationHead({ ...request, head: base })).rejects.toThrow(
      "pull request",
    );
    await expect(prepareInvestigationHead({ ...request, identity: "changed" })).rejects.toThrow(
      "checkout",
    );

    if (process.platform === "darwin") {
      const privateDirectory = join(root, "private");
      await mkdir(privateDirectory, { mode: 0o700 });

      const result = await applyInvestigationEdit(
        {
          ...request,
          root: path,
          operationId: "edit",
          files: ["log"],
          reads: ["log"],
          tests: [["/bin/dash", "-c", 'read -r line < log && test "$line" = fixed']],
          deadline: Date.now() + 15000,
          privateDirectory,
          retain: "reviewed",
        },
        [{ file: "log", content: "fixed\n" }],
        async () => true,
        new AbortController().signal,
      );

      expect(result.outcome).toBe("completed");
      expect(result.result.tests[0]).toMatchObject({ outcome: "passed", tree: result.result.tree });

      const saved = await readFile(
        join(privateDirectory, result.result.diffDigest + ".patch"),
        "utf8",
      );

      expect(createHash("sha256").update(saved).digest("hex")).toBe(result.result.diffDigest);
      expect(saved).toContain("+fixed");
      expect(git("rev-parse", "HEAD")).toBe(head);
    }

    await writeFile(join(path, "log"), "retained");
    await expect(prepareInvestigationHead(request)).rejects.toThrow("local changes");
    expect(await readFile(join(path, "log"), "utf8")).toBe("retained");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("retires an idle clean checkout without deleting its branch and verifies retries", async () => {
  const root = await mkdtemp(join(tmpdir(), "github-cleanup-test-"));
  const source = join(root, "source");
  const path = join(root, "worktree");
  const branch = "github/auto-fixture";

  const git = (...args: string[]) =>
    execFileSync("git", safeGitArgs(args), {
      cwd: source,
      env: {
        ...childEnvironment(),
        GIT_AUTHOR_NAME: "Fixture",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
      encoding: "utf8",
      stdio: "pipe",
    }).trim();

  try {
    await mkdir(source);
    git("init", "--initial-branch=main");
    await writeFile(join(source, ".gitignore"), "keeper.txt\n");
    git("add", ".gitignore");
    git("commit", "-m", "baseline");
    const baseSha = git("rev-parse", "HEAD");
    git("worktree", "add", "-b", branch, path);
    const input = { sourcePath: source, path, branch, baseSha, protectedPaths: [] };

    await writeFile(join(path, "keeper.txt"), "preserve this\n");
    await expect(cleanupWorktree(input)).rejects.toThrow("uncommitted, untracked or ignored");
    expect(await readFile(join(path, "keeper.txt"), "utf8")).toBe("preserve this\n");
    await rm(join(path, "keeper.txt"));
    await expect(cleanupWorktree({ ...input, protectedPaths: [path] })).rejects.toThrow("lease");
    expect(git("rev-parse", "refs/heads/" + branch)).toBe(baseSha);
    await expect(cleanupWorktree(input)).resolves.toEqual({ removed: true, preservedSha: baseSha });
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(git("worktree", "list", "--porcelain")).not.toContain(
      (await realpath(root)) + "/worktree",
    );
    expect(git("rev-parse", "refs/heads/" + branch)).toBe(baseSha);
    await expect(cleanupWorktree(input)).resolves.toEqual({ removed: true, preservedSha: baseSha });

    git("worktree", "add", path, branch);
    await rm(path, { recursive: true });
    await expect(cleanupWorktree(input)).rejects.toThrow("registration");
    expect(git("rev-parse", "refs/heads/" + branch)).toBe(baseSha);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
