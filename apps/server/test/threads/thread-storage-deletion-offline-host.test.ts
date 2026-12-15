import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  closeHistoryCacheWriter,
  ensureHistoryCache,
  persistHistoryCache,
} from "../../src/services/threads/history-cache-writer.js";
import { textInput } from "../helpers/prompt-input.js";
import { setTimeout as sleep } from "node:timers/promises";
import {
  claimProjectAttachments,
  getThread,
  getThreadHistoryState,
  historyCachePath,
  historySourceIdentity,
  markThreadDeleted,
  markThreadStorageDeleted,
  queuedThreadMessages,
  openHistoryCache,
  projectAttachmentBackfills,
  projectAttachments,
  projectAttachmentThreads,
  promptHistoryEntries,
  threadMoves,
  threadComments,
  threadPluginMetadata,
  threadQuestions,
  threadReceipts,
  threads,
  threadSearchSegments,
  threadTabs,
  threadWaitResults,
} from "@omnyo/db";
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
  seedQueuedMessage,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SWEEPS_WHILE_DISCONNECTED = 3;

function seedOffline(h: TestAppHarness, id: string) {
  const host = seedHost(h.deps, { id });
  const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

  const environment = seedEnvironment(h.deps, {
    hostId: host.id,
    projectId: project.id,
  });

  const scope = { projectId: project.id, environmentId: environment.id };
  const thread = seedThread(h.deps, scope);

  return { host, thread, scope };
}

describe("thread storage deletion on a disconnected host", () => {
  it("keeps a claimed dispatch even after storage acknowledgement until its owner releases it", async () => {
    await withTestHarness(async (h) => {
      const { thread } = seedOffline(h, "host_claimed_dispatch");
      const threadId = thread.id;

      const queued = seedQueuedMessage(h.deps, {
        threadId,
        content: textInput("in flight"),
      });

      h.db
        .update(queuedThreadMessages)
        .set({ claimedAt: Date.now(), claimToken: "in-flight" })
        .where(eq(queuedThreadMessages.id, queued.id))
        .run();
      markThreadDeleted(h.db, h.hub, { threadId });
      markThreadStorageDeleted(h.db, { threadId });
      await runThreadLifecycleSweep(h.deps);
      expect(getThread(h.db, threadId)?.title).toBe(thread.title);
      expect(h.db.select().from(queuedThreadMessages).all()).toMatchObject([
        { id: queued.id, claimToken: "in-flight" },
      ]);

      h.db
        .update(queuedThreadMessages)
        .set({ claimedAt: null, claimToken: null })
        .where(eq(queuedThreadMessages.id, queued.id))
        .run();
      await runThreadLifecycleSweep(h.deps);
      expect(getThread(h.db, threadId)).toBeNull();
      expect(h.db.select().from(queuedThreadMessages).all()).toEqual([]);
    });
  });
  it.each(["direct", "expiry"])(
    "drains %s deletion without events, preserves live references and claims only unowned attachments",
    async (mode) => {
      await withTestHarness(async (h) => {
        const { thread, scope, host } = seedOffline(
          h,
          "host_auxiliary_" + mode,
        );

        const live = seedThread(h.deps, scope);
        const { db } = h;
        const threadId = thread.id;
        const { projectId } = scope;
        const createdAt = 1;
        const updatedAt = 1;

        seedQueuedMessage(h.deps, { threadId, content: textInput("queued") });
        db.update(threads)
          .set({
            startupContext: JSON.stringify({ text: "startup" }),
            archivedAt: mode === "expiry" ? 1 : null,
          })
          .where(eq(threads.id, threadId))
          .run();

        db.insert(threadComments)
          .values(
            Array.from({ length: 103 }, (_, i) => ({
              id: "comment-" + i,
              threadId,
              authorUserId: "local-owner",
              body: "comment",
              createdAt,
              updatedAt,
            })),
          )
          .run();
        db.insert(threadMoves)
          .values({
            id: "move",
            rootThreadId: threadId,
            kind: "archive",
            handledReceiptIds: "[]",
            writeSet: JSON.stringify({ resumeText: "deleted" }),
            createdAt,
          })
          .run();
        db.insert(promptHistoryEntries)
          .values({
            id: "prompt",
            projectId,
            threadId,
            scope: "project",
            requestSequence: 1,
            input: JSON.stringify(textInput("prompt")),
            createdAt,
          })
          .run();
        db.insert(threadQuestions)
          .values({
            id: "question",
            threadId,
            revision: 1,
            question: "{}",
            mode: "required",
            state: "answered",
            answer: "{}",
            createdAt,
            updatedAt,
          })
          .run();
        db.insert(threadTabs)
          .values({ threadId, revision: 1, tabsJson: "[]", updatedAt })
          .run();
        db.insert(threadPluginMetadata)
          .values({
            threadId,
            pluginId: "fixture",
            metadataJson: '{"text":"private"}',
          })
          .run();

        db.insert(threadWaitResults)
          .values([
            {
              id: "owned",
              threadId,
              marker: "owned",
              text: "owned",
              late: false,
              receivedAt: 1,
            },
            {
              id: "other",
              threadId: live.id,
              sourceThreadId: threadId,
              marker: "other",
              text: "keep",
              late: false,
              receivedAt: 1,
            },
          ])
          .run();
        db.insert(threadReceipts)
          .values([
            {
              id: "owned",
              rootThreadId: threadId,
              threadId,
              seq: 1,
              cause: "result",
              summary: "owned",
              coveredInputIds: "[]",
              createdAt,
            },
            {
              id: "other",
              rootThreadId: live.id,
              threadId,
              seq: 1,
              cause: "result",
              summary: "keep",
              coveredInputIds: "[]",
              createdAt,
            },
          ])
          .run();

        db.insert(projectAttachmentBackfills)
          .values({
            projectId,
            phase: "done",
            threadCursor: "",
            inputCursor: 0,
            inputId: "",
            inputSequence: 0,
            attemptedAt: 1,
          })
          .onConflictDoUpdate({
            target: projectAttachmentBackfills.projectId,
            set: { phase: "done" },
          })
          .run();
        db.insert(projectAttachments)
          .values(
            ["shared", "orphan"].map((id) => ({
              id,
              projectId,
              storedPath: id,
              originalName: id,
              sizeBytes: 1,
              createdAt,
              readyAt: 1,
            })),
          )
          .run();
        db.insert(projectAttachmentThreads)
          .values([
            { attachmentId: "shared", threadId },
            { attachmentId: "orphan", threadId },
            { attachmentId: "shared", threadId: live.id },
          ])
          .run();

        const response = await h.app.request("/api/v1/threads/" + threadId, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            childThreadsConfirmed: true,
            ...(mode === "expiry" ? { archivedBefore: Date.now() } : {}),
          }),
        });

        expect(response.status).toBe(200);
        await sleep(25);
        await runThreadLifecycleSweep(h.deps);
        const remaining = db.select().from(threadComments).all().length;
        expect(remaining).toBeGreaterThan(0);
        expect(remaining).toBeLessThan(103);
        expect(claimProjectAttachments(db, projectId, Date.now())).toEqual([]);

        await runThreadLifecycleSweep(h.deps);
        expect(getThread(db, threadId)).toMatchObject({
          deletedAt: expect.any(Number),
          storageDeletedAt: null,
          title: null,
          titleFallback: null,
          startupContext: null,
        });

        for (const table of [
          "thread_comments",
          "thread_plugin_metadata",
          "thread_tabs",
          "thread_questions",
          "queued_thread_messages",
          "prompt_history_entries",
          "project_attachment_threads",
        ]) {
          expect(
            db.$client
              .prepare("SELECT count(*) FROM " + table + " WHERE thread_id = ?")
              .pluck()
              .get(threadId),
            table,
          ).toBe(0);
        }

        expect(db.select().from(threadWaitResults).all()).toMatchObject([
          { threadId: live.id, text: "keep" },
        ]);
        expect(db.select().from(threadMoves).all()).toEqual([]);
        expect(db.select().from(threadReceipts).all()).toMatchObject([
          { rootThreadId: live.id, summary: "keep" },
        ]);
        expect(
          claimProjectAttachments(db, projectId, Date.now()).map(
            (row) => row.id,
          ),
        ).toEqual(["orphan"]);

        seedSession(h.deps, host.id);
        await runThreadLifecycleSweep(h.deps);

        const command = await waitForQueuedCommand(
          h,
          ({ command }) =>
            command.type === "thread.storage.delete" &&
            command.threadId === threadId,
        );

        await reportQueuedCommandSuccess(h, command, {
          providerCheckpointId: null,
        });
        expect(getThread(db, threadId)).toBeNull();
        expect(getThread(db, live.id)?.title).toBe(live.title);
        expect(db.select().from(projectAttachmentThreads).all()).toEqual([
          { attachmentId: "shared", threadId: live.id },
        ]);
        expect(db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual(
          [],
        );
      });
    },
  );

  it("recovers a cache-only deletion after the marking transaction and rejects stale cache writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "omnyo-deleted-cache-"));

    const h = await createTestAppHarness({
      databaseSource: join(directory, "app.db"),
    });

    try {
      const { thread } = seedOffline(h, "host_cache_offline");
      await ensureHistoryCache(h.db);
      const sourceIdentity = historySourceIdentity(h.db.$client.name);
      const state = getThreadHistoryState(h.db, thread.id);

      const write = () =>
        persistHistoryCache(h.db, {
          threadId: thread.id,
          historyEpoch: state.epoch,
          rewriteEpoch: state.rewriteEpoch,
          records: [
            {
              key: thread.id,
              threadId: thread.id,
              sourceIdentity,
              rewriteEpoch: state.rewriteEpoch,
              kind: "page",
              body: "{}",
              createdAt: Date.now(),
              expiresAt: null,
              sequence: 0,
            },
          ],
        });

      await write();

      const cache = openHistoryCache(historyCachePath(h.db.$client.name), {
        readonly: true,
      });

      try {
        expect(cache.storageUsage().records).toBe(1);
        markThreadDeleted(h.db, h.hub, { threadId: thread.id });
        await runThreadLifecycleSweep(h.deps);
        await sleep(25);
        await runThreadLifecycleSweep(h.deps);
        expect(cache.storageUsage().records).toBe(0);
        await write();
        expect(cache.storageUsage().records).toBe(0);
        expect(getThread(h.db, thread.id)?.storageDeletedAt).toBeNull();
      } finally {
        cache.close();
      }
    } finally {
      await closeHistoryCacheWriter(h.db);
      await h.cleanup();
      h.db.$client.close();
      await rm(directory, { recursive: true });
    }
  }, 60_000);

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

      const ftsRows = () =>
        harness.db.$client
          .prepare(
            "SELECT count(*) FROM thread_search_segments_fts WHERE thread_search_segments_fts MATCH 'marker'",
          )
          .pluck()
          .get();

      expect(ftsRows()).toBe(120);

      const retained = harness.db.$client
        .prepare(
          "INSERT INTO retained_event_outputs (event_id, output_path, value, expires_at) SELECT id, 'result', 'offline marker', ? FROM events WHERE thread_id = ? AND type = 'client/turn/requested'",
        )
        .run(Date.now() + 10_000, thread.id);

      expect(retained.changes).toBe(1);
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
      expect(ftsRows()).toBe(0);
      expect(
        harness.db.$client
          .prepare(
            "SELECT value FROM retained_event_outputs WHERE value = 'offline marker'",
          )
          .all(),
      ).toEqual([]);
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
