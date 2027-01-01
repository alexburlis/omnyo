import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  getLastStoredTurnRequestEvent,
  getThread,
  listQueuedThreadMessages,
} from "@omnyo/db";
import { parseStoredTurnRequestEvent } from "../../../src/services/threads/thread-events.js";
import { buildThreadListEntry } from "../../../src/services/threads/thread-runtime-display.js";
import { acceptThreadSendRequest } from "../../../src/services/threads/thread-send-request.js";
import { withTestHarness } from "../../helpers/test-app.js";
import {
  endTurn,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../../inbox/inbox-driver.js";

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
