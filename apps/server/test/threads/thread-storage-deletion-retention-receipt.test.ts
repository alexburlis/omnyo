import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { setTimeout as sleep } from "node:timers/promises";
import { getThread, markThreadDeleted, threads, updateHost } from "@omnyo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import { withStorageDatabase } from "../helpers/storage-database.js";
import {
  finalizeStoppedThread,
  THREAD_STORAGE_RETENTION_RETRY_MS,
} from "../../src/services/threads/thread-lifecycle.js";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const RETENTION_RECEIPT_MESSAGE = "Thread storage has a retention receipt";

const SWEEPS_WITHIN_BACKOFF = 3;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(Date.UTC(2026, 10, 9, 9));
});

afterEach(() => {
  vi.useRealTimers();
});

function seedDeletedThread(harness: TestAppHarness, hostId: string) {
  const host = seedHost(harness.deps, { id: hostId });
  seedSession(harness.deps, host.id);

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/${hostId}`,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/${hostId}`,
  });

  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: "idle",
  });

  markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });

  const requestHostOnlineRpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
  const warn = vi.spyOn(harness.deps.logger, "warn");
  const info = vi.spyOn(harness.deps.logger, "info");

  const isStorageDelete = ({
    command,
  }: {
    command: { threadId?: string; type: string };
  }) =>
    command.type === "thread.storage.delete" && command.threadId === thread.id;

  return {
    environment,
    losePlacement(reason: "host-destroyed" | "environment-detached") {
      if (reason === "host-destroyed") {
        updateHost(harness.db, harness.hub, hostId, {
          phase: "destroyed",
          destroyedAt: Date.now(),
        });
      } else {
        harness.db
          .update(threads)
          .set({ environmentId: null })
          .where(eq(threads.id, thread.id))
          .run();
      }
    },
    attempts: () =>
      requestHostOnlineRpc.mock.calls.filter(([args]) =>
        isStorageDelete(args.message),
      ).length,
    infos: (message: string) =>
      info.mock.calls.filter(([, logged]) => logged === message).length,
    infoFields: (message: string) =>
      info.mock.calls.find(([, logged]) => logged === message)?.[0],
    nextStorageDelete: () => waitForQueuedCommand(harness, isStorageDelete),
    thread,
    warnings: (message: string) =>
      warn.mock.calls.filter(([, logged]) => logged === message).length,
  };
}

async function sweep(harness: TestAppHarness, times = 1) {
  for (let index = 0; index < times; index += 1) {
    await runThreadLifecycleSweep(harness.deps);
    await sleep(25);
  }
}

describe("thread storage deletion refused by a retention receipt", () => {
  it.each(["host-destroyed", "environment-detached"] as const)(
    "preserves the first refusal when %s occurs during the delete request",
    async (reason) => {
      await withTestHarness(async (h) => {
        const hostId = "host_retention_inflight";
        const seeded = seedDeletedThread(h, hostId);
        const { thread, environment } = seeded;
        await runThreadLifecycleSweep(h.deps);
        const pending = await seeded.nextStorageDelete();

        seeded.losePlacement(reason);
        await runThreadLifecycleSweep(h.deps);
        expect(getThread(h.db, thread.id)).toMatchObject({
          storageRetention: null,
          storageDeletedAt: null,
          title: thread.title,
        });

        await reportQueuedCommandError(h, pending, {
          errorCode: "command_failed",
          errorMessage: RETENTION_RECEIPT_MESSAGE,
        });
        await sweep(h);
        expect(seeded.attempts()).toBe(1);
        expect(getThread(h.db, thread.id)).toMatchObject({
          storageRetention: {
            phase: "held",
            reason,
            hostId,
            environmentId: environment.id,
            retryAt: expect.any(Number),
          },
          storageDeletedAt: null,
          title: thread.title,
        });
      });
    },
  );

  it.each(["host-destroyed", "environment-detached"] as const)(
    "holds a refusal after %s across restart until the original placement acknowledges cleanup",
    async (reason) => {
      const directory = await mkdtemp(join(tmpdir(), "omnyo-retention-"));
      const path = join(directory, "app.db");
      const hostId = "host_retention_restart";

      try {
        const { thread, receipt } = await withStorageDatabase(
          path,
          async (h) => {
            const seeded = seedDeletedThread(h, hostId);
            const { thread, environment } = seeded;

            await runThreadLifecycleSweep(h.deps);
            await reportQueuedCommandError(
              h,
              await seeded.nextStorageDelete(),
              {
                errorCode: "command_failed",
                errorMessage: RETENTION_RECEIPT_MESSAGE,
              },
            );
            await sleep(25);

            const retryAt = getThread(h.db, thread.id)?.storageRetention
              ?.retryAt;

            expect(retryAt).toBeGreaterThan(Date.now());
            const receipt = { hostId, environmentId: environment.id, retryAt };

            seeded.losePlacement(reason);

            finalizeStoppedThread(h.deps, { threadId: thread.id });
            expect(getThread(h.db, thread.id)?.storageRetention).toEqual({
              ...receipt,
              phase: "held",
              reason,
            });

            return { thread, receipt };
          },
        );

        vi.setSystemTime(Date.now() + THREAD_STORAGE_RETENTION_RETRY_MS * 2);
        await withStorageDatabase(path, async (h) => {
          const current = () => getThread(h.db, thread.id);

          const attach = (environmentId: string | null) =>
            h.db
              .update(threads)
              .set({ environmentId })
              .where(eq(threads.id, thread.id))
              .run();

          const nextDelete = () =>
            waitForQueuedCommand(
              h,
              ({ command }) =>
                command.type === "thread.storage.delete" &&
                command.threadId === thread.id,
            );

          await sweep(h, SWEEPS_WITHIN_BACKOFF);
          expect(current()).toMatchObject({
            title: thread.title,
            storageDeletedAt: null,
            storageRetention: { ...receipt, phase: "held", reason },
          });

          const otherHost = seedHost(h.deps, {
            id: "host_retention_replacement",
          });

          seedSession(h.deps, otherHost.id);

          const other = seedEnvironment(h.deps, {
            hostId: otherHost.id,
            projectId: thread.projectId,
          });

          attach(other.id);
          await sweep(h);
          expect(current()?.storageRetention).toEqual({
            ...receipt,
            phase: "held",
            reason: "placement-changed",
          });
          expect(listQueuedCommands(h, "thread.storage.delete")).toEqual([]);

          updateHost(h.db, h.hub, hostId, {
            phase: "active",
            destroyedAt: null,
          });
          seedSession(h.deps, hostId);
          attach(receipt.environmentId);
          await runThreadLifecycleSweep(h.deps);
          const stale = await nextDelete();
          attach(null);
          await reportQueuedCommandSuccess(h, stale, {
            providerCheckpointId: null,
          });
          await sleep(25);
          expect(current()).toMatchObject({
            title: thread.title,
            storageDeletedAt: null,
            storageRetention: {
              ...receipt,
              phase: "held",
              reason: "environment-detached",
            },
          });

          attach(receipt.environmentId);
          await runThreadLifecycleSweep(h.deps);
          await reportQueuedCommandSuccess(h, await nextDelete(), {
            providerCheckpointId: null,
          });
          await sleep(25);
          expect(current()).toBeNull();
        });
      } finally {
        await rm(directory, { recursive: true });
      }
    },
    60_000,
  );

  it("keeps a persisted receipt across restart and an offline retry", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host_retained_offline" });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        projectId: project.id,
        hostId: host.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });

      harness.db
        .update(threads)
        .set({
          storageRetention: {
            phase: "retry",
            hostId: host.id,
            environmentId: environment.id,
            retryAt: 1,
          },
        })
        .where(eq(threads.id, thread.id))
        .run();
      await sweep(harness, SWEEPS_WITHIN_BACKOFF);

      const retained = getThread(harness.db, thread.id);
      expect(retained?.title).toBe(thread.title);
      expect(retained?.storageRetention?.retryAt).toBeGreaterThan(Date.now());
      expect(retained?.storageDeletedAt).toBeNull();
    });
  });
  it("logs the hold once and retries only after the backoff until the receipt is gone", async () => {
    await withTestHarness(async (harness) => {
      const seeded = seedDeletedThread(harness, "host_storage_retained");

      const refuse = async () => {
        await reportQueuedCommandError(
          harness,
          await seeded.nextStorageDelete(),
          {
            errorCode: "command_failed",
            errorMessage: RETENTION_RECEIPT_MESSAGE,
          },
        );
        await sleep(25);
      };

      await runThreadLifecycleSweep(harness.deps);
      await refuse();
      await sweep(harness, SWEEPS_WITHIN_BACKOFF);

      expect(seeded.attempts()).toBe(1);
      expect(
        getThread(harness.db, seeded.thread.id)?.storageRetention?.retryAt,
      ).toBeGreaterThan(Date.now());
      expect(
        seeded.infos("Thread storage deletion is held by a retention receipt"),
      ).toBe(1);
      expect(
        seeded.infoFields(
          "Thread storage deletion is held by a retention receipt",
        ),
      ).not.toHaveProperty("err");
      expect(
        seeded.warnings(
          "Thread storage deletion is held by a retention receipt",
        ),
      ).toBe(0);
      expect(seeded.warnings("Thread storage deletion command failed")).toBe(0);
      expect(getThread(harness.db, seeded.thread.id)).toMatchObject({
        deletedAt: expect.any(Number),
        storageDeletedAt: null,
      });

      vi.setSystemTime(Date.now() + THREAD_STORAGE_RETENTION_RETRY_MS);
      await runThreadLifecycleSweep(harness.deps);
      await refuse();
      await sweep(harness, SWEEPS_WITHIN_BACKOFF);

      expect(seeded.attempts()).toBe(2);
      expect(
        seeded.infos("Thread storage deletion is held by a retention receipt"),
      ).toBe(1);
      expect(seeded.warnings("Thread storage deletion command failed")).toBe(0);

      vi.setSystemTime(Date.now() + THREAD_STORAGE_RETENTION_RETRY_MS);
      await runThreadLifecycleSweep(harness.deps);
      await reportQueuedCommandSuccess(
        harness,
        await seeded.nextStorageDelete(),
        { providerCheckpointId: null },
      );
      await sleep(25);

      expect(seeded.attempts()).toBe(3);
      expect(
        seeded.infos(
          "Thread storage deletion finished after its retention receipt was removed",
        ),
      ).toBe(1);
      expect(getThread(harness.db, seeded.thread.id)).toBeNull();
    });
  });

  it("keeps retrying other deletion failures on the next sweep", async () => {
    await withTestHarness(async (harness) => {
      const seeded = seedDeletedThread(harness, "host_storage_failing");

      await runThreadLifecycleSweep(harness.deps);
      await reportQueuedCommandError(
        harness,
        await seeded.nextStorageDelete(),
        {
          errorCode: "command_failed",
          errorMessage: "EACCES: permission denied",
        },
      );
      await sleep(25);
      await runThreadLifecycleSweep(harness.deps);
      await seeded.nextStorageDelete();

      expect(seeded.attempts()).toBe(2);
      expect(seeded.warnings("Thread storage deletion command failed")).toBe(1);
      expect(
        seeded.warnings(
          "Thread storage deletion is held by a retention receipt",
        ),
      ).toBe(0);
    });
  });
});
