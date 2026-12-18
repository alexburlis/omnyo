import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createDeferred } from "@omnyo/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { withWorktreeMetadataLock } from "omnyo-environment-provider-host/locks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorktreeHostEntry } from "../host.js";
import { createWorktree } from "./worktree.js";

const exec = promisify(execFile);

const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "omnyo-sharing-hook-"));
  roots.push(root);
  const sourcePath = join(root, "source");
  const ownWorktreesRoot = join(root, "worktrees");
  await Promise.all([mkdir(sourcePath), mkdir(ownWorktreesRoot)]);
  const git = (...args: string[]) => exec("git", args, { cwd: sourcePath });
  await git("init", "--initial-branch=main");
  await writeFile(join(sourcePath, "tracked.txt"), "tracked\n");
  await writeFile(join(sourcePath, ".worktreeinclude"), "local.txt\n");
  await writeFile(join(sourcePath, ".gitignore"), "local.txt\n");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Omnyo Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-m",
    "initial",
  );
  await writeFile(join(sourcePath, "local.txt"), "included\n");
  const targetPath = join(ownWorktreesRoot, "attempt", "source");

  return {
    sourcePath,
    targetPath,
    ownWorktreesRoot,
    completionPath: `${targetPath}.completed`,
    branchName: "feature",
    baseBranch: null,
    branchMode: "reset" as const,
  };
}

function createFixtureHost(args: { ownWorktreesRoot: string }) {
  const dataDir = dirname(args.ownWorktreesRoot);

  return experimental_createHostEntryHarness(createWorktreeHostEntry(), {
    experimental_paths: { dataDir, tempDir: join(dataDir, "tmp") },
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("fresh worktree storage sharing boundary", () => {
  it("shares once after checkout and before includes and completion", async () => {
    const args = await fixture();

    const shareStorage = vi.fn(async () => {
      expect(await readFile(join(args.targetPath, "tracked.txt"), "utf8")).toBe(
        "tracked\n",
      );
      expect(existsSync(join(args.targetPath, "local.txt"))).toBe(false);
      expect(existsSync(args.completionPath)).toBe(false);
    });

    await createWorktree({ ...args, shareStorage });
    expect(shareStorage).toHaveBeenCalledTimes(1);
    expect(await readFile(join(args.targetPath, "local.txt"), "utf8")).toBe(
      "included\n",
    );
    await createWorktree({ ...args, shareStorage });
    expect(shareStorage).toHaveBeenCalledTimes(1);
    await rm(args.completionPath);
    await createWorktree({ ...args, shareStorage });
    expect(shareStorage).toHaveBeenCalledTimes(1);
  });

  it("repairs an empty completion marker without replacing the checkout", async () => {
    const args = await fixture();
    await rm(join(args.sourcePath, "local.txt"));
    await createWorktree(args);
    const { ino } = await stat(args.targetPath);
    await writeFile(args.completionPath, "");
    await rm(`${args.completionPath}.owned`);

    await expect(createWorktree(args)).resolves.toEqual({
      path: args.targetPath,
    });
    expect((await stat(args.targetPath)).ino).toBe(ino);
    expect(await readFile(args.completionPath, "utf8")).toBe("feature\n");
    expect(await readFile(join(args.targetPath, "tracked.txt"), "utf8")).toBe(
      "tracked\n",
    );
  });

  it("preserves a dirty checkout when provisioning is cancelled during storage sharing", async () => {
    const args = await fixture();
    const controller = new AbortController();
    const localPath = join(args.targetPath, "local.txt");

    await expect(
      createWorktree({
        ...args,
        signal: controller.signal,
        shareStorage: async () => {
          await writeFile(localPath, "local changes\n");
          controller.abort();
        },
      }),
    ).rejects.toThrow("Workspace provisioning was cancelled");

    expect(existsSync(args.completionPath)).toBe(false);
    expect(await readFile(localPath, "utf8")).toBe("local changes\n");
  });

  it("retries path-key removal after cancellation cleanup times out waiting for the Git lock", async () => {
    const args = await fixture();
    const commonDir = await realpath(join(args.sourcePath, ".git"));
    const controller = new AbortController();
    const sharing = createDeferred();
    const finishSharing = createDeferred();
    const locked = createDeferred();
    const release = createDeferred();
    const events: string[] = [];

    const creating = createWorktree({
      ...args,
      signal: controller.signal,
      shareStorage: async () => {
        sharing.resolve();
        await finishSharing.promise;
        controller.abort();
      },
      onProgress: (event) => {
        if (event.key === "worktree-cleanup") events.push(event.text);
      },
    }).catch((error: unknown) => error);

    await Promise.race([
      sharing.promise,
      creating.then(() => {
        throw new Error("create finished before starting storage sharing");
      }),
    ]);

    const holding = withWorktreeMetadataLock(commonDir, async () => {
      locked.resolve();
      await release.promise;
    });

    try {
      await locked.promise;
      finishSharing.resolve();

      const outcome = await Promise.race([
        creating,
        delay(6_000, "cleanup waited past its deadline", { ref: false }),
      ]);

      expect(outcome).toMatchObject({ code: "provision_cancelled" });
      expect(events).toEqual([expect.stringMatching(/timeout/i)]);
      expect(existsSync(args.targetPath)).toBe(true);
      expect(existsSync(args.completionPath)).toBe(false);
    } finally {
      release.resolve();
      await holding;
      await creating;
    }

    const harness = createFixtureHost(args);

    try {
      await expect(
        harness.experimental_call("remove", {
          operationId: "retry-cancelled-cleanup",
          pathKey: "attempt",
          path: null,
        }),
      ).resolves.toEqual({ status: "removed" });
      expect(existsSync(args.targetPath)).toBe(false);
      expect(existsSync(`${args.completionPath}.owned`)).toBe(false);

      await expect(createWorktree(args)).resolves.toEqual({
        path: args.targetPath,
      });
    } finally {
      await harness.experimental_dispose();
    }
  });

  it.each(["new commit", "replacement directory"] as const)(
    "preserves an unfinished checkout whose ownership no longer matches: %s",
    async (change) => {
      const args = await fixture();
      await rm(join(args.sourcePath, "local.txt"));
      await createWorktree(args);
      await rm(args.completionPath);

      if (change === "new commit") {
        await exec(
          "git",
          [
            "-c",
            "user.name=Omnyo Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-m",
            "preserve a new checkout commit",
          ],
          { cwd: args.targetPath },
        );
      } else {
        const original = join(dirname(args.ownWorktreesRoot), "original");
        await rename(args.targetPath, original);
        await cp(original, args.targetPath, { recursive: true });
      }

      const harness = createFixtureHost(args);

      try {
        await expect(
          harness.experimental_call("remove", {
            operationId: "preserve-changed-checkout",
            pathKey: "attempt",
            path: null,
          }),
        ).resolves.toMatchObject({
          status: "failed",
          message: expect.stringContaining("provisioning ownership"),
        });
        expect(existsSync(args.targetPath)).toBe(true);
        expect(existsSync(`${args.completionPath}.owned`)).toBe(true);
        expect(
          await readFile(join(args.targetPath, "tracked.txt"), "utf8"),
        ).toBe("tracked\n");
      } finally {
        await harness.experimental_dispose();
      }
    },
  );

  it("preserves the checkout and reports an optional sharing failure", async () => {
    const args = await fixture();
    const events: string[] = [];
    await expect(
      createWorktree({
        ...args,
        shareStorage: async () => {
          throw new Error("sharing unavailable");
        },
        onProgress: (event) => events.push(event.text),
      }),
    ).resolves.toEqual({ path: args.targetPath });
    expect(existsSync(args.completionPath)).toBe(true);
    expect(await readFile(join(args.targetPath, "tracked.txt"), "utf8")).toBe(
      "tracked\n",
    );
    expect(events).toContain("Storage sharing failed: sharing unavailable");
  });
});
