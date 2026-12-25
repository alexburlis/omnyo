import {
  getThread,
  isThreadQueueAutoSendPaused,
  listEvents,
  listQueuedThreadMessages,
} from "@omnyo/db";
import {
  inboxSnapshotSchema,
  threadListEntrySchema,
  threadScope,
  turnScope,
} from "@omnyo/domain";
import { groupHostDaemonEvents } from "@omnyo/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import {
  listQueuedCommands,
  listQueuedThreadCommands,
  internalAuthHeaders,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { createUserQuestionPayload } from "../helpers/pending-interactions.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedProjectWithSource,
  seedStoredEvent,
  seedThread,
  seedThreadFixture,
  seedThreadIdentity,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { applyLoggedThreadLifecycleEvent } from "../../src/services/threads/lifecycle-outcome.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  requestThreadStopForCurrentState,
  stopThreadForCurrentState,
} from "../../src/services/threads/thread-lifecycle.js";

describe("thread runtime stop", () => {
  for (const status of ["idle", "error"] as const) {
    for (const historical of [false, true]) {
      it(`announces each accepted Stop for a detached ${status} thread with historical interruption ${historical}`, async () => {
        await withTestHarness(async (harness) => {
          const { thread } = seedThreadFixture(harness, {
            thread: { status, visibility: "hidden" },
          });

          if (historical)
            seedStoredEvent(harness.deps, {
              threadId: thread.id,
              sequence: 1,
              type: "system/thread/interrupted",
              scope: threadScope(),
              data: { reason: "manual-stop" },
            });
          const notify = vi.spyOn(harness.hub, "notifyThread");

          for (let request = 1; request <= 2; request += 1) {
            const response = harness.app.request(
              `/api/v1/threads/${thread.id}/stop`,
              { method: "POST" },
            );

            const release = await waitForQueuedCommand(
              harness,
              ({ command }) =>
                command.type === "thread.stop" &&
                command.threadId === thread.id &&
                command.intent === "release",
            );

            const publishedBeforeRelease = listEvents(harness.db, {
              threadId: thread.id,
            }).filter(
              (event) => event.type === "system/thread/interrupted",
            ).length;

            await reportQueuedCommandSuccess(harness, release, {
              providerCheckpointId: null,
            });
            expect((await response).status).toBe(200);

            const interrupted = listEvents(harness.db, {
              threadId: thread.id,
            }).filter((event) => event.type === "system/thread/interrupted");

            expect(interrupted).toHaveLength(Number(historical) + request);
            expect(publishedBeforeRelease).toBe(Number(historical) + request);
            expect(JSON.parse(interrupted.at(-1)!.data)).toMatchObject({
              reason: "manual-stop",
            });
            expect(notify).toHaveBeenCalledWith(
              thread.id,
              ["events-appended"],
              {
                kind: "resource",
                resourceKind: "thread",
                resourceId: thread.id,
              },
              expect.objectContaining({
                eventTypes: ["system/thread/interrupted"],
                timelineSequence: interrupted.at(-1)!.sequence,
              }),
            );
          }
        });
      });
    }
  }

  it("releases and dismisses a question when the runtime ends during a failed interrupt", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        turnId: "shutdown-turn",
        providerThreadId: "shutdown-provider-thread",
      });
      harness.deps.pendingInteractions.registerPendingInteraction({
        interaction: {
          threadId: thread.id,
          turnId: "shutdown-turn",
          providerId: thread.providerId,
          providerThreadId: "shutdown-provider-thread",
          providerRequestId: "shutdown-question",
          payload: createUserQuestionPayload(),
        },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        {
          method: "POST",
        },
      );

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      expect(interrupt.command).toMatchObject({ intent: "interrupt" });
      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.succeeded" },
        threadId: thread.id,
      });
      await reportQueuedCommandError(harness, interrupt, {
        errorCode: "command_failed",
        errorMessage: "Runtime shutting down",
      });

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
      });
      expect((await responsePromise).status).toBe(200);
      expect(
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        ),
      ).toEqual([]);
    });
  });

  for (const outcome of ["released", "retained", "failed"] as const) {
    it(`settles a stranded question only once an idle runtime is stopped (${outcome})`, async () => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness, {
          thread: { status: "idle", visibility: "hidden" },
        });

        seedTurnStarted(harness.deps, {
          threadId: thread.id,
          turnId: "stranded-turn",
          providerThreadId: "stranded-provider-thread",
        });

        const registered =
          harness.deps.pendingInteractions.registerPendingInteraction({
            interaction: {
              threadId: thread.id,
              turnId: "stranded-turn",
              providerId: thread.providerId,
              providerThreadId: "stranded-provider-thread",
              providerRequestId: "stranded-question",
              payload: createUserQuestionPayload(),
            },
          });

        expect(registered.outcome).toBe("created");

        const responsePromise = harness.app.request(
          `/api/v1/threads/${thread.id}/stop`,
          { method: "POST" },
        );

        const release = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" && command.threadId === thread.id,
        );

        expect(release.command).toMatchObject({ intent: "release" });

        if (outcome === "failed") {
          await reportQueuedCommandError(harness, release, {
            errorCode: "test_release_failure",
            errorMessage: "Runtime shutting down",
          });
          expect((await responsePromise).status).toBeGreaterThanOrEqual(500);
          expect(
            harness.deps.pendingInteractions.listPendingThreadInteractions(
              thread.id,
            ),
          ).toHaveLength(1);

          return;
        }

        await reportQueuedCommandSuccess(harness, release, {
          providerCheckpointId: null,
          activeTurnRetained: outcome === "retained",
        });

        if (outcome === "retained") {
          expect(
            harness.deps.pendingInteractions.listPendingThreadInteractions(
              thread.id,
            ),
          ).toHaveLength(1);

          const interrupt = await waitForQueuedCommand(
            harness,
            ({ command }) =>
              command.type === "thread.stop" &&
              command.threadId === thread.id &&
              command.intent === "interrupt",
          );

          await reportQueuedCommandSuccess(harness, interrupt, {
            providerCheckpointId: null,
          });
        }

        expect((await responsePromise).status).toBe(200);
        expect(
          harness.deps.pendingInteractions.listPendingThreadInteractions(
            thread.id,
          ),
        ).toEqual([]);

        if (registered.outcome === "created") {
          expect(
            harness.deps.pendingInteractions.getThreadInteraction({
              threadId: thread.id,
              interactionId: registered.interaction.id,
            }),
          ).toMatchObject({
            status: "interrupted",
            statusReason: "Thread stopped by user request",
          });
        }
      });
    });
  }

  for (const status of ["idle", "error"] as const) {
    it(`interrupts a turn the daemon kept when the server believed the thread was ${status}`, async () => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedThreadFixture(harness, {
          thread: { status, visibility: "hidden" },
        });

        seedTurnStarted(harness.deps, {
          environmentId: environment.id,
          providerThreadId: "provider-retained",
          threadId: thread.id,
          turnId: "turn-retained",
        });

        const responsePromise = harness.app.request(
          `/api/v1/threads/${thread.id}/stop`,
          { method: "POST" },
        );

        const release = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" &&
            command.threadId === thread.id &&
            command.intent === "release",
        );

        await reportQueuedCommandSuccess(harness, release, {
          providerCheckpointId: null,
          activeTurnRetained: true,
        });

        const interrupt = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" &&
            command.threadId === thread.id &&
            command.intent === "interrupt",
        );

        expect(getThread(harness.db, thread.id)?.status).toBe("stopping");
        await reportQueuedCommandSuccess(harness, interrupt, {
          providerCheckpointId: null,
        });

        const response = await responsePromise;
        expect(response.status).toBe(200);
        expect(getThread(harness.db, thread.id)?.status).toBe("idle");
        const events = listEvents(harness.db, { threadId: thread.id });
        expect(
          events.filter((event) => event.type === "system/thread/interrupted"),
        ).toHaveLength(1);

        const completion = events.find(
          (event) =>
            event.type === "turn/completed" && event.turnId === "turn-retained",
        );

        expect(completion).toBeDefined();
        expect(JSON.parse(completion?.data ?? "{}")).toMatchObject({
          status: "interrupted",
        });
      });
    });
  }

  it("clears context after interrupting a turn the daemon kept", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-retained",
        threadId: thread.id,
        turnId: "turn-retained",
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/context/clear`,
        { method: "POST" },
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandSuccess(harness, interrupt, {
        providerCheckpointId: null,
      });

      const response = await responsePromise;
      expect(response.status, await response.clone().text()).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) =>
            event.type === "system/operation" &&
            JSON.parse(event.data).operation === "context_clear",
        ),
      ).toHaveLength(1);
    });
  });

  it("shares one release and one interrupt across concurrent stops of a kept turn", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-retained",
        threadId: thread.id,
        turnId: "turn-retained",
      });

      const first = harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      const second = harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });

      expect(listQueuedCommands(harness, "thread.stop")).toHaveLength(1);
      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      expect(listQueuedCommands(harness, "thread.stop")).toHaveLength(1);
      await reportQueuedCommandSuccess(harness, interrupt, {
        providerCheckpointId: null,
      });

      expect((await first).status).toBe(200);
      expect((await second).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toHaveLength(2);
    });
  });

  it("leaves a kept turn stopping when the escalated interrupt fails", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-retained",
        threadId: thread.id,
        turnId: "turn-retained",
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandError(harness, interrupt, {
        errorCode: "test_interrupt_failure",
        errorMessage: "Test interrupt failure",
      });

      expect((await responsePromise).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");
      expect(
        listEvents(harness.db, { threadId: thread.id }).find(
          (event) =>
            event.type === "turn/completed" && event.turnId === "turn-retained",
        ),
      ).toBeUndefined();
    });
  });

  it("interrupts a turn that starts while an explicit stop's release is pending", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const responsePromise = Promise.resolve(
        harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
          method: "POST",
        }),
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.started" },
        threadId: thread.id,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-new",
        threadId: thread.id,
        turnId: "turn-started-during-release",
      });
      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      const settledEarly = await Promise.race([
        responsePromise.then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
      ]);

      expect(settledEarly).toBe("pending");
      await reportQueuedCommandSuccess(harness, interrupt, {
        providerCheckpointId: null,
      });

      expect((await responsePromise).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");

      const completion = listEvents(harness.db, { threadId: thread.id }).find(
        (event) =>
          event.type === "turn/completed" &&
          event.turnId === "turn-started-during-release",
      );

      expect(JSON.parse(completion?.data ?? "{}")).toMatchObject({
        status: "interrupted",
      });
    });
  });

  it("makes a stop that joins a pending release wait for the escalated interrupt", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const first = harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.started" },
        threadId: thread.id,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-new",
        threadId: thread.id,
        turnId: "turn-active-at-second-stop",
      });

      const second = Promise.resolve(
        harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
          method: "POST",
        }),
      );

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        listQueuedThreadCommands(harness, "thread.stop", thread.id),
      ).toEqual([expect.objectContaining({ intent: "release" })]);

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      const settledEarly = await Promise.race([
        second.then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
      ]);

      expect(settledEarly).toBe("pending");
      expect(
        listQueuedThreadCommands(harness, "thread.stop", thread.id),
      ).toHaveLength(1);
      await reportQueuedCommandSuccess(harness, interrupt, {
        providerCheckpointId: null,
      });

      expect((await first).status).toBe(200);
      expect((await second).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toHaveLength(2);
    });
  });

  it("still dispatches an interrupt requested while an explicit stop's release is pending", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      applyLoggedThreadLifecycleEvent(harness.deps, {
        event: { type: "run.started" },
        threadId: thread.id,
      });
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-new",
        threadId: thread.id,
        turnId: "turn-stopped-by-request",
      });
      requestThreadStopForCurrentState(
        harness.deps,
        { ...thread, status: "active" },
        { hostId: environment.hostId, id: environment.id },
      );

      const dispatched = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
      });

      const awaited = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.stop" &&
          queued.command.threadId === thread.id &&
          queued.command.intent === "interrupt" &&
          queued.row.cursor !== dispatched.row.cursor,
      );

      await reportQueuedCommandSuccess(harness, dispatched, {
        providerCheckpointId: null,
      });
      await reportQueuedCommandSuccess(harness, awaited, {
        providerCheckpointId: null,
      });

      expect((await responsePromise).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");

      const completion = listEvents(harness.db, { threadId: thread.id }).find(
        (event) =>
          event.type === "turn/completed" &&
          event.turnId === "turn-stopped-by-request",
      );

      expect(JSON.parse(completion?.data ?? "{}")).toMatchObject({
        status: "interrupted",
      });
    });
  });

  it("rejects a caller that requires a stopped thread when the escalated interrupt fails", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-retained",
        threadId: thread.id,
        turnId: "turn-retained",
      });

      const stopPromise = stopThreadForCurrentState(
        harness.deps,
        thread,
        environment,
        { requireStopped: true },
      );

      const settled = stopPromise.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandError(harness, interrupt, {
        errorCode: "test_interrupt_failure",
        errorMessage: "Test interrupt failure",
      });

      const outcome = await settled;
      expect(outcome.ok).toBe(false);
      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");
    });
  });

  it("keeps background work running after a retained release and failed interrupt", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-retained",
        threadId: thread.id,
        turnId: "turn-retained",
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 2,
        type: "item/started",
        scope: turnScope("turn-retained"),
        providerThreadId: "provider-retained",
        itemId: "task:retained-command",
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "provider-retained",
          item: {
            type: "backgroundTask",
            id: "task:retained-command",
            taskType: "local_bash",
            description: "Running command",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
          },
        },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        {
          method: "POST",
        },
      );

      const release = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "release",
      );

      await reportQueuedCommandSuccess(harness, release, {
        providerCheckpointId: null,
        activeTurnRetained: true,
      });

      const interrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandError(harness, interrupt, {
        errorCode: "test_interrupt_failure",
        errorMessage: "Test interrupt failure",
      });
      await responsePromise;
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "item/backgroundTask/completed",
        ),
      ).toHaveLength(0);
      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");

      const retry = harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });

      const retriedInterrupt = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" &&
          command.threadId === thread.id &&
          command.intent === "interrupt",
      );

      await reportQueuedCommandSuccess(harness, retriedInterrupt, {
        providerCheckpointId: null,
      });
      expect((await retry).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "item/backgroundTask/completed",
        ),
      ).toHaveLength(1);
    });
  });

  it("settles background commands terminated by an idle runtime release", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "item/started",
        scope: turnScope("turn-1"),
        providerThreadId: "provider-thread-1",
        itemId: "task:orphaned-waiter",
        itemKind: "backgroundTask",
        data: {
          providerThreadId: "provider-thread-1",
          item: {
            type: "backgroundTask",
            id: "task:orphaned-waiter",
            taskType: "local_bash",
            description: "Wait for tests",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
          },
        },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });

      expect((await responsePromise).status).toBe(200);

      const taskCompletions = listEvents(harness.db, {
        threadId: thread.id,
      }).filter((event) => event.type === "item/backgroundTask/completed");

      expect(taskCompletions).toHaveLength(1);
      expect(JSON.parse(taskCompletions[0]!.data)).toMatchObject({
        item: { status: "interrupted", taskStatus: "stopped" },
      });
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toHaveLength(1);
    });
  });

  it("waits for an active runtime release and settles the thread", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      expect(stop.command).toMatchObject({ intent: "interrupt" });
      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });

      const response = await responsePromise;
      expect(response.status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(
        listEvents(harness.db, { threadId: thread.id }).filter(
          (event) => event.type === "system/thread/interrupted",
        ),
      ).toHaveLength(1);
    });
  });

  it("keeps a startup-parked message paused after a manual stop until explicitly sent", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      const queueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Park while the turn starts" }],
            mode: "steer",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          }),
        },
      );

      expect(queueResponse.status).toBe(200);
      await expect(readJson(queueResponse)).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "turn-starting" } },
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);

      const stopResponsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopResponsePromise).status).toBe(200);

      const queuedMessage = listQueuedThreadMessages(harness.db, thread.id)[0]!;

      const staleStart = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: thread.id,
              event: {
                type: "thread/identity",
                threadId: thread.id,
                providerThreadId: "provider-stopped-runtime",
                scope: threadScope(),
              },
            },
            {
              threadId: thread.id,
              event: {
                type: "turn/started",
                threadId: thread.id,
                providerThreadId: "provider-stopped-runtime",
                scope: turnScope("turn-stopped-runtime"),
              },
            },
          ]),
        }),
      });

      expect(staleStart.status).toBe(200);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(isThreadQueueAutoSendPaused(harness.db, thread.id)).toBe(true);

      const laterQueueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queue after the stop" }],
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          }),
        },
      );

      expect(
        laterQueueResponse.status,
        await laterQueueResponse.clone().text(),
      ).toBe(201);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "thread-ready",
        threadId: thread.id,
      });
      const pausedMessages = listQueuedThreadMessages(harness.db, thread.id);
      expect(pausedMessages).toHaveLength(2);
      expect(pausedMessages[0]?.id).toBe(queuedMessage.id);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(200);
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
      ).toEqual([pausedMessages[1]!.id]);
      expect(getThread(harness.db, thread.id)?.status).toBe("active");
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(1);

      const acceptedStart = await harness.app.request(
        "/internal/session/events",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            eventGroups: groupHostDaemonEvents([
              {
                threadId: thread.id,
                event: {
                  type: "turn/started",
                  threadId: thread.id,
                  providerThreadId: "provider-stopped-runtime",
                  scope: turnScope("turn-deliberate-resume"),
                },
              },
            ]),
          }),
        },
      );

      expect(acceptedStart.status).toBe(200);
      expect(isThreadQueueAutoSendPaused(harness.db, thread.id)).toBe(false);
    });
  });

  it("refreshes the child as blocked after Stop then enqueue without polluting parent, until Send now", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness);

      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
        status: "active",
      });

      seedThreadIdentity(harness.deps, {
        threadId: child.id,
        providerThreadId: "provider-child-turn",
      });
      seedTurnStarted(harness.deps, {
        threadId: child.id,
        turnId: "child-turn",
      });

      const stopping = harness.app.request(`/api/v1/threads/${child.id}/stop`, {
        method: "POST",
      });

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === child.id,
      );

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopping).status).toBe(200);

      const queueUrl = `/api/v1/threads/${child.id}/queued-messages`;

      const queued = await harness.app.request(queueUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          input: [{ type: "text", text: "Follow up after Stop" }],
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "full",
          serviceTier: "default",
        }),
      });

      expect(queued.status).toBe(201);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      const [message] = listQueuedThreadMessages(harness.db, child.id);
      expect(message).toBeDefined();
      expect(
        listQueuedThreadCommands(harness, "turn.submit", child.id),
      ).toHaveLength(0);

      const refresh = async () => {
        const list = await harness.app.request(
          `/api/v1/threads?threadIds=${child.id},${parent.id}`,
        );

        expect(list.status).toBe(200);

        return threadListEntrySchema.array().parse(await list.json());
      };

      const entries = await refresh();

      const childEntry = entries.find((row) => row.id === child.id);
      expect(childEntry?.status).toBe("idle");
      expect(childEntry?.work?.primary.label).toBe("blocked");
      expect(childEntry?.work?.primary.reason.text).toMatch(
        /paused after stop/i,
      );
      expect(childEntry?.work?.activity).toEqual([]);
      expect(childEntry?.work?.waits).toEqual([]);

      const parentEntry = entries.find((row) => row.id === parent.id);
      expect(parentEntry?.status).toBe("idle");
      expect(parentEntry?.work?.primary.label).not.toBe("blocked");
      expect(parentEntry?.work?.activity).toEqual([]);
      expect(parentEntry?.work?.waits).toEqual([]);

      const inbox = inboxSnapshotSchema.parse(
        await (await harness.app.request("/api/v1/inbox")).json(),
      );

      expect(inbox.waiting.map((entry) => entry.threadId)).not.toContain(
        parent.id,
      );

      const sent = await harness.app.request(
        `${queueUrl}/${message!.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sent.status).toBe(200);
      expect(listQueuedThreadMessages(harness.db, child.id)).toHaveLength(0);
      await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === child.id,
      );
      expect(
        listQueuedThreadCommands(harness, "turn.submit", child.id),
      ).toHaveLength(1);
      const running = await refresh();

      expect(
        running.find((row) => row.id === child.id)?.work?.primary.label,
      ).toBe("working");
      expect(
        running.find((row) => row.id === parent.id)?.work?.primary.label,
      ).not.toBe("working");
    });
  });

  it("accepts Send now while the stop is still in flight and dispatches when it lands", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      const queueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Run this next" }],
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          }),
        },
      );

      expect(queueResponse.status, await queueResponse.clone().text()).toBe(
        201,
      );
      const queuedMessage = listQueuedThreadMessages(harness.db, thread.id)[0]!;

      const stopResponsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status, await sendResponse.clone().text()).toBe(200);
      await expect(readJson(sendResponse)).resolves.toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "stopping" } },
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopResponsePromise).status).toBe(200);

      await vi.waitFor(() => {
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      });
      expect(getThread(harness.db, thread.id)?.status).toBe("active");
    });
  });

  it("keeps rows the user did not ask for behind the manual-stop pause when one is sent now", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      for (const text of ["Run this next", "But not this one"]) {
        const queueResponse = await harness.app.request(
          `/api/v1/threads/${thread.id}/queued-messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input: [{ type: "text", text }],
              model: "gpt-5",
              permissionMode: "full",
              reasoningLevel: "medium",
              serviceTier: "default",
            }),
          },
        );

        expect(queueResponse.status, await queueResponse.clone().text()).toBe(
          201,
        );
      }

      const [sentNow, heldBack] = listQueuedThreadMessages(
        harness.db,
        thread.id,
      );

      const stopResponsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${sentNow!.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(200);
      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopResponsePromise).status).toBe(200);

      await vi.waitFor(() => {
        expect(
          listQueuedThreadMessages(harness.db, thread.id).map((row) => row.id),
        ).toEqual([heldBack!.id]);
      });
      expect(getThread(harness.db, thread.id)?.status).toBe("active");
      expect(isThreadQueueAutoSendPaused(harness.db, thread.id)).toBe(true);
    });
  });

  it("keeps the queue editable while a stop is in flight", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active", visibility: "hidden" },
      });

      const stopResponsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      expect(getThread(harness.db, thread.id)?.status).toBe("stopping");

      const queueResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Composed during the stop" }],
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          }),
        },
      );

      expect(queueResponse.status, await queueResponse.clone().text()).toBe(
        201,
      );
      const queuedMessage = listQueuedThreadMessages(harness.db, thread.id)[0]!;
      expect(JSON.parse(queuedMessage.waitingOn!)).toEqual({
        kind: "stopping",
      });

      const editResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Edited during the stop" }],
            expectedUpdatedAt: queuedMessage.updatedAt,
          }),
        },
      );

      expect(editResponse.status, await editResponse.clone().text()).toBe(200);

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopResponsePromise).status).toBe(200);

      await vi.waitFor(() => {
        expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      });
      expect(getThread(harness.db, thread.id)?.status).toBe("active");
    });
  });

  it("announces Stop and releases the runtime when the turn completes during the stop", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const stalePromise = stopThreadForCurrentState(
        harness.deps,
        { ...thread, status: "active" },
        environment,
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      expect(stop.command).toMatchObject({ intent: "release" });

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      await stalePromise;

      expect(getThread(harness.db, thread.id)?.status).toBe("idle");

      const interruptions = listEvents(harness.db, {
        threadId: thread.id,
      }).filter((event) => event.type === "system/thread/interrupted");

      expect(interruptions).toHaveLength(1);
      expect(JSON.parse(interruptions[0]!.data)).toMatchObject({
        reason: "manual-stop",
      });
    });
  });

  it("makes concurrent stops share one release and one result", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const first = harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
        method: "POST",
      });

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      const second = Promise.resolve(
        harness.app.request(`/api/v1/threads/${thread.id}/stop`, {
          method: "POST",
        }),
      );

      const settledEarly = await Promise.race([
        second.then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
      ]);

      expect(settledEarly).toBe("pending");
      expect(listQueuedCommands(harness, "thread.stop")).toHaveLength(1);

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });

      expect((await first).status).toBe(200);
      expect((await second).status).toBe(200);
    });
  });

  it("reports a failed release to the caller", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle", visibility: "hidden" },
      });

      const responsePromise = harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === thread.id,
      );

      await reportQueuedCommandError(harness, stop, {
        errorCode: "test_release_failure",
        errorMessage: "Test release failure",
      });

      expect((await responsePromise).status).toBeGreaterThanOrEqual(500);
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });

  it("reports success when the release cannot reach a disconnected host", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host-release-offline" });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
        visibility: "hidden",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({ ok: true });
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    });
  });
});
