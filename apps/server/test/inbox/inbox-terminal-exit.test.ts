import {
  archiveThread,
  listQueuedThreadMessages,
  setQueuedThreadMessageGroupBoundary,
  createTerminalSession,
  getLatestThreadSequence,
  getTerminalSession,
  getThread,
  queuedThreadMessages,
  threadWaitConditions,
  updateTerminalSession,
  type TerminalSessionRow,
} from "@omnyo/db";
import {
  INBOX_RETRY_DECISION_MS,
  inboxWaitRegisterResponseSchema,
  threadScope,
  threadWorkSummarySchema,
  turnScope,
  defaultFeatureFlags,
  type InboxWaitRegisterRequest,
  type Thread,
} from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  getWait,
  getOpenTurnMark,
  updateWait,
  listOpenFailures,
  listOpenWaits,
} from "../../src/services/inbox/store.js";
import { OWNER_AUDIENCE } from "../../src/ws/audience.js";
import { getTurnMark } from "../../src/services/inbox/chat-requests.js";
import { getExplicitClaim } from "../../src/services/inbox/explicit-dispatch.js";
import { onTurnInputAccepted } from "../../src/services/inbox/engine.js";
import { createClientTurnRequestId } from "../../src/services/threads/thread-events.js";
import { runInboxSweep } from "../../src/services/inbox/sweep.js";
import {
  registerTestHostRpcCapture,
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  listPendingEventKeys,
  linkDispatchedQueueRows,
  reportEvent,
  runInboxDueSweep,
} from "../../src/services/inbox/waits.js";
import {
  setMaintenanceFrozen,
  setServerMoveSnapshotFence,
} from "../../src/services/server-move/freeze-state.js";
import { TerminalSessionLifecycle } from "../../src/services/terminals/terminal-session-lifecycle.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { setPluginHookProvider } from "../../src/services/plugins/plugin-extension-bridge.js";
import {
  onDaemonSocketMessage,
  onDaemonSocketOpen,
} from "../../src/ws/daemon-protocol.js";
import { seedEvent, seedSession } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  acceptSteer,
  agentRequest,
  answerRetryHealthChecks,
  entryOf,
  ownerRequest,
  postDaemonEvents,
  snapshot,
  endTurn,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
  type InboxWorld,
} from "./inbox-driver.js";

const HOST_ID = "terminal-exit-host";

function seedTerminal(
  world: InboxWorld,
  thread: Thread,
  singleCommand = true,
  status: "running" | "starting" = "running",
): TerminalSessionRow {
  return createTerminalSession(world.harness.db, {
    cols: 120,
    rows: 32,
    daemonSessionId: world.sessionId,
    environmentId: world.environmentId,
    hostId: HOST_ID,
    initialCwd: "/tmp/synthetic-build",

    title: "Build",
    singleCommand,
    status,
    threadId: thread.id,
  });
}

function terminalWaitKey(terminal: TerminalSessionRow): string {
  return `terminal-exit:${terminal.id}`;
}

async function registerTerminalWait(
  world: InboxWorld,
  thread: Thread,
  terminal: TerminalSessionRow,
  options: {
    after?: string;
    by?: InboxWaitRegisterRequest["by"];
    key?: string;
    events?: string[];
    resume?: string;
  } = {},
) {
  const key = terminalWaitKey(terminal);

  return agentRequest(world, thread.id, `/threads/${thread.id}/waits`, {
    key,
    for: "Build finishes",
    events: [key],
    ...options,
  });
}

function deliverExit(
  world: InboxWorld,
  terminal: TerminalSessionRow,
  options: {
    sessionId?: string;
    hostId?: string;
    closeReason?: "user" | "process-exit";
    exitCode?: number | null;
  } = {},
): void {
  world.harness.deps.terminalSessions.handleDaemonTerminalMessage({
    hostId: options.hostId ?? HOST_ID,
    sessionId: options.sessionId ?? world.sessionId,
    message: {
      type: "terminal.exited",
      terminalId: terminal.id,
      closeReason: options.closeReason ?? "process-exit",
      exitCode: options.exitCode === undefined ? 0 : options.exitCode,
    },
  });
}

async function settleDispatch(world: InboxWorld): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await runQueuedMessageDispatch(world.harness.deps, {
    kind: "time-reached",
    now: Date.now(),
  });
  await new Promise((resolve) => setImmediate(resolve));
}

function storedResult(world: InboxWorld, waitId: string): string | null {
  return (
    world.harness.db
      .select()
      .from(threadWaitConditions)
      .where(eq(threadWaitConditions.waitId, waitId))
      .get()?.result ?? null
  );
}

async function submitExits(world: InboxWorld, thread: Thread, count: number) {
  const { db, deps } = world.harness;
  answerRetryHealthChecks(world);

  await ownerSend(world, thread.id, "Run the jobs");
  const turn = await startSubmittedTurn(world, thread.id);
  const ids: string[] = [];

  for (let i = 0; i < count; i++) {
    const terminal = seedTerminal(world, thread);
    const response = await registerTerminalWait(world, thread, terminal);

    const { wait } = inboxWaitRegisterResponseSchema.parse(
      await response.json(),
    );

    ids.push(wait.id);
    deliverExit(world, terminal);
    await settleDispatch(world);
  }

  if (count > 1) {
    const rows = listQueuedThreadMessages(db, thread.id);
    expect(rows).toHaveLength(count);
    expect(
      setQueuedThreadMessageGroupBoundary({
        db,
        notifier: deps.hub,
        threadId: thread.id,
        expectedGroupedPrefixQueuedMessageIds: rows.map((row) => row.id),
        groupBoundaryQueuedMessageId: rows[count - 1]!.id,
      }).kind,
    ).toBe("updated");
  }

  await endTurn(world, turn, "completed");
  await settleDispatch(world);
  expect(pendingSubmitCount(world, thread.id)).toBe(1);

  return ids;
}

async function rejectSubmit(world: InboxWorld, threadId: string) {
  const queued = await waitForQueuedCommand(
    world.harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === threadId,
  );

  if (queued.command.type !== "turn.submit") throw new Error("Missing wake");
  await reportQueuedCommandError(world.harness, queued, {
    errorCode: "unknown",
    errorMessage: "Synthetic preflight error",
  });

  return queued.command.requestId;
}

async function retrySubmit(
  world: InboxWorld,
  threadId: string,
  queued: boolean,
) {
  const retry = await ownerRequest(world, `/threads/${threadId}/retry`, {
    turnRequestId: null,
    sendAt: queued ? Date.now() + 60_000 : null,
    reason: "Retry failed wake",
  });

  expect(await retry.json()).toMatchObject({
    delivery: queued ? "queued" : "sent",
  });

  if (queued) {
    const [row] = listQueuedThreadMessages(world.harness.db, threadId);
    expect(row?.payloadKind).toBe("retry");

    const sent = await ownerRequest(
      world,
      `/threads/${threadId}/queued-messages/${row!.id}/send`,
      { mode: "auto" },
    );

    expect(sent.status).toBe(200);
  }

  expect(pendingSubmitCount(world, threadId)).toBe(1);
}

async function expectFinished(world: InboxWorld, threadId: string) {
  const { db, app } = world.harness;
  expect(listOpenWaits(db, [threadId])).toEqual([]);
  expect(listOpenFailures(db, [threadId])).toEqual([]);
  expect(listQueuedThreadMessages(db, threadId)).toEqual([]);
  expect(pendingSubmitCount(world, threadId)).toBe(0);
  expect(entryOf(await snapshot(world), threadId)?.state).toBe("finished");

  const work = threadWorkSummarySchema.parse(
    await (await app.request(`/api/v1/threads/${threadId}/work`)).json(),
  );

  expect(work.waits).toEqual([]);
  expect(work.archive.eligible).toBe(true);
}

async function registerCheck(
  world: InboxWorld,
  thread: Thread,
  key: string,
  at: number,
  join = false,
) {
  const response = await agentRequest(
    world,
    thread.id,
    `/threads/${thread.id}/waits`,
    {
      key,
      for: key,
      check: { what: key, at },
      by: at + 120_000,
      ...(join
        ? { events: [`host-reconnect:${HOST_ID}`], readiness: "any" }
        : {}),
    },
  );

  expect(response.status).toBe(200);

  return inboxWaitRegisterResponseSchema.parse(await response.json()).wait.id;
}

async function submitEvaluation(world: InboxWorld, thread: Thread) {
  answerRetryHealthChecks(world);
  await ownerSend(world, thread.id, "Wait for either condition");
  const owner = await startSubmittedTurn(world, thread.id);
  const at = Date.now() + 60_000;
  const id = await registerCheck(world, thread, "joined", at, true);
  await endTurn(world, owner, "completed");
  await runInboxDueSweep(world.harness.deps, at);
  await settleDispatch(world);
  expect(getWait(world.harness.db, id)?.status).toBe("evaluating");
  await rejectSubmit(world, thread.id);

  return { id, at };
}

describe("wake recovery", () => {
  it.each([
    { count: 1, held: true },
    { count: 2, held: true },
    { count: 2, held: false },
  ])(
    "settles $count rejected wakes on owner supersession (held=$held)",
    async ({ count, held }) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        const thread = seedChat(world);
        const ids = await submitExits(world, thread, count);
        await rejectSubmit(world, thread.id);

        if (held) {
          const response = await ownerRequest(
            world,
            `/threads/${thread.id}/retry`,
            {
              turnRequestId: null,
              sendAt: Date.now() + 120_000,
              reason: "Try again",
            },
          );

          expect(await response.json()).toMatchObject({ delivery: "queued" });
          await ownerSend(world, thread.id, "Use a different approach");

          const row = listQueuedThreadMessages(harness.db, thread.id).find(
            (row) => row.payloadKind === "inline",
          );

          if (!row) throw new Error("Missing owner input");
          expect(listOpenFailures(harness.db, [thread.id])[0]?.state).toBe(
            "held",
          );

          const sent = await ownerRequest(
            world,
            `/threads/${thread.id}/queued-messages/${row.id}/send`,
            { mode: "auto" },
          );

          expect(sent.status).toBe(200);
        } else {
          expect(listOpenFailures(harness.db, [thread.id])[0]?.state).toBe(
            "deciding",
          );
          await ownerSend(world, thread.id, "Change of plan");
        }

        const turn = await startSubmittedTurn(world, thread.id);
        expect(getOpenTurnMark(harness.db, thread.id)?.waitId).toBeNull();
        await endTurn(world, turn, "completed");
        await runInboxSweep(harness.deps, Date.now() + 180_000);
        await settleDispatch(world);

        for (const id of ids)
          expect(getWait(harness.db, id)?.closedReason).toBe("superseded");
        await expectFinished(world, thread.id);
      });
    },
  );

  it("preserves cancelled, newer and unrelated deliveries during an override", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);

      const [cancelled, newer, other, current] = await submitExits(
        world,
        thread,
        4,
      );

      if (!cancelled || !newer || !other || !current)
        throw new Error("Missing wakes");
      await rejectSubmit(world, thread.id);

      const cancel = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits/${cancelled}/cancel`,
        {},
      );

      expect(cancel.status).toBe(200);
      updateWait(harness.db, newer, { generation: 2 }, Date.now());
      updateWait(
        harness.db,
        other,
        { dispatchRequestId: createClientTurnRequestId() },
        Date.now(),
      );

      const preserved = () =>
        [cancelled, newer, other].map((id) => getWait(harness.db, id));

      const before = preserved();
      await ownerSend(world, thread.id, "Change of plan");
      await endTurn(
        world,
        await startSubmittedTurn(world, thread.id),
        "completed",
      );
      expect(preserved()).toEqual(before);
      expect(getWait(harness.db, current)?.closedReason).toBe("superseded");
      expect(
        listOpenWaits(harness.db, [thread.id])
          .map((wait) => wait.id)
          .sort(),
      ).toEqual([newer, other].sort());
      expect(listOpenFailures(harness.db, [thread.id])).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(entryOf(await snapshot(world), thread.id)?.state).toBe("waiting");
    });
  });

  it.each([
    { verdict: "met", failAfterAccept: false },
    { verdict: "rearm", failAfterAccept: false },
    { verdict: "met", failAfterAccept: true },
  ])(
    "lets the retry declare a joined check $verdict (failed after acceptance=$failAfterAccept)",
    async ({ verdict, failAfterAccept }) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        const thread = seedChat(world);
        const { id } = await submitEvaluation(world, thread);
        await retrySubmit(world, thread.id, verdict === "rearm");

        if (failAfterAccept) {
          await endTurn(
            world,
            await startSubmittedTurn(world, thread.id),
            "failed",
          );
          await retrySubmit(world, thread.id, true);
        }

        const evaluation = await startSubmittedTurn(world, thread.id);

        const decision = await agentRequest(
          world,
          thread.id,
          `/threads/${thread.id}/waits/${id}/${verdict}`,
          verdict === "met" ? { condition: "check" } : undefined,
        );

        expect(decision.status).toBe(200);
        await endTurn(world, evaluation, "completed");
        await settleDispatch(world);

        if (verdict === "rearm") {
          const current = getWait(harness.db, id);
          expect(current).toMatchObject({
            status: "live",
            generation: 2,
            checkCount: 1,
          });
          expect(entryOf(await snapshot(world), thread.id)?.state).toBe(
            "waiting",
          );
          expect(listOpenFailures(harness.db, [thread.id])).toEqual([]);
          expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
          expect(pendingSubmitCount(world, thread.id)).toBe(0);
          await runInboxDueSweep(harness.deps, current!.nextCheckAt!);
          const again = await startSubmittedTurn(world, thread.id);

          const met = await agentRequest(
            world,
            thread.id,
            `/threads/${thread.id}/waits/${id}/met`,
            { condition: "check" },
          );

          expect(met.status).toBe(200);
          await endTurn(world, again, "completed");
          await settleDispatch(world);
        }

        expect(pendingSubmitCount(world, thread.id)).toBe(1);
        const resumed = await startSubmittedTurn(world, thread.id);
        expect(getOpenTurnMark(harness.db, thread.id)?.waitId).toBe(id);
        await endTurn(world, resumed, "completed");
        expect(getWait(harness.db, id)?.closedReason).toBe("resumed");
        await expectFinished(world, thread.id);
      });
    },
  );

  it("recovers independent checks already submitted as one rejected request", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const { db, deps } = harness;
      answerRetryHealthChecks(world);
      await ownerSend(world, thread.id, "Check two results");
      const owner = await startSubmittedTurn(world, thread.id);
      const at = Date.now() + 60_000;

      const ids = [
        await registerCheck(world, thread, "first", at),
        await registerCheck(world, thread, "second", at),
      ];

      await runInboxDueSweep(deps, at);
      await settleDispatch(world);
      const rows = listQueuedThreadMessages(db, thread.id);
      expect(rows).toHaveLength(2);
      const saved = ids.map((id) => getWait(db, id)!);

      for (const wait of saved)
        updateWait(db, wait.id, { dispatchQueuedMessageId: null }, Date.now());

      db.update(queuedThreadMessages)
        .set({ groupWithNext: true })
        .where(eq(queuedThreadMessages.id, rows[0]!.id))
        .run();
      await endTurn(world, owner, "completed");
      await settleDispatch(world);
      expect(listQueuedThreadMessages(db, thread.id)).toEqual([]);

      const submitted = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );

      if (submitted.command.type !== "turn.submit")
        throw new Error("Missing group");

      for (const wait of saved)
        updateWait(
          db,
          wait.id,
          { dispatchQueuedMessageId: wait.dispatchQueuedMessageId },
          Date.now(),
        );

      linkDispatchedQueueRows(db, {
        threadId: thread.id,
        rows,
        requestId: submitted.command.requestId,
        now: Date.now(),
      });
      await rejectSubmit(world, thread.id);
      await retrySubmit(world, thread.id, true);
      const firstTurn = await startSubmittedTurn(world, thread.id);
      const first = getOpenTurnMark(db, thread.id)?.waitId;
      expect(ids).toContain(first);
      const second = ids.find((id) => id !== first)!;
      expect(getWait(db, second)).toMatchObject({
        generation: 2,
        status: "live",
        dispatchRequestId: null,
      });
      await endTurn(world, firstTurn, "completed");
      await runInboxDueSweep(deps, at + 1);
      await settleDispatch(world);
      expect(pendingSubmitCount(world, thread.id)).toBe(1);
      const secondTurn = await startSubmittedTurn(world, thread.id);
      expect(getOpenTurnMark(db, thread.id)?.waitId).toBe(second);

      const rearm = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits/${second}/rearm`,
        undefined,
      );

      expect(rearm.status).toBe(200);
      await endTurn(world, secondTurn, "completed");
      await runInboxDueSweep(deps, getWait(db, second)!.nextCheckAt!);
      await endTurn(
        world,
        await startSubmittedTurn(world, thread.id),
        "completed",
      );
      await expectFinished(world, thread.id);
    });
  });

  it("returns a permanently rejected evaluation to the deadline sweep", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const { id, at } = await submitEvaluation(world, thread);
      await runInboxSweep(harness.deps, at + 1);
      expect(listOpenFailures(harness.db, [thread.id])[0]?.state).toBe(
        "actionable",
      );
      expect(getWait(harness.db, id)).toMatchObject({
        status: "live",
        generation: 2,
        dispatchRequestId: null,
      });
      await runInboxSweep(harness.deps, at + 120_001);
      expect(getWait(harness.db, id)?.closedReason).toBe("deadline");
      expect(entryOf(await snapshot(world), thread.id)?.state).toBe("failed");
      expect(listOpenWaits(harness.db, [thread.id])).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });
  it.each([
    { mixed: false, reject: false },
    { mixed: false, reject: true },
    { mixed: true, reject: false },
    { mixed: true, reject: true },
  ])(
    "separates stored groups (mixed=$mixed rejected=$reject)",
    async ({ mixed, reject }) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        const thread = seedChat(world);
        const { db, deps } = harness;
        answerRetryHealthChecks(world);
        await ownerSend(world, thread.id, "Check both jobs");
        const owner = await startSubmittedTurn(world, thread.id);
        const at = Date.now() + 60_000;
        const first = await registerCheck(world, thread, "first", at);
        await runInboxDueSweep(deps, at);
        await settleDispatch(world);
        let second: string;

        if (mixed) {
          const terminal = seedTerminal(world, thread);
          const response = await registerTerminalWait(world, thread, terminal);
          second = inboxWaitRegisterResponseSchema.parse(await response.json())
            .wait.id;
          deliverExit(world, terminal);
        } else {
          second = await registerCheck(world, thread, "second", at + 1);
          await runInboxDueSweep(deps, at + 1);
        }

        await settleDispatch(world);
        const rows = listQueuedThreadMessages(db, thread.id);
        expect(rows).toHaveLength(2);
        expect(rows[0]?.id).toBe(getWait(db, first)?.dispatchQueuedMessageId);

        const boundary = await harness.app.request(
          `/api/v1/threads/${thread.id}/queued-messages/group-boundary`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              expectedGroupedPrefixQueuedMessageIds: rows.map((row) => row.id),
              groupBoundaryQueuedMessageId: rows[1]!.id,
            }),
          },
        );

        expect(boundary.status).toBe(409);
        expect(listQueuedThreadMessages(db, thread.id)[0]?.groupWithNext).toBe(
          false,
        );
        db.update(queuedThreadMessages)
          .set({ groupWithNext: true })
          .where(eq(queuedThreadMessages.id, rows[0]!.id))
          .run();
        await endTurn(world, owner, "completed");
        await settleDispatch(world);

        if (reject) {
          await rejectSubmit(world, thread.id);
          await retrySubmit(world, thread.id, false);
        }

        const check = await startSubmittedTurn(world, thread.id);
        expect(getOpenTurnMark(db, thread.id)?.waitId).toBe(first);

        const rearm = await agentRequest(
          world,
          thread.id,
          `/threads/${thread.id}/waits/${first}/rearm`,
          undefined,
        );

        expect(rearm.status).toBe(200);
        await endTurn(world, check, "completed");
        await settleDispatch(world);
        expect(getWait(db, first)).toMatchObject({
          status: "live",
          generation: 2,
        });
        expect(pendingSubmitCount(world, thread.id)).toBe(1);
        const next = await startSubmittedTurn(world, thread.id);
        expect(getOpenTurnMark(db, thread.id)?.waitId).toBe(second);
        await endTurn(world, next, "completed");
        expect(getWait(db, second)?.closedReason).toBe("resumed");
        expect(listOpenWaits(db, [thread.id]).map((wait) => wait.id)).toEqual([
          first,
        ]);
        expect(entryOf(await snapshot(world), thread.id)?.state).toBe(
          "waiting",
        );
        await runInboxDueSweep(deps, getWait(db, first)!.nextCheckAt!);
        await endTurn(
          world,
          await startSubmittedTurn(world, thread.id),
          "completed",
        );
        await expectFinished(world, thread.id);
      });
    },
  );
});

describe("thread command terminal completion waits", () => {
  it.each([
    { delivery: "normal", count: 1 },
    { delivery: "immediate", count: 1 },
    { delivery: "queued", count: 1 },
    { delivery: "after acceptance", count: 1 },
    { delivery: "grouped", count: 2 },
    { delivery: "queued group", count: 2 },
  ])(
    "settles terminal wakes on $delivery delivery",
    async ({ delivery, count }) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        const thread = seedChat(world);
        const ids = await submitExits(world, thread, count);

        if (delivery !== "normal") {
          if (delivery === "after acceptance") {
            await endTurn(
              world,
              await startSubmittedTurn(world, thread.id),
              "failed",
            );
          } else {
            await rejectSubmit(world, thread.id);
          }

          const [failure] = listOpenFailures(harness.db, [thread.id]);
          expect(ids).toContain(failure?.waitId);
          expect(failure?.state).toBe("deciding");
          await retrySubmit(world, thread.id, delivery.startsWith("queued"));
          expect(listOpenFailures(harness.db, [thread.id])).toEqual([]);
        }

        const turn = await startSubmittedTurn(world, thread.id);
        await endTurn(world, turn, "completed");
        await settleDispatch(world);

        for (const id of ids)
          expect(getWait(harness.db, id)?.closedReason).toBe("resumed");
        await expectFinished(world, thread.id);
      });
    },
  );

  it("settles all rejected terminal wakes through the permanent failure path", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const ids = await submitExits(world, thread, 2);
      const requestId = await rejectSubmit(world, thread.id);
      await runInboxSweep(
        harness.deps,
        Date.now() + INBOX_RETRY_DECISION_MS + 1,
      );
      const [failure] = listOpenFailures(harness.db, [thread.id]);
      expect(failure).toMatchObject({
        requestId,
        turnId: null,
        state: "actionable",
      });
      expect(ids).toContain(failure?.waitId);

      for (const id of ids)
        expect(getWait(harness.db, id)?.closedReason).toBe("wake-failed");
      expect(entryOf(await snapshot(world), thread.id)?.state).toBe("failed");
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });

  it("keeps a grouped retry on its own request and generation across repeated rejection", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const [cancelled, stale, current] = await submitExits(world, thread, 3);

      if (!cancelled || !stale || !current)
        throw new Error("Missing grouped wake");
      const original = await rejectSubmit(world, thread.id);

      const cancelledResponse = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits/${cancelled}/cancel`,
        {},
      );

      expect(cancelledResponse.status).toBe(200);
      updateWait(harness.db, stale, { generation: 2 }, Date.now());

      const preserved = [
        getWait(harness.db, cancelled),
        getWait(harness.db, stale),
      ];

      await retrySubmit(world, thread.id, false);
      const second = await rejectSubmit(world, thread.id);
      expect(second).not.toBe(original);
      expect(getWait(harness.db, current)?.dispatchRequestId).toBe(second);
      await retrySubmit(world, thread.id, true);
      const turn = await startSubmittedTurn(world, thread.id);
      expect(getOpenTurnMark(harness.db, thread.id)?.waitId).toBe(current);
      await endTurn(world, turn, "completed");
      expect(getWait(harness.db, current)?.closedReason).toBe("resumed");
      expect([
        getWait(harness.db, cancelled),
        getWait(harness.db, stale),
      ]).toEqual(preserved);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });

  it("ignores an unrelated retry and duplicate queue delivery", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const [id] = await submitExits(world, thread, 1);
      const requestId = await rejectSubmit(world, thread.id);
      const wait = getWait(harness.db, id!);
      const failure = listOpenFailures(harness.db, [thread.id]);

      if (!wait?.dispatchQueuedMessageId)
        throw new Error("Missing queued wake");
      const unrelated = createClientTurnRequestId();
      linkDispatchedQueueRows(harness.db, {
        threadId: thread.id,
        requestId: unrelated,
        rows: [
          {
            id: wait.dispatchQueuedMessageId,
            payloadKind: "inline",
            retryOfTurnRequestId: null,
            retryAttempt: null,
          },
          {
            id: "unrelated",
            payloadKind: "retry",
            retryOfTurnRequestId: createClientTurnRequestId(),
            retryAttempt: 2,
          },
        ],
        now: Date.now(),
      });
      expect(getWait(harness.db, id!)).toEqual(wait);
      expect(listOpenFailures(harness.db, [thread.id])).toEqual(failure);
      expect(wait.dispatchRequestId).toBe(requestId);
      onTurnInputAccepted(harness.db, {
        threadId: thread.id,
        requestId: unrelated,
        turnId: "unrelated",
        now: Date.now(),
      });
      expect(getOpenTurnMark(harness.db, thread.id)?.waitId).toBeNull();
      expect(listOpenFailures(harness.db, [thread.id])).toEqual(failure);
      await retrySubmit(world, thread.id, false);
      const turn = await startSubmittedTurn(world, thread.id);
      const retryId = getWait(harness.db, wait.id)?.dispatchRequestId;

      if (!retryId) throw new Error("Missing retry request");
      const accepted = { ...turn, requestId: retryId, now: Date.now() };
      onTurnInputAccepted(harness.db, accepted);
      await endTurn(world, turn, "completed");
      onTurnInputAccepted(harness.db, accepted);
      expect(getOpenTurnMark(harness.db, thread.id)).toBeNull();
      await expectFinished(world, thread.id);
    });
  });

  it("distinguishes starting, running and disconnected commands without counting an unrelated terminal", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread, true, "starting");
      seedTerminal(world, thread);
      const row = async () => entryOf(await snapshot(world), thread.id);
      await ownerSend(world, thread.id, "Build");
      const turn = await startSubmittedTurn(world, thread.id);
      expect((await registerTerminalWait(world, thread, terminal)).status).toBe(
        200,
      );
      await endTurn(world, turn, "completed");
      expect((await row())?.running).toMatchObject({
        queued: true,
        label: "Starting command on Test Host",
      });
      const scope = { kind: "terminal", terminalId: terminal.id } as const;
      updateTerminalSession(harness.db, {
        scope,
        update: {
          kind: "running",
          daemonSessionId: world.sessionId,
          cols: 80,
          rows: 24,
          initialCwd: terminal.initialCwd,
          title: "Private command arguments",
        },
      });
      harness.deps.hub.notifyThread(
        thread.id,
        ["terminals-changed", "work-changed"],
        OWNER_AUDIENCE,
      );
      expect((await row())?.running).toEqual({
        label: "Running command on Test Host",
        progress: null,
      });
      harness.deps.terminalSessions.handleDaemonSessionClosed({
        sessionId: world.sessionId,
      });
      expect(await row()).toMatchObject({
        state: "waiting",
        running: null,
        waiting: { kind: "event" },
      });
      const reconnect = seedSession(harness.deps, HOST_ID);
      harness.deps.terminalSessions.reconcileDisconnectedHostTerminals({
        daemonSessionId: reconnect.id,
        hostId: HOST_ID,
      });
      expect(await row()).toMatchObject({
        state: "working",
        running: { label: "Running command on Test Host" },
      });
    });
  });

  it("resumes once after a matching daemon exit following reconnect", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const terminalSessions = harness.deps.terminalSessions;

      await ownerSend(world, thread.id, "Build and report the result");
      const turn = await startSubmittedTurn(world, thread.id);
      const response = await registerTerminalWait(world, thread, terminal);
      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      await endTurn(world, turn, "completed");
      expect(listPendingEventKeys(harness.db, "terminal-exit:")).toEqual([]);

      expect(
        await reportEvent(harness.deps, {
          key: terminalWaitKey(terminal),
          result: "Fabricated success",
          now: Date.now(),
        }),
      ).toBe(0);
      deliverExit(world, terminal, { hostId: "another-host" });
      terminalSessions.handleDaemonSessionClosed({
        sessionId: world.sessionId,
      });
      expect(getWait(harness.db, wait.id)?.status).toBe("live");
      expect(storedResult(world, wait.id)).toBeNull();
      expect(pendingSubmitCount(world, thread.id)).toBe(0);

      const reconnect = seedSession(harness.deps, HOST_ID);
      terminalSessions.reconcileDisconnectedHostTerminals({
        daemonSessionId: reconnect.id,
        hostId: HOST_ID,
      });

      deliverExit(world, terminal);
      expect(storedResult(world, wait.id)).toBeNull();
      deliverExit(world, terminal, { sessionId: reconnect.id, exitCode: 7 });
      deliverExit(world, terminal, { sessionId: reconnect.id, exitCode: 2 });
      await settleDispatch(world);

      expect(getWait(harness.db, wait.id)?.status).toBe("dispatched");
      expect(storedResult(world, wait.id)).toBe("Exit code 7.");
      expect(pendingSubmitCount(world, thread.id)).toBe(1);
      expect(
        getTerminalSession(harness.db, {
          kind: "terminal",
          terminalId: terminal.id,
        }),
      ).toMatchObject({ status: "exited", exitCode: 7 });
    });
  });

  it("handles completion before registration and reuses the wait after delivery", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);

      deliverExit(world, terminal, { closeReason: "user", exitCode: null });

      const options = {
        by: Date.now() + 60_000,
        resume: "Read the build output",
      };

      const response = await registerTerminalWait(
        world,
        thread,
        terminal,
        options,
      );

      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      expect(wait.status).toBe("dispatched");
      expect(storedResult(world, wait.id)).toBe(
        "The terminal closed after cancellation was requested. The process exit code is unavailable.",
      );

      const wake = await startSubmittedTurn(world, thread.id);
      await endTurn(world, wake, "completed");
      expect(getWait(harness.db, wait.id)?.status).toBe("closed");

      const retry = await registerTerminalWait(
        world,
        thread,
        terminal,
        options,
      );

      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        wait: { id: wait.id, status: "closed" },
        existing: true,
      });

      for (const changed of [
        { by: options.by + 1 },
        { resume: "Summarize the result" },
        { after: wait.id },
      ])
        expect(
          (
            await registerTerminalWait(world, thread, terminal, {
              ...options,
              ...changed,
            })
          ).status,
        ).toBe(409);

      await settleDispatch(world);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });

  it("keeps the original deadline when a delivered relative wait is retried", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const key = terminalWaitKey(terminal);

      const inconsistent = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits`,
        {
          key,
          for: "Build finishes",
          events: [key],
          by: { durationMs: 600_000, timestamp: Date.now() + 600_000 },
        },
      );

      expect(inconsistent.status).toBe(400);

      deliverExit(world, terminal);
      const by = { durationMs: 600_000 };

      const response = await registerTerminalWait(world, thread, terminal, {
        by,
      });

      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      const wake = await startSubmittedTurn(world, thread.id);
      await endTurn(world, wake, "completed");
      const deadline = wait.deadline!;
      const now = vi.spyOn(Date, "now").mockReturnValue(deadline + 1);

      try {
        const retry = await registerTerminalWait(world, thread, terminal, {
          by,
        });

        expect(retry.status).toBe(200);
        expect(await retry.json()).toMatchObject({
          existing: true,
          wait: { id: wait.id, deadline, status: "closed" },
        });

        for (const changed of [{ durationMs: by.durationMs + 1 }, deadline])
          expect(
            (
              await registerTerminalWait(world, thread, terminal, {
                by: changed,
              })
            ).status,
          ).toBe(409);
      } finally {
        now.mockRestore();
      }
    });
  });

  it.each([true, false])(
    "reconciles persisted outcomes against the deadline (timely=%s)",
    async (timely) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        const thread = seedChat(world);
        const terminal = seedTerminal(world, thread);
        const deadline = Date.now() + 60_000;

        const response = await registerTerminalWait(world, thread, terminal, {
          by: deadline,
        });

        expect(response.status).toBe(200);

        const { wait } = inboxWaitRegisterResponseSchema.parse(
          await response.json(),
        );

        updateTerminalSession(harness.db, {
          now: deadline + (timely ? -1 : 1),
          scope: { kind: "terminal", terminalId: terminal.id },
          update: { kind: "exit", exitCode: 0, closeReason: "process-exit" },
        });
        updateTerminalSession(harness.db, {
          now: deadline + 2,
          scope: { kind: "terminal", terminalId: terminal.id },
          update: { kind: "title", title: "Build result" },
        });
        expect(storedResult(world, wait.id)).toBeNull();

        await runInboxDueSweep(harness.deps, deadline + 3);
        await runInboxDueSweep(harness.deps, deadline + 4);
        await settleDispatch(world);

        expect(getWait(harness.db, wait.id)?.status).toBe(
          timely ? "dispatched" : "closed",
        );
        expect(storedResult(world, wait.id)).toBe(
          timely ? "Exit code 0." : null,
        );
        expect(pendingSubmitCount(world, thread.id)).toBe(timely ? 1 : 0);

        if (!timely)
          expect(
            (
              await registerTerminalWait(world, thread, terminal, {
                by: deadline,
              })
            ).status,
          ).toBe(409);
      });
    },
  );

  it("does not queue a wake when the chat archives during dispatch preparation", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const response = await registerTerminalWait(world, thread, terminal);
      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      deliverExit(world, terminal);
      expect(storedResult(world, wait.id)).toBe("Exit code 0.");
      archiveThread(harness.db, harness.hub, thread.id);
      await settleDispatch(world);

      expect(getWait(harness.db, wait.id)?.dispatchQueuedMessageId).toBeNull();
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });

  it("leaves only pending commands for Stop waiting after multiple exits reach a running turn", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      await ownerSend(world, thread.id, "Run the jobs");
      const turn = await startSubmittedTurn(world, thread.id);
      const jobs = [];

      for (let i = 0; i < 3; i++) {
        const terminal = seedTerminal(world, thread);
        const response = await registerTerminalWait(world, thread, terminal);

        const { wait } = inboxWaitRegisterResponseSchema.parse(
          await response.json(),
        );

        jobs.push({ terminal, wait });
      }

      for (const { terminal, wait } of jobs.slice(0, 2)) {
        deliverExit(world, terminal);
        await settleDispatch(world);
        const id = getWait(harness.db, wait.id)?.dispatchQueuedMessageId;

        const sent = await ownerRequest(
          world,
          `/threads/${thread.id}/queued-messages/${id}/send`,
          { mode: "steer" },
        );

        expect(sent.status).toBe(200);
        await acceptSteer(world, turn);
      }

      await endTurn(world, turn, "completed");

      for (const { wait } of jobs.slice(0, 2)) {
        expect(getWait(harness.db, wait.id)?.status).toBe("closed");
        expect(storedResult(world, wait.id)).toBe("Exit code 0.");
      }

      const pending = jobs[2]!;
      const entry = entryOf(await snapshot(world), thread.id);
      expect(entry).toMatchObject({
        state: "working",
        view: "running",
        waiting: null,
      });

      const work = threadWorkSummarySchema.parse(
        await (
          await harness.app.request(`/api/v1/threads/${thread.id}/work`)
        ).json(),
      );

      expect(work.activity).toMatchObject([
        { kind: "command", phase: "running" },
      ]);
      expect(work.waits).toMatchObject([
        { id: pending.wait.id, actor: { kind: "agent" } },
      ]);

      const cancelled = await ownerRequest(world, "/inbox/act", {
        action: "cancel-wait",
        threadId: thread.id,
        waitId: work.waits[0]!.id,
      });

      expect(cancelled.status).toBe(200);
      expect((await snapshot(world)).waiting).toHaveLength(0);
      deliverExit(world, pending.terminal);
      await settleDispatch(world);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
    });
  });

  it("removes a queued wake when the active turn cancels the wait", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);

      await ownerSend(world, thread.id, "Build and report the result");
      const turn = await startSubmittedTurn(world, thread.id);
      const registered = await registerTerminalWait(world, thread, terminal);
      expect(registered.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await registered.json(),
      );

      deliverExit(world, terminal);
      await settleDispatch(world);
      const queuedId = getWait(harness.db, wait.id)?.dispatchQueuedMessageId;
      expect(queuedId).toBeTruthy();

      const queuedWake = () =>
        harness.db
          .select()
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.id, queuedId!))
          .get();

      expect(queuedWake()).toBeDefined();
      expect(pendingSubmitCount(world, thread.id)).toBe(0);

      const cancelled = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits/${wait.id}/cancel`,
        {},
      );

      expect(cancelled.status).toBe(200);
      expect(queuedWake()).toBeUndefined();

      await endTurn(world, turn, "completed");
      await settleDispatch(world);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
      expect((await registerTerminalWait(world, thread, terminal)).status).toBe(
        409,
      );
    });
  });

  it("persists a replayed terminal exit after the snapshot fence lifts", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const deadline = Date.now() + 5_000;

      const response = await registerTerminalWait(world, thread, terminal, {
        by: deadline,
      });

      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      const registeredSocket = (sessionId: string) => {
        const socket = harness.hub.getDaemonSessionSocket(sessionId);

        if (!socket) throw new Error("Expected a registered daemon socket");

        return socket;
      };

      const replay = (
        sessionId: string,
        exitCode: number,
        socket = registeredSocket(sessionId),
      ) => {
        onDaemonSocketMessage(harness.deps, {
          hostId: HOST_ID,
          sessionId,
          socket,
          raw: JSON.stringify({
            type: "terminal.exited",
            terminalId: terminal.id,
            exitedAt: deadline - 1,
            exitCode,
            closeReason: "process-exit",
          }),
        });
      };

      const exitAck = JSON.stringify({
        type: "terminal.exit-ack",
        terminalId: terminal.id,
      });

      const readTerminal = () =>
        getTerminalSession(harness.db, {
          kind: "terminal",
          terminalId: terminal.id,
        });

      const originalSocket = registeredSocket(world.sessionId);
      const originalSend = vi.spyOn(originalSocket, "send");
      setServerMoveSnapshotFence(harness.db, true);
      replay(world.sessionId, 17);
      expect(originalSend).not.toHaveBeenCalledWith(exitAck);
      expect(readTerminal()?.status).toBe("running");
      await runInboxDueSweep(harness.deps, deadline + 1);
      expect(getWait(harness.db, wait.id)?.status).toBe("live");

      const otherInstance = seedSession(harness.deps, HOST_ID, {
        instanceId: "unrelated-daemon-instance",
      });

      setServerMoveSnapshotFence(harness.db, false);
      await runInboxDueSweep(harness.deps, deadline + 1);
      expect(getWait(harness.db, wait.id)?.status).toBe("live");

      const unrelatedSend = vi.spyOn(
        registeredSocket(otherInstance.id),
        "send",
      );

      replay(otherInstance.id, 3);
      expect(readTerminal()?.status).toBe("running");
      expect(unrelatedSend).not.toHaveBeenCalledWith(exitAck);

      const reconnect = seedSession(harness.deps, HOST_ID);
      const send = vi.spyOn(registeredSocket(reconnect.id), "send");
      replay(reconnect.id, 3, originalSocket);
      expect(readTerminal()?.status).toBe("running");
      expect(originalSend).not.toHaveBeenCalledWith(exitAck);

      const now = vi.spyOn(Date, "now").mockReturnValue(deadline + 2);

      try {
        replay(reconnect.id, 17);
        replay(reconnect.id, 3);
      } finally {
        now.mockRestore();
      }

      await settleDispatch(world);
      expect(
        send.mock.calls.filter(([frame]) => frame === exitAck),
      ).toHaveLength(2);
      expect(readTerminal()).toMatchObject({
        status: "exited",
        exitCode: 17,
        exitedAt: deadline - 1,
      });
      expect(storedResult(world, wait.id)).toBe("Exit code 17.");
      expect(pendingSubmitCount(world, thread.id)).toBe(1);
    });
  });

  it("restores an owned maintenance exit after both connection owners are replaced", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const otherTerminal = seedTerminal(world, thread);
      const deadline = Date.now() + 5_000;

      const response = await registerTerminalWait(world, thread, terminal, {
        by: deadline,
      });

      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      const readTerminal = (terminalId: string) =>
        getTerminalSession(harness.db, { kind: "terminal", terminalId });

      const exited = (
        sessionId: string,
        terminalId: string,
        exitCode: number,
      ) => {
        const socket = harness.hub.getDaemonSessionSocket(sessionId);

        if (socket === undefined || socket === null)
          throw new Error("Expected a registered daemon socket");

        onDaemonSocketMessage(harness.deps, {
          hostId: HOST_ID,
          sessionId,
          socket,
          raw: JSON.stringify({
            type: "terminal.exited",
            terminalId,
            closeReason: "process-exit",
            exitCode,
            exitedAt: terminal.createdAt,
          }),
        });
      };

      setMaintenanceFrozen(harness.db, true);
      exited(world.sessionId, terminal.id, 17);
      exited(world.sessionId, terminal.id, 99);
      expect(readTerminal(terminal.id)?.status).toBe("running");
      await runInboxDueSweep(harness.deps, deadline + 1);
      expect(getWait(harness.db, wait.id)?.status).toBe("live");

      const replacement = seedSession(harness.deps, HOST_ID, {
        instanceId: "replacement-daemon",
      });

      exited(replacement.id, otherTerminal.id, 42);
      harness.deps.terminalSessions.handleDaemonSessionClosed({
        sessionId: world.sessionId,
      });
      const restarted = new TerminalSessionLifecycle(harness.deps);
      setMaintenanceFrozen(harness.db, false);

      expect(() =>
        harness.db.transaction(() => {
          restarted.replayPendingMaintenanceExits();
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      expect(readTerminal(terminal.id)?.status).toBe("disconnected");

      restarted.reconcileDisconnectedHostTerminals({
        hostId: HOST_ID,
        daemonSessionId: replacement.id,
      });
      expect(readTerminal(terminal.id)).toMatchObject({
        status: "exited",
        closeReason: "process-exit",
        exitCode: 17,
        exitedAt: terminal.createdAt,
      });
      expect(readTerminal(otherTerminal.id)).toMatchObject({
        status: "exited",
        closeReason: "daemon-disconnect",
        exitCode: null,
      });
      const restartedDeps = { ...harness.deps, terminalSessions: restarted };
      await runInboxDueSweep(restartedDeps, deadline + 1);
      await runInboxDueSweep(restartedDeps, deadline + 2);
      await settleDispatch(world);
      expect(storedResult(world, wait.id)).toBe("Exit code 17.");
      expect(pendingSubmitCount(world, thread.id)).toBe(1);
    });
  });

  it("keeps a cancelled wait closed when its command exits", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const thread = seedChat(world);
      const terminal = seedTerminal(world, thread);
      const response = await registerTerminalWait(world, thread, terminal);
      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      const cancelled = await agentRequest(
        world,
        thread.id,
        `/threads/${thread.id}/waits/${wait.id}/cancel`,
        {},
      );

      expect(cancelled.status).toBe(200);

      deliverExit(world, terminal);
      await runInboxDueSweep(harness.deps, Date.now());
      await settleDispatch(world);

      expect(getWait(harness.db, wait.id)?.status).toBe("closed");
      expect(storedResult(world, wait.id)).toBeNull();
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
      expect((await registerTerminalWait(world, thread, terminal)).status).toBe(
        409,
      );
    });
  });

  it("rejects foreign terminals, persistent shells, joined waits, and alternate keys", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const origin = seedChat(world);
      const sibling = seedChat(world);
      const terminal = seedTerminal(world, origin);
      const shell = seedTerminal(world, origin, false);

      expect(
        (await registerTerminalWait(world, sibling, terminal)).status,
      ).toBe(400);
      expect((await registerTerminalWait(world, origin, shell)).status).toBe(
        400,
      );
      expect(
        (await registerTerminalWait(world, origin, terminal, { key: "other" }))
          .status,
      ).toBe(400);
      expect(
        (
          await registerTerminalWait(world, origin, terminal, {
            events: [terminalWaitKey(terminal), terminalWaitKey(shell)],
          })
        ).status,
      ).toBe(400);
      deliverExit(world, terminal);
      deliverExit(world, shell);
      await settleDispatch(world);
      expect(pendingSubmitCount(world, origin.id)).toBe(0);
      expect(pendingSubmitCount(world, sibling.id)).toBe(0);
    });
  });
});

function observeContinuationTraffic(world: InboxWorld, threadId: string) {
  const client = world.harness.db.$client;
  client.exec(`
    CREATE TEMP TABLE traffic(thread_id TEXT, kind TEXT);
    CREATE TEMP TRIGGER observe_wait AFTER INSERT ON queued_thread_messages
    WHEN json_extract(NEW.system_notice, '$.subject.source.label') = 'Wait'
    BEGIN INSERT INTO traffic VALUES (NEW.thread_id, 'wait'); END;
    CREATE TEMP TRIGGER observe_turn AFTER INSERT ON events
    WHEN NEW.type IN ('client/turn/requested', 'turn/input/accepted')
    BEGIN INSERT INTO traffic VALUES (NEW.thread_id, NEW.type); END;
  `);

  return () =>
    client
      .prepare(`
    SELECT count(*) FILTER (WHERE kind = 'wait') AS wakes,
           count(*) FILTER (WHERE kind = 'client/turn/requested') AS requests,
           count(*) FILTER (WHERE kind = 'turn/input/accepted') AS accepted
      FROM traffic WHERE thread_id = ?
  `)
      .get(threadId);
}

it("retains the legacy path for 17 exits and two callbacks before cutover", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, HOST_ID);
    const root = seedChat(world);
    await ownerSend(world, root.id, "Run the jobs");
    await startSubmittedTurn(world, root.id);
    const traffic = observeContinuationTraffic(world, root.id);
    const jobs = Array.from({ length: 18 }, () => seedTerminal(world, root));
    const waits = [];

    for (const job of jobs) {
      const response = await registerTerminalWait(world, root, job);
      expect(response.status).toBe(200);
      waits.push(
        inboxWaitRegisterResponseSchema.parse(await response.json()).wait.id,
      );
    }

    const replies = [];

    for (const source of [seedChat(world), seedChat(world)]) {
      await ownerSend(world, source.id, "Prepare a result");
      await startSubmittedTurn(world, source.id);

      const response = await agentRequest(
        world,
        root.id,
        `/threads/${root.id}/attention`,
        {
          action: "wait",
          sourceThreadId: source.id,
          reason: "Return a result",
        },
      );

      expect(response.status).toBe(200);

      const { callbackMarker } = (await response.json()) as {
        callbackMarker: string;
      };

      replies.push({ source, callbackMarker });
    }

    for (const [i, job] of jobs.slice(0, 17).entries()) {
      deliverExit(world, job, { exitCode: i < 10 ? 0 : 7 });
    }

    for (const { source, callbackMarker } of replies) {
      const delivered = await agentRequest(
        world,
        source.id,
        `/threads/${root.id}/send`,
        {
          senderThreadId: source.id,
          mode: "auto",
          input: [
            { type: "text", text: `${callbackMarker} complete`, mentions: [] },
          ],
        },
      );

      expect(await delivered.json()).toMatchObject({
        delivery: "stored",
        late: false,
      });
    }

    await settleDispatch(world);
    const observed = harness.db.select().from(threadWaitConditions).all();

    const met = observed.filter(
      (row) => row.state === "met" && row.result !== null,
    );

    expect(new Set(met.map((row) => row.waitId)).size).toBe(19);
    expect(observed.filter((row) => row.state === "pending")).toMatchObject([
      { waitId: waits[17], result: null },
    ]);

    for (const [i, id] of waits.slice(0, 17).entries()) {
      expect(storedResult(world, id)).toBe(
        i < 10 ? "Exit code 0." : "Exit code 7.",
      );
    }

    expect(traffic()).toEqual({ wakes: 19, requests: 0, accepted: 0 });
  });
}, 30_000);

import { getLastStoredTurnRequestEvent, threadWaits } from "@omnyo/db";
import type {
  ChatRequestHandle,
  ExplicitHandle,
  ExplicitInspection,
} from "@omnyo/domain";
import { parseStoredTurnRequestEvent } from "../../src/services/threads/thread-events.js";
import { enableWaits, yieldFor } from "./explicit-driver.js";

it.each([false, true])(
  "explicit replay keeps 19 outcomes without synthetic messages (suspend %s)",
  async (suspend) => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      await ownerSend(world, root.id, "Run the jobs");
      const turn = await startSubmittedTurn(world, root.id);
      const traffic = observeContinuationTraffic(world, root.id);
      const jobs = Array.from({ length: 18 }, () => seedTerminal(world, root));

      const handles: ExplicitHandle[] = jobs
        .slice(0, 17)
        .map((job) => ({ kind: "terminal", id: job.id }));

      const sources = [];

      for (const source of [seedChat(world), seedChat(world)]) {
        await ownerSend(world, source.id, "Prepare a result");
        await startSubmittedTurn(world, source.id);
        const request = getLastStoredTurnRequestEvent(harness.db, source.id)!;
        const { requestId } = parseStoredTurnRequestEvent(request);

        const res = await agentRequest(
          world,
          root.id,
          `/threads/${root.id}/chat-requests`,
          {
            action: "attach",
            sourceThreadId: source.id,
            producerRequestId: requestId,
          },
        );

        expect(res.status).toBe(200);
        const { handle } = (await res.json()) as { handle: ChatRequestHandle };
        sources.push({ source, handle });
        handles.push(handle);
      }

      if (suspend) {
        const proposal = await yieldFor(world, turn, handles);
        expect(proposal.kind).toBe("yielding");
        expect(harness.db.select().from(threadWaits).all()).toMatchObject([
          { explicitPhase: "waiting", generation: 1, ownerTurnId: turn.turnId },
        ]);
      }

      for (const [i, job] of jobs.slice(0, 17).entries())
        deliverExit(world, job, { exitCode: i < 10 ? 0 : 7 });

      for (const { source, handle } of sources) {
        expect(traffic()).toEqual({ wakes: 0, requests: 0, accepted: 0 });

        const reply = await agentRequest(
          world,
          source.id,
          `/threads/${source.id}/chat-requests`,
          {
            action: "reply",
            threadId: root.id,
            handle,
            outcome: "succeeded",
            summary: "completed",
          },
        );

        expect(reply.status).toBe(200);
      }

      await settleDispatch(world);
      const pending = { kind: "terminal", id: jobs[17]!.id };

      const result = await agentRequest(
        world,
        root.id,
        `/threads/${root.id}/explicit-waits/results`,
        { handles: [...handles, pending] },
      );

      expect(result.status).toBe(200);
      const data = (await result.json()) as ExplicitInspection;
      expect(data.pending).toEqual([pending]);
      expect(new Set(data.results.map((r) => r.resultRef)).size).toBe(19);
      expect(data.results.filter((r) => r.outcome === "failed")).toHaveLength(
        7,
      );
      expect(
        data.results.filter((r) => r.outcome === "succeeded"),
      ).toHaveLength(12);
      expect(traffic()).toEqual({
        wakes: 0,
        requests: Number(suspend),
        accepted: 0,
      });
      expect(pendingSubmitCount(world, root.id)).toBe(Number(suspend));
      const last = suspend ? await startSubmittedTurn(world, root.id) : turn;
      await endTurn(world, last, "completed");
      await settleDispatch(world);
      expect(traffic()).toEqual({
        wakes: 0,
        requests: Number(suspend),
        accepted: Number(suspend),
      });
      expect(pendingSubmitCount(world, root.id)).toBe(0);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        0,
      );
    });
  },
  60000,
);

it("explicit maintenance replay recovers a frozen exit and keeps a second job pending", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, HOST_ID);
    enableWaits(world);
    const root = seedChat(world);
    await ownerSend(world, root.id, "Collect jobs");
    const turn = await startSubmittedTurn(world, root.id);
    const jobs = [seedTerminal(world, root), seedTerminal(world, root)];

    const proposal = await yieldFor(
      world,
      turn,
      jobs.map((job) => ({ kind: "terminal" as const, id: job.id })),
    );

    if (proposal.kind !== "yielding") throw new Error("Missing wait");
    setMaintenanceFrozen(harness.db, true);

    try {
      deliverExit(world, jobs[0]!, { exitCode: 7 });
      await settleDispatch(world);
      expect(pendingSubmitCount(world, root.id)).toBe(0);
    } finally {
      setMaintenanceFrozen(harness.db, false);
    }

    await runInboxDueSweep(harness.deps, Date.now());
    await settleDispatch(world);

    const rows = harness.db
      .select()
      .from(threadWaitConditions)
      .where(eq(threadWaitConditions.waitId, proposal.waitId))
      .all();

    expect(rows.filter((row) => row.state === "met")).toMatchObject([
      { target: "terminal:" + jobs[0]!.id },
    ]);
    expect(pendingSubmitCount(world, root.id)).toBe(0);
    deliverExit(world, jobs[1]!, { closeReason: "user", exitCode: null });
    await settleDispatch(world);
    expect(
      getWait(harness.db, proposal.waitId)?.explicitDelivery?.context.results,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: "cancelled" }),
        expect.objectContaining({ outcome: "failed" }),
      ]),
    );
    await endTurn(world, await startSubmittedTurn(world, root.id), "completed");
    expect(pendingSubmitCount(world, root.id)).toBe(0);
  });
});

it("gates old command starts and legacy wake requests on upgraded chats", async () => {
  await withTestHarness(
    { featureFlags: { ...defaultFeatureFlags, explicitWaits: true } },
    async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      const root = seedChat(world);
      const source = seedChat(world);
      const start = vi.spyOn(harness.deps.terminalSessions, "createTerminal");

      const payload = {
        cols: 120,
        rows: 32,
        start: { mode: "argv", argv: ["test"] },
        target: { kind: "thread", threadId: root.id },
      };

      const rejected = await agentRequest(
        world,
        root.id,
        "/terminals",
        payload,
      );

      expect(rejected.status).toBe(409);
      expect(start).not.toHaveBeenCalled();
      const job = seedTerminal(world, root);
      expect((await registerTerminalWait(world, root, job)).status).toBe(409);
      expect(
        (
          await agentRequest(world, root.id, `/threads/${root.id}/attention`, {
            action: "wait",
            sourceThreadId: source.id,
            reason: "result",
          })
        ).status,
      ).toBe(409);
      start.mockResolvedValueOnce(job);
      expect(
        (
          await agentRequest(world, root.id, "/terminals", {
            ...payload,
            explicitWaitVersion: 1,
          })
        ).ok,
      ).toBe(true);
      expect(start).toHaveBeenCalledTimes(1);

      const state = await harness.app.request(
        `/api/v1/threads/${root.id}/waits`,
      );

      expect(await state.json()).toMatchObject({
        explicit: { enabled: true, current: null },
        waits: [],
      });
    },
  );
});

describe("Codex goal explicit waits", () => {
  it("allows yieldUntil on an unmarked goal continuation turn, confirms across goal state updates, and still rejects maintenance turns", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const providerThreadId = world.providerThreadIds.get(root.id)!;

      await ownerSend(world, root.id, "Start goal work");
      const first = await startSubmittedTurn(world, root.id);
      await endTurn(world, first, "completed");

      const job = seedTerminal(world, root);
      const goalTurnId = "turn-goal-continuation";

      await postDaemonEvents(world, [
        {
          threadId: root.id,
          event: {
            type: "turn/started",
            threadId: root.id,
            providerThreadId,
            scope: turnScope(goalTurnId),
          },
        },
      ]);

      expect(getOpenTurnMark(harness.db, root.id)).toBeNull();

      const proposal = await yieldFor(
        world,
        { threadId: root.id, turnId: goalTurnId },
        [{ kind: "terminal", id: job.id }],
        {},
        async () => {
          seedEvent(harness.deps, {
            threadId: root.id,
            scope: threadScope(),
            type: "thread/extensionState/updated",
            sequence:
              getLatestThreadSequence(harness.db, { threadId: root.id }) + 1,
            data: {
              providerThreadId,
              kind: "provider-codex/goal",
              payload: {
                objective: "Finish goal",
                status: "active",
                tokenBudget: null,
                tokensUsed: 0,
                timeUsedSeconds: 0,
              },
            },
          });
        },
      );

      expect(proposal.kind).toBe("yielding");

      if (proposal.kind !== "yielding") throw new Error("Expected yielding");
      expect(getWait(harness.db, proposal.waitId)).toMatchObject({
        explicitPhase: "waiting",
        ownerTurnId: goalTurnId,
      });
      expect(getTurnMark(harness.db, root.id, goalTurnId)?.endedOutcome).toBe(
        "yielded",
      );

      deliverExit(world, job, { exitCode: 0 });
      await settleDispatch(world);
      expect(pendingSubmitCount(world, root.id)).toBe(1);
      const resumed = await startSubmittedTurn(world, root.id);
      expect(getWait(harness.db, proposal.waitId)?.explicitPhase).toBe(
        "accepted",
      );
      await endTurn(world, resumed, "completed");

      const maintChat = seedChat(world);
      const maintProviderThreadId = world.providerThreadIds.get(maintChat.id)!;
      const maintTurnId = "turn-maint";
      seedEvent(harness.deps, {
        threadId: maintChat.id,
        scope: threadScope(),
        type: "client/turn/requested",
        sequence:
          getLatestThreadSequence(harness.db, { threadId: maintChat.id }) + 1,
        data: {
          direction: "outbound",
          source: "tell",
          initiator: "system",
          senderThreadId: null,
          requestId: createClientTurnRequestId(),
          maintenance: "auto-compaction",
          input: [],
          target: { kind: "new-turn" },
          request: { method: "turn/start", params: {} },
          execution: {
            model: "gpt-5.4",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "readonly",
            source: "client/turn/requested",
          },
        },
      });
      await postDaemonEvents(world, [
        {
          threadId: maintChat.id,
          event: {
            type: "turn/started",
            threadId: maintChat.id,
            providerThreadId: maintProviderThreadId,
            scope: turnScope(maintTurnId),
          },
        },
      ]);
      const maintJob = seedTerminal(world, maintChat);

      const rejected = await yieldFor(
        world,
        { threadId: maintChat.id, turnId: maintTurnId },
        [{ kind: "terminal", id: maintJob.id }],
      );

      expect(rejected.kind).toBe("rejected");
    });
  });

  it("supersedes a waiting explicit wait when a provider continuation starts without a request", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const providerThreadId = world.providerThreadIds.get(root.id)!;

      await ownerSend(world, root.id, "Start goal work");
      const first = await startSubmittedTurn(world, root.id);
      const job1 = seedTerminal(world, root);

      const proposal1 = await yieldFor(world, first, [
        { kind: "terminal", id: job1.id },
      ]);

      if (proposal1.kind !== "yielding") throw new Error("Expected yielding");
      expect(getWait(harness.db, proposal1.waitId)?.explicitPhase).toBe(
        "waiting",
      );

      const goalTurnId = "turn-goal-auto";
      await postDaemonEvents(world, [
        {
          threadId: root.id,
          event: {
            type: "turn/started",
            threadId: root.id,
            providerThreadId,
            scope: turnScope(goalTurnId),
          },
        },
      ]);

      expect(getWait(harness.db, proposal1.waitId)).toMatchObject({
        explicitPhase: "closed",
        status: "closed",
        closedReason: "superseded",
      });

      deliverExit(world, job1, { exitCode: 0 });
      await settleDispatch(world);
      expect(pendingSubmitCount(world, root.id)).toBe(0);

      const job2 = seedTerminal(world, root);

      const proposal2 = await yieldFor(
        world,
        { threadId: root.id, turnId: goalTurnId },
        [{ kind: "terminal", id: job2.id }],
      );

      expect(proposal2.kind).toBe("yielding");

      if (proposal2.kind !== "yielding") throw new Error("Expected yielding");
      expect(getWait(harness.db, proposal2.waitId)?.explicitPhase).toBe(
        "waiting",
      );
    });
  });

  it.each(["before", "after"] as const)(
    "supersedes an automatic resume when competing_turn arrives %s the provider turn",
    async (order) => {
      await withTestHarness(async (harness) => {
        const world = seedInboxWorld(harness, HOST_ID);
        enableWaits(world);
        const root = seedChat(world);
        const providerThreadId = world.providerThreadIds.get(root.id)!;

        await ownerSend(world, root.id, "Start goal work");
        const first = await startSubmittedTurn(world, root.id);
        const job1 = seedTerminal(world, root);

        const proposal1 = await yieldFor(world, first, [
          { kind: "terminal", id: job1.id },
        ]);

        if (proposal1.kind !== "yielding") throw new Error("Expected yielding");

        deliverExit(world, job1, { exitCode: 0 });
        await settleDispatch(world);

        const queued = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "turn.submit" && command.threadId === root.id,
        );

        expect(getWait(harness.db, proposal1.waitId)?.explicitPhase).toBe(
          "claimed",
        );

        const reject = () =>
          reportQueuedCommandError(harness, queued, {
            errorCode: "competing_turn",
            errorMessage: `Refusing to start a competing turn for thread "${root.id}" while another turn is active or starting`,
          });

        if (order === "before") await reject();

        const goalTurnId = "turn-goal-race";
        await postDaemonEvents(world, [
          {
            threadId: root.id,
            event: {
              type: "turn/started",
              threadId: root.id,
              providerThreadId,
              scope: turnScope(goalTurnId),
            },
          },
        ]);

        if (order === "after") {
          expect(getWait(harness.db, proposal1.waitId)?.explicitPhase).toBe(
            "claimed",
          );
          await reject();
        }

        expect(getWait(harness.db, proposal1.waitId)).toMatchObject({
          explicitPhase: "closed",
          status: "closed",
          closedReason: "superseded",
          explicitDelivery: null,
        });
        expect(getExplicitClaim(harness.db, root.id)).toBeNull();
        expect(getThread(harness.db, root.id)?.status).toBe("active");

        const job2 = seedTerminal(world, root);

        const proposal2 = await yieldFor(
          world,
          { threadId: root.id, turnId: goalTurnId },
          [{ kind: "terminal", id: job2.id }],
        );

        expect(proposal2.kind).toBe("yielding");

        if (proposal2.kind !== "yielding") throw new Error("Expected yielding");
        expect(getWait(harness.db, proposal2.waitId)?.explicitPhase).toBe(
          "waiting",
        );
      });
    },
  );

  it("confirms yieldUntil across post-yield reasoning, final answer, and codex thread/readState/changed and wakes on terminal exit", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const providerThreadId = world.providerThreadIds.get(root.id)!;

      await ownerSend(world, root.id, "Run merge check");
      const first = await startSubmittedTurn(world, root.id);
      const job = seedTerminal(world, root);

      const proposal = await yieldFor(
        world,
        first,
        [{ kind: "terminal", id: job.id }],
        {},
        async () => {
          const scope = turnScope(first.turnId);

          await postDaemonEvents(world, [
            {
              threadId: root.id,
              event: {
                type: "item/started",
                threadId: root.id,
                providerThreadId,
                scope,
                item: {
                  type: "reasoning",
                  id: "thinking",
                  summary: [],
                  content: [],
                },
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/reasoning/summaryTextDelta",
                threadId: root.id,
                providerThreadId,
                scope,
                itemId: "thinking",
                delta: "Done.",
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/reasoning/textDelta",
                threadId: root.id,
                providerThreadId,
                scope,
                itemId: "thinking",
                delta: "Waiting.",
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/completed",
                threadId: root.id,
                providerThreadId,
                scope,
                item: {
                  type: "reasoning",
                  id: "thinking",
                  summary: [],
                  content: [],
                },
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/started",
                threadId: root.id,
                providerThreadId,
                scope,
                item: {
                  type: "agentMessage",
                  id: "closing",
                  text: "",
                  phase: "final_answer",
                },
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/agentMessage/delta",
                threadId: root.id,
                providerThreadId,
                scope,
                itemId: "closing",
                delta: "Waiting for checks.",
              },
            },
            {
              threadId: root.id,
              event: {
                type: "item/completed",
                threadId: root.id,
                providerThreadId,
                scope,
                item: {
                  type: "agentMessage",
                  id: "closing",
                  text: "Waiting for checks.",
                  phase: "final_answer",
                },
              },
            },
          ]);

          seedEvent(harness.deps, {
            threadId: root.id,
            scope: threadScope(),
            type: "provider/unhandled",
            sequence:
              getLatestThreadSequence(harness.db, { threadId: root.id }) + 1,
            data: {
              providerThreadId,
              providerId: "codex",
              rawType: "thread/readState/changed",
              rawEvent: {
                jsonrpc: "2.0",
                method: "thread/readState/changed",
                params: { threadId: providerThreadId },
              },
            },
          });
        },
      );

      expect(proposal.kind).toBe("yielding");

      if (proposal.kind !== "yielding") throw new Error("Expected yielding");
      expect(getWait(harness.db, proposal.waitId)).toMatchObject({
        explicitPhase: "waiting",
        status: "live",
        ownerTurnId: first.turnId,
      });
      expect(getTurnMark(harness.db, root.id, first.turnId)?.endedOutcome).toBe(
        "yielded",
      );

      deliverExit(world, job, { exitCode: 0 });
      await settleDispatch(world);
      expect(pendingSubmitCount(world, root.id)).toBe(1);
      const resumed = await startSubmittedTurn(world, root.id);
      expect(getWait(harness.db, proposal.waitId)?.explicitPhase).toBe(
        "accepted",
      );
      await endTurn(world, resumed, "completed");
    });
  });
});

describe("explicit wait deferral, plugin recheck, and terminal retention", () => {
  it("persists and logs deferral reasons, wakes on plugin-recheck with repeat pacing, and clears on admission", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const job = seedTerminal(world, root);
      const logSpy = vi.spyOn(harness.deps.logger, "info");

      let hookCalls = 0;

      let hookDecision:
        | { action: "proceed" }
        | { action: "wait"; reason: string } = {
        action: "wait",
        reason: "High load on Mac Pro · Retrying automatically",
      };

      try {
        await ownerSend(world, root.id, "Wait for build");
        const first = await startSubmittedTurn(world, root.id);

        const proposal = await yieldFor(world, first, [
          { kind: "terminal", id: job.id },
        ]);

        expect(proposal.kind).toBe("yielding");

        if (proposal.kind !== "yielding") throw new Error("Expected yielding");

        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        setPluginHookProvider({
          listHooks: (hook) =>
            hook === "message.dispatch"
              ? [
                  {
                    pluginId: "concurrency-limit",
                    handler: () => {
                      hookCalls += 1;

                      return hookDecision;
                    },
                  },
                ]
              : [],
          invokeHook: async (_plugin, _label, run) => ({
            ok: true,
            value: await run(),
          }),
          decisionTimeoutMs: 10_000,
        });

        hookCalls = 0;
        deliverExit(world, job, { exitCode: 0 });
        await vi.waitFor(() => {
          expect(
            getWait(harness.db, proposal.waitId)?.explicitWaitingOn,
          ).toEqual({
            kind: "plugin",
            pluginId: "concurrency-limit",
            reason: "High load on Mac Pro · Retrying automatically",
          });
        });

        expect(pendingSubmitCount(world, root.id)).toBe(0);
        expect(logSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            threadId: root.id,
            waitId: proposal.waitId,
            previousWaitingOn: null,
            waitingOn: {
              kind: "plugin",
              pluginId: "concurrency-limit",
              reason: "High load on Mac Pro · Retrying automatically",
            },
          }),
          "Explicit wait resume deferred",
        );

        const waitsRes = await harness.app.request(
          `/api/v1/threads/${root.id}/waits`,
        );

        expect(waitsRes.status).toBe(200);
        expect(await waitsRes.json()).toMatchObject({
          explicit: {
            enabled: true,
            current: {
              waitId: proposal.waitId,
              waitingOn: {
                kind: "plugin",
                pluginId: "concurrency-limit",
                reason: "High load on Mac Pro · Retrying automatically",
              },
            },
          },
        });

        const snap = await snapshot(world);
        expect(entryOf(snap, root.id)?.reason.text).toBe(
          "High load on Mac Pro · Retrying automatically",
        );

        const threadRes = await harness.app.request(
          `/api/v1/threads/${root.id}`,
        );

        expect(threadRes.status).toBe(200);

        const threadBody = (await threadRes.json()) as {
          work?: { waits: Array<{ reason: string }> };
        };

        expect(threadBody.work?.waits.map((w) => w.reason)).toContain(
          "High load on Mac Pro · Retrying automatically",
        );

        expect(hookCalls).toBe(1);
        const callsAfterFirstDeferral = hookCalls;
        hookDecision = {
          action: "wait",
          reason: "High load on Mac Pro · One turn at a time in this checkout",
        };
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });
        expect(hookCalls).toBe(callsAfterFirstDeferral + 1);
        expect(getWait(harness.db, proposal.waitId)?.explicitWaitingOn).toEqual(
          {
            kind: "plugin",
            pluginId: "concurrency-limit",
            reason:
              "High load on Mac Pro · One turn at a time in this checkout",
          },
        );
        expect(logSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            threadId: root.id,
            waitId: proposal.waitId,
            previousWaitingOn: {
              kind: "plugin",
              pluginId: "concurrency-limit",
              reason: "High load on Mac Pro · Retrying automatically",
            },
            waitingOn: {
              kind: "plugin",
              pluginId: "concurrency-limit",
              reason:
                "High load on Mac Pro · One turn at a time in this checkout",
            },
          }),
          "Explicit wait resume deferred",
        );

        const callsAfterSecondDeferral = hookCalls;
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });
        expect(hookCalls).toBe(callsAfterSecondDeferral);

        await new Promise((resolve) => setTimeout(resolve, 1_050));
        hookDecision = { action: "proceed" };
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-recheck",
        });
        await vi.waitFor(() => {
          expect(pendingSubmitCount(world, root.id)).toBe(1);
        });
        expect(
          getWait(harness.db, proposal.waitId)?.explicitWaitingOn,
        ).toBeNull();
        expect(logSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            threadId: root.id,
            waitId: proposal.waitId,
            previousWaitingOn: {
              kind: "plugin",
              pluginId: "concurrency-limit",
              reason:
                "High load on Mac Pro · One turn at a time in this checkout",
            },
          }),
          "Explicit wait resume admitted after deferral",
        );
      } finally {
        setPluginHookProvider(undefined);
        logSpy.mockRestore();
      }
    });
  });

  it("clears explicit wait deferral and wakes immediately when the holding plugin is unregistered", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const job = seedTerminal(world, root);

      try {
        await ownerSend(world, root.id, "Wait for build");
        const first = await startSubmittedTurn(world, root.id);

        const proposal = await yieldFor(world, first, [
          { kind: "terminal", id: job.id },
        ]);

        if (proposal.kind !== "yielding") throw new Error("Expected yielding");

        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        setPluginHookProvider({
          listHooks: (hook) =>
            hook === "message.dispatch"
              ? [
                  {
                    pluginId: "test-limiter",
                    handler: () => ({
                      action: "wait" as const,
                      reason: "Held by test limiter",
                    }),
                  },
                ]
              : [],
          invokeHook: async (_plugin, _label, run) => ({
            ok: true,
            value: await run(),
          }),
          decisionTimeoutMs: 10_000,
        });

        deliverExit(world, job, { exitCode: 0 });
        await vi.waitFor(() => {
          expect(
            getWait(harness.db, proposal.waitId)?.explicitWaitingOn,
          ).toMatchObject({ kind: "plugin", pluginId: "test-limiter" });
        });
        expect(pendingSubmitCount(world, root.id)).toBe(0);

        setPluginHookProvider(undefined);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "plugin-unregistered",
          pluginId: "test-limiter",
        });
        await vi.waitFor(() => {
          expect(pendingSubmitCount(world, root.id)).toBe(1);
        });
        expect(
          getWait(harness.db, proposal.waitId)?.explicitWaitingOn,
        ).toBeNull();
      } finally {
        setPluginHookProvider(undefined);
      }
    });
  });

  it("syncs terminal.retain frames across yield, daemon reconnect, cancel, and accept", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, HOST_ID);
      enableWaits(world);
      const root = seedChat(world);
      const job1 = seedTerminal(world, root);

      const retainFrames = (
        sessionId: string,
        calls: Array<[string, { type: string; terminalIds?: string[] }]>,
      ) =>
        calls
          .filter(
            ([sid, msg]) => sid === sessionId && msg.type === "terminal.retain",
          )
          .map(([, msg]) => msg.terminalIds);

      const sendSpy = vi.spyOn(harness.hub, "sendDaemonSessionMessage");

      await ownerSend(world, root.id, "Wait for first terminal");
      const first = await startSubmittedTurn(world, root.id);

      const proposal1 = await yieldFor(world, first, [
        { kind: "terminal", id: job1.id },
      ]);

      if (proposal1.kind !== "yielding") throw new Error("Expected yielding");
      expect(retainFrames(world.sessionId, sendSpy.mock.calls)).toEqual([
        [job1.id],
      ]);

      const secondSession = seedSession(harness.deps, HOST_ID);
      const socket2Messages: string[] = [];

      onDaemonSocketOpen(harness.deps, {
        hostId: HOST_ID,
        sessionId: secondSession.id,
        socket: {
          close() {},
          send(data: string) {
            socket2Messages.push(data);
          },
        },
      });

      expect(
        socket2Messages
          .map(
            (raw) =>
              JSON.parse(raw) as { type: string; terminalIds?: string[] },
          )
          .filter((msg) => msg.type === "terminal.retain")
          .map((msg) => msg.terminalIds),
      ).toEqual([[job1.id]]);

      registerTestHostRpcCapture(harness.deps, {
        hostId: HOST_ID,
        sessionId: secondSession.id,
      });

      const cancelRes = await ownerRequest(
        world,
        `/threads/${root.id}/explicit-waits/${proposal1.waitId}/cancel`,
        { generation: 1 },
      );

      expect(cancelRes.status).toBe(200);
      expect(retainFrames(secondSession.id, sendSpy.mock.calls)).toEqual([
        [job1.id],
        [],
      ]);

      world.sessionId = secondSession.id;
      const job2 = seedTerminal(world, root);
      await ownerSend(world, root.id, "Wait for second terminal");
      const second = await startSubmittedTurn(world, root.id);

      const proposal2 = await yieldFor(world, second, [
        { kind: "terminal", id: job2.id },
      ]);

      if (proposal2.kind !== "yielding") throw new Error("Expected yielding");
      expect(retainFrames(secondSession.id, sendSpy.mock.calls)).toEqual([
        [job1.id],
        [],
        [job2.id],
      ]);

      deliverExit(world, job2, { exitCode: 0 });
      await settleDispatch(world);
      const resumed = await startSubmittedTurn(world, root.id);
      expect(getWait(harness.db, proposal2.waitId)?.explicitPhase).toBe(
        "accepted",
      );
      expect(retainFrames(secondSession.id, sendSpy.mock.calls)).toEqual([
        [job1.id],
        [],
        [job2.id],
        [],
      ]);
      await endTurn(world, resumed, "completed");
    });
  });
});
