import { getLatestThreadSequence } from "@omnyo/db";
import { emitPluginThreadEvents } from "../../../src/services/plugins/plugin-thread-events.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { threadScope, turnScope } from "@omnyo/domain";
import {
  groupHostDaemonEvents,
  type HostDaemonEventEnvelope,
} from "@omnyo/host-daemon-contract";
import { internalAuthHeaders } from "../../helpers/commands.js";
import { applyLoggedThreadLifecycleEvent } from "../../../src/services/threads/lifecycle-outcome.js";
import { beginProjectDeletion } from "../../../src/services/projects/project-deletion.js";
import { createThreadRecord } from "../../../src/services/threads/thread-create-helpers.js";
import { archiveThreadAndReleaseChildren } from "../../../src/services/threads/thread-ownership.js";
import type { ThreadCreateServiceRequest } from "../../../src/services/threads/thread-create-request.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedTurnStarted,
  seedThread,
} from "../../helpers/seed.js";
import { createUserQuestionPayload } from "../../helpers/pending-interactions.js";
import { setMaintenanceFrozen } from "../../../src/services/server-move/freeze-state.js";
import {
  createTestAppHarness,
  testLogger,
  type TestAppHarness,
} from "../../helpers/test-app.js";

interface RecordedThreadPayload {
  thread: {
    deletedAt?: number | null;
    id: string;
    projectId?: string;
    status: string;
    visibility?: "hidden" | "visible";
  };
  lastAssistantText?: string | null;
  error?: string | null;
}

interface RecordedInteractionPayload extends RecordedThreadPayload {
  interaction: {
    id: string;
    payload: { kind: string };
    status: string;
    threadId: string;
  };
}

const globals = globalThis as Record<string, unknown>;

async function setUpPluginHarness(serverSource: string): Promise<{
  harness: TestAppHarness;
  cleanup(): Promise<void>;
}> {
  const harness = await createTestAppHarness();
  const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-events-"));
  const rootDir = join(workDir, "omnyo-plugin-observer");
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "omnyo-plugin-observer",
      version: "0.1.0",
      omnyo: {
        name: "Observer fixture",
        description: "Thread events plugin fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), serverSource);
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.status).toBe("running");

  return {
    harness,
    async cleanup() {
      await harness.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await harness.cleanup();
    },
  };
}

function lifecycleDeps(harness: TestAppHarness) {
  return {
    db: harness.db,
    hub: harness.hub,
    logger: testLogger,
    providerRegistry: harness.deps.providerRegistry,
  };
}

interface RecordedCompaction {
  thread: { id: string; status: string };
  sequence: number;
}

async function postDaemonEvents(
  harness: TestAppHarness,
  sessionId: string,
  events: HostDaemonEventEnvelope[],
): Promise<void> {
  const response = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(events),
    }),
  });

  expect(response.status).toBe(200);
}

function compactedEnvelope(threadId: string): HostDaemonEventEnvelope {
  return {
    threadId,
    event: {
      type: "thread/compacted",
      threadId,
      providerThreadId: "provider-compaction",
      scope: turnScope("turn-compaction"),
    },
  };
}

function contextClearedEnvelope(threadId: string): HostDaemonEventEnvelope {
  return {
    threadId,
    event: {
      type: "thread/context/cleared",
      threadId,
      providerThreadId: "provider-compaction",
      scope: turnScope("turn-compaction"),
    },
  };
}

function diffEnvelope(threadId: string): HostDaemonEventEnvelope {
  return {
    threadId,
    event: {
      type: "turn/diff/updated",
      threadId,
      providerThreadId: "provider-compaction",
      scope: turnScope("turn-compaction"),
      diff: "skipped snapshot",
    },
  };
}

describe("plugin thread lifecycle events", () => {
  it("delivers thread.active once when run.started enters active", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__activeEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.active", (payload: any) => {
          (globalThis as any).__activeEvents.push(payload);
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "starting" },
      });

      const started = applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.started" },
      });

      expect(started.applied).toBe(true);

      const duplicate = applyLoggedThreadLifecycleEvent(
        lifecycleDeps(harness),
        {
          threadId: thread.id,
          event: { type: "run.started" },
        },
      );

      expect(duplicate.applied).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("active");
    } finally {
      delete globals.__activeEvents;
      await cleanup();
    }
  });

  it("delivers thread.idle with the public DTO and lastAssistantText", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__idleEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__idleEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        sequence: 1,
        type: "item/completed",
        data: {
          item: { type: "agentMessage", id: "assistant-1", text: "All done." },
        },
      });

      const outcome = applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.succeeded" },
      });

      expect(outcome.applied).toBe(true);
      expect(
        applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
          threadId: thread.id,
          event: { type: "run.succeeded" },
        }).applied,
      ).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("idle");
      expect(recorded[0]?.lastAssistantText).toBe("All done.");

      const entry = harness.pluginService
        .list()
        .find((plugin) => plugin.id === "observer");

      expect(entry?.handlerStats.count).toBe(1);
      expect(entry?.handlerStats.errorCount).toBe(0);
    } finally {
      delete globals.__idleEvents;
      await cleanup();
    }
  });

  it("delivers thread.failed with the latest system/error message", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "provider exploded" },
      });

      const outcome = applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.failed" },
      });

      expect(outcome.applied).toBe(true);
      expect(
        applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
          threadId: thread.id,
          event: { type: "run.failed" },
        }).applied,
      ).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("error");
      expect(recorded[0]?.error).toBe("provider exploded");
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("delivers thread.failed with the failed turn's provider/error", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const providerThreadId = "pi-session";
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "earlier turn" },
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId,
        sequenceStart: 2,
        threadId: thread.id,
      });

      const rateLimitDetail =
        '429: {"code":"1302","message":"Rate limit reached for requests"}';

      for (const [sequence, willRetry] of [
        [4, true],
        [5, true],
        [6, undefined],
      ] as const) {
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          scope: threadScope(),
          sequence,
          type: "provider/error",
          data: {
            providerThreadId,
            message: "Provider error",
            detail: willRetry === undefined ? rateLimitDetail : "retrying 429",
            ...(willRetry === undefined ? {} : { willRetry }),
            errorInfo: {
              category: "rate-limit",
              providerCode: null,
              httpStatusCode: 429,
            },
          },
        });
      }

      expect(
        applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
          threadId: thread.id,
          event: { type: "run.failed" },
        }).applied,
      ).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.error).toBe(rateLimitDetail);
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("does not report an earlier turn's error for a failure without one", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "earlier turn" },
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-session",
        sequenceStart: 2,
        threadId: thread.id,
      });

      expect(
        applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
          threadId: thread.id,
          event: { type: "run.failed" },
        }).applied,
      ).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.error).toBeNull();
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("delivers interaction.pending after the interaction is committed", async () => {
    const recorded: RecordedInteractionPayload[] = [];
    globals.__pendingInteractionEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("interaction.pending", (payload: any) => {
          (globalThis as any).__pendingInteractionEvents.push(payload);
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        turnId: "turn-pending-event",
        providerThreadId: "provider-thread-pending-event",
      });

      const result =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: thread.id,
            turnId: "turn-pending-event",
            providerId: "codex",
            providerThreadId: "provider-thread-pending-event",
            providerRequestId: "request-pending-event",
            payload: createUserQuestionPayload({
              prompt: "Deploy to production?",
            }),
          },
        });

      expect(result.outcome).toBe("created");
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread).toMatchObject({
        id: thread.id,
        status: "active",
      });

      if (result.outcome === "rejected") {
        throw new Error(result.reason);
      }

      expect(recorded[0]?.interaction).toEqual(result.interaction);
    } finally {
      delete globals.__pendingInteractionEvents;
      await cleanup();
    }
  });

  it("delivers thread.created from the thread creation seam", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__createdEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.created", (payload: any) => {
          (globalThis as any).__createdEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, project } = seedThreadFixture(harness);

      const request: ThreadCreateServiceRequest = {
        environment: { type: "reuse", environmentId: environment.id },
        machinePinned: true,
        input: [],
        origin: null,
        pluginMetadata: null,
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
        titleFallback: "Plugin event test thread",
        visibility: "visible",
      };

      const thread = createThreadRecord(
        { db: harness.db, hub: harness.hub },
        { environmentId: environment.id, request },
      );

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);

      expect(recorded[0]?.thread.status).toBe("pending");
    } finally {
      delete globals.__createdEvents;
      await cleanup();
    }
  });

  it("broadcasts hidden lifecycle events like visible lifecycle events", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__hiddenCreatedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.created", (payload: any) => {
          (globalThis as any).__hiddenCreatedEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, project } = seedThreadFixture(harness);

      const createHidden = (originPluginId: string) =>
        createThreadRecord(
          { db: harness.db, hub: harness.hub },
          {
            environmentId: environment.id,
            request: {
              environment: { type: "reuse", environmentId: environment.id },
              machinePinned: true,
              input: [],
              origin: "plugin",
              originPluginId,
              pluginMetadata: null,
              projectId: project.id,
              providerId: "codex",
              startedOnBehalfOf: null,
              titleFallback: "Hidden plugin worker",
              visibility: "hidden",
            },
          },
        );

      createHidden("other-plugin");
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.visibility).toBe("hidden");

      const owned = createHidden("observer");
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded[1]?.thread).toMatchObject({
        id: owned.id,
        visibility: "hidden",
      });
    } finally {
      delete globals.__hiddenCreatedEvents;
      await cleanup();
    }
  });

  it("delivers thread.deleted when thread creation rolls back after insert", async () => {
    const deleted: RecordedThreadPayload[] = [];
    globals.__rollbackDeletedEvents = deleted;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.deleted", (payload: any) => {
          (globalThis as any).__rollbackDeletedEvents.push(payload);
        });
      }
    `);

    try {
      const { environment, project } = seedThreadFixture(harness);

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          providerId: "codex",
          origin: "app",
          title: "Rollback event test",
          input: [{ type: "text", text: "hello", mentions: [] }],
          model: "gpt-5",
          reasoningLevel: "ultracode",
          environment: { type: "reuse", environmentId: environment.id },
        }),
      });

      expect(response.status).toBe(400);
      await vi.waitFor(() => expect(deleted).toHaveLength(1));
      expect(deleted[0]?.thread.id).toEqual(expect.stringMatching(/^thr_/));
      expect(deleted[0]?.thread.projectId).toBe(project.id);
      expect(deleted[0]?.thread.deletedAt).toEqual(expect.any(Number));
    } finally {
      delete globals.__rollbackDeletedEvents;
      await cleanup();
    }
  });

  it("delivers one delete event per live dependent from route-driven deletion", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__deletedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.deleted", (payload: any) => {
          (globalThis as any).__deletedEvents.push(payload);
        });
      }
    `);

    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const alreadyDeleted = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });

      const liveChild = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });

      const childResponse = await harness.app.request(
        `/api/v1/threads/${alreadyDeleted.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );

      expect(childResponse.status).toBe(200);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true }),
        },
      );

      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(3));
      expect(recorded.map(({ thread }) => thread.id).sort()).toEqual(
        [thread.id, alreadyDeleted.id, liveChild.id].sort(),
      );

      for (const event of recorded) {
        expect(event.thread.projectId).toBe(project.id);
        expect(event.thread.deletedAt).toEqual(expect.any(Number));
      }
    } finally {
      delete globals.__deletedEvents;
      await cleanup();
    }
  });

  it("delivers one archive and unarchive event per transitioned thread", async () => {
    const recorded: Array<{ kind: string; threadId: string }> = [];
    const recordedProjectIds: string[] = [];
    globals.__cascadeEvents = recorded;
    globals.__cascadeProjectIds = recordedProjectIds;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        for (const kind of ["thread.archived", "thread.unarchived"]) {
          api.events.on(kind, ({ thread }: any) => {
            (globalThis as any).__cascadeEvents.push({ kind, threadId: thread.id });
            (globalThis as any).__cascadeProjectIds.push(thread.projectId);
          });
        }
      }
    `);

    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });

      const archived = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-all`,
        { method: "POST" },
      );

      expect(archived.status).toBe(200);

      const repeatedArchive = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-all`,
        { method: "POST" },
      );

      expect(repeatedArchive.status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded).toEqual(
        expect.arrayContaining([
          { kind: "thread.archived", threadId: thread.id },
          { kind: "thread.archived", threadId: child.id },
        ]),
      );

      for (const threadId of [thread.id, child.id]) {
        const response = await harness.app.request(
          `/api/v1/threads/${threadId}/unarchive`,
          { method: "POST" },
        );

        expect(response.status).toBe(200);

        const repeated = await harness.app.request(
          `/api/v1/threads/${threadId}/unarchive`,
          { method: "POST" },
        );

        expect(repeated.status).toBe(200);
      }

      await vi.waitFor(() => expect(recorded).toHaveLength(4));
      expect(recorded.slice(2)).toEqual([
        { kind: "thread.unarchived", threadId: thread.id },
        { kind: "thread.unarchived", threadId: child.id },
      ]);
      expect(new Set(recordedProjectIds)).toEqual(new Set([project.id]));
    } finally {
      delete globals.__cascadeEvents;
      delete globals.__cascadeProjectIds;
      await cleanup();
    }
  });

  it("delivers a parent change for a moved thread and each child released by an archive", async () => {
    const recorded: Array<{
      threadId: string;
      parentThreadId: string | null;
      previousParentThreadId: string | null;
    }> = [];

    globals.__parentChangedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }: any) => {
          (globalThis as any).__parentChangedEvents.push({
            threadId: thread.id,
            parentThreadId: thread.parentThreadId,
            previousParentThreadId,
          });
        });
      }
    `);

    try {
      const { project, thread: parent } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const child = seedThread(harness.deps, { projectId: project.id });

      const sibling = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: parent.id,
      });

      const move = (body: unknown) =>
        harness.app.request(`/api/v1/threads/${child.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      expect((await move({ parentThreadId: parent.id })).status).toBe(200);
      expect((await move({ parentThreadId: parent.id })).status).toBe(200);
      expect((await move({ title: "Renamed" })).status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      archiveThreadAndReleaseChildren(harness.deps, { threadId: parent.id });
      await vi.waitFor(() => expect(recorded).toHaveLength(3));
      expect(recorded[0]).toEqual({
        threadId: child.id,
        parentThreadId: parent.id,
        previousParentThreadId: null,
      });
      expect(recorded.slice(1)).toEqual(
        expect.arrayContaining(
          [child.id, sibling.id].map((threadId) => ({
            threadId,
            parentThreadId: null,
            previousParentThreadId: parent.id,
          })),
        ),
      );
    } finally {
      delete globals.__parentChangedEvents;
      await cleanup();
    }
  });

  it("delivers experimental_thread.compacted once per persisted compaction with its exact sequence", async () => {
    const recorded: RecordedCompaction[] = [];
    globals.__compactedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("experimental_thread.compacted", (payload: any) => {
          (globalThis as any).__compactedEvents.push(payload);
        });
      }
    `);

    try {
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
        status: "active",
      });

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-compaction",
        sequence: 1,
      });

      await postDaemonEvents(harness, session.id, [
        contextClearedEnvelope(thread.id),
        diffEnvelope(thread.id),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(recorded).toEqual([]);

      await postDaemonEvents(harness, session.id, [
        compactedEnvelope(thread.id),
      ]);
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.sequence).toBe(
        getLatestThreadSequence(harness.db, { threadId: thread.id }),
      );

      await postDaemonEvents(harness, session.id, [
        diffEnvelope(thread.id),
        {
          threadId: thread.id,
          event: {
            type: "turn/started",
            threadId: thread.id,
            providerThreadId: "provider-compaction",
            scope: turnScope("turn-compaction"),
          },
        },
        compactedEnvelope(thread.id),
        contextClearedEnvelope(thread.id),
        compactedEnvelope(thread.id),
      ]);
      await vi.waitFor(() => expect(recorded).toHaveLength(3));
      const first = recorded[0]?.sequence ?? 0;
      expect(recorded.map((payload) => payload.sequence)).toEqual([
        first,
        first + 1,
        first + 3,
      ]);
      expect(first + 3).toBe(
        getLatestThreadSequence(harness.db, { threadId: thread.id }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(recorded).toHaveLength(3);
    } finally {
      delete globals.__compactedEvents;
      await cleanup();
    }
  });

  it("delivers one delete event per thread when deleting a project", async () => {
    const recorded: string[] = [];
    globals.__projectDeletedEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.deleted", ({ thread }: any) => {
          (globalThis as any).__projectDeletedEvents.push(thread.id);
        });
      }
    `);

    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });

      beginProjectDeletion(harness.deps, { projectId: project.id });
      beginProjectDeletion(harness.deps, { projectId: project.id });
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded.sort()).toEqual([thread.id, child.id].sort());
    } finally {
      delete globals.__projectDeletedEvents;
      await cleanup();
    }
  });

  it("isolates a throwing thread.deleted handler and still deletes", async () => {
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.deleted", () => {
          throw new Error("delete handler boom");
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );

      expect(response.status).toBe(200);
      await vi.waitFor(() => {
        const entry = harness.pluginService
          .list()
          .find((plugin) => plugin.id === "observer");

        expect(entry?.handlerStats.count).toBe(1);
        expect(entry?.handlerStats.errorCount).toBe(1);
        expect(entry?.status).toBe("running");
        expect(entry?.statusDetail).toContain("thread.deleted handler failed");
      });
    } finally {
      await cleanup();
    }
  });

  it("isolates a throwing handler, keeps the transition, and records metrics", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__survivorEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.idle", () => {
          throw new Error("handler boom");
        });
        api.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__survivorEvents.push(payload);
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const outcome = applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.succeeded" },
      });

      expect(outcome.applied).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.lastAssistantText).toBeNull();

      await vi.waitFor(() => {
        const entry = harness.pluginService
          .list()
          .find((plugin) => plugin.id === "observer");

        expect(entry?.handlerStats.count).toBe(2);
        expect(entry?.handlerStats.errorCount).toBe(1);
        expect(entry?.handlerStats.maxMs).toBeGreaterThanOrEqual(0);
        expect(entry?.status).toBe("running");
        expect(entry?.statusDetail).toContain("thread.idle handler failed");
      });

      const response = await harness.app.request("/api/v1/plugins");
      expect(response.status).toBe(200);

      const body = (await response.json()) as {
        plugins: Array<{ id: string; handlerStats: { count: number } }>;
      };

      expect(
        body.plugins.find((plugin) => plugin.id === "observer")?.handlerStats
          .count,
      ).toBe(2);
    } finally {
      delete globals.__survivorEvents;
      await cleanup();
    }
  });

  it("stops delivering to a disabled plugin", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__disabledEvents = recorded;

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__disabledEvents.push(payload);
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.succeeded" },
      });
      await vi.waitFor(() => expect(recorded).toHaveLength(1));

      await harness.pluginService.setEnabled("observer", false);
      applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.started" },
      });
      applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
        threadId: thread.id,
        event: { type: "run.succeeded" },
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(recorded).toHaveLength(1);
    } finally {
      delete globals.__disabledEvents;
      await cleanup();
    }
  });
});

it("coalesces thread appends and delivers current status without reading history", async () => {
  const recorded: Array<{
    thread: { id: string; status: string };
    sequence: number;
  }> = [];

  globals.__sequenceEvents = recorded;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", (payload) => {
        globalThis.__sequenceEvents.push(payload);
      });
    }
  `);

  try {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "starting" },
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (let i = 0; i < 20; i++) emitPluginThreadEvents(thread.id);
    await vi.advanceTimersByTimeAsync(999);
    expect(recorded).toHaveLength(0);
    applyLoggedThreadLifecycleEvent(lifecycleDeps(harness), {
      threadId: thread.id,
      event: { type: "run.started" },
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(recorded).toMatchObject([
      {
        thread: { id: thread.id, status: "active" },
        sequence: getLatestThreadSequence(harness.db, { threadId: thread.id }),
      },
    ]);
    emitPluginThreadEvents(thread.id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(recorded).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    delete globals.__sequenceEvents;
    await cleanup();
  }
});

it("filters known batches after initial catch-up while retaining legacy delivery", async () => {
  const filtered: Array<{ sequence: number }> = [];
  const legacy: Array<{ sequence: number }> = [];
  globals.__filteredBatches = filtered;
  globals.__legacyBatches = legacy;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", payload => {
        globalThis.__filteredBatches.push(payload);
      }, { experimental_eventTypes: ["item/backgroundTask/progress"] });
      api.events.on("experimental_thread.events", payload => {
        globalThis.__legacyBatches.push(payload);
      });
    }
  `);

  try {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "active" },
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const sequence of [1, 2]) {
      seedEvent(harness, {
        threadId: thread.id,
        sequence,
        providerThreadId: "filter-provider",
        type: "item/agentMessage/delta",
        scope: turnScope("filter-turn"),
        data: { itemId: "filter-message", delta: "text" },
      });
      await vi.advanceTimersByTimeAsync(1000);
    }

    expect(legacy).toHaveLength(2);
    expect(filtered).toHaveLength(1);
    seedEvent(harness, {
      threadId: thread.id,
      sequence: 3,
      providerThreadId: "filter-provider",
      type: "item/backgroundTask/progress",
      scope: threadScope(),
      data: {
        item: {
          type: "backgroundTask",
          id: "native-filter-agent",
          taskType: "local_agent",
          description: "Filter fixture",
          status: "pending",
          taskStatus: "running",
          skipTranscript: false,
        },
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(filtered).toHaveLength(2);
    expect(legacy).toHaveLength(3);
    expect(filtered[1]).toMatchObject({
      sequence: 3,
      experimental_eventTypes: ["item/backgroundTask/progress"],
      experimental_coveredSequence: { from: 3, to: 3 },
    });
  } finally {
    vi.useRealTimers();
    delete globals.__filteredBatches;
    delete globals.__legacyBatches;
    await cleanup();
  }
});

it("keeps flushed type coverage separate from a newer deferred snapshot", async () => {
  const recorded: Array<{
    sequence: number;
    experimental_eventTypes?: string[];
    experimental_coveredSequence?: { from: number; to: number };
  }> = [];

  globals.__flushedCoverage = recorded;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", payload => {
        globalThis.__flushedCoverage.push(payload);
      });
    }
  `);

  try {
    const { thread } = seedThreadFixture(harness);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setImmediate"],
    });

    const append = (sequence: number) =>
      seedEvent(harness, {
        threadId: thread.id,
        sequence,
        providerThreadId: "race-provider",
        type: "item/agentMessage/delta",
        scope: turnScope("race-turn"),
        data: { itemId: "race-message", delta: "text" },
      });

    append(1);
    vi.advanceTimersByTime(1000);
    append(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(recorded).toMatchObject([
      {
        sequence: 2,
        experimental_eventTypes: ["item/agentMessage/delta"],
        experimental_coveredSequence: { from: 1, to: 1 },
      },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded[1]).toMatchObject({
      sequence: 2,
      experimental_coveredSequence: { from: 2, to: 2 },
    });
  } finally {
    vi.useRealTimers();
    delete globals.__flushedCoverage;
    await cleanup();
  }
});

it("captures exact random append batches and treats gaps or unknown metadata conservatively", async () => {
  const recorded: Array<{
    experimental_eventTypes?: string[];
    experimental_coveredSequence?: { from: number; to: number };
  }> = [];

  globals.__randomCoverage = recorded;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", payload => {
        globalThis.__randomCoverage.push(payload);
      }, { experimental_eventTypes: ["thread/extensionState/updated"] });
    }
  `);

  try {
    const { thread } = seedThreadFixture(harness);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let state = 9719;
    let sequence = 0;

    for (let trial = 0; trial < 50; trial++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const count = 2 + (state % 5);
      const from = sequence + 1;
      const unknown = trial % 5 === 0;
      const gapped = trial % 5 === 1;
      const relevant = trial % 5 === 2;

      for (let index = 0; index < count; index++) {
        sequence += gapped && index === 1 ? 2 : 1;
        seedEvent(harness, {
          threadId: thread.id,
          sequence,
          providerThreadId: "random-provider",
          type: "item/agentMessage/delta",
          scope: turnScope("random-turn"),
          data: { itemId: "random-message", delta: "text" },
        });
      }

      if (relevant) {
        sequence += 1;
        seedEvent(harness, {
          threadId: thread.id,
          sequence,
          providerThreadId: "random-provider",
          type: "thread/extensionState/updated",
          scope: threadScope(),
          data: { kind: "fixture/coverage", payload: {} },
        });
      }

      if (unknown) emitPluginThreadEvents(thread.id);
      const previousCount = recorded.length;
      await vi.advanceTimersByTimeAsync(1000);
      const expectedDelivery = unknown || gapped || relevant;
      expect(recorded.length - previousCount).toBe(expectedDelivery ? 1 : 0);

      if (expectedDelivery) {
        const payload = recorded.at(-1);
        expect(payload?.experimental_coveredSequence).toEqual(
          unknown || gapped ? undefined : { from, to: sequence },
        );
        expect(payload?.experimental_eventTypes).toEqual(
          unknown || gapped
            ? undefined
            : relevant
              ? ["item/agentMessage/delta", "thread/extensionState/updated"]
              : ["item/agentMessage/delta"],
        );
      }
    }
  } finally {
    vi.useRealTimers();
    delete globals.__randomCoverage;
    await cleanup();
  }
});

it("catches up on ordinary output after maintenance refuses a relevant handler", async () => {
  const recorded: Array<{ sequence: number }> = [];
  globals.__refusedCoverage = recorded;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", payload => {
        globalThis.__refusedCoverage.push(payload);
      }, { experimental_eventTypes: ["item/backgroundTask/progress"] });
    }
  `);

  try {
    const { thread } = seedThreadFixture(harness);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const appendOutput = (sequence: number) =>
      seedEvent(harness, {
        threadId: thread.id,
        sequence,
        providerThreadId: "refused-provider",
        type: "item/agentMessage/delta",
        scope: turnScope("refused-turn"),
        data: { itemId: "refused-message", delta: "text" },
      });

    appendOutput(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded).toHaveLength(1);
    setMaintenanceFrozen(harness.db, true);
    seedEvent(harness, {
      threadId: thread.id,
      sequence: 2,
      providerThreadId: "refused-provider",
      type: "item/backgroundTask/progress",
      scope: threadScope(),
      data: {
        item: {
          type: "backgroundTask",
          id: "refused-native",
          taskType: "local_agent",
          description: "Refused fixture",
          status: "pending",
          taskStatus: "running",
          skipTranscript: false,
        },
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded).toHaveLength(1);
    setMaintenanceFrozen(harness.db, false);
    appendOutput(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded).toHaveLength(2);
    expect(recorded[1]).toMatchObject({ sequence: 3 });
  } finally {
    setMaintenanceFrozen(harness.db, false);
    vi.useRealTimers();
    delete globals.__refusedCoverage;
    await cleanup();
  }
});

it("ingests native stream batches through source coverage before filtering rich events", async () => {
  const recorded: Array<{
    sequence: number;
    experimental_eventTypes?: string[];
    experimental_coveredSequence?: { from: number; to: number };
  }> = [];

  globals.__nativeCoverage = recorded;

  const { harness, cleanup } = await setUpPluginHarness(`
    export default function plugin(api) {
      api.events.on("experimental_thread.events", payload => {
        globalThis.__nativeCoverage.push(payload);
      }, { experimental_eventTypes: ["item/backgroundTask/progress"] });
    }
  `);

  try {
    const { host, session, thread } = seedThreadFixture(harness, {
      thread: { status: "active" },
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const delta: HostDaemonEventEnvelope = {
      threadId: thread.id,
      event: {
        type: "item/agentMessage/delta",
        threadId: thread.id,
        providerThreadId: "native-provider",
        scope: turnScope("native-turn"),
        itemId: "native-message",
        delta: "stream output",
      },
    };

    const post = async (events: HostDaemonEventEnvelope[]) => {
      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness, { hostId: host.id }),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents(events),
        }),
      });

      expect(response.status).toBe(200);
    };

    await post([
      {
        threadId: thread.id,
        event: {
          type: "turn/started",
          threadId: thread.id,
          providerThreadId: "native-provider",
          scope: turnScope("native-turn"),
        },
      },
      delta,
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(recorded).toMatchObject([
      {
        sequence: 2,
        experimental_eventTypes: ["turn/started", "item/agentMessage/delta"],
        experimental_coveredSequence: { from: 1, to: 2 },
      },
    ]);
    await post([delta, delta]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(getLatestThreadSequence(harness.db, { threadId: thread.id })).toBe(
      4,
    );
    expect(recorded).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    delete globals.__nativeCoverage;
    await cleanup();
  }
});
