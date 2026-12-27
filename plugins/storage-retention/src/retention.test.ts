import { describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  makeHostResponse,
} from "@omnyo/plugin-sdk/testing";
import { selectCandidates, type RetentionThread } from "./policy.js";
import { createService } from "./service.js";
import plugin from "./server.js";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import hostEntry from "./host.js";
import { hostStorageContract } from "./host-contract.js";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

function retentionHost(options: Parameters<typeof createFakePluginHost>[0]) {
  const root = path.join(
    os.tmpdir(),
    `omnyo-missing-retention-${randomUUID()}`,
  );

  const worker = experimental_createHostEntryHarness(hostEntry);

  const host = createFakePluginHost({
    ...options,
    experimental_hostEntry: true,
    experimental_callHostRpc: async ({ method, input }) => {
      if (method !== "retainedEntries")
        throw new Error("Unexpected host method in retention fixture");

      return worker.experimental_call(
        method,
        hostStorageContract.retainedEntries.input.parse(input),
      );
    },
    sdk: {
      ...options?.sdk,
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
        ...options?.sdk?.hosts,
      },
      threads: {
        storageLocation: async ({ threadId }) => ({
          hostId: "host_test",
          storageRootPath: path.join(root, threadId),
        }),
        ...options?.sdk?.threads,
      },
    },
  });

  host.api.onDispose(() => worker.experimental_dispose());

  return host;
}

const DAY = 86400000;

const NOW = 100 * DAY;

function thread(
  id: string,
  overrides: Partial<RetentionThread> = {},
): RetentionThread {
  return {
    id,
    updatedAt: DAY,
    archivedAt: null,
    pinnedAt: null,
    shelvedAt: null,
    deletedAt: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    visibility: "visible",
    pluginHome: false,
    environmentId: "env_test",
    status: "idle",
    ...overrides,
  };
}

describe("retention eligibility", () => {
  it.each([null, "missing"])(
    "keeps a handoff without a live source (%s) and its lifecycle owner out of expiry",
    (sourceThreadId) => {
      const owner = thread("owner", { archivedAt: DAY });

      const target = thread("target", {
        archivedAt: DAY,
        originKind: "handoff",
        sourceThreadId,
        lifecycleOwnerThreadId: owner.id,
      });

      const policy = { archiveAfterDays: null, deleteAfterDays: 2 };

      expect(selectCandidates([owner, target], policy, NOW).delete).toEqual([]);
      target.lifecycleOwnerThreadId = null;
      expect(selectCandidates([target], policy, NOW).delete).toEqual([]);
    },
  );

  it("expires completed handoffs together only when every segment is eligible, independent of forks", () => {
    const source = thread("source", { archivedAt: DAY });

    const next = thread("next", {
      originKind: "handoff",
      sourceThreadId: source.id,
    });

    const fork = thread("fork", {
      originKind: "fork",
      sourceThreadId: source.id,
    });

    const groups = () =>
      selectCandidates(
        [source, next, fork],
        { archiveAfterDays: null, deleteAfterDays: 2 },
        NOW,
      ).delete;

    expect(groups()).toEqual([]);
    next.archivedAt = DAY;
    expect(groups()).toMatchObject([
      { memberIds: ["source", "next"], handoff: true },
    ]);
    source.pinnedAt = DAY;
    expect(groups()).toEqual([]);
  });
  it("keeps a whole archive group when a child, hidden source, or lifecycle dependent is recent, pinned or shelved", () => {
    for (const relationship of [
      "parentThreadId",
      "sourceThreadId",
      "lifecycleOwnerThreadId",
    ] as const) {
      for (const exemption of [
        { updatedAt: NOW },
        { pinnedAt: DAY },
        { shelvedAt: DAY },
      ]) {
        const result = selectCandidates(
          [
            thread("root"),
            thread("child", {
              [relationship]: "root",
              visibility: "hidden",
              ...exemption,
            }),
            thread("independent"),
          ],
          { archiveAfterDays: 30, deleteAfterDays: null },
          NOW,
        );

        expect(result.archive.map((group) => group.rootId)).toEqual([
          "independent",
        ]);
      }
    }
  });
  it("deletes only fully old archived lifecycle groups, while ordinary children have independent deletion lifetimes", () => {
    const result = selectCandidates(
      [
        thread("live-dependent-root", { archivedAt: DAY }),
        thread("live-dependent", {
          lifecycleOwnerThreadId: "live-dependent-root",
        }),
        thread("recent-dependent-root", { archivedAt: DAY }),
        thread("recent-dependent", {
          lifecycleOwnerThreadId: "recent-dependent-root",
          archivedAt: NOW - DAY,
        }),
        thread("eligible", { archivedAt: DAY }),
        thread("ordinary-child", { parentThreadId: "eligible" }),
        thread("owned", {
          lifecycleOwnerThreadId: "eligible",
          archivedAt: DAY,
        }),
        thread("pinned", { archivedAt: DAY, pinnedAt: DAY }),
        thread("still-running", { archivedAt: DAY, status: "active" }),
        thread("at-cutoff", { archivedAt: NOW - 30 * DAY }),
      ],
      { archiveAfterDays: null, deleteAfterDays: 30 },
      NOW,
    );

    expect(
      result.delete.map((group) => ({
        root: group.rootId,
        members: group.memberIds,
      })),
    ).toEqual([{ root: "eligible", members: ["eligible", "owned"] }]);
  });
  it("keeps shelved archived roots and lifecycle families past the deletion deadline", () => {
    const result = selectCandidates(
      [
        thread("shelved-root", { archivedAt: DAY, shelvedAt: DAY }),
        thread("family", { archivedAt: DAY }),
        thread("shelved-dependent", {
          lifecycleOwnerThreadId: "family",
          archivedAt: DAY,
          shelvedAt: DAY,
        }),
        thread("eligible", { archivedAt: DAY }),
      ],
      { archiveAfterDays: 14, deleteAfterDays: 2 },
      NOW,
    );

    expect(result.delete.map((group) => group.rootId)).toEqual(["eligible"]);
  });
  it("does not archive provisioning threads or count shared descendants twice in a group", () => {
    const result = selectCandidates(
      [
        thread("provisioning", { environmentId: null, status: "starting" }),
        thread("root"),
        thread("child", {
          parentThreadId: "root",
          lifecycleOwnerThreadId: "root",
        }),
        thread("deleted", { deletedAt: DAY }),
      ],
      { archiveAfterDays: 30, deleteAfterDays: null },
      NOW,
    );

    expect(result.archive.map((group) => group.memberIds)).toEqual([
      ["root", "child"],
    ]);
  });
});

describe("retention plugin", () => {
  it.each(["complete", "changed", "incomplete", "lost proof"])(
    "rechecks the exact handoff set before expiry (%s)",
    async (state) => {
      let reads = 0;
      const sourceId = state === "changed" ? "thr_other" : "thr_source";
      const remove = vi.fn(async () => ({ ok: true as const }));

      const host = retentionHost({
        pluginId: "storage-retention",
        sdk: {
          threads: {
            list: async () => [
              makeThreadResponse({ id: "thr_source", archivedAt: 1 }),
              makeThreadResponse({
                id: "thr_next",
                originKind: "handoff",
                sourceThreadId: "thr_source",
                archivedAt: 1,
              }),
            ],
            childSummary: async () => {
              reads++;

              const incomplete =
                state === "incomplete" ||
                (state === "lost proof" && reads === 3);

              return {
                nonDeletedChildCount: 0,
                unarchivedDescendantCount: 0,
                handoffDeletion: {
                  incomplete,
                  token: "manual",
                  ...(!incomplete && { expiryToken: "expiry" }),
                  members: [
                    {
                      id: "thr_next",
                      providerId: "claude-code",
                      dependent: false,
                    },
                    { id: sourceId, providerId: "codex", dependent: false },
                  ],
                  memberIds: ["thr_next", sourceId],
                  providers: ["codex", "claude-code"],
                },
              };
            },
            delete: remove,
          },
        },
      });

      try {
        plugin(host.api);
        await host.harness.callRpc("configure", {
          archiveAfterDays: null,
          deleteAfterDays: 2,
        });
        expect(
          await host.harness.callRpc("preview", {
            archiveAfterDays: null,
            deleteAfterDays: 2,
          }),
        ).toMatchObject({
          deleteCount: state === "changed" || state === "incomplete" ? 0 : 2,
        });
        await host.harness.runSchedule("retention");

        if (state !== "complete") expect(remove).not.toHaveBeenCalled();
        else
          expect(remove).toHaveBeenCalledWith(
            expect.objectContaining({
              handoffToken: "expiry",
              threadId: "thr_source",
            }),
          );
      } finally {
        await host.harness.dispose();
      }
    },
  );
  it("defaults to no automatic archive or deletion, previews without mutation, and requires CLI confirmation", async () => {
    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({ id: "thr_old", updatedAt: 1 }),
          ],
          archive: async ({ threadId }) => ({ archivedThreadIds: [threadId] }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.runSchedule("retention");
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { archiveAfterDays: null, deleteAfterDays: null },
      });
      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(0);

      const preview = await host.harness.callRpc("preview", {
        archiveAfterDays: 30,
        deleteAfterDays: null,
      });

      expect(preview).toEqual({ archiveCount: 1, deleteCount: 0 });
      expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(0);

      const refused = await host.harness.runCli([
        "retention",
        "--archive-after",
        "30",
        "--save",
      ]);

      expect(refused.exitCode).toBe(1);

      const saved = await host.harness.runCli([
        "retention",
        "--archive-after",
        "30",
        "--save",
        "--yes",
      ]);

      expect(saved.exitCode).toBe(0);
      const runRefused = await host.harness.runCli(["retention", "--run"]);
      expect(runRefused.exitCode).toBe(1);
      const run = await host.harness.runCli(["retention", "--run", "--yes"]);
      expect(run.exitCode).toBe(0);
      expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(1);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { archiveAfterDays: 30, deleteAfterDays: null },
        lastRun: { archivedCount: 1 },
      });
    } finally {
      await host.harness.dispose();
    }
  });
  it("reads beyond one page before acting and bounds each hourly action while continuing past failures", async () => {
    const rows = Array.from({ length: 501 }, (_, i) =>
      makeThreadResponse({
        id: `thr_${String(i).padStart(3, "0")}`,
        updatedAt: 1,
      }),
    );

    rows[500] = makeThreadResponse({
      id: "thr_recent_child",
      parentThreadId: "thr_000",
      updatedAt: Date.now(),
    });

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async ({ offset = 0, limit = 100 } = {}) =>
            rows.slice(offset, offset + limit),
          archive: async ({ threadId }) => {
            if (threadId === "thr_001") throw new Error("offline");

            return { archivedThreadIds: ["thr_archived"] };
          },
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: 30,
        deleteAfterDays: null,
      });
      await host.harness.runSchedule("retention");
      expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(50);
      expect(
        host.harness.sdk.callsTo("threads.archive").flat(),
      ).not.toContainEqual({ threadId: "thr_000" });
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        lastRun: { archivedCount: 49, failedCount: 1 },
      });
    } finally {
      await host.harness.dispose();
    }
  });
  it("does not expire existing archives on first enable", async () => {
    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [makeThreadResponse({ archivedAt: 1 })],
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.runSchedule("retention");
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { deleteAfterDays: null },
      });
      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(0);
    } finally {
      await host.harness.dispose();
    }
  });
  it("preserves existing installs and explicitly disabled deletion", async () => {
    const host = retentionHost({ pluginId: "storage-retention" });

    try {
      await host.api.storage.kv.set("archiveStorageCleanupRanAt", 1);
      await host.api.storage.kv.set("defaultArchiveExpiry", true);
      plugin(host.api);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { deleteAfterDays: null },
      });
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: null,
      });
      await host.harness.runSchedule("retention");
      expect(host.harness.sdk.callsTo("threads.list")).toHaveLength(0);
    } finally {
      await host.harness.dispose();
    }
  });

  it("retains a saved custom expiry and stops it when the owner selects Never", async () => {
    const host = retentionHost({ pluginId: "storage-retention" });

    try {
      await host.api.storage.kv.set("policy", {
        archiveAfterDays: null,
        deleteAfterDays: 2,
        deleteStorageOnArchive: false,
        deleteDevDataOnCheckoutRemoval: false,
      });
      plugin(host.api);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { deleteAfterDays: 2 },
      });
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: null,
      });
      await host.harness.runSchedule("retention");
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { deleteAfterDays: null },
      });
      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(0);
    } finally {
      await host.harness.dispose();
    }
  });

  it("rejects attempts to run a saved deletion policy with pending changes", async () => {
    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({ id: "thr_old", archivedAt: 1 }),
          ],
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 2,
      });

      for (const flags of [
        ["--delete-after", "never", "--save"],
        ["--delete-after", "never"],
        ["--archive-after", "30"],
        ["--delete-storage-on-archive", "false"],
        ["--delete-dev-data-on-checkout-removal", "false"],
        ["--save"],
      ]) {
        const refused = await host.harness.runCli([
          "retention",
          "--run",
          "--yes",
          ...flags,
        ]);

        expect(refused.exitCode).toBe(1);
        expect(refused.stderr).toContain("--run");
      }

      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(0);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        policy: { deleteAfterDays: 2 },
      });
      const run = await host.harness.runCli(["retention", "--run", "--yes"]);
      expect(run.exitCode).toBe(0);
      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(1);
    } finally {
      await host.harness.dispose();
    }
  });

  it("runs deletion through the SDK and persists its run summary", async () => {
    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({ id: "thr_old", archivedAt: 1 }),
            makeThreadResponse({
              id: "thr_owned",
              lifecycleOwnerThreadId: "thr_old",
              archivedAt: 1,
            }),
            makeThreadResponse({ id: "thr_keep", archivedAt: 1, pinnedAt: 1 }),
          ],
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 30,
      });
      await host.harness.runSchedule("retention");
      expect(host.harness.sdk.callsTo("threads.delete")).toEqual([
        [
          {
            threadId: "thr_old",
            childThreadsConfirmed: true,
            archivedBefore: expect.any(Number),
          },
        ],
      ]);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        lastRun: { deletedCount: 2, archivedCount: 0, failedCount: 0 },
      });
    } finally {
      await host.harness.dispose();
    }
  });

  it("keeps a group whose storage cannot be inspected and still deletes the rest", async () => {
    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({ id: "thr_gone", archivedAt: 1 }),
            makeThreadResponse({ id: "thr_old", archivedAt: 1 }),
          ],
          storageLocation: async ({ threadId }) => {
            if (threadId === "thr_gone")
              throw new Error("HTTP 409: Thread environment is unavailable");

            return {
              hostId: "host_test",
              storageRootPath: path.join(os.tmpdir(), threadId),
            };
          },
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 30,
      });
      await host.harness.runSchedule("retention");
      expect(host.harness.sdk.callsTo("threads.delete")).toEqual([
        [
          {
            threadId: "thr_old",
            childThreadsConfirmed: true,
            archivedBefore: expect.any(Number),
          },
        ],
      ]);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        lastRun: { deletedCount: 1, archivedCount: 0, failedCount: 0 },
      });
    } finally {
      await host.harness.dispose();
    }
  });

  it("persists 409/502 uninspectable cooldowns across plugin restarts", async () => {
    let storageCalls = 0;

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({
              id: "thr_gone",
              archivedAt: 1,
              updatedAt: 10,
            }),
          ],
          storageLocation: async () => {
            storageCalls++;
            throw new Error("HTTP 409: Thread environment is unavailable");
          },
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      const first = createService(host.api);
      await first.configure({
        archiveAfterDays: null,
        deleteAfterDays: 30,
        deleteStorageOnArchive: false,
        deleteDevDataOnCheckoutRemoval: false,
      });
      await first.sweep();
      expect(storageCalls).toBe(1);

      const restarted = createService(host.api);
      await restarted.sweep();
      expect(storageCalls).toBe(1);
    } finally {
      await host.harness.dispose();
    }
  });

  it("skips a group that was pinned or unarchived after the sweep selected it", async () => {
    let reads = 0;

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => {
            reads++;

            return [
              makeThreadResponse({
                id: "thr_pinned",
                archivedAt: 1,
                pinnedAt: reads > 1 ? Date.now() : null,
              }),
              makeThreadResponse({
                id: "thr_unarchived",
                archivedAt: reads > 1 ? null : 1,
              }),
              makeThreadResponse({ id: "thr_old", archivedAt: 1 }),
            ];
          },
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 30,
      });
      await host.harness.runSchedule("retention");
      expect(host.harness.sdk.callsTo("threads.delete")).toEqual([
        [
          {
            threadId: "thr_old",
            childThreadsConfirmed: true,
            archivedBefore: expect.any(Number),
          },
        ],
      ]);
      expect(await host.harness.callRpc("state", null)).toMatchObject({
        lastRun: { deletedCount: 1, failedCount: 0 },
      });
    } finally {
      await host.harness.dispose();
    }
  });

  it("stops a running batch after the plugin is disposed", async () => {
    let entered!: () => void;
    let release!: () => void;

    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });

    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () => [
            makeThreadResponse({ id: "thr_a", updatedAt: 1 }),
            makeThreadResponse({ id: "thr_b", updatedAt: 1 }),
          ],
          archive: async () => {
            entered();
            await blocked;

            return { archivedThreadIds: ["thr_archived"] };
          },
        },
      },
    });

    plugin(host.api);
    await host.harness.callRpc("configure", {
      archiveAfterDays: 30,
      deleteAfterDays: null,
    });
    const run = host.harness.runSchedule("retention");
    await started;
    await host.harness.dispose();
    release();
    await run;
    expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(1);
  });

  it("memoizes uninspectable hostIds within a sweep for null storage root and 502 errors", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);

    let storageLocationCalls = 0;
    let hostsGetCalls = 0;

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        environments: {
          list: async () => [
            { id: "env_null_1", hostId: "host_null" },
            { id: "env_null_2", hostId: "host_null" },
            { id: "env_502_1", hostId: "host_502" },
            { id: "env_502_2", hostId: "host_502" },
          ],
        },
        hosts: {
          get: async ({ hostId }) => {
            hostsGetCalls++;

            return {
              ...makeHostResponse({ id: hostId, status: "connected" }),
              threadStorageRootPath: null,
            };
          },
        },
        threads: {
          list: async () => [
            makeThreadResponse({
              id: "thr_null_1",
              environmentId: "env_null_1",
              archivedAt: 1,
            }),
            makeThreadResponse({
              id: "thr_null_2",
              environmentId: "env_null_2",
              archivedAt: 1,
            }),
            makeThreadResponse({
              id: "thr_502_1",
              environmentId: "env_502_1",
              archivedAt: 1,
            }),
            makeThreadResponse({
              id: "thr_502_2",
              environmentId: "env_502_2",
              archivedAt: 1,
            }),
          ],
          storageLocation: async ({ threadId }) => {
            storageLocationCalls++;

            if (threadId.startsWith("thr_502_")) {
              throw Object.assign(
                new Error("HTTP 502: The host has no known storage location"),
                { status: 502 },
              );
            }

            return {
              hostId: "host_null",
              storageRootPath: `/tmp/${threadId}`,
            };
          },
          delete: async () => ({ ok: true }),
        },
      },
    });

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 30,
      });
      await host.harness.runSchedule("retention");

      expect(storageLocationCalls).toBe(2);
      expect(hostsGetCalls).toBe(1);
      expect(host.harness.sdk.callsTo("threads.delete")).toHaveLength(0);
    } finally {
      await host.harness.dispose();
      vi.useRealTimers();
    }
  });

  it("cools down 409/502 roots for 6h with a single warning and invalidates early when updatedAt advances", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let now = NOW;
    vi.setSystemTime(now);

    let unavailableUpdatedAt = DAY;
    let unavailableRecovered = false;
    const deleted = new Set<string>();
    let locationCalls: string[] = [];

    const host = retentionHost({
      pluginId: "storage-retention",
      sdk: {
        threads: {
          list: async () =>
            [
              makeThreadResponse({
                id: "thr_409",
                archivedAt: 1,
                updatedAt: unavailableUpdatedAt,
              }),
              makeThreadResponse({
                id: "thr_502",
                archivedAt: 1,
                updatedAt: DAY,
              }),
            ].filter((row) => !deleted.has(row.id)),
          storageLocation: async ({ threadId }) => {
            locationCalls.push(threadId);

            if (threadId === "thr_409" && !unavailableRecovered) {
              throw Object.assign(
                new Error("HTTP 409: Thread environment is unavailable"),
                { status: 409 },
              );
            }

            if (threadId === "thr_502") {
              throw Object.assign(
                new Error("HTTP 502: The host has no known storage location"),
                { status: 502 },
              );
            }

            return {
              hostId: "host_test",
              storageRootPath: path.join(os.tmpdir(), threadId),
            };
          },
          delete: async ({ threadId }) => {
            deleted.add(threadId);

            return { ok: true };
          },
        },
      },
    });

    const inspectWarns = () =>
      host.harness.logEntries.filter(
        (entry) =>
          entry.level === "warn" &&
          entry.message.includes("its storage could not be inspected"),
      );

    try {
      plugin(host.api);
      await host.harness.callRpc("configure", {
        archiveAfterDays: null,
        deleteAfterDays: 30,
      });

      await host.harness.runSchedule("retention");
      expect(locationCalls).toEqual(["thr_409", "thr_502"]);
      expect(inspectWarns()).toHaveLength(2);

      now += 2 * 60 * 60_000;
      vi.setSystemTime(now);
      locationCalls = [];
      await host.harness.runSchedule("retention");
      expect(locationCalls).toEqual([]);
      expect(inspectWarns()).toHaveLength(2);

      now += 60 * 60_000;
      vi.setSystemTime(now);
      unavailableUpdatedAt = DAY + 100;
      unavailableRecovered = true;
      locationCalls = [];
      await host.harness.runSchedule("retention");
      expect(locationCalls).toEqual(["thr_409", "thr_409"]);
      expect(host.harness.sdk.callsTo("threads.delete")).toEqual([
        [
          {
            threadId: "thr_409",
            childThreadsConfirmed: true,
            archivedBefore: expect.any(Number),
          },
        ],
      ]);
      expect(inspectWarns()).toHaveLength(2);

      now += 3 * 60 * 60_000;
      vi.setSystemTime(now);
      locationCalls = [];
      await host.harness.runSchedule("retention");
      expect(locationCalls).toEqual(["thr_502"]);
      expect(inspectWarns()).toHaveLength(3);
    } finally {
      await host.harness.dispose();
      vi.useRealTimers();
    }
  });
});
