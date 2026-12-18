import {
  archiveThread,
  createTerminalSession,
  getTerminalSession,
  threadWaitConditions,
  updateTerminalSession,
  type TerminalSessionRow,
} from "@omnyo/db";
import { inboxWaitRegisterResponseSchema, type Thread } from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getWait } from "../../src/services/inbox/store.js";
import {
  listPendingEventKeys,
  reportEvent,
  runInboxDueSweep,
} from "../../src/services/inbox/waits.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { seedSession } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  agentRequest,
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
    status: "running",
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
  options: { by?: number; key?: string; events?: string[] } = {},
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

describe("thread command terminal completion waits", () => {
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
      const response = await registerTerminalWait(world, thread, terminal);
      expect(response.status).toBe(200);

      const { wait } = inboxWaitRegisterResponseSchema.parse(
        await response.json(),
      );

      expect(storedResult(world, wait.id)).toBe(
        "The terminal closed after cancellation was requested. The process exit code is unavailable.",
      );

      const wake = await startSubmittedTurn(world, thread.id);
      await endTurn(world, wake, "completed");
      expect(getWait(harness.db, wait.id)?.status).toBe("closed");

      const retry = await registerTerminalWait(world, thread, terminal);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        wait: { id: wait.id, status: "closed" },
        existing: true,
      });
      await settleDispatch(world);
      expect(pendingSubmitCount(world, thread.id)).toBe(0);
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
