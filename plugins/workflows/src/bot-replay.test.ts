import Database from "better-sqlite3";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@omnyo/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { migrations, recoverInterruptedRuns } from "./data.js";
import { DEFAULT_WORKFLOW_SETTINGS } from "./settings.js";
import { createWorkflowService } from "./service.js";
import plugin from "./server.js";
import type {
  WorkerReview,
  WorkerCore,
  WorkerReceipt,
  WorkerRequest,
} from "./bot-contract.js";
import type { JsonValue } from "./types.js";

const owner = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_signal: new AbortController().signal,
  experimental_humanActionContext: {
    ownerKey: "workspace",
    sessionId: "viewer",
    ownerInteractive: true,
    ownerAdminInteractive: false,
    expiresAt: Date.now() + 60000,
  },
  experimental_callerUser: { role: "owner", userId: "owner" },
} as const;

const cli = {
  experimental_callerUser: owner.experimental_callerUser,
  callerSurface: "cli",
  threadId: "origin",
  projectId: "project",
} as const;

const other = {
  ...cli,
  threadId: "sibling",
  experimental_callerUser: { role: "member", userId: "other" },
} as const;

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fixture() {
  const review: WorkerReview = {
    lineage: "action",
    machineId: "machine",
    title: "Investigate",
    revision: 1,
    scope: {
      workspaceId: "workspace",
      projectId: "project",
      originThreadId: "origin",
      principalId: "owner",
      audience: "private",
      assignment: { kind: "private", assignmentId: "a", generation: 1 },
      grantId: "grant",
      grantRevision: 1,
      policyRevision: 1,
      executionRevision: 1,
      roleRevision: 1,
      hostId: "mac",
      environmentId: "env",
      policyDigest: "policy",
    },
    steps: ["evidence", "verify", "report"].map((title, i) => ({
      title,
      owner: "Reviewer",
      provider: "local",
      model: "model",
      operation: title,
      input: { head: "abc" },
      source: { kind: "bot" },
      outputSchema: { type: "object", required: ["check"] },
      effect: "Read check",
      dependsOn: i === 2 ? [1] : [],
    })),
  };

  const receipts = new Map<string, WorkerReceipt>();
  const submitted: WorkerRequest[] = [];
  const callbacks: string[] = [];
  const finished: string[] = [];

  const policy = {
    live: true,
    lost: false,
    control: true,
    restricted: -1,
    unknown: false,
  };

  const core: WorkerCore = {
    review: () => review,
    permits: (snapshot, op, reader, index) =>
      policy.live &&
      snapshot.revision === review.revision &&
      (op === "execute" ||
        (reader?.experimental_callerUser?.userId === "owner" &&
          index !== policy.restricted &&
          (op === "read" || policy.control))),
    lookupReceipt: async (r) =>
      policy.unknown
        ? { phase: "unknown" }
        : (receipts.get(r.operationKey) ?? { phase: "absent" }),
    async submit(r) {
      submitted.push(r);

      const receipt: WorkerReceipt = {
        operationKey: r.operationKey,
        threadId: r.repair?.threadId ?? r.step.title,
        requestId: "req" + submitted.length,
        phase: "running",
        wait: null,
        evidence: ["record"],
      };

      receipts.set(r.operationKey, receipt);

      if (policy.lost) {
        policy.lost = false;
        throw new Error("ack lost");
      }

      return receipt;
    },
    async acceptResult(_, id) {
      callbacks.push(id);

      return true;
    },
    async complete(_, key) {
      finished.push(key);

      return true;
    },
    async recordResult(r, _, result) {
      returned(r, result);

      return true;
    },
    approveRepair: () => "decision",
    transferStatus: () => "unknown",
    transfer: vi.fn(async () => true),
    remind: vi.fn(async () => true),
  };

  function returned(
    request: WorkerRequest,
    result: JsonValue,
    state: "settled" | "pending" | "failed" | "unknown" = "settled",
    id?: string,
  ) {
    const receipt = receipts.get(request.operationKey)!;
    receipts.set(request.operationKey, {
      ...receipt,
      phase: "returned",
      result,
      effects:
        state === "unknown"
          ? { state }
          : {
              state,
              requestId: id ?? receipt.requestId,
              operationIds: ["tool"],
            },
    });
  }

  const { api, harness } = createFakePluginHost({
    pluginId: "workflows",
    agentSkillIds: ["workflows"],
    sdk: { threads: { list: async () => [] } },
  });

  let db = new Database(":memory:");

  for (const migration of migrations) db.exec(migration);
  const settings = { ...DEFAULT_WORKFLOW_SETTINGS };
  const create = () => createWorkflowService(api, db, settings, { core });
  const service = create();

  const reopen = () => {
    const snapshot = db.serialize();
    db.close();
    db = new Database(snapshot);

    return create();
  };

  cleanups.push(async () => {
    db.close();
    await harness.dispose();
  });

  return {
    api,
    harness,
    review,
    policy,
    service,
    settings,
    reopen,
    core,
    submitted,
    receipts,
    returned,
    callbacks,
    finished,
    interrupt: () => recoverInterruptedRuns(db),
  };
}

it("recovers a lost admission across two resume IDs and accepts two out-of-order results once", async () => {
  const f = fixture();
  const root = f.service.workers.open("review", owner);
  f.policy.lost = true;
  await f.service.workers.recover();
  expect(f.submitted).toHaveLength(2);
  expect(f.interrupt()).toEqual([]);
  const service = f.reopen();
  const next = service.workers.open("review", owner, root);
  const head = service.workers.open("review", owner, next);
  expect(new Set([root, next, head]).size).toBe(3);
  expect(service.workers.open("review", owner, next)).toBe(head);
  f.returned(f.submitted[1]!, { check: "second" });
  await service.workers.recover();
  expect(f.callbacks).toEqual(["req2"]);
  f.returned(f.submitted[0]!, { check: "first" });
  await service.workers.recover();
  expect(f.submitted.map((r) => r.step.title)).toEqual([
    "evidence",
    "verify",
    "report",
  ]);
  expect(f.submitted[2]!.inputs).toEqual([{ check: "second" }]);
  f.returned(f.submitted[2]!, { check: "summary" });
  await service.workers.recover();
  await f.reopen().workers.recover();
  expect(f.callbacks).toEqual(["req2", "req1", "req3"]);
  expect(f.finished).toHaveLength(1);
  expect(f.harness.sdk.callsTo("threads.spawn")).toEqual([]);
});

it("retains validation failure through duplicate idle and restart, and reattaches one approved repair", async () => {
  const f = fixture();
  const id = f.service.workers.open("review", owner);
  await f.service.workers.recover();
  f.returned(f.submitted[0]!, { check: "kept" });
  expect(
    await f.service.submitStructuredResult("verify", { missing: true }),
  ).toMatchObject({ ok: false });
  f.service.onThreadIdle("verify", "unverified");
  f.service.onThreadIdle("verify", "duplicate");
  await f.service.workers.reconcile(id);
  const service = f.reopen();
  await service.workers.recover();
  const view = service.workers.views(owner, { runId: id })[0]!;
  expect(view.calls.map((c) => c.status)).toEqual([
    "complete",
    "invalid",
    "held",
  ]);
  expect(f.harness.sdk.callsTo("threads.send")).toHaveLength(0);
  f.policy.lost = true;

  const repair = {
    id,
    action: "repair",
    position: 1,
    revision: view.revision,
  } as const;

  await service.workers.control(owner, repair);
  await expect(service.workers.control(owner, repair)).rejects.toThrow();
  const recovered = f.reopen();
  await recovered.workers.recover();
  expect(f.submitted).toHaveLength(3);
  expect(f.submitted[2]!.invocation).toBe(f.submitted[1]!.invocation);
  expect(f.submitted[2]!.repair?.threadId).toBe("verify");
  f.returned(f.submitted[2]!, { check: "fixed" });
  await recovered.workers.recover();
  await recovered.workers.recover();
  expect(f.callbacks).toEqual(["req1", "req3"]);
  expect(f.submitted.map((r) => r.step.title)).toEqual([
    "evidence",
    "verify",
    "verify",
    "report",
  ]);
});

it("holds an early reply, uncorrelated warning and a late failure on its original request", async () => {
  const f = fixture();
  const id = f.service.workers.open("review", owner);
  await f.service.workers.recover();

  for (const state of ["pending", "unknown", "failed"] as const) {
    f.returned(
      f.submitted[1]!,
      { check: "early" },
      state,
      state === "failed" ? "later-turn" : undefined,
    );
    f.service.onThreadIdle("verify", "background warning");
    await f.service.workers.reconcile(id);
    expect(
      f.service.workers.views(owner, { runId: id })[0]?.calls[1]?.status,
    ).toBe("held");
  }

  f.returned(f.submitted[1]!, { check: "early" }, "failed");
  const service = f.reopen();
  await service.workers.recover();
  expect(
    service.workers.views(owner, { runId: id })[0]?.calls[1],
  ).toMatchObject({ status: "failed", canRepair: false });
  expect(f.submitted).toHaveLength(2);
  expect(f.callbacks).toEqual([]);
  expect(f.harness.sdk.callsTo("threads.archive")).toHaveLength(0);
});

it("never resubmits unknown ownership or a provider-owned child and fences changed reviews", async () => {
  const f = fixture();
  f.review.steps[0]!.source = { kind: "provider", threadId: "native" };
  f.review.scope.assignment = {
    kind: "work",
    assignmentId: "a",
    generation: 1,
    workId: "ticket",
    workGeneration: 3,
  };
  const id = f.service.workers.open("review", owner);
  f.policy.unknown = true;
  await f.service.workers.recover();
  expect(f.submitted).toHaveLength(0);
  f.policy.unknown = false;
  await f.service.workers.recover();
  expect(f.submitted.map((r) => r.step.title)).toEqual(["verify"]);
  f.review.revision++;
  expect(() => f.service.workers.open("review", owner, id)).toThrow();
  expect(f.service.workers.views(owner, { runId: id })).toEqual([]);
  await f.service.workers.recover();
  expect(f.submitted).toHaveLength(1);
});

it("snoozes a callback without reminders and resolves during snooze", async () => {
  const f = fixture();
  const w = f.service.workers;
  const id = w.open("review", owner);
  await w.recover();
  const request = f.submitted[0]!;
  const receipt = f.receipts.get(request.operationKey)!;
  f.receipts.set(request.operationKey, {
    ...receipt,
    phase: "running",
    wait: {
      kind: "callback",
      episode: "callback",
      reason: "Waiting for checks",
    },
  });
  await w.recover();

  const action = () => ({
    id,
    position: 0,
    revision: w.views(owner, { runId: id })[0]!.revision,
  });

  await expect(
    w.control(owner, { ...action(), action: "remind" }),
  ).rejects.toThrow();
  await w.control(owner, { ...action(), action: "snooze" });
  expect(w.views(owner, { runId: id })[0]!.calls[0]!.snoozed).toBe(true);
  f.returned(request, { check: "found" });
  await w.recover();
  expect(w.views(owner, { runId: id })[0]!.calls[0]).toMatchObject({
    status: "complete",
    snoozed: false,
  });
  expect(f.core.remind).not.toHaveBeenCalled();
  expect(f.callbacks).toEqual(["req1"]);
});

it("uses the actual worker loop and retains attached workers on shutdown and restart", async () => {
  const f = fixture();
  const id = f.service.workers.open("review", owner);

  const run = async (service: typeof f.service, count: number) => {
    const controller = new AbortController();
    const worker = service.runWorker(controller.signal);

    try {
      await vi.waitFor(() =>
        expect(
          service.workers
            .views(owner, { runId: id })[0]!
            .calls.filter((c) => c.threadId),
        ).toHaveLength(count),
      );
    } finally {
      controller.abort();
      await worker;
    }
  };

  await run(f.service, 2);
  f.returned(f.submitted[0]!, { check: "done" });
  await run(f.reopen(), 2);
  await run(f.reopen(), 2);
  expect(f.callbacks).toEqual(["req1"]);
  expect(f.submitted).toHaveLength(2);
  expect(f.harness.sdk.callsTo("threads.stop")).toEqual([]);
  expect(f.harness.sdk.callsTo("threads.archive")).toEqual([]);
});

it("filters CLI, RPC, counts, history and control before projection, including revocation", async () => {
  const f = fixture();
  await plugin(f.api, { workers: f.core });

  const id = (await f.harness.callRpc(
    "workflowReviewedRun",
    { reference: "review", resumedFromRunId: null },
    owner,
  )) as string;

  const lookup = { threadId: "origin", runId: id };
  f.policy.restricted = 1;
  const visible = await f.harness.callRpc("workflowWorkers", lookup, owner);
  expect(JSON.stringify(visible)).not.toContain("verify");
  expect(
    (await f.harness.runCli(["history", id, "--limit", "1"], cli)).stdout,
  ).toContain('"totalCalls":2');
  expect((await f.harness.runCli(["status", id], cli)).exitCode).toBe(0);
  expect(
    await f.harness.callRpc("workflowActiveThreadCounts", null, owner),
  ).toEqual({ counts: [{ threadId: "origin", count: 1 }] });
  f.policy.control = false;
  expect((await f.harness.runCli(["stop", id], cli)).exitCode).toBe(1);

  for (const ctx of [other, cli]) {
    if (ctx === cli) f.policy.live = false;

    expect(
      (
        await f.harness.runCli(
          ["run", "--reviewed", "review", "--resume", id],
          ctx,
        )
      ).exitCode,
    ).toBe(1);

    for (const cmd of ["status", "history", "stop"])
      expect((await f.harness.runCli([cmd, id], ctx)).exitCode).toBe(1);
    expect((await f.harness.runCli(["list"], ctx)).stdout?.trim()).toBe("[]");
    expect(await f.harness.callRpc("workflowWorkers", lookup, ctx)).toEqual([]);
    expect(await f.harness.callRpc("workflowRunView", lookup, ctx)).toEqual({
      run: null,
    });
    expect(
      await f.harness.callRpc("workflowActiveThreadCounts", null, ctx),
    ).toEqual({ counts: [] });
    await expect(
      f.harness.callRpc(
        "workflowReviewedRun",
        { reference: "review", resumedFromRunId: id },
        ctx,
      ),
    ).rejects.toThrow();
  }

  expect(f.core.transfer).not.toHaveBeenCalled();
  f.policy.live = true;
  f.policy.control = true;

  const resumed = await f.harness.runCli(
    ["run", "--reviewed", "review", "--resume", id],
    cli,
  );

  expect(resumed.exitCode).toBe(0);
  const next = JSON.parse(resumed.stdout!).runId;
  expect(next).not.toBe(id);
  expect((await f.harness.runCli(["stop", next], cli)).exitCode).toBe(0);
  expect(f.core.transfer).toHaveBeenCalledTimes(1);
});

it("withholds the generic workflow tool on protected threads", async () => {
  const f = fixture();
  f.api.experimental_team!.threadKind = () => "protected";
  await plugin(f.api);
  const context = makePluginAgentConfigurationContext({});
  expect(await f.harness.resolveAgentConfiguration(context)).toMatchObject({
    tools: [],
  });
  expect(
    await f.harness.callAgentTool("omnyo_workflow_run", {
      source: "untrusted",
    }),
  ).toMatchObject({ isError: true });
});

it("allows only one note reminder per episode and cancels it on lost access", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now").mockReturnValue(500);

  try {
    const w = f.service.workers;
    const id = w.open("review", owner);
    await w.recover();
    const key = f.submitted[0]!.operationKey;

    function note(episode: string) {
      f.receipts.set(key, {
        ...f.receipts.get(key)!,
        phase: "running",
        wait: { kind: "note", reason: "Check owner note", episode },
      });
    }

    const remind = () =>
      w.control(owner, {
        id,
        action: "remind",
        position: 0,
        revision: w.views(owner, { runId: id })[0]!.revision,
      });

    note("one");
    await w.recover();
    await remind();
    await expect(remind()).rejects.toThrow();
    const due = 500 + 3 * 86400000;
    expect(w.views(owner, { runId: id })[0]!.calls[0]!.reminder).toBe(due);
    clock.mockReturnValue(due);
    await w.recover();
    await w.recover();
    expect(f.core.remind).toHaveBeenCalledTimes(1);
    note("two");
    await w.recover();
    await remind();
    f.policy.live = false;
    await w.recover();
    f.policy.live = true;
    clock.mockReturnValue(due + 4 * 86400000);
    await w.recover();
    expect(f.core.remind).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it("reattaches the provider-owned child and refuses a different operation set after restart", async () => {
  const f = fixture();
  f.review.steps = f.review.steps.slice(0, 1);
  f.review.steps[0]!.source = { kind: "provider", threadId: "native" };
  f.core.lookupReceipt = async (r) => ({
    phase: "returned",
    operationKey: r.operationKey,
    threadId: "native",
    requestId: "req",
    evidence: [],
    result: { check: "ok" },
    effects: { state: "pending", requestId: "req", operationIds: ["owned"] },
  });
  const id = f.service.workers.open("review", owner);
  await f.service.workers.recover();
  const w = f.reopen().workers;
  expect(w.views(owner, { runId: id })[0]?.calls[0]?.threadId).toBe("native");
  const pending = f.core.lookupReceipt;
  f.core.lookupReceipt = async (r) => {
    const receipt = await pending(r);

    if (receipt.phase !== "returned") throw new Error("Missing receipt");

    return {
      ...receipt,
      effects: { state: "settled", requestId: "req", operationIds: ["other"] },
    };
  };

  await w.recover();
  expect(f.callbacks).toEqual([]);
  expect(f.submitted).toEqual([]);
  expect(w.views(owner, { runId: id })[0]?.calls[0]).toMatchObject({
    status: "held",
    canRepair: false,
  });
});

it("reuses a verified parallel prefix and gates control separately from access", async () => {
  const f = fixture();
  const w = f.service.workers;
  const root = w.open("review", owner);
  await w.recover();
  f.returned(f.submitted[0]!, { check: "a" });
  await w.recover();
  const next = w.open("review", owner, root);
  const view = w.views(owner, { runId: next })[0]!;
  expect(view.calls[0]).toMatchObject({
    source: "cached",
    status: "complete",
    threadId: "evidence",
  });
  expect(w.views(owner, { runId: root })[0]!.calls[0]?.source).toBe(
    "superseded",
  );
  f.policy.control = false;

  const command = {
    action: "takeover",
    id: next,
    revision: view.revision,
  } as const;

  await expect(w.control(owner, command)).rejects.toThrow();
  expect(f.core.transfer).not.toHaveBeenCalled();
  f.policy.control = true;
  await w.control(owner, command);
  expect(f.core.transfer).toHaveBeenCalledWith(
    owner,
    f.review,
    "takeover",
    expect.any(String),
  );
  expect(f.submitted).toHaveLength(2);
});

it("respects the per-run concurrent worker limit and refuses repairs outside the current call budget", async () => {
  const f = fixture();
  f.settings.maxConcurrentAgents = 1;
  f.settings.maxAgentCalls = 3;
  const w = f.service.workers;
  const id = w.open("review", owner);
  await w.recover();
  await w.recover();
  expect(f.submitted.map((r) => r.step.title)).toEqual(["evidence"]);
  f.returned(f.submitted[0]!, { bad: true });
  await w.recover();
  const view = w.views(owner, { runId: id })[0]!;
  expect(view.calls[0]).toMatchObject({ status: "invalid", canRepair: false });
  await expect(
    w.control(owner, {
      id,
      revision: view.revision,
      position: 0,
      action: "repair",
    }),
  ).rejects.toThrow();
  await w.recover();
  expect(f.submitted.map((r) => r.step.title)).toEqual(["evidence", "verify"]);
});

it("rechecks every dependency after receipt lookup and before another worker can see its result", async () => {
  const f = fixture();
  const w = f.service.workers;
  const id = w.open("review", owner);
  await w.recover();
  f.returned(f.submitted[1]!, { check: "private evidence" });
  await w.recover();
  const lookup = f.core.lookupReceipt;
  const permits = f.core.permits;
  let live = true;
  f.core.permits = (review, access, reader, index) =>
    permits(review, access, reader, index) && (live || index !== 1);
  f.core.lookupReceipt = async (request) => {
    const observed = await lookup(request);

    if (request.step.title === "report") live = false;

    return observed;
  };

  await w.recover();
  expect(f.submitted.map((r) => r.step.title)).toEqual(["evidence", "verify"]);
  expect(w.views(owner, { runId: id })[0]!.calls.map((c) => c.title)).toEqual([
    "evidence",
  ]);
  await f.reopen().workers.recover();
  expect(f.submitted).toHaveLength(2);
  expect(f.finished).toEqual([]);
});

it("removes derived output through a transitive dependency when the original source is revoked", async () => {
  const f = fixture();
  f.review.steps[1]!.dependsOn = [0];
  const w = f.service.workers;
  const id = w.open("review", owner);
  await w.recover();

  for (let i = 0; i < 3; i++) {
    f.returned(f.submitted[i]!, { check: "private-" + i });
    await w.recover();
    await w.recover();
  }

  expect(w.views(owner, { runId: id })[0]!.calls).toHaveLength(3);
  f.policy.restricted = 0;
  expect(f.reopen().workers.views(owner, { runId: id })[0]!.calls).toEqual([]);
});

it("keeps the approved call ceiling after settings change and a resume", async () => {
  const f = fixture();
  f.settings.maxAgentCalls = 3;
  const w = f.service.workers;
  const root = w.open("review", owner);
  await w.recover();
  f.returned(f.submitted[0]!, { bad: true });
  await w.recover();
  f.settings.maxAgentCalls = 10;
  const reopened = f.reopen().workers;
  const id = reopened.open("review", owner, root);
  const view = reopened.views(owner, { runId: id })[0]!;
  expect(view.calls[0]).toMatchObject({ status: "invalid", canRepair: false });
  await expect(
    reopened.control(owner, {
      id,
      revision: view.revision,
      position: 0,
      action: "repair",
    }),
  ).rejects.toThrow();
  expect(f.submitted).toHaveLength(2);
});

it("rejects replaced workspace sessions before opening, projecting or transferring a run", async () => {
  const f = fixture();
  const workers = f.service.workers;

  const foreign = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext,
      ownerKey: "other",
    },
  };

  const id = workers.open("review", owner);
  const view = workers.views(owner, { runId: id })[0]!;
  expect(workers.views(foreign, { runId: id })).toEqual([]);
  expect(() => workers.open("review", foreign, id)).toThrow();
  await expect(
    workers.control(foreign, { id, revision: view.revision, action: "stop" }),
  ).rejects.toThrow();
  expect(f.core.transfer).not.toHaveBeenCalled();
  expect(f.submitted).toEqual([]);
});

it("refuses a completion that loses authority while Core acknowledges it", async () => {
  const f = fixture();
  f.review.steps = f.review.steps.slice(0, 1);
  const w = f.service.workers;
  const id = w.open("review", owner);
  await w.recover();
  f.returned(f.submitted[0]!, { check: "done" });
  f.core.complete = async () => {
    f.policy.live = false;

    return true;
  };

  await w.recover();
  f.policy.live = true;
  const view = w.views(owner, { runId: id })[0]!;
  expect(view.status).not.toBe("succeeded");
});
