import {
  queuedThreadMessages,
  threadFailures,
  threadMoves,
  threadOwnerInputs,
  threadReceipts,
  threads,
  threadTurnMarks,
  threadWaitConditions,
  threadWaitResults,
  threadWaits,
  updateTerminalSession,
} from "@omnyo/db";
import { inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { inspectExplicitResults } from "../../src/services/inbox/explicit-dispatch.js";
import {
  getLatestMove,
  getWait,
  insertFailure,
  insertMove,
  updateWait,
} from "../../src/services/inbox/store.js";
import {
  registerWait,
  runInboxDueSweep,
} from "../../src/services/inbox/waits.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedQueuedMessage } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { planCutover } from "./cutover-driver.js";
import {
  enableWaits,
  finishJob,
  seedJob,
  yieldFor,
} from "./explicit-driver.js";
import {
  endTurn,
  ownerRequest,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
  type InboxWorld,
} from "./inbox-driver.js";

function legacy(
  world: InboxWorld,
  threadId: string,
  { met = false, owner = false } = {},
) {
  const { db } = world.harness;
  const job = seedJob(world, threadId);
  const key = "terminal-exit:" + job.id;
  const now = Date.now();

  if (met)
    updateTerminalSession(db, {
      scope: { kind: "terminal", terminalId: job.id },
      update: {
        kind: "exit",
        closeReason: "process-exit",
        exitedAt: now,
        exitCode: 7,
      },
    });

  const { wait } = registerWait(
    db,
    {
      threadId,
      key,
      events: [key],
      chats: [],
      forText: "Synthetic command",
      resume: "Read the job",
      by: now + 60_000,
      check: null,
      report: null,
      readiness: "all",
      after: null,
    },
    owner ? { kind: "owner" } : { kind: "thread", threadId },
    now,
  );

  return { wait, job };
}

function rows({ harness: { db } }: InboxWorld) {
  return {
    waits: db.select().from(threadWaits).orderBy(threadWaits.id).all(),
    conditions: db
      .select()
      .from(threadWaitConditions)
      .orderBy(threadWaitConditions.waitId, threadWaitConditions.conditionKey)
      .all(),
    results: db
      .select()
      .from(threadWaitResults)
      .orderBy(threadWaitResults.id)
      .all(),
    inputs: db
      .select()
      .from(threadOwnerInputs)
      .orderBy(threadOwnerInputs.id)
      .all(),
    marks: db
      .select()
      .from(threadTurnMarks)
      .orderBy(threadTurnMarks.threadId, threadTurnMarks.turnId)
      .all(),
    queue: db
      .select()
      .from(queuedThreadMessages)
      .orderBy(queuedThreadMessages.sortKey, queuedThreadMessages.id)
      .all(),
    moves: db.select().from(threadMoves).orderBy(threadMoves.id).all(),
    receipts: db.select().from(threadReceipts).orderBy(threadReceipts.id).all(),
    failures: db.select().from(threadFailures).orderBy(threadFailures.id).all(),
    archived: db
      .select({ id: threads.id, at: threads.archivedAt })
      .from(threads)
      .orderBy(threads.id)
      .all(),
  };
}

function observe({ harness: { db } }: InboxWorld) {
  db.$client.exec(`
    CREATE TEMP TABLE activity(kind TEXT);
    CREATE TEMP TRIGGER queued AFTER INSERT ON queued_thread_messages
      BEGIN INSERT INTO activity VALUES ('queued'); END;
    CREATE TEMP TRIGGER turns AFTER INSERT ON events
      WHEN NEW.type IN ('client/turn/requested','turn/input/accepted')
      BEGIN INSERT INTO activity VALUES (NEW.type); END;
  `);

  return () =>
    db.$client
      .prepare("SELECT kind FROM activity ORDER BY rowid")
      .pluck()
      .all();
}

async function sweep(world: InboxWorld, threadId: string) {
  const { deps } = world.harness;
  await runInboxDueSweep(deps, Date.now());
  await runQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
  await runQueuedMessageDispatch(deps, {
    kind: "time-reached",
    now: Date.now(),
  });
  await new Promise((resolve) => setImmediate(resolve));
}

it("quarantines both busy wakes without touching lookalike owner rows and reverses the exact links", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "cutover-busy");
    const { id } = seedChat(world);
    const { db, deps } = harness;
    await ownerSend(world, id, "Continue working");
    await startSubmittedTurn(world, id);
    const jobs = [legacy(world, id), legacy(world, id)];

    const queueOwner = (content: ReturnType<typeof textInput>) =>
      seedQueuedMessage(deps, {
        threadId: id,
        content,
        waitingOn: { kind: "time" },
        sendAt: Date.now() + 600_000,
      });

    const first = queueOwner(textInput("Owner message one"));

    for (const [i, job] of jobs.entries())
      await finishJob(world, job.job, i ? 7 : 0);

    const wakes = rows(world).queue.filter(
      (q) => q.requestedByInitiator === "system",
    );

    expect(wakes).toHaveLength(2);
    const last = queueOwner(JSON.parse(wakes[0]!.content));
    expect(last.content).toBe(wakes[0]!.content);

    const inspect = () =>
      inspectExplicitResults(
        db,
        deps,
        id,
        jobs.map(({ job }) => ({ kind: "terminal", id: job.id })),
      );

    const evidence = inspect();
    expect(evidence.results.map((r) => r.outcome)).toEqual([
      "succeeded",
      "failed",
    ]);
    const before = rows(world);

    const changes = () =>
      db.$client.prepare("SELECT total_changes()").pluck().get();

    const count = changes();
    const clients = [1, 0];
    const dry = planCutover(world, id, clients);
    expect(dry.convert()).toBe("legacy-client");
    expect(changes()).toBe(count);
    expect(rows(world)).toEqual(before);
    clients.pop();
    const plan = planCutover(world, id, clients);
    expect(
      plan.links.map((link) => [
        link.waitId,
        link.generation,
        link.queueId,
        link.owner,
      ]),
    ).toEqual(
      before.waits.map((w) => [
        w.id,
        w.generation,
        w.dispatchQueuedMessageId,
        { kind: "quarantine", id: w.id },
      ]),
    );
    expect(changes()).toBe(count);
    const traffic = observe(world);

    db.$client.exec(`
      CREATE TEMP TRIGGER interrupt_cutover BEFORE UPDATE ON thread_waits
      WHEN (SELECT count(*) FROM thread_waits WHERE migration_link IS NOT NULL) = 1
      BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END;
    `);
    expect(plan.convert).toThrow("fixture interruption");
    db.$client.exec("DROP TRIGGER interrupt_cutover");
    expect(rows(world)).toEqual(before);

    expect(plan.convert()).toBe("converted");
    const converted = rows(world);
    expect(converted.queue).toEqual([first, last]);
    expect(converted.inputs).toEqual(before.inputs);
    expect(converted.marks).toEqual(before.marks);
    expect(converted.conditions).toEqual(before.conditions);
    expect(converted.waits.map((w) => JSON.parse(w.migrationLink!))).toEqual(
      plan.links,
    );
    expect(
      converted.waits.every((w) => w.explicitPhase === "quarantined"),
    ).toBe(true);
    expect(converted.receipts.map((r) => r.waitId).sort()).toEqual(
      before.waits.map((w) => w.id),
    );
    expect(inspect()).toEqual(evidence);
    const second = changes();
    expect(planCutover(world, id, clients).convert()).toBe("unchanged");
    expect(changes()).toBe(second);
    expect(rows(world)).toEqual(converted);
    await sweep(world, id);
    expect(traffic()).toEqual([]);
    expect(pendingSubmitCount(world, id)).toBe(0);
    expect(plan.rollback()).toBe("rolled-back");
    expect(rows(world)).toEqual(before);
    expect(inspect()).toEqual(evidence);
    expect(traffic()).toEqual(["queued", "queued"]);

    const batch = planCutover(world, id, clients);
    db.update(queuedThreadMessages)
      .set({ claimToken: "fixture-batch", claimedAt: Date.now() })
      .where(
        inArray(
          queuedThreadMessages.id,
          wakes.map((w) => w.id),
        ),
      )
      .run();
    const claimed = rows(world);
    expect(batch.convert()).toBe("changed");
    expect(planCutover(world, id, clients).convert()).toBe("in-flight");
    expect(rows(world)).toEqual(claimed);
  });
});

it("blocks an unowned link and preserves a paused live wait and an unrelated owner cancellation", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "cutover-paused");
    const { id } = seedChat(world);
    const { db } = harness;
    const { wait } = legacy(world, id, { met: true });
    const manual = legacy(world, id, { owner: true }).wait;
    insertFailure(db, {
      threadId: id,
      turnId: null,
      requestId: null,
      waitId: null,
      state: "actionable",
      reason: "Paused",
      decisionDeadline: null,
      now: Date.now(),
    });

    const removed = await ownerRequest(world, "/inbox/act", {
      action: "cancel-wait",
      threadId: id,
      waitId: manual.id,
    });

    expect(removed.status).toBe(200);
    const move = getLatestMove(db)!;
    const plan = planCutover(world, id, [1]);
    expect(plan.links.find((l) => l.waitId === manual.id)).toMatchObject({
      owner: { kind: "legacy" },
      snapshots: [{ moveId: move.id, generation: manual.generation }],
    });
    const before = rows(world);
    expect(plan.convert()).toBe("converted");
    expect(getWait(db, wait.id)?.explicitPhase).toBe("quarantined");
    expect(rows(world).failures).toEqual(before.failures);
    const traffic = observe(world);
    const held = rows(world);

    const keep = await ownerRequest(world, "/inbox/act", {
      action: "keep-waiting",
      threadId: id,
      waitId: wait.id,
      displayedReceiptIds: [],
      until: Date.now() + 120_000,
    });

    expect(keep.status).toBe(404);
    expect(await keep.json()).toMatchObject({ code: "wait_not_found" });
    await sweep(world, id);
    expect(rows(world)).toEqual(held);
    expect(traffic()).toEqual([]);
    expect(
      (await ownerRequest(world, "/inbox/undo", { moveId: move.id })).status,
    ).toBe(200);
    expect(getWait(db, manual.id)).toMatchObject({
      status: "live",
      generation: manual.generation + 1,
    });
    expect(getWait(db, wait.id)?.explicitPhase).toBe("quarantined");

    const broken = seedChat(world);
    const old = legacy(world, broken.id).wait;

    const user = seedQueuedMessage(harness.deps, {
      threadId: broken.id,
      content: textInput("Wait"),
    });

    updateWait(
      db,
      old.id,
      {
        status: "dispatched",
        dispatchQueuedMessageId: user.id,
        dispatchKey: old.id + ":" + old.generation + ":resume",
      },
      Date.now(),
    );
    const corrupt = rows(world);
    expect(planCutover(world, broken.id, [1]).convert()).toBe("unowned");
    expect(rows(world)).toEqual(corrupt);
  });
});

it("retains the exact in-flight request, accepted turn and then completed history", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "cutover-turn");
    const { id } = seedChat(world);
    const { wait, job } = legacy(world, id);
    await finishJob(world, job);
    await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "turn.submit" && command.threadId === id,
    );
    const sent = getWait(harness.db, wait.id)!;
    expect(sent.dispatchRequestId).toBeTruthy();
    const traffic = observe(world);
    expect(planCutover(world, id, [1]).convert()).toBe("in-flight");
    const turn = await startSubmittedTurn(world, id);
    const accepted = planCutover(world, id, [1]);
    expect(accepted.links).toMatchObject([
      {
        waitId: wait.id,
        generation: wait.generation,
        requestId: sent.dispatchRequestId,
        owner: { kind: "turn", id: turn.turnId },
      },
    ]);
    expect(accepted.convert()).toBe("unchanged");
    await endTurn(world, turn, "completed");
    const done = rows(world);
    const history = planCutover(world, id, [1]);
    expect(history.links).toMatchObject([
      { owner: { kind: "history" }, requestId: sent.dispatchRequestId },
    ]);
    expect(history.convert()).toBe("converted");
    await sweep(world, id);
    expect(getWait(harness.db, wait.id)).toMatchObject({
      status: "closed",
      generation: wait.generation,
      dispatchRequestId: sent.dispatchRequestId,
    });
    expect(history.rollback()).toBe("rolled-back");
    expect(rows(world)).toEqual(done);
    expect(traffic()).toEqual(["turn/input/accepted"]);
  });
});

it.each(["pending", "accepted"] as const)(
  "reconciles one matching confirmed suspension on %s rollback",
  async (phase) => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "cutover-suspended");
      const { id } = seedChat(world);
      await ownerSend(world, id, "Collect the job");
      const turn = await startSubmittedTurn(world, id);
      const { wait, job } = legacy(world, id);
      enableWaits(world);

      const answer = await yieldFor(world, turn, [
        { kind: "terminal", id: job.id },
      ]);

      if (answer.kind !== "yielding") throw new Error("Missing suspension");
      const plan = planCutover(world, id, [1]);
      expect(plan.links).toMatchObject([
        {
          waitId: wait.id,
          generation: wait.generation,
          owner: {
            kind: "suspension",
            id: answer.waitId,
            generation: answer.generation,
          },
        },
      ]);
      const traffic = observe(world);
      expect(plan.convert()).toBe("converted");
      expect(planCutover(world, id, [1]).convert()).toBe("unchanged");

      if (phase === "pending") {
        expect(plan.rollback()).toBe("rolled-back");
        expect(getWait(harness.db, wait.id)).toEqual(wait);
        expect(getWait(harness.db, answer.waitId)).toMatchObject({
          explicitPhase: "closed",
          status: "closed",
        });
        expect(rows(world).inputs).toMatchObject([
          { state: "owed", reservedWaitId: null },
        ]);
        await sweep(world, id);
        expect(traffic()).toEqual([]);

        return;
      }

      await finishJob(world, job);
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === id,
      );
      expect(plan.rollback()).toBe("in-flight");
      const claimed = getWait(harness.db, answer.waitId)!;
      expect(claimed.dispatchRequestId).toBeTruthy();
      const resumed = await startSubmittedTurn(world, id);
      await endTurn(world, resumed, "completed");
      expect(plan.rollback()).toBe("rolled-back");
      await sweep(world, id);
      expect(rows(world).waits.every((w) => w.status === "closed")).toBe(true);
      expect(getWait(harness.db, answer.waitId)?.dispatchRequestId).toBe(
        claimed.dispatchRequestId,
      );
      expect(rows(world).marks.filter((m) => m.waitId)).toMatchObject([
        {
          turnId: resumed.turnId,
          waitId: answer.waitId,
          waitGeneration: answer.generation,
        },
      ]);
      expect(traffic()).toEqual([
        "client/turn/requested",
        "turn/input/accepted",
      ]);
      expect(pendingSubmitCount(world, id)).toBe(0);
    });
  },
);

it.each([
  ["cancel-wait", "before"],
  ["cancel-wait", "after"],
  ["archive", "before"],
  ["archive", "after"],
] as const)(
  "rejects %s undo saved %s conversion without partial restoration",
  async (action, side) => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "cutover-" + action + "-" + side);
      const { db } = harness;
      const { id } = seedChat(world);

      if (action === "archive") legacy(world, id, { owner: true });
      const { wait } = legacy(world, id, { met: true });
      expect(
        rows(world).conditions.find((c) => c.waitId === wait.id)?.state,
      ).toBe("met");

      const moved = await ownerRequest(world, "/inbox/act", {
        action,
        threadId: id,
        waitId: wait.id,
        displayedReceiptIds: [],
      });

      expect(moved.status).toBe(200);
      let move = getLatestMove(db)!;
      const plan = planCutover(world, id, [1]);
      expect(plan.links.find((l) => l.waitId === wait.id)?.snapshots).toEqual([
        {
          moveId: move.id,
          waitId: wait.id,
          generation: wait.generation,
          rootId: id,
        },
      ]);
      expect(plan.convert()).toBe("converted");
      expect(getWait(db, wait.id)?.explicitPhase).toBe("migrated");
      const traffic = observe(world);

      if (action === "cancel-wait") {
        const current = rows(world);

        const keep = await ownerRequest(world, "/inbox/act", {
          action: "keep-waiting",
          threadId: id,
          waitId: wait.id,
          displayedReceiptIds: [],
          until: Date.now() + 120_000,
        });

        expect(keep.status).toBe(404);
        expect(await keep.json()).toMatchObject({ code: "wait_not_found" });
        expect(rows(world)).toEqual(current);
      }

      if (side === "after") {
        const set = JSON.parse(move.writeSet);
        const slot = action === "archive" ? "waits" : "cancelledWaits";
        set[slot] = set[slot].map((w: { id: string }) =>
          w.id === wait.id ? getWait(db, wait.id) : w,
        );
        move = insertMove(db, {
          rootThreadId: id,
          kind: action,
          handledReceiptIds: [],
          writeSet: set,
          now: move.createdAt + 1,
        });
        expect(plan.rollback()).toBe("rolled-back");
        expect(getWait(db, wait.id)?.explicitPhase).toBeNull();
      }

      const before = rows(world);

      const undo = await ownerRequest(world, "/inbox/undo", {
        moveId: move.id,
      });

      expect(undo.status).toBe(409);
      expect(await undo.json()).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("wait has changed"),
      });
      expect(rows(world)).toEqual(before);
      await sweep(world, id);
      expect(rows(world)).toEqual(before);
      expect(pendingSubmitCount(world, id)).toBe(0);
      expect(traffic()).toEqual([]);
    });
  },
);
