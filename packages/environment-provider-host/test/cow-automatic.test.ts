import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  CowWorkspaceEngine,
  resolveAutomaticBase,
  type BaseImageManifest,
} from "../src/cow-workspace/index.js";
import { validateAutomaticCheckout } from "../src/cow-workspace/automatic.js";

const exec = promisify(execFile);

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function project(script?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-auto-"));
  roots.push(root);
  const sourcePath = path.join(root, "project");
  await fs.mkdir(sourcePath);

  const git = async (...args: string[]) =>
    (await exec("git", args, { cwd: sourcePath })).stdout.trim();

  await git("init", "--initial-branch=main");
  await fs.writeFile(path.join(sourcePath, "package.json"), "{}");
  await fs.writeFile(
    path.join(sourcePath, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n",
  );

  if (script)
    await fs.writeFile(path.join(sourcePath, ".omnyo-env-setup.sh"), script);
  await git("add", ".");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-m",
    "fixture",
  );
  const targetCommit = await git("rev-parse", "HEAD");
  const engine = new CowWorkspaceEngine({ cowRoot: path.join(root, "cow") });
  await engine.store.ensureLayout();
  const base = { baseId: "sealed" } as BaseImageManifest;

  const lookup = vi
    .spyOn(engine, "findCompatibleBase")
    .mockImplementation(async (args) => {
      args.onBackend?.("macos-asif");

      return null;
    });

  const prepare = vi
    .spyOn(engine, "prepareBaseImage")
    .mockImplementation(async () => {
      lookup.mockResolvedValue(base);

      return base;
    });

  const resolve = (allowPreparation = true) =>
    resolveAutomaticBase(engine, {
      sourcePath,
      targetCommit,
      allowPreparation,
    });

  return {
    engine,
    resolve,
    git,
    sourcePath,
    targetCommit,
    lookup,
    prepare,
    base,
  };
}

const frozen =
  "#!/usr/bin/env bash\nset -euo pipefail\npnpm install --frozen-lockfile\n";

describe("automatic Mac worktree images", () => {
  it("uses Git on first demand, elects one preparer and rechecks the prepared base", async () => {
    const { resolve, lookup, prepare, sourcePath, targetCommit, base } =
      await project(frozen);

    expect(await resolve()).toBeNull();
    const results = await Promise.all([resolve(), resolve(), resolve()]);
    expect(results).toContain(base);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic: true,
        sourcePath,
        ref: targetCommit,
        runSetupInBase: true,
      }),
    );
    expect(await resolve()).toEqual(base);
    expect(lookup.mock.calls.every(([arg]) => arg.requirePreparedBase)).toBe(
      true,
    );
  });

  it("never runs an implicit install for a hookless repo without local permission", async () => {
    const { resolve, prepare, git, base } = await project();
    expect(await resolve()).toBeNull();
    expect(await resolve()).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    await git("config", "--local", "omnyo.preparePnpmWorktrees", "true");
    expect(await resolve()).toBeNull();
    expect(await resolve()).toEqual(base);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ runSetupInBase: false }),
    );
  });

  it("leaves custom setup and worktree includes in their original lifecycle", async () => {
    const custom = await project(frozen + "echo after\n");
    await custom.git("config", "--local", "omnyo.preparePnpmWorktrees", "true");
    const included = await project(frozen);
    await fs.writeFile(
      path.join(included.sourcePath, ".worktreeinclude"),
      "local.txt\n",
    );

    for (const p of [custom, included]) {
      expect(await p.resolve()).toBeNull();
      expect(await p.resolve()).toBeNull();
      expect(p.prepare).not.toHaveBeenCalled();
      await expect(
        validateAutomaticCheckout(p.sourcePath, true),
      ).rejects.toMatchObject({ code: "cow_setup_changed" });
    }
  });

  it("stops automatic reuse if local includes appear after sealing", async () => {
    const { resolve, lookup, sourcePath, base } = await project(frozen);
    lookup.mockResolvedValue({ ...base, automaticallyPrepared: true });
    expect(await resolve()).toMatchObject({ baseId: base.baseId });
    await fs.writeFile(path.join(sourcePath, ".worktreeinclude"), ".npmrc\n");
    expect(await resolve()).toBeNull();
  });

  it("does not retry a failed setup during the cooldown or hide cancellation", async () => {
    const { resolve, prepare, engine, sourcePath, targetCommit } =
      await project(frozen);

    prepare.mockRejectedValueOnce(new Error("setup error"));
    await resolve();
    await expect(resolve()).rejects.toThrow("setup error");
    expect(await resolve()).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
    await expect(
      resolveAutomaticBase(engine, {
        sourcePath,
        targetCommit,
        allowPreparation: true,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps ordinary Git for unsupported backends and lookup-only callers", async () => {
    const { resolve, prepare, base, lookup } = await project(frozen);
    await resolve(false);
    await resolve(false);
    expect(prepare).not.toHaveBeenCalled();
    lookup.mockImplementation(async (args) => {
      args.onBackend?.("conventional");

      return null;
    });
    await resolve();
    await resolve();
    expect(prepare).not.toHaveBeenCalled();
    lookup.mockResolvedValue(base);
    expect(await resolve(false)).toEqual(base);
  });
});
