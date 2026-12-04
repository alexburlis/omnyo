import { getThread, listEvents, updateThread } from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnRequestEventDataSchema,
  turnScope,
} from "@omnyo/domain";
import { retryTurnRequestSchema } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OWNER_ACTOR } from "../../src/services/inbox/actor.js";
import { runPeriodicSweeps } from "../../src/services/system/periodic-sweeps.js";
import { applyLoggedThreadLifecycleEvent } from "../../src/services/threads/lifecycle-outcome.js";
import {
  stopRunsWhoseTurnNeverStarted,
  TURN_START_DEADLINE_MS,
  TURN_START_DEADLINE_RECONNECT_GRACE_MS,
} from "../../src/services/threads/thread-lifecycle.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { retryFailedTurn } from "../../src/services/threads/turn-retry.js";
import {
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(() => {
  vi.useRealTimers();
});

function seedIdleThread(
  harness: TestAppHarness,
  value: number,
  withParent = false,
) {
  const { host, session } = seedHostSession(harness.deps, {
    id: `host-turn-start-deadline-${value}`,
  });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: `/tmp/turn-start-deadline-${value}`,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/turn-start-deadline-${value}`,
    status: "ready",
  });

  const parent = withParent
    ? seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
        title: "Parent",
      })
    : null;

  if (parent !== null) {
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: `provider-turn-start-deadline-parent-${value}`,
      threadId: parent.id,
    });
  }

  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
    parentThreadId: parent?.id ?? null,
  });

  const providerThreadId = `provider-turn-start-deadline-${value}`;
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId,
    threadId: thread.id,
  });

  return {
    environment,
    parent,
    providerThreadId,
    sessionId: session.id,
    thread,
  };
}

function parentSystemRequests(harness: TestAppHarness, parentThreadId: string) {
  return listEvents(harness.db, { threadId: parentThreadId })
    .filter((row) => row.type === "client/turn/requested")
    .map((row) => turnRequestEventDataSchema.parse(JSON.parse(row.data)))
    .filter((data) => data.initiator === "system");
}

async function sendTurnThatNeverStarts(
  harness: TestAppHarness,
  fixture: ReturnType<typeof seedIdleThread>,
  text: string,
): Promise<void> {
  await acceptThreadSendRequest(harness.deps, {
    thread: fixture.thread,
    payload: { input: textInput(text), mode: "auto" },
  });

  const submit = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === fixture.thread.id,
  );

  await reportQueuedCommandSuccess(harness, submit, { trace: { spans: [] } });
  expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
}

async function sweepAt(harness: TestAppHarness, now: number): Promise<void> {
  vi.setSystemTime(now);
  await runPeriodicSweeps({
    ...harness.deps,
    pluginSchedules: harness.pluginService,
    plugins: harness.pluginService,
  });
}

async function settleDeadlineStop(
  harness: TestAppHarness,
  threadId: string,
): Promise<void> {
  expect(getThread(harness.db, threadId)?.status).toBe("stopping");

  const stop = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "thread.stop" && command.threadId === threadId,
  );

  await reportQueuedCommandSuccess(harness, stop, {
    providerCheckpointId: null,
  });
}

function deadlineErrorCount(harness: TestAppHarness, threadId: string): number {
  return listEvents(harness.db, { threadId }).filter(
    (event) =>
      event.type === "system/error" &&
      JSON.parse(event.data).code === "provider_turn_start_deadline",
  ).length;
}

function isTurnSubmitFor(threadId: string, text: string) {
  return ({ command }: { command: { type: string } & object }) =>
    command.type === "turn.submit" &&
    "threadId" in command &&
    command.threadId === threadId &&
    JSON.stringify(command).includes(text);
}

describe("turn start deadline", () => {
  it("fails a run whose requested turn never started, and Retry sends it again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 1);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS - 1_000);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.thread.id);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);

      await retryFailedTurn(harness.deps, {
        actor: OWNER_ACTOR,
        thread: getThread(harness.db, fixture.thread.id)!,
        request: retryTurnRequestSchema.parse({}),
      });
      await waitForQueuedCommand(
        harness,
        isTurnSubmitFor(fixture.thread.id, "never starts"),
      );
    });
  });

  it("sends a new message after failing a run whose turn never started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 2);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.thread.id);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");

      await acceptThreadSendRequest(harness.deps, {
        thread: getThread(harness.db, fixture.thread.id)!,
        payload: { input: textInput("try again"), mode: "auto" },
      });
      await waitForQueuedCommand(
        harness,
        isTurnSubmitFor(fixture.thread.id, "try again"),
      );
    });
  });

  it("keeps the deadline when only the thread's metadata changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 3);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS - 60_000);
      updateThread(harness.db, harness.deps.hub, fixture.thread.id, {
        title: "Renamed while waiting",
        lastReadAt: Date.now(),
      });

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 60_000);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("stopping");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);
    });
  });

  it("leaves a run alone once its turn has started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 4);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "starts");
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        threadId: fixture.thread.id,
        turnId: "turn-long",
      });

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS * 10);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toEqual([]);
    });
  });

  it.each([
    {
      evidence: "matching acceptance and recent foreground output",
      stops: false,
    },
    { evidence: "acceptance for a different request", stops: true },
    { evidence: "only old foreground output", stops: true },
    { evidence: "only recent delegated output", stops: true },
  ])("decides whether to stop with $evidence", async ({ evidence, stops }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 14);
      const startedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "Run a check");

      const context = {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
      };

      const foregroundId = "turn-check";
      const delegatedId = "turn-worker";
      const foreground = turnScope(foregroundId);
      const delegated = turnScope(delegatedId);
      seedTurnStarted(harness.deps, { ...context, turnId: foregroundId });
      seedTurnStarted(harness.deps, { ...context, turnId: delegatedId });
      seedEvent(harness.deps, {
        ...context,
        sequence: 100,
        type: "item/completed",
        scope: delegated,
        data: {
          item: {
            id: "worker-result",
            type: "agentMessage",
            text: "Check returned",
            parentToolCallId: "delegate-check",
          },
        },
      });
      seedEvent(harness.deps, {
        ...context,
        sequence: 101,
        type: "turn/completed",
        scope: delegated,
        data: {
          providerThreadId: context.providerThreadId,
          status: "completed",
        },
      });

      const requestId = encodeClientTurnRequestIdNumber({ value: 102 });
      seedEvent(harness.deps, {
        ...context,
        sequence: 102,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId,
          input: textInput("Also check the output"),
          target: { kind: "steer", expectedTurnId: foregroundId },
          initiator: "user",
          senderThreadId: null,
          request: { method: "turn/start", params: {} },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          source: "tell",
        },
      });
      seedEvent(harness.deps, {
        ...context,
        sequence: 103,
        type: "turn/input/accepted",
        scope: foreground,
        data: {
          providerThreadId: context.providerThreadId,
          clientRequestId:
            evidence === "acceptance for a different request"
              ? encodeClientTurnRequestIdNumber({ value: 99 })
              : requestId,
        },
      });

      const sweepTime = startedAt + TURN_START_DEADLINE_MS + 30_000;

      if (evidence !== "only old foreground output") {
        vi.setSystemTime(sweepTime - 2_000);
      }

      seedEvent(harness.deps, {
        ...context,
        sequence: 104,
        type: "item/completed",
        scope: foreground,
        data: {
          item: {
            id: "check-output",
            type: "agentMessage",
            text: "Output checked",
            ...(evidence === "only recent delegated output"
              ? { parentToolCallId: "delegate-check" }
              : {}),
          },
        },
      });

      await sweepAt(harness, sweepTime);

      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(
        stops ? 1 : 0,
      );
      expect(
        listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
      ).toHaveLength(stops ? 1 : 0);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe(
        stops ? "stopping" : "active",
      );
    });
  });

  it("leaves a long run alone between a completed turn and its next start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 5);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "long run");
      vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS * 3);
      seedTurnStarted(harness.deps, {
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        threadId: fixture.thread.id,
        turnId: "turn-finished",
      });
      seedEvent(harness.deps, {
        threadId: fixture.thread.id,
        environmentId: fixture.environment.id,
        providerThreadId: fixture.providerThreadId,
        sequence: 100,
        type: "turn/completed",
        scope: turnScope("turn-finished"),
        data: {
          providerThreadId: fixture.providerThreadId,
          status: "completed",
        },
      });

      await sweepAt(harness, Date.now() + 60_000);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
    });
  });

  it("skips a thread whose host daemon is offline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 6);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "offline");
      harness.hub.unregisterDaemon(fixture.sessionId);

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS * 2);

      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
      expect(
        listEvents(harness.db, { threadId: fixture.thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toEqual([]);
    });
  });

  it("waits a minute after the host reconnects before stopping a run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 7);
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "reconnects");
      harness.hub.unregisterDaemon(fixture.sessionId);

      const reconnectedAt = requestedAt + TURN_START_DEADLINE_MS * 2;
      vi.setSystemTime(reconnectedAt);
      registerTestHostRpcCapture(harness, {
        hostId: fixture.environment.hostId,
        sessionId: fixture.sessionId,
      });

      await sweepAt(
        harness,
        reconnectedAt + TURN_START_DEADLINE_RECONNECT_GRACE_MS - 1_000,
      );
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("active");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);

      await sweepAt(
        harness,
        reconnectedAt + TURN_START_DEADLINE_RECONNECT_GRACE_MS + 1_000,
      );
      await settleDeadlineStop(harness, fixture.thread.id);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
      expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(1);
    });
  });

  it.each([
    { settlesThread: true, status: "idle" },
    { settlesThread: false, status: "active" },
  ])(
    "leaves a long turn alone when it completes after the sweep lists it (thread $status)",
    async ({ settlesThread, status }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      await withTestHarness(async (harness) => {
        const fixture = seedIdleThread(harness, settlesThread ? 8 : 9);
        const requestedAt = Date.now();
        await sendTurnThatNeverStarts(harness, fixture, "long turn");
        seedTurnStarted(harness.deps, {
          environmentId: fixture.environment.id,
          providerThreadId: fixture.providerThreadId,
          threadId: fixture.thread.id,
          turnId: "turn-long",
        });
        vi.setSystemTime(requestedAt + TURN_START_DEADLINE_MS * 8);

        const connectedAt = harness.hub.getDaemonConnectedAtForHost.bind(
          harness.hub,
        );

        vi.spyOn(harness.hub, "getDaemonConnectedAtForHost").mockImplementation(
          (hostId) => {
            seedEvent(harness.deps, {
              threadId: fixture.thread.id,
              environmentId: fixture.environment.id,
              providerThreadId: fixture.providerThreadId,
              sequence: 100,
              type: "turn/completed",
              scope: turnScope("turn-long"),
              data: {
                providerThreadId: fixture.providerThreadId,
                status: "completed",
              },
            });

            if (settlesThread) {
              applyLoggedThreadLifecycleEvent(harness.deps, {
                event: { type: "run.succeeded" },
                threadId: fixture.thread.id,
              });
            }

            return connectedAt(hostId);
          },
        );

        stopRunsWhoseTurnNeverStarted(harness.deps, Date.now());

        expect(harness.hub.getDaemonConnectedAtForHost).toHaveBeenCalledTimes(
          1,
        );
        expect(getThread(harness.db, fixture.thread.id)?.status).toBe(status);
        expect(deadlineErrorCount(harness, fixture.thread.id)).toBe(0);
        expect(
          listQueuedThreadCommands(harness, "thread.stop", fixture.thread.id),
        ).toEqual([]);
      });
    },
  );

  it("tells the parent when Omnyo stops a child whose turn never started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await withTestHarness(async (harness) => {
      const fixture = seedIdleThread(harness, 10, true);
      const parentId = fixture.parent!.id;
      const requestedAt = Date.now();
      await sendTurnThatNeverStarts(harness, fixture, "never starts");

      await sweepAt(harness, requestedAt + TURN_START_DEADLINE_MS + 1_000);
      await settleDeadlineStop(harness, fixture.thread.id);
      expect(getThread(harness.db, fixture.thread.id)?.status).toBe("error");
      vi.setSystemTime(Date.now() + 5_000);

      await vi.waitFor(
        () =>
          expect(parentSystemRequests(harness, parentId)).toMatchObject([
            { systemMessageKind: "child-failed" },
          ]),
        { timeout: 5_000 },
      );
      expect(
        JSON.stringify(parentSystemRequests(harness, parentId)[0]?.input),
      ).toContain(
        "was stopped by Omnyo because its provider did not start the turn within 5 minutes",
      );
    });
  });
});
