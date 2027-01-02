import { afterEach, describe, expect, test } from "vitest";
import { createStateMachineService } from "../src/service.js";
import { parseDraft } from "../src/definition/draft.js";
import { setup, publish, signal, agentGraph, startSentryMachine } from "./runtime-fixtures.js";

const fixtures: ReturnType<typeof setup>[] = [];

function fixture() {
  const result = setup();
  fixtures.push(result);

  return result;
}

function workerResult(
  invocation: ReturnType<typeof setup>["adapter"]["starts"][number],
  outcome: "done" | "needs-evidence" = "done",
) {
  return {
    instanceId: invocation.instanceId,
    entryId: invocation.entryId,
    invocationId: invocation.invocationId,
    attemptId: invocation.attemptId,
    generation: invocation.generation,
    result: { outcome, payload: {} },
  };
}

async function advanceTick(f: ReturnType<typeof setup>, ms?: number) {
  f.advance(ms);
  await f.service.tick();
}

async function startAgent(modify?: Parameters<typeof publish>[1]) {
  const f = fixture();

  const { instance } = await publish(f, (d) => (modify ? modify(agentGraph(d)) : agentGraph(d)));

  signal(f.service, instance.instanceId);
  await f.service.tick();

  const invocation = f.adapter.starts[0]!;

  return { f, instance, invocation };
}

function trackChanges(f: ReturnType<typeof setup>) {
  const changes: { kind: string; id: string; revision: number; inTransaction: boolean }[] = [];
  f.service = createStateMachineService({
    database: f.database,
    adapter: f.adapter,
    clock: f.time,
    onChange(change) {
      changes.push({ ...change, inTransaction: f.database.inTransaction });
    },
  });

  return changes;
}

afterEach(() => {
  for (const value of fixtures.splice(0)) value.database.close();
});

describe("idle dispatcher", () => {
  test("leaves waiting instances untouched until actual work arrives", async () => {
    const f = fixture();
    const { instance } = await publish(f);
    const { instanceId } = instance;
    const changes = f.database.prepare("SELECT total_changes() AS writes");
    const initial = changes.get();

    for (let i = 0; i < 60; i++) await advanceTick(f);
    expect(changes.get()).toEqual(initial);
    signal(f.service, instanceId);
    await advanceTick(f);
    expect(f.adapter.starts).toHaveLength(1);
    expect(changes.get()).not.toEqual(initial);
  });

  test("does not rewrite a paused run", async () => {
    const f = fixture();
    const { instance } = await publish(f);
    f.service.controlInstance({
      instanceId: instance.instanceId,
      expectedControlRevision: instance.controlRevision,
      operation: "pause",
      requestId: "pause",
    });
    const changes = f.database.prepare("SELECT total_changes() AS writes");
    const initial = changes.get();
    await advanceTick(f);
    expect(changes.get()).toEqual(initial);
  });

  test("keeps unchanged admission read-only and starts the queued step when free", async () => {
    const f = fixture();
    const { machine, version, instance } = await publish(f);

    const second = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "queued",
    });

    signal(f.service, instance.instanceId);
    signal(f.service, second.instanceId);
    await f.service.tick();
    expect(f.adapter.starts).toHaveLength(1);
    const changes = f.database.prepare("SELECT total_changes() AS writes");
    const initial = changes.get();
    await f.service.tick();
    expect(changes.get()).toEqual(initial);
    f.adapter.settle(f.adapter.starts[0]!);
    await advanceTick(f, 30_000);
    expect(f.adapter.starts).toHaveLength(2);
  });

  test("reaches waiting work beyond a full idle batch without changing timestamps", async () => {
    const f = fixture();
    const { instance } = await publish(f);

    const insert = f.database.prepare(`INSERT INTO sm_instances
      SELECT ?,machine_id,version_id,project_id,environment_id,lifecycle,updated_at,
      json_set(document,'$.instanceId',?) FROM sm_instances WHERE id=?`);

    for (let i = 0; i < 100; i++) {
      const id = "000-idle-" + i;
      insert.run(id, id, instance.instanceId);
    }

    signal(f.service, instance.instanceId);
    await f.service.tick();
    await f.service.tick();
    expect(f.adapter.starts).toHaveLength(1);
  });
});

describe("machine capacity", () => {
  const reason = "Release Mac is busy. Work will start automatically when capacity returns.";

  test("queued agents leave both slots free and stop without running or asking for input", async () => {
    const f = fixture();

    const { machine, version, instance } = await publish(f, agentGraph, {
      kind: "new",
      title: "Home",
    });

    const second = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "second",
    });

    f.adapter.agentAdmission = async () => reason;
    signal(f.service, instance.instanceId);
    signal(f.service, second.instanceId);
    await f.service.tick();
    const writes = f.database.prepare("SELECT total_changes() AS writes");
    const before = writes.get();
    await advanceTick(f, 32 * 60 * 60 * 1000);
    expect(writes.get()).toEqual(before);
    expect(f.adapter.starts).toEqual([]);
    expect(f.service.listAttention()).toEqual([]);
    expect(f.service.listHomeAttention()).toEqual([]);

    for (const run of [instance, second]) {
      const { instanceId } = run;
      expect(f.service.inspectInstance({ instanceId })).toMatchObject({
        phase: "queued",
        steps: [
          { status: "pending", admissionReason: reason, deadlineAt: null, dispatchedAt: null },
        ],
        unknownOutcomes: [],
      });
      expect(f.service.listStateHistory({ instanceId, stateId: "check" }).items[0]?.attempts).toBe(
        0,
      );
    }

    for (const environmentId of ["one", "two"]) {
      await startSentryMachine(f, {
        name: environmentId,
        requestSuffix: environmentId,
        environmentId,
      });
    }

    await f.service.tick();
    expect(f.adapter.starts.map((step) => step.environmentId).sort()).toEqual(["one", "two"]);

    for (const run of [instance, second]) {
      expect(
        f.service.controlInstance({
          instanceId: run.instanceId,
          expectedControlRevision: run.controlRevision,
          operation: "stop",
          requestId: "stop",
        }).lifecycle,
      ).toBe("stopped");
    }

    f.adapter.agentAdmission = async () => null;

    for (const step of f.adapter.starts) f.adapter.settle(step);
    await advanceTick(f);
    expect(f.adapter.starts.filter((step) => step.environmentId === "environment")).toEqual([]);
    expect(f.adapter.cancellations).toEqual([]);
  });

  test("a busy spawn refunds the attempt and repair reservation, then resumes once across restarts", async () => {
    const f = fixture();

    const { instance } = await publish(f, (definition) => {
      const graph = agentGraph(definition);

      return {
        ...graph,
        limits: { ...graph.limits, actionStartsPerFiveMinutes: 1, repairAttemptsPerSubject: 1 },
        transitions: [
          ...graph.transitions,
          {
            id: "tr_check_budget",
            from: "check",
            to: "needs-person",
            trigger: { kind: "budget-exhausted" },
            guard: null,
            contextPatch: [],
            priority: 9,
          },
        ],
      };
    });

    const { instanceId } = instance;
    let busy = false;
    const start = f.adapter.start.bind(f.adapter);
    f.adapter.agentAdmission = async () => (busy ? reason : null);
    f.adapter.start = async () => {
      busy = true;

      return { status: "machine-busy", reason };
    };

    signal(f.service, instanceId);
    await f.service.tick();
    const queued = f.service.inspectInstance({ instanceId });
    expect(queued).toMatchObject({
      phase: "queued",
      steps: [
        {
          admissionReason: reason,
          status: "pending",
          attempt: 1,
          nextRetryAt: null,
          deadlineAt: null,
        },
      ],
      budgets: [],
      unknownOutcomes: [],
    });
    expect(f.service.listStateHistory({ instanceId, stateId: "check" }).items[0]?.attempts).toBe(0);
    expect(f.service.listAttention({ instanceId })).toEqual([]);
    f.adapter.start = start;

    for (let i = 0; i < 2; i++) {
      trackChanges(f);
      await advanceTick(f, 31_000);
      expect(f.adapter.starts).toHaveLength(0);
    }

    busy = false;
    await advanceTick(f);
    const step = f.adapter.starts[0]!;
    expect(step).toMatchObject({
      attemptId: queued.steps[0]!.attemptId,
      attempt: 1,
      environmentId: "environment",
      deadlineAt: f.time() + 30_000,
    });
    expect(f.service.inspectInstance({ instanceId }).budgets).toMatchObject([{ used: 1 }]);
    f.service.submitResult(workerResult(step), {
      kind: "worker",
      threadId: `thread-${step.attemptId}`,
    });
    f.adapter.settle(step, { status: "quiescent", confirmedLive: false });
    await advanceTick(f);
    await advanceTick(f);
    expect(f.service.inspectInstance({ instanceId })).toMatchObject({
      stateId: instance.stateId,
      cyclesCompleted: 1,
    });
    expect(f.service.listStateHistory({ instanceId, stateId: "check" }).items[0]?.attempts).toBe(1);
    expect(f.adapter.starts).toHaveLength(1);
    expect(f.service.listAttention({ instanceId })).toEqual([]);
  });

  test("cancelling during a refused launch follows the cancellation route exactly once", async () => {
    const f = fixture();
    const { instance } = await publish(f, agentGraph);
    const { instanceId } = instance;
    let submissions = 0;
    f.adapter.start = async (step) => {
      submissions++;
      f.service.controlInstance({
        instanceId,
        entryId: step.entryId,
        invocationId: step.invocationId,
        expectedControlRevision: instance.controlRevision,
        operation: "cancel-step",
        requestId: "cancel",
      });

      return { status: "machine-busy", reason };
    };

    signal(f.service, instanceId);
    await f.service.tick();
    trackChanges(f);
    await advanceTick(f);
    await advanceTick(f);
    expect(submissions).toBe(1);
    expect(f.service.inspectInstance({ instanceId })).toMatchObject({
      stateId: "needs-person",
      unknownOutcomes: [],
    });
    expect(f.service.listAttention()).toMatchObject([{ cause: { outcome: "cancelled" } }]);
    expect(f.service.listStateHistory({ instanceId, stateId: "check" }).items[0]?.attempts).toBe(0);
  });

  test("stop during a refused spawn cannot resurrect the step", async () => {
    const f = fixture();
    const { instance } = await publish(f, agentGraph);
    const { instanceId } = instance;
    f.adapter.start = async () => {
      f.service.controlInstance({
        instanceId,
        expectedControlRevision: instance.controlRevision,
        operation: "stop",
        requestId: "stop",
      });

      return { status: "machine-busy", reason };
    };

    signal(f.service, instanceId);
    await f.service.tick();
    await advanceTick(f);
    expect(f.service.inspectInstance({ instanceId })).toMatchObject({
      lifecycle: "stopped",
      steps: [{ status: "cancelled" }],
      unknownOutcomes: [],
    });
    expect(f.service.listAttention({ instanceId })).toEqual([]);
  });
});

describe("durable execution boundary", () => {
  test("pins versions, deduplicates accepted input and dispatches only once after a committed transition", async () => {
    const f = fixture();
    const { instance, machine, version } = await publish(f);
    const receipt = signal(f.service, instance.instanceId);
    expect(signal(f.service, instance.instanceId)).toEqual(receipt);
    expect(f.adapter.starts).toHaveLength(0);
    await f.service.tick();
    expect(f.adapter.starts).toHaveLength(1);
    const active = f.service.inspectInstance({ instanceId: instance.instanceId });
    expect(active.versionId).toBe(version.versionId);
    expect(active.steps[0]?.status).toBe("running");
    expect(() => signal(f.service, instance.instanceId)).toThrow();
    const draft = f.service.getDraft({ machineId: machine.machineId });
    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: draft.revision,
      document: { ...parseDraft(draft.document), name: "Next version" },
      requestId: "save-again",
    });
    f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 2,
      requestId: "publish-again",
    });
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).versionId).toBe(
      version.versionId,
    );
    f.adapter.settle(f.adapter.starts[0]!);
    f.advance();
    await f.service.tick();
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
      instance.stateId,
    );
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).cyclesCompleted).toBe(1);
  });

  test("structured result is provisional until exact worker quiescence, including pause after step", async () => {
    const { f, instance, invocation } = await startAgent();
    const before = f.service.inspectInstance({ instanceId: instance.instanceId });
    f.service.controlInstance({
      instanceId: instance.instanceId,
      expectedControlRevision: before.controlRevision,
      operation: "pause-after-step",
      requestId: "drain",
    });

    const resultInput = workerResult(invocation);

    expect(() =>
      f.service.submitResult(resultInput, { kind: "worker", threadId: "other" }),
    ).toThrow();
    f.service.submitResult(resultInput, {
      kind: "worker",
      threadId: `thread-${invocation.attemptId}`,
    });
    expect(
      f.service.submitResult(resultInput, {
        kind: "worker",
        threadId: `thread-${invocation.attemptId}`,
      }).status,
    ).toBe("result-ready");
    f.advance();
    await f.service.tick();
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).entryId).toBe(
      invocation.entryId,
    );
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]?.status).toBe(
      "result-ready",
    );
    f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
    f.advance();
    await f.service.tick();
    const paused = f.service.inspectInstance({ instanceId: instance.instanceId });
    expect(paused.lifecycle).toBe("paused");
    expect(paused.stateId).toBe(instance.stateId);
    expect(f.adapter.starts).toHaveLength(1);
  });

  test("a timed-out live worker holds admission and cannot be marked stopped", async () => {
    const f = fixture();
    const { instance } = await publish(f);
    signal(f.service, instance.instanceId);
    await f.service.tick();
    const invocation = f.adapter.starts[0]!;
    f.advance(1_000_000);
    await f.service.tick();
    expect(f.adapter.cancellations).toContain(invocation.attemptId);
    let view = f.service.inspectInstance({ instanceId: instance.instanceId });
    expect(view.entryId).toBe(invocation.entryId);
    f.service.controlInstance({
      instanceId: instance.instanceId,
      expectedControlRevision: view.controlRevision,
      operation: "stop",
      requestId: "stop",
    });
    view = f.service.inspectInstance({ instanceId: instance.instanceId });
    expect(view.lifecycle).toBe("stopping");
    expect(() =>
      f.service.controlInstance({
        instanceId: instance.instanceId,
        expectedControlRevision: view.controlRevision,
        operation: "mark-unknown",
        requestId: "unknown",
        invocationId: invocation.invocationId,
        entryId: invocation.entryId,
        expectedRevision: view.revision,
        acknowledged: true,
        reason: "Cannot inspect",
        evidence: "Evidence",
      }),
    ).toThrow("confirmed running");
    f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
    f.advance();
    await f.service.tick();
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).lifecycle).toBe(
      "stopped",
    );
  });

  test("manual decision evidence and control CAS prevent stale mutation and do not create effect authority", async () => {
    const f = fixture();
    f.adapter.authorization = { allowed: false, reference: "", scope: "" };

    const { instance } = await publish(f, (definition) => ({
      ...definition,
      states: definition.states.map((state) =>
        state.kind === "command" ? { ...state, effect: "external-write" } : state,
      ),
    }));

    signal(f.service, instance.instanceId);
    await f.service.tick();
    expect(f.adapter.starts).toHaveLength(0);
    expect(f.service.listAttention({ instanceId: instance.instanceId })[0]?.kind).toBe(
      "authority-required",
    );
    const view = f.service.inspectInstance({ instanceId: instance.instanceId });

    const pause = {
      instanceId: instance.instanceId,
      expectedControlRevision: view.controlRevision,
      operation: "pause" as const,
      requestId: "pause",
    };

    const paused = f.service.controlInstance(pause);
    expect(f.service.controlInstance(pause)).toEqual(paused);
    expect(() => f.service.controlInstance({ ...pause, requestId: "stale" })).toThrow(
      "controls changed",
    );
    expect(f.adapter.starts).toHaveLength(0);
  });

  test("stopping an instance clears open authority-required attention items", async () => {
    const f = fixture();
    f.adapter.authorization = { allowed: false, reference: "", scope: "" };

    const { instance } = await publish(f, (definition) => ({
      ...definition,
      states: definition.states.map((state) =>
        state.kind === "command" ? { ...state, effect: "external-write" } : state,
      ),
    }));

    signal(f.service, instance.instanceId);
    await f.service.tick();
    expect(f.service.listAttention({ instanceId: instance.instanceId })).toMatchObject([
      { kind: "authority-required", title: "AUTHORITY_REQUIRED" },
    ]);

    const view = f.service.inspectInstance({ instanceId: instance.instanceId });

    const stopped = f.service.controlInstance({
      instanceId: instance.instanceId,
      expectedControlRevision: view.controlRevision,
      operation: "stop",
      requestId: "stop-authority",
    });

    expect(stopped.lifecycle).toBe("stopped");
    expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([]);
  });

  test("expired inputs, conflicting events and pending backpressure fail before acceptance", async () => {
    const f = fixture();
    const { instance } = await publish(f);
    const current = f.service.eventCatalog({ instanceId: instance.instanceId })[0]!;

    const input = {
      instanceId: instance.instanceId,
      entryId: instance.entryId,
      subscriptionId: current.subscriptionId,
      epoch: current.epoch,
      sourceId: "test",
      eventId: "same",
      subject: "fixture",
      type: current.eventType,
      payload: {},
    };

    f.service.signalInstance(input);
    expect(() => f.service.signalInstance({ ...input, payload: { changed: true } })).toThrow(
      "different content",
    );
    f.service.controlInstance({
      instanceId: instance.instanceId,
      expectedControlRevision: 0,
      operation: "pause",
      requestId: "pause",
    });

    for (let n = 1; n < 1000; n++) f.service.signalInstance({ ...input, eventId: String(n) });
    expect(() => f.service.signalInstance({ ...input, eventId: "overflow" })).toThrow(
      "queue is full",
    );
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).pendingResultCount).toBe(
      1000,
    );
  });
});

test("manual evidence records a choice and routes only its exact current visit", async () => {
  const f = fixture();
  const { instance } = await publish(f);
  signal(f.service, instance.instanceId);
  await f.service.tick();
  f.adapter.settle(f.adapter.starts[0]!, {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "failed", payload: {} },
  });
  await advanceTick(f);
  const view = f.service.inspectInstance({ instanceId: instance.instanceId });
  const attention = f.service.listAttention({ instanceId: instance.instanceId })[0]!;

  const decision = {
    instanceId: instance.instanceId,
    attentionId: attention.attentionId,
    entryId: view.entryId,
    expectedRevision: view.revision,
    decision: "resume-waiting",
    evidence: "",
    requestId: "decision",
  };

  await expect(f.service.resolveAttention(decision)).rejects.toThrow("evidence");
  await f.service.resolveAttention({
    ...decision,
    evidence: "Exact previous invocation is quiescent.",
  });
  await f.service.tick();
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
    instance.stateId,
  );

  const history = f.service.listStateHistory({
    instanceId: instance.instanceId,
    stateId: "check",
  });

  expect(history.items[0]).toMatchObject({ attempts: 1, exitTrigger: "failed" });
});

test("safe retry uses finite backoff and a fresh attempt after verified quiescence", async () => {
  const f = fixture();

  const { instance } = await publish(f, (d) => ({
    ...d,
    states: d.states.map((s) =>
      s.kind === "command"
        ? { ...s, maxAttempts: 3, action: { ...s.action, retrySafety: "adapter-verified" } }
        : s,
    ),
  }));

  signal(f.service, instance.instanceId);
  await f.service.tick();
  const first = f.adapter.starts[0]!;
  f.adapter.settle(first, {
    status: "quiescent",
    confirmedLive: false,
    retrySafe: true,
    result: { type: "failed", payload: {} },
  });
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).phase).toBe("retry-wait");
  expect(f.adapter.starts).toHaveLength(1);
  await advanceTick(f, 4999);
  expect(f.adapter.starts).toHaveLength(1);
  await advanceTick(f, 1);
  expect(f.adapter.starts).toHaveLength(2);
  expect(f.adapter.starts[1]?.attemptId).not.toBe(first.attemptId);
});

test("repair rounds share an exact source budget across state visits", async () => {
  const f = fixture();

  const { instance } = await publish(f, (d) => {
    const a = agentGraph(d);

    return {
      ...a,
      contextSchema: {
        type: "object",
        properties: { sourceSha: { type: "string" } },
        required: ["sourceSha"],
        additionalProperties: false,
      },
      initialContext: { sourceSha: "a".repeat(40) },
      transitions: [
        ...a.transitions,
        {
          id: "tr_repair_budget",
          from: "check",
          to: "needs-person",
          trigger: { kind: "budget-exhausted" },
          guard: null,
          contextPatch: [],
          priority: 9,
        },
      ],
    };
  });

  for (let n = 0; n < 2; n++) {
    signal(f.service, instance.instanceId, String(n));
    await f.service.tick();
    const invocation = f.adapter.starts.at(-1)!;
    f.service.submitResult(workerResult(invocation), {
      kind: "worker",
      threadId: `thread-${invocation.attemptId}`,
    });
    f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
    await advanceTick(f, 30001);
  }

  signal(f.service, instance.instanceId, "third");
  await f.service.tick();
  await f.service.tick();
  expect(f.adapter.starts).toHaveLength(2);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
    "needs-person",
  );
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).budgets[0]).toMatchObject({
    used: 2,
    limit: 2,
    subject: "a".repeat(40),
  });
});

test("event filters reject before acceptance and conflicting accepted IDs retain their original error", async () => {
  const f = fixture();

  const { instance } = await publish(f, (d) => ({
    ...d,
    states: d.states.map((s) =>
      s.kind === "wait"
        ? {
            ...s,
            triggers: s.triggers.map((t) =>
              t.kind === "event" ? { ...t, filter: { branch: "main" } } : t,
            ),
          }
        : s,
    ),
  }));

  const sub = f.service
    .eventCatalog({ instanceId: instance.instanceId })
    .find((e) => e.eventType === "check.requested")!;

  const event = {
    instanceId: instance.instanceId,
    entryId: instance.entryId,
    subscriptionId: sub.subscriptionId,
    epoch: sub.epoch,
    sourceId: "source",
    eventId: "filtered",
    subject: "commit",
    type: sub.eventType,
    payload: { branch: "other" },
  };

  expect(() => f.service.signalInstance(event)).toThrow("does not match");
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).pendingResultCount).toBe(0);
  f.service.signalInstance({ ...event, payload: { branch: "main" } });
  expect(() => f.service.signalInstance(event)).toThrow("different content");
});

test("a result received after its coordinator deadline cancels immediately and never advances as success", async () => {
  const { f, instance, invocation } = await startAgent();
  f.advance(31000);
  f.service.submitResult(workerResult(invocation), {
    kind: "worker",
    threadId: `thread-${invocation.attemptId}`,
  });
  await f.service.tick();
  expect(f.adapter.cancellations).toContain(invocation.attemptId);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).entryId).toBe(
    invocation.entryId,
  );
  f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
    "needs-person",
  );
});

test("unmatched cancellation enters attention instead of leaving an executing terminal step", async () => {
  const { f, instance, invocation } = await startAgent((d) => {
    const removed = new Set(
      d.transitions.filter((e) => e.trigger.kind === "cancelled").map((e) => e.id),
    );

    return {
      ...d,
      transitions: d.transitions.filter((e) => !removed.has(e.id)),
      layout: {
        ...d.layout,
        edgeLabels: Object.fromEntries(
          Object.entries(d.layout.edgeLabels).filter(([edgeId]) => !removed.has(edgeId)),
        ),
      },
    };
  });

  f.service.controlInstance({
    instanceId: instance.instanceId,
    expectedControlRevision: 0,
    operation: "cancel-step",
    entryId: invocation.entryId,
    invocationId: invocation.invocationId,
    requestId: "cancel",
  });
  f.adapter.settle(invocation, {
    status: "quiescent",
    confirmedLive: false,
    result: { type: "cancelled", payload: {} },
  });
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).phase).toBe("needs-person");
  expect(f.service.listAttention({ instanceId: instance.instanceId })[0]?.invocationId).toBe(
    invocation.invocationId,
  );
});

test("cancellation intent survives a structured agent result while stopping", async () => {
  const { f, instance, invocation } = await startAgent();
  f.service.controlInstance({
    instanceId: instance.instanceId,
    expectedControlRevision: 0,
    operation: "stop",
    requestId: "stop",
  });
  f.service.submitResult(workerResult(invocation), {
    kind: "worker",
    threadId: `thread-${invocation.attemptId}`,
  });
  await advanceTick(f);
  expect(f.adapter.cancellations).toContain(invocation.attemptId);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]?.status).toBe(
    "cancel-requested",
  );
  f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).lifecycle).toBe("stopped");
});

test("internal timer ingress respects the global pending cap and preserves accepted external work", async () => {
  const f = fixture();

  const { instance } = await publish(f, (d) => {
    const waiting = d.states.find((s) => s.kind === "wait")!;

    return {
      ...d,
      states: [
        {
          ...waiting,
          triggers: [
            { kind: "event", eventType: "check.requested", filter: {} },
            ...Array.from(
              { length: 31 },
              () =>
                ({
                  kind: "check",
                  everyMs: 30000,
                }) satisfies import("../src/contracts/definition.js").WaitTrigger,
            ),
          ],
        },
      ],
      transitions: [],
      layout: { initial: { x: 0, y: 0 }, nodes: {}, edges: {}, edgeLabels: {} },
    };
  });

  f.service.controlInstance({
    instanceId: instance.instanceId,
    expectedControlRevision: 0,
    operation: "pause",
    requestId: "pause",
  });

  for (let n = 0; n < 1000; n++) signal(f.service, instance.instanceId, String(n));
  f.advance(31000);
  f.service.controlInstance({
    instanceId: instance.instanceId,
    expectedControlRevision: 1,
    operation: "resume",
    requestId: "resume",
  });
  await f.service.tick();
  expect(
    f.service.inspectInstance({ instanceId: instance.instanceId }).pendingResultCount,
  ).toBeLessThanOrEqual(1000);

  for (let n = 0; n < 40; n++) {
    await advanceTick(f, 30001);
    expect(
      f.service.inspectInstance({ instanceId: instance.instanceId }).pendingResultCount,
    ).toBeLessThanOrEqual(1000);
  }

  expect(f.adapter.starts).toHaveLength(0);
  expect(
    f.database
      .prepare(
        "SELECT COUNT(*) AS count FROM sm_history WHERE instance_id=? AND kind='event' AND json_extract(document,'$.type')='check.requested'",
      )
      .get(instance.instanceId),
  ).toEqual({ count: 1000 });
});

test("terminal reconciliation and transition publish the committed final revision", async () => {
  const f = fixture();
  const { instance } = await publish(f);
  const changes = trackChanges(f);
  signal(f.service, instance.instanceId);
  await f.service.tick();
  changes.length = 0;
  f.adapter.settle(f.adapter.starts[0]!);
  await advanceTick(f);
  const final = f.service.inspectInstance({ instanceId: instance.instanceId });
  expect(final.stateId).toBe(instance.stateId);
  expect(changes.at(-1)).toEqual({
    kind: "instance",
    id: instance.instanceId,
    revision: final.revision,
    inTransaction: false,
  });
  changes.length = 0;
  await advanceTick(f);
  expect(changes).toEqual([]);
});

test("owned agent questions create attention until the exact interaction is answered", async () => {
  const { f, instance, invocation } = await startAgent();
  const threadId = `thread-${invocation.attemptId}`;
  f.adapter.settle(invocation, {
    status: "running",
    confirmedLive: true,
    threadId,
    waitingForPerson: { threadId, interactionId: "question-1" },
  });
  await advanceTick(f);
  const waiting = f.service.inspectInstance({ instanceId: instance.instanceId });
  expect(waiting.phase).toBe("needs-person");
  expect(waiting.steps[0]).toMatchObject({ threadId, confirmedLive: true, status: "running" });
  const first = f.service.listAttention({ instanceId: instance.instanceId });
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({
    kind: "agent-input",
    invocationId: invocation.invocationId,
    interactionId: "question-1",
    decisions: [],
  });
  await advanceTick(f);
  expect(f.service.listAttention({ instanceId: instance.instanceId })).toHaveLength(1);
  f.adapter.settle(invocation, {
    status: "running",
    confirmedLive: true,
    threadId,
    waitingForPerson: { threadId, interactionId: "question-2" },
  });
  await advanceTick(f);
  expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([
    expect.objectContaining({ interactionId: "question-2" }),
  ]);
  f.adapter.settle(invocation, { status: "running", confirmedLive: true, threadId });
  await advanceTick(f);
  expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([]);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId })).toMatchObject({
    phase: "executing",
    entryId: invocation.entryId,
  });
  expect(
    f.database.prepare("SELECT COUNT(*) AS count FROM sm_invocations WHERE owned=1").get(),
  ).toEqual({ count: 1 });
  expect(f.adapter.starts).toHaveLength(1);
});

test("clean stop resolves the current manual gate in attention counts and records", async () => {
  const f = fixture();

  const { instance, machine } = await publish(f, (definition) => ({
    ...definition,
    initialStateId: "needs-person",
  }));

  const attention = f.service.listAttention({ instanceId: instance.instanceId })[0]!;
  expect(attention.kind).toBe("gate");
  expect(f.service.countMachineAttention({ machineId: machine.machineId })).toBe(1);

  const stopped = f.service.controlInstance({
    instanceId: instance.instanceId,
    expectedControlRevision: instance.controlRevision,
    operation: "stop",
    requestId: "stop-manual-gate",
  });

  expect(stopped.lifecycle).toBe("stopped");
  expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([]);
  expect(f.service.countMachineAttention({ machineId: machine.machineId })).toBe(0);
  expect(
    f.database
      .prepare(
        "SELECT resolved_at, json_extract(document, '$.resolvedAt') AS document_resolved_at FROM sm_attention WHERE id=?",
      )
      .get(attention.attentionId),
  ).toEqual({ resolved_at: f.time(), document_resolved_at: f.time() });
  expect(
    f.service
      .listHistory({ instanceId: instance.instanceId, limit: 100, kinds: [] })
      .items.some((entry) => entry.kind === "problem"),
  ).toBe(true);
});

test("reload resolves legacy stopped gates and publishes the committed attention revision", async () => {
  const f = fixture();

  const { instance, machine } = await publish(f, (definition) => ({
    ...definition,
    initialStateId: "needs-person",
  }));

  const stored = JSON.parse(
    f.database
      .prepare<[string], { document: string }>("SELECT document FROM sm_instances WHERE id=?")
      .get(instance.instanceId)!.document,
  );

  stored.lifecycle = "stopped";
  stored.phase = null;
  f.database
    .prepare("UPDATE sm_instances SET lifecycle='stopped', document=? WHERE id=?")
    .run(JSON.stringify(stored), instance.instanceId);
  const changes = trackChanges(f);
  const current = f.service.inspectInstance({ instanceId: instance.instanceId });
  expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([]);
  expect(f.service.countMachineAttention({ machineId: machine.machineId })).toBe(0);
  expect(changes).toEqual([
    { kind: "instance", id: instance.instanceId, revision: current.revision, inTransaction: false },
  ]);
  expect(current.revision).toBe(stored.revision + 1);
});

test("only an exact legacy model rejection with no worker can be reconciled as never started", async () => {
  const f = fixture();
  const reason = "CAPABILITY_UNAVAILABLE: selected model or reasoning level unavailable";
  const { instance } = await publish(f, agentGraph);
  f.adapter.start = async (attempt) => {
    f.adapter.starts.push(attempt);
    throw new Error(reason);
  };

  signal(f.service, instance.instanceId);
  await f.service.tick();
  const invocation = f.adapter.starts[0]!;
  const attention = f.service.listAttention({ instanceId: instance.instanceId })[0]!;

  const resolve = (requestId: string) =>
    f.service.resolveAttention({
      instanceId: instance.instanceId,
      attentionId: attention.attentionId,
      entryId: invocation.entryId,
      expectedRevision: f.service.inspectInstance({ instanceId: instance.instanceId }).revision,
      decision: "reconcile",
      evidence: "",
      requestId,
    });

  await expect(resolve("running")).rejects.toThrow("not been confirmed stopped");
  f.adapter.settle(invocation, { status: "uncertain", confirmedLive: false });
  await expect(resolve("unconfirmed")).rejects.toThrow("not been confirmed stopped");
  f.adapter.settle(invocation, { status: "not-found", confirmedLive: false });
  await advanceTick(f, 60_000);
  expect(
    f.service.inspectInstance({ instanceId: instance.instanceId }).unknownOutcomes,
  ).toHaveLength(1);
  // An identical message on a modern launch is not legacy evidence.
  await expect(resolve("modern")).rejects.toThrow("not been confirmed stopped");
  // Reopen the fixture as a pre-fix installation with no generation boundary yet.
  f.database.prepare("DELETE FROM sm_meta WHERE key='first_agent_preflight_generation'").run();
  f.service = createStateMachineService({
    database: f.database,
    adapter: f.adapter,
    clock: f.time,
  });
  const resolved = await resolve("no-worker");
  expect(resolved.unknownOutcomes).toEqual([]);
  await advanceTick(f);
  expect(f.adapter.starts).toHaveLength(1);
  expect(f.service.listAttention({ instanceId: instance.instanceId })[0]?.cause).toMatchObject({
    outcome: "failed",
    reason,
  });
});

test("a lost agent spawn response still owns its environment after a worker lookup misses", async () => {
  const f = fixture();
  const { instance } = await publish(f, agentGraph, { kind: "new", title: "Home" });
  f.adapter.start = async (step) => {
    f.adapter.starts.push(step);
    throw new Error("Sustained CPU saturation. Wait for load to drop or choose another machine.");
  };

  signal(f.service, instance.instanceId);
  await f.service.tick();
  f.adapter.inspect = async () => ({ status: "not-found", confirmedLive: false });
  const attention = f.service.listAttention({ instanceId: instance.instanceId })[0]!;
  await expect(
    f.service.resolveAttention({
      instanceId: instance.instanceId,
      attentionId: attention.attentionId,
      entryId: attention.entryId,
      expectedRevision: attention.revision,
      decision: "reconcile",
      evidence: "",
      requestId: "unknown-spawn",
    }),
  ).rejects.toThrow("not been confirmed stopped");
  expect(
    f.service.inspectInstance({ instanceId: instance.instanceId }).unknownOutcomes,
  ).toHaveLength(1);
  expect(f.service.listHomeAttention()).toEqual([]);
  expect(f.service.listAttention()).toEqual([]);

  const step = f.adapter.starts[0]!;
  f.adapter.cancel = f.adapter.inspect;

  for (let i = 0; i < 2; i++) {
    trackChanges(f);
    await advanceTick(f, 30_000);
    expect(f.service.inspectInstance({ instanceId: instance.instanceId }).phase).toBe("uncertain");
  }

  expect(f.adapter.starts).toHaveLength(1);
  f.adapter.cancel = async () => ({ status: "quiescent", confirmedLive: false, threadId: "found" });
  await advanceTick(f, 30_000);
  expect(f.service.inspectInstance({ instanceId: step.instanceId }).unknownOutcomes).toEqual([]);
  expect(f.adapter.starts).toHaveLength(1);
});

test("rediscovering the same live worker clears the warning and preserves its result", async () => {
  const { f, instance, invocation } = await startAgent((definition) => ({
    ...definition,
    states: definition.states.map((state) =>
      state.kind === "agent" ? { ...state, deadlineMs: 120_000 } : state,
    ),
  }));

  const { instanceId } = instance;
  const threadId = `thread-${invocation.attemptId}`;
  f.adapter.settle(invocation, { status: "uncertain", confirmedLive: false });
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId }).phase).toBe("uncertain");
  expect(f.service.listAttention({ instanceId })).toHaveLength(1);
  f.adapter.settle(invocation, { status: "running", threadId, confirmedLive: true });
  await advanceTick(f, 30_000);
  expect(f.service.inspectInstance({ instanceId })).toMatchObject({
    phase: "executing",
    unknownOutcomes: [],
    steps: [{ status: "running", threadId }],
  });
  expect(f.service.listAttention({ instanceId })).toEqual([]);
  f.service.submitResult(workerResult(invocation), { kind: "worker", threadId });
  f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false, threadId });
  await advanceTick(f);
  await advanceTick(f);
  expect(f.service.inspectInstance({ instanceId }).cyclesCompleted).toBe(1);
  expect(f.adapter.starts).toHaveLength(1);
});

test("authorize RPC errors and non-external-write denials fail closed without authority-required", async () => {
  const f1 = fixture();
  f1.adapter.authorize = async () => {
    throw new Error("rpc input validation failed");
  };

  const { instance: errInst } = await publish(f1, (definition) => ({
    ...definition,
    states: definition.states.map((state) =>
      state.kind === "command" ? { ...state, effect: "external-read" } : state,
    ),
  }));

  signal(f1.service, errInst.instanceId, "sig-auth-err");
  await f1.service.tick();
  await f1.service.tick();

  expect(f1.adapter.starts).toHaveLength(0);
  const errView = f1.service.inspectInstance({ instanceId: errInst.instanceId });
  expect(errView.stateId).toBe("needs-person");

  const errAttention = f1.service.listAttention({ instanceId: errInst.instanceId });
  expect(errAttention).toHaveLength(1);
  expect(errAttention[0]?.kind).toBe("gate");
  expect(errAttention[0]?.cause).toMatchObject({
    outcome: "failed",
    reason: "rpc input validation failed",
  });

  const f2 = fixture();
  f2.adapter.authorize = async () => {
    throw new Error("rpc transport failed");
  };

  const { instance: extErrInst } = await publish(f2, (definition) => ({
    ...definition,
    states: definition.states.map((state) =>
      state.kind === "command" ? { ...state, effect: "external-write" } : state,
    ),
  }));

  signal(f2.service, extErrInst.instanceId, "sig-ext-err");
  await f2.service.tick();
  await f2.service.tick();

  expect(f2.adapter.starts).toHaveLength(0);
  expect(f2.service.listAttention({ instanceId: extErrInst.instanceId })[0]?.kind).toBe("gate");

  const f3 = fixture();
  f3.adapter.authorization = { allowed: false, reference: "", scope: "" };

  const { instance: readDeniedInst } = await publish(f3, (definition) => ({
    ...definition,
    states: definition.states.map((state) =>
      state.kind === "command" ? { ...state, effect: "external-read" } : state,
    ),
  }));

  signal(f3.service, readDeniedInst.instanceId, "sig-read-denied");
  await f3.service.tick();
  await f3.service.tick();

  expect(f3.adapter.starts).toHaveLength(0);
  const deniedAttention = f3.service.listAttention({ instanceId: readDeniedInst.instanceId });
  expect(deniedAttention[0]?.kind).toBe("gate");
  expect(deniedAttention[0]?.cause).toMatchObject({
    outcome: "failed",
    reason: "Step precondition check refused execution before start.",
  });
});

test("deferred concurrency-queue and provider-retry waits extend step deadlines while active stalls still time out", async () => {
  const { f, instance, invocation } = await startAgent();

  const initialDeadline = f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]
    ?.deadlineAt;

  expect(initialDeadline).toBe(f.time() + 30_000);

  f.adapter.settle(invocation, {
    status: "running",
    confirmedLive: true,
    deferred: { kind: "concurrency-queue" },
  });
  await advanceTick(f, 20_000);

  const afterQueueTick = f.service.inspectInstance({ instanceId: instance.instanceId });
  expect(afterQueueTick.steps[0]?.status).toBe("running");
  expect(afterQueueTick.steps[0]?.deadlineAt).toBe(f.time() + 30_000);

  await advanceTick(f, 15_000);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]?.status).toBe(
    "running",
  );

  const resumeAt = f.time() + 120_000;
  f.adapter.settle(invocation, {
    status: "running",
    confirmedLive: true,
    deferred: { kind: "provider-retry", resumeAt },
  });
  await advanceTick(f, 5_000);

  const afterRetryTick = f.service.inspectInstance({ instanceId: instance.instanceId });
  expect(afterRetryTick.steps[0]?.status).toBe("running");
  expect(afterRetryTick.steps[0]?.deadlineAt).toBe(resumeAt + 30_000);

  f.adapter.settle(invocation, { status: "running", confirmedLive: true });
  await advanceTick(f, 120_000);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]?.status).toBe(
    "running",
  );

  await advanceTick(f, 35_000);
  f.adapter.settle(invocation, { status: "quiescent", confirmedLive: false });
  await advanceTick(f, 1_000);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).stateId).toBe(
    "needs-person",
  );
});
