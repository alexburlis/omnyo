import { describe, expect, it, vi } from "vitest";
import {
  archiveThread,
  createProject,
  createThread,
  getThread,
  listThreadCallbacks,
  noopNotifier,
  threadWaitConditions,
  threadWaits,
  unarchiveThread,
  upsertHost,
} from "../../src/index.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";

describe("archive callback waits", () => {
  it("cancels waits for the archived family without stopping sources or reviving waits on unarchive", () => {
    const db = createMigratedConnection();
    const host = upsertHost(db, noopNotifier, { name: "archive-waits" });

    const { project } = createProject(db, noopNotifier, {
      name: "archive-waits",
      source: {
        type: "local_path",
        hostId: host.id,
        path: "/tmp/archive-waits",
      },
    });

    const create = (lifecycleOwnerThreadId?: string) =>
      createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status: "idle",
        ...(lifecycleOwnerThreadId === undefined
          ? {}
          : { lifecycleOwnerThreadId }),
      });

    const consumer = create();
    const child = create(consumer.id);

    const source = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "active",
    });

    const unrelated = create();

    try {
      const now = Date.now();

      for (const thread of [consumer, child, unrelated]) {
        const waitId = `callback-${thread.id}`;
        db.insert(threadWaits)
          .values({
            id: waitId,
            threadId: thread.id,
            key: `callback:${source.id}`,
            generation: 1,
            kind: "chat",
            status: "live",
            readiness: "all",
            createdBy: "agent",
            automationId: null,
            ownerAccepted: false,
            forText: "Receive result",
            resumeText: null,
            marker: `marker-${thread.id}`,
            deadline: now + 60_000,
            chainStartAt: now,
            nextCheckAt: null,
            checkIntervalMs: null,
            checkCount: 0,
            reminderAt: null,
            reminderReceiptId: null,
            questionId: null,
            questionRevision: null,
            coversReceiptIds: "[]",
            proposalKind: null,
            proposalReceiptId: null,
            afterWaitId: null,
            dispatchKey: null,
            dispatchQueuedMessageId: null,
            dispatchRequestId: null,
            closedReason: null,
            createdAt: now,
            updatedAt: now,
            closedAt: null,
          })
          .run();
        db.insert(threadWaitConditions)
          .values({
            waitId,
            conditionKey: `chat:${source.id}`,
            kind: "chat",
            target: source.id,
            label: "Source",
            state: "pending",
            afterSeq: 0,
            result: null,
            metAt: null,
            stallWokenAt: null,
            stallReceiptId: null,
          })
          .run();
      }

      expect(listThreadCallbacks(db)).toHaveLength(3);
      const notifyThread = vi.fn<typeof noopNotifier.notifyThread>();
      archiveThread(db, { ...noopNotifier, notifyThread }, consumer.id);

      for (const threadId of [consumer.id, child.id]) {
        expect(notifyThread).toHaveBeenCalledWith(
          threadId,
          expect.arrayContaining(["archived-changed", "interactions-changed"]),
          { kind: "resource", resourceKind: "thread", resourceId: threadId },
          expect.objectContaining({ projectId: project.id }),
        );
      }

      expect(listThreadCallbacks(db).map((row) => row.threadId)).toEqual([
        unrelated.id,
      ]);

      for (const threadId of [consumer.id, child.id]) {
        expect(getThread(db, threadId)?.archivedAt).not.toBeNull();
      }

      expect(getThread(db, source.id)?.archivedAt).toBeNull();
      expect(getThread(db, source.id)?.status).toBe("active");
      unarchiveThread(db, noopNotifier, consumer.id);
      unarchiveThread(db, noopNotifier, child.id);
      expect(listThreadCallbacks(db).map((row) => row.threadId)).toEqual([
        unrelated.id,
      ]);
    } finally {
      db.$client.close();
    }
  });
});
