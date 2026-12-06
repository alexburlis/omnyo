import { execFile } from "node:child_process";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isCommitContainedInHead,
  resetCommitAncestryCaches,
} from "../../src/services/inbox/commit-ancestry.js";
import { seedPrimaryHost, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const execFileAsync = promisify(execFile);

const repositories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  resetCommitAncestryCaches();

  for (const repoPath of repositories.splice(0)) {
    await expect(access(repoPath)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

async function withRepository(
  run: (args: {
    repoPath: string;
    first: string;
    head: string;
    unrelated: string;
    git: (...args: string[]) => Promise<string>;
    contains: (targetCommit: string) => Promise<boolean>;
  }) => Promise<void>,
) {
  await withTestHarness(async (harness) => {
    const repoPath = join(harness.deps.config.dataDir, "ancestry-repo");
    await mkdir(repoPath);
    repositories.push(repoPath);

    const git = async (...args: string[]) =>
      (
        await execFileAsync(
          "git",
          [
            "-C",
            repoPath,
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            ...args,
          ],
          {
            env: {
              ...Object.fromEntries(
                Object.entries(process.env).filter(
                  ([name]) => !name.toUpperCase().startsWith("GIT_"),
                ),
              ),
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: devNull,
            },
            timeout: 5_000,
          },
        )
      ).stdout.trim();

    await git("init", "-q");
    const tree = await git("hash-object", "-w", "-t", "tree", devNull);
    const first = await git("commit-tree", tree, "-m", "first");
    const head = await git("commit-tree", tree, "-p", first, "-m", "head");
    const unrelated = await git("commit-tree", tree, "-m", "unrelated");

    const { thread, host } = seedThreadFixture(harness, {
      environment: { path: repoPath },
    });

    seedPrimaryHost(harness.deps, host.id);

    const contains = (targetCommit: string) =>
      isCommitContainedInHead(harness.deps, {
        threadId: thread.id,
        targetCommit,
        headCommit: head,
      });

    await run({ repoPath, first, head, unrelated, git, contains });
  });
}

describe("delivered commit ancestry", () => {
  it("rechecks ancestry after shallow history becomes complete", async () => {
    await withRepository(async ({ repoPath, first, head, contains }) => {
      const shallowPath = join(repoPath, ".git", "shallow");
      await writeFile(shallowPath, `${head}\n`);
      expect(await contains(first)).toBe(false);
      await rm(shallowPath);
      expect(await contains(first)).toBe(true);
    });
  });

  it("uses original commit parents despite replacement refs and grafts", async () => {
    await withRepository(
      async ({ repoPath, head, unrelated, git, contains }) => {
        await git("replace", "--graft", head, unrelated);
        expect(await contains(unrelated)).toBe(false);
        await git("replace", "-d", head);
        await writeFile(
          join(repoPath, ".git", "info", "grafts"),
          `${head} ${unrelated}\n`,
        );
        expect(await contains(unrelated)).toBe(false);
      },
    );
  });

  it("ignores inherited Git repository overrides", async () => {
    await withRepository(async ({ repoPath, first, contains }) => {
      vi.stubEnv("GIT_DIR", join(repoPath, "missing.git"));
      expect(await contains(first)).toBe(true);
    });
  });
});
