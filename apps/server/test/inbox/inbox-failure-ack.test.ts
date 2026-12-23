import {
  events,
  getThread,
  getStoredTurnRequestEventForTurn,
  insertEvents,
  pendingInteractions,
  queuedThreadMessages,
  threadFailures,
  threadOwnerInputs,
  threadQuestions,
  threadReceipts,
  threads,
} from "@omnyo/db";
import {
  INBOX_CALLER_PLUGIN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
  inboxFailureAcknowledgeResponseSchema,
  inboxFailureListResponseSchema,
  threadWorkSummarySchema,
  turnScope,
} from "@omnyo/domain";
import { and, eq } from "drizzle-orm";
import { parseStoredTurnRequestEvent } from "../../src/services/threads/thread-events.js";
import { acquireThreadContinuationAdmission } from "../../src/services/threads/thread-continuation-admission.js";
import {
  insertConditions,
  insertFailure,
  insertTurnMark,
  insertWait,
} from "../../src/services/inbox/store.js";
import { startProducer } from "../../src/services/inbox/engine.js";
import { describe, expect, it } from "vitest";
import { failThreadProvisioning } from "../../src/services/threads/thread-provisioning-environment.js";
import {
  advanceThreadProvisioning,
  requestThreadProvision,
} from "../../src/services/threads/thread-provisioning.js";
import { textInput } from "../helpers/prompt-input.js";
import { buildTurnHeaderEvents } from "../helpers/timeline-scenario.js";
import { seedThread } from "../helpers/seed.js";
import { runInboxSweep } from "../../src/services/inbox/sweep.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import {
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  agentRequest,
  endTurn,
  entryOf,
  ownerSend,
  pendingSubmitCount,
  postDaemonEvents,
  ownerRequest,
  type InboxWorld,
  type RunningTurn,
  seedChat,
  seedInboxWorld,
  snapshot,
  startSubmittedTurn,
} from "./inbox-driver.js";

interface FailureFixture {
  world: InboxWorld;
  parentId: string;
  childId: string;
  failureId: string;
  requestId: string;
  turn: RunningTurn;
}

async function seedFailure(
  harness: TestAppHarness,
  status: "failed" | "interrupted" = "interrupted",
): Promise<FailureFixture> {
  const world = seedInboxWorld(harness, "host-failure-ack");
  const parent = seedChat(world);
  const child = seedChat(world, { parentThreadId: parent.id });
  await ownerSend(world, child.id, "Prepare the change");
  const turn = await startSubmittedTurn(world, child.id);
  await postDaemonEvents(world, [
    {
      threadId: child.id,
      event: {
        type: "item/completed",
        threadId: child.id,
        providerThreadId: world.providerThreadIds.get(child.id) ?? "",
        scope: turnScope(turn.turnId),
        item: {
          type: "agentMessage",
          id: "retained-output",
          text: "Preparation is preserved.",
        },
      },
    },
  ]);
  await endTurn(world, turn, status);
  await runInboxSweep(harness.deps, Date.now() + 31_000);

  const failure = harness.db
    .select()
    .from(threadFailures)
    .where(eq(threadFailures.threadId, child.id))
    .get();

  if (failure === undefined) throw new Error("Missing failure");

  return {
    world,
    parentId: parent.id,
    childId: child.id,
    failureId: failure.id,
    requestId: turnRequestId(harness, child.id, turn.turnId),
    turn,
  };
}

function turnRequestId(
  harness: TestAppHarness,
  threadId: string,
  turnId: string,
) {
  const stored = getStoredTurnRequestEventForTurn(harness.db, {
    threadId,
    turnId,
  });

  if (stored === null) throw new Error("Missing stored request");

  return parseStoredTurnRequestEvent(stored).requestId;
}

function acknowledge(
  fixture: FailureFixture,
  caller = fixture.parentId,
  turnId = fixture.turn.turnId,
) {
  return agentRequest(
    fixture.world,
    caller,
    `/threads/${fixture.childId}/failures/${fixture.failureId}/acknowledge`,
    {
      turnId,
      reason: "Preparation was completed and verified by the parent.",
    },
  );
}

function rows(harness: TestAppHarness) {
  return {
    failures: harness.db.select().from(threadFailures).all(),
    receipts: harness.db.select().from(threadReceipts).all(),
    history: harness.db.select().from(events).all(),
    inputs: harness.db.select().from(threadOwnerInputs).all(),
  };
}

describe("Stop while a turn is starting", () => {
  it("records an owner Stop issued before turn/started as stopped, not failed", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-stop-while-starting");
      const chat = seedChat(world);
      await ownerSend(world, chat.id, "Ship it quickly");
      let stopResponse: Promise<Response> | null = null;

      const turn = await startSubmittedTurn(world, chat.id, {
        beforeTurnStarted: async () => {
          stopResponse = Promise.resolve(
            harness.app.request(`/api/v1/threads/${chat.id}/stop`, {
              method: "POST",
            }),
          );
          await waitForQueuedCommand(
            harness,
            ({ command }) =>
              command.type === "thread.stop" && command.threadId === chat.id,
          );
        },
      });

      await endTurn(world, turn, "interrupted");

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === chat.id,
      );

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopResponse!).status).toBe(200);
      await runInboxSweep(harness.deps, Date.now() + 31_000);

      expect(
        harness.db
          .select()
          .from(threadFailures)
          .where(eq(threadFailures.threadId, chat.id))
          .all(),
      ).toEqual([]);
      expect(entryOf(await snapshot(world), chat.id)?.state).not.toBe("failed");
    });
  });
});

describe("exact failure acknowledgment on the real server", () => {
  it("lets a parent retire an exact pre-turn setup failure without replaying or completing the work", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-setup-failure");
      const parent = seedChat(world);

      const child = seedThread(harness.deps, {
        projectId: world.projectId,
        environmentId: world.environmentId,
        parentThreadId: parent.id,
        status: "starting",
      });

      const recordRequest = (turn: number, sequence: number) => {
        const [request] = buildTurnHeaderEvents({
          turn,
          turnId: `turn_${turn}`,
        });

        if (!request) throw new Error("Missing request");
        insertEvents(harness.db, harness.deps.hub, [
          { ...request, threadId: child.id, sequence },
        ]);
      };

      recordRequest(1, 1);
      failThreadProvisioning(harness.deps, {
        thread: child,
        environmentId: world.environmentId,
        detail: "Workspace setup failed",
      });
      const [failure] = rows(harness).failures;

      if (!failure) throw new Error("Missing setup failure");
      expect(failure).toMatchObject({
        turnId: null,
        requestId: null,
        state: "deciding",
        errorCode: "thread_provisioning_failed",
      });

      const retire = (actor = parent.id) =>
        agentRequest(
          world,
          actor,
          `/threads/${child.id}/failures/${failure.id}/acknowledge`,
          { turnId: null, reason: "Parent retained the unfinished task." },
        );

      expect((await retire()).status).toBe(409);
      await runInboxSweep(harness.deps, Date.now() + 31_000);
      const before = rows(harness);
      expect(before.failures[0]?.state).toBe("actionable");

      const readParent = async () =>
        threadWorkSummarySchema.parse(
          await (
            await harness.app.request(`/api/v1/threads/${parent.id}/work`)
          ).json(),
        );

      expect((await readParent()).failures).toContainEqual(
        expect.objectContaining({
          code: "child-failed",
          failureId: failure.id,
        }),
      );

      expect((await retire(child.id)).status).toBe(403);
      expect((await retire()).status).toBe(200);
      const after = rows(harness);
      expect(after.history).toEqual(before.history);
      expect(after.inputs).toEqual(before.inputs);
      expect(after.failures[0]).toMatchObject({
        state: "resolved",
        resolvedBy: "acknowledged",
      });
      expect(after.receipts.at(-1)).toMatchObject({
        outcomeRef: failure.id,
        handledAt: expect.any(Number),
        summary: expect.stringContaining(
          "Parent retained the unfinished task.",
        ),
      });
      expect(getThread(harness.db, child.id)?.status).toBe("idle");
      expect((await readParent()).failures).toEqual([]);
      expect(entryOf(await snapshot(world), parent.id)?.state).not.toBe(
        "failed",
      );
      expect(pendingSubmitCount(world, child.id)).toBe(0);
      expect(await (await retire()).json()).toMatchObject({
        acknowledged: false,
      });
      expect(rows(harness)).toEqual(after);
      recordRequest(2, 100);
      expect((await retire()).status).toBe(409);
    });
  });

  it("lets the owner dismiss only the matching failed start before the first turn", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-start-failure");
      const parent = seedChat(world);

      const child = seedThread(harness.deps, {
        projectId: world.projectId,
        environmentId: world.environmentId,
        parentThreadId: parent.id,
        status: "starting",
      });

      requestThreadProvision(harness.deps, {
        author: { initiator: "user", senderThreadId: null },
        environmentIntent: {
          type: "reuse",
          environmentId: world.environmentId,
        },
        execution: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          source: "client/turn/requested",
        },
        fork: null,
        input: textInput("Check setup"),
        startedOnBehalfOf: null,
        thread: child,
        titleProvided: true,
      });
      await advanceThreadProvisioning(harness.deps, { threadId: child.id });

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === child.id,
      );

      await reportQueuedCommandError(harness, start, {
        errorCode: "command_failed",
        errorMessage: "Could not find the Codex CLI",
      });
      await runInboxSweep(harness.deps, Date.now() + 31_000);
      const before = rows(harness);
      const [failure] = before.failures;

      if (!failure) throw new Error("Missing start failure");
      expect(failure).toMatchObject({
        turnId: null,
        errorCode: "command_failed",
        state: "actionable",
      });

      const dismiss = () =>
        ownerRequest(
          world,
          `/threads/${child.id}/failures/${failure.id}/acknowledge`,
          { turnId: null, reason: "Dismissed in Glance" },
        );

      const changeRequest = (requestId: string | null) =>
        harness.db
          .update(threadFailures)
          .set({ requestId })
          .where(eq(threadFailures.id, failure.id))
          .run();

      changeRequest("other-request");
      expect((await dismiss()).status).toBe(409);
      changeRequest(failure.requestId);
      const response = await dismiss();
      expect(response.status, await response.text()).toBe(200);
      const after = rows(harness);
      expect(after.history).toEqual(before.history);
      expect(after.inputs).toEqual(before.inputs);
      expect(after.failures[0]?.resolvedBy).toBe("acknowledged");
      expect(getThread(harness.db, child.id)?.status).toBe("idle");
      expect(entryOf(await snapshot(world), parent.id)?.state).not.toBe(
        "failed",
      );
      expect(pendingSubmitCount(world, child.id)).toBe(0);
    });
  });

  it("acknowledges an idle child's obsolete interruption without replay or lost history", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      const { world, childId, turn, failureId } = fixture;

      expect(getThread(harness.db, childId)?.status).toBe("idle");

      const listed = await harness.app.request(
        `/api/v1/threads/${childId}/failures`,
      );

      expect(listed.status).toBe(200);
      expect(
        inboxFailureListResponseSchema.parse(await listed.json()).failures,
      ).toEqual([
        expect.objectContaining({
          id: failureId,
          state: "actionable",
          requestId: fixture.requestId,
        }),
      ]);
      const before = rows(harness);
      const response = await acknowledge(fixture);
      expect(response.status).toBe(200);
      expect(
        inboxFailureAcknowledgeResponseSchema.parse(await response.json()),
      ).toMatchObject({
        failure: {
          id: failureId,
          turnId: turn.turnId,
          requestId: fixture.requestId,
          state: "resolved",
          resolvedBy: "acknowledged",
        },
        acknowledged: true,
      });
      const after = rows(harness);
      expect(after.history).toEqual(before.history);
      expect(after.inputs).toEqual(before.inputs);
      expect(after.receipts).toHaveLength(before.receipts.length + 1);
      expect(after.receipts.at(-1)).toMatchObject({
        outcomeRef: failureId,
        summary: expect.stringContaining(
          "Preparation was completed and verified by the parent.",
        ),
        handledAt: expect.any(Number),
      });
      expect(after.failures[0]).toMatchObject({
        turnId: turn.turnId,
        state: "resolved",
        reason: "The turn was interrupted without a recorded reason.",
        errorCode: "turn_interrupted_unknown",
      });
      expect(getThread(harness.db, childId)?.status).toBe("idle");
      expect(pendingSubmitCount(world, childId)).toBe(0);
      const repeated = await acknowledge(fixture);
      expect(repeated.status).toBe(200);
      expect(
        inboxFailureAcknowledgeResponseSchema.parse(await repeated.json())
          .acknowledged,
      ).toBe(false);
      expect(rows(harness)).toEqual(after);
    });
  });

  it("settles an inactive failed child and removes its inherited failure without replay", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness, "failed");
      const { world, childId, parentId, turn, failureId } = fixture;

      const readWork = async (threadId: string) => {
        const response = await harness.app.request(
          `/api/v1/threads/${threadId}/work`,
        );

        expect(response.status).toBe(200);

        return threadWorkSummarySchema.parse(await response.json());
      };

      expect(getThread(harness.db, childId)?.status).toBe("error");
      expect((await readWork(childId)).failures).toContainEqual(
        expect.objectContaining({
          code: "run-failed",
          text: "Provider overloaded",
          sourceId: childId,
          failureId,
          turnId: turn.turnId,
        }),
      );
      const parentBefore = await readWork(parentId);
      expect(parentBefore.failures).toContainEqual(
        expect.objectContaining({
          code: "child-failed",
          sourceId: childId,
        }),
      );
      expect(parentBefore.waits).not.toContainEqual(
        expect.objectContaining({ id: childId }),
      );
      const before = rows(harness);

      const originalFailure = before.failures.find(
        (failure) => failure.id === failureId,
      );

      expect(originalFailure).toMatchObject({
        state: "actionable",
        turnId: turn.turnId,
        requestId: fixture.requestId,
        reason: "Provider overloaded",
        retryQueuedMessageId: null,
        decisionDeadline: null,
      });
      expect(pendingSubmitCount(world, childId)).toBe(0);
      const startedTurns = world.turnCounter.value;

      const response = await acknowledge(fixture);
      expect(response.status).toBe(200);
      expect(
        inboxFailureAcknowledgeResponseSchema.parse(await response.json()),
      ).toMatchObject({
        failure: {
          id: failureId,
          turnId: turn.turnId,
          requestId: fixture.requestId,
          state: "resolved",
          resolvedBy: "acknowledged",
        },
        acknowledged: true,
      });
      const after = rows(harness);
      expect(after.history).toEqual(before.history);
      expect(after.inputs).toEqual(before.inputs);
      expect(after.failures).toEqual([
        expect.objectContaining({
          ...originalFailure,
          state: "resolved",
          resolvedBy: "acknowledged",
          resolvedAt: expect.any(Number),
          updatedAt: expect.any(Number),
        }),
      ]);
      expect(after.receipts).toHaveLength(before.receipts.length + 1);
      expect(after.receipts.at(-1)).toMatchObject({
        threadId: childId,
        rootThreadId: parentId,
        outcomeRef: failureId,
        summary: expect.stringContaining(
          "Preparation was completed and verified by the parent.",
        ),
        handledAt: expect.any(Number),
      });

      for (const receipt of before.receipts)
        expect(after.receipts).toContainEqual({
          ...receipt,
          ...(receipt.id === originalFailure?.receiptId
            ? { handledAt: expect.any(Number) }
            : {}),
        });
      expect(getThread(harness.db, childId)?.status).toBe("idle");
      expect((await readWork(childId)).failures).toEqual([]);
      const parentAfter = await readWork(parentId);
      expect(parentAfter.failures).not.toContainEqual(
        expect.objectContaining({ sourceId: childId }),
      );
      expect(parentAfter.waits).not.toContainEqual(
        expect.objectContaining({ id: childId }),
      );
      expect(pendingSubmitCount(world, childId)).toBe(0);
      expect(world.turnCounter.value).toBe(startedTurns);

      const repeated = await acknowledge(fixture);
      expect(repeated.status).toBe(200);
      expect(
        inboxFailureAcknowledgeResponseSchema.parse(await repeated.json())
          .acknowledged,
      ).toBe(false);
      expect(rows(harness)).toEqual(after);
      expect(getThread(harness.db, childId)?.status).toBe("idle");
      expect(pendingSubmitCount(world, childId)).toBe(0);
      expect(world.turnCounter.value).toBe(startedTurns);
    });
  });

  it("lists only failure identity and status metadata and permits the owner", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);

      const listed = await harness.app.request(
        `/api/v1/threads/${fixture.childId}/failures`,
      );

      expect(listed.status).toBe(200);
      const body: unknown = await listed.json();
      const parsed = inboxFailureListResponseSchema.parse(body);
      expect(body).toEqual(parsed);
      expect(parsed.failures).toEqual([
        {
          id: fixture.failureId,
          threadId: fixture.childId,
          turnId: fixture.turn.turnId,
          requestId: fixture.requestId,
          state: "actionable",
          reason: "The turn was interrupted without a recorded reason.",
          resolvedBy: null,
        },
      ]);

      const response = await ownerRequest(
        fixture.world,
        `/threads/${fixture.childId}/failures/${fixture.failureId}/acknowledge`,
        { turnId: fixture.turn.turnId, reason: "Verified obsolete." },
      );

      expect(response.status).toBe(200);
    });
  });

  it("permits the existing root and immediate parent, including lifecycle-owned children", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);

      const middle = seedChat(fixture.world, {
        parentThreadId: fixture.parentId,
      });

      harness.db
        .update(threads)
        .set({ parentThreadId: null, lifecycleOwnerThreadId: middle.id })
        .where(eq(threads.id, fixture.childId))
        .run();
      expect((await acknowledge(fixture, fixture.parentId)).status).toBe(200);
      expect((await acknowledge(fixture, middle.id)).status).toBe(200);
    });
  });

  it("rejects self, unrelated chats and plugin callers without an owner fallback", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      const foreign = seedChat(fixture.world);
      const before = rows(harness);

      for (const caller of [fixture.childId, foreign.id, "thr_missing"]) {
        expect((await acknowledge(fixture, caller)).status).toBe(403);

        const listed = await harness.app.request(
          `/api/v1/threads/${fixture.childId}/failures`,
          { headers: { [INBOX_CALLER_THREAD_HEADER]: caller } },
        );

        expect(listed.status).toBe(403);
      }

      const plugin = await harness.app.request(
        `/api/v1/threads/${fixture.childId}/failures/${fixture.failureId}/acknowledge`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_PLUGIN_HEADER]: "test-plugin",
          },
          body: JSON.stringify({
            turnId: fixture.turn.turnId,
            reason: "Plugin must not become owner.",
          }),
        },
      );

      expect(plugin.status).toBe(403);
      expect(rows(harness)).toEqual(before);
    });
  });

  it("rejects mismatched turns, missing turn binding and request mismatches", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      let before = rows(harness);

      const noTurn = await agentRequest(
        fixture.world,
        fixture.parentId,
        `/threads/${fixture.childId}/failures/${fixture.failureId}/acknowledge`,
        { turnId: null, reason: "Wrong identity." },
      );

      expect(noTurn.status).toBe(409);
      expect(
        (await acknowledge(fixture, fixture.parentId, "turn-other")).status,
      ).toBe(409);
      expect(rows(harness)).toEqual(before);
      harness.db
        .update(threadFailures)
        .set({ requestId: "request-other" })
        .where(eq(threadFailures.id, fixture.failureId))
        .run();
      before = rows(harness);
      expect((await acknowledge(fixture)).status).toBe(409);
      expect(rows(harness)).toEqual(before);
      harness.db
        .update(threadFailures)
        .set({ requestId: null, turnId: "turn-missing" })
        .where(eq(threadFailures.id, fixture.failureId))
        .run();
      before = rows(harness);
      expect(
        (await acknowledge(fixture, fixture.parentId, "turn-missing")).status,
      ).toBe(409);
      expect(rows(harness)).toEqual(before);
    });
  });

  it("never binds a legacy null request to a newer unrelated stored request", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      harness.db
        .update(threadFailures)
        .set({ requestId: null })
        .where(eq(threadFailures.id, fixture.failureId))
        .run();

      const stored = getStoredTurnRequestEventForTurn(harness.db, {
        threadId: fixture.childId,
        turnId: fixture.turn.turnId,
      });

      if (stored === null) throw new Error("Missing stored request");

      const original = harness.db
        .select()
        .from(events)
        .where(
          and(
            eq(events.sequence, stored.sequence),
            eq(events.threadId, fixture.childId),
          ),
        )
        .get();

      if (original === undefined) throw new Error("Missing stored event");
      harness.db
        .insert(events)
        .values({
          ...original,
          id: "new-request-event",
          sequence: 1000,
          data: original.data.replaceAll(
            parseStoredTurnRequestEvent(stored).requestId,
            "req_newer",
          ),
        })
        .run();
      const before = rows(harness);
      expect((await acknowledge(fixture)).status).toBe(409);
      expect(rows(harness)).toEqual(before);
    });
  });

  it("rejects a replacement failure even after an idempotent acknowledgment", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      expect((await acknowledge(fixture)).status).toBe(200);
      insertFailure(harness.db, {
        threadId: fixture.childId,
        turnId: fixture.turn.turnId,
        requestId: null,
        waitId: null,
        state: "actionable",
        reason: "A new failure",
        decisionDeadline: null,
        now: Date.now() + 60_000,
      });
      const before = rows(harness);
      expect((await acknowledge(fixture)).status).toBe(409);
      expect(rows(harness)).toEqual(before);
    });
  });

  it.each(["active", "starting", "stopping", "pending"] as const)(
    "refuses %s targets without mutation",
    async (status) => {
      await withTestHarness(async (harness) => {
        const fixture = await seedFailure(harness);
        harness.db
          .update(threads)
          .set({ status })
          .where(eq(threads.id, fixture.childId))
          .run();
        const before = rows(harness);
        expect((await acknowledge(fixture)).status).toBe(409);
        expect(rows(harness)).toEqual(before);
      });
    },
  );

  it.each(["idle", "error"] as const)(
    "refuses a live stored turn even if the chat status is stale %s",
    async (status) => {
      await withTestHarness(async (harness) => {
        const fixture = await seedFailure(harness);
        await postDaemonEvents(fixture.world, [
          {
            threadId: fixture.childId,
            event: {
              type: "turn/started",
              threadId: fixture.childId,
              providerThreadId:
                fixture.world.providerThreadIds.get(fixture.childId) ?? "",
              scope: turnScope("turn-new-active"),
            },
          },
        ]);
        harness.db
          .update(threads)
          .set({ status })
          .where(eq(threads.id, fixture.childId))
          .run();
        const before = rows(harness);
        expect((await acknowledge(fixture)).status).toBe(409);
        expect(rows(harness)).toEqual(before);
      });
    },
  );

  it.each(["deciding", "held", "resolved"] as const)(
    "refuses a failure in %s state",
    async (state) => {
      await withTestHarness(async (harness) => {
        const fixture = await seedFailure(harness);
        harness.db
          .update(threadFailures)
          .set({ state, resolvedBy: state === "resolved" ? "turn" : null })
          .where(eq(threadFailures.id, fixture.failureId))
          .run();
        const before = rows(harness);
        expect((await acknowledge(fixture)).status).toBe(409);
        expect(rows(harness)).toEqual(before);
      });
    },
  );

  it.each(["inline", "retry", "continuation"] as const)(
    "refuses queued %s work",
    async (payloadKind) => {
      await withTestHarness(async (harness) => {
        const fixture = await seedFailure(harness);
        harness.db
          .insert(queuedThreadMessages)
          .values({
            id: "queued-work",
            threadId: fixture.childId,
            content: "[]",
            model: "test",
            reasoningLevel: "medium",
            permissionMode: "auto",
            serviceTier: "default",
            payloadKind,
            sortKey: "a",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
          .run();
        const before = rows(harness);
        expect((await acknowledge(fixture)).status).toBe(409);
        expect(rows(harness)).toEqual(before);
      });
    },
  );

  it.each([
    "question",
    "interaction",
    "callback",
    "wait",
    "producer",
    "mark",
    "continuation",
  ] as const)("refuses open %s work", async (kind) => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      const now = Date.now();
      let release: (() => void) | null = null;

      if (kind === "question")
        harness.db
          .insert(threadQuestions)
          .values({
            id: "question",
            threadId: fixture.childId,
            revision: 1,
            question: "{}",
            mode: "required",
            state: "open",
            createdAt: now,
            updatedAt: now,
          })
          .run();

      if (kind === "interaction")
        harness.db
          .insert(pendingInteractions)
          .values({
            id: "interaction",
            threadId: fixture.childId,
            status: "pending",
            payload: "{}",
            createdAt: now,
            updatedAt: now,
          })
          .run();

      if (kind === "callback") {
        const wait = insertWait(harness.db, {
          threadId: fixture.childId,
          key: `callback:${fixture.parentId}`,
          generation: 1,
          kind: "chat",
          status: "live",
          readiness: "all",
          createdBy: "agent",
          automationId: null,
          ownerAccepted: false,
          forText: "Pending reply",
          resumeText: null,
          marker: "[omnyo wait callback]",
          deadline: now + 60_000,
          chainStartAt: now,
          nextCheckAt: null,
          checkIntervalMs: null,
          reminderAt: null,
          questionId: null,
          questionRevision: null,
          coversReceiptIds: [],
          proposalKind: null,
          afterWaitId: null,
          now,
        });

        insertConditions(harness.db, wait.id, [
          {
            key: `chat:${fixture.parentId}`,
            kind: "chat",
            target: fixture.parentId,
            label: "Parent",
            afterSeq: 0,
          },
        ]);
      }

      if (kind === "wait")
        expect(
          (
            await agentRequest(
              fixture.world,
              fixture.childId,
              `/threads/${fixture.childId}/waits`,
              {
                key: "pending-check",
                for: "External evidence",
                check: { what: "Evidence arrives", at: now + 60_000 },
              },
            )
          ).status,
        ).toBe(200);

      if (kind === "producer")
        startProducer(harness.db, {
          threadId: fixture.childId,
          kind: "goal",
          pluginId: "test-plugin",
          label: "Active job",
          now,
        });

      if (kind === "mark")
        insertTurnMark(harness.db, {
          threadId: fixture.childId,
          turnId: "turn-other",
          waitId: null,
          waitGeneration: null,
          evaluation: false,
          now,
        });

      if (kind === "continuation")
        release = acquireThreadContinuationAdmission(fixture.childId);
      const before = rows(harness);

      try {
        expect((await acknowledge(fixture)).status).toBe(409);
        expect(rows(harness)).toEqual(before);
      } finally {
        release?.();
      }
    });
  });

  it("validates the bounded reason and turn at the route boundary", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness);
      const before = rows(harness);

      for (const body of [
        { turnId: fixture.turn.turnId, reason: " " },
        { turnId: fixture.turn.turnId, reason: "x".repeat(1001) },
        { turnId: "", reason: "Verified." },
      ]) {
        expect(
          (
            await ownerRequest(
              fixture.world,
              `/threads/${fixture.childId}/failures/${fixture.failureId}/acknowledge`,
              body,
            )
          ).status,
        ).toBe(400);
      }

      expect(rows(harness)).toEqual(before);
    });
  });

  it("excludes handledChildThreadIds failures and surfaces plugin waits in Inbox while keeping child failures intact", async () => {
    await withTestHarness(async (harness) => {
      const fixture = await seedFailure(harness, "failed");
      const { world, parentId, childId, failureId } = fixture;

      const sibling = seedChat(world, { parentThreadId: parentId });
      await ownerSend(world, sibling.id, "Check earlier step");
      const siblingTurn = await startSubmittedTurn(world, sibling.id);
      await endTurn(world, siblingTurn, "completed");

      const beforeEntry = entryOf(await snapshot(world), parentId);
      expect(beforeEntry?.state).toBe("failed");
      expect(beforeEntry?.view).toBe("inbox");

      const published = await harness.app.request(
        `/api/v1/threads/${parentId}/work`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            pluginId: "release:state-machines",
            contribution: {
              kind: "signals",
              signals: {
                complete: true,
                validUntil: Date.now() + 600_000,
                activity: [],
                waits: [
                  {
                    id: "ent_watch",
                    reason: "Watch Sentry",
                    actor: {
                      kind: "external",
                      id: "ins_1",
                      label: "Omnyo Sentry Auto-Solve",
                    },
                  },
                ],
                failures: [],
                postponement: null,
                handledChildThreadIds: [childId],
                notices: [
                  {
                    id: "sm-skip:inv_1",
                    severity: "warning",
                    code: "step-skipped",
                    title: "OMNYO-N · Replicate bug skipped",
                    text: "Provider overloaded",
                    sourceId: childId,
                  },
                ],
              },
            },
          }),
        },
      );

      expect(published.status).toBe(200);

      const afterEntry = entryOf(await snapshot(world), parentId);
      expect(afterEntry?.view).toBe("waiting");
      expect(afterEntry?.state).toBe("waiting");
      expect(afterEntry?.reason.text).toBe("Watch Sentry");

      const childFailuresResponse = await harness.app.request(
        `/api/v1/threads/${childId}/failures`,
      );

      expect(childFailuresResponse.status).toBe(200);
      expect(
        inboxFailureListResponseSchema.parse(await childFailuresResponse.json())
          .failures,
      ).toContainEqual(
        expect.objectContaining({
          id: failureId,
          state: "actionable",
        }),
      );
    });
  });
});
