import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import type { ThreadQueuedMessage, ThreadResponse } from "../contracts.ts";
import { jobViewSchema, type PromptInput } from "../contracts.ts";
import { QueueRouter } from "../engine.ts";
import plugin from "../server.ts";
import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  makeQueueEntry,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";

const text = (value: string): PromptInput => ({ type: "text", text: value, mentions: [] });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve: (() => void) | null = null;
  let reject: ((cause: Error) => void) | null = null;

  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve: () => resolve?.(),
    reject: (cause: Error) => reject?.(cause),
  };
}

function createHarness() {
  const threads = new Map<string, ThreadResponse>([
    [
      "thr_source",
      makeThreadResponse({
        id: "thr_source",
        status: "active",
        environmentId: "env_shared",
      }),
    ],
  ]);

  const queues = new Map<string, ThreadQueuedMessage[]>([
    [
      "thr_source",
      [
        makeQueueEntry({
          id: "qm_1",
          threadId: "thr_source",
          content: [text("Primary queued task.")],
          updatedAt: 10,
          initiator: "user",
          payload: { kind: "inline" },
          sendAt: null,
          failureReason: null,
        }),
      ],
    ],
  ]);

  const metadata = new Map<string, { role: string; jobId: string }>();
  let beforeEventsList: (() => Promise<void> | void) | null = null;
  let beforeOutput: (() => Promise<void> | void) | null = null;
  let beforeQueuedList: ((threadId: string) => Promise<void> | void) | null = null;
  let beforeUpdate: ((queuedMessageId: string) => Promise<void> | void) | null = null;
  let beforeSend: (() => Promise<void> | void) | null = null;
  let beforeStop: (() => Promise<void> | void) | null = null;
  let turnId = "turn_1";

  const host = createFakePluginHost({
    pluginId: "smart-queues",
    settings: {
      enabled: true,
      debounceMs: 30,
      routerProvider: "claude-code",
      routerModel: "claude-haiku-5-5",
    },
    sdk: {
      threads: {
        get: async ({ threadId }) => threads.get(threadId)!,
        list: async () => [],
        getPluginMetadata: async ({ threadId }) => metadata.get(threadId) ?? {},
        defaultExecutionOptions: async () => ({
          providerId: "codex",
          model: "gpt-6.1-sol",
          reasoningLevel: "max",
          permissionMode: "accept-edits",
          serviceTier: "default",
        }),
        output: async () => {
          await beforeOutput?.();

          return { output: "Working." };
        },
        stop: async ({ threadId }) => {
          await beforeStop?.();
          const thread = threads.get(threadId);

          if (thread) thread.status = "idle";

          return { ok: true };
        },
        events: {
          list: async ({ threadId }) => {
            await beforeEventsList?.();

            return [
              {
                id: turnId,
                threadId,
                type: "client/turn/requested",
                scope: "thread",
                seq: 1,
                createdAt: 1,
                data: {
                  input: [text("Standing constraint.")],
                  initiator: "user",
                  target: { kind: "follow-up" },
                },
              },
            ];
          },
        },
        queuedMessages: {
          list: async ({ threadId }) => {
            await beforeQueuedList?.(threadId);

            return queues.get(threadId) ?? [];
          },
          update: async ({ threadId, queuedMessageId, expectedUpdatedAt, input }) => {
            await beforeUpdate?.(queuedMessageId);
            const rows = queues.get(threadId)!;
            const index = rows.findIndex((row) => row.id === queuedMessageId);
            assert.equal(rows[index]!.updatedAt, expectedUpdatedAt);
            rows[index] = { ...rows[index]!, content: input, updatedAt: expectedUpdatedAt + 1 };

            return rows[index]!;
          },
          delete: async ({ threadId, queuedMessageId }) => {
            const rows = queues.get(threadId) ?? [];

            queues.set(
              threadId,
              rows.filter((row) => row.id !== queuedMessageId),
            );

            return { ok: true };
          },
          setGroupBoundary: async ({ groupBoundaryQueuedMessageId, threadId }) => {
            const rows = queues.get(threadId) ?? [];
            const boundary = rows.findIndex((row) => row.id === groupBoundaryQueuedMessageId);

            const updated = rows.map((row, index) => ({
              ...row,
              groupWithNext: index < boundary,
              updatedAt: row.groupWithNext === index < boundary ? row.updatedAt : row.updatedAt + 1,
            }));

            queues.set(threadId, updated);

            return updated;
          },
          reorder: async ({ threadId }) => queues.get(threadId) ?? [],
          send: async () => {
            await beforeSend?.();

            return { ok: true, delivery: "steered" };
          },
        },
        spawn: async (args) => {
          const id = `thr_child_${threads.size}`;
          const parent = threads.get(args.parentThreadId!)!;

          const child = makeThreadResponse({
            id,
            status: "pending",
            environmentId: parent.environmentId,
            parentThreadId: parent.id,
            lifecycleOwnerThreadId: args.lifecycleOwnerThreadId ?? null,
            originPluginId: args.originPluginId ?? null,
          });

          threads.set(id, child);
          metadata.set(
            id,
            z.object({ role: z.string(), jobId: z.string() }).parse(args.pluginMetadata),
          );
          queues.set(id, [
            makeQueueEntry({
              id: `qm_${id}`,
              threadId: id,
              content: args.input ?? [text(args.prompt ?? "")],
              updatedAt: 1,
              initiator: "user",
              origin: "plugin",
              originPluginId: args.originPluginId ?? null,
            }),
          ]);

          return child;
        },
      },
    },
  });

  return {
    host,
    threads,
    queues,
    metadata,
    setBeforeEventsList: (fn: (() => Promise<void> | void) | null) => {
      beforeEventsList = fn;
    },
    setBeforeOutput: (fn: (() => Promise<void> | void) | null) => {
      beforeOutput = fn;
    },
    setBeforeQueuedList: (fn: ((threadId: string) => Promise<void> | void) | null) => {
      beforeQueuedList = fn;
    },
    setBeforeUpdate: (fn: ((queuedMessageId: string) => Promise<void> | void) | null) => {
      beforeUpdate = fn;
    },
    setBeforeSend: (fn: (() => Promise<void> | void) | null) => {
      beforeSend = fn;
    },
    setBeforeStop: (fn: (() => Promise<void> | void) | null) => {
      beforeStop = fn;
    },
    setTurnId: (next: string) => {
      turnId = next;
    },
  };
}

async function getJobs(host: ReturnType<typeof createHarness>["host"]) {
  return z
    .object({ jobs: z.array(jobViewSchema) })
    .parse(await host.harness.behavior.callRpc("status", null)).jobs;
}

test("SM-014: concurrent decide() during assertFresh() rejects instead of double-applying", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    await h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    const routerId = (await getJobs(h.host))[0]!.routerThreadId!;
    const gate = deferred();
    let holdSnapshot = true;

    h.setBeforeEventsList(async () => {
      if (holdSnapshot) {
        holdSnapshot = false;
        await gate.promise;
      }
    });

    const first = h.host.harness.behavior.callAgentTool(
      "smart_queues_decide",
      { action: "queue", count: 1, reason: "First decision." },
      { threadId: routerId },
    );

    await setImmediate();

    await assert.rejects(
      h.host.harness.behavior.callAgentTool(
        "smart_queues_decide",
        { action: "new-chat", count: 1, reason: "Duplicate decision." },
        { threadId: routerId },
      ),
    );

    gate.resolve();
    await first;
    const job = (await getJobs(h.host))[0]!;
    assert.equal(job.state, "complete");
    assert.equal(job.action, "queue");
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-014: router settling while decide() awaits assertFresh() does not overwrite with timeout error", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    await h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    const routerId = (await getJobs(h.host))[0]!.routerThreadId!;
    const gate = deferred();

    h.setBeforeEventsList(async () => {
      await gate.promise;
    });

    const decision = h.host.harness.behavior.callAgentTool(
      "smart_queues_decide",
      { action: "queue", count: 1, reason: "Keep queued." },
      { threadId: routerId },
    );

    await setImmediate();
    await h.host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: h.threads.get(routerId)!,
      lastAssistantText: null,
    });

    const midJob = (await getJobs(h.host))[0]!;
    assert.notEqual(midJob.state, "error");
    assert.equal(midJob.error, null);

    gate.resolve();
    await decision;
    const job = (await getJobs(h.host))[0]!;
    assert.equal(job.state, "complete");
    assert.equal(job.error, null);
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-014: transfer() second assertFresh() failure preserves stale state instead of overwriting with error", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    let listCalls = 0;

    h.setBeforeQueuedList((threadId) => {
      if (threadId === "thr_child_1") {
        listCalls += 1;

        return;
      }

      if (threadId === "thr_source" && listCalls >= 1) {
        const rows = h.queues.get("thr_source")!;
        rows[0] = { ...rows[0]!, content: [text("Edited during transfer!")], updatedAt: 99 };
      }
    });

    await assert.rejects(
      h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source",
        action: "new-chat",
        count: 1,
      }),
    );

    const job = (await getJobs(h.host))[0]!;
    assert.equal(job.state, "stale");
    assert.match(job.error!, /No stale action was applied/);

    const gate = await h.host.harness.inspection.registrations.hooks["message.dispatch"]!(
      makeMessageDispatchHookContext({
        thread: h.threads.get(job.destinationThreadId!)!,
      }),
    );

    assert.equal(gate.action, "wait");
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-014: deadline timer is deterministically cleared on exit from classifying_waiting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = createHarness();

  try {
    await plugin(h.host.api);
    await h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    const routerId = (await getJobs(h.host))[0]!.routerThreadId!;

    await h.host.harness.behavior.callAgentTool(
      "smart_queues_decide",
      { action: "queue", count: 1, reason: "Keep queued." },
      { threadId: routerId },
    );

    t.mock.timers.tick(90_000);

    for (let i = 0; i < 6; i++) await setImmediate();
    const job = (await getJobs(h.host))[0]!;
    assert.equal(job.state, "complete");
    assert.equal(job.error, null);
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-014: settled destination verifies grants ownership before deleting environment grant", async () => {
  const h = createHarness();

  try {
    h.threads.set(
      "thr_source_2",
      makeThreadResponse({
        id: "thr_source_2",
        status: "active",
        environmentId: "env_shared",
      }),
    );
    h.queues.set("thr_source_2", [
      makeQueueEntry({
        id: "qm_2",
        threadId: "thr_source_2",
        content: [text("Second source task.")],
        updatedAt: 10,
        initiator: "user",
        payload: { kind: "inline" },
        sendAt: null,
        failureReason: null,
      }),
    ]);
    h.threads.set(
      "thr_source_3",
      makeThreadResponse({
        id: "thr_source_3",
        status: "active",
        environmentId: "env_shared",
      }),
    );
    h.queues.set("thr_source_3", [
      makeQueueEntry({
        id: "qm_3",
        threadId: "thr_source_3",
        content: [text("Third source task.")],
        updatedAt: 10,
        initiator: "user",
        payload: { kind: "inline" },
        sendAt: null,
        failureReason: null,
      }),
    ]);

    await plugin(h.host.api);
    h.setBeforeSend(() => {
      throw new Error("Skip notify steer");
    });

    const jobA = jobViewSchema.parse(
      await h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source",
        action: "new-chat",
        count: 1,
      }),
    );

    const jobB = jobViewSchema.parse(
      await h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source_2",
        action: "new-chat",
        count: 1,
      }),
    );

    const jobC = jobViewSchema.parse(
      await h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source_3",
        action: "new-chat",
        count: 1,
      }),
    );

    h.threads.get("thr_source")!.status = "idle";
    h.threads.get("thr_source_2")!.status = "idle";
    h.threads.get("thr_source_3")!.status = "idle";

    const destB = h.threads.get(jobB.destinationThreadId!)!;

    const gateB = await h.host.harness.inspection.registrations.hooks["message.dispatch"]!(
      makeMessageDispatchHookContext({ thread: destB }),
    );

    assert.equal(gateB.action, "proceed");

    await h.host.harness.behavior.emitThreadEvent("thread.idle", {
      thread: h.threads.get(jobA.destinationThreadId!)!,
      lastAssistantText: null,
    });

    const gateC = await h.host.harness.inspection.registrations.hooks["message.dispatch"]!(
      makeMessageDispatchHookContext({ thread: h.threads.get(jobC.destinationThreadId!)! }),
    );

    assert.equal(
      gateC.action,
      "wait",
      "Settling destination A must not delete destination B's environment grant",
    );
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-015: dirty queue marked during cached classification exit is automatically rescheduled", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    await h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    const routerId = (await getJobs(h.host))[0]!.routerThreadId!;
    await h.host.harness.behavior.callAgentTool(
      "smart_queues_decide",
      { action: "queue", count: 1, reason: "Wait." },
      { threadId: routerId },
    );
    assert.equal(h.host.harness.inspection.sdk.callsTo("threads.spawn").length, 1);

    const outputGate = deferred();
    let holdOutput = true;

    h.setBeforeOutput(async () => {
      if (holdOutput) {
        holdOutput = false;
        await outputGate.promise;
      }
    });

    const cachedCall = h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    await setImmediate();

    const newEntry = makeQueueEntry({
      id: "qm_new",
      threadId: "thr_source",
      content: [text("A brand new urgent task arrived during cache check.")],
      updatedAt: 50,
      initiator: "user",
      payload: { kind: "inline" },
      sendAt: null,
      failureReason: null,
    });

    h.queues.set("thr_source", [...h.queues.get("thr_source")!, newEntry]);
    await h.host.harness.behavior.emitThreadEvent("message.queued", { entry: newEntry });
    outputGate.resolve();
    await cachedCall;

    await pause(90);
    assert.equal(
      h.host.harness.inspection.sdk.callsTo("threads.spawn").length,
      2,
      "Dirty arrival during cache exit must reschedule classification",
    );
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-015: dirty queue marked during error classification exit is automatically rescheduled", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    const outputGate = deferred();
    let shouldFail = true;

    h.setBeforeOutput(async () => {
      if (shouldFail) {
        shouldFail = false;
        await outputGate.promise;
        throw new Error("Transient output failure");
      }
    });

    const failingCall = h.host.harness.behavior.callRpc("classify", { threadId: "thr_source" });
    await setImmediate();

    const newEntry = makeQueueEntry({
      id: "qm_new",
      threadId: "thr_source",
      content: [text("Follow-up task queued during transient error.")],
      updatedAt: 50,
      initiator: "user",
      payload: { kind: "inline" },
      sendAt: null,
      failureReason: null,
    });

    h.queues.set("thr_source", [...h.queues.get("thr_source")!, newEntry]);
    await h.host.harness.behavior.emitThreadEvent("message.queued", { entry: newEntry });
    outputGate.resolve();
    await assert.rejects(failingCall);

    await pause(90);
    assert.equal(
      h.host.harness.inspection.sdk.callsTo("threads.spawn").length,
      1,
      "Dirty arrival during error exit must reschedule classification",
    );
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-015: restore() holds the per-thread lock against concurrent restore() and route()", async () => {
  const h = createHarness();

  try {
    await plugin(h.host.api);
    h.queues.set("thr_source", [
      ...h.queues.get("thr_source")!,
      makeQueueEntry({
        id: "qm_2",
        threadId: "thr_source",
        content: [text("Second queued item.")],
        updatedAt: 11,
        initiator: "user",
        payload: { kind: "inline" },
        sendAt: null,
        failureReason: null,
      }),
    ]);

    let failSecond = true;

    h.setBeforeUpdate((queuedMessageId) => {
      if (failSecond && queuedMessageId === "qm_2") {
        failSecond = false;
        throw new Error("Conflict on second message");
      }
    });

    await assert.rejects(
      h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source",
        action: "new-chat",
        count: 2,
      }),
    );

    const jobId = (await getJobs(h.host))[0]!.id;
    const listGate = deferred();
    let holdOnce = true;

    h.setBeforeQueuedList(async (threadId) => {
      if (holdOnce && threadId === "thr_source") {
        holdOnce = false;
        await listGate.promise;
      }
    });

    const firstRestore = h.host.harness.behavior.callRpc("restore", { id: jobId });
    await setImmediate();

    await assert.rejects(h.host.harness.behavior.callRpc("restore", { id: jobId }));
    await assert.rejects(
      h.host.harness.behavior.callRpc("route", {
        threadId: "thr_source",
        action: "queue",
        count: 1,
      }),
    );

    listGate.resolve();
    const restored = jobViewSchema.parse(await firstRestore);
    assert.equal(restored.state, "restored");
  } finally {
    await h.host.harness.lifecycle.dispose();
  }
});

test("SM-016: pollTimer starts only after initialize() finishes and dispose() awaits notifySource", async () => {
  const h = createHarness();

  const router = new QueueRouter(h.host.api, {
    enabled: true,
    debounceMs: 30,
    routerProvider: "claude-code",
    routerModel: "claude-haiku-5-5",
  });

  try {
    await pause(1200);
    assert.equal(
      h.host.harness.inspection.sdk.callsTo("threads.queue.list").length,
      0,
      "pollTimer must not start before initialize() completes",
    );

    await router.initialize();
    await pause(1100);
    assert.ok(
      h.host.harness.inspection.sdk.callsTo("threads.queue.list").length >= 1,
      "pollTimer must run once initialized",
    );

    const sendEntered = deferred();
    const sendGate = deferred();
    let notifySettled = false;

    h.setBeforeSend(async () => {
      sendEntered.resolve();
      await sendGate.promise;
      notifySettled = true;
    });

    await router.route("thr_source", "new-chat", 1);
    await sendEntered.promise;
    const disposing = router.dispose();
    let disposedEarly = false;
    void disposing.then(() => {
      disposedEarly = true;
    });

    await pause(30);
    assert.equal(disposedEarly, false, "dispose() must await active notifySource");
    sendGate.resolve();
    await disposing;
    assert.equal(notifySettled, true);
  } finally {
    await router.dispose();
    await h.host.harness.lifecycle.dispose();
  }
});
