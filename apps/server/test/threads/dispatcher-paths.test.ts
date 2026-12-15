import {
  workHandoffs,
  getQueuedThreadMessage,
  createQueuedThreadMessage,
  listEvents,
  listQueuedThreadMessages,
  setQueuedThreadMessageGroupBoundary,
} from "@omnyo/db";
import {
  THREAD_CONTEXT_CLEAR_OPERATION,
  turnRequestEventDataSchema,
  turnScope,
  type PromptInput,
  type TurnRequestEventData,
} from "@omnyo/domain";
import type {
  MessageDispatchHookContext,
  PluginHookName,
} from "@omnyo/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import {
  createQueuedMessageForThread,
  releaseStaleQueuedMessageDispatchClaims,
  sendNextQueuedMessageIfPresent,
  sendQueuedMessageNow,
} from "../../src/services/threads/queued-messages.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  workAssignmentCore,
  submitWorkCommand,
  checkWorkAttempt,
} from "../../src/services/threads/work-assignments.js";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  currentWorkspaceIdentity,
  registerHostRpcResponder,
} from "../helpers/host-rpc.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedEvent,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const WORKSPACE_PATH = "/tmp/dispatcher-paths-project";

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

function installDispatchHook(
  handler: (
    context: MessageDispatchHookContext,
  ) =>
    | { action: "proceed" }
    | { action: "wait"; reason: string }
    | Promise<{ action: "proceed" }>,
): void {
  const registry: HookRegistry = {
    "message.dispatch": [{ pluginId: "dispatcher-paths-test", handler }],
  };

  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
}

afterEach(() => {
  setPluginHookProvider(undefined);
});

function seedRunnableThread(
  harness: TestAppHarness,
  args: { hostId: string; status: "idle" | "active"; title?: string },
) {
  const { host, session } = seedHostSession(harness.deps, {
    id: args.hostId,
  });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: WORKSPACE_PATH,
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: WORKSPACE_PATH,
  });

  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: args.status,
    ...(args.title !== undefined ? { title: args.title } : {}),
  });

  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-${args.hostId}`,
    threadId: thread.id,
  });

  if (args.status === "active") {
    seedTurnStarted(harness.deps, {
      environmentId: environment.id,
      threadId: thread.id,
      turnId: `turn-${args.hostId}`,
      providerThreadId: `provider-${args.hostId}`,
    });
  }

  return { environment, host, project, session, thread };
}

function turnRequests(
  harness: TestAppHarness,
  threadId: string,
): TurnRequestEventData[] {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)));
}

function queuedRows(harness: TestAppHarness, threadId: string) {
  return listQueuedThreadMessages(harness.db, threadId).map(
    toThreadQueuedMessage,
  );
}

function firstText(request: TurnRequestEventData | undefined): string {
  const first = request?.input[0];

  return first?.type === "text" ? first.text : "";
}

describe("first message of a pending thread", () => {
  it("keeps the sender thread that started it", async () => {
    await withTestHarness(async (harness) => {
      installDispatchHook(() => ({ action: "wait", reason: "Not yet" }));

      const { host, project } = seedRunnableThread(harness, {
        hostId: "host-pending-sender",
        status: "idle",
      });

      const sender = seedThread(harness.deps, {
        projectId: project.id,
        title: "Sender",
      });

      const pending = await createThreadFromRequest(harness.deps, {
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: WORKSPACE_PATH },
        },
        input: textInput("Created first"),
        origin: "app",
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
      });

      expect(pending.status).toBe("pending");
      setPluginHookProvider(undefined);

      await acceptThreadSendRequest(harness.deps, {
        payload: {
          input: textInput("Please review the plan"),
          mode: "auto",
          permissionMode: "accept-edits",
          senderThreadId: sender.id,
        },
        thread: pending,
      });

      const [request] = turnRequests(harness, pending.id);
      expect(request).toMatchObject({
        initiator: "agent",
        senderThreadId: sender.id,
      });
      expect(firstText(request)).toContain(sender.id);
      expect(firstText(request)).toContain("Please review the plan");
      await expect
        .poll(() =>
          listQueuedThreadCommands(harness, "thread.start", pending.id),
        )
        .toEqual([
          expect.objectContaining({
            type: "thread.start",
            options: expect.objectContaining({ permissionEscalation: "ask" }),
          }),
        ]);
    });
  });
});

describe("Work assignment handoff", () => {
  it("keeps the active assignment owner until a replacement finishes setup", async () => {
    await withTestHarness(async (h) => {
      const current = workAssignmentCore(h.db, () => {});
      const dispose = current.register(() => false);
      const staged: Array<() => void> = [];

      const next = workAssignmentCore(
        h.db,
        () => {},
        (activate) => staged.push(activate),
      );

      next.register(() => false);

      expect(current.inspect("task", 0).uncertain).toBe(false);
      expect(() => next.inspect("task", 0)).toThrow(/reconnect/);
      expect(staged).toHaveLength(1);
      staged[0]!();
      expect(() => current.inspect("task", 0)).toThrow(/reconnect/);
      dispose();
      expect(next.inspect("task", 0).uncertain).toBe(false);
    });
  });

  it("holds replacement and replays no command after an uncertain submission", async () => {
    await withTestHarness(async (h) => {
      const { thread } = seedRunnableThread(h, {
        hostId: "work-lost",
        status: "idle",
      });

      const core = workAssignmentCore(h.db, () => {});
      core.register((b) => b.generation === 1 && b.threadId === thread.id);
      const initial = { taskId: "lost", generation: 0, transferId: "initial" };
      core.fenceGeneration(initial);
      core.activateGeneration(initial);

      const binding = {
        taskId: "lost",
        generation: 1,
        attemptId: "a",
        threadId: thread.id,
      };

      core.bindAttempt(binding);
      core.assertAttempt(binding);
      let submitted = 0;
      const prepare = vi.fn(() => {});

      expect(() =>
        submitWorkCommand(
          h.db,
          thread.id,
          "request",
          async () => {
            submitted++;
          },
          (tx) => {
            expect(tx.select().from(workHandoffs).all()).toHaveLength(1);
            throw new Error("Writer already reserved");
          },
        ),
      ).toThrow(/Writer already reserved/);
      expect(h.db.select().from(workHandoffs).all()).toHaveLength(0);
      expect(submitted).toBe(0);

      const send = async () => {
        submitted++;
        expect(h.db.select().from(workHandoffs).all()).toMatchObject([
          { state: "submitted", threadId: thread.id },
        ]);
        expect(() =>
          core.reserve(
            { taskId: "lost", generation: 1, transferId: "nested" },
            () => {},
          ),
        ).toThrow("in progress");
        throw new Error("transport lost");
      };

      await expect(
        submitWorkCommand(h.db, thread.id, "request", send, prepare),
      ).rejects.toThrow("transport lost");
      expect(core.inspect("lost", 1).uncertain).toBe(true);
      expect(() =>
        core.reserve(
          { taskId: "lost", generation: 1, transferId: "another" },
          () => {},
        ),
      ).toThrow();
      expect(prepare).toHaveBeenCalledOnce();
      expect(() =>
        submitWorkCommand(h.db, thread.id, "request", send, prepare),
      ).toThrow("reconciliation");
      expect(submitted).toBe(1);
      expect(h.db.select().from(workHandoffs).all()).toMatchObject([
        { state: "unknown" },
      ]);
    });
  });

  it.each([
    ["transfer", "turn.submit"],
    ["send", "turn.submit"],
    ["transfer", "thread.start"],
    ["send", "thread.start"],
  ] as const)(
    "%s wins the final command gate for %s",
    async (first, command) => {
      await withTestHarness(async (h) => {
        const seeded = seedRunnableThread(h, {
          hostId: "work-host",
          status: "idle",
        });

        installDispatchHook(() => ({
          action: "wait",
          reason: "Pending approval",
        }));

        const thread =
          command === "turn.submit"
            ? seeded.thread
            : await createThreadFromRequest(h.deps, {
                environment: {
                  type: "host",
                  hostId: seeded.host.id,
                  workspace: { type: "unmanaged", path: WORKSPACE_PATH },
                },
                input: textInput("Investigate"),
                origin: "app",
                projectId: seeded.project.id,
                providerId: "codex",
                startedOnBehalfOf: null,
              });

        const core = workAssignmentCore(h.db, () => {});

        const initial = {
          taskId: "work",
          generation: 0,
          transferId: "initial",
        };

        let pending = false;
        core.register(
          (b) => !pending && b.generation === 1 && b.threadId === thread.id,
        );
        core.fenceGeneration(initial);
        core.activateGeneration(initial);
        core.bindAttempt({
          taskId: "work",
          generation: 1,
          threadId: thread.id,
          attemptId: "work-attempt",
        });

        const transfer = {
          taskId: "work",
          generation: 1,
          transferId: "replacement",
        };

        function replace() {
          core.reserve(transfer, () => {
            pending = true;
          });
          core.fenceGeneration(transfer);
          expect(() =>
            core.fenceGeneration({ ...transfer, transferId: "conflict" }),
          ).toThrow();
          core.activateGeneration(transfer);
          pending = false;
        }

        let release = () => {};

        let started = () => {};

        const waiting = new Promise<void>((r) => {
          started = r;
        });

        const gate = new Promise<void>((r) => {
          release = r;
        });

        installDispatchHook(async () => {
          started();
          await gate;

          return { action: "proceed" };
        });

        const send = acceptThreadSendRequest(h.deps, {
          thread,
          payload: {
            input: textInput("review"),
            mode: "auto",
            permissionMode: "accept-edits",
          },
        });

        await waiting;

        if (first === "transfer") replace();
        release();

        const commands = () => listQueuedThreadCommands(h, command, thread.id);

        if (first === "transfer") {
          await expect(send).rejects.toThrow(/assignment/i);
          expect(commands()).toHaveLength(0);
          expect(h.db.select().from(workHandoffs).all()).toHaveLength(0);
        } else {
          await send;
          await expect.poll(commands).toHaveLength(1);
          expect(h.db.select().from(workHandoffs).all()).toMatchObject([
            { threadId: thread.id, state: "submitted" },
          ]);
          replace();
          expect(commands()).toHaveLength(1);
        }

        expect(() => checkWorkAttempt(h.db, thread.id)).toThrow();
      });
    },
  );
});

describe("queued delivery mode", () => {
  it("preserves a queued row's persisted system author without a system notice", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedRunnableThread(harness, {
        hostId: "host-persisted-system-author",
        status: "active",
      });

      const requester = seedThread(harness.deps, {
        projectId: thread.projectId,
        title: "Background requester",
      });

      const queued = createQueuedThreadMessage(harness.db, harness.deps.hub, {
        threadId: thread.id,
        content: textInput("Scheduled background result"),
        requestedBy: { initiator: "system", senderThreadId: requester.id },
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        serviceTier: "default",
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
        deliveryMode: "steer",
      });

      await sendQueuedMessageNow(harness.deps, {
        overrideFailures: true,
        threadId: thread.id,
        queuedMessageId: queued.id,
        mode: "steer",
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id)[0],
      ).toMatchObject({
        steerSource: "non-user",
        options: { permissionEscalation: "deny" },
      });
      expect(turnRequests(harness, thread.id).at(-1)).toMatchObject({
        initiator: "system",
      });
    });
  });

  it.each([
    { mode: "queue-if-active", steers: false },
    { mode: "steer", steers: true },
  ] as const)(
    "a $mode message that comes due during a running turn steers: $steers",
    async ({ mode, steers }) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-due-${mode}`,
          status: "active",
        });

        const sendAt = Date.now() + 60_000;

        const response = await acceptThreadSendRequest(harness.deps, {
          payload: { input: textInput("Later"), mode, sendAt },
          thread,
        });

        expect(response).toMatchObject({
          delivery: "queued",
          queuedMessage: { waitingOn: { kind: "time" } },
        });

        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: sendAt + 1,
        });

        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toHaveLength(steers ? 1 : 0);

        if (steers)
          expect(
            listQueuedThreadCommands(harness, "turn.submit", thread.id)[0],
          ).toMatchObject({
            steerSource: "user",
          });
        expect(queuedRows(harness, thread.id)).toEqual(
          steers
            ? []
            : [expect.objectContaining({ waitingOn: { kind: "thread-busy" } })],
        );
      });
    },
  );
});

const CLEAR_INPUT: PromptInput[] = [
  {
    type: "text",
    text: "/clear",
    mentions: [
      {
        start: 0,
        end: "/clear".length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "clear",
          source: "command",
          origin: "builtin",
          label: "clear",
          argumentHint: null,
        },
      },
    ],
  },
];

function contextClearCount(harness: TestAppHarness, threadId: string): number {
  return listEvents(harness.db, { threadId }).filter(
    (event) =>
      event.type === "system/operation" &&
      JSON.parse(event.data).operation === THREAD_CONTEXT_CLEAR_OPERATION,
  ).length;
}

function respondToHost(
  harness: TestAppHarness,
  fixture: ReturnType<typeof seedRunnableThread>,
) {
  return registerHostRpcResponder(harness, {
    hostId: fixture.host.id,
    sessionId: fixture.session.id,
    handle: async ({ command }) => ({
      ok: true,
      result:
        command.type === "thread.stop"
          ? { providerCheckpointId: null }
          : command.type === "host.read_workspace_agent_context"
            ? EMPTY_WORKSPACE_AGENT_CONTEXT
            : { trace: { spans: [] } },
    }),
  });
}

describe("queued context clear", () => {
  it("consumes a queued /clear row so claim recovery cannot run it again", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunnableThread(harness, {
        hostId: "host-queued-clear",
        status: "idle",
      });

      respondToHost(harness, fixture);

      const beforeRequests = listEvents(harness.db, {
        threadId: fixture.thread.id,
      }).filter((event) => event.type === "client/turn/requested");

      const queued = await createQueuedMessageForThread(harness.deps, {
        thread: fixture.thread,
        payload: { input: CLEAR_INPUT },
      });

      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: fixture.thread.id,
      });
      releaseStaleQueuedMessageDispatchClaims(
        harness.deps,
        Date.now() + 60 * 60 * 1000,
      );
      await sendNextQueuedMessageIfPresent(harness.deps, {
        threadId: fixture.thread.id,
      });

      expect(getQueuedThreadMessage(harness.db, queued.id)).toBeNull();
      expect(contextClearCount(harness, fixture.thread.id)).toBe(1);
      expect(
        listEvents(harness.db, { threadId: fixture.thread.id }).filter(
          (event) => event.type === "client/turn/requested",
        ),
      ).toEqual(beforeRequests);
      expect(
        listQueuedThreadCommands(harness, "turn.submit", fixture.thread.id),
      ).toEqual([]);
    });
  });
});

describe("delivery mode intent", () => {
  it("keeps queue mode for a message sent while only background work runs", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedRunnableThread(harness, {
        hostId: "host-background-queue",
        status: "active",
      });

      const mainRun = (sequence: number, state: "idle" | "running") =>
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-host-background-queue",
          sequence,
          type: "turn/mainRun/updated",
          scope: turnScope("turn-host-background-queue"),
          data: { state },
        });

      mainRun(10, "idle");
      const sendAt = Date.now() + 60_000;
      await acceptThreadSendRequest(harness.deps, {
        payload: { input: textInput("Later"), mode: "queue-if-active", sendAt },
        thread,
      });
      mainRun(11, "running");

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: sendAt + 1,
      });

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      expect(queuedRows(harness, thread.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);
    });
  });

  it.each([
    ["steer", "queue-if-active"],
    ["queue-if-active", "steer"],
  ] as const)(
    "waits for the running turn with a group of a %s row and a %s row",
    async (...modes) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedRunnableThread(harness, {
          hostId: `host-mixed-group-${modes[0]}`,
          status: "active",
        });

        const sendAt = Date.now() + 60_000;

        for (const mode of modes) {
          await acceptThreadSendRequest(harness.deps, {
            payload: { input: textInput(mode), mode, sendAt },
            thread,
          });
        }

        const rows = listQueuedThreadMessages(harness.db, thread.id);
        expect(
          setQueuedThreadMessageGroupBoundary({
            db: harness.db,
            notifier: harness.hub,
            threadId: thread.id,
            expectedGroupedPrefixQueuedMessageIds: rows.map((row) => row.id),
            groupBoundaryQueuedMessageId: rows[1]!.id,
          }).kind,
        ).toBe("updated");

        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: sendAt + 1,
        });

        expect(
          listQueuedThreadCommands(harness, "turn.submit", thread.id),
        ).toHaveLength(0);
        expect(queuedRows(harness, thread.id)).toEqual([
          expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
          expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
        ]);
      });
    },
  );
});

describe("queue intent after the dispatch hook", () => {
  it("keeps a queue-mode row waiting when the main run resumes during the hook", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedRunnableThread(harness, {
        hostId: "host-resume-during-hook",
        status: "active",
      });

      const mainRun = (sequence: number, state: "idle" | "running") =>
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-host-resume-during-hook",
          sequence,
          type: "turn/mainRun/updated",
          scope: turnScope("turn-host-resume-during-hook"),
          data: { state },
        });

      mainRun(10, "idle");
      const sendAt = Date.now() + 60_000;
      await acceptThreadSendRequest(harness.deps, {
        payload: { input: textInput("Later"), mode: "queue-if-active", sendAt },
        thread,
      });
      installDispatchHook(async () => {
        mainRun(11, "running");

        return { action: "proceed" };
      });

      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: sendAt + 1,
      });

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toHaveLength(0);
      expect(queuedRows(harness, thread.id)).toEqual([
        expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
      ]);
    });
  });
});

describe("queue intent after command preparation", () => {
  it.each([false, true])(
    "respects queue intent across preparation with Send now=%s",
    async (sendNow) => {
      await withTestHarness(async (harness) => {
        const fixture = seedRunnableThread(harness, {
          hostId: "host-resume-during-preparation",
          status: "active",
        });

        const { environment, thread } = fixture;

        const mainRun = (sequence: number, state: "idle" | "running") =>
          seedEvent(harness.deps, {
            threadId: thread.id,
            environmentId: environment.id,
            providerThreadId: "provider-host-resume-during-preparation",
            sequence,
            type: "turn/mainRun/updated",
            scope: turnScope("turn-host-resume-during-preparation"),
            data: { state },
          });

        mainRun(10, "idle");
        const initialRequests = turnRequests(harness, thread.id);
        const sendAt = Date.now() + 60_000;
        await acceptThreadSendRequest(harness.deps, {
          payload: {
            input: textInput("After the current run"),
            mode: "queue-if-active",
            sendAt,
          },
          thread,
        });
        const [queued] = listQueuedThreadMessages(harness.db, thread.id);

        if (queued === undefined) throw new Error("Scheduled message missing");
        let preparationReads = 0;

        const responder = registerHostRpcResponder(harness, {
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          handle: async ({ command }) => {
            if (command.type === "host.prepare_workspace_identity_v1") {
              return {
                ok: true,
                result: currentWorkspaceIdentity(command.rootPath),
              };
            }

            if (command.type === "host.read_workspace_agent_context") {
              preparationReads += 1;
              mainRun(11, "running");

              return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
            }

            return { ok: true, result: { trace: { spans: [] } } };
          },
        });

        try {
          if (sendNow) {
            await expect(
              sendQueuedMessageNow(harness.deps, {
                overrideFailures: true,
                threadId: thread.id,
                queuedMessageId: queued.id,
                mode: "auto",
              }),
            ).resolves.toEqual({ delivery: "sent" });
          } else {
            await runQueuedMessageDispatch(harness.deps, {
              kind: "time-reached",
              now: sendAt + 1,
            });
          }

          expect(preparationReads).toBe(1);

          if (sendNow) {
            await expect
              .poll(() =>
                responder.requests.filter(
                  ({ command }) => command.type === "turn.submit",
                ),
              )
              .toHaveLength(1);
            expect(queuedRows(harness, thread.id)).toEqual([]);
            expect(turnRequests(harness, thread.id)).toHaveLength(
              initialRequests.length + 1,
            );
          } else {
            expect(
              responder.requests.filter(
                ({ command }) => command.type === "turn.submit",
              ),
            ).toHaveLength(0);
            expect(queuedRows(harness, thread.id)).toEqual([
              expect.objectContaining({ waitingOn: { kind: "thread-busy" } }),
            ]);
            expect(turnRequests(harness, thread.id)).toEqual(initialRequests);
          }
        } finally {
          responder.unregister();
        }
      });
    },
  );
});
