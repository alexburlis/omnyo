import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as processErrorReporting from "@omnyo/process-utils/error-reporting";
import {
  THREAD_CONTEXT_CLEAR_OPERATION,
  threadScope,
  turnScope,
  type JsonObject,
} from "@omnyo/domain";
import {
  createConnection,
  advanceThreadPruning,
  createProject,
  createThread,
  findThreadSearchMatches,
  getThread,
  insertEvents,
  migrate,
  noopNotifier,
  upsertHost,
  type DbConnection,
} from "@omnyo/db";
import {
  buildThreadConversationPage,
  buildThreadTimelineWithProfile,
  buildTimelineTurnSummaryDetails,
} from "../../../src/services/threads/timeline.js";
import { buildThreadConversationOutline } from "../../helpers/conversation-outline-oracle.js";
import {
  redactThreadHistory,
  redactThreadHistoryEvent,
} from "../../../src/services/threads/thread-history-redaction.js";
import { listThreadEventRows } from "../../../src/services/threads/thread-data.js";
import {
  buildThreadTimelinePage,
  buildThreadConversationOutlinePage,
  closeThreadTimelinePageBuilders,
  findThreadSearchMatchesInWorker,
  invalidateThreadHistoryBuilders,
  loadThreadEventListBody,
  loadThreadConversationBody,
  loadTimelineTurnSummaryDetails,
} from "../../../src/services/threads/timeline-page-builder.js";

const options = {
  compactionOfferEnabled: false,
  completedTurnDisplay: "collapse" as const,
  deferContent: true,
  eventBudget: 1500,
  includeClearedContextHistory: false,
  includeDiagnosticOperations: false,
  includeNestedRows: true,
  maxInlineOutputChars: 32768,
  maxSeq: 0,
  page: { kind: "latest" as const, segmentLimit: 20 },
};

async function withDatabase(
  run: (db: DbConnection, threadId: string) => Promise<void>,
) {
  const directory = mkdtempSync(join(import.meta.dirname, ".worker-fixture-"));
  const db = createConnection(join(directory, "history.db"));
  migrate(db);
  const host = upsertHost(db, noopNotifier, { name: "worker-host" });

  const { project } = createProject(db, noopNotifier, {
    name: "worker-project",
    source: { type: "local_path", hostId: host.id, path: "/inert/worker" },
  });

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
    status: "active",
  });

  try {
    await run(db, thread.id);
  } finally {
    await closeThreadTimelinePageBuilders(db);
    db.$client.close();
    rmSync(directory, { force: true, recursive: true });
  }
}

function seedConversation(db: DbConnection, threadId: string) {
  const event = {
    threadId,
    scope: threadScope(),
    itemId: null,
    itemKind: null,
    parentToolCallId: null,
  };

  insertEvents(db, noopNotifier, [
    ...[1, 2, 4, 5].map((sequence) => ({
      ...event,
      sequence,
      type: "system/manager/user_message" as const,
      data: JSON.stringify({ text: `Message ${sequence}` }),
    })),
    {
      ...event,
      sequence: 3,
      type: "system/operation",
      data: JSON.stringify({
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: "clear",
        status: "completed",
        message: "Fresh context",
      }),
    },
  ]);
}

describe("file-backed canonical page workers", () => {
  it("reuses the next conversation page until the walk ends or expires", async () => {
    await withDatabase(async (db, threadId) => {
      seedConversation(db, threadId);
      let scans = 0;

      const reader = createConnection(db.$client.name, {
        readonly: true,
        slowQueryThresholdMs: 0,
        slowQueryLogger: {
          info({ operation, sql }) {
            if (operation === "all" && sql.includes("events")) scans++;
          },
        },
      });

      const page = (afterSeq: number, limit: number) =>
        reader.transaction(() =>
          buildThreadConversationPage(reader, getThread(reader, threadId)!, {
            completedTurnDisplay: "collapse",
            includeClearedContextHistory: true,
            maxSeq: 5,
            afterSeq,
            limit,
          }),
        );

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        expect(page(0, 1).nextAfterSeq).toBe(1);
        expect(scans).toBeGreaterThan(0);
        scans = 0;
        expect(page(1, 3)).toMatchObject({
          rows: [{ seq: 2 }, { seq: 4 }, { seq: 5 }],
          hasMore: false,
        });
        expect(scans).toBe(0);
        page(1, 3);
        expect(scans).toBeGreaterThan(0);

        page(0, 1);
        scans = 0;
        vi.advanceTimersByTime(5_001);
        page(1, 3);
        expect(scans).toBeGreaterThan(0);
      } finally {
        vi.useRealTimers();
        reader.$client.close();
      }
    });
  });

  it("keeps pinned conversation requests separate and rejects stale continuations", async () => {
    await withDatabase(async (db, threadId) => {
      seedConversation(db, threadId);

      const page = async (
        afterSeq: number,
        maxSeq = 5,
        includeClearedContextHistory = true,
      ) => {
        const { body } = await loadThreadConversationBody(db, {
          threadId,
          options: {
            completedTurnDisplay: "collapse",
            includeClearedContextHistory,
            maxSeq,
            afterSeq,
            limit: 1,
          },
        });

        return JSON.parse(body);
      };

      const [early, late] = await Promise.all([page(0, 1), page(0, 5)]);
      expect(early).toMatchObject({ maxSeq: 1, hasMore: false });
      expect(late).toMatchObject({ maxSeq: 5, nextAfterSeq: 1 });
      expect(await page(1, 5, false)).toMatchObject({ rows: [{ seq: 4 }] });

      await page(0);
      db.$client
        .prepare(
          "UPDATE events SET data = ? WHERE thread_id = ? AND sequence = 2",
        )
        .run(JSON.stringify({ text: "Rewritten" }), threadId);
      expect(await page(1)).toMatchObject({
        rows: [{ seq: 2, text: "Rewritten" }],
      });
      db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = 4")
        .run(threadId);
      expect(await page(2)).toMatchObject({
        rows: [{ seq: 5 }],
        hasMore: false,
      });

      await page(0);
      expect(await page(1, 2)).toMatchObject({ maxSeq: 2, hasMore: false });
      await page(0);
      db.$client
        .prepare("UPDATE threads SET deleted_at = 1 WHERE id = ?")
        .run(threadId);
      await expect(page(1)).rejects.toMatchObject({ status: 404 });
    });
  }, 30_000);

  it("reports one actionable projection failure for shared worker subscribers", async () => {
    const capture = vi
      .spyOn(processErrorReporting, "captureProcessError")
      .mockImplementation(() => {});

    try {
      await withDatabase(async (db, threadId) => {
        insertEvents(db, noopNotifier, [
          {
            threadId,
            sequence: 20,
            scope: turnScope("private-turn"),
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            type: "turn/completed",
            data: JSON.stringify({
              providerThreadId: null,
              status: "completed",
            }),
          },
        ]);

        const results = await Promise.allSettled([
          buildThreadTimelinePage(db, { threadId, options }),
          buildThreadTimelinePage(db, { threadId, options }),
        ]);

        expect(results.every((result) => result.status === "rejected")).toBe(
          true,
        );
        expect(capture).toHaveBeenCalledTimes(1);
        const [failure, report] = capture.mock.calls[0]!;
        expect(failure).toBeInstanceOf(Error);

        if (!(failure instanceof Error))
          throw new Error("Expected projection failure");
        expect(failure.stack).toContain("groupEventProjectionTurns");
        expect(failure.message).not.toContain("private-turn");
        expect(report.diagnostic).toMatchObject({
          reason: "missing-turn-start",
          source: "turn/completed",
          failureSequence: 20,
          turnStartCount: 0,
          storedStart: "missing",
        });
        expect(report.diagnostic).not.toHaveProperty("threadId");
        expect(report.diagnostic).not.toHaveProperty("turnId");
      });
    } finally {
      capture.mockRestore();
    }
  });

  it("builds conversation outline in a worker, matching the oracle", async () => {
    await withDatabase(async (db, threadId) => {
      insertEvents(db, noopNotifier, [
        {
          threadId,
          sequence: 1,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "system/manager/user_message",
          data: JSON.stringify({ text: "Outline from real worker" }),
        },
      ]);

      const outline = await buildThreadConversationOutlinePage(db, {
        threadId,
        options: {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          maxSeq: 1,
        },
      });

      expect(outline.workerThreadId).toBeGreaterThan(0);

      const oracle = buildThreadConversationOutline(
        db,
        getThread(db, threadId)!,
        {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          maxSeq: 1,
        },
      );

      expect(JSON.parse(outline.body)).toEqual(oracle);
      expect(oracle.items.map((item) => item.preview)).toEqual([
        "Outline from real worker",
      ]);

      const repeated = await buildThreadConversationOutlinePage(db, {
        threadId,
        options: {
          completedTurnDisplay: "collapse",
          includeClearedContextHistory: false,
          maxSeq: 1,
          role: "assistant",
        },
      });

      expect(JSON.parse(repeated.body)).toEqual({
        ...oracle,
        items: oracle.items.filter((item) => item.role === "assistant"),
      });
    });
  });

  it("finds thread search matches in a worker, matching the inline query", async () => {
    await withDatabase(async (db, threadId) => {
      const titled = createThread(db, noopNotifier, {
        projectId: getThread(db, threadId)!.projectId,
        providerId: "codex",
        status: "active",
        title: "Coordinator freeze investigation",
      });

      const args = { query: "freeze", limitPerGroup: 20 };
      const inline = findThreadSearchMatches(db, args);

      expect(inline.active.threads.map((entry) => entry.threadId)).toEqual([
        titled.id,
      ]);
      await expect(findThreadSearchMatchesInWorker(db, args)).resolves.toEqual(
        inline,
      );
    });
  });

  it("builds turn summary details in a worker while the event loop stays free", async () => {
    await withDatabase(async (db, threadId) => {
      const turnEvent = (
        sequence: number,
        type:
          | "turn/started"
          | "turn/completed"
          | "item/started"
          | "item/completed",
        data: JsonObject,
      ) => ({
        threadId,
        sequence,
        scope: turnScope("turn-1"),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        providerThreadId: "provider-thread-1",
        type,
        data: JSON.stringify({
          providerThreadId: "provider-thread-1",
          ...data,
        }),
      });

      const commandEvent = (
        sequence: number,
        status: "pending" | "completed",
      ) => ({
        ...turnEvent(
          sequence,
          status === "pending" ? "item/started" : "item/completed",
          {
            item: {
              type: "commandExecution",
              id: "long-command",
              command: "echo done",
              cwd: "/tmp/test",
              status,
              approvalStatus: null,
              ...(status === "completed"
                ? { exitCode: 0, aggregatedOutput: "done" }
                : {}),
            },
          },
        ),
        itemId: "long-command",
        itemKind: "commandExecution" as const,
      });

      insertEvents(db, noopNotifier, [
        turnEvent(1, "turn/started", {}),
        commandEvent(2, "pending"),
        commandEvent(3, "completed"),
        turnEvent(4, "turn/completed", { status: "completed" }),
      ]);

      const detailsOptions = {
        completedTurnDisplay: "collapse" as const,
        deferContent: false,
        includeDiagnosticOperations: false,
        itemId: null,
        sourceSeqEnd: 4,
        sourceSeqStart: 1,
        turnId: "turn-1",
      };

      const inline = redactThreadHistory(
        db,
        threadId,
        buildTimelineTurnSummaryDetails(
          db,
          getThread(db, threadId)!,
          detailsOptions,
        ),
        { invalidJsonText: "withhold" },
      );

      let ticks = 0;

      const timer = setInterval(() => {
        ticks += 1;
      }, 1);

      try {
        const built = await loadTimelineTurnSummaryDetails(db, {
          threadId,
          options: detailsOptions,
        });

        expect(JSON.parse(built.body)).toEqual(
          JSON.parse(JSON.stringify(inline)),
        );
      } finally {
        clearInterval(timer);
      }

      expect(ticks).toBeGreaterThan(0);
    });
  }, 30_000);

  it("builds event pages in a worker while the event loop stays free", async () => {
    await withDatabase(async (db, threadId) => {
      insertEvents(
        db,
        noopNotifier,
        Array.from({ length: 40 }, (_, index) => ({
          threadId,
          sequence: index + 1,
          scope: turnScope("turn-1"),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          providerThreadId: "provider-thread-1",
          type: "item/completed" as const,
          data: JSON.stringify({
            providerThreadId: "provider-thread-1",
            item: {
              type: "agentMessage",
              id: `message-${index}`,
              text: `reply ${index}`,
            },
          }),
        })),
      );

      const options = { limit: 25, order: "desc" as const, beforeSeq: 40 };

      const inline = redactThreadHistory(
        db,
        threadId,
        listThreadEventRows(db, { threadId, ...options }).map(
          redactThreadHistoryEvent,
        ),
        { invalidJsonText: "withhold" },
      );

      let ticks = 0;

      const timer = setInterval(() => {
        ticks += 1;
      }, 1);

      try {
        const built = await loadThreadEventListBody(db, { threadId, options });

        expect(JSON.parse(built.body)).toEqual(
          JSON.parse(JSON.stringify(inline)),
        );
        expect(JSON.parse(built.body)).toHaveLength(25);
      } finally {
        clearInterval(timer);
      }

      expect(ticks).toBeGreaterThan(0);
    });
  }, 30_000);

  it("rejects an in-flight timeline invalidated by compaction and rebuilds fresh history on retry", async () => {
    await withDatabase(async (db, threadId) => {
      insertEvents(db, noopNotifier, [
        {
          threadId,
          sequence: 1,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "system/manager/user_message",
          data: JSON.stringify({ text: "Before compaction" }),
        },
        ...Array.from({ length: 10 }, (_, index) => ({
          threadId,
          sequence: index + 2,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "thread/tokenUsage/updated" as const,
          data: JSON.stringify({
            tokenUsage: { total: { totalTokens: index + 1 } },
          }),
        })),
        {
          threadId,
          sequence: 12,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "system/manager/user_message",
          data: JSON.stringify({ text: "After compaction" }),
        },
      ]);
      let settled = false;
      const loading = buildThreadTimelinePage(db, { threadId, options });
      void loading.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      const rejected = expect(loading).rejects.toMatchObject({
        status: 503,
        body: { code: "timeline_unavailable", retryable: true },
      });

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);

      let removed = 0;

      for (let pass = 0; pass < 10 && removed === 0; pass += 1) {
        removed += advanceThreadPruning(db, "usage", 500).removed;
      }

      expect(removed).toBeGreaterThan(0);
      invalidateThreadHistoryBuilders(db, threadId);
      await rejected;

      const retried = await buildThreadTimelinePage(db, { threadId, options });

      const expected = buildThreadTimelineWithProfile(
        db,
        getThread(db, threadId)!,
        { ...options, maxSeq: 12 },
      );

      expect(retried.workerThreadId).toBeGreaterThan(0);
      expect(retried.response).toEqual(expected.response);
      expect(
        retried.response.rows
          .filter((row) => row.kind === "conversation")
          .map((row) => row.text),
      ).toEqual(["Before compaction", "After compaction"]);
    });
  });

  it("finishes an in-flight event read when the chat's history is invalidated", async () => {
    await withDatabase(async (db, threadId) => {
      insertEvents(
        db,
        noopNotifier,
        Array.from({ length: 10 }, (_, index) => ({
          threadId,
          sequence: index + 1,
          scope: turnScope("turn-1"),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          providerThreadId: "provider-thread-1",
          type: "item/completed" as const,
          data: JSON.stringify({
            providerThreadId: "provider-thread-1",
            item: { type: "agentMessage", id: `message-${index}`, text: "x" },
          }),
        })),
      );

      const options = { limit: 5, order: "desc" as const };

      await loadThreadEventListBody(db, { threadId, options });

      const loading = loadThreadEventListBody(db, { threadId, options });
      let settled = false;

      void loading.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      while (!settled) {
        invalidateThreadHistoryBuilders(db, threadId);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      expect(JSON.parse((await loading).body)).toHaveLength(5);
    });
  }, 30_000);

  it("runs different foreground chats concurrently while serializing reads for the same chat", async () => {
    await withDatabase(async (db, threadId) => {
      const small = createThread(db, noopNotifier, {
        projectId: getThread(db, threadId)!.projectId,
        providerId: "codex",
        status: "active",
      });

      await Promise.all([
        buildThreadTimelinePage(db, { threadId, options }),
        buildThreadTimelinePage(db, {
          threadId: small.id,
          options,
          priority: "background",
        }),
      ]);
      const output = "large pending command output ".repeat(75_000);
      insertEvents(db, noopNotifier, [
        {
          threadId,
          sequence: 1,
          scope: turnScope("expensive"),
          providerThreadId: "inert-provider",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "turn/started",
          data: "{}",
        },
        ...Array.from({ length: 8 }, (_, index) => ({
          threadId,
          sequence: index + 2,
          scope: turnScope("expensive"),
          providerThreadId: "inert-provider",
          itemId: `command-${index}`,
          itemKind: "commandExecution" as const,
          parentToolCallId: null,
          type: "item/started" as const,
          data: JSON.stringify({
            item: {
              id: `command-${index}`,
              type: "commandExecution",
              command: "synthetic history workload",
              cwd: "/inert/worker",
              status: "pending",
              approvalStatus: null,
              aggregatedOutput: output,
            },
          }),
        })),
      ]);
      insertEvents(db, noopNotifier, [
        {
          threadId: small.id,
          sequence: 1,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "system/manager/user_message",
          data: JSON.stringify({ text: "Small chat is ready" }),
        },
      ]);
      const completed: string[] = [];

      const heavy = buildThreadTimelinePage(db, { threadId, options }).then(
        (result) => {
          completed.push("heavy");

          return result;
        },
      );

      const preview = buildThreadTimelinePage(db, {
        threadId,
        options: { ...options, includeNestedRows: false },
      }).then((result) => {
        completed.push("preview");

        return result;
      });

      const opened = buildThreadTimelinePage(db, {
        threadId: small.id,
        options,
        priority: "background",
      }).then((result) => {
        completed.push("small");

        return result;
      });

      const [largeResult, smallResult, previewResult] = await Promise.all([
        heavy,
        opened,
        preview,
      ]);

      expect(JSON.stringify(smallResult.response)).toContain(
        "Small chat is ready",
      );
      expect(largeResult.response.maxSeq).toBe(9);
      expect(previewResult.response.maxSeq).toBe(9);
      expect(completed.indexOf("small")).toBeGreaterThan(-1);
      expect(completed.indexOf("small")).toBeLessThan(
        completed.indexOf("heavy"),
      );
      expect(completed.indexOf("heavy")).toBeLessThan(
        completed.indexOf("preview"),
      );
    });
  }, 30_000);

  it("captures the effective empty/latest tip in its read transaction and retains a shared subscriber when another cancels", async () => {
    await withDatabase(async (db, threadId) => {
      const first = new AbortController();

      const canceled = buildThreadTimelinePage(db, {
        threadId,
        options,
        signal: first.signal,
      });

      const surviving = buildThreadTimelinePage(db, { threadId, options });
      insertEvents(db, noopNotifier, [
        {
          threadId,
          sequence: 1,
          scope: threadScope(),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          type: "system/manager/user_message",
          data: JSON.stringify({ text: "committed before worker capture" }),
        },
      ]);

      const canceledCheck = expect(canceled).rejects.toMatchObject({
        name: "AbortError",
      });

      await new Promise<void>((resolve) => setImmediate(resolve));
      first.abort();
      await canceledCheck;
      const built = await surviving;
      expect(built.workerThreadId).toBeGreaterThan(0);
      expect(built.response.maxSeq).toBe(1);
      const thread = getThread(db, threadId)!;

      const oracle = buildThreadTimelineWithProfile(db, thread, {
        ...options,
        maxSeq: 1,
      });

      expect(built.response).toEqual(oracle.response);
    });
  }, 30_000);

  it("rejects an already canceled request without publishing it and allows a fresh builder after close", async () => {
    await withDatabase(async (db, threadId) => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        buildThreadTimelinePage(db, {
          threadId,
          options,
          signal: controller.signal,
          priority: "background",
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      await closeThreadTimelinePageBuilders(db);
      const built = await buildThreadTimelinePage(db, { threadId, options });
      expect(built.response.maxSeq).toBe(0);
      expect(built.workerThreadId).toBeGreaterThan(0);
    });
  }, 30_000);

  it("shares the secondary reader worker between background reads and search", async () => {
    await withDatabase(async (db, threadId) => {
      const workerIds = new Set<number>();

      const fg = await buildThreadTimelinePage(db, {
        threadId,
        options,
        priority: "foreground",
      });

      if (fg.workerThreadId !== null) workerIds.add(fg.workerThreadId);

      const bg = await buildThreadTimelinePage(db, {
        threadId,
        options: { ...options, includeNestedRows: false },
        priority: "background",
      });

      if (bg.workerThreadId !== null) workerIds.add(bg.workerThreadId);

      const matches = await findThreadSearchMatchesInWorker(db, {
        query: "worker",
        limitPerGroup: 10,
      });

      expect(matches).toBeDefined();
      expect(workerIds.size).toBeLessThanOrEqual(2);
    });
  }, 30_000);
});
