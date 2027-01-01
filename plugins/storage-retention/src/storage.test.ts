import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createCleanupStack,
  createFakePluginHost,
  createTempDirTracker,
  makeHostResponse,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { resolveDevInstanceConfig } from "../../../packages/config/src/runtime.js";
import { makeSystemConfig } from "../../../apps/app/src/test/fixtures/system-config.js";
import hostEntry from "./host.js";
import plugin from "./server.js";
import { ARCHIVED_STORAGE_MIN_AGE_MS, createStorage } from "./storage.js";
import type { WorktreeAccess } from "./worktrees/server.js";
import type { Repo } from "./worktrees/git.js";
import { hostStorageContract } from "./host-contract.js";
import {
  hostStorageListResponseSchema,
  hostStorageRemoveExternalWorktreesResponseSchema,
  hostStorageResponseSchema,
} from "./storage-types.js";

const DAY = 24 * 60 * 60_000;

const cleanups = createCleanupStack();

const tempDirs = createTempDirTracker("omnyo-storage-plugin-");

afterEach(async () => {
  await cleanups.run();
  tempDirs.cleanup();
});

async function directory() {
  return fs.realpath(tempDirs.create());
}

function createStorageTestHost(
  options: NonNullable<Parameters<typeof createFakePluginHost>[0]>,
) {
  const host = createFakePluginHost({
    ...options,
    sdk: {
      ...options.sdk,
      system: {
        config: async () => makeSystemConfig(),
        ...options.sdk?.system,
      },
    },
    experimental_callHostRpc: (call) => {
      if (call.method === "inventory")
        return { entries: [], issues: [], scannedAt: new Date().toISOString() };

      if (call.method === "managedList" || call.method === "managedListErrors")
        return [];

      return options.experimental_callHostRpc?.(call);
    },
  });

  cleanups.add(() => host.harness.dispose());

  return host;
}

function createStorageWorker() {
  const worker = experimental_createHostEntryHarness(hostEntry);
  cleanups.add(() => worker.experimental_dispose());

  return worker;
}

function callWorkerMethod(
  worker: ReturnType<typeof createStorageWorker>,
  call: { method: string; input: unknown },
  homeDir = "/missing-home",
) {
  if (call.method === "homeDirectory") return homeDir;

  const contract = hostStorageContract[
    call.method as keyof typeof hostStorageContract
  ] as { input: { parse: (input: unknown) => unknown } } | undefined;

  if (!contract) throw new Error("Unexpected host method");

  return worker.experimental_call(
    call.method as never,
    contract.input.parse(call.input) as never,
  );
}

function readHostState(
  host: ReturnType<typeof createFakePluginHost>,
  hostId = "host_test",
) {
  return host.harness.callRpcParsed(
    "host",
    { hostId },
    { schema: hostStorageResponseSchema },
  );
}

it("queues thread cleanup and bulk maintenance in order and continues after a failure", async () => {
  const threads = ["thr_one", "thr_two"].map((id) =>
    makeThreadResponse({ id, status: "idle", environmentId: "env_test" }),
  );

  const pending = new Map<
    string,
    { resolve: () => void; reject: () => void }
  >();

  let hold = true;

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };

      if (call.method === "measure")
        return {
          targets: [
            {
              outcome: "measured",
              path: "/storage",
              sizeBytes: 2000,
              children: threads.map((thread) => ({
                name: thread.id,
                sizeBytes: 1000,
                empty: false,
              })),
            },
          ],
          largeFiles: [],
        };

      if (call.method === "discard") {
        const { names } = hostStorageContract.discard.input.parse(call.input);
        const name = names[0]!;

        if (hold)
          await new Promise<void>((resolve, reject) =>
            pending.set(name, {
              resolve,
              reject: () => reject(new Error("host disconnected")),
            }),
          );

        return { removed: names };
      }

      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        get: async ({ hostId }) => ({
          ...makeHostResponse({ id: hostId, status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: {
        list: async () => threads,
        get: async ({ threadId }) =>
          makeThreadResponse({
            id: threadId,
            status: "idle",
            environmentId: "env_test",
          }),
        storageLocation: async ({ threadId }) => ({
          hostId: threadId === "thr_other" ? "host_other" : "host_test",
          storageRootPath: `/storage/${threadId}`,
        }),
      },
      environments: { list: async () => [] },
    },
  });

  try {
    plugin(host.api);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () => (await readHostState(host)).report?.threadsWithStorageCount,
      )
      .toBe(2);
    const first = host.harness.callRpc("clearThread", { threadId: "thr_one" });
    await expect.poll(() => pending.size).toBe(1);

    const other = host.harness.callRpc("clearThread", {
      threadId: "thr_other",
    });

    await expect.poll(() => pending.has("thr_other")).toBe(true);
    pending.get("thr_other")!.resolve();
    await other;
    const queued = { kind: "thread", threadId: "thr_two" };
    const second = await host.harness.callRpc("startEntryCleanup", queued);
    await expect(
      host.harness.callRpc("startEntryCleanup", queued),
    ).resolves.toEqual(second);
    await expect(host.harness.callRpc("entryCleanup", second)).resolves.toEqual(
      { state: "queued" },
    );
    await host.harness.callRpc("startCleanup", {
      hostId: "host_test",
      kind: "orphans",
    });
    expect((await readHostState(host)).maintenance).toEqual({
      state: "queued",
      kind: "orphans",
    });
    expect(pending.has("thr_two")).toBe(false);
    pending.get("thr_one")!.resolve();
    await first;
    expect(
      (await readHostState(host)).report?.largestThreads.map(
        (thread) => thread.threadId,
      ),
    ).toEqual(["thr_two"]);
    await expect.poll(() => pending.has("thr_two")).toBe(true);
    pending.get("thr_two")!.reject();
    await expect
      .poll(() => host.harness.callRpc("entryCleanup", second))
      .toEqual({ state: "failed", message: "host disconnected" });
    await expect
      .poll(async () => (await readHostState(host)).maintenance.state)
      .toBe("completed");
    hold = false;
    await host.harness.callRpc("clearThread", { threadId: "thr_two" });
    expect((await readHostState(host)).report?.threadsWithStorageCount).toBe(0);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .toBe("idle");
  } finally {
    for (const work of pending.values()) work.resolve();
  }
});

it.each([
  "failure",
  "unarchive",
  "pin",
  "active",
  "rearchive",
  "orphans",
] as const)(
  "starts archived cleanup without waiting and handles %s between batches",
  async (change) => {
    const threads = Array.from({ length: 101 }, (_, i) =>
      makeThreadResponse({ id: `thr_${i}`, status: "idle", archivedAt: 1 }),
    );

    const gate: {
      pending: { resolve: () => void; reject: () => void } | null;
    } = { pending: null };

    let hold = true;

    const host = createStorageTestHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return "/missing-home";

        if (call.method === "capacity")
          return { totalBytes: 10000, freeBytes: 5000 };

        if (call.method === "measure")
          return {
            targets: [
              {
                outcome: "measured",
                path: "/storage",
                sizeBytes: 1010,
                children: threads.map((thread) => ({
                  name: thread.id,
                  sizeBytes: 10,
                  empty: false,
                })),
              },
            ],
            largeFiles: [],
          };

        if (call.method === "discard") {
          const { names } = hostStorageContract.discard.input.parse(call.input);

          if (hold)
            await new Promise<void>((resolve, reject) => {
              gate.pending = {
                resolve,
                reject: () => reject(new Error("host disconnected")),
              };
            });

          return { removed: names };
        }

        throw new Error("Unexpected host method");
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: "/storage",
          }),
        },
        threads: { list: async () => (change === "orphans" ? [] : threads) },
        environments: { list: async () => [] },
      },
    });

    const status = async () => await readHostState(host);

    try {
      plugin(host.api);
      await host.harness.callRpc("scanHost", { hostId: "host_test" });
      await expect
        .poll(async () =>
          change === "orphans"
            ? (await status()).report?.orphanCount
            : (await status()).report?.threadsWithStorageCount,
        )
        .toBe(101);

      if (change === "orphans") {
        const input = { hostId: "host_test", kind: "orphans" };
        await expect(
          host.harness.callRpc("startCleanup", input),
        ).resolves.toBeNull();
        await expect.poll(() => gate.pending !== null).toBe(true);
        expect((await status()).maintenance).toEqual({
          state: "running",
          kind: "orphans",
        });
        await expect(
          host.harness.callRpc("startCleanup", input),
        ).resolves.toBeNull();
        gate.pending!.reject();
        await expect
          .poll(async () => (await status()).maintenance)
          .toEqual({
            state: "failed",
            kind: "orphans",
            message: "host disconnected",
          });
        hold = false;

        const result = await host.harness.runCli([
          "cleanup",
          "--machine",
          "host_test",
          "--kind",
          "orphans",
          "--yes",
        ]);

        expect(result.exitCode).toBe(0);
        await expect
          .poll(async () => (await status()).maintenance.state)
          .toBe("completed");
        expect((await status()).report?.orphanCount).toBe(0);

        return;
      }

      await expect(
        host.harness.callRpc("startClearArchivedFiles", {
          hostId: "host_test",
        }),
      ).resolves.toBeNull();
      await expect.poll(() => gate.pending !== null).toBe(true);
      expect((await status()).archivedFileCleanup).toEqual({
        state: "running",
        clearedThreads: 0,
        clearedBytes: 0,
      });
      await expect(
        host.harness.callRpc("startClearArchivedFiles", {
          hostId: "host_test",
        }),
      ).resolves.toBeNull();

      if (change === "unarchive") threads[100]!.archivedAt = null;

      if (change === "pin") threads[100]!.pinnedAt = Date.now();

      if (change === "active") threads[100]!.status = "active";

      if (change === "rearchive") threads[100]!.archivedAt = Date.now();
      gate.pending!.resolve();
      gate.pending = null;

      if (change !== "failure") {
        await expect
          .poll(async () => (await status()).archivedFileCleanup)
          .toEqual({
            state: "completed",
            clearedThreads: 100,
            freeSpaceDelta: 0,
            clearedBytes: 1000,
          });
        expect((await status()).report?.threadsWithStorageCount).toBe(1);

        return;
      }

      await expect.poll(() => gate.pending !== null).toBe(true);
      expect((await status()).archivedFileCleanup).toEqual({
        state: "running",
        clearedThreads: 100,
        clearedBytes: 1000,
      });
      gate.pending!.reject();
      await expect
        .poll(async () => (await status()).archivedFileCleanup)
        .toEqual({
          state: "failed",
          clearedThreads: 100,
          clearedBytes: 1000,
          message: "host disconnected",
        });
      expect((await status()).report?.archivedFiles.threadCount).toBe(1);
      hold = false;
      await host.harness.callRpc("startClearArchivedFiles", {
        hostId: "host_test",
      });
      await expect
        .poll(async () => (await status()).archivedFileCleanup)
        .toEqual({
          state: "completed",
          clearedThreads: 1,
          clearedBytes: 10,
          freeSpaceDelta: 0,
        });
      expect((await status()).report?.archivedFiles.threadCount).toBe(0);
    } finally {
      gate.pending?.resolve();
    }
  },
);

it.each([false, true])(
  "scans through the host entry, preserves live storage, cleans orphans and clears only stopped threads (detached: %s)",
  async (detached) => {
    const root = await directory();
    const fakeHome = await directory();

    if (!detached) {
      await fs.mkdir(path.join(fakeHome, ".omnyo-dev", "checkout-a"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(fakeHome, ".omnyo-dev", "checkout-a", "app.db"),
        Buffer.alloc(32768),
      );
    }

    if (!detached)
      await fs.writeFile(
        path.join(fakeHome, ".omnyo-dev", "checkout-a", "dev-instance.json"),
        JSON.stringify({
          repoRoot: path.join(fakeHome, "worktrees", "thr_live-1", "omnyo"),
        }),
      );
    const size = 11 * 1024 * 1024;
    await fs.mkdir(path.join(root, "thr_live"));
    await fs.writeFile(path.join(root, "thr_live", "data"), Buffer.alloc(size));
    await fs.writeFile(path.join(root, "thr_live", "small.txt"), "keep me");
    await fs.mkdir(path.join(root, ".omnyo-trash-orphan"));
    await fs.writeFile(
      path.join(root, ".omnyo-trash-orphan", "data"),
      Buffer.alloc(32768),
    );
    const worker = createStorageWorker();
    let active = true;

    const host = createStorageTestHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return fakeHome;

        return callWorkerMethod(worker, call);
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: root,
          }),
        },
        environments: { list: async () => [] },
        threads: {
          list: async () => [
            makeThreadResponse({
              id: "thr_live",
              status: active ? "active" : "idle",
              archivedAt: 1,
              visibility: "hidden",
            }),
          ],
          get: async () =>
            makeThreadResponse({
              id: "thr_live",
              status: active ? "active" : "idle",
              environmentId: detached ? null : "env_test",
            }),
          storageLocation: async () => {
            if (detached) throw new Error("Thread environment is unavailable");

            return {
              hostId: "host_test",
              storageRootPath: path.join(root, "thr_live"),
            };
          },
        },
      },
    });

    plugin(host.api);
    expect(await host.harness.callRpc("host", { hostId: "host_test" })).toEqual(
      {
        report: null,
        scan: { state: "idle" },
        largeFileCleanup: { state: "idle" },
        archivedFileCleanup: { state: "idle" },
        maintenance: { state: "idle" },
        maintenanceJobs: [],
        externalWorktreeRemovals: [],
      },
    );
    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_live" }),
    ).rejects.toThrow("Stop the thread");

    if (detached) {
      active = false;
      await expect(
        host.harness.callRpc("clearThread", { threadId: "thr_live" }),
      ).rejects.toThrow("Scan the machine");
      expect((await fs.stat(path.join(root, "thr_live", "data"))).size).toBe(
        size,
      );
      active = true;
    }

    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .toBe("idle");

    const scanned = await readHostState(host);

    expect(scanned.report).toMatchObject({
      threadsWithStorageCount: 1,
      orphanCount: 1,
      hiddenThreads: { activeCount: 0, archivedCount: 1 },
      largestThreads: [{ threadId: "thr_live", hidden: true }],
    });

    if (detached) expect(scanned.report!.developerStorage).toBeNull();
    else {
      expect(path.normalize(scanned.report!.developerStorage!.path)).toBe(
        path.join(fakeHome, ".omnyo-dev"),
      );
      expect(scanned.report!.developerStorage).toMatchObject({
        entries: [
          {
            name: "checkout-a",
            sourcePath: path.join(fakeHome, "worktrees", "thr_live-1", "omnyo"),
            sourcePathState: "missing",
            threads: [{ threadId: "thr_live", archived: true }],
          },
        ],
      });
      expect(
        scanned.report!.developerStorage!.sizeBytes,
      ).toBeGreaterThanOrEqual(32768);
      expect(
        scanned.report!.developerStorage!.entries[0]!.sizeBytes,
      ).toBeGreaterThanOrEqual(32768);
    }

    expect(scanned.report!.orphanBytes).toBeGreaterThanOrEqual(32768);
    expect(scanned.report!.disk!.totalBytes).toBeGreaterThan(
      scanned.report!.disk!.freeBytes,
    );
    await host.harness.callRpc("removeOrphans", { hostId: "host_test" });
    await expect
      .poll(async () =>
        fs.stat(path.join(root, ".omnyo-trash-orphan")).catch(() => null),
      )
      .toBeNull();
    expect((await fs.stat(path.join(root, "thr_live", "data"))).size).toBe(
      size,
    );
    active = false;
    await host.harness.callRpc("clearThread", { threadId: "thr_live" });
    expect(await fs.readdir(path.join(root, "thr_live"))).toEqual([]);
    expect((await readHostState(host)).report).toMatchObject({
      orphanCount: 0,
      threadsWithStorageCount: 0,
      archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
    });
    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
  },
);

it("reads only the threads a report needs: non-empty storage entries by id and threads in retired worktrees", async () => {
  type Environment = Awaited<
    ReturnType<PluginApi["sdk"]["environments"]["list"]>
  >[number];

  const root = await directory();
  const worktrees = await directory();
  await fs.mkdir(path.join(root, "thr_kept"));
  await fs.writeFile(path.join(root, "thr_kept", "notes.md"), "kept");

  for (const name of ["thr_cleared", "thr_ghost"])
    await fs.mkdir(path.join(root, name));

  for (const name of ["busy", "free"])
    await fs.mkdir(path.join(worktrees, name));

  const retired = (id: string, name: string): Environment => ({
    id,
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: path.join(worktrees, name),
    isGitRepo: true,
    isWorktree: true,
    branchName: name,
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "ready",
    environmentProviderId: "environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "retiring", retireAt: 1, teardown: null },
    hostLifecycle: "active",
    managed: true,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  });

  const threads = [
    makeThreadResponse({ id: "thr_kept" }),
    makeThreadResponse({ id: "thr_cleared", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_busy", environmentId: "env_busy" }),
    makeThreadResponse({
      id: "thr_done",
      environmentId: "env_free",
      archivedAt: 1,
    }),
  ];

  const requestedThreadIds = new Set<string>();
  const worker = createStorageWorker();

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      return callWorkerMethod(worker, call);
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: {
        list: async () => [
          retired("env_busy", "busy"),
          retired("env_free", "free"),
        ],
      },
      threads: {
        list: async (input) => {
          if (input?.archived !== undefined)
            return threads.filter(
              (thread) => (thread.archivedAt !== null) === input.archived,
            );

          if (
            input?.threadIds === undefined &&
            input?.environmentId === undefined
          )
            throw new Error("Unfiltered thread listing");

          for (const threadId of input.threadIds ?? [])
            requestedThreadIds.add(threadId);

          return threads.filter(
            (thread) =>
              (input.threadIds === undefined ||
                input.threadIds.includes(thread.id)) &&
              (input.environmentId === undefined ||
                thread.environmentId === input.environmentId),
          );
        },
      },
    },
  });

  plugin(host.api);
  await host.harness.callRpc("scanAll", null);
  await expect
    .poll(async () => {
      const report = hostStorageListResponseSchema.parse(
        await host.harness.callRpc("hosts", null),
      ).hosts[0]?.report;

      return (
        report && {
          threadsWithStorageCount: report.threadsWithStorageCount,
          archivedThreadCount: report.archivedThreadCount,
          orphanCount: report.orphanCount,
          leftoverWorktrees: report.leftoverWorktrees.map(
            (worktree) => worktree.environmentId,
          ),
        }
      );
    })
    .toEqual({
      threadsWithStorageCount: 1,
      archivedThreadCount: 0,
      orphanCount: 0,
      leftoverWorktrees: ["env_free"],
    });
  expect([...requestedThreadIds]).toEqual(["thr_kept"]);
});

it.each(["cli", "rpc", "all"])(
  "finishes a %s storage scan after the caller returns",
  async (entry) => {
    const scope = new AsyncLocalStorage<{ ended: boolean }>();
    const caller = { ended: false };
    let finish!: () => void;

    const measurement = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const machine = {
      ...makeHostResponse({ id: "host_test", status: "connected" }),
      threadStorageRootPath: "/storage",
    };

    const thread = makeThreadResponse({ id: "thr_scan", status: "idle" });
    const admission = vi.fn(() => scope.getStore());
    const caches = vi.fn(() => []);

    const owners = vi.fn(async () => {
      if (scope.getStore()?.ended)
        throw new Error("Caller-scoped SDK invocation has ended");

      return [thread];
    });

    const host = createStorageTestHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: async ({ method }) => {
        if (method === "homeDirectory") return "/missing-home";

        if (method === "capacity")
          return { totalBytes: 10000, freeBytes: 5000 };

        if (method === "inspectCaches") return caches();

        if (method === "inspectDeveloperEntries") return { entries: [] };

        if (method === "measure") {
          await measurement;

          return {
            targets: [
              {
                outcome: "measured",
                path: "/storage",
                sizeBytes: 123,
                children: [{ name: thread.id, sizeBytes: 123, empty: false }],
              },
            ],
            largeFiles: [],
          };
        }

        throw new Error(`Unexpected host method ${method}`);
      },
      sdk: {
        hosts: {
          get: async () => {
            admission();

            return machine;
          },
          list: async () => [machine],
        },
        projects: { list: async () => [] },
        environments: { list: async () => [] },
        threads: { list: owners },
      },
    });

    plugin(host.api);

    try {
      await scope.run(caller, async () => {
        if (entry === "cli") {
          const result = await host.harness.behavior.runCli([
            "usage",
            "--machine",
            machine.id,
            "--rescan",
            "--caches",
          ]);

          expect(result.exitCode).toBe(0);
        } else if (entry === "all") {
          await host.harness.callRpc("scanAll", null);
        } else {
          await host.harness.callRpc("scanHost", {
            hostId: machine.id,
            includeCaches: true,
          });
        }
      });
      expect(admission.mock.results[0]?.value).toBe(caller);
      expect((await readHostState(host)).scan.state).toBe("scanning");
    } finally {
      caller.ended = true;
      finish();
    }

    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .not.toBe("scanning");
    const result = await readHostState(host);
    expect(result.scan).toEqual({ state: "idle" });
    expect(result.report?.activeThreadBytes).toBe(123);
    expect(owners).toHaveBeenCalled();
    expect(caches).toHaveBeenCalledTimes(entry === "all" ? 0 : 1);
  },
);

it("keeps a manual worktree rescan alive after its RPC returns", async () => {
  const scope = new AsyncLocalStorage<{ ended: boolean }>();
  const caller = { ended: false };
  let finish!: () => void;

  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      system: {
        config: async () => {
          await gate;

          return makeSystemConfig({ primaryHostId: "host_test" });
        },
      },
      projects: {
        list: async () => {
          if (scope.getStore()?.ended)
            throw new Error("Caller-scoped SDK invocation has ended");

          return [];
        },
      },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
    },
  });

  plugin(host.api);

  try {
    await scope.run(caller, () => host.harness.callRpc("rescan", null));
  } finally {
    caller.ended = true;
    finish();
  }

  await expect
    .poll(() => host.harness.callRpc("savedScan", null))
    .toMatchObject({
      scanning: false,
      lastError: null,
      snapshot: expect.objectContaining({ entries: [] }),
    });
});

it("releases the participant listener on failed recovery startup and on shutdown", async () => {
  const events = new Set<string>();

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      subscribe: ({ event }) => {
        events.add(event);

        return () => {
          events.delete(event);
        };
      },
    },
  });

  plugin(host.api);
  expect(events.size).toBe(0);
  vi.spyOn(host.api.storage.kv, "get").mockRejectedValueOnce(
    new Error("Cannot read policy"),
  );
  const failed = host.harness.behavior.runService("managed-scratch-recovery");
  expect(events.has("thread:changed")).toBe(true);
  await expect(failed.done).rejects.toThrow("Cannot read policy");
  expect(events.size).toBe(0);

  const restarted = host.harness.behavior.runService(
    "managed-scratch-recovery",
  );

  expect(events.has("thread:changed")).toBe(true);
  await expect
    .poll(() =>
      host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "managed-changed",
      ),
    )
    .toBe(true);
  restarted.controller.abort();
  await restarted.done;
  expect(events.size).toBe(0);
});

it("limits managed recovery to the reconnected machine when its identity is known", async () => {
  const machines = ["host_a", "host_b"];
  let connected!: (id?: string) => Promise<void>;

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      hosts: {
        list: async () =>
          machines.map((id) => makeHostResponse({ id, status: "connected" })),
      },
      subscribe: (subscription) => {
        if (subscription.event === "host:changed")
          connected = async (id) =>
            subscription.callback({
              type: "changed",
              entity: "host",
              id,
              changes: ["host-connected"],
            });

        return () => {};
      },
    },
  });

  await host.api.storage.kv.set("managed-cleanup.hosts.v1", machines);
  plugin(host.api);
  host.harness.behavior.runService("managed-scratch-recovery");

  const calls = host.harness.inspection.experimental_hostRpcCalls;

  const inventory = (from: number) =>
    calls
      .slice(from)
      .map(({ hostId, method }) => `${hostId}/${method}`)
      .sort();

  const reconnect = async (id?: string) => {
    const start = calls.length;
    await connected(id);

    return inventory(start);
  };

  const all = [
    "host_a/managedList",
    "host_a/managedListErrors",
    "host_b/managedList",
    "host_b/managedListErrors",
  ];

  await expect.poll(() => inventory(0)).toEqual(all);
  expect(await reconnect("host_b")).toEqual([
    "host_b/managedList",
    "host_b/managedListErrors",
  ]);
  expect(await reconnect("host_unregistered")).toEqual([]);
  expect(await reconnect()).toEqual(all);
});

it("rescans only the machine that reconnected when development cleanup is on", async () => {
  const fakeHome = await directory();
  const machineIds = ["host_a", "host_b", "host_c"];
  const scannedHostIds: string[] = [];
  const inspections: string[] = [];

  const subscriptions = new Set<Parameters<PluginApi["sdk"]["subscribe"]>[0]>();

  const options = {
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call: {
      hostId: string;
      method: string;
    }) => {
      if (call.method === "homeDirectory") {
        inspections.push(call.hostId);

        return fakeHome;
      }

      if (call.method === "inspectCaches") return [];

      if (call.method === "capacity") {
        scannedHostIds.push(call.hostId);

        return { totalBytes: 10000, freeBytes: 5000 };
      }

      if (call.method === "measure") return { targets: [], largeFiles: [] };

      if (call.method === "inspectDeveloperEntries") return { entries: [] };
      throw new Error("Unexpected host method");
    },
    sdk: {
      subscribe: (
        subscription: Parameters<PluginApi["sdk"]["subscribe"]>[0],
      ) => {
        subscriptions.add(subscription);

        return () => subscriptions.delete(subscription);
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
      hosts: {
        list: async () =>
          machineIds.map((id) => makeHostResponse({ id, status: "connected" })),
        get: async ({ hostId }: { hostId: string }) => ({
          ...makeHostResponse({ id: hostId, status: "connected" }),
          threadStorageRootPath: path.join(fakeHome, "storage"),
        }),
      },
    },
  } satisfies Parameters<typeof createFakePluginHost>[0];

  let host = createStorageTestHost(options);
  plugin(host.api);

  const saved = await host.harness.behavior.runCli([
    "retention",
    "--delete-dev-data-on-checkout-removal",
    "true",
    "--save",
    "--yes",
  ]);

  expect(saved.exitCode).toBe(0);
  host = await host.harness.lifecycle.reload(plugin);
  host.harness.behavior.runService("development-storage-recovery");
  await expect.poll(() => [...scannedHostIds].sort()).toEqual(machineIds);
  scannedHostIds.length = 0;

  for (const subscription of subscriptions)
    if (subscription.event === "host:changed")
      subscription.callback({
        type: "changed",
        entity: "host",
        id: "host_b",
        changes: ["host-connected"],
      });

  await expect.poll(() => scannedHostIds).toEqual(["host_b"]);
  await expect
    .poll(() => inspections.filter((id) => id === "host_b").length)
    .toBe(4);
  inspections.length = 0;
  await host.harness.callRpc("scanHost", {
    hostId: "host_b",
    includeCaches: true,
  });
  await expect
    .poll(async () => (await readHostState(host, "host_b")).scan.state)
    .toBe("idle");
  expect(inspections).toEqual(["host_b"]);
});

it("deletes only large files from archived threads on scanned online machines, keeping small files, pinned and live threads", async () => {
  const root = await directory();
  const large = 11 * 1024 * 1024;

  for (const [name, file, size] of [
    ["thr_live", "dump.db", large],
    ["thr_small", "report.md", 16384],
    ["thr_old", "dump.db", large],
    ["thr_old", "report.md", 16384],
    ["thr_pinned", "dump.db", large],
    ["thr_running", "dump.db", large],
  ] as const) {
    await fs.mkdir(path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, name, file), Buffer.alloc(size, 1));
  }

  let pendingCleanup: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;

  const worker = createStorageWorker();

  const threads = [
    makeThreadResponse({ id: "thr_live", status: "idle" }),
    makeThreadResponse({ id: "thr_small", status: "idle", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_old", status: "idle", archivedAt: 1 }),
    makeThreadResponse({
      id: "thr_pinned",
      status: "idle",
      archivedAt: 1,
      pinnedAt: 1,
    }),
    makeThreadResponse({ id: "thr_running", status: "active", archivedAt: 1 }),
  ];

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      if (call.method === "discardLargeFiles") {
        await new Promise<void>((resolve, reject) => {
          pendingCleanup = { resolve, reject };
        });
      }

      return callWorkerMethod(worker, call);
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: { list: async () => [] },
      threads: { list: async () => threads },
    },
  });

  plugin(host.api);
  await expect(
    host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
  ).rejects.toThrow("Scan the machine");
  await host.harness.callRpc("scanAll", null);
  await expect
    .poll(async () => (await readHostState(host)).report?.archivedLargeFiles)
    .toEqual({ threadCount: 1, fileCount: 1, bytes: large });
  await expect(
    host.harness.callRpc("startClearLargeFiles", { hostId: null }),
  ).resolves.toBeNull();
  await expect.poll(() => pendingCleanup).not.toBeNull();
  expect((await readHostState(host)).largeFileCleanup.state).toBe("running");
  await expect(
    host.harness.callRpc("startClearLargeFiles", { hostId: "host_test" }),
  ).resolves.toBeNull();
  pendingCleanup!.reject(new Error("host disconnected"));
  await expect
    .poll(async () => (await readHostState(host)).largeFileCleanup)
    .toEqual({ state: "failed", message: "host disconnected" });
  pendingCleanup = null;
  await host.harness.callRpc("startClearLargeFiles", { hostId: "host_test" });
  await expect.poll(() => pendingCleanup).not.toBeNull();
  pendingCleanup!.resolve();
  await expect
    .poll(async () => (await readHostState(host)).largeFileCleanup)
    .toEqual({
      state: "completed",
      clearedFiles: 1,
      clearedBytes: large,
      freeSpaceDelta: expect.any(Number),
    });
  pendingCleanup = null;
  await host.harness.callRpc("startClearLargeFiles", { hostId: null });
  expect(pendingCleanup).toBeNull();
  expect((await readHostState(host)).largeFileCleanup).toEqual({
    state: "completed",
    clearedFiles: 1,
    clearedBytes: large,
    freeSpaceDelta: expect.any(Number),
  });
  expect(
    await host.harness.callRpc("clearLargeFiles", { hostId: null }),
  ).toEqual({ clearedFiles: 0, clearedBytes: 0 });
  expect(await fs.readdir(path.join(root, "thr_old"))).toEqual(["report.md"]);
  expect(await fs.readdir(path.join(root, "thr_pinned"))).toEqual(["dump.db"]);
  expect(await fs.readdir(path.join(root, "thr_small"))).toEqual(["report.md"]);
  expect(await fs.readdir(path.join(root, "thr_live"))).toEqual(["dump.db"]);
  expect((await readHostState(host)).report).toMatchObject({
    threadsWithStorageCount: 5,
    archivedThreadCount: 4,
    archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
  });
  expect(
    await host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
  ).toMatchObject({ clearedThreads: 2 });
  await expect
    .poll(async () => fs.stat(path.join(root, "thr_old")).catch(() => null))
    .toBeNull();
  await expect
    .poll(async () => fs.stat(path.join(root, "thr_small")).catch(() => null))
    .toBeNull();

  for (const name of ["thr_live", "thr_pinned", "thr_running"]) {
    expect((await fs.stat(path.join(root, name, "dump.db"))).size).toBe(large);
  }

  expect((await readHostState(host)).report).toMatchObject({
    threadsWithStorageCount: 3,
    archivedFiles: { threadCount: 0, bytes: 0 },
    archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
  });
  await expect
    .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
    .toBe(0);
});

it.runIf(process.platform !== "win32")(
  "clears large files with newlines and tabs without deleting truncated paths or symlink targets",
  async () => {
    const root = await directory();
    const outside = await directory();
    const target = path.join(root, "thr_test");
    const size = 32768;
    const names = ["large\n20480\tvictim", "tab\tfile"];
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "large"), "keep");
    await fs.writeFile(path.join(outside, "data"), Buffer.alloc(size, 1));
    await fs.symlink(outside, path.join(target, "directory-link"));
    await fs.symlink(
      path.join(outside, "data"),
      path.join(target, "file-link"),
    );

    for (const name of names)
      await fs.writeFile(path.join(target, name), Buffer.alloc(size, 1));
    const worker = createStorageWorker();

    const result = await worker.experimental_call("discardLargeFiles", {
      rootPath: root,
      names: ["thr_test"],
      minBytes: 16384,
    });

    expect(await fs.readFile(path.join(target, "large"), "utf8")).toBe("keep");
    expect((await fs.stat(path.join(outside, "data"))).size).toBe(size);
    expect(
      (await fs.lstat(path.join(target, "file-link"))).isSymbolicLink(),
    ).toBe(true);
    expect(await fs.readdir(target)).toEqual([
      "directory-link",
      "file-link",
      "large",
    ]);
    expect(result).toEqual({
      removed: [
        {
          name: "thr_test",
          sizeBytes: size * names.length,
          count: names.length,
        },
      ],
    });
  },
);

it.skipIf(process.platform === "win32")(
  "stops processes working inside thread storage before discarding it and leaves neighbors running",
  async () => {
    const root = await directory();
    await fs.mkdir(path.join(root, "thr_busy", "checkout"), {
      recursive: true,
    });
    await fs.mkdir(path.join(root, "thr_neighbor"));

    const run = (cwd: string) => {
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { cwd, stdio: "ignore" },
      );

      return {
        child,
        exited: new Promise<void>((resolve) =>
          child.once("exit", () => resolve()),
        ),
      };
    };

    const busy = run(path.join(root, "thr_busy", "checkout"));
    const neighbor = run(path.join(root, "thr_neighbor"));
    const worker = createStorageWorker();

    try {
      await expect
        .poll(async () => {
          try {
            process.kill(busy.child.pid!, 0);

            return true;
          } catch {
            return false;
          }
        })
        .toBe(true);
      expect(
        await worker.experimental_call("discard", {
          rootPath: root,
          names: ["thr_busy"],
          recreate: true,
        }),
      ).toEqual({ removed: ["thr_busy"] });
      await busy.exited;
      expect(neighbor.child.exitCode).toBeNull();
      expect(await fs.readdir(path.join(root, "thr_busy"))).toEqual([]);
    } finally {
      busy.child.kill("SIGKILL");
      neighbor.child.kill("SIGKILL");
    }
  },
);

it("rejects traversal and symlinks without deleting their targets", async () => {
  const root = await directory();
  const outside = await directory();
  await fs.writeFile(path.join(outside, "keep"), "keep");
  await fs.symlink(outside, path.join(root, "thr_link"));
  const worker = createStorageWorker();
  await expect(
    worker.experimental_call("discard", {
      rootPath: root,
      names: ["../escape"],
      recreate: false,
    }),
  ).rejects.toThrow("Invalid storage entry");
  await expect(
    worker.experimental_call("discard", {
      rootPath: root,
      names: ["thr_link"],
      recreate: false,
    }),
  ).rejects.toThrow("symbolic link");
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe("keep");
  expect(
    await worker.experimental_call("discard", {
      rootPath: root,
      names: ["thr_gone"],
      recreate: false,
    }),
  ).toEqual({ removed: [] });
});

it("keeps cleanup available during a scan and leaves cleared storage out of its result", async () => {
  const threads = [
    makeThreadResponse({ id: "thr_old", status: "idle", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_live", status: "idle" }),
  ];

  let gate: Promise<void> | null = null;
  let release = () => {};

  let cacheCalls = 0;
  let free = 5000;

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: free };

      if (call.method === "inspectCaches") {
        cacheCalls++;

        return [{ name: "npm downloads", allocatedBytes: 111, error: null }];
      }

      if (call.method === "measure") {
        await gate;

        return {
          targets: [
            {
              outcome: "measured",
              path: "/storage",
              sizeBytes: 2000,
              children: threads.map((thread) => ({
                name: thread.id,
                sizeBytes: 1000,
                empty: false,
              })),
            },
          ],
          largeFiles: [{ path: "/storage/thr_old/dump.db", sizeBytes: 600 }],
        };
      }

      if (call.method === "discardLargeFiles") {
        free -= 50;

        return { removed: [{ name: "thr_old", sizeBytes: 600, count: 1 }] };
      }

      if (call.method === "discard")
        return {
          removed: hostStorageContract.discard.input.parse(call.input).names,
        };
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: {
        list: async () => threads,
        get: async ({ threadId }) =>
          threads.find((thread) => thread.id === threadId)!,
        storageLocation: async () => ({
          hostId: "host_test",
          storageRootPath: "/storage/thr_live",
        }),
      },
      environments: { list: async () => [] },
    },
  });

  const status = async () => await readHostState(host);

  try {
    plugin(host.api);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await status()).report?.threadsWithStorageCount)
      .toBe(2);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    expect(cacheCalls).toBe(0);
    await host.harness.callRpc("scanHost", {
      hostId: "host_test",
      includeCaches: true,
    });
    expect((await status()).scan.state).toBe("scanning");
    await host.harness.callRpc("startClearLargeFiles", {
      hostId: "host_test",
    });
    await expect
      .poll(async () => (await status()).largeFileCleanup)
      .toEqual({
        state: "completed",
        clearedFiles: 1,
        clearedBytes: 600,
        freeSpaceDelta: -50,
      });
    await host.harness.callRpc("clearThread", { threadId: "thr_live" });
    expect((await status()).scan.state).toBe("scanning");
    release();
    await expect.poll(async () => (await status()).scan.state).toBe("idle");
    expect((await status()).report).toMatchObject({
      threadsWithStorageCount: 1,
      insights: {
        caches: [{ name: "npm downloads", allocatedBytes: 111 }],
        changes: [{ threadDelta: -1600 }],
      },
      archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
      largestThreads: [{ threadId: "thr_old", sizeBytes: 400 }],
    });
  } finally {
    release();
  }
});

it("fails a scan visibly so it can be retried", async () => {
  let root: string | null = null;
  let fail = true;
  let release!: () => void;

  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      await blocked;

      if (fail) throw new Error("machine disconnected");

      if (call.method === "capacity")
        return { totalBytes: 2048, freeBytes: 1024 };

      return { targets: [], largeFiles: [] };
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      threads: { list: async () => [] },
      environments: { list: async () => [] },
    },
  });

  try {
    plugin(host.api);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await readHostState(host)).scan)
      .toMatchObject({
        state: "failed",
        message: "The machine has not reported its filesystem locations",
      });
    root = "/unused";
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    release();
    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .toBe("failed");
    fail = false;
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .toBe("idle");
  } finally {
    release();
  }
});

it("counts distinct live managed worktrees for machine projects, including empty projects and pending cleanup", async () => {
  type Environment = Awaited<
    ReturnType<
      import("@omnyo/plugin-sdk").PluginApi["sdk"]["environments"]["list"]
    >
  >[number];

  const base: Environment = {
    id: "env_live",
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: "/work/live",
    isGitRepo: true,
    isWorktree: true,
    branchName: "feature",
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "ready",
    environmentProviderId: "environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: true,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  };

  const environments: Environment[] = [
    base,
    { ...base, id: "env_duplicate" },
    {
      ...base,
      id: "env_pending",
      path: "/work/pending",
      lifecycle: {
        phase: "teardown",
        retireAt: 1,
        teardown: {
          status: "failed",
          attempt: 1,
          message: "Permission denied",
        },
      },
    },
    {
      ...base,
      id: "env_destroyed",
      path: "/work/destroyed",
      status: "destroyed",
    },
    {
      ...base,
      id: "env_removed",
      path: "/work/removed",
      lifecycle: {
        phase: "destroyed",
        retireAt: 1,
        teardown: { status: "removed", attempt: 1 },
      },
    },
    { ...base, id: "env_checkout", path: "/work/checkout", isWorktree: false },
    { ...base, id: "env_unmanaged", path: "/work/unmanaged", managed: false },
  ];

  const projects = ["work", "empty", "other"].map((name) => ({
    id: `proj_${name}`,
    name,
    kind: "standard" as const,
    gitRemoteUrl: null,
    createdAt: 0,
    updatedAt: 0,
    sources: [
      {
        id: `src_${name}`,
        projectId: `proj_${name}`,
        type: "local_path" as const,
        hostId: name === "other" ? "host_other" : "host_test",
        path: `/projects/${name}`,
        isDefault: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  }));

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      if (call.method === "capacity")
        return { totalBytes: 2048, freeBytes: 1024 };

      if (call.method === "listGitWorktrees")
        return { repositories: [], failures: [] };

      return { targets: [], largeFiles: [] };
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: { list: async () => [] },
      projects: { list: async () => projects },
      environments: { list: async () => environments },
    },
  });

  plugin(host.api);
  await host.harness.callRpc("scanHost", { hostId: "host_test" });
  await expect
    .poll(async () => (await readHostState(host)).report?.projectWorktrees)
    .toEqual([
      {
        projectId: "proj_work",
        projectName: "work",
        worktreeCount: 2,
        cleanupPendingCount: 1,
        externalCount: 0,
        externalBytes: 0,
      },
      {
        projectId: "proj_empty",
        projectName: "empty",
        worktreeCount: 0,
        cleanupPendingCount: 0,
        externalCount: 0,
        externalBytes: 0,
      },
    ]);
});

it("shares reviewed Git inventory without measuring external folders again and refuses force", async () => {
  const source = "/projects/repo";
  const target = "/worktrees/reviewed";
  const ignored = "/worktrees/ignored";
  const dirty = "/worktrees/dirty";
  const measured: string[] = [];
  const removed: string[] = [];

  const baseWorktree: Repo["worktrees"][number] = {
    path: source,
    head: "a".repeat(40),
    branch: "main",
    locked: false,
    missing: false,
    bare: false,
    error: null,
    dirty: false,
    dirtyFiles: [],
    lastActivityAt: null,
    unsavedCommitCount: 0,
    ignored: false,
    ahead: 0,
    behind: 0,
    storage: {
      status: "measured",
      allocatedBytes: 200,
      reclaimableBytes: 120,
      measuredAt: new Date().toISOString(),
      error: null,
    },
    purgeReady: true,
    preserveIn: "main",
    reasons: [],
  };

  const access: WorktreeAccess = {
    scan: vi.fn(async (hostId) => {
      expect(hostId).toBe("host_test");

      return {
        entries: [
          {
            projectId: "proj_work",
            projectName: "Work",
            path: source,
            error: null,
            repo: {
              path: source,
              base: "main",
              baseRef: null,
              branches: [],
              worktrees: [
                { ...baseWorktree, purgeReady: false, preserveIn: null },
                { ...baseWorktree, path: target, branch: "reviewed" },
                {
                  ...baseWorktree,
                  path: ignored,
                  branch: "ignored",
                  ignored: true,
                  purgeReady: false,
                  reasons: ["Ignored files present"],
                },
                {
                  ...baseWorktree,
                  path: dirty,
                  branch: "dirty",
                  dirty: true,
                  dirtyFiles: ["draft.ts"],
                  purgeReady: false,
                  reasons: ["Uncommitted files"],
                },
              ],
            },
          },
        ],
        issues: [],
      };
    }),
    removeFolders: vi.fn<WorktreeAccess["removeFolders"]>(
      async (hostId, items) => {
        expect(hostId).toBe("host_test");
        removed.push(...items.map((item) => item.target));

        return {
          removed: items.map((item) => ({ ...item, freedBytes: 120 })),
          skipped: [],
        };
      },
    ),
  };

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };

      if (call.method === "measure") {
        const { targets } = hostStorageContract.measure.input.parse(call.input);
        measured.push(...targets.map((item) => item.path));

        return {
          targets: targets.map((item) => ({
            outcome: "measured",
            path: item.path,
            sizeBytes: 0,
            children: [],
          })),
          largeFiles: [],
        };
      }

      throw new Error(`Unexpected host method: ${call.method}`);
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: { list: async () => [] },
      environments: { list: async () => [] },
      projects: { list: async () => [] },
    },
  });

  const storage = createStorage(host.api, async () => false, access);
  await storage.scanHost({ hostId: "host_test" });
  await expect
    .poll(
      async () =>
        (await storage.host({ hostId: "host_test" })).report?.externalWorktrees
          .length,
    )
    .toBe(3);
  expect(measured).not.toEqual(
    expect.arrayContaining([target, ignored, dirty]),
  );
  await expect(
    storage.removeExternalWorktrees({
      hostId: "host_test",
      paths: [target],
      force: true,
    }),
  ).rejects.toThrow("Force removal is no longer supported");
  await expect(
    storage.startRemoveExternalWorktree({
      hostId: "host_test",
      path: target,
      force: true,
    }),
  ).rejects.toThrow("Force removal is no longer supported");
  expect(removed).toEqual([]);

  const result = await storage.removeExternalWorktrees({
    hostId: "host_test",
    paths: null,
  });

  expect(result).toEqual({
    removedCount: 1,
    removedBytes: 120,
    skipped: [{ path: dirty, reasons: ["uncommittedChanges"] }],
    failed: [{ path: ignored, message: "Ignored files present" }],
  });
  expect(access.removeFolders).toHaveBeenCalledWith("host_test", [
    {
      projectId: "proj_work",
      projectName: "Work",
      repo: source,
      kind: "folder",
      target,
      head: "a".repeat(40),
      base: "main",
      estimatedBytes: 120,
    },
  ]);
  expect(
    (await storage.host({ hostId: "host_test" })).report?.externalWorktrees.map(
      (item) => item.path,
    ),
  ).toEqual([ignored, dirty]);
  storage.forgetExternalWorktrees("host_test", [ignored]);
  expect(
    (await storage.host({ hostId: "host_test" })).report?.externalWorktrees.map(
      (item) => item.path,
    ),
  ).toEqual([dirty]);
});

it("keeps legacy storage reports readable and requires a new Git review", async () => {
  const access: WorktreeAccess = {
    scan: vi.fn(async () => ({ entries: [], issues: [] })),
    removeFolders: vi.fn(async () => ({ removed: [], skipped: [] })),
  };

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      hosts: {
        get: async () =>
          makeHostResponse({ id: "host_test", status: "connected" }),
      },
      threads: { list: async () => [] },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
    },
  });

  const storage = createStorage(host.api, async () => false, access);
  host.api.storage
    .database()
    .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
    .run(
      "host_test",
      JSON.stringify({
        scannedAt: 123,
        disk: { totalBytes: 10000, freeBytes: 5000 },
        entries: [],
        worktrees: [],
        externalWorktrees: [
          {
            projectId: "project",
            repositoryPath: "/repo",
            path: "/worktree",
            branch: "feature",
            locked: false,
            lastActivityAt: null,
            sizeBytes: 12,
          },
        ],
      }),
    );
  const report = (await storage.host({ hostId: "host_test" })).report;
  expect(report?.disk).toEqual({ totalBytes: 10000, freeBytes: 5000 });
  expect(report?.externalWorktrees).toHaveLength(1);
  await expect(
    storage.removeExternalWorktrees({ hostId: "host_test", paths: null }),
  ).resolves.toMatchObject({
    removedCount: 0,
    failed: [
      {
        path: "/worktree",
        message: "Rescan the machine before removing this worktree.",
      },
    ],
  });
  await expect(
    storage.startRemoveExternalWorktree({
      hostId: "host_test",
      path: "/worktree",
      force: false,
    }),
  ).rejects.toThrow("Rescan the machine");
  expect(access.removeFolders).not.toHaveBeenCalled();
});

it("rechecks external worktree ownership after waiting for storage cleanup", async () => {
  let owners: string[] = [];
  let release = () => {};

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const access: WorktreeAccess = {
    scan: vi.fn(async () => ({ entries: [], issues: [] })),
    removeFolders: vi.fn<WorktreeAccess["removeFolders"]>(
      async (_hostId, items) => {
        await gate;

        return {
          removed: items.map((item) => ({ ...item, freedBytes: 1 })),
          skipped: [],
        };
      },
    ),
  };

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      hosts: {
        get: async () =>
          makeHostResponse({ id: "host_test", status: "connected" }),
      },
      threads: { list: async () => [] },
      environments: { list: async () => [] },
      projects: {
        list: async () =>
          owners.map((source) => ({
            id: "project",
            name: "Project",
            kind: "standard" as const,
            gitRemoteUrl: null,
            createdAt: 0,
            updatedAt: 0,
            sources: [
              {
                id: "source",
                projectId: "project",
                type: "local_path" as const,
                hostId: "host_test",
                path: source,
                isDefault: true,
                createdAt: 0,
                updatedAt: 0,
              },
            ],
          })),
      },
    },
  });

  const storage = createStorage(host.api, async () => false, access);

  try {
    host.api.storage
      .database()
      .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
      .run(
        "host_test",
        JSON.stringify({
          scannedAt: 123,
          entries: [],
          worktrees: [],
          externalWorktrees: ["first", "second"].map((name) => ({
            projectId: "project",
            repositoryPath: "/repo",
            path: `/worktrees/${name}`,
            branch: name,
            locked: false,
            lastActivityAt: null,
            sizeBytes: 1,
            reviewedCleanup: {
              projectId: "project",
              projectName: "Project",
              repo: "/repo",
              kind: "folder",
              target: `/worktrees/${name}`,
              head: "a".repeat(40),
              base: "main",
              estimatedBytes: 1,
            },
          })),
        }),
      );

    const first = storage.removeExternalWorktrees({
      hostId: "host_test",
      paths: ["/worktrees/first"],
      force: false,
    });

    await expect
      .poll(() => vi.mocked(access.removeFolders).mock.calls.length)
      .toBe(1);
    await expect(
      storage.startRemoveExternalWorktree({
        hostId: "host_test",
        path: "/worktrees/second",
        force: false,
      }),
    ).resolves.toEqual({ state: "started" });
    owners = ["/worktrees/second"];
    release();
    await first;
    await expect
      .poll(
        async () =>
          (await storage.host({ hostId: "host_test" }))
            .externalWorktreeRemovals,
      )
      .toEqual([
        {
          path: "/worktrees/second",
          state: "skipped",
          reasons: ["inUseByOmnyo"],
        },
      ]);
    expect(access.removeFolders).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});

it("recovers developer checkout paths from launch records, runtime records, known paths and verified managed names", async () => {
  const homeDir = await directory();
  const rootPath = path.join(homeDir, ".omnyo-dev");

  const managed = path.join(
    homeDir,
    ".omnyo",
    "plugins",
    "environment-git-worktree",
    "host-data",
    "worktrees",
    "thr_gone-1",
    "omnyo",
  );

  const known = path.join(homeDir, "Mixed Case", "omnyo");
  const existing = path.join(homeDir, "checkout");
  await fs.mkdir(existing);
  await fs.mkdir(known, { recursive: true });

  const managedName = resolveDevInstanceConfig({
    homeDir,
    repoRoot: managed,
  }).instanceId;

  const knownName = resolveDevInstanceConfig({
    homeDir,
    repoRoot: known,
  }).instanceId;

  const names = [
    "launch",
    "runtime",
    managedName,
    knownName,
    "unidentified",
    managedName.replace(/.$/, "z"),
  ];

  for (const name of names)
    await fs.mkdir(path.join(rootPath, name), { recursive: true });
  await fs.writeFile(
    path.join(rootPath, "launch", "dev-instance.json"),
    JSON.stringify({ repoRoot: existing }),
  );
  await fs.writeFile(
    path.join(rootPath, "runtime", "app-runtime.json"),
    JSON.stringify({
      entryPath: path.join(existing, "scripts", "start-omnyo.mjs"),
    }),
  );
  await fs.writeFile(
    path.join(rootPath, "unidentified", "dev-instance.json"),
    "{bad json",
  );
  const staleLock = path.join(rootPath, "launch", "daemon.lock.lock");
  await fs.mkdir(staleLock);
  await fs.utimes(staleLock, new Date(0), new Date(0));
  await fs.mkdir(path.join(rootPath, "runtime", "daemon.lock.lock"));
  const worker = createStorageWorker();

  const result = await worker.experimental_call("inspectDeveloperEntries", {
    rootPath,
    names,
    candidatePaths: [known],
  });

  expect(result.entries).toEqual([
    {
      name: "launch",
      sourcePath: existing,
      sourcePathState: "exists",
      running: false,
    },
    {
      name: "runtime",
      sourcePath: existing,
      sourcePathState: "exists",
      running: true,
    },
    {
      name: managedName,
      sourcePath: null,
      sourcePathState: "unknown",
      running: false,
    },
    {
      name: knownName,
      sourcePath: known,
      sourcePathState: "exists",
      running: false,
    },
    {
      name: "unidentified",
      sourcePath: null,
      sourcePathState: "unknown",
      running: false,
    },
    {
      name: names[5],
      sourcePath: null,
      sourcePathState: "unknown",
      running: false,
    },
  ]);
  await expect(
    worker.experimental_call("inspectDeveloperEntries", {
      rootPath,
      names: ["../checkout"],
      candidatePaths: [],
    }),
  ).rejects.toThrow("Invalid developer storage path");
});

it.skipIf(process.platform === "win32")(
  "does not signal a recorded launcher PID that now belongs to another process",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".omnyo-dev");
    const checkout = path.join(fakeHome, "checkout", "omnyo");
    await fs.mkdir(checkout, { recursive: true });
    await fs.mkdir(path.join(rootPath, "reused", "daemon.lock.lock"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(rootPath, "reused", "dev-instance.json"),
      JSON.stringify({ repoRoot: checkout }),
    );

    const unrelated = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { stdio: "ignore" },
    );

    await fs.writeFile(
      path.join(rootPath, "reused", "app-runtime.json"),
      JSON.stringify({
        pid: unrelated.pid,
        entryPath: path.join(fakeHome, "omnyo-app-launcher.mjs"),
        startedAt: new Date().toISOString(),
      }),
    );
    const worker = createStorageWorker();

    try {
      expect(
        await worker.experimental_call("removeDeveloperEntries", {
          rootPath,
          names: ["reused"],
          candidatePaths: [],
          mode: { condition: "any", stopRunning: true },
        }),
      ).toMatchObject({ removed: ["reused"], stoppedProcessCount: 0 });
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
    } finally {
      unrelated.kill("SIGKILL");
    }
  },
);

it.skipIf(process.platform === "win32")(
  "removes development instances whose checkout is gone, stopping their servers and keeping revived or existing checkouts",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".omnyo-dev");

    const checkouts = {
      gone: path.join(fakeHome, "gone", "omnyo"),
      revived: path.join(fakeHome, "revived", "omnyo"),
      kept: path.join(fakeHome, "kept", "omnyo"),
      spare: path.join(fakeHome, "spare", "omnyo"),
      extra: path.join(fakeHome, "extra", "omnyo"),
      idle: path.join(fakeHome, "idle", "omnyo"),
      busy: path.join(fakeHome, "busy", "omnyo"),
      self: path.join(fakeHome, "self", "omnyo"),
    };

    await fs.mkdir(checkouts.gone, { recursive: true });
    await fs.mkdir(checkouts.kept, { recursive: true });
    await fs.mkdir(checkouts.busy, { recursive: true });
    await fs.mkdir(checkouts.idle, { recursive: true });

    for (const [name, repoRoot] of Object.entries(checkouts)) {
      await fs.mkdir(path.join(rootPath, name), { recursive: true });
      await fs.writeFile(
        path.join(rootPath, name, "dev-instance.json"),
        JSON.stringify({ repoRoot }),
      );
      await fs.writeFile(
        path.join(rootPath, name, "app.db"),
        Buffer.alloc(32768),
      );
    }

    await fs.mkdir(path.join(rootPath, ".omnyo-trash-stale"));
    await fs.mkdir(path.join(rootPath, "busy", "daemon.lock.lock"));
    const launcherPath = path.join(fakeHome, "omnyo-app-launcher.mjs");
    await fs.writeFile(launcherPath, "setInterval(() => {}, 1000);\n");

    const server = (checkout: string) => {
      const child = spawn(process.execPath, [launcherPath], {
        cwd: checkout,
        stdio: "ignore",
      });

      return {
        child,
        exited: new Promise<void>((resolve) =>
          child.once("exit", () => resolve()),
        ),
      };
    };

    const goneServer = server(checkouts.gone);
    const keptServer = server(checkouts.kept);
    const busyServer = server(checkouts.busy);
    await fs.writeFile(
      path.join(rootPath, "busy", "app-runtime.json"),
      JSON.stringify({
        pid: busyServer.child.pid,
        entryPath: launcherPath,
        startedAt: new Date().toISOString(),
      }),
    );
    await fs.rm(path.join(fakeHome, "gone"), { recursive: true });
    const worker = createStorageWorker();

    const host = createStorageTestHost({
      pluginId: "storage-retention",
      dataDir: path.join(rootPath, "self"),
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return fakeHome;

        if (call.method === "capacity")
          return { totalBytes: 10000, freeBytes: 5000 };

        return callWorkerMethod(worker, call);
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: path.join(fakeHome, "storage"),
          }),
        },
        environments: { list: async () => [] },
        threads: { list: async () => [] },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("scanHost", { hostId: "host_test" });
      await expect
        .poll(async () => (await readHostState(host)).scan.state)
        .toBe("idle");

      const scanned = (await readHostState(host)).report!.developerStorage!;

      expect(
        scanned.entries
          .map((entry) => [entry.name, entry.sourcePathState, entry.running])
          .sort(),
      ).toEqual([
        ["busy", "exists", true],
        ["extra", "missing", false],
        ["gone", "missing", false],
        ["idle", "exists", false],
        ["kept", "exists", false],
        ["revived", "missing", false],
        ["self", "missing", false],
        ["spare", "missing", false],
      ]);
      expect(
        scanned.entries.filter((entry) => entry.current).map((e) => e.name),
      ).toEqual(["self"]);
      await expect(
        host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["self", "spare"],
          stopRunning: true,
        }),
      ).rejects.toThrow("this Omnyo server is running from");
      await expect(
        host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["unscanned"],
          stopRunning: false,
        }),
      ).rejects.toThrow("Not a development instance in the last scan");
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["busy"],
          stopRunning: false,
        }),
      ).toEqual({
        removedCount: 0,
        removedBytes: 0,
        skippedCount: 0,
        stoppedProcessCount: 0,
        running: ["busy"],
      });
      expect(busyServer.child.exitCode).toBeNull();
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["busy"],
          stopRunning: true,
        }),
      ).toEqual({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === "busy")!
          .sizeBytes,
        skippedCount: 0,
        stoppedProcessCount: 1,
        running: [],
      });
      await busyServer.exited;

      const single = (name: string) => ({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === name)!
          .sizeBytes,
        skippedCount: 0,
        stoppedProcessCount: 0,
        running: [],
      });

      expect(
        await Promise.all(
          ["spare", "extra", "idle"].map((name) =>
            host.harness.callRpc("removeDevInstances", {
              hostId: "host_test",
              names: [name],
              stopRunning: false,
            }),
          ),
        ),
      ).toEqual([single("spare"), single("extra"), single("idle")]);
      expect(
        (await readHostState(host))
          .report!.developerStorage!.entries.map((entry) => entry.name)
          .sort(),
      ).toEqual(["gone", "kept", "revived", "self"]);
      expect(goneServer.child.exitCode).toBeNull();
      await expect
        .poll(async () => (await fs.readdir(rootPath)).sort())
        .toEqual(["gone", "kept", "revived", "self"]);
      await fs.mkdir(checkouts.revived, { recursive: true });
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: null,
        }),
      ).toEqual({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === "gone")!
          .sizeBytes,
        skippedCount: 1,
        stoppedProcessCount: 1,
        running: [],
      });
      await goneServer.exited;
      expect(keptServer.child.exitCode).toBeNull();
      await expect
        .poll(async () => (await fs.readdir(rootPath)).sort())
        .toEqual(["kept", "revived", "self"]);
      expect(
        (await readHostState(host))
          .report!.developerStorage!.entries.map((entry) => entry.name)
          .sort(),
      ).toEqual(["kept", "revived", "self"]);
      await expect
        .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
        .toBe(0);
    } finally {
      goneServer.child.kill("SIGKILL");
      keptServer.child.kill("SIGKILL");
      busyServer.child.kill("SIGKILL");
    }
  },
);

it.skipIf(process.platform === "win32")(
  "removes a symlinked development instance as a link and keeps its target",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".omnyo-dev");
    const target = path.join(fakeHome, "elsewhere", "data");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(
      path.join(target, "dev-instance.json"),
      JSON.stringify({ repoRoot: path.join(fakeHome, "linked", "omnyo") }),
    );
    await fs.mkdir(path.join(rootPath, "plain"), { recursive: true });
    await fs.writeFile(
      path.join(rootPath, "plain", "dev-instance.json"),
      JSON.stringify({ repoRoot: path.join(fakeHome, "plain", "omnyo") }),
    );
    await fs.symlink(target, path.join(rootPath, "linked"));
    const worker = createStorageWorker();
    expect(
      await worker.experimental_call("removeDeveloperEntries", {
        rootPath,
        names: ["linked", "plain"],
        candidatePaths: [],
        mode: { condition: "checkoutMissing" },
      }),
    ).toEqual({
      removed: ["linked", "plain"],
      running: [],
      stoppedProcessCount: 0,
    });
    await expect
      .poll(async () => (await fs.readdir(rootPath)).sort())
      .toEqual([]);
    expect(await fs.readdir(target)).toEqual(["dev-instance.json"]);
  },
);

it("only clears opted-in archives once a day after three hours, retries stopped and offline threads after reload, and cancels restored or pinned threads", async () => {
  const root = await directory();

  const ids = [
    "thr_default",
    "thr_old",
    "thr_wait",
    "thr_restore",
    "thr_pin",
    "thr_shelved",
    "thr_recent",
  ];

  const threads = new Map(
    ids.map((id) => [
      id,
      makeThreadResponse({
        id,
        status: "idle",
        environmentId: "env_test",
        archivedAt: 1,
      }),
    ]),
  );

  for (const id of ids) {
    await fs.mkdir(path.join(root, id));
    await fs.writeFile(
      path.join(root, id, "artifact.txt"),
      "keep until archived",
    );
  }

  const worker = createStorageWorker();
  let online = true;

  let host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method !== "discard") throw new Error("Unexpected host method");

      return worker.experimental_call(
        "discard",
        hostStorageContract.discard.input.parse(call.input),
      );
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
          threadStorageRootPath: root,
        }),
      },
      environments: { list: async () => [] },
      threads: {
        get: async ({ threadId }) => threads.get(threadId)!,
        storageLocation: async ({ threadId }) => ({
          hostId: "host_test",
          storageRootPath: path.join(root, threadId),
        }),
      },
    },
  });

  await host.api.storage.kv.set("policy", {
    archiveAfterDays: null,
    deleteAfterDays: null,
  });

  plugin(host.api);
  await host.harness.behavior.emitThreadEvent("thread.archived", {
    thread: threads.get("thr_default")!,
  });
  expect(await fs.readdir(path.join(root, "thr_default"))).toEqual([
    "artifact.txt",
  ]);

  const saved = await host.harness.behavior.runCli([
    "retention",
    "--delete-storage-on-archive",
    "true",
    "--save",
    "--yes",
  ]);

  expect(saved.exitCode).toBe(0);

  for (const id of ["thr_wait", "thr_restore", "thr_pin", "thr_shelved"]) {
    const thread = threads.get(id)!;
    thread.status = "active";
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread,
    });
    expect(await fs.readdir(path.join(root, id))).toEqual(["artifact.txt"]);
    thread.status = "idle";
    online = false;
  }

  threads.get("thr_restore")!.archivedAt = null;
  await host.harness.behavior.emitThreadEvent("thread.unarchived", {
    thread: threads.get("thr_restore")!,
  });
  threads.get("thr_pin")!.pinnedAt = 2;
  threads.get("thr_shelved")!.shelvedAt = 2;
  host = await host.harness.lifecycle.reload(plugin);
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);

  try {
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, "thr_wait"))).toEqual([
      "artifact.txt",
    ]);
    online = true;
    clock.mockReturnValue(start + DAY - 1);
    host = await host.harness.lifecycle.reload(plugin);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, "thr_wait"))).toEqual([
      "artifact.txt",
    ]);
    clock.mockReturnValue(start + DAY);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, "thr_wait"))).toEqual([]);

    for (const id of ids.filter((id) => id !== "thr_wait"))
      expect(await fs.readdir(path.join(root, id))).toEqual(["artifact.txt"]);
    const recent = threads.get("thr_recent")!;
    recent.archivedAt = start + 2 * DAY - ARCHIVED_STORAGE_MIN_AGE_MS + 1;
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: recent,
    });
    clock.mockReturnValue(start + 2 * DAY);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, recent.id))).toEqual([
      "artifact.txt",
    ]);
    clock.mockReturnValue(start + 2 * DAY + 60 * 60_000);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, recent.id))).toEqual([
      "artifact.txt",
    ]);
    clock.mockReturnValue(start + 3 * DAY);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, recent.id))).toEqual([]);
  } finally {
    clock.mockRestore();
  }

  expect(host.harness.inspection.sdk.callsTo("threads.delete")).toHaveLength(0);
});

it("waits for storage inventory for detached archives and retries failed cleanup at the next daily run", async () => {
  const thread = makeThreadResponse({
    id: "thr_detached",
    status: "idle",
    environmentId: null,
    archivedAt: 1,
  });

  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  let failing = true;

  const discard = vi.fn(async () => {
    if (failing) throw new Error("host unavailable");

    return { removed: [thread.id] };
  });

  let host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "discard") return discard();
      throw new Error("Unexpected host method");
    },
    sdk: {
      threads: { get: async () => thread },
      environments: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
    },
  });

  try {
    await host.api.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });

    plugin(host.api);
    await host.harness.behavior.emitThreadEvent("thread.archived", { thread });
    expect(host.harness.inspection.sdk.callsTo("threads.get")).toHaveLength(0);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).not.toHaveBeenCalled();
    host.api.storage
      .database()
      .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
      .run(
        "host_test",
        JSON.stringify({
          scannedAt: now,
          entries: [{ name: thread.id, sizeBytes: 1 }],
          worktrees: [],
        }),
      );
    now += 60 * 60_000;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).not.toHaveBeenCalled();
    now += DAY;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(1);
    host = await host.harness.lifecycle.reload(plugin);
    now += DAY - 1;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(1);
    now++;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(2);
    failing = false;
    now += DAY;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(3);
    now += DAY;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});

it("stops retrying archive storage cleanup once its thread no longer exists", async () => {
  const clock = vi.spyOn(Date, "now");

  const thread = makeThreadResponse({
    id: "thr_gone",
    status: "active",
    environmentId: "env_test",
    archivedAt: 1,
  });

  let exists = true;

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      threads: {
        get: async () => {
          if (exists) return thread;
          throw Object.assign(new Error("HTTP 404: Thread not found"), {
            status: 404,
          });
        },
      },
    },
  });

  try {
    await host.api.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });

    plugin(host.api);
    await host.harness.behavior.emitThreadEvent("thread.archived", { thread });
    exists = false;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    const lookups = host.harness.inspection.sdk.callsTo("threads.get").length;
    expect(lookups).toBe(1);
    clock.mockReturnValue(Date.now() + DAY);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(host.harness.inspection.sdk.callsTo("threads.get")).toHaveLength(
      lookups,
    );
  } finally {
    clock.mockRestore();
  }
});

it("clears a thread's workspace and deletes its environment once no live thread or hold uses it", async () => {
  type Environment = Awaited<
    ReturnType<
      import("@omnyo/plugin-sdk").PluginApi["sdk"]["environments"]["list"]
    >
  >[number];

  const root = await directory();
  const large = 11 * 1024 * 1024;

  for (const [file, size] of [
    ["thr_owner/HANDOFF.md", 16],
    ["thr_owner/repair/src.ts", 16],
    ["thr_owner/repair/fixture.bin", large],
    ["thr_done/notes.md", 16],
    ["thr_done/checkout/src.ts", 16],
    ["thr_kept/scratch/src.ts", 16],
    ["thr_gone/worktrees/issue/src.ts", 16],
    ["thr_lonely/notes.md", 16],
  ] as const) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), Buffer.alloc(size, 1));
  }

  const base: Environment = {
    id: "env_repair",
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: path.join(root, "thr_owner", "repair"),
    isGitRepo: true,
    isWorktree: true,
    branchName: "feature",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: "origin/main",
    status: "ready",
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    workspaceProvisionType: null,
    createdAt: 0,
    updatedAt: 0,
  };

  const environments = new Map<string, Environment>(
    (
      [
        base,
        {
          ...base,
          id: "env_done",
          path: path.join(root, "thr_done", "checkout"),
        },
        {
          ...base,
          id: "env_kept",
          path: path.join(root, "thr_kept", "scratch"),
          heldBy: "user",
        } as Environment,
        {
          ...base,
          id: "env_orphaned",
          path: `${path.join(root, "thr_gone", "worktrees", "issue")}/`,
        },
      ] satisfies Environment[]
    ).map((env) => [env.id, env]),
  );

  const threads = new Map(
    [
      makeThreadResponse({
        id: "thr_owner",
        environmentId: "env_repair",
        archivedAt: 1,
      }),
      makeThreadResponse({
        id: "thr_live",
        title: "Still working",
        environmentId: "env_repair",
      }),
      makeThreadResponse({
        id: "thr_done",
        environmentId: "env_done",
        archivedAt: 1,
      }),
      makeThreadResponse({
        id: "thr_reader",
        environmentId: "env_done",
        archivedAt: 1,
      }),
      makeThreadResponse({ id: "thr_kept", archivedAt: 1 }),
    ].map((thread) => [thread.id, thread]),
  );

  const deleted: string[] = [];
  const worker = createStorageWorker();

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";

      return callWorkerMethod(worker, call);
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: {
        list: async () =>
          [...environments.values()].filter(
            (env) => env.status !== "destroyed",
          ),
        get: async ({ environmentId }) => environments.get(environmentId)!,
        delete: async ({ environmentId }) => {
          const live = [...threads.values()].some(
            (thread) =>
              thread.environmentId === environmentId &&
              thread.archivedAt === null,
          );

          if (live) throw new Error("Environment still has live threads");
          deleted.push(environmentId);
          environments.set(environmentId, {
            ...environments.get(environmentId)!,
            status: "destroyed",
          });

          return { ok: true };
        },
      },
      threads: {
        list: async (args) => {
          const environmentId = args?.environmentId;

          return [...threads.values()].filter(
            (thread) =>
              environmentId === undefined ||
              thread.environmentId === environmentId,
          );
        },
        get: async ({ threadId }) => threads.get(threadId)!,
        storageLocation: async ({ threadId }) => ({
          hostId: "host_test",
          storageRootPath: path.join(root, threadId),
        }),
      },
    },
  });

  const files = async (name: string) =>
    (await fs.readdir(path.join(root, name), { recursive: true }))
      .map(String)
      .sort();

  const expectedOwnerFiles = [
    "HANDOFF.md",
    "repair",
    path.join("repair", "fixture.bin"),
    path.join("repair", "src.ts"),
  ];

  try {
    await host.api.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });

    plugin(host.api);

    for (const id of ["thr_owner", "thr_done", "thr_reader"])
      await host.harness.behavior.emitThreadEvent("thread.archived", {
        thread: threads.get(id)!,
      });
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    await expect.poll(() => files("thr_done")).toEqual([]);
    expect(deleted).toEqual(["env_done"]);
    expect(await files("thr_owner")).toEqual(expectedOwnerFiles);
    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_owner" }),
    ).rejects.toThrow(
      `contains the workspace ${path.join(root, "thr_owner", "repair")}`,
    );

    await host.harness.callRpc("scanAll", null);
    await expect
      .poll(async () => (await readHostState(host)).scan.state)
      .toBe("idle");

    const report = (await readHostState(host)).report!;

    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_kept" }),
    ).rejects.toThrow(
      `contains the workspace ${path.join(root, "thr_kept", "scratch")}`,
    );
    expect(report.archivedFiles.threadCount).toBe(0);
    expect(report.orphanCount).toBe(2);
    expect(report.archivedLargeFiles.threadCount).toBe(0);

    await expect(
      host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
    ).resolves.toMatchObject({ clearedThreads: 0 });
    await host.harness.callRpc("clearLargeFiles", { hostId: "host_test" });
    await host.harness.callRpc("removeOrphans", { hostId: "host_test" });
    expect(await files("thr_owner")).toEqual(expectedOwnerFiles);
    expect(await files("thr_kept")).toEqual([
      "scratch",
      path.join("scratch", "src.ts"),
    ]);

    for (const name of ["thr_gone", "thr_lonely"])
      await expect(fs.stat(path.join(root, name))).rejects.toThrow("ENOENT");
    expect(deleted).toEqual(["env_done", "env_orphaned"]);

    threads.set(
      "thr_live",
      makeThreadResponse({
        id: "thr_live",
        environmentId: "env_repair",
        archivedAt: 1,
      }),
    );
    await host.harness.callRpc("clearThread", { threadId: "thr_owner" });
    expect(await files("thr_owner")).toEqual([]);
    expect(deleted).toEqual(["env_done", "env_orphaned", "env_repair"]);
  } finally {
    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
  }
}, 30_000);

it("refreshes the storage page only for host changes it shows", async () => {
  const subscriptions = new Set<Parameters<PluginApi["sdk"]["subscribe"]>[0]>();

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    sdk: {
      subscribe: (subscription) => {
        subscriptions.add(subscription);

        return () => subscriptions.delete(subscription);
      },
    },
  });

  plugin(host.api);
  host.harness.behavior.runService("development-storage-recovery");

  const emit = (
    changes: Parameters<
      Extract<
        Parameters<PluginApi["sdk"]["subscribe"]>[0],
        { event: "host:changed" }
      >["callback"]
    >[0]["changes"],
  ) => {
    for (const subscription of subscriptions)
      if (subscription.event === "host:changed")
        subscription.callback({
          type: "changed",
          entity: "host",
          id: "host_test",
          changes,
        });
  };

  const refreshes = () =>
    host.harness.inspection.realtimeSignals.filter(
      (signal) => signal.channel === "changed",
    ).length;

  emit(["provider-model-catalog-changed"]);
  expect(refreshes()).toBe(0);
  emit(["host-connected"]);
  expect(refreshes()).toBe(1);
  emit(["host-disconnected"]);
  expect(refreshes()).toBe(2);
});

it("automatically removes missing-checkout data only when enabled and online, retrying failures and keeping existing or unidentified sources", async () => {
  const fakeHome = await directory();
  const root = path.join(fakeHome, ".omnyo-dev");
  const checkout = path.join(fakeHome, "checkout");
  await fs.mkdir(checkout);

  for (const name of ["gone", "kept", "unknown"]) {
    await fs.mkdir(path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, name, "app.db"), "development data");

    if (name !== "unknown")
      await fs.writeFile(
        path.join(root, name, "dev-instance.json"),
        JSON.stringify({
          repoRoot: name === "kept" ? checkout : path.join(fakeHome, "missing"),
        }),
      );
  }

  const worker = createStorageWorker();

  const subscriptions = new Set<Parameters<PluginApi["sdk"]["subscribe"]>[0]>();

  let online = false;
  let hostCalls = 0;
  let failRemoval = true;
  let inspectionGate: Promise<void> | null = null;
  let finishRemoval = () => {};

  const nextRemoval = () =>
    new Promise<void>((resolve) => {
      finishRemoval = resolve;
    });

  let removalCompleted = nextRemoval();
  const measuredPaths: string[] = [];

  let host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      hostCalls++;

      if (call.method === "homeDirectory") return fakeHome;

      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };

      if (call.method === "measure") {
        const input = hostStorageContract.measure.input.parse(call.input);
        measuredPaths.push(
          ...input.targets.map((target) => target.path.replaceAll("\\", "/")),
        );

        return worker.experimental_call("measure", input);
      }

      if (call.method === "inspectDeveloperEntries") {
        await inspectionGate;

        return worker.experimental_call(
          "inspectDeveloperEntries",
          hostStorageContract.inspectDeveloperEntries.input.parse(call.input),
        );
      }

      if (call.method === "removeDeveloperEntries") {
        if (failRemoval) throw new Error("temporary removal failure");

        const result = await worker.experimental_call(
          "removeDeveloperEntries",
          hostStorageContract.removeDeveloperEntries.input.parse(call.input),
        );

        finishRemoval();

        return result;
      }

      throw new Error("Unexpected host method");
    },
    sdk: {
      subscribe: (subscription) => {
        subscriptions.add(subscription);

        return () => subscriptions.delete(subscription);
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
        ],
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
          threadStorageRootPath: path.join(fakeHome, "storage"),
        }),
      },
    },
  });

  plugin(host.api);
  await host.harness.behavior.runSchedule("development-storage-cleanup");
  expect(host.harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(0);

  const saved = await host.harness.behavior.runCli([
    "retention",
    "--delete-dev-data-on-checkout-removal",
    "true",
    "--save",
    "--yes",
  ]);

  expect(saved.exitCode).toBe(0);
  host = await host.harness.lifecycle.reload(plugin);
  host.harness.behavior.runService("development-storage-recovery");
  await host.harness.behavior.runSchedule("development-storage-cleanup");
  expect(await fs.readdir(root)).toEqual(
    expect.arrayContaining(["gone", "kept", "unknown"]),
  );
  expect(hostCalls).toBe(0);
  online = true;

  for (const subscription of subscriptions)
    if (subscription.event === "host:changed")
      subscription.callback({
        type: "changed",
        entity: "host",
        id: "host_test",
        changes: ["host-connected"],
      });
  await expect
    .poll(() =>
      host.harness.inspection.logEntries.some((entry) =>
        entry.message.includes("temporary removal failure"),
      ),
    )
    .toBe(true);
  expect(await fs.readFile(path.join(root, "gone", "app.db"), "utf8")).toBe(
    "development data",
  );
  failRemoval = false;
  await host.harness.behavior.runSchedule("development-storage-cleanup");
  await removalCompleted;
  removalCompleted = nextRemoval();
  expect(
    (await fs.readdir(root))
      .filter(
        (name) =>
          !name.startsWith(".omnyo-trash-") &&
          !name.startsWith(".omnyo-trash-"),
      )
      .sort(),
  ).toEqual(["kept", "unknown"]);

  const recreateMissing = async () => {
    await fs.mkdir(path.join(root, "gone"), { recursive: true });
    await fs.writeFile(
      path.join(root, "gone", "dev-instance.json"),
      JSON.stringify({ repoRoot: path.join(fakeHome, "missing") }),
    );
  };

  const expectCleaned = async () => {
    await removalCompleted;
    removalCompleted = nextRemoval();
    expect((await fs.readdir(root)).includes("gone")).toBe(false);
  };

  await recreateMissing();
  host = await host.harness.lifecycle.reload(plugin);
  host.harness.behavior.runService("development-storage-recovery");
  await expectCleaned();

  const emitRemoval = () =>
    host.harness.behavior.emitThreadEvent("experimental_environment.removed", {
      removal: {
        environmentId: "env_gone",
        hostId: "host_test",
        path: path.join(fakeHome, "missing"),
        providerOwnedPath: true,
        removedAt: Date.now(),
      },
    });

  await recreateMissing();
  measuredPaths.length = 0;
  await emitRemoval();
  await expectCleaned();
  const developerRoot = root.replaceAll("\\", "/");
  expect(new Set(measuredPaths)).toEqual(
    new Set([
      path.join(fakeHome, ".omnyo-dev").replaceAll("\\", "/"),
      developerRoot,
    ]),
  );
  let openGate!: () => void;
  inspectionGate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  await host.harness.behavior.callRpc("scanHost", { hostId: "host_test" });
  await expect
    .poll(() => measuredPaths.filter((entry) => entry === developerRoot).length)
    .toBe(2);
  await recreateMissing();
  const removal = emitRemoval();
  inspectionGate = null;
  openGate();
  await removal;
  await expectCleaned();
  await recreateMissing();

  for (const subscription of subscriptions)
    if (subscription.event === "realtime:connection")
      subscription.callback({
        state: "connected",
        reconnected: true,
        reconnectDelayMs: null,
      });
  await expectCleaned();

  for (const name of ["kept", "unknown"])
    expect(await fs.readFile(path.join(root, name, "app.db"), "utf8")).toBe(
      "development data",
    );
  expect(
    (
      await host.harness.behavior.runCli([
        "retention",
        "--delete-dev-data-on-checkout-removal",
        "false",
        "--save",
        "--yes",
      ])
    ).exitCode,
  ).toBe(0);
  await fs.rm(checkout, { recursive: true });
  await host.harness.behavior.runSchedule("development-storage-cleanup");
  expect(await fs.readFile(path.join(root, "kept", "app.db"), "utf8")).toBe(
    "development data",
  );
}, 60_000);

it("imports only the finite original cleanup reason without mutating or replaying old responses", () => {
  const original = {
    removedCount: 0,
    removedBytes: 0,
    skipped: [{ path: "/opaque/bb-worktree", reasons: ["inUseByBb"] }],
    failed: [],
  };

  const raw = JSON.stringify(original);
  expect(
    hostStorageRemoveExternalWorktreesResponseSchema.parse(original).skipped,
  ).toEqual([{ path: "/opaque/bb-worktree", reasons: ["inUseByOmnyo"] }]);
  expect(JSON.stringify(original)).toBe(raw);

  for (const reasons of [["inUseByBb", "inUseByOmnyo"], ["inUseByUnknown"]])
    expect(
      hostStorageRemoveExternalWorktreesResponseSchema.safeParse({
        ...original,
        skipped: [{ path: "/opaque/bb-worktree", reasons }],
      }).success,
    ).toBe(false);
});

it.each([
  [["C:/Work/Repo"], "c:\\work\\repo\\"],
  [["//SERVER/SHARE/Repo"], "\\\\server\\share\\repo"],
  [["relative/repo", "C:/Work/Repo"], "c:\\work\\repo"],
])(
  "protects a checkout acquired after scanning: %s",
  async (ownedPaths, scannedPath) => {
    const remove = vi.fn(async () => {
      throw new Error("Must not remove a live checkout");
    });

    const host = createStorageTestHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: remove,
      sdk: {
        hosts: {
          get: async () =>
            makeHostResponse({
              id: "host_test",
              type: "persistent",
              status: "connected",
            }),
        },
        environments: { list: async () => [] },
        projects: {
          list: async () => [
            {
              sources: ownedPaths.map((path) => ({
                hostId: "host_test",
                path,
              })),
            },
          ],
        },
      },
    });

    plugin(host.api);
    host.api.storage
      .database()
      .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
      .run(
        "host_test",
        JSON.stringify({
          scannedAt: Date.now(),
          entries: [],
          worktrees: [],
          externalWorktrees: [
            {
              projectId: "project",
              repositoryPath: "C:\\repo",
              path: scannedPath,
              branch: "feature",
              locked: false,
              lastActivityAt: null,
              sizeBytes: 1,
            },
          ],
        }),
      );
    expect(
      await host.harness.callRpc("startRemoveExternalWorktree", {
        hostId: "host_test",
        path: scannedPath,
        force: false,
      }),
    ).toEqual({ state: "skipped", reasons: ["inUseByOmnyo"] });
    expect(remove).not.toHaveBeenCalled();
  },
);

it("refuses to clear storage containing a live Windows workspace with different casing", async () => {
  const worker = vi.fn(async () => {
    throw new Error("Must not discard a live workspace");
  });

  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: worker,
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            type: "persistent",
            status: "connected",
          }),
          threadStorageRootPath: "C:\\Storage",
        }),
      },
      threads: {
        get: async () =>
          makeThreadResponse({
            id: "thr_owner",
            status: "idle",
            environmentId: "env_live",
          }),
        list: async () => [
          makeThreadResponse({
            id: "thr_owner",
            status: "idle",
            environmentId: "env_live",
          }),
        ],
        storageLocation: async () => ({ hostId: "host_test" }),
      },
      environments: {
        list: async () => [
          {
            id: "env_live",
            path: "c:/storage/THR_OWNER/repo",
            status: "ready",
            lifecycle: { teardown: null },
          },
        ],
      },
    },
  });

  plugin(host.api);
  await expect(
    host.harness.callRpc("clearThread", { threadId: "thr_owner" }),
  ).rejects.toThrow("contains the workspace");
  expect(worker).not.toHaveBeenCalled();
});

it("handles storage CLI help, JSON output, and rejects invalid RPC/CLI arguments", async () => {
  const host = createStorageTestHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async () => [],
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () =>
          makeHostResponse({ id: "host_test", status: "connected" }),
      },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
    },
  });

  plugin(host.api);

  const help = await host.harness.runCli(["--help"]);

  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain("storage");

  const retentionJson = await host.harness.runCli(["retention"]);

  expect(retentionJson.exitCode).toBe(0);
  expect(JSON.parse(retentionJson.stdout)).toMatchObject({
    policy: expect.any(Object),
  });

  const unknownCli = await host.harness.runCli(["nonexistent-command"]);

  expect(unknownCli.exitCode).not.toBe(0);

  await expect(
    host.harness.callRpc("clearLargeFiles", { hostId: "missing-host" }),
  ).rejects.toThrow();
  await expect(
    host.harness.callRpc("clearArchivedFiles", { hostId: "missing-host" }),
  ).rejects.toThrow();
});
