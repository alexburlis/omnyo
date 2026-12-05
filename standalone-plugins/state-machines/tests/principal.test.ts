import { afterEach, expect, it } from "vitest";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import plugin from "../server.js";
import { createStateMachineRpcHandlers } from "../src/rpc.js";
import { stateMachinesRpc } from "../src/contracts/rpc.js";
import { setup, publish, agentGraph } from "./runtime-fixtures.js";
import { createLocalCheckLoop } from "../templates/index.js";

const fixtures: ReturnType<typeof setup>[] = [];

const hosts: FakePluginHost[] = [];

const owner = { userId: "local-owner", role: "owner" } as const;

const member = { userId: "member-a", role: "member" } as const;

const admin = { userId: "admin-a", role: "admin" } as const;

function context(user = member): ExperimentalPluginRpcHandlerContext {
  return {
    experimental_caller: { kind: "client" },
    experimental_callerUser: user,
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
  };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();

  for (const fixture of fixtures.splice(0)) fixture.database.close();
});

it("runs an owned member budget through an injected adapter while denying other users", async () => {
  const f = setup();
  fixtures.push(f);
  const actor = { kind: "client", principal: { ...member, callerSurface: "app" } } as const;

  const machine = f.service.createMachine(
    { projectId: "project", name: "Private repair", requestId: "create" },
    actor,
  );

  const graph = agentGraph(
    createLocalCheckLoop({ machineId: machine.machineId, environmentId: "environment" }),
  );

  graph.transitions.push({
    id: "tr_repair_budget",
    from: "check",
    to: "needs-person",
    priority: 10,
    guard: null,
    contextPatch: [],
    trigger: { kind: "budget-exhausted" },
  });
  f.service.saveDraft(
    { machineId: machine.machineId, expectedRevision: 0, document: graph, requestId: "save" },
    actor,
  );

  const version = f.service.publishVersion(
    { machineId: machine.machineId, expectedRevision: 1, requestId: "publish" },
    actor,
  );

  const started = await f.service.startInstance(
    {
      machineId: machine.machineId,
      versionId: version.versionId,
      environmentId: "environment",
      home: { kind: "none" },
      requestId: "start",
    },
    actor,
  );

  const event = f.service
    .eventCatalog({ instanceId: started.instanceId }, actor)
    .find((item) => item.eventType === "check.requested")!;

  const signal = {
    instanceId: started.instanceId,
    entryId: started.entryId,
    subscriptionId: event.subscriptionId,
    epoch: event.epoch,
    sourceId: "fixture",
    eventId: "owned-event",
    subject: "fixture",
    type: event.eventType,
    payload: {},
  };

  for (const user of [{ userId: "member-b", role: "member" }, admin] as const) {
    const other = { kind: "client", principal: { ...user, callerSurface: "app" } } as const;
    expect(() => f.service.signalInstance(signal, other)).toThrow("Instance not found");
    expect(() => f.service.inspectInstance({ instanceId: started.instanceId }, other)).toThrow(
      "Instance not found",
    );
  }

  f.service.signalInstance(signal, actor);
  await f.service.tick();
  expect(f.adapter.starts).toHaveLength(1);
  expect(f.adapter.starts[0]?.principal).toEqual(actor.principal);
  expect(f.service.inspectInstance({ instanceId: started.instanceId }, actor).budgets).toEqual([
    expect.objectContaining({ used: 1 }),
  ]);
});

it("isolates private machines, idempotency receipts, triggers and budgets by authenticated user", async () => {
  const f = setup();
  fixtures.push(f);
  const { machine, instance } = await publish(f);
  const catalog = f.service.eventCatalog({ instanceId: instance.instanceId })[0]!;
  const handlers = createStateMachineRpcHandlers(f.service, { listEnvironments: async () => [] });
  expect(await handlers.sm_machine_list({ projectId: null, limit: 100 })).toMatchObject({
    ok: false,
    error: { code: "FORBIDDEN" },
  });

  for (const user of [member, admin]) {
    const caller = { ...context(), experimental_callerUser: user };
    expect(await handlers.sm_machine_list({ projectId: null, limit: 100 }, caller)).toEqual({
      ok: true,
      value: [],
    });

    for (const operation of [
      () => handlers.sm_machine_draft_get({ machineId: machine.machineId }, caller),
      () => handlers.sm_instance_inspect({ instanceId: instance.instanceId }, caller),
      () =>
        handlers.sm_instance_start(
          {
            machineId: machine.machineId,
            versionId: instance.versionId,
            environmentId: "environment",
            context: {},
            requestId: "start",
          },
          caller,
        ),
      () => handlers.sm_events_catalog({ instanceId: instance.instanceId }, caller),
      () =>
        handlers.sm_instance_signal(
          {
            instanceId: instance.instanceId,
            entryId: instance.entryId,
            subscriptionId: catalog.subscriptionId,
            epoch: catalog.epoch,
            eventType: catalog.eventType,
            payload: {},
            requestId: "foreign-signal",
          },
          caller,
        ),
      () =>
        handlers.sm_machine_publish(
          { machineId: machine.machineId, expectedRevision: 1, requestId: "publish", note: "" },
          caller,
        ),
      () =>
        handlers.sm_instance_control(
          {
            instanceId: instance.instanceId,
            expectedControlRevision: 0,
            operation: { kind: "resume" },
            requestId: "control",
          },
          caller,
        ),
    ])
      expect(await operation()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  }

  const input = {
    projectId: "project",
    name: "Private",
    description: "",
    template: "blank" as const,
    requestId: "same-key",
  };

  const first = await handlers.sm_machine_create(input, context());

  const second = await handlers.sm_machine_create(input, {
    ...context(),
    experimental_callerUser: owner,
  });

  expect(first.ok && second.ok && first.value.machineId !== second.value.machineId).toBe(true);
  expect(f.adapter.starts).toHaveLength(0);
});

it("denies missing client principals and team execution before any owner SDK side effect", async () => {
  const host = createFakePluginHost({ pluginId: "state-machines" });
  hosts.push(host);
  await plugin(host.api);

  const input = {
    projectId: "project",
    name: "Private",
    description: "",
    template: "local-check-loop",
    environmentId: "environment",
    requestId: "create",
  };

  expect(await host.harness.behavior.callRpc("sm_machine_create", input)).toMatchObject({
    ok: false,
    error: { code: "FORBIDDEN" },
  });

  const created = await host.harness.behavior.callRpc("sm_machine_create", input, {
    experimental_callerUser: member,
    callerSurface: "app",
  });

  expect(created).toMatchObject({ ok: true });
  const parsed = stateMachinesRpc.sm_machine_create.output.parse(created);

  if (!parsed.ok) throw new Error(parsed.error.message);

  const published = stateMachinesRpc.sm_machine_publish.output.parse(
    await host.harness.behavior.callRpc(
      "sm_machine_publish",
      { machineId: parsed.value.machineId, expectedRevision: 0, note: "", requestId: "publish" },
      { experimental_callerUser: member, callerSurface: "app" },
    ),
  );

  if (!published.ok) throw new Error(published.error.message);
  expect(
    await host.harness.behavior.callRpc(
      "sm_instance_start",
      {
        machineId: parsed.value.machineId,
        versionId: published.value.versionId,
        environmentId: "environment",
        context: {},
        requestId: "start",
      },
      { experimental_callerUser: member, callerSurface: "app" },
    ),
  ).toMatchObject({ ok: false, error: { code: "CAPABILITY_UNAVAILABLE" } });

  const denied = await host.harness.behavior.callRpc(
    "sm_environment_list",
    { projectId: "project" },
    { experimental_callerUser: member, callerSurface: "app" },
  );

  expect(denied).toMatchObject({ ok: false, error: { code: "CAPABILITY_UNAVAILABLE" } });
  expect(host.harness.sdk.callsTo("environments.list")).toHaveLength(0);
  expect(host.harness.sdk.callsTo("environments.get")).toHaveLength(0);
  expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  host.harness.experimental_setThreadOwner("member-chat", member.userId);
  host.harness.experimental_setTeamMembers([
    { ...member, displayName: "Member", handle: "member", avatarUrl: null, githubLogin: null },
  ]);

  const list = await host.harness.behavior.callAgentTool(
    "omnyo_state_machines",
    { operation: "list", projectId: "project" },
    { threadId: "member-chat", projectId: "project" },
  );

  expect(JSON.parse(String(list))).toEqual([
    expect.objectContaining({ machineId: parsed.value.machineId }),
  ]);
  host.harness.experimental_setThreadOwner("unknown-chat", null);
  await expect(
    host.harness.behavior.callAgentTool(
      "omnyo_state_machines",
      { operation: "list", projectId: "project" },
      { threadId: "unknown-chat", projectId: "project" },
    ),
  ).rejects.toThrow("FORBIDDEN");
});

it("keeps the trusted Sentry service owner-bound and records its surface on execution", async () => {
  const f = setup();
  fixtures.push(f);
  const { instance } = await publish(f);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId })).toMatchObject({
    principal: { userId: "local-owner", role: "owner" },
  });
  const handlers = createStateMachineRpcHandlers(f.service, { listEnvironments: async () => [] });

  const caller = {
    ...context(),
    experimental_caller: { kind: "plugin" as const, pluginId: "sentry" },
    experimental_callerUser: null,
    callerSurface: "plugin" as const,
  };

  expect(
    await handlers.sm_instance_inspect({ instanceId: instance.instanceId }, caller),
  ).toMatchObject({ ok: true });
});

it("keeps legacy owner records and create receipts private without duplicating them", async () => {
  const f = setup();
  fixtures.push(f);
  const { machine, instance } = await publish(f);
  f.database
    .prepare("UPDATE sm_machines SET document=json_remove(document,'$.ownerUserId') WHERE id=?")
    .run(machine.machineId);
  f.database
    .prepare("UPDATE sm_instances SET document=json_remove(document,'$.principal') WHERE id=?")
    .run(instance.instanceId);
  expect(
    f.service.createMachine({ projectId: "project", name: "Fixture", requestId: "create" })
      .machineId,
  ).toBe(machine.machineId);
  expect(f.service.inspectInstance({ instanceId: instance.instanceId }).principal).toEqual({
    userId: "local-owner",
    role: "owner",
    callerSurface: "plugin",
  });
  expect(() =>
    f.service.inspectInstance(
      { instanceId: instance.instanceId },
      { kind: "client", principal: { ...member, callerSurface: "app" } },
    ),
  ).toThrow("Instance not found");
});
