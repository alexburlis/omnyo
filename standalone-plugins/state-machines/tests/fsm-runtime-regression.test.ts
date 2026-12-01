import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { HostWorkerController, type HostWorkerContext } from "../host.js";
import { HomeQuestions } from "../src/home-questions.js";
import { ReceiptWriteQueue, SupervisorMachine } from "../src/host/supervisor-machine.js";
import { DispatcherLoop } from "../src/runtime/dispatcher-loop.js";
import {
  decodeInstanceRunState,
  encodeInstanceRunState,
  transitionInstanceRun,
} from "../src/runtime/instance-lifecycle.js";
import {
  decodeInvocation,
  encodeInvocation,
  isInvocationOwned,
  transitionInvocation,
  type InvocationPhase,
} from "../src/runtime/invocation-lifecycle.js";
import { publish, setup, signal } from "./runtime-fixtures.js";

type RequestInput = PluginApi["ui"]["requestInput"];

type InteractionResult = Awaited<ReturnType<RequestInput>>;

interface DeferredGate {
  resolve: (() => void) | null;
}

const fixtures: ReturnType<typeof setup>[] = [];

const stops: AbortController[] = [];

function createFixture() {
  const created = setup();
  fixtures.push(created);

  return created;
}

afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();

  for (const created of fixtures.splice(0)) created.database.close();
});

async function failCheck(f: ReturnType<typeof createFixture>, instanceId: string, reason: string) {
  signal(f.service, instanceId);
  await f.service.tick();
  const invocation = f.adapter.starts.at(-1);

  if (invocation === undefined) throw new Error("Missing invocation");

  f.adapter.settle(invocation, {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "failed", payload: { exitCode: 2, reason } },
  });
  f.advance();
  await f.service.tick();

  return invocation;
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index++) await Promise.resolve();
}

describe("runtime state machine failure modes", () => {
  test("SM-003: wake() fired during tick() triggers immediate next tick without 1000ms stall", async () => {
    const f = createFixture();
    const { instance } = await publish(f);

    const machine2 = f.service.createMachine({
      projectId: "project",
      name: "Second",
      requestId: "create-2",
    });

    const def2 = f.service.getDraft({ machineId: instance.machineId }).document;

    f.service.saveDraft({
      machineId: machine2.machineId,
      expectedRevision: 0,
      document: {
        ...def2,
        machineId: machine2.machineId,
        states: def2.states.map((state) =>
          state.kind === "command"
            ? { ...state, action: { ...state.action, environmentId: "environment-2" } }
            : state,
        ),
      },
      requestId: "save-2",
    });

    const version2 = f.service.publishVersion({
      machineId: machine2.machineId,
      expectedRevision: 1,
      requestId: "publish-2",
    });

    const instance2 = await f.service.startInstance({
      machineId: machine2.machineId,
      versionId: version2.versionId,
      environmentId: "environment-2",
      home: { kind: "none" },
      requestId: "start-2",
    });

    const gate: DeferredGate = { resolve: null };
    const originalStart = f.adapter.start.bind(f.adapter);

    f.adapter.start = async (invocation) => {
      if (f.adapter.starts.length === 0)
        await new Promise<void>((resolve) => {
          gate.resolve = resolve;
        });

      return originalStart(invocation);
    };

    const controller = new AbortController();
    stops.push(controller);

    signal(f.service, instance.instanceId, "ev-1");

    const runPromise = f.service.run(controller.signal);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gate.resolve).not.toBeNull();

    signal(f.service, instance2.instanceId, "ev-2");
    const wakeFiredAt = Date.now();

    gate.resolve?.();

    const deadline = Date.now() + 500;

    while (f.adapter.starts.length < 2 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));

    const elapsed = Date.now() - wakeFiredAt;

    controller.abort();
    await runPromise;

    expect(f.adapter.starts.length).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeLessThan(500);
  });

  test("SM-003: DispatcherLoop transitions cleanly across idle, ticking, and sleeping", async () => {
    const loop = new DispatcherLoop();
    expect(loop.current.kind).toBe("idle");

    const controller = new AbortController();
    let ticks = 0;
    const statesDuringTick: string[] = [];

    const runPromise = loop.run(
      controller.signal,
      async () => {
        ticks += 1;
        statesDuringTick.push(loop.current.kind);

        if (ticks === 1) loop.wake();

        if (ticks === 2) controller.abort();
      },
      5000,
    );

    await runPromise;

    expect(ticks).toBe(2);
    expect(statesDuringTick).toEqual(["ticking", "ticking"]);
    expect(loop.current.kind).toBe("idle");
  });

  test("SM-004: HomeQuestions cancels 250ms debounce timer on abort and frees lastErrors when gate resolves externally", async () => {
    const f = createFixture();
    const { instance } = await publish(f, undefined, { kind: "new", title: null });
    await failCheck(f, instance.instanceId, "boom");

    const requests: { answer: (result: InteractionResult) => void }[] = [];

    const ui: Pick<PluginApi["ui"], "requestInput"> = {
      requestInput: (_request, options) =>
        new Promise<InteractionResult>((resolve) => {
          requests.push({ answer: resolve });
          options?.signal?.addEventListener("abort", () =>
            resolve({ outcome: "cancelled", reason: "request-aborted" }),
          );
        }),
    };

    const originalResolve = f.service.resolveAttention.bind(f.service);
    let failOnce = true;

    f.service.resolveAttention = async (input) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Transient resolve error");
      }

      return originalResolve(input);
    };

    const stop = new AbortController();
    const questions = new HomeQuestions(ui, { warn: () => undefined }, f.service);
    const runPromise = questions.run(stop.signal);

    expect(requests).toHaveLength(1);
    expect(questions.trackedCount).toBe(1);

    requests[0]?.answer({
      outcome: "submitted",
      value: { decision: "resume-waiting", evidence: "ok" },
    });
    await flushMicrotasks();

    expect(questions.trackedCount).toBe(1);

    const [gate] = f.service.listAttention({ instanceId: instance.instanceId });

    if (gate === undefined) throw new Error("Missing gate");

    await originalResolve({
      instanceId: instance.instanceId,
      attentionId: gate.attentionId,
      entryId: gate.entryId,
      expectedRevision: gate.revision,
      decision: "resume-waiting",
      evidence: "Resolved in panel",
      requestId: "external-resolve",
    });

    questions.sync();
    expect(questions.trackedCount).toBe(0);

    stop.abort();
    await runPromise;
  });

  test("SM-005: SupervisorMachine enforces cancel-before-spawn, serialized 1-slot writes, and cleared finalKill", async () => {
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const writtenStatuses: string[] = [];

    const queue = new ReceiptWriteQueue(async (payload) => {
      activeWrites += 1;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      await new Promise((resolve) => setTimeout(resolve, 10));
      writtenStatuses.push(payload.status);
      activeWrites -= 1;
    });

    await Promise.all([
      queue.enqueue({
        status: "running",
        exitCode: null,
        detail: null,
        finishedAt: null,
        bytes: 0,
      }),
      queue.enqueue({
        status: "cancelled",
        exitCode: null,
        detail: "1",
        finishedAt: 1,
        bytes: 0,
      }),
      queue.enqueue({
        status: "timed-out",
        exitCode: null,
        detail: "2",
        finishedAt: 2,
        bytes: 0,
      }),
    ]);

    expect(maxConcurrentWrites).toBe(1);
    expect(writtenStatuses[0]).toBe("running");
    expect(writtenStatuses.at(-1)).toBe("timed-out");

    const preCancelWrites: string[] = [];

    const preCancelMachine = new SupervisorMachine({
      writeReceipt: async (payload) => {
        preCancelWrites.push(payload.status);
      },
      scheduleFinalKill: () => setTimeout(() => {}, 1000),
      cancelTimer: (timer) => clearTimeout(timer),
      sendGroupSigterm: () => {},
      getBytes: () => 0,
      now: () => 100,
    });

    await preCancelMachine.requestStop("cancelled", "Early cancel");
    expect(preCancelMachine.current.kind).toBe("cancelled-before-spawn");
    expect(await preCancelMachine.writeInitial()).toBe(false);
    const fakeTimer = setTimeout(() => {}, 1000);
    const fakeChild = { exitCode: null };
    expect(preCancelMachine.markRunning(fakeChild, fakeTimer)).toBe(false);
    expect(preCancelWrites).toEqual(["cancelled"]);

    let finalKillFired = false;
    let sigtermSent = false;
    const clearedTimers: ReturnType<typeof setTimeout>[] = [];

    const runMachine = new SupervisorMachine({
      writeReceipt: async () => {},
      scheduleFinalKill: () =>
        setTimeout(() => {
          finalKillFired = true;
        }, 30),
      cancelTimer: (timer) => {
        clearedTimers.push(timer);
        clearTimeout(timer);
      },
      sendGroupSigterm: () => {
        sigtermSent = true;
      },
      getBytes: () => 42,
      now: () => 200,
    });

    const deadlineTimer = setTimeout(() => {}, 5000);
    expect(runMachine.markRunning(fakeChild, deadlineTimer)).toBe(true);
    await runMachine.requestStop("cancelled", "User stop");
    expect(runMachine.current.kind).toBe("stopping");
    expect(sigtermSent).toBe(true);
    expect(await runMachine.handleClose(0)).toBe(true);
    expect(runMachine.current.kind).toBe("exited");
    expect(clearedTimers.length).toBeGreaterThanOrEqual(2);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(finalKillFired).toBe(false);
  });

  test("SM-017: HostWorkerController keeps worker retained across overlapping submits until all settle and idle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sm-host-lifecycle-"));
    let retainCalls = 0;
    let disposeCalls = 0;
    let activeCount = 0;

    try {
      const controller = new HostWorkerController((_ctx, _onIdle) => ({
        get activeCount() {
          return activeCount;
        },
        dispose: async () => {},
      }));

      const abort = new AbortController();

      const fakeContext: HostWorkerContext = {
        lifecycle: { signal: abort.signal },
        experimental_paths: { dataDir: dir, tempDir: dir },
        experimental_retainWorker: () => {
          retainCalls += 1;

          return {
            dispose: async () => {
              disposeCalls += 1;
            },
          };
        },
      };

      expect(controller.current.kind).toBe("uninitialized");

      controller.beginSubmit(fakeContext);
      controller.beginSubmit(fakeContext);
      expect(retainCalls).toBe(1);
      expect(controller.current.kind).toBe("retained");

      controller.endSubmit();
      expect(disposeCalls).toBe(0);
      expect(controller.current.kind).toBe("retained");

      activeCount = 1;
      controller.endSubmit();
      expect(disposeCalls).toBe(0);
      expect(controller.current.kind).toBe("retained");

      activeCount = 0;
      controller.onIdle();
      expect(disposeCalls).toBe(1);
      expect(controller.current.kind).toBe("idle");

      await controller.dispose();
      expect(controller.current.kind).toBe("disposed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("SM-006: invocation retry clears stale dispatchedAt, deadlineAt, quiescentAt and authority", async () => {
    const f = createFixture();

    const { instance } = await publish(f, (definition) => ({
      ...definition,
      states: definition.states.map((state) =>
        state.kind === "command"
          ? {
              ...state,
              maxAttempts: 3,
              action: { ...state.action, retrySafety: "adapter-verified" },
            }
          : state,
      ),
    }));

    signal(f.service, instance.instanceId);
    await f.service.tick();
    const first = f.adapter.starts[0];

    if (first === undefined) throw new Error("First attempt did not start");

    f.adapter.settle(first, {
      status: "quiescent",
      confirmedLive: false,
      retrySafe: true,
      result: { type: "failed", payload: {} },
    });
    f.advance(1000);
    await f.service.tick();

    const retrying = f.service.inspectInstance({ instanceId: instance.instanceId });

    expect(retrying.phase).toBe("retry-wait");
    expect(retrying.steps[0]?.dispatchedAt).toBeNull();
    expect(retrying.steps[0]?.deadlineAt).toBeNull();
    expect(retrying.standingAuthority).toEqual([]);

    const phases: InvocationPhase[] = [
      { kind: "queued", admissionReason: null, dueAt: 1 },
      { kind: "retry-wait", nextRetryAt: 2, dueAt: 2 },
      {
        kind: "dispatching",
        dispatchedAt: 1,
        deadlineAt: 2,
        dueAt: 3,
        authority: null,
        threadId: null,
        confirmedLive: false,
        retrySafe: false,
      },
      {
        kind: "running",
        dispatchedAt: 1,
        deadlineAt: 2,
        dueAt: 3,
        authority: null,
        threadId: "t1",
        confirmedLive: true,
        retrySafe: false,
      },
      {
        kind: "result-ready",
        dispatchedAt: 1,
        deadlineAt: 2,
        dueAt: 3,
        authority: null,
        threadId: "t1",
        confirmedLive: true,
        retrySafe: false,
        candidate: { type: "result", outcome: "done", payload: {} },
        receivedAt: 2,
      },
      {
        kind: "cancelling",
        dispatchedAt: 1,
        deadlineAt: 2,
        dueAt: 3,
        authority: null,
        threadId: "t1",
        confirmedLive: true,
        retrySafe: false,
        cancelReason: "stop",
        candidate: null,
        receivedAt: null,
      },
      {
        kind: "uncertain",
        dispatchedAt: 1,
        deadlineAt: 2,
        dueAt: 3,
        authority: null,
        threadId: "t1",
        confirmedLive: false,
        retrySafe: false,
        cancelReason: null,
        candidate: null,
        receivedAt: null,
        unknownAcknowledged: true,
      },
      {
        kind: "terminal",
        status: "succeeded",
        dispatchedAt: 1,
        deadlineAt: 2,
        quiescentAt: 3,
        dueAt: 3,
        authority: null,
        threadId: "t1",
        cancelReason: null,
        candidate: null,
        receivedAt: null,
        retrySafe: false,
        unknownAcknowledged: false,
        retired: false,
      },
    ];

    expect(phases.map(isInvocationOwned)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      false,
    ]);

    const baseModel = {
      instanceId: "ins_1",
      entryId: "ent_1",
      invocationId: "inv_1",
      attemptId: "try_1",
      generation: 1,
      specHash: "a".repeat(64),
      projectId: "proj",
      environmentId: "env",
      state: first.state,
      context: {},
      attempt: 1,
      maxAttempts: 3,
      retainedBytes: 0,
      homeThreadId: null,
    };

    for (const phase of phases) {
      const encoded = encodeInvocation({ ...baseModel, phase });
      expect(decodeInvocation(encoded).phase).toEqual(phase);
    }

    const cancelling = transitionInvocation(
      { ...baseModel, phase: phases[5]! },
      {
        kind: "submit-result",
        candidate: { type: "result", outcome: "done", payload: {} },
        receivedAt: 10,
        dueAt: 10,
      },
    );

    expect(cancelling.phase.kind).toBe("cancelling");
  });

  test("SM-007: InstanceRunState enforces valid transitions and pauseAfterStep clearing", () => {
    const paused = transitionInstanceRun(
      { kind: "running", phase: "executing", pauseAfterStep: true },
      { kind: "complete-pause-after-step" },
    );

    expect(paused).toEqual({ kind: "paused", phase: "executing" });
    expect(encodeInstanceRunState(paused)).toEqual({
      lifecycle: "paused",
      phase: "executing",
      pauseAfterStep: false,
    });

    const stopped = transitionInstanceRun(
      { kind: "stopping", phase: "executing" },
      { kind: "mark-unknown" },
    );

    expect(stopped).toEqual({ kind: "stopped", outcome: "uncertain" });
    expect(decodeInstanceRunState(encodeInstanceRunState(stopped))).toEqual(stopped);
    expect(() => transitionInstanceRun({ kind: "completed" }, { kind: "resume" })).toThrow(
      "Invalid instance transition",
    );
  });
});
