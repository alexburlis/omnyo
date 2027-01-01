import {
  enableExplicitYield,
  hasConfirmedYield,
  type YieldEvidence,
} from "../../src/services/inbox/yield-boundary.js";
import {
  ownerSend,
  pendingSubmitCount,
  seedChat,
  seedInboxWorld,
  startSubmittedTurn,
} from "../inbox/inbox-driver.js";
import { setServerMoveSnapshotFence } from "../../src/services/server-move/freeze-state.js";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import {
  closeSession,
  events,
  getEnvironment,
  getLatestThreadSequence,
  getThread,
  listEnvironments,
  listQueuedThreadMessages,
  threads,
} from "@omnyo/db";
import { threadScope, turnScope, type ToolCallResponse } from "@omnyo/domain";
import {
  groupHostDaemonEvents,
  hostDaemonEventBatchResponseSchema,
  type HostDaemonEventEnvelope,
} from "@omnyo/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import { serve } from "@hono/node-server";
import {
  withChildThreadNotificationClock,
  flushChildThreadNotifications,
} from "../helpers/child-thread-notification-clock.js";
import {
  internalAuthHeaders,
  listQueuedThreadCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEvent,
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";
import type { TestAppHarness } from "../helpers/test-app.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import type { PluginAgentToolRecord } from "../../src/services/plugins/plugin-api.js";
import { runEnvironmentProvisioningSweep } from "../../src/services/system/periodic-sweeps.js";
import { resumeEnvironmentProvisioningForHost } from "../../src/services/environments/environment-engine.js";

async function postEventBatch(args: {
  acceptEncoding?: string;
  events: HostDaemonEventEnvelope[];
  harness: TestAppHarness;
  sessionId: string;
}): Promise<Response> {
  const headers = new Headers(internalAuthHeaders(args.harness));

  if (args.acceptEncoding !== undefined) {
    headers.set("accept-encoding", args.acceptEncoding);
  }

  return args.harness.app.request("/internal/session/events", {
    method: "POST",
    headers,
    body: JSON.stringify({
      sessionId: args.sessionId,
      eventGroups: groupHostDaemonEvents(args.events),
    }),
  });
}

function systemErrorEnvelopes(
  threadId: string,
  count: number,
): HostDaemonEventEnvelope[] {
  return Array.from({ length: count }, (_, index) => ({
    threadId,
    event: {
      type: "system/error",
      threadId,
      scope: threadScope(),
      message: `daemon error ${index}`,
    },
  }));
}

async function postToolCall(args: {
  arguments?: unknown;
  callId?: string;
  harness: TestAppHarness;
  providerThreadId?: string;
  sessionId: string;
  threadId: string;
  tool: string;
  turnId?: string;
}): Promise<Response> {
  return args.harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(args.harness),
    body: JSON.stringify({
      sessionId: args.sessionId,
      threadId: args.threadId,
      providerThreadId: args.providerThreadId ?? "provider-tool-call",
      turnId: args.turnId ?? "turn-tool-call",
      callId: args.callId ?? "call-tool-call",
      tool: args.tool,
      arguments: args.arguments,
    }),
  });
}

describe("internal event and tool-call routes", () => {
  it("returns the response head before a plugin tool completes", async () => {
    await withTestHarness(async (harness) => {
      const record = {
        name: "wait_for_user",
      } as PluginAgentToolRecord;

      let completeTool!: (value: ToolCallResponse) => void;

      const toolResult = new Promise<ToolCallResponse>((resolve) => {
        completeTool = resolve;
      });

      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: (name) =>
          name === record.name ? { pluginId: "fixture", record } : undefined,
        invokeAgentTool: () => toolResult,
        resolveMention: async () => ({ ok: false, error: "unused" }),
      });

      try {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-streaming-tool-call",
        });

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });

        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });

        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });

        const server = serve({
          fetch: harness.app.fetch,
          hostname: "127.0.0.1",
          port: 0,
        });

        try {
          if (!server.listening) await once(server, "listening");
          const address = server.address();

          if (address === null || typeof address === "string") {
            throw new Error("Expected a TCP server address");
          }

          const responsePromise = fetch(
            `http://127.0.0.1:${address.port}/internal/session/tool-call`,
            {
              method: "POST",
              headers: internalAuthHeaders(harness),
              body: JSON.stringify({
                sessionId: session.id,
                threadId: thread.id,
                providerThreadId: "provider-tool-call",
                turnId: "turn-tool-call",
                callId: "call-tool-call",
                tool: record.name,
              }),
            },
          );

          const earlyResponse = await Promise.race([
            responsePromise,
            sleep(1_000).then(() => null),
          ]);

          completeTool({
            success: true,
            contentItems: [{ type: "inputText", text: "answered" }],
          });
          const response = earlyResponse ?? (await responsePromise);

          expect(earlyResponse).not.toBeNull();
          expect(response.status).toBe(200);
          await expect(readJson(response)).resolves.toEqual({
            success: true,
            contentItems: [{ type: "inputText", text: "answered" }],
          });
        } finally {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          });
        }
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("serves a small event batch response over HTTP with an exact Content-Length", async () => {
    const server = await startTestServer();

    try {
      const { session, thread } = seedThreadFixture(server, {
        thread: { status: "active" },
      });

      const headers = new Headers(internalAuthHeaders(server));
      headers.set("accept-encoding", "gzip, deflate");

      const response = await fetch(
        `${server.baseUrl}/internal/session/events`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            sessionId: session.id,
            eventGroups: groupHostDaemonEvents(
              systemErrorEnvelopes(thread.id, 1),
            ),
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(response.headers.has("content-encoding")).toBe(false);
      expect(response.headers.has("transfer-encoding")).toBe(false);
      expect(response.headers.get("content-type")).toBe("application/json");
      const text = await response.text();
      expect(response.headers.get("content-length")).toBe(
        String(Buffer.byteLength(text)),
      );
      expect(
        hostDaemonEventBatchResponseSchema.parse(JSON.parse(text)),
      ).toEqual({
        acceptedEvents: [{ eventIndex: 0, sequence: 1, threadId: thread.id }],
        rejectedEvents: [],
      });
    } finally {
      await server.close();
    }
  });

  it("still compresses a large event batch response", async () => {
    await withTestHarness(async (harness) => {
      const { session, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const response = await postEventBatch({
        acceptEncoding: "gzip, deflate",
        harness,
        sessionId: session.id,
        events: systemErrorEnvelopes(thread.id, 40),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.get("content-type")).toBe("application/json");
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(
        hostDaemonEventBatchResponseSchema.parse(
          JSON.parse(gunzipSync(bytes).toString("utf8")),
        ),
      ).toEqual({
        acceptedEvents: Array.from({ length: 40 }, (_, index) => ({
          eventIndex: index,
          sequence: index + 1,
          threadId: thread.id,
        })),
        rejectedEvents: [],
      });
    });
  });

  it("does not log redundant run-start no-ops for already-active threads", async () => {
    await withTestHarness(async (harness) => {
      const info = vi.fn();
      harness.deps.logger.info = info;
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-thread",
              scope: turnScope("turn-1"),
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("active");
      expect(
        info.mock.calls.filter(
          ([, message]) => message === "Thread lifecycle event not applied",
        ),
      ).toEqual([]);
    });
  });

  it("logs inactive session details when daemon event posting uses a closed session", async () => {
    await withTestHarness(async (harness) => {
      const info = vi.fn();
      harness.deps.logger.info = info;
      const { session } = seedHostSession(harness.deps, { id: "host-1" });
      closeSession(
        harness.deps.db,
        harness.deps.hub,
        session.id,
        "daemon-disconnect",
      );

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [],
      });

      expect(response.status).toBe(401);
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          authenticatedHostId: session.hostId,
          closeReason: "daemon-disconnect",
          inactiveSessionReason: "closed",
          sessionHostId: session.hostId,
          sessionId: session.id,
          sessionStatus: "closed",
        }),
        "Daemon event batch for inactive session",
      );
    });
  });

  it("rejects daemon turn-scoped events before turn/started is stored", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/completed",
              threadId: thread.id,
              providerThreadId: "provider-missing-start",
              scope: turnScope("turn-missing-start"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
      });
      expect(
        harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, thread.id))
          .all(),
      ).toHaveLength(0);
    });
  });

  it("transitions active threads back to idle for a started/completed event batch", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-thread",
              scope: turnScope("turn-1"),
            },
          },
          {
            threadId: thread.id,
            event: {
              type: "turn/completed",
              threadId: thread.id,
              providerThreadId: "provider-thread",
              scope: turnScope("turn-1"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("idle");
    });
  });

  it("keeps active root turns queueable when a delegated child turn completes", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
      });

      const eventResponse = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-thread-main",
              scope: turnScope("root-turn"),
            },
          },
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-thread-main",
              scope: turnScope("delegated-child-turn"),
              parentToolCallId: "call-delegate-agent",
            },
          },
          {
            threadId: thread.id,
            event: {
              type: "turn/completed",
              threadId: thread.id,
              providerThreadId: "provider-thread-main",
              scope: turnScope("delegated-child-turn"),
              status: "completed",
            },
          },
        ],
      });

      expect(eventResponse.status).toBe(200);
      await expect(readJson(eventResponse)).resolves.toMatchObject({
        acceptedEvents: [
          { eventIndex: 0, threadId: thread.id },
          { eventIndex: 1, threadId: thread.id },
          { eventIndex: 2, threadId: thread.id },
        ],
        rejectedEvents: [],
      });
      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("active");

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Follow up after child turn" }],
            mode: "queue-if-active",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
          }),
        },
      );

      expect(sendResponse.status).toBe(200);
      await expect(readJson(sendResponse)).resolves.toMatchObject({
        ok: true,
        delivery: "queued",
        queuedMessage: {
          id: expect.any(String),
          waitingOn: { kind: "thread-busy" },
          sendAt: null,
        },
      });
      const queuedRows = listQueuedThreadMessages(harness.db, thread.id);
      expect(queuedRows).toHaveLength(1);
      expect(JSON.parse(queuedRows[0]?.content ?? "null")).toEqual([
        {
          mentions: [],
          text: "Follow up after child turn",
          type: "text",
        },
      ]);
      expect(
        harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, thread.id))
          .all()
          .filter((row) => row.type === "client/turn/requested"),
      ).toEqual([]);
    });
  });

  it("does not activate an idle thread for a delegated child turn", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-thread",
              scope: turnScope("delegated-child-turn"),
              parentToolCallId: "call-delegate-agent",
            },
          },
          {
            threadId: thread.id,
            event: {
              type: "turn/completed",
              threadId: thread.id,
              providerThreadId: "provider-thread",
              scope: turnScope("delegated-child-turn"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("idle");
    });
  });

  it("does not notify a parent when a child thread nested turn completes", async () => {
    await withChildThreadNotificationClock(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const parentThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
      });

      seedEvent(harness.deps, {
        threadId: parentThread.id,
        environmentId: environment.id,
        providerThreadId: "provider-parent-thread",
        sequence: 1,
        type: "turn/started",
        scope: turnScope("parent-root-turn"),
        data: {
          providerThreadId: "provider-parent-thread",
        },
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parentThread.id,
        providerId: "codex",
        status: "active",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: childThread.id,
            event: {
              type: "turn/started",
              threadId: childThread.id,
              providerThreadId: "provider-child-thread",
              scope: turnScope("child-root-turn"),
            },
          },
          {
            threadId: childThread.id,
            event: {
              type: "turn/started",
              threadId: childThread.id,
              providerThreadId: "provider-child-thread",
              scope: turnScope("child-nested-turn"),
              parentToolCallId: "call-nested-agent",
            },
          },
          {
            threadId: childThread.id,
            event: {
              type: "turn/completed",
              threadId: childThread.id,
              providerThreadId: "provider-child-thread",
              scope: turnScope("child-nested-turn"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      await flushChildThreadNotifications(harness);

      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.id, childThread.id))
          .get()?.status,
      ).toBe("active");
      expect(
        harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, parentThread.id))
          .all()
          .map((row) => row.type),
      ).toEqual(["turn/started"]);
    });
  });

  it("notifies a parent when a hidden delegated child root turn completes", async () => {
    await withChildThreadNotificationClock(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const parentThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Coordinate hidden child work",
        providerThreadId: "provider-hidden-parent",
        threadId: parentThread.id,
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parentThread.id,
        providerId: "codex",
        status: "active",
        visibility: "hidden",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: childThread.id,
            event: {
              type: "turn/started",
              threadId: childThread.id,
              providerThreadId: "provider-hidden-child",
              scope: turnScope("hidden-child-root-turn"),
            },
          },
          {
            threadId: childThread.id,
            event: {
              type: "turn/completed",
              threadId: childThread.id,
              providerThreadId: "provider-hidden-child",
              scope: turnScope("hidden-child-root-turn"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      await flushChildThreadNotifications(harness);
      expect(getThread(harness.db, childThread.id)?.status).toBe("idle");
      expect(
        listQueuedThreadCommands(harness, "turn.submit", parentThread.id),
      ).toHaveLength(1);
    });
  });

  it("does not notify a parent when a side-chat child root turn completes", async () => {
    await withChildThreadNotificationClock(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const parentThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Coordinate side chat child work",
        providerThreadId: "provider-side-chat-parent",
        threadId: parentThread.id,
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originKind: "fork",
        originPluginId: "side-chat",
        parentThreadId: parentThread.id,
        providerId: "codex",
        status: "active",
        visibility: "hidden",
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: childThread.id,
            event: {
              type: "turn/started",
              threadId: childThread.id,
              providerThreadId: "provider-side-chat-child",
              scope: turnScope("side-chat-child-root-turn"),
            },
          },
          {
            threadId: childThread.id,
            event: {
              type: "turn/completed",
              threadId: childThread.id,
              providerThreadId: "provider-side-chat-child",
              scope: turnScope("side-chat-child-root-turn"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      await flushChildThreadNotifications(harness);
      expect(getThread(harness.db, childThread.id)?.status).toBe("idle");
      expect(
        listQueuedThreadCommands(harness, "turn.submit", parentThread.id),
      ).toEqual([]);
    });
  });

  it("does not reactivate a stopped thread when provider turn start arrives after interruption", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Run this command and wait before replying: sleep 60",
        providerThreadId: "provider-stop-race",
        sequenceStart: 1,
        threadId: thread.id,
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: null,
        sequence: 3,
        type: "system/thread/interrupted",
        scope: threadScope(),
        data: {
          reason: "manual-stop",
        },
      });

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/started",
              threadId: thread.id,
              providerThreadId: "provider-stop-race",
              scope: turnScope("turn-stop-race"),
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("idle");
    });
  });

  it("keeps a thread idle when a started/completed batch is posted again", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });

      const eventBatch: HostDaemonEventEnvelope[] = [
        {
          threadId: thread.id,
          event: {
            type: "turn/started",
            threadId: thread.id,
            providerThreadId: "provider-thread",
            scope: turnScope("turn-1"),
          },
        },
        {
          threadId: thread.id,
          event: {
            type: "turn/completed",
            threadId: thread.id,
            providerThreadId: "provider-thread",
            scope: turnScope("turn-1"),
            status: "completed",
          },
        },
      ];

      const firstResponse = await postEventBatch({
        harness,
        sessionId: session.id,
        events: eventBatch,
      });

      expect(firstResponse.status).toBe(200);

      const duplicateResponse = await postEventBatch({
        harness,
        sessionId: session.id,
        events: eventBatch,
      });

      expect(duplicateResponse.status).toBe(200);

      expect(
        harness.db.select().from(threads).where(eq(threads.id, thread.id)).get()
          ?.status,
      ).toBe("idle");
      expect(
        harness.db
          .select({ type: events.type })
          .from(events)
          .where(eq(events.threadId, thread.id))
          .orderBy(events.sequence)
          .all()
          .map((event) => event.type),
      ).toEqual(["turn/started", "turn/completed", "turn/completed"]);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );

      expect(timelineResponse.status).toBe(200);
    });
  });

  it("leaves a settled thread untouched when a stale turn completion is redelivered alone", async () => {
    await withTestHarness(async (harness) => {
      const { session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: session.hostId,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: session.hostId,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-stale-completion",
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-stale-completion"),
        data: { providerThreadId: "provider-stale-completion" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-stale-completion",
        sequence: 2,
        type: "turn/completed",
        scope: turnScope("turn-stale-completion"),
        data: { status: "completed" },
      });

      const settledRow = harness.db
        .select()
        .from(threads)
        .where(eq(threads.id, thread.id))
        .get();

      const response = await postEventBatch({
        harness,
        sessionId: session.id,
        events: [
          {
            threadId: thread.id,
            event: {
              type: "turn/completed",
              threadId: thread.id,
              providerThreadId: "provider-stale-completion",
              scope: turnScope("turn-stale-completion"),
              status: "completed",
            },
          },
        ],
      });

      expect(response.status).toBe(200);
      expect(
        harness.db
          .select()
          .from(threads)
          .where(eq(threads.id, thread.id))
          .get(),
      ).toEqual(settledRow);
    });
  });

  it("updates a thread to an existing environment for the requested host path", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const currentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/current-environment",
      });

      const targetEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/existing-managed-worktree",
        environmentProviderId: "git-worktree",
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: currentEnvironment.id,
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: currentEnvironment.id,
        providerThreadId: "provider-tool-call",
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-existing-environment"),
        data: {
          providerThreadId: "provider-tool-call",
        },
      });

      const response = await postToolCall({
        harness,
        sessionId: session.id,
        threadId: thread.id,
        turnId: "turn-existing-environment",
        tool: "update_environment_directory",
        arguments: { path: "/tmp/existing-managed-worktree/" },
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: expect.stringContaining(
              "Environment directory updated to /tmp/existing-managed-worktree",
            ),
          },
        ],
      });
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        targetEnvironment.id,
      );
      expect(
        listEnvironments(harness.db, { projectId: project.id }),
      ).toHaveLength(2);

      const storedEvents = harness.db
        .select()
        .from(events)
        .where(eq(events.threadId, thread.id))
        .all();

      expect(storedEvents.map((event) => event.type)).toEqual([
        "turn/started",
        "system/operation",
      ]);
      expect(storedEvents[1]).toMatchObject({
        type: "system/operation",
        scopeKind: "turn",
        turnId: "turn-existing-environment",
      });
    });
  });

  it.each(["none", "periodic sweep", "host resume"] as const)(
    "creates an unmanaged environment for a new requested host path during %s",
    async (recheck) => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps);

        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });

        const currentEnvironment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: "/tmp/current-environment",
        });

        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: currentEnvironment.id,
        });

        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: currentEnvironment.id,
          providerThreadId: "provider-tool-call",
          sequence: 1,
          type: "turn/started",
          scope: turnScope("turn-new-environment"),
          data: {
            providerThreadId: "provider-tool-call",
          },
        });

        const responsePromise = postToolCall({
          harness,
          sessionId: session.id,
          threadId: thread.id,
          turnId: "turn-new-environment",
          tool: "update_environment_directory",
          arguments: { path: "/tmp/new-unmanaged-worktree" },
        });

        const provisionCommand = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "environment.attach" &&
            command.path === "/tmp/new-unmanaged-worktree",
        );

        if (provisionCommand.command.type !== "environment.attach") {
          throw new Error("Expected environment.attach command");
        }

        expect(provisionCommand.command.initiator).toBeNull();

        if (recheck === "periodic sweep") {
          await runEnvironmentProvisioningSweep(harness.deps);
        } else if (recheck === "host resume") {
          await resumeEnvironmentProvisioningForHost(harness.deps, {
            hostId: host.id,
          });
        }

        await reportQueuedCommandSuccess(harness, provisionCommand, {
          path: "/tmp/new-unmanaged-worktree",
          isGitRepo: true,
          isWorktree: false,
          branchName: "feature/new-worktree",
          defaultBranch: "main",
          transcript: [],
        });

        const response = await responsePromise;

        expect(response.status).toBe(200);
        await expect(readJson(response)).resolves.toMatchObject({
          success: true,
          contentItems: [
            {
              type: "inputText",
              text: expect.stringContaining(
                "Environment directory updated to /tmp/new-unmanaged-worktree",
              ),
            },
          ],
        });

        const targetEnvironment = listEnvironments(harness.db, {
          projectId: project.id,
        }).find(
          (environment) => environment.path === "/tmp/new-unmanaged-worktree",
        );

        expect(targetEnvironment).toMatchObject({
          hostId: host.id,
          projectId: project.id,
          status: "ready",
        });
        expect(getThread(harness.db, thread.id)?.environmentId).toBe(
          targetEnvironment?.id,
        );
        expect(
          targetEnvironment
            ? getEnvironment(harness.db, targetEnvironment.id)
            : null,
        ).toMatchObject({
          branchName: "feature/new-worktree",
          isGitRepo: true,
        });

        const storedEvents = harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, thread.id))
          .all();

        expect(storedEvents.map((event) => event.type)).toEqual([
          "turn/started",
          "system/operation",
        ]);
        expect(storedEvents[1]).toMatchObject({
          scopeKind: "turn",
          turnId: "turn-new-environment",
        });
      });
    },
  );

  it("switches into a directory another project already uses", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const sharedPath = "/tmp/shared-with-another-project";

      const { project: otherProject } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Other Project",
        path: sharedPath,
      });

      const otherEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: otherProject.id,
        path: sharedPath,
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/switching-project",
      });

      const currentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/switching-project",
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: currentEnvironment.id,
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: currentEnvironment.id,
        providerThreadId: "provider-tool-call",
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-shared-directory"),
        data: {
          providerThreadId: "provider-tool-call",
        },
      });

      const responsePromise = postToolCall({
        harness,
        sessionId: session.id,
        threadId: thread.id,
        turnId: "turn-shared-directory",
        tool: "update_environment_directory",
        arguments: { path: sharedPath },
      });

      const provisionCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "environment.attach" && command.path === sharedPath,
      );

      await reportQueuedCommandSuccess(harness, provisionCommand, {
        path: sharedPath,
        isGitRepo: true,
        isWorktree: false,
        branchName: "main",
        defaultBranch: "main",
        transcript: [],
      });

      await expect(readJson(await responsePromise)).resolves.toMatchObject({
        success: true,
      });
      const switched = getThread(harness.db, thread.id)?.environmentId;
      expect(switched).not.toBe(otherEnvironment.id);
      expect(getEnvironment(harness.db, switched ?? "")).toMatchObject({
        path: sharedPath,
        projectId: project.id,
      });
      expect(getEnvironment(harness.db, otherEnvironment.id)).toMatchObject({
        path: sharedPath,
        projectId: otherProject.id,
      });
    });
  });

  it("refuses to switch into another project's managed worktree", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const worktreePath = "/tmp/omnyo-worktrees/env_owner/repo";

      const { project: owner } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Owning Project",
      });

      seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: owner.id,
        path: worktreePath,
        environmentProviderId: "git-worktree",
        providerOwnsPath: true,
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Aliasing Project",
        path: "/tmp/aliasing-project",
      });

      const currentEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/aliasing-project",
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: currentEnvironment.id,
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: currentEnvironment.id,
        providerThreadId: "provider-tool-call",
        sequence: 1,
        type: "turn/started",
        scope: turnScope("turn-managed-alias"),
        data: { providerThreadId: "provider-tool-call" },
      });

      const response = await postToolCall({
        harness,
        sessionId: session.id,
        threadId: thread.id,
        turnId: "turn-managed-alias",
        tool: "update_environment_directory",
        arguments: { path: worktreePath },
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: expect.stringContaining(
              "Omnyo-managed workspace owned by another project",
            ),
          },
        ],
      });
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        currentEnvironment.id,
      );
      expect(
        listEnvironments(harness.db, { projectId: project.id }),
      ).toHaveLength(1);
    });
  });

  it("rejects relative update_environment_directory paths without changing the thread", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const response = await postToolCall({
        harness,
        sessionId: session.id,
        threadId: thread.id,
        tool: "update_environment_directory",
        arguments: { path: "../other-checkout" },
      });

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: "Path must be an absolute path on the current host.",
          },
        ],
      });
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        environment.id,
      );
      expect(
        listEnvironments(harness.db, { projectId: project.id }),
      ).toHaveLength(1);
    });
  });

  it("rejects unsupported tool calls", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-tool-call-unsupported",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const response = await harness.app.request(
        "/internal/session/tool-call",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            threadId: thread.id,
            providerThreadId: "provider-unsupported-tool",
            turnId: "turn-1",
            callId: "call-1",
            tool: "spawn_thread",
            arguments: {},
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        success: false,
        contentItems: [
          { type: "inputText", text: "Unsupported tool: spawn_thread" },
        ],
      });

      const childThreads = harness.db
        .select()
        .from(threads)
        .where(eq(threads.parentThreadId, thread.id))
        .all();

      expect(childThreads).toHaveLength(0);
    });
  });

  it("rejects empty tool call turn ids at the internal contract boundary", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const response = await harness.app.request(
        "/internal/session/tool-call",
        {
          method: "POST",
          headers: internalAuthHeaders(harness),
          body: JSON.stringify({
            sessionId: session.id,
            threadId: thread.id,
            providerThreadId: "provider-empty-turn",
            turnId: "",
            callId: "call-empty-turn",
            tool: "message_user",
            arguments: {
              text: "Need input from the user",
            },
          }),
        },
      );

      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
      });
      expect(
        harness.db
          .select()
          .from(events)
          .where(eq(events.threadId, thread.id))
          .all(),
      ).toHaveLength(0);
    });
  });
});

describe("yieldUntil authenticated root boundary", () => {
  async function begin(harness: TestAppHarness) {
    const world = seedInboxWorld(harness, "host-yield");
    const root = seedChat(world);
    await ownerSend(world, root.id, "Wait for my jobs");
    const { turnId, threadId } = await startSubmittedTurn(world, root.id);
    const providerThreadId = world.providerThreadIds.get(threadId)!;

    const origin = {
      version: 1,
      providerId: "codex",
      providerThreadId,
      providerTurnId: "native-turn",
      providerCallId: "native-call",
    } as const;

    const request = {
      sessionId: world.sessionId,
      daemonInstanceId: "instance-1",
      eventsThrough: 1,
      threadId,
      turnId,
      providerThreadId,
      yieldOrigin: origin,
      callId: "yield-call",
      tool: "yieldUntil",
      arguments: { requestKey: "step" },
    };

    const call = (overrides: Record<string, unknown> = {}) =>
      harness.app.request("/internal/session/tool-call", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({ ...request, ...overrides }),
      });

    const base = { threadId, scope: turnScope(turnId), providerThreadId };

    const item = {
      type: "toolCall",
      id: request.callId,
      tool: request.tool,
      server: "omnyo",
      yieldOrigin: origin,
      arguments: request.arguments,
    } as const;

    let index = 1;

    async function append(...entries: HostDaemonEventEnvelope["event"][]) {
      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: world.sessionId,
          firstEventIndex: index,
          eventGroups: groupHostDaemonEvents(
            entries.map((event) => ({ threadId, event })),
          ),
        }),
      });

      expect(response.status).toBe(200);
      index += entries.length;
    }

    await append({
      ...base,
      type: "item/started",
      item: { ...item, status: "pending" },
    });

    return { world, root, base, call, item, request, append };
  }

  it("fails closed before registration for an unproven or mismatched caller", async () => {
    await withTestHarness(async (harness) => {
      const { call, world, request } = await begin(harness);
      const register = vi.fn(() => ({ success: true, contentItems: [] }));
      expect(await (await call()).json()).toMatchObject({ success: false });
      enableExplicitYield(harness.db, register);

      for (const patch of [
        { eventsThrough: undefined },
        { eventsThrough: 0 },
        { daemonInstanceId: undefined },
        { daemonInstanceId: "old" },
        { yieldOrigin: undefined },
        { turnId: "wrong" },
        { callId: "stale" },
        { providerThreadId: "child" },
        {
          yieldOrigin: { ...request.yieldOrigin, providerThreadId: "foreign" },
        },
        {
          yieldOrigin: { ...request.yieldOrigin, providerCallId: "different" },
        },
        { yieldOrigin: { ...request.yieldOrigin, providerTurnId: "other" } },
        { arguments: { requestKey: "replaced" } },
      ])
        expect(await (await call(patch)).json()).toMatchObject({
          success: false,
        });
      setServerMoveSnapshotFence(harness.db, true);

      try {
        const frozen = await call();

        if (frozen.ok)
          expect(await frozen.json()).toMatchObject({ success: false });
        else expect(frozen.status).toBe(503);
      } finally {
        setServerMoveSnapshotFence(harness.db, false);
      }

      expect(await (await call({ eventsThrough: 99 })).json()).toMatchObject({
        success: false,
      });
      closeSession(harness.db, harness.hub, world.sessionId, "disconnected");
      expect((await call()).status).toBe(401);
      expect(register).not.toHaveBeenCalled();
    });
  }, 30_000);

  it.each([
    "completed",
    "work",
    "failed",
    "disconnect",
    "interrupted",
    "app-update",
    "wrong checkpoint",
    "missing exchange",
  ])(
    "requires the exact successful exchange followed only by closure (%s)",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const { call, base, item, request, world, append } =
          await begin(harness);

        const proposals: YieldEvidence[] = [];
        enableExplicitYield(harness.db, (_tx, evidence) => {
          proposals.push(evidence);

          return {
            success: true,
            contentItems: [{ type: "inputText", text: "yielding" }],
          };
        });
        expect(await (await call()).json()).toMatchObject({ success: true });
        expect(proposals).toHaveLength(1);
        const confirmed = () => hasConfirmedYield(harness.db, proposals[0]!);
        expect(confirmed()).toBe(false);

        if (scenario !== "missing exchange")
          await append({
            ...base,
            type: "item/completed",
            item: {
              ...item,
              status: scenario === "failed" ? "failed" : "completed",
              result: "yielding",
            },
          });

        if (scenario === "work")
          await append({
            ...base,
            type: "item/started",
            item: {
              type: "toolCall",
              tool: "other",
              id: "after",
              status: "pending",
            },
          });

        if (scenario === "app-update")
          seedEvent(harness.deps, {
            threadId: base.threadId,
            scope: threadScope(),
            type: "system/thread/interrupted",
            sequence:
              getLatestThreadSequence(harness.db, { threadId: base.threadId }) +
              1,
            data: { reason: "app-update" },
          });

        if (scenario === "disconnect")
          closeSession(
            harness.db,
            harness.hub,
            world.sessionId,
            "disconnected",
          );
        else
          await append({
            ...base,
            type: "turn/completed",
            yieldOrigin: request.yieldOrigin,
            providerCheckpointId:
              scenario === "wrong checkpoint"
                ? "foreign"
                : request.yieldOrigin.providerTurnId,
            status:
              scenario === "interrupted" || scenario === "app-update"
                ? "interrupted"
                : "completed",
          });
        expect(confirmed()).toBe(scenario === "completed");
        expect(pendingSubmitCount(world, base.threadId)).toBe(0);
      });
    },
  );

  it.each([
    {
      name: "goal extension state",
      expected: true,
      kind: "provider-codex/goal",
      payload: {
        objective: "Keep going",
        status: "active",
        tokenBudget: null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
      },
    },
    {
      name: "unrelated extension state",
      expected: false,
      kind: "provider-codex/async-question",
      payload: { itemId: "q1" },
    },
  ])(
    "confirms yield across $name before turn completion ($expected)",
    async ({ expected, kind, payload }) => {
      await withTestHarness(async (harness) => {
        const { call, base, item, request, append } = await begin(harness);
        const proposals: YieldEvidence[] = [];

        enableExplicitYield(harness.db, (_tx, evidence) => {
          proposals.push(evidence);

          return {
            success: true,
            contentItems: [{ type: "inputText", text: "yielding" }],
          };
        });

        expect(await (await call()).json()).toMatchObject({ success: true });
        await append({
          ...base,
          type: "item/completed",
          item: { ...item, status: "completed", result: "yielding" },
        });
        seedEvent(harness.deps, {
          threadId: base.threadId,
          scope: threadScope(),
          type: "thread/extensionState/updated",
          sequence:
            getLatestThreadSequence(harness.db, { threadId: base.threadId }) +
            1,
          data: {
            providerThreadId: base.providerThreadId,
            kind,
            payload,
          },
        });
        await append({
          ...base,
          type: "turn/completed",
          yieldOrigin: request.yieldOrigin,
          providerCheckpointId: request.yieldOrigin.providerTurnId,
          status: "completed",
        });

        expect(hasConfirmedYield(harness.db, proposals[0]!)).toBe(expected);
      });
    },
  );

  it.each([
    { name: "reasoning, final answer, and codex readState", expected: true },
    {
      name: "reasoning, final answer, and codex summaryPartAdded",
      expected: true,
    },
    { name: "reasoning then toolCall", expected: false },
    { name: "reasoning then two agentMessage items", expected: false },
    { name: "reasoning on wrong turn", expected: false },
    { name: "reasoning with parentToolCallId", expected: false },
    { name: "unknown provider/unhandled rawType", expected: false },
    { name: "non-codex provider/unhandled readState", expected: false },
    { name: "foreign providerThreadId readState", expected: false },
    { name: "non-codex provider/unhandled summaryPartAdded", expected: false },
    { name: "foreign providerThreadId summaryPartAdded", expected: false },
  ])(
    "evaluates post-yield reasoning and readState boundary ($name -> $expected)",
    async ({ name, expected }) => {
      await withTestHarness(async (harness) => {
        const { call, base, item, request, append } = await begin(harness);
        const proposals: YieldEvidence[] = [];

        enableExplicitYield(harness.db, (_tx, evidence) => {
          proposals.push(evidence);

          return {
            success: true,
            contentItems: [{ type: "inputText", text: "yielding" }],
          };
        });

        expect(await (await call()).json()).toMatchObject({ success: true });
        await append({
          ...base,
          type: "item/completed",
          item: { ...item, status: "completed", result: "yielding" },
        });

        const nextSeq = () =>
          getLatestThreadSequence(harness.db, { threadId: base.threadId }) + 1;

        const parentToolCallId =
          name === "reasoning with parentToolCallId" ? "parent-1" : undefined;

        if (name === "reasoning on wrong turn") {
          seedEvent(harness.deps, {
            threadId: base.threadId,
            providerThreadId: base.providerThreadId,
            scope: turnScope("other"),
            type: "item/started",
            sequence: nextSeq(),
            data: {
              providerThreadId: base.providerThreadId,
              item: {
                type: "reasoning",
                id: "thinking",
                summary: [],
                content: [],
              },
            },
          });
          seedEvent(harness.deps, {
            threadId: base.threadId,
            providerThreadId: base.providerThreadId,
            scope: turnScope("other"),
            type: "item/reasoning/summaryTextDelta",
            sequence: nextSeq(),
            data: {
              providerThreadId: base.providerThreadId,
              itemId: "thinking",
              delta: "Done.",
            },
          });
          seedEvent(harness.deps, {
            threadId: base.threadId,
            providerThreadId: base.providerThreadId,
            scope: turnScope("other"),
            type: "item/reasoning/textDelta",
            sequence: nextSeq(),
            data: {
              providerThreadId: base.providerThreadId,
              itemId: "thinking",
              delta: "Waiting.",
            },
          });
          seedEvent(harness.deps, {
            threadId: base.threadId,
            providerThreadId: base.providerThreadId,
            scope: turnScope("other"),
            type: "item/completed",
            sequence: nextSeq(),
            data: {
              providerThreadId: base.providerThreadId,
              item: {
                type: "reasoning",
                id: "thinking",
                summary: [],
                content: [],
              },
            },
          });
        } else {
          await append({
            ...base,
            type: "item/started",
            item: {
              type: "reasoning",
              id: "thinking",
              summary: [],
              content: [],
              ...(parentToolCallId ? { parentToolCallId } : {}),
            },
          });
          await append({
            ...base,
            type: "item/reasoning/summaryTextDelta",
            ...(parentToolCallId ? { parentToolCallId } : {}),
            itemId: "thinking",
            delta: "Done.",
          });
          await append({
            ...base,
            type: "item/reasoning/textDelta",
            ...(parentToolCallId ? { parentToolCallId } : {}),
            itemId: "thinking",
            delta: "Waiting.",
          });
          await append({
            ...base,
            type: "item/completed",
            item: {
              type: "reasoning",
              id: "thinking",
              summary: [],
              content: [],
              ...(parentToolCallId ? { parentToolCallId } : {}),
            },
          });
        }

        if (name === "reasoning then toolCall") {
          await append({
            ...base,
            type: "item/started",
            item: {
              type: "toolCall",
              tool: "other",
              id: "after",
              status: "pending",
            },
          });
        }

        await append({
          ...base,
          type: "item/started",
          item: {
            type: "agentMessage",
            id: "closing-1",
            text: "",
            phase: "final_answer",
          },
        });
        await append({
          ...base,
          type: "item/agentMessage/delta",
          itemId: "closing-1",
          delta: "Waiting.",
        });
        await append({
          ...base,
          type: "item/completed",
          item: {
            type: "agentMessage",
            id: "closing-1",
            text: "Waiting.",
            phase: "final_answer",
          },
        });

        if (name === "reasoning then two agentMessage items") {
          await append({
            ...base,
            type: "item/started",
            item: {
              type: "agentMessage",
              id: "closing-2",
              text: "Extra.",
              phase: "final_answer",
            },
          });
        }

        const rawType =
          name === "unknown provider/unhandled rawType"
            ? "thread/unknown"
            : name.includes("summaryPartAdded")
              ? "item/reasoning/summaryPartAdded"
              : "thread/readState/changed";

        seedEvent(harness.deps, {
          threadId: base.threadId,
          scope: threadScope(),
          type: "provider/unhandled",
          sequence: nextSeq(),
          data: {
            providerThreadId: name.startsWith("foreign providerThreadId")
              ? "foreign-thread"
              : base.providerThreadId,
            providerId: name.startsWith("non-codex provider/unhandled")
              ? "claude"
              : "codex",
            rawType,
            rawEvent: {
              jsonrpc: "2.0",
              method: rawType,
              params: { threadId: base.providerThreadId },
            },
          },
        });

        await append({
          ...base,
          type: "turn/completed",
          yieldOrigin: request.yieldOrigin,
          providerCheckpointId: request.yieldOrigin.providerTurnId,
          status: "completed",
        });

        expect(hasConfirmedYield(harness.db, proposals[0]!)).toBe(expected);
      });
    },
  );
});
