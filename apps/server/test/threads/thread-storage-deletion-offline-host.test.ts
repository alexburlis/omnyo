import { setTimeout as sleep } from "node:timers/promises";
import { getThread, markThreadDeleted, threadSearchSegments } from "@omnyo/db";
import { describe, expect, it, vi } from "vitest";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const SWEEPS_WHILE_DISCONNECTED = 3;

describe("thread storage deletion on a disconnected host", () => {
  it("waits for the host to reconnect instead of retrying on every sweep", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_storage_offline" });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/storage-offline",
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/storage-offline",
      });

      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
      });

      const nativeId = "550e8400-e29b-41d4-a716-446655440099";
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: nativeId,
        inputText: "erase me offline",
      });

      harness.db
        .insert(threadSearchSegments)
        .values(
          Array.from({ length: 120 }, (_, index) => ({
            id: "offline-segment-" + index,
            threadId: thread.id,
            sourceKind: "user_message" as const,
            sourceKey: "offline-marker:" + index,
            sourceSeq: index,
            text: "offline search marker",
            createdAt: 1,
            updatedAt: 1,
          })),
        )
        .run();

      const remaining = () =>
        harness.db.$client
          .prepare(
            "SELECT count(*) AS n FROM thread_search_segments WHERE thread_id=? AND text=?",
          )
          .get(thread.id, "offline search marker");

      expect(remaining()).toEqual({ n: 120 });
      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });

      const requestHostOnlineRpc = vi.spyOn(
        harness.hub,
        "requestHostOnlineRpc",
      );

      const warn = vi.spyOn(harness.deps.logger, "warn");

      const storageDeleteAttempts = () =>
        requestHostOnlineRpc.mock.calls.filter(
          ([args]) =>
            args.message.command.type === "thread.storage.delete" &&
            args.message.command.threadId === thread.id,
        ).length;

      const warningsFor = (message: string) =>
        warn.mock.calls.filter(([, logged]) => logged === message).length;

      for (let sweep = 0; sweep < SWEEPS_WHILE_DISCONNECTED; sweep += 1) {
        await runThreadLifecycleSweep(harness.deps);
        await sleep(25);
      }

      expect(remaining()).toEqual({ n: 0 });
      expect(storageDeleteAttempts()).toBe(1);
      expect(
        warningsFor(
          "Thread storage deletion is waiting for its host to reconnect",
        ),
      ).toBe(1);
      expect(warningsFor("Thread storage deletion command failed")).toBe(0);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        deletedAt: expect.any(Number),
        storageDeletedAt: null,
      });

      expect(
        harness.db.$client
          .prepare("SELECT type FROM events WHERE thread_id=?")
          .all(thread.id),
      ).toEqual([{ type: "thread/identity" }]);
      seedSession(harness.deps, host.id);
      await runThreadLifecycleSweep(harness.deps);

      const storageDelete = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.storage.delete" &&
          command.threadId === thread.id,
      );

      expect(storageDelete.command).toMatchObject({
        nativeSessions: { sessionIds: [nativeId] },
      });
      await reportQueuedCommandSuccess(harness, storageDelete, {
        nativeSessionCleanup: { preserved: 0 },
        providerCheckpointId: null,
      });

      expect(storageDeleteAttempts()).toBe(2);
      expect(getThread(harness.db, thread.id)).toBeNull();
    });
  });
});
