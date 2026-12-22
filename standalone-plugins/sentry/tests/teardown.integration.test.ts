import { execFileSync, spawn } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { hostContract } from "../contract";
import entry from "../host";
import { GitHost } from "../src/git-host";
import { SentryRunner } from "../src/runner";
import { SentryStore } from "../src/store";
import { incident, route } from "./fixtures";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

async function fixture(ignored = "ignored.txt\n", tracked: string[] = []) {
  const root = await mkdtemp(join(tmpdir(), "sentry-teardown-test-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const path = join(root, "worktree");
  await mkdir(source);
  git(source, "init", "-b", "main");
  git(source, "config", "commit.gpgsign", "false");
  git(source, "config", "user.name", "Sentry Test");
  git(source, "config", "user.email", "test@example.invalid");
  await writeFile(join(source, "source.txt"), "base\n");
  await writeFile(join(source, ".gitignore"), ignored);

  for (const file of tracked) {
    const path = join(source, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "export {};\n");
  }

  git(source, "add", "source.txt", ".gitignore", ...tracked);
  git(source, "commit", "-m", "baseline");
  const baseSha = git(source, "rev-parse", "HEAD");
  const branch = "sentry/teardown-fixture";
  git(source, "worktree", "add", "-b", branch, path, baseSha);
  await writeFile(join(path, "source.txt"), "repair\n");
  git(path, "add", "source.txt");
  git(path, "commit", "-m", "repair");
  const head = git(path, "rev-parse", "HEAD");

  const native = experimental_createHostEntryHarness(entry, {
    experimental_paths: { dataDir: root, tempDir: root },
  });

  cleanup.push(() => native.experimental_dispose());

  const host = createFakePluginHost({
    pluginId: "sentry",
    experimental_callHostRpc: (call) => {
      expect(call.method).toBe("removeWorktree");
      expect(call.input).toEqual({
        sourcePath: expect.any(String),
        path: expect.any(String),
        branch: expect.any(String),
      });

      return native.experimental_call(
        "removeWorktree",
        hostContract.removeWorktree.input.parse(call.input),
        { signal: call.signal },
      );
    },
  });

  cleanup.push(() => host.harness.lifecycle.dispose());
  const runner = new SentryRunner(host.api, async () => ({ apiOrigin: "https://de.sentry.io" }));
  cleanup.push(() => runner.dispose());
  const configured = runner.store.saveRoute({ ...route(), repositoryPath: source });
  runner.store.savePolicy({ projectId: configured.projectId, autoSolve: true, dailyLimit: 10 });
  const run = runner.store.enqueue(incident(), configured);
  runner.store.updateRun(run.id, {
    state: "needs-evidence",
    worktreePath: path,
    baseSha,
    branch,
    environmentKey: "owned-teardown",
  });
  runner.registerEnvironment();

  const provider =
    host.harness.inspection.registrations.environmentProviders.get("sentry-worktree");

  if (!provider) throw new Error("Sentry environment provider was not registered");

  const remove = () =>
    provider.remove({
      environment: null,
      hostId: configured.hostId,
      path,
      pathKey: "owned-teardown",
      resource: { runId: run.id, sourcePath: source, branch, baseSha },
      attempt: 1,
      report: { step() {}, log() {} },
      signal: new AbortController().signal,
    });

  const persisted = () => new SentryStore(host.api.storage).getRun(run.id);

  return {
    root,
    source,
    path,
    baseSha,
    branch,
    head,
    native,
    runner,
    run,
    remove,
    persisted,
    host,
  };
}

async function generatedOutputsFixture() {
  const f = await fixture(
    [
      "/apps/server/src/generated/",
      "/packages/plugin-build/src/generated/",
      "/packages/templates/src/generated/",
      "/packages/other/src/generated/",
      "/.tmp/",
    ].join("\n") + "\n",
    // Tracked siblings keep Git from collapsing the entire apps/ and packages/ trees.
    [
      "apps/server/src/index.ts",
      "packages/plugin-build/src/index.ts",
      "packages/templates/src/index.ts",
    ],
  );

  const files = [
    "apps/server/src/generated/omnyo-official-marketplace/marketplace.json",
    "packages/plugin-build/src/generated/plugin-theme.generated.ts",
    "packages/plugin-build/src/generated/runtime-export-manifest.generated.ts",
    "packages/templates/src/generated/plugin-starter-files.generated.ts",
    "packages/templates/src/generated/templates.generated.ts",
  ];

  for (const file of files) {
    const path = join(f.path, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.endsWith(".json") ? "{}\n" : "export {};\n");
  }

  const retire = () =>
    new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha);

  return { ...f, retire };
}

describe("owned worktree teardown preserves source independently of verification", () => {
  it.each(["post-verification evidence commit", "interrupted without verification"])(
    "removes a clean retained branch after %s and records its actual head",
    async (scenario) => {
      const f = await fixture();

      if (scenario === "post-verification evidence commit") {
        const verification = await f.native.experimental_call("verify", {
          runId: f.run.id,
          path: f.path,
          baseSha: f.baseSha,
          head: f.head,
          changedFiles: ["source.txt"],
          checks: [
            {
              name: "Fixture check",
              command: process.execPath,
              args: ["-e", "process.exit(0)"],
              timeoutMs: 5000,
            },
          ],
        });

        f.runner.store.updateRun(f.run.id, { verification });
        await writeFile(join(f.path, "evidence.txt"), "verified evidence\n");
        git(f.path, "add", "evidence.txt");
        git(f.path, "commit", "-m", "record evidence after verification");
      }

      const preservedHead = git(f.path, "rev-parse", "HEAD");
      expect(f.persisted().verification?.head ?? null).toBe(
        scenario === "post-verification evidence commit" ? f.head : null,
      );
      expect(await f.remove()).toEqual({ status: "removed" });
      await expect(access(f.path)).rejects.toThrow();
      expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(preservedHead);
      expect(git(f.source, "show", preservedHead + ":source.txt")).toBe("repair");

      if (scenario === "post-verification evidence commit") {
        expect(preservedHead).not.toBe(f.head);
        expect(git(f.source, "show", preservedHead + ":evidence.txt")).toBe("verified evidence");
      }

      expect(f.persisted().preservedSha).toBe(preservedHead);
      expect(f.persisted().verification?.head ?? null).toBe(
        scenario === "post-verification evidence commit" ? f.head : null,
      );
      expect(await f.remove()).toEqual({ status: "removed" });
      expect(f.persisted().preservedSha).toBe(preservedHead);
    },
  );

  it.each(["tracked", "untracked", "ignored"])(
    "refuses removal while %s content exists and preserves its bytes",
    async (kind) => {
      const f = await fixture();
      const file = join(f.path, kind === "tracked" ? "source.txt" : kind + ".txt");
      await writeFile(file, "unique unsaved source\n");
      await expect(f.remove()).rejects.toThrow("uncommitted, untracked or ignored content");
      expect(await readFile(file, "utf8")).toBe("unique unsaved source\n");
      expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
      expect(f.persisted().preservedSha ?? null).toBeNull();
    },
  );

  it("refuses removal when the retained branch no longer points at the worktree head", async () => {
    const f = await fixture();
    const mismatchedSource = join(f.root, "mismatched-source");
    git(f.root, "clone", "--no-local", f.source, mismatchedSource);
    git(mismatchedSource, "branch", f.branch, f.baseSha);
    f.runner.store.updateRun(f.run.id, {
      route: { ...f.run.route, repositoryPath: mismatchedSource },
    });
    await expect(f.remove()).rejects.toThrow("Unique source has not been preserved and recorded");
    await access(f.path);
    expect(git(f.path, "rev-parse", "HEAD")).toBe(f.head);
    expect(git(mismatchedSource, "rev-parse", "refs/heads/" + f.branch)).toBe(f.baseSha);
    expect(f.persisted().preservedSha ?? null).toBeNull();
  });

  it("cleans only a workflow's recorded previous repository after a diagnosed handoff", async () => {
    const f = await fixture();
    const other = join(f.root, "next-source");
    git(f.root, "clone", "--no-local", f.source, other);
    f.host.api.storage
      .database()
      .prepare("INSERT INTO workflow_bindings VALUES (?,?)")
      .run(f.run.id, "{}");
    f.runner.store.updateRun(f.run.id, { route: { ...f.run.route, repositoryPath: other } });
    await expect(f.remove()).resolves.toEqual({ status: "removed" });
    await expect(access(f.path)).rejects.toThrow();
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
    expect(git(other, "rev-parse", "HEAD")).toBe(f.baseSha);
  });

  it("refuses removal when the worktree has changed branch identity", async () => {
    const f = await fixture();
    git(f.path, "branch", "-m", "sentry/other-owner");
    await expect(f.remove()).rejects.toThrow("Worktree branch changed");
    expect(git(f.path, "branch", "--show-current")).toBe("sentry/other-owner");
    expect(git(f.path, "rev-parse", "HEAD")).toBe(f.head);
    expect(f.persisted().preservedSha ?? null).toBeNull();
  });

  it("does not fabricate a preservation head when the worktree is already absent", async () => {
    const f = await fixture();
    git(f.source, "worktree", "remove", f.path);
    expect(await f.remove()).toEqual({ status: "removed" });
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
    expect(f.persisted().preservedSha ?? null).toBeNull();
  });

  it("retires a clean owned checkout and verifies an already completed removal", async () => {
    const f = await fixture();
    const host = new GitHost();
    const retire = () => host.autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha);

    await expect(retire()).resolves.toEqual({ removed: true, preservedSha: f.head });
    await expect(access(f.path)).rejects.toThrow();
    expect(git(f.source, "worktree", "list", "--porcelain")).not.toContain(
      (await realpath(f.root)) + "/worktree",
    );
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
    await expect(retire()).resolves.toEqual({ removed: true, preservedSha: f.head });
  });

  it.each(["ignored.txt", "untracked.txt", "source.txt"])(
    "holds %s without losing its contents",
    async (name) => {
      const f = await fixture();
      const file = join(f.path, name);
      await writeFile(file, "unpreserved keeper\n");

      await expect(
        new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha),
      ).rejects.toThrow("uncommitted, untracked or ignored content");
      expect(await readFile(file, "utf8")).toBe("unpreserved keeper\n");
      expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
    },
  );

  it("retires a clean checkout that only holds regenerable ignored build and dependency artifacts", async () => {
    const f = await fixture();
    await writeFile(
      join(f.path, ".gitignore"),
      [
        "node_modules/",
        ".turbo/",
        "dist/",
        "ignored.txt",
        "tsconfig.tsbuildinfo",
        "bundle-stats.json",
        ".DS_Store",
      ].join("\n") + "\n",
    );
    git(f.path, "add", ".gitignore");
    git(f.path, "commit", "-m", "add gitignore");
    const updatedHead = git(f.path, "rev-parse", "HEAD");

    await mkdir(join(f.path, "node_modules/pkg"), { recursive: true });
    await writeFile(join(f.path, "node_modules/pkg/index.js"), "module.exports = 1;\n");
    await mkdir(join(f.path, ".turbo/cache"), { recursive: true });
    await writeFile(join(f.path, ".turbo/cache/run.json"), "{}\n");
    await mkdir(join(f.path, "dist"), { recursive: true });
    await writeFile(join(f.path, "dist/app.js"), "console.log(1);\n");
    await writeFile(join(f.path, "tsconfig.tsbuildinfo"), "{}\n");
    await writeFile(join(f.path, "bundle-stats.json"), "{}\n");
    await writeFile(join(f.path, ".DS_Store"), "junk\n");

    const retire = () =>
      new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha);

    await expect(retire()).resolves.toEqual({ removed: true, preservedSha: updatedHead });
    await expect(access(f.path)).rejects.toThrow();
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(updatedHead);
  });

  it("retires a checkout with the Omnyo generated outputs and preserves its branch", async () => {
    const f = await generatedOutputsFixture();
    expect(
      git(f.path, "status", "--porcelain", "--untracked-files=normal", "--ignored=traditional"),
    ).toBe(
      [
        "!! apps/server/src/generated/",
        "!! packages/plugin-build/src/generated/",
        "!! packages/templates/src/generated/",
      ].join("\n"),
    );

    await expect(f.retire()).resolves.toEqual({ removed: true, preservedSha: f.head });
    await expect(access(f.path)).rejects.toThrow();
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
  });

  it("retires a checkout with plugin-sdk and omnyo-app generated outputs while holding unknown files", async () => {
    const f = await fixture(
      [
        "/packages/plugin-sdk/bundled-types/",
        "/packages/plugin-sdk/private-artifact/",
        "/packages/omnyo-app/bundled-types/",
        "/packages/omnyo-app/app/",
        "/packages/omnyo-app/host-daemon/",
        "/packages/omnyo-app/server/",
      ].join("\n") + "\n",
      ["packages/plugin-sdk/package.json", "packages/omnyo-app/package.json"],
    );

    const files = [
      "packages/plugin-sdk/bundled-types/omnyo-plugin-sdk.d.ts",
      "packages/plugin-sdk/bundled-types/omnyo-plugin-sdk-host.d.ts",
      "packages/plugin-sdk/private-artifact/manifest.json",
      "packages/plugin-sdk/private-artifact/omnyo-plugin-sdk-0.6.64-010d543a20a8.tgz",
      "packages/omnyo-app/bundled-types/index.d.ts",
      "packages/omnyo-app/bundled-types/index.d.ts.meta.json",
      "packages/omnyo-app/app/dist/index.js",
      "packages/omnyo-app/host-daemon/dist/daemon-bundle.mjs",
      "packages/omnyo-app/server/dist/index.js",
    ];

    for (const file of files) {
      const target = join(f.path, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, "generated\n");
    }

    const retire = () =>
      new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha);

    const unknown = join(f.path, "packages/omnyo-app/app/keep.txt");
    await writeFile(unknown, "keep\n");
    await expect(retire()).rejects.toThrow("uncommitted, untracked or ignored content");
    await rm(unknown);

    await expect(retire()).resolves.toEqual({ removed: true, preservedSha: f.head });
    await expect(access(f.path)).rejects.toThrow();
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(f.head);
  });

  it.each([
    "apps/server/src/generated/omnyo-official-marketplace/keeper.json",
    "packages/plugin-build/src/generated/.cache/keeper.ts",
    "packages/other/src/generated/plugin-theme.generated.ts",
    ".tmp/keeper.txt",
  ])("holds unknown ignored output at %s alongside the Omnyo outputs", async (file) => {
    const f = await generatedOutputsFixture();
    const keeper = join(f.path, file);
    await mkdir(dirname(keeper), { recursive: true });
    await writeFile(keeper, "unpreserved keeper\n");

    await expect(f.retire()).rejects.toThrow("uncommitted, untracked or ignored content");
    expect(await readFile(keeper, "utf8")).toBe("unpreserved keeper\n");
  });

  it("holds an unknown empty directory inside a recognized generated directory", async () => {
    const f = await generatedOutputsFixture();
    const keeper = join(f.path, "packages/templates/src/generated/unknown-empty");
    await mkdir(keeper);

    await expect(f.retire()).rejects.toThrow("uncommitted, untracked or ignored content");
    expect((await lstat(keeper)).isDirectory()).toBe(true);
  });

  it("holds a symlink with the name of a recognized generated file", async () => {
    const f = await generatedOutputsFixture();
    const output = join(f.path, "packages/templates/src/generated/templates.generated.ts");
    await rm(output);
    await symlink(join(f.path, "source.txt"), output);

    await expect(f.retire()).rejects.toThrow("uncommitted, untracked or ignored content");
    expect((await lstat(output)).isSymbolicLink()).toBe(true);
  });

  it("holds a symlink with the name of a recognized generated directory", async () => {
    const f = await generatedOutputsFixture();
    const output = join(f.path, "apps/server/src/generated/omnyo-official-marketplace");
    const external = join(f.root, "marketplace");
    await mkdir(external);
    await writeFile(join(external, "marketplace.json"), "{}\n");
    await rm(output, { recursive: true });
    await symlink(external, output, "dir");

    await expect(f.retire()).rejects.toThrow("uncommitted, untracked or ignored content");
    expect((await lstat(output)).isSymbolicLink()).toBe(true);
  });

  it("holds a checkout when regenerable ignored outputs sit alongside a non-regenerable ignored file", async () => {
    const f = await fixture();
    await writeFile(join(f.path, ".gitignore"), "node_modules/\nignored.txt\n");
    git(f.path, "add", ".gitignore");
    git(f.path, "commit", "-m", "ignore files");
    const branchHead = git(f.path, "rev-parse", "HEAD");

    await mkdir(join(f.path, "node_modules/pkg"), { recursive: true });
    await writeFile(join(f.path, "node_modules/pkg/index.js"), "module.exports = 1;\n");
    const keeper = join(f.path, "ignored.txt");
    await writeFile(keeper, "private local config\n");

    await expect(
      new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha),
    ).rejects.toThrow("uncommitted, untracked or ignored content");
    expect(await readFile(keeper, "utf8")).toBe("private local config\n");
    expect(git(f.source, "rev-parse", "refs/heads/" + f.branch)).toBe(branchHead);
  });

  it("holds generated outputs when an environment leases a descendant or its alias", async () => {
    const f = await generatedOutputsFixture();
    const host = new GitHost();
    const descendant = join(await realpath(f.path), "packages/templates/src/generated");
    const alias = join(f.root, "workspace-alias");
    await symlink(descendant, alias, "dir");

    for (const workspace of [descendant, alias]) {
      await expect(
        host.autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha, [workspace]),
      ).rejects.toThrow("still uses this checkout");
      expect(git(f.path, "rev-parse", "HEAD")).toBe(f.head);
    }
  });

  it("holds an absent checkout with a stale registration", async () => {
    const f = await fixture();
    await rm(f.path, { recursive: true });

    await expect(
      new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha),
    ).rejects.toThrow("registration");
    expect(git(f.source, "worktree", "list", "--porcelain")).toContain(
      (await realpath(f.root)) + "/worktree",
    );
  });

  it("holds a live process without stopping it", async () => {
    const f = await fixture();

    const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd: f.path,
      stdio: "ignore",
    });

    const exited = new Promise<void>((resolve) => worker.once("close", () => resolve()));
    cleanup.push(async () => {
      worker.kill();
      await exited;
    });
    await new Promise<void>((resolve, reject) => {
      worker.once("spawn", resolve);
      worker.once("error", reject);
    });

    await expect(
      new GitHost().autoSolveCleanupWorktree(f.source, f.path, f.branch, f.baseSha),
    ).rejects.toThrow("process");
    expect(worker.exitCode).toBeNull();
    expect(worker.signalCode).toBeNull();
    expect(git(f.path, "rev-parse", "HEAD")).toBe(f.head);
  });
});
