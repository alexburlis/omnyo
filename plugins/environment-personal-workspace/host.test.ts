import { spawn } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { afterEach, describe, expect, it } from "vitest";
import { createPersonalWorkspaceHostEntry } from "./host.js";
import { removeTree } from "./host/remove-tree.js";

const temporaryRoots: string[] = [];

async function createDataDir(): Promise<string> {
  const root = await mkdtemp(
    join(tmpdir(), "omnyo-personal-workspace-plugin-"),
  );

  temporaryRoots.push(root);

  return join(root, "plugin-data");
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

function createHarness(dataDir: string) {
  return experimental_createHostEntryHarness(
    createPersonalWorkspaceHostEntry(),
    {
      experimental_paths: { dataDir, tempDir: join(dataDir, "tmp") },
    },
  );
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => removeTree(root)));
});

describe("personal workspace host entry", () => {
  it("isolates empty directories by audience and operation, verifies resume and refuses foreign or dirty work", async () => {
    const dataDir = await createDataDir();
    await mkdir(dataDir, { recursive: true });
    const harness = createHarness(dataDir);

    const key = {
      operationId: "34335ba1-029b-4ce8-918e-d6cee511dcd8",
      hostId: "host",
      workspaceId: "workspace",
      projectId: "project",
      assignmentId: "a",
      generation: 1,
      audience: "owner",
    };

    const first = await harness.experimental_call("protectedEmpty", {
      key,
      previous: null,
    });

    expect((await stat(first.path)).mode & 0o777).toBe(0o700);
    expect(
      await harness.experimental_call("protectedEmpty", {
        key,
        previous: first,
      }),
    ).toEqual(first);
    await expect(
      harness.experimental_call("protectedEmpty", { key, previous: null }),
    ).rejects.toThrow();
    const other = { ...key, audience: "other" };

    const second = await harness.experimental_call("protectedEmpty", {
      key: other,
      previous: null,
    });

    expect(second.path).not.toEqual(first.path);
    await expect(
      harness.experimental_call("protectedEmpty", {
        key: other,
        previous: first,
      }),
    ).rejects.toThrow();
    await expect(
      harness.experimental_call("retireProtectedEmpty", {
        key,
        previous: { ...first, identity: "foreign" },
      }),
    ).rejects.toThrow();
    await writeFile(join(first.path, "keep"), "unsaved");
    await expect(
      harness.experimental_call("retireProtectedEmpty", {
        key,
        previous: first,
      }),
    ).rejects.toThrow();
    await expect(
      harness.experimental_call("removeWorkspace", {
        path: first.path,
        pathKey: "other",
      }),
    ).rejects.toThrow();
    expect(existsSync(join(first.path, "keep"))).toBe(true);
    await harness.experimental_call("retireProtectedEmpty", {
      key: other,
      previous: second,
    });
    expect(existsSync(second.path)).toBe(false);
  });

  it("kills processes still running inside a workspace before removing it", async ({
    skip,
  }) => {
    skip(
      process.platform === "win32",
      "killProcessesWithCwdUnder does not enumerate process working directories on Windows",
    );
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);

    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_busy",
    });

    const child = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 300_000)"],
      {
        cwd: created.path,
        detached: true,
        stdio: "ignore",
      },
    );

    child.unref();

    try {
      const removed = await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_busy",
        path: created.path,
      });

      expect(removed).toEqual({ removed: true });
      expect(existsSync(created.path)).toBe(false);
      expect(isPidAlive(child.pid ?? 0)).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("creates a thread's workspace under the plugin data dir and removes it with its contents", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);

    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_a",
    });

    expect(created.path).toBe(join(dataDir, "workspaces", "thr_a"));
    expect(existsSync(created.path)).toBe(true);
    await writeFile(join(created.path, "notes.md"), "hello\n");

    expect(
      await harness.experimental_call("createWorkspace", { pathKey: "thr_a" }),
    ).toEqual(created);
    expect(existsSync(join(created.path, "notes.md"))).toBe(true);

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_a",
        path: created.path,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(created.path)).toBe(false);
    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_a",
        path: created.path,
      }),
    ).toEqual({ removed: false });
  });

  it("removes a workspace core made, so a migrated environment can retire", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);

    const legacyPath = join(
      dataDir,
      "..",
      "personal-workspaces",
      "env_migrated",
    );

    await mkdir(legacyPath, { recursive: true });
    await writeFile(join(legacyPath, "notes.md"), "hello\n");

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "env_migrated",
        path: legacyPath,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(legacyPath)).toBe(false);
  });

  it("finds an interrupted workspace from its path key when the path is unknown", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);

    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_interrupted",
    });

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_interrupted",
        path: null,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(created.path)).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "removes a read-only Go module cache without changing permissions outside the workspace",
    async () => {
      const dataDir = await createDataDir();
      const harness = createHarness(dataDir);

      const created = await harness.experimental_call("createWorkspace", {
        pathKey: "thr_readonly",
      });

      const outside = join(dataDir, "..", "outside");
      const outsideDirectory = join(outside, "directory");
      const hardLinkedFile = join(outside, "hard-linked.txt");
      await mkdir(outsideDirectory, { recursive: true });
      await writeFile(hardLinkedFile, "h");
      await chmod(hardLinkedFile, 0o444);
      await chmod(outsideDirectory, 0o555);
      const module = join(created.path, ".module-cache", "pkg", "mod", "x@v1");
      await mkdir(module, { recursive: true });
      await writeFile(join(module, "go.mod"), "module x\n");
      await symlink(outsideDirectory, join(module, "directory-link"));
      await link(hardLinkedFile, join(module, "hard-link"));
      await chmod(join(module, "go.mod"), 0o444);
      await chmod(module, 0o555);

      expect(
        await harness.experimental_call("removeWorkspace", {
          pathKey: "thr_readonly",
          path: created.path,
        }),
      ).toEqual({ removed: true });
      expect(existsSync(created.path)).toBe(false);
      expect({
        directory: ((await stat(outsideDirectory)).mode & 0o777).toString(8),
        hardLinked: ((await stat(hardLinkedFile)).mode & 0o777).toString(8),
      }).toEqual({ directory: "555", hardLinked: "444" });
    },
  );

  it("refuses a path outside the personal workspace roots", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const outside = join(dataDir, "..", "checkouts", "omnyo");

    await expect(
      harness.experimental_call("removeWorkspace", {
        pathKey: "outside",
        path: outside,
      }),
    ).rejects.toThrow(/outside the personal workspace roots/);

    const spoofedRoot = await mkdtemp(join(tmpdir(), "omnyo-spoofed-root-"));
    temporaryRoots.push(spoofedRoot);
    const spoofedLegacy = join(spoofedRoot, "personal-workspaces", "victim");
    await mkdir(spoofedLegacy, { recursive: true });

    await expect(
      harness.experimental_call("removeWorkspace", {
        pathKey: "victim",
        path: spoofedLegacy,
      }),
    ).rejects.toThrow(/outside the personal workspace roots/);
    expect(existsSync(spoofedLegacy)).toBe(true);

    const symlinkTarget = join(dataDir, "workspaces", "thr_link");
    await mkdir(join(dataDir, "workspaces"), { recursive: true });
    await symlink(spoofedLegacy, symlinkTarget);

    await expect(
      harness.experimental_call("removeWorkspace", {
        pathKey: "thr_link",
        path: symlinkTarget,
      }),
    ).rejects.toThrow(/symlink/);
    expect(existsSync(spoofedLegacy)).toBe(true);

    await expect(
      harness.experimental_call("createWorkspace", { pathKey: "../escape" }),
    ).rejects.toThrow(/single path segment/);
  });
});
