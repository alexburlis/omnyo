import {
  getLastStoredTurnRequestEvent,
  listQueuedThreadMessages,
  threads,
  threadTurnMarks,
  threadWaitResults,
  threadWaits,
} from "@omnyo/db";
import {
  INBOX_CALLER_THREAD_HEADER,
  chatRequestResponseSchema,
  type Thread,
  type ThreadAttentionSnapshot,
  type ThreadCallback,
} from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { withTestHarness } from "../helpers/test-app.js";
import { mayReadChatResult } from "../../src/services/inbox/chat-requests.js";
import { parseStoredTurnRequestEvent } from "../../src/services/threads/thread-events.js";
import { enableWaits } from "../inbox/explicit-driver.js";
import {
  acceptSteer,
  agentRequest,
  endTurn,
  ownerRequest,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
  type InboxWorld,
} from "../inbox/inbox-driver.js";

async function callbackWait(
  world: InboxWorld,
  waiter: Thread,
  source: Thread,
): Promise<Response> {
  return world.harness.app.request(`/api/v1/threads/${waiter.id}/attention`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INBOX_CALLER_THREAD_HEADER]: waiter.id,
    },
    body: JSON.stringify({
      action: "wait",
      sourceThreadId: source.id,
      reason: "the migration report",
    }),
  });
}

async function tell(
  world: InboxWorld,
  source: Thread,
  target: Thread,
  text: string,
): Promise<Response> {
  return world.harness.app.request(`/api/v1/threads/${target.id}/send`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INBOX_CALLER_THREAD_HEADER]: source.id,
    },
    body: JSON.stringify({
      input: [{ type: "text", text, mentions: [] }],
      mode: "auto",
      senderThreadId: source.id,
    }),
  });
}

function waitsOf(world: InboxWorld, thread: Thread) {
  return world.harness.db
    .select()
    .from(threadWaits)
    .where(eq(threadWaits.threadId, thread.id))
    .all();
}

async function attentionOf(
  world: InboxWorld,
  thread: Thread,
): Promise<ThreadAttentionSnapshot> {
  const response = await world.harness.app.request(
    `/api/v1/threads/${thread.id}/attention`,
  );

  expect(response.status).toBe(200);

  return (await response.json()) as ThreadAttentionSnapshot;
}

function recordAttentionChanges(world: InboxWorld, thread: Thread) {
  const seen: ThreadCallback[][] = [];
  world.harness.deps.hub.onThreadChanged((id, changes, metadata) => {
    if (id === thread.id && changes.includes("interactions-changed"))
      seen.push(metadata?.attentionItems?.callbacks ?? []);
  });

  return seen;
}

describe("omnyo callback wait as an alias of omnyo wait --chat", () => {
  it("registers a continuation, stores the source's marked reply, and resumes the waiter once", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-alias");
      const waiter = seedChat(world);
      const source = seedChat(world);
      await ownerSend(world, source.id, "Write the report");
      const sourceTurn = await startSubmittedTurn(world, source.id);
      await ownerSend(world, waiter.id, "Wait for the report");
      const waiterTurn = await startSubmittedTurn(world, waiter.id);

      const registered = await callbackWait(world, waiter, source);
      expect(registered.status).toBe(200);

      const { callbackMarker } = (await registered.json()) as {
        callbackMarker: string;
      };

      expect(callbackMarker).toMatch(/^\[omnyo wait [0-9a-f-]{36}\]$/);
      expect(waitsOf(world, waiter)).toHaveLength(1);
      await endTurn(world, waiterTurn, "completed");

      const delivered = await tell(
        world,
        source,
        waiter,
        `${callbackMarker} done: 12 tables`,
      );

      expect(await delivered.json()).toMatchObject({
        delivery: "stored",
        late: false,
      });
      await endTurn(world, sourceTurn, "completed");
      await new Promise((resolve) => setImmediate(resolve));
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: waiter.id,
      });

      expect(pendingSubmitCount(world, waiter.id)).toBe(1);
      expect(waitsOf(world, waiter)[0]?.status).toBe("dispatched");
      const resume = await startSubmittedTurn(world, waiter.id);
      expect(
        harness.db
          .select()
          .from(threadTurnMarks)
          .where(eq(threadTurnMarks.threadId, waiter.id))
          .all()
          .find((mark) => mark.turnId === resume.turnId)?.waitId,
      ).toBe(waitsOf(world, waiter)[0]?.id);
      await endTurn(world, resume, "completed");
      expect(waitsOf(world, waiter)[0]?.status).toBe("closed");
    });
  });

  it("still routes a reply carrying a wait's stored legacy bb marker", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-legacy-bb");
      const waiter = seedChat(world);
      const source = seedChat(world);
      await ownerSend(world, source.id, "Write the report");
      await startSubmittedTurn(world, source.id);
      await ownerSend(world, waiter.id, "Wait for the report");
      await startSubmittedTurn(world, waiter.id);
      expect((await callbackWait(world, waiter, source)).status).toBe(200);

      const marker = "[bb wait 0f0e5b9d-5a7e-4c22-9d1f-4d3a8e6b1c2a]";
      harness.db
        .update(threadWaits)
        .set({ marker })
        .where(eq(threadWaits.threadId, waiter.id))
        .run();

      const delivered = await tell(world, source, waiter, `${marker} done`);
      expect(await delivered.json()).toMatchObject({
        delivery: "stored",
        late: false,
      });
    });
  });

  it("rejects a wait that would form a cycle and a wait on a source with nothing to deliver", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-cycle");
      const first = seedChat(world);
      const second = seedChat(world);
      await ownerSend(world, first.id, "Work");
      const firstTurn = await startSubmittedTurn(world, first.id);
      await ownerSend(world, second.id, "Work");
      await startSubmittedTurn(world, second.id);

      expect((await callbackWait(world, first, second)).status).toBe(200);
      expect((await callbackWait(world, second, first)).status).toBe(400);
      await endTurn(world, firstTurn, "completed");

      const waiter = seedChat(world);
      const idleSource = seedChat(world);
      expect((await callbackWait(world, waiter, idleSource)).status).toBe(400);
    });
  });
});

describe("callback waits in the attention view", () => {
  it("lists an open callback wait under its wait id and clears it by that id", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-view");
      const waiter = seedChat(world);
      const source = seedChat(world);
      await ownerSend(world, source.id, "Write the report");
      await startSubmittedTurn(world, source.id);

      const registered = await callbackWait(world, waiter, source);

      const { callbackMarker } = (await registered.json()) as {
        callbackMarker: string;
      };

      const [wait] = waitsOf(world, waiter);

      const view = await attentionOf(world, waiter);
      expect(view.callbacks).toEqual([
        {
          id: wait?.id,
          threadId: waiter.id,
          sourceThreadId: source.id,
          sourceTitle: expect.any(String),
          reason: "the migration report",
          createdAt: wait?.createdAt,
          afterSeq: expect.any(Number),
          matchText: callbackMarker,
          sourceState: "working",
        },
      ]);

      const snapshot = await harness.app.request("/api/v1/thread-attention");
      expect(
        ((await snapshot.json()) as ThreadAttentionSnapshot).callbacks.map(
          (callback) => callback.id,
        ),
      ).toEqual([wait?.id]);

      const cleared = await harness.app.request(
        `/api/v1/threads/${waiter.id}/attention`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: waiter.id,
          },
          body: JSON.stringify({ action: "clear", id: wait?.id }),
        },
      );

      expect(await cleared.json()).toMatchObject({
        cleared: true,
        callbacks: [],
      });
      expect((await attentionOf(world, waiter)).callbacks).toEqual([]);
    });
  });

  it("tells the waiter once when its source stops working, and again when the wait ends", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-forward");
      const waiter = seedChat(world);
      const source = seedChat(world);
      await ownerSend(world, source.id, "Write the report");
      const sourceTurn = await startSubmittedTurn(world, source.id);
      await ownerSend(world, waiter.id, "Wait for the report");
      const waiterTurn = await startSubmittedTurn(world, waiter.id);
      const registered = await callbackWait(world, waiter, source);

      const { callbackMarker } = (await registered.json()) as {
        callbackMarker: string;
      };

      await endTurn(world, waiterTurn, "completed");
      const seen = recordAttentionChanges(world, waiter);

      await endTurn(world, sourceTurn, "completed");
      await new Promise((resolve) => setImmediate(resolve));

      expect(
        seen.map((callbacks) => callbacks.map((c) => c.sourceState)),
      ).toEqual([["idle"]]);

      await tell(world, source, waiter, `${callbackMarker} done: 12 tables`);
      await new Promise((resolve) => setImmediate(resolve));

      expect(seen.at(-1)).toEqual([]);
      expect((await attentionOf(world, waiter)).callbacks).toEqual([]);
    });
  });

  it("keeps a sub-chat's wait out of the parent Inbox and updates callbacks on direct cancellation", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-callback-family");
      const root = seedChat(world);
      const child = seedChat(world, { parentThreadId: root.id });
      const source = seedChat(world);
      await ownerSend(world, source.id, "Write the report");
      await startSubmittedTurn(world, source.id);
      expect((await callbackWait(world, child, source)).status).toBe(200);
      const [wait] = waitsOf(world, child);
      const seen = recordAttentionChanges(world, child);

      const parentAction = await ownerRequest(world, "/inbox/act", {
        action: "cancel-wait",
        threadId: root.id,
        waitId: wait?.id,
      });

      expect(parentAction.status).toBe(404);
      expect(waitsOf(world, child)[0]?.status).toBe("live");
      expect((await attentionOf(world, child)).callbacks).toMatchObject([
        { id: wait?.id },
      ]);

      const cancelled = await ownerRequest(
        world,
        `/threads/${child.id}/waits/${wait?.id}/cancel`,
        {},
      );

      expect(cancelled.status).toBe(200);
      await new Promise((resolve) => setImmediate(resolve));

      expect(waitsOf(world, child)[0]?.status).toBe("closed");
      expect(seen.at(-1)).toEqual([]);
    });
  });
});

describe("explicit chat requests", () => {
  it("binds two requests from one chat independently and stores only verified replies", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-chat-request");
      const consumer = seedChat(world);
      const source = seedChat(world);
      const unrelated = seedChat(world);
      const path = (id: string) => `/threads/${id}/chat-requests`;

      const send = (text: string) =>
        agentRequest(world, consumer.id, path(consumer.id), {
          action: "request",
          sourceThreadId: source.id,
          text,
        });

      await ownerSend(world, consumer.id, "Collect the two reports");
      const working = await startSubmittedTurn(world, consumer.id);
      expect((await send("Disabled")).status).toBe(409);
      expect(pendingSubmitCount(world, source.id)).toBe(0);
      enableWaits(world);

      const otherHost = seedInboxWorld(harness, "host-request-denied");
      const foreign = seedChat(otherHost);

      expect(
        (
          await agentRequest(world, consumer.id, path(consumer.id), {
            action: "request",
            sourceThreadId: foreign.id,
            text: "Wrong host",
          })
        ).status,
      ).toBe(404);
      expect(pendingSubmitCount(otherHost, foreign.id)).toBe(0);
      expect(harness.db.select().from(threadWaitResults).all()).toEqual([]);

      const request = async (text: string) => {
        const response = await send(text);
        expect(response.status).toBe(200);
        const result = chatRequestResponseSchema.parse(await response.json());

        if (result.kind !== "requested") throw new Error("Missing chat handle");

        return result.handle;
      };

      const first = await request("First report");
      const producing = await startSubmittedTurn(world, source.id);
      const second = await request("Second report");
      await acceptSteer(world, producing);
      expect(first.id).not.toBe(second.id);

      const inbound = await agentRequest(world, source.id, path(source.id), {
        action: "inbound",
      });

      const list = chatRequestResponseSchema.parse(await inbound.json());

      if (list.kind !== "inbound") throw new Error("Missing inbound requests");

      expect(list.requests).toHaveLength(2);
      expect(
        new Set(list.requests.map((row) => row.producerRequestId)).size,
      ).toBe(2);

      for (const handle of [first, second])
        expect(list.requests).toContainEqual(
          expect.objectContaining({
            handle,
            threadId: consumer.id,
            producerTurnId: producing.turnId,
          }),
        );

      const reply = {
        action: "reply",
        threadId: consumer.id,
        handle: second,
        outcome: "succeeded",
        summary: "Second ready",
      };

      const deliver = (changes: object) =>
        agentRequest(world, source.id, path(source.id), {
          ...reply,
          ...changes,
        });

      const stored = () =>
        harness.db
          .select()
          .from(threadWaitResults)
          .where(eq(threadWaitResults.threadId, consumer.id))
          .all();

      const resolved = () => stored().filter((row) => row.outcome !== null);

      expect((await ownerRequest(world, path(source.id), reply)).status).toBe(
        403,
      );
      expect(
        (await agentRequest(world, unrelated.id, path(source.id), reply))
          .status,
      ).toBe(403);
      expect(
        (await agentRequest(world, unrelated.id, path(unrelated.id), reply))
          .status,
      ).toBe(404);
      expect(
        (await deliver({ handle: { ...second, generation: 2 } })).status,
      ).toBe(404);
      expect((await deliver({ threadId: unrelated.id })).status).toBe(404);
      expect(resolved()).toEqual([]);
      expect(await (await deliver({})).json()).toEqual({ kind: "stored" });
      expect(await (await deliver({})).json()).toEqual({ kind: "stored" });
      expect((await deliver({ summary: "Conflicting reply" })).status).toBe(
        409,
      );
      expect(resolved()).toMatchObject([
        { correlationId: second.id, text: "Second ready" },
      ]);

      await endTurn(world, producing, "completed");
      await endTurn(world, working, "completed");
      expect(resolved()).toHaveLength(1);
      expect(
        (
          await deliver({
            handle: first,
            outcome: "failed",
            summary: "First failed",
          })
        ).status,
      ).toBe(200);
      expect(resolved()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            correlationId: first.id,
            outcome: "failed",
            text: "First failed",
          }),
          expect.objectContaining({
            correlationId: second.id,
            outcome: "succeeded",
            text: "Second ready",
          }),
        ]),
      );
      expect(stored()).toHaveLength(2);
      expect(waitsOf(world, consumer)).toHaveLength(0);
      expect(listQueuedThreadMessages(harness.db, consumer.id)).toHaveLength(0);
      expect(pendingSubmitCount(world, consumer.id)).toBe(0);

      expect(mayReadChatResult(harness.db, resolved()[0]!)).toBe(true);
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, source.id))
        .run();
      expect(mayReadChatResult(harness.db, resolved()[0]!)).toBe(false);
      expect((await deliver({})).status).toBe(404);
    });
  });

  it("attaches to an accepted root request only while it is running, without messaging the source", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-request-attach");
      enableWaits(world);
      const consumer = seedChat(world);
      const source = seedChat(world);
      await ownerSend(world, source.id, "Prepare a report");
      const stored = getLastStoredTurnRequestEvent(harness.db, source.id);

      if (!stored) throw new Error("Missing turn request");
      const { requestId } = parseStoredTurnRequestEvent(stored);

      const attach = (producerRequestId: string) =>
        agentRequest(
          world,
          consumer.id,
          `/threads/${consumer.id}/chat-requests`,
          { action: "attach", sourceThreadId: source.id, producerRequestId },
        );

      expect((await attach(requestId)).status).toBe(404);
      const producing = await startSubmittedTurn(world, source.id);
      expect((await attach("creq_2222222222")).status).toBe(404);
      expect(await (await attach(requestId)).json()).toMatchObject({
        kind: "requested",
        handle: { kind: "chat", generation: 1 },
      });
      expect(pendingSubmitCount(world, source.id)).toBe(0);
      await endTurn(world, producing, "completed");
      expect((await attach(requestId)).status).toBe(404);
      expect(harness.db.select().from(threadWaitResults).all()).toMatchObject([
        {
          producerTurnId: producing.turnId,
          producerRequestId: requestId,
          outcome: null,
        },
      ]);
      expect(pendingSubmitCount(world, consumer.id)).toBe(0);
    });
  });
});
