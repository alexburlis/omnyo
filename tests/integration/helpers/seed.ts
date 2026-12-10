import { execFile as execFileCallback } from "node:child_process";
import { constants as fsConstants, rmSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);

export interface CreateTestFileOptions {
  content: string;
  filePath: string;
}

export interface TestRepoFile {
  content: string;
  relativePath: string;
}

export interface CreateTestGitRepoOptions {
  files?: TestRepoFile[];
  repoDir: string;
}

export interface RunGitOptions {
  args: string[];
  cwd: string;
}

const DEFAULT_REPO_FILES: TestRepoFile[] = [
  {
    relativePath: "alpha.txt",
    content: "alpha\n",
  },
  {
    relativePath: "beta.md",
    content: "# Beta\n\nInitial content.\n",
  },
];

export async function createTestFile(
  options: CreateTestFileOptions,
): Promise<string> {
  await fs.mkdir(path.dirname(options.filePath), { recursive: true });
  await fs.writeFile(options.filePath, options.content, "utf8");

  return options.filePath;
}

export async function runGit(options: RunGitOptions): Promise<string> {
  const result = await execFile("git", options.args, {
    cwd: options.cwd,
  });

  return result.stdout ?? "";
}

let emptyRepoTemplatePromise: Promise<string> | null = null;

let defaultRepoTemplatePromise: Promise<string> | null = null;

const createdTemplates: string[] = [];

let registeredExitCleanup = false;

function registerTemplateCleanup(dir: string): void {
  createdTemplates.push(dir);

  if (!registeredExitCleanup) {
    registeredExitCleanup = true;
    process.once("exit", () => {
      for (const templateDir of createdTemplates) {
        try {
          rmSync(templateDir, { recursive: true, force: true });
        } catch {}
      }
    });
  }
}

function getEmptyRepoTemplate(): Promise<string> {
  if (emptyRepoTemplatePromise === null) {
    emptyRepoTemplatePromise = (async () => {
      const dir = await fs.mkdtemp(
        path.join(tmpdir(), "omnyo-integration-git-empty-"),
      );

      registerTemplateCleanup(dir);
      await runGit({
        cwd: dir,
        args: ["init", "--initial-branch", "main"],
      });
      await runGit({
        cwd: dir,
        args: ["config", "user.email", "integration-tests@example.com"],
      });
      await runGit({
        cwd: dir,
        args: ["config", "user.name", "Omnyo Integration Tests"],
      });

      return dir;
    })().catch((error: unknown) => {
      emptyRepoTemplatePromise = null;
      throw error;
    });
  }

  return emptyRepoTemplatePromise;
}

function getDefaultRepoTemplate(): Promise<string> {
  if (defaultRepoTemplatePromise === null) {
    defaultRepoTemplatePromise = (async () => {
      const emptyTemplate = await getEmptyRepoTemplate();

      const dir = await fs.mkdtemp(
        path.join(tmpdir(), "omnyo-integration-git-default-"),
      );

      registerTemplateCleanup(dir);
      await fs.cp(emptyTemplate, dir, {
        recursive: true,
        mode: fsConstants.COPYFILE_FICLONE,
      });
      await Promise.all(
        DEFAULT_REPO_FILES.map((file) =>
          createTestFile({
            content: file.content,
            filePath: path.join(dir, file.relativePath),
          }),
        ),
      );
      await runGit({ cwd: dir, args: ["add", "."] });
      await runGit({ cwd: dir, args: ["commit", "-m", "Initial commit"] });

      return dir;
    })().catch((error: unknown) => {
      defaultRepoTemplatePromise = null;
      throw error;
    });
  }

  return defaultRepoTemplatePromise;
}

export async function createTestGitRepo(
  options: CreateTestGitRepoOptions,
): Promise<string> {
  await fs.mkdir(path.dirname(options.repoDir), { recursive: true });

  if (options.files === undefined) {
    const templateDir = await getDefaultRepoTemplate();
    await fs.cp(templateDir, options.repoDir, {
      recursive: true,
      mode: fsConstants.COPYFILE_FICLONE,
    });

    return options.repoDir;
  }

  const templateDir = await getEmptyRepoTemplate();
  await fs.cp(templateDir, options.repoDir, {
    recursive: true,
    mode: fsConstants.COPYFILE_FICLONE,
  });

  await Promise.all(
    options.files.map((file) =>
      createTestFile({
        content: file.content,
        filePath: path.join(options.repoDir, file.relativePath),
      }),
    ),
  );

  await runGit({
    cwd: options.repoDir,
    args: ["add", "."],
  });
  await runGit({
    cwd: options.repoDir,
    args: ["commit", "-m", "Initial commit"],
  });

  return options.repoDir;
}
