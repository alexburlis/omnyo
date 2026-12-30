import { execFileSync, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  EMPTY_PROVIDER_NATIVE_ROOTS,
  EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
} from "@omnyo/domain";
import { createHostWatcher } from "./watcher/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  drainIsolatedFilesystemReaders,
  IsolatedCommandMetadataCatalog,
  IsolatedFilesystemMutator,
  STANDBY_IDLE_TIMEOUT_MS,
  startFileChunkReader,
  readIsolatedFilesystemCommand,
} from "./workspace-read-client.js";

const { children, forkOptions } = vi.hoisted(() => ({
  children: [] as ChildProcess[],
  forkOptions: { stopOnFork: false },
}));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();

  return {
    ...original,
    fork: (...args: Parameters<typeof original.fork>) => {
      const child = original.fork(...args);
      children.push(child);

      if (forkOptions.stopOnFork) child.kill("SIGSTOP");

      return child;
    },
  };
});

const directories: string[] = [];

const mutators: IsolatedFilesystemMutator[] = [];

const catalogs: IsolatedCommandMetadataCatalog[] = [];

async function repository(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "omnyo-git-reader-"));
  directories.push(directory);
  execFileSync("git", ["init", "-b", "main", directory], { stdio: "ignore" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Omnyo Test",
      "-c",
      "user.email=omnyo@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "Initial",
    ],
    { cwd: directory, stdio: "ignore" },
  );
  execFileSync("git", ["branch", "topic"], { cwd: directory, stdio: "ignore" });

  return directory;
}

function mutator(dataDir: string): IsolatedFilesystemMutator {
  const owner = new IsolatedFilesystemMutator({ dataDir });
  mutators.push(owner);

  return owner;
}

function runningPids(): number[] {
  return children.flatMap((child) => {
    if (child.pid === undefined) return [];

    try {
      process.kill(child.pid, 0);

      return [child.pid];
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH")
        return [];
      throw error;
    }
  });
}

async function waitForExit(pids = runningPids()): Promise<void> {
  for (
    let attempts = 0;
    attempts < 100 && runningPids().some((pid) => pids.includes(pid));
    attempts += 1
  ) {
    await delay(10);
  }

  expect(runningPids().filter((pid) => pids.includes(pid))).toEqual([]);
}

function branches(owner: IsolatedFilesystemMutator, repo: string) {
  return owner.execute({
    type: "host.list_branch_options",
    path: repo,
    limit: 50,
    remoteRefresh: "none",
  });
}

afterEach(async () => {
  forkOptions.stopOnFork = false;
  vi.useRealTimers();
  await Promise.all(mutators.splice(0).map((owner) => owner.dispose()));
  await Promise.all(catalogs.splice(0).map((catalog) => catalog.dispose()));

  for (const child of children) {
    if (child.pid !== undefined && runningPids().includes(child.pid)) {
      child.kill("SIGCONT");
    }
  }

  await waitForExit();
  children.length = 0;
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("isolated Git reader lifecycle", () => {
  it("shares one warm Git/mutating reader across repositories, retires it when idle, and recreates the same Git result", async () => {
    const repos = await Promise.all([repository(), repository()]);
    const owner = mutator(repos[0]!);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const results = await Promise.all(
      repos.map((repo) => branches(owner, repo)),
    );

    for (const result of results)
      expect(result.branches).toEqual(["main", "topic"]);
    const initialPids = runningPids();
    expect(initialPids).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(44_000);
    expect(await branches(owner, `${repos[0]}/.`)).toEqual(results[0]);
    expect(runningPids()).toEqual(initialPids);
    await vi.advanceTimersByTimeAsync(44_000);
    expect(runningPids()).toEqual(initialPids);
    await vi.advanceTimersByTimeAsync(1_000);
    await waitForExit();

    expect(await branches(owner, repos[0]!)).toEqual(results[0]);
    const recreatedPids = runningPids();
    expect(recreatedPids).toHaveLength(1);
    expect(initialPids).not.toContain(recreatedPids[0]);
  });

  it.skipIf(process.platform === "win32")(
    "keeps pending Git requests alive beyond the idle deadline and drains them on owner disposal",
    async () => {
      const repo = await repository();
      const owner = mutator(repo);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const expected = await branches(owner, repo);
      const child = children[0]!;
      expect(child.kill("SIGSTOP")).toBe(true);
      const pending = branches(owner, repo);
      let settled = false;
      void pending.finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(settled).toBe(false);
      expect(runningPids()).toEqual([child.pid]);
      await owner.dispose();
      expect(child.kill("SIGCONT")).toBe(true);
      expect(await pending).toEqual(expected);
      await waitForExit();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(vi.getTimerCount()).toBe(0);
      await expect(branches(owner, repo)).rejects.toMatchObject({
        code: "filesystem_mutator_stopped",
      });
      expect(runningPids()).toEqual([]);
    },
  );
});

describe("isolated filesystem mutator recovery", () => {
  async function killChildren(): Promise<void> {
    for (const child of children) child.kill("SIGKILL");
    await waitForExit();
  }

  it("replaces a dead mutation reader instead of failing later mutations", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omnyo-mutator-"));
    directories.push(directory);
    const owner = mutator(directory);

    const mkdir = (name: string) =>
      owner.execute({
        type: "host.mkdir",
        path: path.join(directory, name),
        recursive: true,
      });

    await mkdir("first");
    await killChildren();
    await expect(mkdir("second")).resolves.toBeDefined();
  });

  it("retires an idle mutator reader after the idle timeout and restarts it lazily", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omnyo-mutator-idle-"));
    directories.push(directory);
    const owner = mutator(directory);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await owner.execute({
      type: "host.mkdir",
      path: path.join(directory, "first"),
      recursive: true,
    });
    expect(runningPids()).toHaveLength(1);
    const firstPid = runningPids()[0]!;

    await vi.advanceTimersByTimeAsync(44_000);
    expect(runningPids()).toEqual([firstPid]);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await waitForExit([firstPid]);
    expect(runningPids()).toEqual([]);

    await owner.execute({
      type: "host.mkdir",
      path: path.join(directory, "second"),
      recursive: true,
    });
    expect(runningPids()).toHaveLength(1);
    expect(runningPids()[0]).not.toBe(firstPid);
  });

  it("replaces a dead Git reader before its idle deadline", async () => {
    const repo = await repository();
    const owner = mutator(repo);
    const expected = await branches(owner, repo);
    await killChildren();

    expect(await branches(owner, repo)).toEqual(expected);
  });

  it.skipIf(process.platform === "win32")(
    "waits for a slow reader start and reports an unsent mutation as retryable",
    async () => {
      const repo = await repository();
      const owner = mutator(repo);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      forkOptions.stopOnFork = true;
      const pending = branches(owner, repo);

      const outcome = pending.then(
        () => null,
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(10_000);
      expect(children).toHaveLength(1);
      expect(runningPids()).toEqual([children[0]!.pid]);
      await vi.advanceTimersByTimeAsync(20_000);
      const error = await outcome;
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toMatchObject({ code: "mutation_outcome_unknown" });
      expect(error).toMatchObject({
        code: "workspace_read_timeout",
        message: "Workspace reader did not become ready",
      });
      children[0]!.kill("SIGCONT");
    },
  );
});

describe("isolated filesystem reader pool", () => {
  afterEach(async () => {
    await drainIsolatedFilesystemReaders();
  });

  it("returns binary file chunks across the isolated read process", async () => {
    const directory = await repository();
    const target = path.join(directory, "sample.dat");
    await writeFile(target, Buffer.from([0, 129, 255]));

    const result = await readIsolatedFilesystemCommand(
      {
        type: "host.read_file_chunk",
        path: target,
        rootPath: directory,
        offset: 1,
        length: 2,
        revision: null,
      },
      {},
    );

    expect(Buffer.from(result.content)).toEqual(Buffer.from([129, 255]));
  });

  it("serves concurrent file chunks through one running reader and replaces it after exit", async () => {
    const directory = await repository();
    const target = path.join(directory, "image.jpg");
    const bytes = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    await writeFile(target, bytes);

    const read = (offset: number) =>
      readIsolatedFilesystemCommand({
        type: "host.read_file_chunk",
        path: target,
        rootPath: directory,
        offset,
        length: 1,
        revision: null,
      });

    startFileChunkReader();
    expect(children).toHaveLength(1);

    const responses = await Promise.all(
      Array.from(bytes, (_, index) => read(index)),
    );

    expect(responses.map((result) => result.content[0])).toEqual([...bytes]);
    expect(children).toHaveLength(1);
    children[0]!.kill("SIGKILL");
    await waitForExit();
    expect((await read(2)).content[0]).toBe(3);
    expect(children).toHaveLength(2);
    await drainIsolatedFilesystemReaders();
    await waitForExit();
  });

  function pathsExist(target: string) {
    return readIsolatedFilesystemCommand({
      type: "host.paths_exist",
      paths: [target, path.join(target, "missing")],
    });
  }

  it("reuses a warm reader for sequential reads, gives concurrent reads their own reader, and replaces dead readers", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omnyo-reader-pool-"));
    directories.push(directory);

    const expected = {
      existence: {
        [directory]: true,
        [path.join(directory, "missing")]: false,
      },
    };

    expect(await pathsExist(directory)).toEqual(expected);
    expect(await pathsExist(directory)).toEqual(expected);
    expect(children).toHaveLength(1);

    expect(
      await Promise.all([pathsExist(directory), pathsExist(directory)]),
    ).toEqual([expected, expected]);
    expect(children).toHaveLength(2);

    for (const child of children) child.kill("SIGKILL");
    await waitForExit();

    expect(await pathsExist(directory)).toEqual(expected);
    expect(children).toHaveLength(3);
    expect(runningPids()).toEqual([children[2]!.pid]);

    await drainIsolatedFilesystemReaders();
    await waitForExit();
  });

  it("retires the idle standby chunk reader and restarts one on subsequent reads", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omnyo-standby-idle-"));
    directories.push(directory);

    const filePath = path.join(directory, "payload.bin");
    const bytes = new Uint8Array(64).fill(7);
    await writeFile(filePath, bytes);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    startFileChunkReader();
    expect(children).toHaveLength(1);
    const firstPid = children[0]!.pid;
    expect(firstPid).toBeTypeOf("number");

    await vi.advanceTimersByTimeAsync(STANDBY_IDLE_TIMEOUT_MS);
    vi.useRealTimers();
    await waitForExit([firstPid!]);

    const response = await readIsolatedFilesystemCommand({
      type: "host.read_file_chunk",
      path: filePath,
      rootPath: directory,
      offset: 0,
      length: 16,
      revision: null,
    });

    expect(response.content[0]).toBe(7);
    expect(children).toHaveLength(2);
    await drainIsolatedFilesystemReaders();
    await waitForExit();
  });

  it("caps active pool readers at 2, queues abortable waiters cleanly, and shares one warm git/mutating child", async () => {
    const repos = await Promise.all(
      Array.from({ length: 6 }, () => repository()),
    );

    const directory = repos[0]!;

    const calls = Array.from({ length: 10 }, () => pathsExist(directory));
    expect(runningPids().length).toBeLessThanOrEqual(2);

    const controller = new AbortController();

    const aborted = readIsolatedFilesystemCommand(
      { type: "host.paths_exist", paths: [directory] },
      { signal: controller.signal },
    );

    controller.abort();
    await expect(aborted).rejects.toThrow();

    await Promise.all(calls);
    expect(runningPids().length).toBeLessThanOrEqual(2);
    await drainIsolatedFilesystemReaders();
    await waitForExit();

    const owner = mutator(directory);
    await Promise.all(repos.map((repo) => branches(owner, repo)));
    expect(runningPids().length).toBeLessThanOrEqual(1);
  });

  it("deduplicates concurrent workspace.status reads for the same workspacePath", async () => {
    const repo = await repository();
    const before = children.length;

    const command = {
      type: "workspace.status" as const,
      environmentId: "env-1",
      workspaceContext: {
        workspacePath: repo,
      },
      maxFiles: 50,
      maxUntrackedLineStatFiles: 25,
      maxUntrackedLineStatBytes: 256 * 1024,
    };

    const [first, second] = await Promise.all([
      readIsolatedFilesystemCommand(command),
      readIsolatedFilesystemCommand({ ...command, environmentId: "env-2" }),
    ]);

    expect(second).toEqual(first);
    expect(first.outcome).toBe("available");
    expect(children.length - before).toBe(1);
    await drainIsolatedFilesystemReaders();
    await waitForExit();
  });
});

describe("isolated command metadata catalog", () => {
  function createMetadataCatalog(): IsolatedCommandMetadataCatalog {
    const catalog = new IsolatedCommandMetadataCatalog(() => undefined, {
      ...createHostWatcher(),
      watchPathRoot(args) {
        queueMicrotask(args.onReady);

        return () => undefined;
      },
    });

    catalogs.push(catalog);

    return catalog;
  }

  function metadataCommand(cwd: string, providerId = "test") {
    return {
      type: "host.list_command_metadata" as const,
      providerId,
      cwd,
      nativeRoots: {
        skills: EMPTY_PROVIDER_NATIVE_ROOTS,
        commands: EMPTY_PROVIDER_NATIVE_ROOTS,
        resolved: EMPTY_PROVIDER_RESOLVED_NATIVE_ROOTS,
      },
      sharedSkillRoots: EMPTY_PROVIDER_NATIVE_ROOTS,
      projectSkillRead: {
        limit: 100,
        maxFileBytes: 1024 * 1024,
        excludeNames: [],
      },
    };
  }

  it("caps concurrent metadata readers at 2 across cwds, dedupes identical reads, and queues waiters", async () => {
    const cwds = await Promise.all(
      Array.from({ length: 4 }, () =>
        mkdtemp(path.join(tmpdir(), "omnyo-meta-cap-")),
      ),
    );

    directories.push(...cwds);

    const catalog = createMetadataCatalog();
    let peakRunning = 0;

    const sample = setInterval(() => {
      peakRunning = Math.max(peakRunning, runningPids().length);
    }, 5);

    try {
      const firstCwdA = catalog.list(metadataCommand(cwds[0]!));
      const duplicateCwdA = catalog.list(metadataCommand(cwds[0]!));

      const [firstResult, duplicateResult, ...rest] = await Promise.all([
        firstCwdA,
        duplicateCwdA,
        ...cwds.slice(1).map((cwd) => catalog.list(metadataCommand(cwd))),
      ]);

      expect(duplicateResult).toEqual(firstResult);
      expect(rest).toHaveLength(3);
      expect(children).toHaveLength(4);
      expect(peakRunning).toBeLessThanOrEqual(2);
      expect(runningPids().length).toBeLessThanOrEqual(2);
    } finally {
      clearInterval(sample);
    }

    await catalog.dispose();
    await waitForExit();
  });

  it("evicts the LRU idle metadata reader when a third cwd is read and keeps invalidate functional", async () => {
    const cwds = await Promise.all(
      Array.from({ length: 3 }, () =>
        mkdtemp(path.join(tmpdir(), "omnyo-meta-lru-")),
      ),
    );

    directories.push(...cwds);

    const catalog = createMetadataCatalog();

    await catalog.list(metadataCommand(cwds[0]!));
    const pid0 = children[0]!.pid!;
    await catalog.list(metadataCommand(cwds[1]!));
    const pid1 = children[1]!.pid!;
    expect(runningPids()).toEqual([pid0, pid1]);

    await catalog.list(metadataCommand(cwds[0]!));
    expect(children).toHaveLength(2);

    const skillDir = path.join(cwds[2]!, ".omnyo", "skills", "alpha");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: alpha\ndescription: Alpha skill\n---\n",
    );

    const cmd2 = metadataCommand(cwds[2]!);

    const result2 = await catalog.list(cmd2);
    expect(result2.projectSkills.map((s) => s.name)).toEqual(["alpha"]);
    await waitForExit([pid1]);
    expect(runningPids()).toContain(pid0);
    expect(runningPids()).toHaveLength(2);

    await writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: alpha\ndescription: Updated alpha\n---\n",
    );
    catalog.invalidate();
    const refreshed2 = await catalog.list(cmd2);
    expect(refreshed2.projectSkills[0]?.description).toBe("Updated alpha");

    await catalog.dispose();
    await waitForExit();
  });

  it("rejects queued metadata waiters cleanly when disposed", async () => {
    const cwds = await Promise.all(
      Array.from({ length: 3 }, () =>
        mkdtemp(path.join(tmpdir(), "omnyo-meta-dispose-")),
      ),
    );

    directories.push(...cwds);

    const catalog = createMetadataCatalog();
    forkOptions.stopOnFork = true;

    const p0 = catalog.list(metadataCommand(cwds[0]!));
    const p1 = catalog.list(metadataCommand(cwds[1]!));
    const p2 = catalog.list(metadataCommand(cwds[2]!));

    const settled = Promise.allSettled([p0, p1]);

    await vi.waitFor(() => expect(children).toHaveLength(2));

    for (const child of children) child.kill("SIGCONT");

    await expect(
      Promise.all([
        catalog.dispose(),
        expect(p2).rejects.toThrow("Command metadata catalog is disposed"),
      ]),
    ).resolves.toBeDefined();
    await settled;
    await waitForExit();
  });
});
