import { setExperiments } from "@omnyo/db";
import {
  threadSchema,
  threadScope,
  turnScope,
  type Thread,
} from "@omnyo/domain";
import {
  groupHostDaemonEvents,
  type HostDaemonEventEnvelope,
} from "@omnyo/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeTurnTraceEventBatch } from "../../src/services/system/turn-trace.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  internalAuthHeaders,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PROVIDER_THREAD_ID = "provider-turn-trace";

afterEach(() => vi.restoreAllMocks());

function seedIdleThread(harness: TestAppHarness): {
  sessionId: string;
  thread: Thread;
} {
  const { host, session } = seedHostSession(harness.deps, {
    id: "host-turn-trace",
  });

  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/turn-trace",
  });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/turn-trace",
    status: "ready",
  });

  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });

  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: PROVIDER_THREAD_ID,
    threadId: thread.id,
  });

  return { sessionId: session.id, thread };
}

async function postEvents(
  harness: TestAppHarness,
  sessionId: string,
  envelopes: HostDaemonEventEnvelope[],
): Promise<void> {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(envelopes),
    }),
  });

  expect(response.status).toBe(200);
}

function spyOnTurnTraceLogs(harness: TestAppHarness): () => unknown[] {
  const info = vi.spyOn(harness.deps.logger, "info");

  return () =>
    info.mock.calls
      .filter((call) => call[1] === "Turn trace")
      .map((call) => call[0]);
}

async function sendFollowUp(
  harness: TestAppHarness,
  thread: Thread,
): Promise<void> {
  await expect(
    acceptThreadSendRequest(harness.deps, {
      payload: {
        input: textInput("traced follow-up"),
        mode: "start",
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      thread,
    }),
  ).resolves.toEqual({ ok: true, delivery: "sent" });
}

describe("turn trace", () => {
  it("logs one trace joining the send, the daemon spans, and the first output batch", async () => {
    await withTestHarness(
      { performanceDiagnosticsAvailable: true },
      async (harness) => {
        setExperiments(harness.db, { performanceDiagnostics: true });
        const turnTraceLogs = spyOnTurnTraceLogs(harness);
        const { sessionId, thread } = seedIdleThread(harness);

        await sendFollowUp(harness, thread);

        const submit = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "turn.submit",
        );

        if (submit.command.type !== "turn.submit")
          throw new Error("Missing turn.submit");

        const daemonTrace = {
          spans: [
            { name: "lanes.entered" as const, atMs: 0.2 },
            { name: "skills.staged" as const, atMs: 1.5 },
            { name: "bridge.encode" as const, atMs: 1.5 },
            { name: "bridge.sent" as const, atMs: 1.8 },
            { name: "bridge.encode" as const, atMs: 2 },
            { name: "bridge.sent" as const, atMs: 2.3 },
            { name: "bridge.reply" as const, atMs: 3.8 },
            { name: "bridge.turnStarted" as const, atMs: 4 },
            { name: "handler.finished" as const, atMs: 4.5 },
          ],
        };

        await reportQueuedCommandSuccess(harness, submit, {
          trace: daemonTrace,
        });
        await postEvents(harness, sessionId, [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: PROVIDER_THREAD_ID,
              scope: turnScope("turn-traced"),
            },
          },
        ]);

        const stale = {
          threadId: thread.id,
          providerThreadId: PROVIDER_THREAD_ID,
          scope: turnScope("previous-turn"),
        };

        const at = performance.now();
        observeTurnTraceEventBatch({
          receivedAt: at,
          committedAt: at,
          notifiedAt: at,
          events: [
            { threadId: thread.id, event: { type: "turn/started", ...stale } },
            {
              threadId: thread.id,
              event: {
                type: "item/agentMessage/delta",
                ...stale,
                itemId: "stale",
                delta: "stale",
              },
            },
          ],
        });
        expect(turnTraceLogs()).toEqual([]);
        await postEvents(harness, sessionId, [
          {
            threadId: thread.id,
            event: {
              type: "turn/input/accepted",
              threadId: thread.id,
              providerThreadId: PROVIDER_THREAD_ID,
              clientRequestId: submit.command.requestId,
              scope: turnScope("turn-traced"),
            },
          },
        ]);
        expect(turnTraceLogs()).toEqual([]);

        await postEvents(harness, sessionId, [
          {
            threadId: thread.id,
            event: {
              type: "item/agentMessage/delta",
              threadId: thread.id,
              providerThreadId: PROVIDER_THREAD_ID,
              itemId: "item-traced",
              delta: "hi",
              scope: turnScope("turn-traced"),
            },
          },
        ]);

        await vi.waitFor(() => expect(turnTraceLogs()).toHaveLength(1));
        const spanOffset = expect.any(Number);
        expect(turnTraceLogs()[0]).toMatchObject({
          turnTrace: {
            threadId: thread.id,
            hostId: "host-turn-trace",
            commandType: "turn.submit",
            outcome: "output",
            requestId: submit.command.requestId,
            turnId: "turn-traced",
            daemon: daemonTrace,
            turnPhasesMs: {
              beforeDispatch: spanOffset,
              admission: spanOffset,
              serialization: spanOffset,
              socketEnqueue: spanOffset,
              rpcRoundTrip: spanOffset,
              replyDelivery: spanOffset,
              daemonQueue: 0.2,
              afterTurnStarted: 0.5,
              daemonPreparation: 1.3,
              bridgeBeforeRetry: 0.5,
              bridgeSubmit: 0.3,
              bridgeReply: 1.5,
              acceptedToOutput: spanOffset,
              runtimeConfig: spanOffset,
              dispatchToOutput: spanOffset,
              commitOutput: spanOffset,
              notifyOutput: spanOffset,
            },
            spans: {
              "send.received": 0,
              "dispatch.checkpoint.done": spanOffset,
              "runtimeConfig.built": spanOffset,
              "command.sent": spanOffset,
              "send.responded": spanOffset,
              "command.settled": spanOffset,
              "firstOutput.batchReceived": spanOffset,
              "firstOutput.committed": spanOffset,
              "firstOutput.notified": spanOffset,
            },
            rpcs: expect.arrayContaining([
              expect.objectContaining({ type: "turn.submit", ok: true }),
            ]),
          },
        });
      },
    );
  });

  it.each(["output", "completed", "failed"] as const)(
    "joins cold start %s arriving before the command reply",
    async (status) => {
      await withTestHarness(
        { performanceDiagnosticsAvailable: true },
        async (harness) => {
          setExperiments(harness.db, { performanceDiagnostics: true });
          const turnTraceLogs = spyOnTurnTraceLogs(harness);
          const { thread: source } = seedIdleThread(harness);

          const response = await harness.app.request("/api/v1/threads", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              origin: "app",
              projectId: source.projectId,
              providerId: "codex",
              model: "gpt-5",
              environment: {
                type: "reuse",
                environmentId: source.environmentId,
              },
              input: textInput("traced cold start"),
            }),
          });

          expect(response.status).toBe(201);
          const thread = threadSchema.parse(await response.json());

          const start = await waitForQueuedCommand(
            harness,
            ({ command }) =>
              command.type === "thread.start" && command.threadId === thread.id,
          );

          if (start.command.type !== "thread.start")
            throw new Error("Missing thread.start");
          const turnId = "cold-start-traced";
          const scope = turnScope(turnId);
          const at = performance.now();

          const eventBase = {
            threadId: thread.id,
            providerThreadId: PROVIDER_THREAD_ID,
            scope,
          };

          observeTurnTraceEventBatch({
            receivedAt: at,
            committedAt: at,
            notifiedAt: at,
            events: [
              {
                threadId: thread.id,
                event: {
                  type: "thread/started",
                  threadId: thread.id,
                  scope: threadScope(),
                },
              },
              {
                threadId: thread.id,
                event: {
                  type: "turn/input/accepted",
                  ...eventBase,
                  clientRequestId: start.command.requestId,
                },
              },
            ],
          });
          const nextAt = at + 37;
          observeTurnTraceEventBatch({
            receivedAt: nextAt,
            committedAt: nextAt,
            notifiedAt: nextAt,
            events: [
              {
                threadId: thread.id,
                event:
                  status === "output"
                    ? {
                        type: "item/agentMessage/delta",
                        ...eventBase,
                        itemId: "first",
                        delta: "hi",
                      }
                    : { type: "turn/completed", ...eventBase, status },
              },
            ],
          });
          expect(turnTraceLogs()).toEqual([]);

          const daemonTrace = {
            spans: [{ name: "bridge.turnStarted" as const, atMs: 1 }],
          };

          const startupMs = {
            providerCheck: 3,
            stageInput: 2,
            resolveBridge: 4,
            resolveWorkspace: 5,
            processReady: 12,
            prepareSession: 6,
            threadConstruction: 4569,
            provider: {
              prepareSession: 1,
              spawn: 2,
              initialize: 40,
              sandbox: 9,
              prepareThread: 1,
              threadRequest: 4500,
              threadStartedAfterRequest: 4490,
              finalize: 4,
            },
          };

          await reportQueuedCommandSuccess(harness, start, {
            providerThreadId: PROVIDER_THREAD_ID,
            trace: daemonTrace,
            ...(status !== "failed" && { startupMs }),
          });

          await vi.waitFor(() => expect(turnTraceLogs()).toHaveLength(1));
          expect(turnTraceLogs()[0]).toMatchObject({
            turnTrace: {
              threadId: thread.id,
              requestId: start.command.requestId,
              commandType: "thread.start",
              turnId,
              outcome:
                status === "output" ? "output" : `${status}-without-output`,
              daemon: daemonTrace,
              turnPhasesMs: {
                provisionToConfig: expect.any(Number),
                runtimeConfig: expect.any(Number),
                configToDispatch: expect.any(Number),
                dispatchToThreadStarted: expect.any(Number),
                threadStartedToAccepted: 0,
                acceptedToOutput: status === "output" ? 37 : null,
                requestedToOutput:
                  status === "output" ? expect.any(Number) : null,
              },
              spans: {
                "dispatch.began": 0,
                "provision.requested": expect.any(Number),
                "dispatch.finished": expect.any(Number),
                "command.settled": expect.any(Number),
              },
            },
          });

          if (status !== "failed") {
            expect(turnTraceLogs()[0]).toHaveProperty(
              "turnTrace.startupMs",
              startupMs,
            );
          } else {
            expect(turnTraceLogs()[0]).not.toHaveProperty(
              "turnTrace.startupMs",
            );
          }
        },
      );
    },
  );

  it("records nothing while the performance diagnostics experiment is off", async () => {
    await withTestHarness(
      { performanceDiagnosticsAvailable: true },
      async (harness) => {
        const turnTraceLogs = spyOnTurnTraceLogs(harness);
        const { sessionId, thread } = seedIdleThread(harness);

        await sendFollowUp(harness, thread);

        const submit = await waitForQueuedCommand(
          harness,
          ({ command }) => command.type === "turn.submit",
        );

        await reportQueuedCommandSuccess(harness, submit, {
          trace: { spans: [] },
        });
        await postEvents(harness, sessionId, [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: PROVIDER_THREAD_ID,
              scope: turnScope("turn-untraced"),
            },
          },
          {
            threadId: thread.id,
            event: {
              type: "item/agentMessage/delta",
              threadId: thread.id,
              providerThreadId: PROVIDER_THREAD_ID,
              itemId: "item-untraced",
              delta: "hi",
              scope: turnScope("turn-untraced"),
            },
          },
        ]);

        expect(turnTraceLogs()).toEqual([]);
      },
    );
  });
});
