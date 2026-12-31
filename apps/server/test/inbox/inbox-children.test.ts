import {
  listQueuedThreadMessages,
  threadWaitConditions,
  threadWaitResults,
  threadWaits,
} from "@omnyo/db";
import {
  INBOX_CALLER_THREAD_HEADER,
  chatRequestResponseSchema,
  turnScope,
} from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { withTestHarness } from "../helpers/test-app.js";
import { getTurnMark } from "../../src/services/inbox/chat-requests.js";
import { queueChildThreadTurnNotificationBestEffort } from "../../src/services/threads/child-thread-notifications.js";
import {
  settleInFlightTurnRequest,
  trackInFlightTurnRequest,
} from "../../src/internal/turn-completed-events.js";
import {
  enableWaits,
  finishJob,
  seedJob,
  yieldFor,
} from "./explicit-driver.js";
import {
  agentRequest,
  entryOf,
  snapshot,
  endTurn,
  ownerSend,
  pendingSubmitCount,
  postDaemonEvents,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
  type InboxWorld,
} from "./inbox-driver.js";

async function settle(world: InboxWorld, threadId: string): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await runQueuedMessageDispatch(world.harness.deps, {
    kind: "thread-ready",
    threadId,
  });
  await new Promise((resolve) => setImmediate(resolve));
}

describe("a waited-on sub-chat reports through its condition", () => {
  it("stores the sub-chat's completion as the result and resumes the parent once, with no child notice", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-child-result");
      const parent = seedChat(world);
      const child = seedChat(world, { parentThreadId: parent.id });
      await ownerSend(world, parent.id, "Delegate the audit and wait for it");
      const parentTurn = await startSubmittedTurn(world, parent.id);

      const told = await world.harness.app.request(
        `/api/v1/threads/${child.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: parent.id,
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Audit the schema", mentions: [] }],
            mode: "auto",
            senderThreadId: parent.id,
          }),
        },
      );

      expect(told.status).toBe(200);
      const childTurn = await startSubmittedTurn(world, child.id);

      const registered = await agentRequest(
        world,
        parent.id,
        `/threads/${parent.id}/waits`,
        {
          key: "audit",
          for: "the schema audit",
          chats: [child.id],
        },
      );

      expect(registered.status).toBe(200);
      await endTurn(world, parentTurn, "completed");
      expect(pendingSubmitCount(world, parent.id)).toBe(0);

      const current = await snapshot(world);
      expect(entryOf(current, parent.id)).toMatchObject({
        state: "working",
        view: "running",
        running: { agents: [{ threadId: child.id }] },
      });
      expect(entryOf(current, child.id)).toBeNull();

      await endTurn(world, childTurn, "completed");
      await settle(world, parent.id);

      const wait = harness.db
        .select()
        .from(threadWaits)
        .where(eq(threadWaits.threadId, parent.id))
        .get();

      expect(wait?.status).toBe("dispatched");
      expect(
        harness.db
          .select()
          .from(threadWaitConditions)
          .where(eq(threadWaitConditions.waitId, wait?.id ?? ""))
          .get(),
      ).toMatchObject({
        state: "met",
        result: "Finished without a closing message.",
      });
      expect(pendingSubmitCount(world, parent.id)).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 2_300));
      await settle(world, parent.id);
      expect(pendingSubmitCount(world, parent.id)).toBe(1);
      expect(
        listQueuedThreadMessages(harness.db, parent.id).filter((row) =>
          String(row.systemNotice ?? "").includes("child-"),
        ),
      ).toEqual([]);
    });
  });
});

describe("explicit child request settlement", () => {
  it.each(["submitted", "provider", "deferred"] as const)(
    "keeps the same child request over two yields and settles the parent once after %s continuation",
    async (mode) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, "host-child-yields");
        enableWaits(world);
        const parent = seedChat(world);
        const child = seedChat(world, { parentThreadId: parent.id });
        await ownerSend(world, parent.id, "Delegate the two checks");
        const parentTurn = await startSubmittedTurn(world, parent.id);

        const sent = await agentRequest(
          world,
          parent.id,
          `/threads/${parent.id}/chat-requests`,
          {
            action: "request",
            sourceThreadId: child.id,
            text: "Run both checks",
          },
        );

        expect(sent.status).toBe(200);
        const response = chatRequestResponseSchema.parse(await sent.json());

        if (response.kind !== "requested")
          throw new Error("Missing child request");
        const { handle } = response;
        const first = await startSubmittedTurn(world, child.id);

        const results = () =>
          harness.db
            .select()
            .from(threadWaitResults)
            .where(eq(threadWaitResults.threadId, parent.id))
            .all();

        const requestId = results()[0]?.producerRequestId;
        expect(requestId).toBeTruthy();

        const replay = (turnId: string) =>
          queueChildThreadTurnNotificationBestEffort(harness.deps, {
            childThread: child,
            parentThreadId: parent.id,
            turnStatus: "completed",
            turnId,
          });

        const suspension = await yieldFor(world, parentTurn, [handle]);

        if (suspension.kind !== "yielding")
          throw new Error("Missing parent suspension");

        const stale = await agentRequest(
          world,
          parent.id,
          `/threads/${parent.id}/attention`,
          {
            action: "clear",
            id: suspension.waitId,
          },
        );

        expect(stale.status).toBe(409);

        const stillWaiting = async (turnId: string) => {
          await replay(turnId);
          await settle(world, parent.id);
          expect(results()).toMatchObject([
            {
              producerRequestId: requestId,
              correlationId: handle.id,
              outcome: null,
            },
          ]);
          expect(pendingSubmitCount(world, parent.id)).toBe(0);
          expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
        };

        const nested = {
          threadId: child.id,
          providerThreadId: world.providerThreadIds.get(child.id) ?? "",
          scope: turnScope("nested-turn"),
        };

        await postDaemonEvents(world, [
          {
            threadId: child.id,
            event: {
              ...nested,
              type: "turn/started",
              parentToolCallId: "nested-call",
            },
          },
          {
            threadId: child.id,
            event: { ...nested, type: "turn/completed", status: "completed" },
          },
        ]);
        await stillWaiting(first.turnId);

        const job = seedJob(world, child.id);

        const continuation = {
          threadId: child.id,
          turnId: "child-goal-continuation",
        };

        const startContinuation = () =>
          postDaemonEvents(world, [
            {
              threadId: child.id,
              event: {
                type: "turn/started",
                threadId: child.id,
                providerThreadId: world.providerThreadIds.get(child.id)!,
                scope: turnScope(continuation.turnId),
              },
            },
          ]);

        trackInFlightTurnRequest(child.id);

        try {
          expect(
            await yieldFor(world, first, [{ kind: "terminal", id: job.id }]),
          ).toMatchObject({ kind: "yielding" });
          expect(
            getTurnMark(harness.db, child.id, first.turnId)?.endedAt,
          ).toBeNull();
          await stillWaiting(first.turnId);

          if (mode === "deferred") await startContinuation();
        } finally {
          await settleInFlightTurnRequest(harness.deps, child.id);
        }

        expect(
          getTurnMark(harness.db, child.id, first.turnId)?.endedOutcome,
        ).toBe("yielded");
        await stillWaiting(first.turnId);

        if (mode === "provider") await startContinuation();

        await finishJob(world, job);

        const second =
          mode === "submitted"
            ? await startSubmittedTurn(world, child.id)
            : continuation;

        expect(results()[0]?.producerTurnId).toBe(second.turnId);
        await stillWaiting(first.turnId);

        const next = seedJob(world, child.id);
        expect(
          await yieldFor(world, second, [{ kind: "terminal", id: next.id }]),
        ).toMatchObject({ kind: "yielding" });
        await stillWaiting(second.turnId);
        await finishJob(world, next);
        const last = await startSubmittedTurn(world, child.id);
        expect(results()[0]?.producerTurnId).toBe(last.turnId);

        await postDaemonEvents(world, [
          {
            threadId: child.id,
            event: {
              type: "item/completed",
              threadId: child.id,
              providerThreadId: world.providerThreadIds.get(child.id) ?? "",
              scope: turnScope(last.turnId),
              item: {
                type: "agentMessage",
                id: "child-result",
                text: "Both checks passed.",
              },
            },
          },
        ]);
        await endTurn(world, last, "completed");
        await replay(first.turnId);
        await replay(second.turnId);
        await replay(last.turnId);
        await settle(world, parent.id);
        expect(
          getTurnMark(harness.db, child.id, second.turnId)?.endedOutcome,
        ).toBe("yielded");
        expect(results()).toMatchObject([
          {
            correlationId: handle.id,
            producerRequestId: requestId,
            producerTurnId: last.turnId,
            outcome: "succeeded",
            text: "Both checks passed.",
          },
        ]);
        expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
        expect(pendingSubmitCount(world, parent.id)).toBe(1);

        const resume = await startSubmittedTurn(world, parent.id);
        await replay(last.turnId);
        await endTurn(world, resume, "completed");
        await settle(world, parent.id);
        expect(results()).toHaveLength(1);
        expect(listQueuedThreadMessages(harness.db, parent.id)).toEqual([]);
        expect(pendingSubmitCount(world, parent.id)).toBe(0);
      });
    },
    30_000,
  );

  it("keeps unrelated child completions separate and suppresses a duplicate notice after an explicit reply", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-child-correlation");
      enableWaits(world);
      const parent = seedChat(world);
      const child = seedChat(world, { parentThreadId: parent.id });

      const sent = await agentRequest(
        world,
        parent.id,
        `/threads/${parent.id}/chat-requests`,
        {
          action: "request",
          sourceThreadId: child.id,
          text: "Inspect the schema",
        },
      );

      const result = chatRequestResponseSchema.parse(await sent.json());

      if (result.kind !== "requested") throw new Error("Missing child request");

      const turn = await startSubmittedTurn(world, child.id);

      const rows = () =>
        harness.db
          .select()
          .from(threadWaitResults)
          .where(eq(threadWaitResults.threadId, parent.id))
          .all();

      const other = seedChat(world, { parentThreadId: seedChat(world).id });
      await ownerSend(world, other.id, "Independent request");
      await endTurn(
        world,
        await startSubmittedTurn(world, other.id),
        "completed",
      );
      expect(rows()).toMatchObject([{ outcome: null }]);

      const reply = await agentRequest(
        world,
        child.id,
        `/threads/${child.id}/chat-requests`,
        {
          action: "reply",
          threadId: parent.id,
          handle: result.handle,
          outcome: "failed",
          summary: "Schema unavailable",
        },
      );

      expect(reply.status).toBe(200);
      await endTurn(world, turn, "completed");
      await settle(world, parent.id);
      expect(rows()).toMatchObject([
        { outcome: "failed", text: "Schema unavailable" },
      ]);
      expect(listQueuedThreadMessages(harness.db, parent.id)).toHaveLength(0);
      expect(pendingSubmitCount(world, parent.id)).toBe(0);
    });
  });
});
