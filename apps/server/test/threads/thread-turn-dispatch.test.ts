import { eq } from "drizzle-orm";
import {
  getLastStoredTurnRequestEvent,
  getQueuedThreadMessage,
  getThread,
  listEvents,
  hosts,
  threads,
  threadFailures,
  listQueuedThreadMessages,
} from "@omnyo/db";
import { getExplicitClaim } from "../../src/services/inbox/explicit-dispatch.js";
import { getOpenTurnMark, getWait } from "../../src/services/inbox/store.js";
import * as readiness from "../../src/services/system/machine-readiness.js";
import {
  reserveServerUpdateDrain,
  reserveServiceRestartDrain,
} from "../../src/services/system/server-update-drain.js";
import { dispatchExplicitResume } from "../../src/services/threads/dispatch-attempt.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { stopThreadForCurrentState } from "../../src/services/threads/thread-lifecycle.js";
import {
  appendThreadInterruptedEventInTransaction,
  parseStoredTurnRequestEvent,
} from "../../src/services/threads/thread-events.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { seedSuspension } from "../inbox/explicit-driver.js";
import {
  acceptSteer,
  endTurn,
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../inbox/inbox-driver.js";
import type { PromptInput } from "@omnyo/domain";
import { afterEach, expect, it, vi } from "vitest";
import { sendNextQueuedMessageIfPresent } from "../../src/services/threads/queued-messages.js";
import { dispatchTurnDuringReprovision } from "../../src/services/threads/thread-turn-dispatch.js";
import { readThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { buildExecutionOptions } from "../../src/services/threads/thread-commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedSession,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(() => vi.restoreAllMocks());

function seedReprovisionThread(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps);

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    status: "error",
    path: "/tmp/queued-reprovision",
    environmentProviderId: "personal-workspace",
    environmentProviderPluginId: "omnyo-plugin-environment-personal-workspace",
    isGitRepo: false,
  });

  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });

  return { environment, thread };
}

it("leaves reprovision unstarted when dispatch admission rejects the request", async () => {
  await withTestHarness(async (harness) => {
    const { environment, thread } = seedReprovisionThread(harness);

    const execution = await buildExecutionOptions(
      harness.deps,
      {
        model: "gpt-5",
        reasoningLevel: "medium",
        serviceTier: "default",
        permissionMode: "full",
      },
      { threadId: thread.id },
    );

    const eventsBefore = listEvents(harness.db, { threadId: thread.id });
    const notifyThread = vi.spyOn(harness.deps.hub, "notifyThread");
    const rejected = new Error("Dispatch admission rejected");
    let admissionStatus: string | undefined;

    await expect(
      dispatchTurnDuringReprovision({
        deps: harness.deps,
        environment,
        execution,
        initiator: "user",
        input: textInput("must remain undelivered"),
        senderThreadId: null,
        thread,
        beforeRequestAppendInTransaction: ({ tx }) => {
          admissionStatus = getThread(tx, thread.id)?.status;
          throw rejected;
        },
      }),
    ).rejects.toBe(rejected);

    expect(admissionStatus).toBe("idle");
    expect(getThread(harness.db, thread.id)?.status).toBe("idle");
    expect(readThreadProvisionContext(harness.db, thread.id)).toBeNull();
    expect(listEvents(harness.db, { threadId: thread.id })).toEqual(
      eventsBefore,
    );
    expect(notifyThread).not.toHaveBeenCalled();
  });
});

it("publishes queue consumption after the workspace reprovision is committed", async () => {
  await withTestHarness(async (harness) => {
    const { environment, thread } = seedReprovisionThread(harness);
    const input = textInput("Run after workspace recovery");
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: "provider-queued-reprovision",
      threadId: thread.id,
    });

    const queued = seedQueuedMessage(harness.deps, {
      threadId: thread.id,
      content: input,
      waitingOn: { kind: "thread-busy" },
    });

    const snapshots: {
      inTransaction: boolean;
      provisionInput: PromptInput[] | undefined;
    }[] = [];

    const stopObserving = harness.hub.onThreadChanged((id, changes) => {
      if (
        id === thread.id &&
        changes.includes("queue-changed") &&
        getQueuedThreadMessage(harness.db, queued.id) === null
      ) {
        snapshots.push({
          inTransaction: harness.db.$client.inTransaction,
          provisionInput: readThreadProvisionContext(harness.db, id)?.request
            .input,
        });
      }
    });

    try {
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: thread.id,
      });
      expect(snapshots).toEqual([
        { inTransaction: false, provisionInput: input },
      ]);
    } finally {
      stopObserving();
    }
  });
});

async function pendingStart(harness: TestAppHarness, threadId: string) {
  const submitted = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === threadId,
  );

  if (submitted.command.type !== "turn.submit")
    throw new Error("Missing turn.submit");

  return submitted.command;
}

function requestCount(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId }).filter(
    (event) => event.type === "client/turn/requested",
  ).length;
}

it.each(["pending", "idle"] as const)(
  "holds a %s chat when a service restart begins during preflight",
  async (status) => {
    await withTestHarness(async (harness) => {
      const hostId = "host-preflight";
      const world = seedInboxWorld(harness, hostId);
      const releaseUpdate = reserveServerUpdateDrain(harness.db);
      let id: string;

      try {
        if (status === "pending") {
          const thread = await createThreadFromRequest(harness.deps, {
            environment: { type: "reuse", environmentId: world.environmentId },
            input: textInput("Wait for the restart"),
            origin: "app",
            projectId: world.projectId,
            providerId: "codex",
            startedOnBehalfOf: null,
          });

          id = thread.id;
        } else {
          id = seedChat(world).id;
          await ownerSend(world, id, "Wait for the restart");
        }
      } finally {
        releaseUpdate();
      }

      const queued = () =>
        listQueuedThreadMessages(harness.db, id).map(toThreadQueuedMessage);

      const original = queued()[0]!;
      expect(original.waitingOn).toEqual({ kind: "server-update" });
      const before = requestCount(harness, id);
      const check = readiness.checkMachineReadinessForPreflight;
      let releaseRestart: (() => void) | undefined;
      vi.spyOn(
        readiness,
        "checkMachineReadinessForPreflight",
      ).mockImplementationOnce(async (...args) => {
        const result = await check(...args);
        releaseRestart = reserveServiceRestartDrain(
          harness.db,
          status === "pending" ? hostId : null,
        );

        return result;
      });

      try {
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: id,
        });
        expect(queued()).toMatchObject([
          {
            id: original.id,
            failureReason: null,
            waitingOn: { kind: "server-update", serviceRestart: true },
          },
        ]);
        expect(getThread(harness.db, id)?.status).toBe(status);
        expect(requestCount(harness, id)).toBe(before);
        expect(pendingSubmitCount(world, id)).toBe(0);
      } finally {
        releaseRestart?.();
      }

      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      expect(queued()).toEqual([]);
      expect(requestCount(harness, id)).toBe(before + 1);
    });
  },
);

it.each(["pending", "idle"] as const)(
  "retries exactly once when the provider becomes ready for a chat in state %s",
  async (status) => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-installing");
      const now = Date.now();

      const preflight = readiness.checkMachineReadinessForPreflight;
      const check = vi.spyOn(readiness, "checkMachineReadinessForPreflight");

      if (status === "pending") check.mockImplementationOnce(preflight);

      check.mockResolvedValueOnce({
        kind: "provisioning",
        state: {
          phase: "provisioning",
          invalidationEpoch: 0,
          startedAt: now,
          expiresAt: now + 120_000,
          reason: "Installing provider",
          actionableNextStep: null,
        },
      });

      let id: string;

      if (status === "pending") {
        const thread = await createThreadFromRequest(harness.deps, {
          environment: { type: "reuse", environmentId: world.environmentId },
          input: textInput("Wait for the provider"),
          origin: "app",
          projectId: world.projectId,
          providerId: "codex",
          startedOnBehalfOf: null,
        });

        id = thread.id;
      } else {
        id = seedChat(world).id;
        await ownerSend(world, id, "Wait for the provider");
      }

      const queued = () =>
        listQueuedThreadMessages(harness.db, id).map(toThreadQueuedMessage);

      expect(queued()).toMatchObject([
        { waitingOn: { kind: "provisioning" }, failureReason: null },
      ]);
      check.mockClear();
      const first = queued()[0]!;
      const due = first.sendAt!;
      expect(due).toBeGreaterThan(now);
      const before = requestCount(harness, id);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: due - 1,
      });
      expect(check).not.toHaveBeenCalled();
      expect(queued()[0]?.id).toBe(first.id);

      const clock = vi.spyOn(Date, "now").mockReturnValue(due);

      try {
        const wake = { kind: "time-reached", now: due } as const;
        await Promise.all([
          runQueuedMessageDispatch(harness.deps, wake),
          runQueuedMessageDispatch(harness.deps, wake),
        ]);
      } finally {
        clock.mockRestore();
      }

      expect(check).toHaveBeenCalledTimes(1);
      expect(queued()).toEqual([]);
      expect(requestCount(harness, id)).toBe(before + 1);
    });
  },
);

it("admits a single explicit generation across concurrent readiness notifications", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-resume-once");
    const { id } = seedChat(world);
    const wait = seedSuspension(world, id, { ready: true });
    const before = requestCount(harness, id);
    harness.db.$client.exec(`
      CREATE TEMP TABLE resume_queue(id TEXT);
      CREATE TEMP TRIGGER observe_resume_queue AFTER INSERT ON queued_thread_messages
      BEGIN INSERT INTO resume_queue VALUES (NEW.id); END;
    `);

    const outcomes = await Promise.all([
      dispatchExplicitResume(harness.deps, id),
      dispatchExplicitResume(harness.deps, id),
    ]);

    expect(outcomes.sort()).toEqual(["deferred", "dispatched"]);
    const submitted = await pendingStart(harness, id);
    expect(submitted.target.mode).toBe("start");
    expect(submitted.input).toMatchObject([
      {
        type: "text",
        visibility: "agent-only",
        text: expect.stringContaining(wait.id),
      },
    ]);
    expect(pendingSubmitCount(world, id)).toBe(1);
    expect(getExplicitClaim(harness.db, id)).toMatchObject({
      kind: "automatic",
      delivery: "sent",
      requestId: submitted.requestId,
      waitId: wait.id,
      generation: wait.generation,
    });
    const row = getLastStoredTurnRequestEvent(harness.db, id)!;
    expect(parseStoredTurnRequestEvent(row)).toMatchObject({
      initiator: "system",
      requestId: submitted.requestId,
    });
    const turn = await startSubmittedTurn(world, id);
    expect(getExplicitClaim(harness.db, id)).toBeNull();
    expect(getOpenTurnMark(harness.db, id)).toMatchObject({
      turnId: turn.turnId,
      waitId: wait.id,
      waitGeneration: wait.generation,
    });
    await endTurn(world, turn, "completed");
    expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
    expect(requestCount(harness, id)).toBe(before + 1);
    expect(
      harness.db.$client.prepare("SELECT id FROM resume_queue").all(),
    ).toEqual([]);
  });
});

it.each(["before", "after"] as const)(
  "prioritizes an owner arriving %s automatic append",
  async (when) => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-priority-" + when);
      const { id } = seedChat(world);
      const wait = seedSuspension(world, id, { ready: true });
      const before = requestCount(harness, id);

      const enqueue = () =>
        seedQueuedMessage(harness.deps, {
          threadId: id,
          content: textInput("Owner first"),
        });

      let row = when === "before" ? enqueue() : null;

      const stop = harness.hub.onThreadChanged((threadId, changes) => {
        if (
          threadId === id &&
          changes.includes("events-appended") &&
          !row &&
          getExplicitClaim(harness.db, id)?.delivery === "unsent"
        )
          row = enqueue();
      });

      try {
        expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
      } finally {
        stop();
      }

      expect(row).not.toBeNull();
      expect(requestCount(harness, id)).toBe(
        before + (when === "after" ? 1 : 0),
      );
      expect(pendingSubmitCount(world, id)).toBe(0);
      await sendNextQueuedMessageIfPresent(harness.deps, { threadId: id });
      const start = await pendingStart(harness, id);
      expect(start.input).toMatchObject([
        { visibility: "agent-only", text: expect.stringContaining(wait.id) },
        { type: "text", text: "Owner first" },
      ]);
      expect(
        parseStoredTurnRequestEvent(
          getLastStoredTurnRequestEvent(harness.db, id)!,
        ),
      ).toMatchObject({
        requestId: start.requestId,
        initiator: "user",
        input: textInput("Owner first"),
      });
      expect(getExplicitClaim(harness.db, id)).toMatchObject({
        kind: "owner",
        requestId: start.requestId,
      });
      expect(
        listQueuedThreadMessages(harness.db, id, { includeClaimed: true }),
      ).toEqual([]);
      await endTurn(world, await startSubmittedTurn(world, id), "completed");
      expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
      expect(pendingSubmitCount(world, id)).toBe(0);
    });
  },
);

it("keeps the original owner message as a steer when acceptance was pending", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-pending-steer");
    const { id } = seedChat(world);
    seedSuspension(world, id, { ready: true });
    await dispatchExplicitResume(harness.deps, id);
    const request = await pendingStart(harness, id);
    expect(await ownerSend(world, id, "Also save the log")).toMatchObject({
      delivery: "queued",
    });
    expect(pendingSubmitCount(world, id)).toBe(1);
    const turn = await startSubmittedTurn(world, id);
    const steer = await pendingStart(harness, id);
    expect(steer.requestId).not.toBe(request.requestId);
    expect(steer.target).toMatchObject({ expectedTurnId: turn.turnId });
    expect(steer.target.mode).not.toBe("start");
    expect(steer.input).toEqual(textInput("Also save the log"));
    await acceptSteer(world, turn);
    await endTurn(world, turn, "completed");
    expect(
      listQueuedThreadMessages(harness.db, id, { includeClaimed: true }),
    ).toEqual([]);
  });
});

it("leaves a ready obligation intact across maintenance and suppresses inaccessible starts", async () => {
  await withTestHarness(async (harness) => {
    const hostId = "host-resume-holds";
    const world = seedInboxWorld(harness, hostId);
    const { id } = seedChat(world);
    const wait = seedSuspension(world, id, { ready: true });
    const before = requestCount(harness, id);

    const check = async () => {
      expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
      expect(pendingSubmitCount(world, id)).toBe(0);
      expect(requestCount(harness, id)).toBe(before);
      expect(
        listQueuedThreadMessages(harness.db, id, { includeClaimed: true }),
      ).toEqual([]);
    };

    const release = reserveServerUpdateDrain(harness.db);

    try {
      await check();
    } finally {
      release();
    }

    expect(getWait(harness.db, wait.id)?.explicitPhase).toBe("waiting");
    harness.db
      .update(hosts)
      .set({ executionEnabled: 0 })
      .where(eq(hosts.id, hostId))
      .run();
    await check();
    harness.db
      .update(hosts)
      .set({ executionEnabled: 1 })
      .where(eq(hosts.id, hostId))
      .run();
    harness.db
      .update(threads)
      .set({ archivedAt: Date.now() })
      .where(eq(threads.id, id))
      .run();
    await check();
    harness.db
      .update(threads)
      .set({ archivedAt: null, deletedAt: Date.now() })
      .where(eq(threads.id, id))
      .run();
    await check();
  });
});

it("defers a manually paused resume without consuming its wait", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-resume-manual-hold");
    const { id } = seedChat(world);
    const wait = seedSuspension(world, id, { ready: true });
    harness.db.transaction((tx) =>
      appendThreadInterruptedEventInTransaction(tx, {
        threadId: id,
        reason: "manual-stop",
      }),
    );
    expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
    expect(getWait(harness.db, wait.id)?.explicitPhase).toBe("waiting");
    expect(listQueuedThreadMessages(harness.db, id)).toEqual([]);
    expect(pendingSubmitCount(world, id)).toBe(0);
  });
});

it("fences an appended resume when an owner stops the chat before host delivery", async () => {
  await withTestHarness(async (harness) => {
    const world = seedInboxWorld(harness, "host-resume-stopped");
    const thread = seedChat(world);
    const wait = seedSuspension(world, thread.id, { ready: true });
    const stops: Promise<void>[] = [];

    const unsubscribe = harness.hub.onThreadChanged((id, changes) => {
      if (
        id === thread.id &&
        changes.includes("events-appended") &&
        getExplicitClaim(harness.db, id)?.delivery === "unsent"
      ) {
        unsubscribe();
        stops.push(stopThreadForCurrentState(harness.deps, thread, null));
      }
    });

    try {
      expect(await dispatchExplicitResume(harness.deps, thread.id)).toBe(
        "deferred",
      );
      expect(stops).toHaveLength(1);
      await Promise.all(stops);
    } finally {
      unsubscribe();
    }

    expect(getWait(harness.db, wait.id)?.status).toBe("closed");
    expect(await dispatchExplicitResume(harness.deps, thread.id)).toBe(
      "deferred",
    );
    expect(pendingSubmitCount(world, thread.id)).toBe(0);
    expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
  });
});

it("respects retry holds and recovers a ready suspension on host reconnect", async () => {
  await withTestHarness(async (harness) => {
    const hostId = "host-resume-reconnect";
    const world = seedInboxWorld(harness, hostId);
    const { id } = seedChat(world);
    const wait = seedSuspension(world, id, { ready: true });
    const before = requestCount(harness, id);
    const now = Date.now();
    harness.db
      .insert(threadFailures)
      .values({
        id: "failure-resume",
        threadId: id,
        state: "held",
        reason: "Retry held",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
    expect(
      harness.db
        .select()
        .from(threadFailures)
        .where(eq(threadFailures.threadId, id))
        .get()?.state,
    ).toBe("held");
    harness.db
      .update(threadFailures)
      .set({ state: "resolved", resolvedBy: "owner", resolvedAt: now + 1 })
      .where(eq(threadFailures.threadId, id))
      .run();
    harness.hub.closeDaemonSessionSocket(world.sessionId, "replaced");
    expect(await dispatchExplicitResume(harness.deps, id)).toBe("deferred");
    expect(requestCount(harness, id)).toBe(before);
    expect(getWait(harness.db, wait.id)?.explicitPhase).toBe("waiting");
    expect(listQueuedThreadMessages(harness.db, id)).toEqual([]);
    world.sessionId = seedSession(harness.deps, hostId).id;
    await runQueuedMessageDispatch(harness.deps, {
      kind: "host-connected",
      hostId,
    });
    await pendingStart(harness, id);
    expect(requestCount(harness, id)).toBe(before + 1);
    expect(pendingSubmitCount(world, id)).toBe(1);
    await endTurn(world, await startSubmittedTurn(world, id), "completed");
  });
});
