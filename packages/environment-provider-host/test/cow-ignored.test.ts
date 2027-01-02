import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasUnpreservedIgnoredFiles,
  snapshotIgnoredFiles,
} from "../src/cow-workspace/ignored.js";
import { runGit } from "../src/git.js";

describe("ignored files in a worktree image", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-ignored-"));
    await runGit(["init", "-q"], { cwd: root });
    await fs.writeFile(
      path.join(root, ".gitignore"),
      "cache/\nlocal.txt\nnode_modules/\n",
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function status() {
    const result = await runGit(
      [
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignored=matching",
        "-z",
      ],
      { cwd: root },
    );

    return result.stdout;
  }

  it("detects replacements and additions under one collapsed ignored directory", async () => {
    const dir = path.join(root, "cache", "nested");
    const file = path.join(dir, "data");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, "base");
    const original = await status();
    const snapshot = await snapshotIgnoredFiles(root, original);
    expect(snapshot.presealedIgnoredPaths).toEqual(["cache/"]);
    expect(await hasUnpreservedIgnoredFiles(root, original, snapshot)).toBe(
      false,
    );

    await fs.writeFile(file, "edit");
    expect(await status()).toBe(original);
    expect(await hasUnpreservedIgnoredFiles(root, original, snapshot)).toBe(
      true,
    );

    await fs.writeFile(file, "base");
    await fs.writeFile(path.join(dir, "extra"), "new");
    expect(await status()).toBe(original);
    expect(await hasUnpreservedIgnoredFiles(root, original, snapshot)).toBe(
      true,
    );
  });

  it("retains changed files, missing evidence and legacy non-dependencies", async () => {
    const file = path.join(root, "local.txt");
    await fs.writeFile(file, "base");
    const original = await status();
    const snapshot = await snapshotIgnoredFiles(root, original);
    const legacy = { presealedIgnoredPaths: snapshot.presealedIgnoredPaths };
    expect(await hasUnpreservedIgnoredFiles(root, original, legacy)).toBe(true);
    expect(await hasUnpreservedIgnoredFiles(root, original, null)).toBe(true);

    await fs.writeFile(file, "edit");
    expect(
      await hasUnpreservedIgnoredFiles(root, await status(), snapshot),
    ).toBe(true);
    await fs.unlink(file);
    expect(await hasUnpreservedIgnoredFiles(root, original, snapshot)).toBe(
      true,
    );
  });

  it("exempts only exact presealed dependency directories, including on legacy instances", async () => {
    const deps = path.join(root, "pkg", "node_modules");
    await fs.mkdir(deps, { recursive: true });
    await fs.writeFile(path.join(deps, "package"), "v1");
    const snapshot = await snapshotIgnoredFiles(root, await status());
    expect(snapshot.presealedIgnoredPaths).toEqual(["pkg/node_modules/"]);

    await fs.writeFile(path.join(deps, "package"), "v2");
    const current = await status();
    expect(await hasUnpreservedIgnoredFiles(root, current, snapshot)).toBe(
      false,
    );
    expect(
      await hasUnpreservedIgnoredFiles(root, current, {
        presealedIgnoredPaths: snapshot.presealedIgnoredPaths,
      }),
    ).toBe(false);

    await fs.mkdir(path.join(root, "node_modules"));
    await fs.writeFile(path.join(root, "node_modules", "package"), "new");
    expect(
      await hasUnpreservedIgnoredFiles(root, await status(), snapshot),
    ).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "hashes link targets without traversing them",
    async () => {
      const link = path.join(root, "cache", "link");
      await fs.mkdir(path.dirname(link));
      await fs.symlink("missing", link);
      const original = await status();
      const snapshot = await snapshotIgnoredFiles(root, original);
      expect(await hasUnpreservedIgnoredFiles(root, original, snapshot)).toBe(
        false,
      );

      await fs.unlink(link);
      await fs.symlink("another", link);
      expect(
        await hasUnpreservedIgnoredFiles(root, await status(), snapshot),
      ).toBe(true);
    },
  );
});
