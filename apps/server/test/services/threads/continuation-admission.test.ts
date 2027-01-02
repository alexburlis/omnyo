import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  getLastStoredTurnRequestEvent,
  getThread,
  getThreadConversationSequences,
  listQueuedThreadMessages,
} from "@omnyo/db";
import { threadListEntrySchema, turnScope } from "@omnyo/domain";
import { composerPredictionsId } from "../../../src/services/threads/thread-completion.js";
import { setThreadWorkContributorStates } from "../../../src/services/threads/thread-work.js";
import { parseStoredTurnRequestEvent } from "../../../src/services/threads/thread-events.js";
import { buildThreadListEntry } from "../../../src/services/threads/thread-runtime-display.js";
import { acceptThreadSendRequest } from "../../../src/services/threads/thread-send-request.js";
import { withTestHarness } from "../../helpers/test-app.js";
import { seedThread, seedThreadIdentity } from "../../helpers/seed.js";
import {
  endTurn,
  ownerSend,
  pendingSubmitCount,
  postDaemonEvents,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../../inbox/inbox-driver.js";

it("observes an open goal on the public thread list and yields to newer owner input", async () => {
  const { predict } = await import(
    new URL("../../../../../scripts/supervisor/live.mjs", import.meta.url).href
  );

  const { measure } = await import(
    new URL("../../../../../scripts/supervisor/sample.mjs", import.meta.url)
      .href
  );

  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-observation");

    const { id } = seedThread(harness.deps, {
      projectId: world.projectId,
      environmentId: world.environmentId,
    });

    const providerThreadId = `provider-${id}`;
    seedThreadIdentity(harness.deps, {
      threadId: id,
      environmentId: world.environmentId,
      providerThreadId,
    });
    world.providerThreadIds.set(id, providerThreadId);
    setThreadWorkContributorStates(
      harness.db,
      () => new Map([[composerPredictionsId, true]]),
    );
    const goal = "Check the local fixture";
    let time = Date.now() - 1;
    await ownerSend(world, id, goal, "gpt-5");
    const turn = await startSubmittedTurn(world, id);
    await postDaemonEvents(world, [
      {
        threadId: id,
        event: {
          type: "item/completed",
          threadId: id,
          providerThreadId,
          scope: turnScope(turn.turnId),
          item: {
            type: "agentMessage",
            id: "progress",
            phase: "final_answer",
            text: "The last check is still open.",
          },
        },
      },
    ]);
    await endTurn(world, turn, "completed");

    const sourceSeq = getThreadConversationSequences(harness.db, [id])[id]
      ?.lastCompleted;

    const requestSeq = getLastStoredTurnRequestEvent(harness.db, id)?.sequence;
    const basis = buildThreadListEntry(harness.deps, id)?.work?.basis;

    if (!sourceSeq || !requestSeq || !basis)
      throw new Error("Unbound test turn");

    const response = await harness.app.request(`/api/v1/threads/${id}/work`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pluginId: composerPredictionsId,
        contribution: {
          kind: "assessment",
          assessment: {
            basis,
            contractVersion: 1,
            availability: "available",
            sourceSeq,
            text: null,
            noSuggestionReason: null,
            ask: null,
            waitingOn: null,
            recap: null,
            reason: "One check remains.",
            outcome: { kind: "open", owner: "agent" },
            archiveReady: false,
            objective: {
              goal,
              status: "ongoing",
              commitments: [
                {
                  requestSeq,
                  task: goal,
                  status: "open",
                  referenceSeq: null,
                  evidence: "",
                },
              ],
            },
          },
        },
      }),
    });

    expect(response.status).toBe(200);

    const reader = {
      async list(thread: string) {
        expect(thread).toBe(id);

        const result = await harness.app.request(
          `/api/v1/threads?threadIds=${thread}`,
        );

        expect(result.status).toBe(200);

        return threadListEntrySchema.array().parse(await result.json());
      },
    };

    const [listed] = await reader.list(id);
    expect(listed.work).toMatchObject({ continuationCandidate: true });
    const detail = await harness.app.request(`/api/v1/threads/${id}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ work: listed.work });
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(listQueuedThreadMessages(harness.db, id)).toHaveLength(0);

    const report = await measure(
      harness.db.$client,
      (thread: string, seq: number) => predict(reader, thread, seq),
      60,
      {
        now: () => time,
        wait: async (ms: number) => {
          time += ms;
        },
      },
    );

    expect(report).toMatchObject({
      paired: 1,
      proposedChats: 1,
      proposalChecks: { missing: 1 },
      feedback: { propose: { noNext: 1 } },
    });
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(listQueuedThreadMessages(harness.db, id)).toHaveLength(0);
    await ownerSend(world, id, "Pause until the second fixture arrives");
    const [paused] = await reader.list(id);
    expect(paused.work).toMatchObject({ continuationCandidate: false });
    expect(await predict(reader, id, sourceSeq)).toBeNull();
    expect(pendingSubmitCount(world, id)).toBe(1);
  });
});

it("checks a follow-up at append, rolls back a stale claim and admits a single concurrent request", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-follow-up");
    const agent = seedChat(world);
    const target = seedChat(world);
    const id = target.id;

    const snapshot = () => {
      const row = buildThreadListEntry(harness.deps, id);

      if (!row?.work) throw new Error("Missing work summary");

      return {
        revision: row.work.revision,
        basis: row.work.basis,
        producerEpoch: row.work.producerEpoch,
        status: row.status,
        environmentId: row.environmentId,
        queuedWork: row.queuedWork,
      };
    };

    const last = () => {
      const row = getLastStoredTurnRequestEvent(harness.db, id);

      if (!row) throw new Error("Missing stored request");

      return row;
    };

    const owner = async (text: string) => {
      await ownerSend(world, id, text);
      await endTurn(world, await startSubmittedTurn(world, id), "completed");
    };

    harness.db.run(
      sql`CREATE TEMP TABLE follow_up_receipts (request_id TEXT PRIMARY KEY)`,
    );

    const receipts = () =>
      harness.db.all<{ request_id: string }>(
        sql`SELECT request_id FROM follow_up_receipts`,
      );

    const submit = async (expected: ReturnType<typeof snapshot>) => {
      const thread = getThread(harness.db, id);

      if (!thread) throw new Error("Missing chat");

      return acceptThreadSendRequest(harness.deps, {
        thread,
        actor: { kind: "thread", threadId: agent.id },
        payload: {
          senderThreadId: agent.id,
          input: [
            { type: "text", text: "Check the local fixture.", mentions: [] },
          ],
          mode: "start",
        },
        beforeRequestAppend: (tx, requestId) => {
          tx.run(sql`INSERT INTO follow_up_receipts VALUES (${requestId})`);
          const actual = snapshot();

          if (
            actual.status !== "idle" ||
            actual.queuedWork !== "none" ||
            expected.basis !== actual.basis ||
            expected.revision !== actual.revision ||
            expected.producerEpoch !== actual.producerEpoch ||
            expected.environmentId !== actual.environmentId
          )
            throw new Error("Superseded review");
        },
      });
    };

    await owner("Check the first fixture");
    const reviewed = snapshot();
    expect(reviewed.status).toBe("idle");
    expect(reviewed.producerEpoch).toBeTruthy();
    await owner("Use the second fixture instead");

    const newer = snapshot(),
      newInput = last().sequence;

    expect(newer.status).toBe("idle");
    expect(newer.producerEpoch).not.toEqual(reviewed.producerEpoch);
    await expect(submit(reviewed)).rejects.toThrow("Superseded review");
    expect(receipts()).toEqual([]);
    expect(last().sequence).toBe(newInput);
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(listQueuedThreadMessages(harness.db, id)).toHaveLength(0);
    expect(snapshot()).toEqual(newer);
    const attempts = await Promise.allSettled([submit(newer), submit(newer)]);

    const accepted = attempts.filter(
      (attempt) => attempt.status === "fulfilled",
    );

    expect(accepted).toHaveLength(1);
    expect(attempts.find((a) => a.status === "rejected")?.reason).toMatchObject(
      { status: 409 },
    );
    expect(accepted[0]?.value.delivery).toBe("sent");
    expect(pendingSubmitCount(world, id)).toBe(1);
    expect(listQueuedThreadMessages(harness.db, id)).toHaveLength(0);
    const request = parseStoredTurnRequestEvent(last());
    expect(request.senderThreadId).toBe(agent.id);
    expect(receipts()).toEqual([{ request_id: request.requestId }]);
    await endTurn(world, await startSubmittedTurn(world, id), "completed");
    await expect(submit(newer)).rejects.toThrow("Superseded review");
    expect(receipts()).toEqual([{ request_id: request.requestId }]);
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(listQueuedThreadMessages(harness.db, id)).toHaveLength(0);
  });
});
