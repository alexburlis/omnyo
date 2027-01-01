import { subscribeMockHubSocket } from "../helpers/mock-hub-socket.js";
import {
  getThread,
  readThreadAttentionFacts,
  summarizeThreadAttention,
  threadFailures,
  threadOwnerInputs,
  threadReceipts,
  threadWaits,
  threads,
} from "@omnyo/db";
import {
  changedMessageSchema,
  chatRequestResponseSchema,
  threadAttentionResultSchema,
} from "@omnyo/domain";
import { threadResponseSchema } from "@omnyo/server-contract";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { HOST_RECONNECT_GRACE_MS } from "../../src/constants.js";
import {
  handleDaemonSessionSilent,
  handleDaemonSocketClosed,
} from "../../src/internal/session-owner-side-effects.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import { OWNER_AUDIENCE } from "../../src/ws/audience.js";
import { runInboxSweep } from "../../src/services/inbox/sweep.js";
import { readJson } from "../helpers/json.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import { withTestHarness } from "../helpers/test-app.js";
import { seedHost, seedSession, seedThread } from "../helpers/seed.js";
import {
  acceptSteer,
  agentRequest,
  endTurn,
  entryOf,
  ownerRequest,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  snapshot,
  startSubmittedTurn,
} from "./inbox-driver.js";

describe("inbox turns on the real server", () => {
  it("shows the named machine while a turn is disconnected and resumes on reconnect", async () => {
    await withTestHarness(async (harness) => {
      const hostId = "host-inbox-disconnect";
      seedHost(harness.deps, { id: hostId, name: "Build PC" });
      const world = seedInboxWorld(harness, hostId);
      const chat = seedChat(world);
      await ownerSend(world, chat.id, "Build the project");
      await startSubmittedTurn(world, chat.id);
      const row = async () => entryOf(await snapshot(world), chat.id);
      const reason = "Waiting for Build PC to reconnect.";

      vi.useFakeTimers();

      try {
        handleDaemonSocketClosed(harness.deps, { sessionId: world.sessionId });
        expect((await row())?.state).toBe("working");
        vi.advanceTimersByTime(HOST_RECONNECT_GRACE_MS);
        expect(await row()).toMatchObject({
          view: "waiting",
          state: "waiting",
          reason: { kind: "wait", text: reason },
          waiting: { reason, kind: "event", guaranteed: false, returnAt: null },
          running: null,
        });

        const response = await harness.app.request(
          `/api/v1/threads/${chat.id}`,
        );

        expect(
          threadResponseSchema.parse(await readJson(response)),
        ).toMatchObject({
          status: "active",
          runtime: { displayStatus: "waiting-for-host" },
          work: { primary: { label: "waiting" } },
        });
        const session = seedSession(harness.deps, hostId);
        onDaemonSocketOpen(harness.deps, {
          hostId,
          sessionId: session.id,
          socket: createMockHubSocket(),
        });
        expect(await row()).toMatchObject({
          state: "working",
          view: "running",
          waiting: null,
        });
        handleDaemonSessionSilent(harness.deps, { sessionId: session.id });
        expect((await row())?.waiting?.reason).toBe(reason);
      } finally {
        harness.hub.cancelPendingDaemonDisconnect(world.sessionId);
        vi.useRealTimers();
      }
    });
  });

  it("replaces a source failure with its handoff destination until the source resumes", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-handoff-reason");
      const source = seedChat(world);
      await ownerSend(world, source.id, "Finish the change");
      const turn = await startSubmittedTurn(world, source.id);
      await endTurn(world, turn, "failed");
      await runInboxSweep(harness.deps, Date.now() + 31_000);
      expect(entryOf(await snapshot(world), source.id)?.reason.kind).toBe(
        "failure",
      );

      const target = seedThread(harness.deps, {
        projectId: world.projectId,
        environmentId: world.environmentId,
        sourceThreadId: source.id,
        originKind: "handoff",
        title: "Delivery closeout",
        status: "active",
      });

      const handedOff = entryOf(await snapshot(world), source.id);
      expect(handedOff).toMatchObject({
        state: "finished",
        reason: {
          kind: "recap",
          text: "Continued in Delivery closeout",
          threadId: target.id,
        },
        archiveReady: false,
        card: { failure: null },
      });
      expect(getThread(harness.db, source.id)?.status).toBe("error");
      expect(harness.db.select().from(threadFailures).all()).toHaveLength(1);

      harness.db
        .update(threads)
        .set({ title: "Verified closeout", archivedAt: Date.now() })
        .where(eq(threads.id, target.id))
        .run();
      harness.deps.hub.notifyThread(
        target.id,
        ["title-changed", "archived-changed"],
        OWNER_AUDIENCE,
      );
      expect(entryOf(await snapshot(world), source.id)?.reason.text).toBe(
        "Continued in Verified closeout",
      );

      harness.db
        .update(threads)
        .set({ lastMessageAt: target.createdAt + 1 })
        .where(eq(threads.id, source.id))
        .run();
      harness.deps.hub.notifyThread(
        source.id,
        ["events-appended", "status-changed"],
        OWNER_AUDIENCE,
      );
      expect(entryOf(await snapshot(world), source.id)?.reason.kind).toBe(
        "failure",
      );
    });
  });

  it("answers an owner message with one Result receipt on its chat", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-result");
      const chat = seedChat(world);
      const attentionBefore = getThread(harness.db, chat.id)?.latestAttentionAt;

      await ownerSend(world, chat.id, "Please fix the overlap");

      const turn = await startSubmittedTurn(world, chat.id);
      const running = await snapshot(world);
      expect(entryOf(running, chat.id)?.view).toBe("running");

      await endTurn(world, turn, "completed");

      const done = await snapshot(world);
      const entry = entryOf(done, chat.id);
      expect(entry?.view).toBe("inbox");
      expect(entry?.card?.kind).toBe("result");
      expect(entry?.card?.causes).toHaveLength(1);

      const receipts = harness.db
        .select()
        .from(threadReceipts)
        .where(eq(threadReceipts.rootThreadId, chat.id))
        .all();

      expect(receipts).toHaveLength(1);
      expect(JSON.parse(receipts[0]?.coveredInputIds ?? "[]")).toHaveLength(1);
      expect(getThread(harness.db, chat.id)?.latestAttentionAt).toBeGreaterThan(
        attentionBefore ?? 0,
      );
    });
  });

  it("keeps automatic continuation in Waiting after an owner progress reply", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-automatic-progress");
      const chat = seedChat(world);

      await ownerSend(world, chat.id, "Keep going after the deploy finishes");
      const turn = await startSubmittedTurn(world, chat.id);

      const registered = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits`,
        {
          key: "automatic-deploy",
          for: "the deploy",
          check: { what: "The deploy finished", at: Date.now() + 60_000 },
        },
      );

      expect(registered.status).toBe(200);
      await endTurn(world, turn, "completed");

      expect(entryOf(await snapshot(world), chat.id)).toMatchObject({
        view: "waiting",
        card: null,
        waiting: { group: "comes-back", reason: "the deploy" },
      });

      const receipts = harness.db
        .select()
        .from(threadReceipts)
        .where(eq(threadReceipts.rootThreadId, chat.id))
        .all();

      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ cause: "result", handledAt: null });

      await ownerSend(world, chat.id, "What is the current status?");
      const followup = await startSubmittedTurn(world, chat.id);
      const socket = createMockHubSocket();
      subscribeMockHubSocket(harness.deps.hub, socket, { kind: "thread-list" });

      await endTurn(world, followup, "completed");

      const updated = getThread(harness.db, chat.id);
      expect(updated?.latestAttentionAt).toBeGreaterThan(
        updated?.lastReadAt ?? 0,
      );

      const completion = socket.messages
        .map((message) => changedMessageSchema.safeParse(JSON.parse(message)))
        .flatMap((message) => (message.success ? [message.data] : []))
        .reverse()
        .find(
          (message) =>
            message.entity === "thread" &&
            message.id === chat.id &&
            message.metadata?.statusChange?.status === "idle",
        );

      expect(completion).toMatchObject({
        metadata: {
          statusChange: { latestAttentionAt: updated?.latestAttentionAt },
        },
      });
      expect(entryOf(await snapshot(world), chat.id)?.view).toBe("waiting");

      const read = await ownerRequest(world, `/threads/${chat.id}/read`, {});
      expect(read.status).toBe(200);
      const afterRead = getThread(harness.db, chat.id);
      expect(afterRead?.lastReadAt).toBeGreaterThanOrEqual(
        updated?.latestAttentionAt ?? 0,
      );
      expect(afterRead?.latestAttentionAt).toBe(updated?.latestAttentionAt);
    });
  });

  it("steers a descendant's question into its running parent instead of the owner inbox", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-descendant-question");
      const root = seedChat(world);
      const asking = seedChat(world, { parentThreadId: root.id });

      await ownerSend(world, root.id, "Keep working while I decide");
      await startSubmittedTurn(world, root.id);
      const submits = pendingSubmitCount(world, root.id);

      const opened = await agentRequest(
        world,
        asking.id,
        `/threads/${asking.id}/attention`,
        {
          action: "open",
          questions: [
            {
              prompt: "Which direction?",
              mode: "required",
              options: [
                { value: "compact", label: "Compact" },
                { value: "detailed", label: "Detailed" },
              ],
            },
          ],
        },
      );

      expect(opened.status).toBe(200);
      expect(
        threadAttentionResultSchema.parse(await opened.json()),
      ).toMatchObject({ questions: [], routedToThreadId: root.id });

      const result = await snapshot(world);

      expect(entryOf(result, root.id)?.view).toBe("running");
      expect(entryOf(result, root.id)?.card?.kind).not.toBe("question");
      expect(
        summarizeThreadAttention(
          readThreadAttentionFacts(harness.db, [asking.id]),
        ).get(asking.id),
      ).toMatchObject({ kind: "none", requiredCount: 0, optionalCount: 0 });
      expect(
        harness.db
          .select()
          .from(threadReceipts)
          .where(eq(threadReceipts.cause, "question"))
          .all(),
      ).toEqual([]);
      expect(harness.db.select().from(threadWaits).all()).toEqual([]);
      expect(harness.db.select().from(threadFailures).all()).toEqual([]);
      expect(pendingSubmitCount(world, root.id)).toBe(submits + 1);
    });
  });

  it.each(["root", "lifecycle-owned"] as const)(
    "surfaces an optional %s question while the owner turn keeps running",
    async (location) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(
          harness,
          `host-inbox-optional-${location}`,
        );

        const root = seedChat(world);

        const asking =
          location === "root"
            ? root
            : seedChat(world, { lifecycleOwnerThreadId: root.id });

        await ownerSend(world, root.id, "Keep working while I decide");
        await startSubmittedTurn(world, root.id);
        const submits = pendingSubmitCount(world, root.id);

        const opened = await ownerRequest(
          world,
          `/threads/${asking.id}/attention`,
          {
            action: "open",
            questions: [
              {
                prompt: "Which direction?",
                mode: "optional",
                options: [
                  { value: "compact", label: "Compact" },
                  { value: "detailed", label: "Detailed" },
                ],
              },
            ],
          },
        );

        expect(opened.status).toBe(200);

        const question = threadAttentionResultSchema.parse(await opened.json())
          .questions[0];

        if (!question) throw new Error("Optional question missing");

        const result = await snapshot(world);
        const shown = entryOf(result, root.id);

        if (location === "root") {
          expect(result.inbox.map((entry) => entry.threadId)).toContain(
            root.id,
          );
          expect(result.running.map((entry) => entry.threadId)).not.toContain(
            root.id,
          );
          expect(shown?.card).toMatchObject({
            kind: "question",
            questionMode: "optional",
            questionIds: [question.id],
            questionFrom: null,
            actions: ["archive", "wait", "reply", "shelf"],
          });
          expect(shown?.running?.label).toBeTruthy();
        } else {
          expect(result.running.map((entry) => entry.threadId)).toContain(
            root.id,
          );
          expect(result.inbox.map((entry) => entry.threadId)).not.toContain(
            root.id,
          );
        }

        expect(getThread(harness.db, root.id)?.status).toBe("active");
        expect(
          summarizeThreadAttention(
            readThreadAttentionFacts(harness.db, [asking.id]),
          ).get(asking.id),
        ).toMatchObject({
          kind: "optional-input",
          requiredCount: 0,
          optionalCount: 1,
        });
        expect(harness.db.select().from(threadWaits).all()).toEqual([]);
        expect(harness.db.select().from(threadFailures).all()).toEqual([]);
        expect(pendingSubmitCount(world, root.id)).toBe(submits);

        const skipped = await ownerRequest(
          world,
          `/threads/${asking.id}/attention`,
          { action: "skip", id: question.id, revision: question.revision },
        );

        expect(skipped.status).toBe(200);
        expect(entryOf(await snapshot(world), root.id)?.view).toBe("running");
        expect(getThread(harness.db, root.id)?.status).toBe("active");
        expect(pendingSubmitCount(world, root.id)).toBe(submits);
      });
    },
  );

  it.each(["wait", "archive"] as const)(
    "keeps an optional question nonblocking for owner %s",
    async (action) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, `host-inbox-optional-${action}`);
        const chat = seedChat(world);

        const opened = await ownerRequest(
          world,
          `/threads/${chat.id}/attention`,
          {
            action: "open",
            questions: [{ prompt: "Which direction?", mode: "optional" }],
          },
        );

        expect(opened.status).toBe(200);
        const before = entryOf(await snapshot(world), chat.id);

        if (before === null) throw new Error("Optional Inbox card missing");
        expect(before.card?.questionMode).toBe("optional");

        const request =
          action === "wait"
            ? {
                action,
                threadId: chat.id,
                displayedReceiptIds: [],
                latch: before.latch,
                until: Date.now() + 60_000,
              }
            : {
                action,
                threadId: chat.id,
                displayedReceiptIds: [],
                latch: before.latch,
              };

        const moved = await ownerRequest(world, "/inbox/act", request);

        expect(moved.status).toBe(200);
        expect(harness.db.select().from(threadFailures).all()).toEqual([]);
        expect(pendingSubmitCount(world, chat.id)).toBe(0);

        if (action === "wait") {
          expect(getThread(harness.db, chat.id)?.status).toBe("idle");
          expect(
            summarizeThreadAttention(
              readThreadAttentionFacts(harness.db, [chat.id]),
            ).get(chat.id),
          ).toMatchObject({ requiredCount: 0, optionalCount: 1 });
          expect(harness.db.select().from(threadWaits).all()).toHaveLength(1);
        } else
          expect(getThread(harness.db, chat.id)?.archivedAt).not.toBeNull();
      });
    },
  );

  it("requires a new latch when an optional question becomes required", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-question-mode");
      const chat = seedChat(world);

      const opened = await ownerRequest(
        world,
        `/threads/${chat.id}/attention`,
        {
          action: "open",
          questions: [{ prompt: "Which direction?", mode: "optional" }],
        },
      );

      expect(opened.status).toBe(200);

      const question = threadAttentionResultSchema.parse(await opened.json())
        .questions[0];

      if (!question) throw new Error("Optional question missing");

      const optional = entryOf(await snapshot(world), chat.id);

      if (optional === null) throw new Error("Optional Inbox card missing");
      expect(optional.card?.questionMode).toBe("optional");

      const changed = await ownerRequest(
        world,
        `/threads/${chat.id}/attention`,
        {
          action: "update",
          id: question.id,
          revision: question.revision,
          question: { ...question.question, mode: "required" },
        },
      );

      expect(changed.status).toBe(200);
      const required = entryOf(await snapshot(world), chat.id);

      expect(required?.card).toMatchObject({
        questionMode: "required",
        questionIds: [question.id],
        actions: [],
      });
      expect(required?.latch).not.toBe(optional?.latch);

      const stale = await ownerRequest(world, "/inbox/act", {
        action: "snooze-question",
        threadId: chat.id,
        questionId: question.id,
        until: Date.now() + 60_000,
        latch: optional.latch,
      });

      expect(stale.status).toBe(409);

      const archive = await ownerRequest(world, "/inbox/act", {
        action: "archive",
        threadId: chat.id,
        displayedReceiptIds: [],
        latch: required?.latch,
      });

      expect(archive.status).toBe(409);
      expect(getThread(harness.db, chat.id)?.archivedAt).toBeNull();
      expect(harness.db.select().from(threadWaits).all()).toEqual([]);
      expect(harness.db.select().from(threadFailures).all()).toEqual([]);
      expect(pendingSubmitCount(world, chat.id)).toBe(0);
    });
  });

  it("pauses the chat on a failure: Problem with Resume, queued messages hold", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-failure");
      const chat = seedChat(world);

      await ownerSend(world, chat.id, "Run the migration");
      const turn = await startSubmittedTurn(world, chat.id);
      await ownerSend(world, chat.id, "Then summarise it");
      await acceptSteer(world, turn);
      await endTurn(world, turn, "failed");

      const deciding = entryOf(await snapshot(world), chat.id);
      expect(deciding?.view).toBe("waiting");
      expect(deciding?.state).toBe("waiting");
      expect(pendingSubmitCount(world, chat.id)).toBe(0);

      await runInboxSweep(harness.deps, Date.now() + 31_000);

      const inbox = await snapshot(world);
      const entry = entryOf(inbox, chat.id);
      expect(entry?.state).toBe("failed");
      expect(entry?.reason.text.trim()).not.toBe("");
      expect(entry?.card?.kind).toBe("problem");
      expect(entry?.card?.primary).toMatchObject({
        kind: "resume",
        targetThreadId: chat.id,
      });
      expect(pendingSubmitCount(world, chat.id)).toBe(0);

      const owed = harness.db
        .select()
        .from(threadOwnerInputs)
        .where(eq(threadOwnerInputs.threadId, chat.id))
        .all();

      expect(owed.map((input) => input.state)).toEqual(["owed", "owed"]);
    });
  });

  it("keeps a negative check silent and in Waiting", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-check");
      const chat = seedChat(world);

      await ownerSend(world, chat.id, "Check Google's data tomorrow");
      const first = await startSubmittedTurn(world, chat.id);
      const at = Date.now() + 60_000;

      const registered = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits`,
        {
          key: "seo-checkpoint",
          for: "Google's final Oct 27 data",
          check: { what: "Search Console shows Oct 27", at },
        },
      );

      expect(registered.status).toBe(200);
      const { wait } = (await registered.json()) as { wait: { id: string } };
      await endTurn(world, first, "completed");

      expect(entryOf(await snapshot(world), chat.id)?.view).toBe("waiting");

      const attentionBefore = getThread(harness.db, chat.id)?.latestAttentionAt;
      await runInboxSweep(harness.deps, at + 1);
      const check = await startSubmittedTurn(world, chat.id);
      expect(entryOf(await snapshot(world), chat.id)?.waiting?.checking).toBe(
        true,
      );

      const rearm = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits/${wait.id}/rearm`,
        undefined,
      );

      expect(rearm.status).toBe(200);
      await endTurn(world, check, "completed");

      const after = entryOf(await snapshot(world), chat.id);
      expect(after?.view).toBe("waiting");
      expect(after?.waiting?.checkCount).toBe(1);
      expect(getThread(harness.db, chat.id)?.latestAttentionAt).toBe(
        attentionBefore,
      );
    });
  });

  it("ends a fired wait whose queued wake is deleted while the chat is busy", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-wake-deleted");
      const chat = seedChat(world);

      await ownerSend(world, chat.id, "Watch the GPU run");
      const first = await startSubmittedTurn(world, chat.id);
      const at = Date.now() + 60_000;

      const registered = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits`,
        {
          key: "gpu-run",
          for: "the GPU run",
          check: { what: "The GPU run finished", at },
        },
      );

      expect(registered.status).toBe(200);
      const { wait } = (await registered.json()) as { wait: { id: string } };

      await runInboxSweep(harness.deps, at + 1);

      const fired = harness.db
        .select()
        .from(threadWaits)
        .where(eq(threadWaits.id, wait.id))
        .get();

      expect(fired?.status).toBe("dispatched");
      expect(fired?.dispatchQueuedMessageId).not.toBeNull();

      const deleted = await harness.app.request(
        `/api/v1/threads/${chat.id}/queued-messages/${fired?.dispatchQueuedMessageId}`,
        { method: "DELETE" },
      );

      expect(deleted.status).toBe(200);
      await endTurn(world, first, "completed");

      expect(
        harness.db
          .select()
          .from(threadWaits)
          .where(eq(threadWaits.id, wait.id))
          .get(),
      ).toMatchObject({ status: "closed", closedReason: "wake-deleted" });
      expect(entryOf(await snapshot(world), chat.id)?.view).not.toBe("waiting");
    });
  });

  it("closes the wait that woke a turn when the turn hands off to a follow-up wait", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-handoff");
      const chat = seedChat(world);

      await ownerSend(world, chat.id, "Check the deploy, then the rollout");
      const first = await startSubmittedTurn(world, chat.id);
      const at = Date.now() + 60_000;

      const registered = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits`,
        {
          key: "deploy",
          for: "the deploy",
          check: { what: "The deploy finished", at },
        },
      );

      expect(registered.status).toBe(200);

      const { wait: woke } = (await registered.json()) as {
        wait: { id: string };
      };

      await endTurn(world, first, "completed");

      await runInboxSweep(harness.deps, at + 1);
      const woken = await startSubmittedTurn(world, chat.id);

      const followUp = await agentRequest(
        world,
        chat.id,
        `/threads/${chat.id}/waits`,
        {
          key: "rollout",
          for: "the rollout",
          check: { what: "The rollout finished", at: at + 120_000 },
          after: woke.id,
        },
      );

      expect(followUp.status).toBe(200);

      const { wait: next } = (await followUp.json()) as {
        wait: { id: string };
      };

      await endTurn(world, woken, "completed");

      const waits = harness.db
        .select()
        .from(threadWaits)
        .where(eq(threadWaits.threadId, chat.id))
        .all();

      expect(waits.find((row) => row.id === woke.id)).toMatchObject({
        status: "closed",
        closedReason: "continued",
      });
      expect(waits.find((row) => row.id === next.id)?.status).toBe("live");
      expect(entryOf(await snapshot(world), chat.id)).toMatchObject({
        view: "waiting",
        card: null,
        waiting: { reason: "the rollout" },
      });
    });
  });

  it("orders running chats newest-to-oldest by latest activity including resumed older chats", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-inbox-running-order");
      const resumed = seedChat(world);
      const newer = seedChat(world);

      const base = Date.now() - 10_000;

      await ownerSend(world, resumed.id, "Continue older work");
      await ownerSend(world, newer.id, "Start newer work");

      harness.db
        .update(threads)
        .set({
          createdAt: base,
          latestAttentionAt: base,
          lastMessageAt: base + 5000,
        })
        .where(eq(threads.id, resumed.id))
        .run();

      harness.db
        .update(threads)
        .set({
          createdAt: base + 2000,
          latestAttentionAt: base + 2000,
          lastMessageAt: base + 2000,
        })
        .where(eq(threads.id, newer.id))
        .run();

      await startSubmittedTurn(world, resumed.id);
      await startSubmittedTurn(world, newer.id);

      const runningIds = (await snapshot(world)).running.map(
        (entry) => entry.threadId,
      );

      expect(runningIds).toEqual([resumed.id, newer.id]);
    });
  });
});

import { waitForQueuedCommand } from "../helpers/commands.js";
import {
  enableWaits,
  finishJob,
  seedJob,
  yieldFor,
} from "./explicit-driver.js";
import {
  getEnvironment,
  queuedThreadMessages,
  updateTerminalSession,
} from "@omnyo/db";
import { sendThreadMessage } from "../../src/services/threads/thread-send.js";
import { runInboxDueSweep } from "../../src/services/inbox/waits.js";
import { getWait } from "../../src/services/inbox/store.js";

describe("explicit yield transitions", () => {
  it("shows a yielded command until only the named chat dependency remains", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-mixed-jobs");
      enableWaits(world);
      const { id } = seedChat(world);
      const source = seedChat(world);
      harness.db
        .update(threads)
        .set({ title: "Migration" })
        .where(eq(threads.id, source.id))
        .run();
      await ownerSend(world, id, "Build and await migration");
      const turn = await startSubmittedTurn(world, id);

      const reply = await agentRequest(
        world,
        id,
        `/threads/${id}/chat-requests`,
        {
          action: "request",
          sourceThreadId: source.id,
          text: "Check migration",
        },
      );

      const request = chatRequestResponseSchema.parse(await reply.json());

      if (request.kind !== "requested") throw new Error("Missing chat request");
      const job = seedJob(world, id);

      const answer = await yieldFor(world, turn, [
        request.handle,
        { kind: "terminal", id: job.id },
      ]);

      if (answer.kind !== "yielding") throw new Error("Missing suspension");
      const row = async () => entryOf(await snapshot(world), id);

      const work = async () =>
        threadResponseSchema.parse(
          await readJson(await harness.app.request(`/api/v1/threads/${id}`)),
        ).work;

      expect(await row()).toMatchObject({
        view: "running",
        state: "working",
        running: { label: "Running command on Test Host" },
      });
      expect(await work()).toMatchObject({
        primary: { label: "working" },
        activity: [{ kind: "command", phase: "running" }],
        waits: [
          {
            id: answer.waitId,
            actor: { kind: "thread", id: source.id, label: "Migration" },
          },
        ],
      });
      await finishJob(world, job);
      expect(await row()).toMatchObject({
        state: "waiting",
        waiting: { kind: "chat", behind: "Migration" },
      });
      expect(await work()).toMatchObject({
        primary: { label: "waiting" },
        activity: [],
      });
      expect(pendingSubmitCount(world, id)).toBe(0);
    });
  });

  it("shows a running command only while the exact terminal awaited by the chat is running", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-yield-running");
      enableWaits(world);
      const { id } = seedChat(world);
      await ownerSend(world, id, "Inspect jobs");
      const turn = await startSubmittedTurn(world, id);
      const job = seedJob(world, id);

      const answer = await yieldFor(world, turn, [
        { kind: "terminal", id: job.id },
      ]);

      if (answer.kind !== "yielding") throw new Error("Missing proposal");
      const row = async () => entryOf(await snapshot(world), id);
      const label = "Running command on Test Host";
      expect(await row()).toMatchObject({
        view: "running",
        state: "working",
        running: { label },
      });

      const response = await harness.app.request(`/api/v1/threads/${id}`);
      expect(
        threadResponseSchema.parse(await readJson(response)),
      ).toMatchObject({
        work: {
          primary: { label: "working" },
          activity: [{ kind: "command", label }],
          waits: [{ id: answer.waitId }],
        },
      });

      const { terminalSessions, hub } = harness.deps;
      const changes: string[][] = [];

      const unsubscribe = hub.onThreadChanged((threadId, kinds) => {
        if (threadId === id && kinds.includes("work-changed"))
          changes.push([...kinds]);
      });

      terminalSessions.handleDaemonSessionClosed({
        sessionId: world.sessionId,
      });
      const unrelated = seedJob(world, id);
      expect(await row()).toMatchObject({ view: "waiting", running: null });
      terminalSessions.reconcileDisconnectedHostTerminals({
        daemonSessionId: world.sessionId,
        hostId: job.hostId,
      });
      expect((await row())?.running?.label).toBe(label);
      unsubscribe();
      expect(changes).toEqual([
        expect.arrayContaining(["terminals-changed", "work-changed"]),
        expect.arrayContaining(["terminals-changed", "work-changed"]),
      ]);
      expect(pendingSubmitCount(world, id)).toBe(0);
      await finishJob(world, job);
      expect(pendingSubmitCount(world, id)).toBe(1);
      await endTurn(world, await startSubmittedTurn(world, id), "completed");
      expect(getWait(harness.db, answer.waitId)?.explicitPhase).toBe("closed");
      expect((await row())?.running?.label).not.toBe(label);
      await finishJob(world, unrelated);
      expect(pendingSubmitCount(world, id)).toBe(0);
    });
  });

  it("returns already-ready results inline, preserves request identity and rejects conflicting keys and repeated handles", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-yield-inline");
      enableWaits(world);
      const { id } = seedChat(world);
      await ownerSend(world, id, "Inspect jobs");
      const turn = await startSubmittedTurn(world, id);
      const job = seedJob(world, id);
      await finishJob(world, job, 4);
      const handle = { kind: "terminal" as const, id: job.id };
      const options = { requestKey: "inline", deadline: Date.now() + 60_000 };
      const first = await yieldFor(world, turn, [handle], options);
      expect(first).toMatchObject({
        kind: "ready",
        results: [{ handle, outcome: "failed" }],
      });
      expect(await yieldFor(world, turn, [handle], options)).toEqual(first);
      expect(
        await yieldFor(world, turn, [handle], {
          ...options,
          nextStep: "Other",
        }),
      ).toMatchObject({ kind: "rejected" });
      expect(await yieldFor(world, turn, [handle, handle])).toMatchObject({
        kind: "rejected",
      });
      expect(harness.db.select().from(threadWaits).all()).toMatchObject([
        { explicitPhase: "inline", status: "closed" },
      ]);
      expect(pendingSubmitCount(world, id)).toBe(0);
      await endTurn(world, turn, "completed");
    });
  });

  it("claims all timely results visible during yield once, without waiting for the last job in any mode", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-any");
      enableWaits(world);
      const { id } = seedChat(world);
      await ownerSend(world, id, "Inspect jobs");
      const turn = await startSubmittedTurn(world, id);
      const jobs = [seedJob(world, id), seedJob(world, id), seedJob(world, id)];

      const handles = jobs.map((job) => ({
        kind: "terminal" as const,
        id: job.id,
      }));

      const answer = await yieldFor(
        world,
        turn,
        handles,
        { mode: "any" },
        async () => {
          await Promise.all([
            finishJob(world, jobs[0]!, 0),
            finishJob(world, jobs[1]!, 7),
          ]);
          expect(pendingSubmitCount(world, id)).toBe(0);
          expect(harness.db.select().from(threadWaits).all()).toMatchObject([
            { explicitPhase: "yielding" },
          ]);
        },
      );

      if (answer.kind !== "yielding") throw new Error("Missing proposal");
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === id,
      );

      const before = getWait(harness.db, answer.waitId)?.explicitDelivery
        ?.context;

      expect(before?.results).toHaveLength(2);
      expect(before?.missing).toEqual([handles[2]]);
      await finishJob(world, jobs[2]!, null);
      expect(
        getWait(harness.db, answer.waitId)?.explicitDelivery?.context,
      ).toEqual(before);

      const read = await agentRequest(
        world,
        id,
        `/threads/${id}/explicit-waits/results`,
        { handles },
      );

      expect(await read.json()).toMatchObject({
        results: [
          { outcome: "succeeded" },
          { outcome: "failed" },
          { outcome: "unknown" },
        ],
      });
      expect(pendingSubmitCount(world, id)).toBe(1);
      await endTurn(world, await startSubmittedTurn(world, id), "completed");
      expect(pendingSubmitCount(world, id)).toBe(0);
      expect(harness.db.select().from(queuedThreadMessages).all()).toEqual([]);
    });
  });

  it("reserves owner input through a system notice and settles it exactly once at the matching resume", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-reservation");
      enableWaits(world);
      const { id } = seedChat(world);
      await ownerSend(world, id, "Inspect jobs");
      const turn = await startSubmittedTurn(world, id);
      const job = seedJob(world, id);

      const answer = await yieldFor(world, turn, [
        { kind: "terminal", id: job.id },
      ]);

      if (answer.kind !== "yielding") throw new Error("Missing proposal");

      const inputs = () =>
        harness.db
          .select()
          .from(threadOwnerInputs)
          .where(eq(threadOwnerInputs.threadId, id))
          .all();

      const reserved = [
        {
          reservedWaitId: answer.waitId,
          reservedGeneration: answer.generation,
          state: "owed",
          receiptId: null,
        },
      ];

      expect(inputs()).toMatchObject(reserved);

      const status = await harness.app.request(
        `/api/v1/threads/${id}/explicit-waits`,
      );

      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({
        enabled: true,
        current: {
          phase: "waiting",
          waitId: answer.waitId,
          generation: answer.generation,
          met: 0,
          total: 1,
        },
      });
      const inputId = inputs()[0]!.id;

      const receipts = () =>
        harness.db
          .select()
          .from(threadReceipts)
          .all()
          .filter((row) => JSON.parse(row.coveredInputIds).includes(inputId));

      expect(receipts()).toEqual([]);
      await sendThreadMessage(harness.deps, {
        environment: getEnvironment(harness.db, world.environmentId)!,
        payload: {
          input: [{ type: "text", text: "A notice", mentions: [] }],
          mode: "start",
          model: "gpt-5",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
        systemNotice: { kind: "unlabeled", subject: null },
        thread: getThread(harness.db, id)!,
        trigger: "user",
      });
      const notice = await startSubmittedTurn(world, id);
      expect(inputs()).toMatchObject(reserved);
      await endTurn(world, notice, "completed");
      expect(receipts()).toEqual([]);
      expect(inputs()).toMatchObject(reserved);
      await finishJob(world, job);
      const resumed = await startSubmittedTurn(world, id);
      expect(inputs()).toMatchObject([
        {
          state: "running",
          turnId: resumed.turnId,
          reservedWaitId: null,
          receiptId: null,
        },
      ]);
      await endTurn(world, resumed, "completed");
      expect(inputs()).toMatchObject([
        { state: "covered", receiptId: expect.any(String) },
      ]);
      expect(receipts()).toHaveLength(1);
      expect(getWait(harness.db, answer.waitId)?.explicitPhase).toBe("closed");
    });
  });

  it("includes an exit at deadline and times out once with missing references, retaining later results", async () => {
    await withTestHarness(async (harness) => {
      vi.useFakeTimers({ toFake: ["Date"] });

      try {
        const world = seedInboxWorld(harness, "host-explicit-deadline");
        enableWaits(world);
        const { id } = seedChat(world);
        await ownerSend(world, id, "Collect jobs");
        const turn = await startSubmittedTurn(world, id);
        const jobs = [seedJob(world, id), seedJob(world, id)];

        const handles = jobs.map((job) => ({
          kind: "terminal" as const,
          id: job.id,
        }));

        const deadline = Date.now() + 2000;
        const answer = await yieldFor(world, turn, handles, { deadline });

        if (answer.kind !== "yielding") throw new Error("Missing proposal");
        vi.setSystemTime(deadline);
        updateTerminalSession(harness.db, {
          scope: { kind: "terminal", terminalId: jobs[0]!.id },
          update: {
            kind: "exit",
            exitCode: 0,
            closeReason: "process-exit",
            exitedAt: deadline,
          },
        });
        await runInboxDueSweep(harness.deps, deadline);
        expect(pendingSubmitCount(world, id)).toBe(0);
        vi.setSystemTime(deadline + 1);
        await runInboxDueSweep(harness.deps, deadline + 1);
        await runInboxDueSweep(harness.deps, deadline + 1);
        expect(
          getWait(harness.db, answer.waitId)?.explicitDelivery?.context,
        ).toMatchObject({
          status: "timedOut",
          results: [{ handle: handles[0], receivedAt: deadline }],
          missing: [handles[1]],
        });
        await finishJob(world, jobs[1]!);
        expect(pendingSubmitCount(world, id)).toBe(1);
        await endTurn(world, await startSubmittedTurn(world, id), "completed");

        const read = await agentRequest(
          world,
          id,
          `/threads/${id}/explicit-waits/results`,
          { handles },
        );

        expect(await read.json()).toMatchObject({
          results: [{ outcome: "succeeded" }, { outcome: "succeeded" }],
        });
        expect(pendingSubmitCount(world, id)).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("rejects stale cancellation and releases only the current reservation without stopping the producer", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-explicit-cancel");
      enableWaits(world);
      const { id } = seedChat(world);
      await ownerSend(world, id, "Inspect jobs");
      const turn = await startSubmittedTurn(world, id);
      const job = seedJob(world, id);
      const handles = [{ kind: "terminal" as const, id: job.id }];
      const answer = await yieldFor(world, turn, handles);

      if (answer.kind !== "yielding") throw new Error("Missing proposal");

      const cancel = (generation: number) =>
        agentRequest(
          world,
          id,
          `/threads/${id}/explicit-waits/${answer.waitId}/cancel`,
          { generation },
        );

      expect((await cancel(answer.generation + 1)).status).toBe(409);
      expect(getWait(harness.db, answer.waitId)?.explicitPhase).toBe("waiting");
      expect((await cancel(answer.generation)).status).toBe(200);
      expect(harness.db.select().from(threadOwnerInputs).all()).toMatchObject([
        { state: "owed", reservedWaitId: null, receiptId: null },
      ]);
      await finishJob(world, job);

      const read = await agentRequest(
        world,
        id,
        `/threads/${id}/explicit-waits/results`,
        { handles },
      );

      expect(await read.json()).toMatchObject({
        results: [{ outcome: "succeeded" }],
      });
      expect(pendingSubmitCount(world, id)).toBe(0);
    });
  });
});

it("explicit yield is withdrawn when another call starts before the root completion", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-yield-conflict");
    enableWaits(world);
    const { id } = seedChat(world);
    await ownerSend(world, id, "Inspect two jobs");
    const turn = await startSubmittedTurn(world, id);
    const job = seedJob(world, id);
    const handles = [{ kind: "terminal" as const, id: job.id }];

    const answer = await yieldFor(world, turn, handles, {}, async () => {
      const other = seedJob(world, id);
      expect(
        await yieldFor(world, turn, [{ kind: "terminal", id: other.id }]),
      ).toMatchObject({ kind: "rejected" });
    });

    if (answer.kind !== "yielding") throw new Error("Missing proposal");
    expect(getWait(harness.db, answer.waitId)).toMatchObject({
      explicitPhase: "closed",
      closedReason: "unconfirmed",
    });
    await finishJob(world, job);
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(harness.db.select().from(queuedThreadMessages).all()).toEqual([]);

    const read = await agentRequest(
      world,
      id,
      `/threads/${id}/explicit-waits/results`,
      { handles },
    );

    expect(await read.json()).toMatchObject({
      results: [{ outcome: "succeeded" }],
    });
  });
});

it("explicit yield keeps an owner's follow-up during the tool exchange as normal steering", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-yield-steer");
    enableWaits(world);
    const { id } = seedChat(world);
    await ownerSend(world, id, "Inspect a job");
    const turn = await startSubmittedTurn(world, id);
    const job = seedJob(world, id);

    const answer = await yieldFor(
      world,
      turn,
      [{ kind: "terminal", id: job.id }],
      {},
      async () => {
        await ownerSend(world, id, "Show today's progress now");
        await acceptSteer(world, turn);
      },
    );

    if (answer.kind !== "yielding") throw new Error("Missing proposal");
    expect(getWait(harness.db, answer.waitId)).toMatchObject({
      explicitPhase: "closed",
      closedReason: "unconfirmed",
    });
    await finishJob(world, job);
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(harness.db.select().from(threadOwnerInputs).all()).toMatchObject([
      { reservedWaitId: null, turnId: turn.turnId },
      { reservedWaitId: null, turnId: turn.turnId },
    ]);
  });
});
