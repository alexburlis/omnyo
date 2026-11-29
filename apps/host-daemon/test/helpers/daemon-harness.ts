import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { vi } from "vitest";
import type { HostDaemonLogger } from "../../src/logger.js";

const execFileAsync = promisify(execFile);

export function createTempDirRegistry(defaultPrefix: string) {
  const dirs: string[] = [];

  return {
    async make(prefix = defaultPrefix): Promise<string> {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
      dirs.push(dir);

      return dir;
    },
    async cleanup(): Promise<void> {
      await Promise.all(
        dirs
          .splice(0)
          .map((dir) => fs.rm(dir, { force: true, recursive: true })),
      );
    },
  };
}

export async function runGit(
  args: readonly string[],
  options: { cwd: string },
): Promise<string> {
  const result = await execFileAsync("git", [...args], {
    cwd: options.cwd,
  });

  return result.stdout;
}

export async function initTempGitRepo(
  registry: ReturnType<typeof createTempDirRegistry>,
  prefix: string,
): Promise<string> {
  const repoPath = await registry.make(prefix);
  await runGit(["init", "-b", "main"], { cwd: repoPath });
  await runGit(["config", "user.name", "Test"], { cwd: repoPath });
  await runGit(["config", "user.email", "test@example.com"], { cwd: repoPath });
  await fs.writeFile(path.join(repoPath, "README.md"), "hello\n");
  await runGit(["add", "."], { cwd: repoPath });
  await runGit(["commit", "-m", "init"], { cwd: repoPath });

  return repoPath;
}

export function createFakeDaemonLogger() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  } satisfies HostDaemonLogger;
}
