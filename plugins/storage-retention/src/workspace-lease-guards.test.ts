import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeEnvironmentResponse,
  makeHostResponse,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { expect, it } from "vitest";
import { createStorage } from "./storage.js";

type ListInput = Parameters<PluginApi["sdk"]["threads"]["list"]>[0];

for (const mode of ["released", "shared", "legacy", "retained"] as const) {
  it(`uses native leases for ${mode} cleanup without filtering retained history`, async () => {
    const hostId = "host_test";

    const environment = makeEnvironmentResponse({
      id: "env_retired",
      hostId,
      path: "/storage/thr_judge/checkout",
      managed: true,
      isWorktree: true,
      lifecycle: { phase: "active", retireAt: 1, teardown: null },
    });

    const judge = makeThreadResponse({
      id: "thr_judge",
      environmentId: environment.id,
    });

    const owner = makeThreadResponse({
      id: "thr_owner",
      environmentId: environment.id,
    });

    const queries: ListInput[] = [];
    const cleanup: string[] = [];

    let rootPath: string | null = null;
    let environmentDeleted = false;

    const discarded: string[] = [];

    const { api, harness } = createFakePluginHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: (call) => {
        if (call.method === "retainedEntries")
          return { retained: mode === "retained" ? [judge.id] : [] };

        if (call.method !== "discard")
          throw new Error("Unexpected host request");
        discarded.push(judge.id);

        return { removed: [judge.id] };
      },
      sdk: {
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: hostId, status: "connected" }),
            threadStorageRootPath: rootPath,
          }),
        },
        projects: { list: async () => [] },
        environments: {
          list: async () => [environment],
          get: async () => ({
            ...environment,
            status: environmentDeleted ? "destroyed" : "ready",
          }),
          delete: async () => {
            environmentDeleted = true;

            return { ok: true };
          },
          experimental_cleanup: async ({ environmentId }) => {
            cleanup.push(environmentId);

            return environment;
          },
        },
        threads: {
          get: async () => judge,
          storageLocation: async () => ({
            hostId,
            storageRootPath: "/storage/thr_judge",
          }),
          list: async (input) => {
            queries.push(input);

            if (input?.experimental_workspaceLeaseOnly && mode !== "legacy")
              return mode === "shared" ? [owner] : [];

            return [judge];
          },
        },
      },
    });

    const service = createStorage(api, async () => false, {
      scan: async () => ({ entries: [], issues: [] }),
      removeFolders: async () => {
        throw new Error("Unexpected removal");
      },
    });

    try {
      const result = await service.retryWorktreeCleanup({ hostId });
      const idle = mode === "released" || mode === "retained";
      expect(result.retriedCount).toBe(idle ? 1 : 0);
      expect(cleanup).toEqual(idle ? [environment.id] : []);
      expect(queries[0]).toMatchObject({
        environmentId: environment.id,
        includeHidden: true,
        experimental_workspaceLeaseOnly: true,
      });
      api.storage
        .database()
        .prepare("INSERT INTO scans(host_id, result_json) VALUES (?, ?)")
        .run(
          hostId,
          JSON.stringify({
            scannedAt: 1,
            largeFiles: [],
            entries: [{ name: judge.id, sizeBytes: 7 }],
            worktrees: [],
          }),
        );
      const state = await service.host({ hostId });
      expect(state.report?.largestThreads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ threadId: judge.id, sizeBytes: 7 }),
        ]),
      );
      expect(
        queries.some(
          (input) =>
            input?.threadIds?.includes(judge.id) &&
            input.experimental_workspaceLeaseOnly === undefined,
        ),
      ).toBe(true);
      expect(
        queries.some(
          (input) =>
            input?.environmentId === environment.id &&
            input.experimental_workspaceLeaseOnly === undefined,
        ),
      ).toBe(true);
      rootPath = "/storage";

      if (mode === "released") {
        await expect(
          service.clearThread({ threadId: judge.id }),
        ).resolves.toEqual({ ok: true });
        expect(environmentDeleted).toBe(true);
        expect(discarded).toEqual([judge.id]);
      } else {
        await expect(
          service.clearThread({ threadId: judge.id }),
        ).rejects.toThrow(
          mode === "retained" ? "retention receipt" : "environment still uses",
        );
        expect(environmentDeleted).toBe(false);
        expect(discarded).toEqual([]);
      }
    } finally {
      await harness.lifecycle.dispose();
    }
  });
}
