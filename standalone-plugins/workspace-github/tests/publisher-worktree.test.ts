import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { childEnvironment, exportChange, prepareWorktree, safeGitArgs } from "../git-auto-solve.js";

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
