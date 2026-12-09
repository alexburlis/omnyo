import { and, asc, eq } from "drizzle-orm";
import { events, getLatestThreadSequence, threads } from "@omnyo/db";
import { INBOX_CALLER_THREAD_HEADER, turnScope } from "@omnyo/domain";
import { describe, expect, it, vi } from "vitest";
import {
  registerPreview,
  removePreview,
  restartPreview,
} from "../../../src/services/previews/managed-previews.js";
import { setPluginThreadEventEmitter } from "../../../src/services/plugins/plugin-thread-events.js";
import type { PluginThreadEventEmitter } from "../../../src/services/plugins/plugin-service.js";
import { feedRawDaemonWebSocketMessage } from "../../helpers/daemon-ws.js";
import { registerHostRpcResponder } from "../../helpers/host-rpc.js";
import {
  seedEvent,
  seedThread,
  seedThreadFixture,
  seedTurnStarted,
} from "../../helpers/seed.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

type PreviewState = "online" | "error";

function setup(
  harness: TestAppHarness,
  state: { current: PreviewState },
  onEnsure: () => void = () => {},
) {
  const fixture = seedThreadFixture(harness, {
    session: { name: "Studio" },
  });

  registerHostRpcResponder(harness, {
    hostId: fixture.host.id,
    sessionId: fixture.session.id,
    handle: () => {
      onEnsure();

      return {
        ok: true,
        result: {
          state: state.current,
          checkedAt: Date.now(),
          detail: state.current === "error" ? "Exited with code 1" : null,
          runId: "run-1",
        },
      };
    },
  });

  const preview = registerPreview(harness.deps, {
    threadId: fixture.thread.id,
    url: "http://localhost:4317/lab",
    argv: ["pnpm", "dev"],
  });

  let requests = 0;

  return {
    fixture,
    preview,
    restart: (actingThreadId: string | null = null) =>
      restartPreview(
        harness.deps,
        preview.id,
        `request-${(requests += 1)}`,
        actingThreadId,
      ),
  };
}

function listActivityEvents(harness: TestAppHarness, threadId: string) {
  return harness.db
    .select({
      scopeKind: events.scopeKind,
      turnId: events.turnId,
      sequence: events.sequence,
      data: events.data,
    })
    .from(events)
    .where(
      and(eq(events.threadId, threadId), eq(events.type, "system/operation")),
    )
    .orderBy(asc(events.sequence))
    .all()
    .map((row) => ({ ...row, data: JSON.parse(row.data) }))
    .filter((row) => row.data.operation === "activity");
}

function completeTurn(
  harness: TestAppHarness,
  args: { threadId: string; turnId: string },
) {
  seedEvent(harness.deps, {
    threadId: args.threadId,
    sequence: getLatestThreadSequence(harness.db, args) + 1,
    type: "turn/completed",
    scope: turnScope(args.turnId),
    providerThreadId: `provider-${args.turnId}`,
    data: { providerThreadId: `provider-${args.turnId}`, status: "completed" },
  });
}

describe("preview started activity", () => {
  it("adds one step to the active turn however often the preview restarts", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, preview, restart } = setup(harness, {
        current: "online",
      });

      const threadId = fixture.thread.id;
      seedTurnStarted(harness.deps, { threadId, turnId: "turn-1" });
      const notify = vi.spyOn(harness.hub, "notifyThread");

      await restart();
      await restart();

      const activities = listActivityEvents(harness, threadId);
      expect(activities).toEqual([
        {
          scopeKind: "turn",
          turnId: "turn-1",
          sequence: expect.any(Number),
          data: expect.objectContaining({
            status: "completed",
            metadata: {
              activityKind: "preview",
              ref: { previewId: preview.id },
              snapshot: {
                url: "http://localhost:4317/lab",
                hostName: "Studio",
              },
            },
          }),
        },
      ]);

      const sequence = activities[0]!.sequence;
      expect(notify).toHaveBeenCalledWith(
        threadId,
        ["events-appended"],
        { kind: "resource", resourceKind: "thread", resourceId: threadId },
        {
          eventTypes: ["system/operation"],
          timelineSequence: sequence,
          eventSequenceRange: { from: sequence, to: sequence },
        },
      );
    });
  });

  it("uses thread scope outside a turn and adds a new step after a later turn", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, restart } = setup(harness, { current: "online" });
      const threadId = fixture.thread.id;

      await restart();
      await restart();
      expect(listActivityEvents(harness, threadId)).toEqual([
        expect.objectContaining({ scopeKind: "thread", turnId: null }),
      ]);

      seedTurnStarted(harness.deps, { threadId, turnId: "turn-1" });
      completeTurn(harness, { threadId, turnId: "turn-1" });
      await restart();

      expect(
        listActivityEvents(harness, threadId).map((row) => row.scopeKind),
      ).toEqual(["thread", "thread"]);
    });
  });

  it("records the step in the restarting chat when another chat in the project restarts the preview", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, preview } = setup(harness, { current: "online" });

      const second = seedThread(harness.deps, {
        projectId: fixture.project.id,
        environmentId: fixture.environment.id,
      });

      seedTurnStarted(harness.deps, { threadId: second.id, turnId: "turn-2" });

      const response = await harness.app.request(
        `/api/v1/previews/${preview.id}/restart`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: second.id,
          },
          body: JSON.stringify({ requestId: "agent-request-1" }),
        },
      );

      expect(response.status).toBe(200);

      expect(listActivityEvents(harness, fixture.thread.id)).toEqual([]);
      expect(listActivityEvents(harness, second.id)).toEqual([
        expect.objectContaining({ scopeKind: "turn", turnId: "turn-2" }),
      ]);
    });
  });

  it("records the step in the preview's chat when the caller is outside the project", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, restart } = setup(harness, { current: "online" });
      const outsider = seedThreadFixture(harness);

      await restart(outsider.thread.id);

      expect(listActivityEvents(harness, outsider.thread.id)).toEqual([]);
      expect(listActivityEvents(harness, fixture.thread.id)).toHaveLength(1);
    });
  });

  it("adds no step to an archived chat", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, restart } = setup(harness, { current: "online" });
      harness.db
        .update(threads)
        .set({ archivedAt: Date.now() })
        .where(eq(threads.id, fixture.thread.id))
        .run();

      await expect(restart()).resolves.toMatchObject({ state: "online" });
      expect(listActivityEvents(harness, fixture.thread.id)).toEqual([]);
    });
  });

  it("still reports the started server when its chat is deleted during the restart", async () => {
    await withTestHarness(async (harness) => {
      let threadId = "";

      const { fixture, restart } = setup(harness, { current: "online" }, () => {
        harness.db
          .update(threads)
          .set({ deletedAt: Date.now() })
          .where(eq(threads.id, threadId))
          .run();
      });

      threadId = fixture.thread.id;

      await expect(restart()).resolves.toMatchObject({ state: "online" });
      expect(listActivityEvents(harness, threadId)).toEqual([]);
    });
  });

  it("adds no step when the server did not come online", async () => {
    await withTestHarness(async (harness) => {
      const { fixture, restart } = setup(harness, { current: "error" });

      await expect(restart()).resolves.toMatchObject({ state: "error" });
      expect(listActivityEvents(harness, fixture.thread.id)).toEqual([]);
    });
  });

  it("forwards force and payload threadId on HTTP restart while rejecting cross-project or cross-owner threadId", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {
        session: { name: "Studio" },
      });

      const ensureCommands: Array<Record<string, unknown>> = [];

      registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle: (request) => {
          ensureCommands.push(
            request.command as unknown as Record<string, unknown>,
          );

          return {
            ok: true,
            result: {
              state: "online",
              checkedAt: Date.now(),
              detail: null,
              runId: "run-force-1",
            },
          };
        },
      });

      const previewEvents: Array<{
        action: string;
        actingThreadId: string | null;
        status: { state: string } | null;
      }> = [];

      const emitter = {
        emitPreviewChanged(payload: {
          action: string;
          actingThreadId: string | null;
          status: { state: string } | null;
        }) {
          previewEvents.push(payload);
        },
      } as unknown as PluginThreadEventEmitter;

      setPluginThreadEventEmitter(emitter);

      try {
        const preview = registerPreview(harness.deps, {
          threadId: fixture.thread.id,
          url: "http://localhost:4318/app",
          argv: ["pnpm", "dev"],
        });

        const sameOwnerPeer = seedThread(harness.deps, {
          projectId: fixture.project.id,
          environmentId: fixture.environment.id,
        });

        const outsider = seedThreadFixture(harness);

        const crossOwnerSameProject = seedThread(harness.deps, {
          projectId: fixture.project.id,
          environmentId: fixture.environment.id,
        });

        harness.db
          .update(threads)
          .set({ ownerUserId: "other-user" })
          .where(eq(threads.id, crossOwnerSameProject.id))
          .run();

        const validResponse = await harness.app.request(
          `/api/v1/previews/${preview.id}/restart`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requestId: "payload-thread-force-1",
              force: true,
              threadId: sameOwnerPeer.id,
            }),
          },
        );

        expect(validResponse.status).toBe(200);
        expect(ensureCommands[0]).toMatchObject({
          type: "host.preview.ensure",
          force: true,
        });
        expect(listActivityEvents(harness, sameOwnerPeer.id)).toHaveLength(1);
        expect(listActivityEvents(harness, fixture.thread.id)).toEqual([]);
        expect(previewEvents.at(-1)).toMatchObject({
          action: "status-changed",
          actingThreadId: sameOwnerPeer.id,
          status: { state: "online" },
        });

        const crossProjectResponse = await harness.app.request(
          `/api/v1/previews/${preview.id}/restart`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requestId: "cross-project-restart",
              threadId: outsider.thread.id,
            }),
          },
        );

        expect(crossProjectResponse.status).toBe(200);
        expect(listActivityEvents(harness, outsider.thread.id)).toEqual([]);
        expect(listActivityEvents(harness, fixture.thread.id)).toHaveLength(1);
        expect(previewEvents.at(-1)).toMatchObject({
          action: "status-changed",
          actingThreadId: null,
        });

        const crossOwnerResponse = await harness.app.request(
          `/api/v1/previews/${preview.id}/restart`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requestId: "cross-owner-restart",
              threadId: crossOwnerSameProject.id,
            }),
          },
        );

        expect(crossOwnerResponse.status).toBe(200);
        expect(listActivityEvents(harness, crossOwnerSameProject.id)).toEqual(
          [],
        );
        expect(previewEvents.at(-1)).toMatchObject({
          action: "status-changed",
          actingThreadId: null,
        });
      } finally {
        setPluginThreadEventEmitter(undefined);
      }
    });
  });

  it("emits experimental_preview.changed on register, validated daemon status-changed, and remove", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {
        session: { name: "Studio" },
      });

      const otherHost = seedThreadFixture(harness, {
        session: { name: "Other" },
      });

      const responder = registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle: () => ({
          ok: true,
          result: {
            state: "stopped",
            checkedAt: Date.now(),
            detail: "Stopped",
            runId: null,
          },
        }),
      });

      const previewEvents: Array<{
        preview: { id: string };
        action: string;
        actingThreadId: string | null;
        status: { state: string } | null;
      }> = [];

      setPluginThreadEventEmitter({
        emitPreviewChanged(payload: {
          preview: { id: string };
          action: string;
          actingThreadId: string | null;
          status: { state: string } | null;
        }) {
          previewEvents.push(payload);
        },
      } as unknown as PluginThreadEventEmitter);

      try {
        const preview = registerPreview(harness.deps, {
          threadId: fixture.thread.id,
          url: "http://localhost:4319/app",
          argv: ["pnpm", "dev"],
        });

        expect(previewEvents).toHaveLength(1);
        expect(previewEvents[0]).toMatchObject({
          preview: { id: preview.id },
          action: "registered",
          status: null,
          actingThreadId: fixture.thread.id,
        });

        const socket = { close() {}, send() {} };

        feedRawDaemonWebSocketMessage({
          harness,
          hostId: otherHost.host.id,
          sessionId: otherHost.session.id,
          socket,
          rawMessage: {
            type: "preview.status-changed",
            previewId: preview.id,
            status: {
              state: "error",
              checkedAt: Date.now(),
              detail: "Spoofed",
              runId: null,
            },
          },
        });
        expect(previewEvents).toHaveLength(1);

        feedRawDaemonWebSocketMessage({
          harness,
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          socket,
          rawMessage: {
            type: "preview.status-changed",
            previewId: preview.id,
            status: {
              state: "stopped",
              checkedAt: Date.now(),
              detail: "Exited",
              runId: null,
            },
          },
        });
        expect(previewEvents).toHaveLength(2);
        expect(previewEvents[1]).toMatchObject({
          preview: { id: preview.id },
          action: "status-changed",
          status: { state: "stopped", detail: "Exited" },
          actingThreadId: null,
        });

        await removePreview(harness.deps, preview.id);
        expect(previewEvents).toHaveLength(3);
        expect(previewEvents[2]).toMatchObject({
          preview: { id: preview.id },
          action: "removed",
          status: null,
          actingThreadId: null,
        });
        expect(responder.requests.length).toBeGreaterThanOrEqual(1);
      } finally {
        setPluginThreadEventEmitter(undefined);
      }
    });
  });
});
