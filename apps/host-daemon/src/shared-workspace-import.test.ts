import { execFile } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { importSharedWorkspace } from "./shared-workspace-import.js";

const execute = promisify(execFile);

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "omnyo-source-import-")),
  );

  roots.push(root);
  const home = path.join(root, "private-home");
  const source = path.join(root, "source");
  const gh = path.join(home, "gh-fixture");
  await mkdir(gh, { recursive: true });

  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    GH_CONFIG_DIR: gh,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@users.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@users.invalid",
  };

  const git = (args: string[]) => execute("/usr/bin/git", args, { env });
  await git(["init", "--quiet", source]);
  await writeFile(path.join(source, "tracked.txt"), "tracked fixture");
  await writeFile(
    path.join(source, ".gitattributes"),
    "*.txt filter=fixture\n",
  );
  await git(["-C", source, "add", "."]);
  await git(["-C", source, "commit", "--quiet", "-m", "fixture"]);

  return { root, source, git };
}

it.runIf(process.platform === "darwin")(
  "imports a linked worktree's tracked objects without source config, hooks or private untracked files",
  async () => {
    const { root, source, git } = await fixture();
    const linked = path.join(root, "linked");
    await git(["-C", source, "worktree", "add", "--quiet", "--detach", linked]);
    await writeFile(
      path.join(linked, "untracked-private"),
      "synthetic private",
    );
    const marker = path.join(root, "filter-ran");
    await git([
      "-C",
      source,
      "config",
      "filter.fixture.smudge",
      `touch ${marker}`,
    ]);
    const workspacePath = path.join(root, "imported");
    await importSharedWorkspace({
      sourcePath: linked,
      workspacePath,
      scratchPath: path.join(root, "scratch"),
    });
    expect(
      await readFile(path.join(workspacePath, "tracked.txt"), "utf8"),
    ).toBe("tracked fixture");
    await expect(
      lstat(path.join(workspacePath, "untracked-private")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(path.join(root, "scratch"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

it.runIf(process.platform === "darwin")(
  "imports an approved empty commit",
  async () => {
    const { root, source, git } = await fixture();
    await git(["-C", source, "rm", "--quiet", "tracked.txt", ".gitattributes"]);
    await git([
      "-C",
      source,
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "empty fixture",
    ]);
    const workspacePath = path.join(root, "imported");
    await importSharedWorkspace({
      sourcePath: source,
      workspacePath,
      scratchPath: path.join(root, "scratch"),
    });
    expect(await readdir(workspacePath)).toEqual([".git"]);
  },
);

it.runIf(process.platform === "darwin")(
  "rejects arbitrary common-directory pointers and mismatched linked-worktree back pointers",
  async () => {
    const { root, source, git } = await fixture();
    await writeFile(path.join(source, ".git", "commondir"), "../other-source");
    await expect(
      importSharedWorkspace({
        sourcePath: source,
        workspacePath: path.join(root, "rejected"),
        scratchPath: path.join(root, "scratch"),
      }),
    ).rejects.toThrow("geometry");
    await rm(path.join(source, ".git", "commondir"));
    const linked = path.join(root, "linked");
    await git(["-C", source, "worktree", "add", "--quiet", "--detach", linked]);

    const pointer = (await readFile(path.join(linked, ".git"), "utf8"))
      .trim()
      .slice("gitdir: ".length);

    await writeFile(path.join(pointer, "gitdir"), path.join(source, ".git"));
    await expect(
      importSharedWorkspace({
        sourcePath: linked,
        workspacePath: path.join(root, "rejected"),
        scratchPath: path.join(root, "scratch"),
      }),
    ).rejects.toThrow("assigned workspace");
  },
);
