import { ownerRpcContext } from "./rpc-context.js";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { stateMachinesRpc } from "../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../src/rpc.js";
import { createLocalCheckLoop, createReleaseLoopDraft } from "../templates/index.js";
import { setup, publish, signal, agentGraph } from "./runtime-fixtures.js";

const fixtures: ReturnType<typeof setup>[] = [];

function fixture() {
  const f = setup();
  fixtures.push(f);

  const handlers = createStateMachineRpcHandlers(f.service, {
    listEnvironments: async () => [
      {
        environmentId: "env_test",
        label: "Test workspace",
        hostId: "host_test",
        available: true,
        persistent: true,
      },
    ],
  });

  return { ...f, handlers };
}

afterEach(() => {
  for (const f of fixtures.splice(0)) f.database.close();
});

describe("public RPC boundary", () => {
  test("projects an owned worker question as agent input without granting a decision", async () => {
    const f = fixture();
    const { instance } = await publish(f, agentGraph);
    signal(f.service, instance.instanceId);
    await f.service.tick();
    const invocation = f.adapter.starts[0]!;
    f.adapter.observations.set(invocation.attemptId, {
      status: "running",
      confirmedLive: true,
      threadId: `thread-${invocation.attemptId}`,
      waitingForPerson: {
        threadId: `thread-${invocation.attemptId}`,
        interactionId: "owned-question",
      },
    });
    f.advance();
    await f.service.tick();

    const attention = await f.handlers.sm_attention_list(
      {
        machineId: null,
        instanceId: instance.instanceId,
      },
      ownerRpcContext,
    );

    const parsed = stateMachinesRpc.sm_attention_list.output.parse(attention);

    if (!parsed.ok) throw new Error(parsed.error.message);
    const question = parsed.value.find((item) => item.kind === "agent-input");
    expect(question).toEqual(
      expect.objectContaining({
        invocationId: invocation.invocationId,
        kind: "agent-input",
        decisions: [],
      }),
    );
    expect(
      f.service.inspectInstance({ instanceId: instance.instanceId }).steps[0]?.confirmedLive,
    ).toBe(true);
  });

  test("publishes representable JSON schemas for every discoverable RPC boundary", () => {
    for (const method of Object.values(stateMachinesRpc)) {
      for (const io of ["input", "output"] as const) {
        expect(() => z.toJSONSchema(method.input, { io })).not.toThrow();
        expect(() => z.toJSONSchema(method.output, { io })).not.toThrow();
      }
    }
  });

  test("accepts a replay of an older draft save with unset agent permissions", async () => {
    const f = fixture();

    const { machineId } = f.service.createMachine({
      projectId: "project",
      name: "Release fixture",
      requestId: "create-release",
    });

    const draft = createReleaseLoopDraft({ machineId });

    const request = {
      machineId,
      expectedRevision: 0,
      requestId: "save-release",
      document: {
        ...draft,
        states: draft.states.map((state) =>
          state.kind === "agent"
            ? { ...state, action: { ...state.action, permissionMode: null } }
            : state,
        ),
      },
    };

    f.service.saveDraft(request);

    const replay = await f.handlers.sm_machine_draft_save(
      stateMachinesRpc.sm_machine_draft_save.input.parse(request),
      ownerRpcContext,
    );

    expect(replay).toMatchObject({
      ok: true,
      value: {
        draftRevision: 1,
        document: {
          states: expect.arrayContaining([
            expect.objectContaining({
              kind: "agent",
              action: expect.objectContaining({ permissionMode: "full" }),
            }),
          ]),
        },
      },
    });
  });

  test("publishes a draft and returns strict frontend projections bound to the saved version", async () => {
    const f = fixture();

    const created = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Loop",
        description: "A local check",
        template: "blank",
        requestId: "create",
      },
      ownerRpcContext,
    );

    expect(created.ok).toBe(true);

    if (!created.ok) throw new Error(created.error.message);
    const { machineId } = created.value;

    const saved = await f.handlers.sm_machine_draft_save(
      {
        machineId,
        expectedRevision: 0,
        requestId: "save",
        document: createLocalCheckLoop({ machineId, environmentId: "environment" }),
      },
      ownerRpcContext,
    );

    expect(stateMachinesRpc.sm_machine_draft_save.output.parse(saved).ok).toBe(true);

    const published = await f.handlers.sm_machine_publish(
      {
        machineId,
        expectedRevision: 1,
        note: "Verified local directory check",
        requestId: "publish",
      },
      ownerRpcContext,
    );

    if (!published.ok) throw new Error(published.error.message);

    const version = await f.handlers.sm_machine_version_get(
      {
        machineId,
        versionId: published.value.versionId,
      },
      ownerRpcContext,
    );

    if (!version.ok) throw new Error(version.error.message);
    expect(stateMachinesRpc.sm_machine_version_get.output.parse(version)).toEqual(version);
    expect(version.value.note).toBe("Verified local directory check");
    expect(version.value.instanceCount).toBe(0);
    expect(version.value.definition.machineId).toBe(machineId);

    const started = await f.handlers.sm_instance_start(
      {
        machineId,
        versionId: published.value.versionId,
        environmentId: "environment",
        context: {},
        requestId: "start",
      },
      ownerRpcContext,
    );

    if (!started.ok) throw new Error(started.error.message);

    const instance = await f.handlers.sm_instance_inspect(
      { instanceId: started.value.instanceId },
      ownerRpcContext,
    );

    if (!instance.ok) throw new Error(instance.error.message);
    expect(stateMachinesRpc.sm_instance_inspect.output.parse(instance)).toEqual(instance);
    expect(instance.value.definition).toEqual(version.value.definition);
    expect(instance.value.machineName).toBe("Local check loop");
    expect(instance.value.steps).toEqual([]);
    const versions = await f.handlers.sm_machine_versions({ machineId }, ownerRpcContext);

    if (!versions.ok) throw new Error(versions.error.message);
    expect(versions.value[0]?.instanceCount).toBe(1);
    expect(f.adapter.starts).toHaveLength(0);
  });

  test("returns field issues and revision conflicts without overwriting a draft", async () => {
    const f = fixture();

    const created = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Draft",
        description: "",
        template: "blank",
        requestId: "create",
      },
      ownerRpcContext,
    );

    if (!created.ok) throw new Error(created.error.message);
    const { machineId } = created.value;

    const rejected = await f.handlers.sm_machine_publish(
      {
        machineId,
        expectedRevision: 0,
        note: "",
        requestId: "publish",
      },
      ownerRpcContext,
    );

    expect(rejected).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({
          code: "VALIDATION_FAILED",
          issues: expect.arrayContaining([expect.objectContaining({ path: "/initialStateId" })]),
        }),
      }),
    );

    const stale = await f.handlers.sm_machine_draft_save(
      {
        machineId,
        expectedRevision: 99,
        document: createLocalCheckLoop({ machineId, environmentId: "environment" }),
        requestId: "stale",
      },
      ownerRpcContext,
    );

    expect(stale).toEqual({
      ok: false,
      error: { code: "REVISION_CONFLICT", message: "The draft changed. Reload the latest draft." },
    });
    const untouched = await f.handlers.sm_machine_draft_get({ machineId }, ownerRpcContext);

    if (!untouched.ok) throw new Error(untouched.error.message);
    expect(untouched.value.draftRevision).toBe(0);
    expect(untouched.value.document.states).toHaveLength(0);
  });

  test("uses correlated event receipts and supplies durable visits plus honestly labelled history", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Loop",
      template: "local-check-loop",
      environmentId: "environment",
      requestId: "create",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 0,
      requestId: "publish",
    });

    const instance = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start",
    });

    const events = await f.handlers.sm_events_catalog(
      { instanceId: instance.instanceId },
      ownerRpcContext,
    );

    if (!events.ok) throw new Error(events.error.message);
    const subscription = events.value.find((entry) => entry.eventType === "check.requested");

    if (!subscription?.subscriptionId || !subscription.epoch)
      throw new Error("Subscription missing");

    const input = {
      instanceId: instance.instanceId,
      entryId: instance.entryId,
      subscriptionId: subscription.subscriptionId,
      epoch: subscription.epoch,
      eventType: "check.requested",
      payload: {},
      requestId: "signal",
      sourceId: "cli",
      eventId: "event-1",
      subject: "workspace",
    };

    const signal = await f.handlers.sm_instance_signal(input, ownerRpcContext);
    expect(await f.handlers.sm_instance_signal(input, ownerRpcContext)).toEqual(signal);
    await f.service.tick();

    const inspected = await f.handlers.sm_instance_inspect(
      { instanceId: instance.instanceId },
      ownerRpcContext,
    );

    if (!inspected.ok) throw new Error(inspected.error.message);
    expect(stateMachinesRpc.sm_instance_inspect.output.parse(inspected)).toEqual(inspected);
    expect(inspected.value.steps[0]?.entryId).toBe(inspected.value.entryId);

    const history = await f.handlers.sm_history_list(
      {
        instanceId: instance.instanceId,
        before: null,
        limit: 100,
        kinds: ["control", "transition"],
      },
      ownerRpcContext,
    );

    if (!history.ok) throw new Error(history.error.message);
    expect(stateMachinesRpc.sm_history_list.output.parse(history)).toEqual(history);
    expect(history.value.entries.find((entry) => entry.text === "Instance started")?.actor).toEqual(
      { kind: "client" },
    );
    expect(history.value.entries.some((entry) => entry.kind === "transition")).toBe(true);

    const visits = await f.handlers.sm_state_history(
      {
        instanceId: instance.instanceId,
        stateId: "waiting",
        before: null,
        limit: 100,
      },
      ownerRpcContext,
    );

    if (!visits.ok) throw new Error(visits.error.message);
    expect(stateMachinesRpc.sm_state_history.output.parse(visits)).toEqual(visits);
    expect(visits.value.visits[0]).toEqual(
      expect.objectContaining({
        entryId: instance.entryId,
        exitTrigger: "check.requested",
        attempts: 0,
      }),
    );
    expect(visits.value.retainedSince).not.toBeNull();
  });

  test("rejects caller-supplied authority fields and cross-machine version references", async () => {
    const f = fixture();

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Loop",
      template: "local-check-loop",
      environmentId: "environment",
      requestId: "create",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 0,
      requestId: "publish",
    });

    const other = f.service.createMachine({
      projectId: "project",
      name: "Other",
      requestId: "other",
    });

    expect(
      await f.handlers.sm_machine_version_get(
        {
          machineId: other.machineId,
          versionId: version.versionId,
        },
        ownerRpcContext,
      ),
    ).toEqual({
      ok: false,
      error: { code: "SCOPE_MISMATCH", message: "The version belongs to a different machine." },
    });
    expect(() =>
      stateMachinesRpc.sm_instance_signal.input.parse({
        instanceId: "ins",
        entryId: "entry",
        subscriptionId: "sub",
        epoch: 1,
        eventType: "person.promote",
        payload: {},
        requestId: "req",
        actor: "human",
        approved: true,
      }),
    ).toThrow();
    expect(() =>
      stateMachinesRpc.sm_instance_control.input.parse({
        instanceId: "ins",
        expectedControlRevision: 0,
        operation: {
          kind: "mark-unknown",
          invocationId: "inv",
          entryId: "entry",
          expectedRevision: 0,
          evidence: "Checked",
          acknowledged: false,
        },
        requestId: "req",
      }),
    ).toThrow();
  });

  test("rejects untrusted plugin callers on mutations and blocks all plugins from resolving human attention gates", async () => {
    const f = fixture();
    const signal = new AbortController().signal;

    const untrusted = {
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "untrusted-plugin" },
      experimental_signal: signal,
    };

    const sentryCaller = {
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "sentry" },
      experimental_signal: signal,
    };

    const deniedCreate = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Untrusted",
        description: "",
        template: "blank",
        requestId: "create-untrusted",
      },
      untrusted,
    );

    expect(deniedCreate).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });

    const allowedCreate = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Sentry machine",
        description: "",
        template: "blank",
        requestId: "create-sentry",
      },
      sentryCaller,
    );

    expect(allowedCreate.ok).toBe(true);

    const deniedResolveUntrusted = await f.handlers.sm_attention_resolve(
      {
        instanceId: "ins_1",
        attentionId: "att_1",
        entryId: "ent_1",
        expectedRevision: 0,
        decision: "approve",
        evidence: "forged",
        requestId: "res-1",
      },
      untrusted,
    );

    expect(deniedResolveUntrusted).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });

    const deniedResolveSentry = await f.handlers.sm_attention_resolve(
      {
        instanceId: "ins_1",
        attentionId: "att_1",
        entryId: "ent_1",
        expectedRevision: 0,
        decision: "approve",
        evidence: "forged",
        requestId: "res-2",
      },
      sentryCaller,
    );

    expect(deniedResolveSentry).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });

  test("allows automations read-only machine listing while rejecting untrusted reads and automation mutations", async () => {
    const f = fixture();
    const signal = new AbortController().signal;

    const automationsCaller = {
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "automations" },
      experimental_signal: signal,
    };

    const untrustedCaller = {
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "untrusted-plugin" },
      experimental_signal: signal,
    };

    const created = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Visible machine",
        description: "",
        template: "blank",
        requestId: "create-visible",
      },
      ownerRpcContext,
    );

    expect(created.ok).toBe(true);

    const allowedList = await f.handlers.sm_machine_list(
      { projectId: null, limit: 100 },
      automationsCaller,
    );

    expect(allowedList).toEqual({
      ok: true,
      value: [expect.objectContaining({ name: "Visible machine" })],
    });

    const deniedUntrustedList = await f.handlers.sm_machine_list(
      { projectId: null, limit: 100 },
      untrustedCaller,
    );

    expect(deniedUntrustedList).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });

    const deniedCreate = await f.handlers.sm_machine_create(
      {
        projectId: "project",
        name: "Automations mutation",
        description: "",
        template: "blank",
        requestId: "create-automations",
      },
      automationsCaller,
    );

    expect(deniedCreate).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });

    const deniedResolve = await f.handlers.sm_attention_resolve(
      {
        instanceId: "ins_1",
        attentionId: "att_1",
        entryId: "ent_1",
        expectedRevision: 0,
        decision: "approve",
        evidence: "forged",
        requestId: "res-automations",
      },
      automationsCaller,
    );

    expect(deniedResolve).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });

  test("projects home threads, active step threads, and open attention counts in sm_sidebar_list", async () => {
    const f = fixture();
    const { machine, instance } = await publish(f, agentGraph, { kind: "new", title: "Home" });

    signal(f.service, instance.instanceId);
    await f.service.tick();

    const invocation = f.adapter.starts[0]!;
    const stepThreadId = `thread-${invocation.attemptId}`;

    f.adapter.observations.set(invocation.attemptId, {
      status: "running",
      confirmedLive: true,
      threadId: stepThreadId,
      waitingForPerson: {
        threadId: stepThreadId,
        interactionId: "owned-question",
      },
    });
    f.advance();
    await f.service.tick();

    const result = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: null }, ownerRpcContext),
    );

    expect(result).toEqual({
      ok: true,
      value: [
        expect.objectContaining({
          machineId: machine.machineId,
          projectId: "project",
          openAttentionCount: 1,
          instances: [
            expect.objectContaining({
              instanceId: instance.instanceId,
              homeThreadId: "home-1",
              openAttentionCount: 1,
              activeStepThreadIds: [stepThreadId],
              stepThreadIds: [stepThreadId],
            }),
          ],
        }),
      ],
    });

    const untrusted = {
      callerSurface: "plugin" as const,
      experimental_caller: { kind: "plugin" as const, pluginId: "untrusted-plugin" },
      experimental_signal: new AbortController().signal,
    };

    const denied = await f.handlers.sm_sidebar_list({ projectId: null }, untrusted);

    expect(denied).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });

  test("defaults missing callerSurface for legacy app hosts calling sm_sidebar_list", async () => {
    const f = fixture();
    const { machine } = await publish(f);

    const legacyContext = { ...ownerRpcContext };

    Reflect.deleteProperty(legacyContext, "callerSurface");

    const result = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: null }, legacyContext),
    );

    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ machineId: machine.machineId })],
    });
  });

  test.each(["current", "legacy"])(
    "clears recovered uncertainty in %s sidebar and cycle history",
    async (format) => {
      const f = fixture();
      const { instance } = await publish(f);
      signal(f.service, instance.instanceId);
      await f.service.tick();
      const step = f.adapter.starts[0]!;
      const cycle = { instanceId: instance.instanceId, cycleKey: step.entryId };
      f.adapter.settle(step, { status: "uncertain", confirmedLive: false });
      f.advance();
      await f.service.tick();
      expect(await f.handlers.sm_cycle_inspect(cycle, ownerRpcContext)).toMatchObject({
        ok: true,
        value: { rowState: "needs-input", pendingAttention: [{ kind: "uncertain" }] },
      });

      f.adapter.settle(step);
      f.advance(30_000);
      await f.service.tick();

      if (format === "legacy") {
        f.database
          .prepare(
            "UPDATE sm_attention SET document=json_set(document,'$.resolvedAt',NULL) WHERE entry_id=? AND resolved_at IS NOT NULL",
          )
          .run(step.entryId);
      }

      expect(f.service.listAttention({ instanceId: instance.instanceId })).toEqual([]);
      expect(
        await f.handlers.sm_sidebar_list({ projectId: "project" }, ownerRpcContext),
      ).toMatchObject({
        ok: true,
        value: [{ instances: [{ cycles: [{ key: step.entryId, attentionKind: null }] }] }],
      });
      expect(await f.handlers.sm_cycle_inspect(cycle, ownerRpcContext)).toMatchObject({
        ok: true,
        value: { rowState: "done", pendingAttention: [] },
      });
      expect(f.adapter.starts).toHaveLength(1);
    },
  );

  test("projects Option C checkoff/blocked counts and retains sm_cycle_inspect context after cleanup", async () => {
    const f = fixture();
    const { createSentryAutoSolveDraft } = await import("../templates/index.js");

    const machine = f.service.createMachine({
      projectId: "project",
      name: "Sentry CTO Test",
      requestId: "create-cto-rpc",
    });

    const draft = createSentryAutoSolveDraft({
      machineId: machine.machineId,
      environmentId: "env_test",
      defaultExecution: {
        providerId: "codex",
        model: "gpt-6.1-sol",
        reasoningLevel: "max",
      },
      initialContext: {
        deliveryMode: "local",
        requireReview: false,
        sentryTriage: "none",
      },
    });

    f.service.saveDraft({
      machineId: machine.machineId,
      expectedRevision: 0,
      document: draft,
      requestId: "save-cto-rpc",
    });

    const version = f.service.publishVersion({
      machineId: machine.machineId,
      expectedRevision: 1,
      requestId: "publish-cto-rpc",
    });

    const inst = await f.service.startInstance({
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "env_test",
      home: { kind: "none" },
      requestId: "start-cto-rpc",
    });

    const completeStep = async (
      expectedStateId: string,
      outcome: string,
      payload: Record<string, string | number | boolean> = {},
    ) => {
      await f.service.tick();
      const inv = f.adapter.starts.at(-1);
      expect(inv?.state.id).toBe(expectedStateId);
      f.adapter.settle(inv!, {
        status: "quiescent",
        confirmedLive: false,
        result: { type: "result", outcome, payload },
      });
      f.advance(35_000);
      await f.service.tick();
      await f.service.tick();
    };

    await completeStep("check-issues", "issue-found", {
      runId: "run_hist_1",
      activeRouteId: "route_1",
      issueKey: "OMNYO-HIST",
      issueId: "101",
      shortId: "OMNYO-HIST",
      issueTitle: "Retained after cleanup",
      issueUrl: "https://sentry.io/issues/101/",
      issueSummary: "Crash in worker.ts:12",
      worktreePath: "/tmp/wt",
      branch: "fix/hist",
      baseBranch: "main",
      baseSha: "a".repeat(40),
      githubRepository: "example/omnyo",
    });

    await completeStep("reproduce", "reproduced", {
      reproEnvironment: "Linux x64",
      reproCommand: "pnpm test worker.test.ts",
      rootCause: "Missing null guard on worker exit.",
    });

    await completeStep("solve", "fixed", {
      commitSha: "c".repeat(40),
      summary: "Guard missing worker exit payload.",
      verificationReport: "All checks green.",
    });

    await completeStep("cleanup", "cleaned");

    const sidebarRes = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: "project" }, ownerRpcContext),
    );

    if (!sidebarRes.ok) throw new Error(sidebarRes.error.message);

    const cycle = sidebarRes.value[0]?.instances[0]?.cycles.find((c) => c.key === "run_hist_1");
    expect(cycle?.completedAt).not.toBeNull();
    expect(cycle?.attentionKind).toBeNull();

    const overviewRes = stateMachinesRpc.sm_cycle_inspect.output.parse(
      await f.handlers.sm_cycle_inspect(
        { instanceId: inst.instanceId, cycleKey: "run_hist_1" },
        ownerRpcContext,
      ),
    );

    if (!overviewRes.ok) throw new Error(overviewRes.error.message);

    expect(overviewRes.value.rowState).toBe("done");
    expect(overviewRes.value.rootCause.summary).toBe("Missing null guard on worker exit.");
    expect(overviewRes.value.reproduction.command).toBe("pnpm test worker.test.ts");
    expect(overviewRes.value.fix.summary).toBe("Guard missing worker exit payload.");
    expect(overviewRes.value.fix.commitSha).toBe("c".repeat(40));
  });

  test("sidebar includes every instance and checkEveryMs beyond the first page", async () => {
    const f = fixture();
    const { machine, version, instance } = await publish(f);

    for (let index = 0; index < 101; index++) {
      await f.service.startInstance({
        machineId: machine.machineId,
        versionId: version.versionId,
        environmentId: "environment",
        home: { kind: "none" },
        requestId: `start-${index}`,
      });
    }

    const result = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: null }, ownerRpcContext),
    );

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value[0]?.instances).toHaveLength(102);
    expect(new Set(result.value[0]?.instances.map((item) => item.instanceId)).size).toBe(102);
    expect(
      result.value[0]?.instances.find((item) => item.instanceId === instance.instanceId),
    ).toMatchObject({
      phase: "waiting",
      checkEveryMs: 300_000,
    });
    expect(f.service.listInstances({ machineId: machine.machineId, limit: 200 })).toHaveLength(100);
  });

  test("sidebar keeps complete thread histories and attention beyond 100 records", async () => {
    const f = fixture();
    const { instance } = await publish(f, agentGraph);
    signal(f.service, instance.instanceId);
    await f.service.tick();
    const invocation = f.adapter.starts[0]!;
    f.adapter.observations.set(invocation.attemptId, {
      status: "running",
      confirmedLive: true,
      threadId: `thread-${invocation.attemptId}`,
      waitingForPerson: {
        threadId: `thread-${invocation.attemptId}`,
        interactionId: "owned-question",
      },
    });
    f.advance();
    await f.service.tick();

    const insertInvocation = f.database.prepare(`
      INSERT INTO sm_invocations
      SELECT ?, instance_id, ?, 'failed', environment_id, 0, 1, due_at,
        json_set(document, '$.invocationId', ?, '$.entryId', ?, '$.owned', json('false'),
          '$.retired', json('true'), '$.status', 'failed', '$.threadId', ?,
          '$.context', json(?), '$.dispatchedAt', ?)
      FROM sm_invocations WHERE id=?
    `);

    const insertAttention = f.database.prepare(`
      INSERT INTO sm_attention
      SELECT ?, instance_id, entry_id, resolved_at,
        json_set(document, '$.attentionId', ?, '$.invocationId', ?)
      FROM sm_attention WHERE id=(SELECT id FROM sm_attention LIMIT 1)
    `);

    for (let index = 0; index < 102; index++) {
      const id = `historic-${index}`;
      insertInvocation.run(
        id,
        id,
        id,
        id,
        `chat-${index}`,
        JSON.stringify({
          runId: "full-run",
          shortId: "ISSUE-1",
          issueTitle: "Complete history",
        }),
        index + 1,
        invocation.invocationId,
      );
      insertAttention.run(`attention-${index}`, `attention-${index}`, id);
    }

    const result = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: null }, ownerRpcContext),
    );

    if (!result.ok) throw new Error(result.error.message);
    const projected = result.value[0]?.instances[0];
    expect(projected?.cycles.find((cycle) => cycle.key === "full-run")?.steps).toHaveLength(102);
    expect(projected?.stepThreadIds).toHaveLength(103);
    expect(projected?.openAttentionCount).toBe(103);
    expect(projected?.openBlockedCount).toBe(103);
    expect(projected?.skippedExceptionCount).toBe(0);
    expect(projected?.cycles.flatMap((cycle) => cycle.steps).some((step) => step.skipped)).toBe(
      false,
    );
    expect(f.service.listInstanceThreadInvocations(instance.instanceId)).toHaveLength(100);
  });

  test("suppresses skipped failures superseded by newer cycles or in-cycle recovery", async () => {
    const f = fixture();
    const { instance } = await publish(f, agentGraph);
    signal(f.service, instance.instanceId);
    await f.service.tick();
    const active = f.adapter.starts[0]!;
    f.adapter.observations.set(active.attemptId, {
      status: "running",
      confirmedLive: true,
      threadId: `thread-${active.attemptId}`,
    });
    f.advance();
    await f.service.tick();

    const insertRow = f.database.prepare(`
      INSERT INTO sm_invocations
      SELECT ?, instance_id, ?, ?, environment_id, 0, 1, due_at,
        json_set(document, '$.invocationId', ?, '$.entryId', ?, '$.attempt', ?, '$.owned', json('false'),
          '$.retired', json('true'), '$.status', ?, '$.threadId', ?,
          '$.context', json(?), '$.dispatchedAt', ?)
      FROM sm_invocations WHERE id=?
    `);

    const seed = (
      id: string,
      status: "failed" | "succeeded",
      runId: string,
      issueKey: string,
      dispatchedAt: number,
      attempt = 1,
    ) => {
      insertRow.run(
        id,
        `ent_${id}`,
        status,
        id,
        `ent_${id}`,
        attempt,
        status,
        `thr_${id}`,
        JSON.stringify({ runId, issueKey, shortId: issueKey, issueTitle: "Fixed bug" }),
        dispatchedAt,
        active.invocationId,
      );
    };

    // Issue 42 failed in cycle 1, then succeeded in cycle 2 -> neither appears as skipped.
    seed("inv_42_old_fail", "failed", "run_42_v1", "OMNYO-42", 10);
    seed("inv_42_new_ok", "succeeded", "run_42_v2", "OMNYO-42", 20);

    // Issue 99 failed in cycle 1 and cycle 2 -> only newest cycle 2 stays skipped.
    seed("inv_99_old_fail", "failed", "run_99_v1", "OMNYO-99", 30);
    seed("inv_99_new_fail", "failed", "run_99_v2", "OMNYO-99", 40);

    // Issue 77 failed on attempt 1 then recovered on attempt 2 in the same cycle -> suppressed.
    seed("inv_77_try1_fail", "failed", "run_77_v1", "OMNYO-77", 50, 1);
    seed("inv_77_try2_ok", "succeeded", "run_77_v1", "OMNYO-77", 60, 2);

    const result = stateMachinesRpc.sm_sidebar_list.output.parse(
      await f.handlers.sm_sidebar_list({ projectId: null }, ownerRpcContext),
    );

    if (!result.ok) throw new Error(result.error.message);
    const projected = result.value[0]?.instances[0];
    expect(projected?.skippedExceptionCount).toBe(1);
    expect(projected?.openBlockedCount).toBe(1);

    const skippedSteps = projected?.cycles
      .flatMap((cycle) => cycle.steps)
      .filter((step) => step.skipped)
      .map((step) => step.invocationId);

    expect(skippedSteps).toEqual(["inv_99_new_fail"]);
  });
});
