import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import plugin from "../server.js";

const hosts: FakePluginHost[] = [];

const owner = { userId: "local-owner", role: "owner" } as const;

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

it("loads through the public plugin host and restricts a worker to its result tool", async () => {
  const host = createFakePluginHost({
    pluginId: "state-machines",
    agentSkillIds: ["state-machines"],
  });

  hosts.push(host);
  await plugin(host.api);

  const worker = await host.harness.behavior.resolveAgentConfiguration(
    makePluginAgentConfigurationContext({
      pluginMetadata: {
        stateMachineWorker: 1,
        instanceId: "ins_test",
        entryId: "ent_test",
        invocationId: "inv_test",
        attemptId: "try_test",
        generation: 1,
        specHash: "a".repeat(64),
      },
    }),
  );

  expect(worker.tools.map((tool) => tool.name)).toEqual(["omnyo_state_machine_result"]);
  expect(worker.skills).toEqual([]);
  await expect(
    host.harness.behavior.callAgentTool(
      "omnyo_state_machine_result",
      JSON.parse('{"outcome":"ok","payload":{"__proto__":{"x":1}}}'),
    ),
  ).rejects.toThrow("Expected a JSON object");
});

it("scopes omnyo_state_machines tool strictly to context.projectId and rejects cross-project operations", async () => {
  const host = createFakePluginHost({
    pluginId: "state-machines",
    agentSkillIds: ["state-machines"],
    sdk: {
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => ({
          id: environmentId,
          projectId: "proj-a",
          hostId: "host-a",
          path: "/workspace",
          managed: false,
          status: "ready",
          lifecycle: { phase: "active", retireAt: null },
        }),
      },
      threads: {
        spawn: async () => ({ id: "thr_home_a" }),
      },
    },
  });

  hosts.push(host);
  await plugin(host.api);

  const created = z
    .object({ ok: z.literal(true), value: z.object({ machineId: z.string() }) })
    .parse(
      await host.harness.behavior.callRpc(
        "sm_machine_create",
        {
          projectId: "proj-a",
          name: "Project A Loop",
          description: "",
          template: "local-check-loop",
          environmentId: "env-a",
          requestId: "req-create-a",
        },
        { experimental_callerUser: owner, callerSurface: "app" },
      ),
    );

  const published = z
    .object({ ok: z.literal(true), value: z.object({ versionId: z.string() }) })
    .parse(
      await host.harness.behavior.callRpc(
        "sm_machine_publish",
        {
          machineId: created.value.machineId,
          expectedRevision: 0,
          note: "v1",
          requestId: "req-pub-a",
        },
        { experimental_callerUser: owner, callerSurface: "app" },
      ),
    );

  const started = z
    .object({ ok: z.literal(true), value: z.object({ instanceId: z.string() }) })
    .parse(
      await host.harness.behavior.callRpc(
        "sm_instance_start",
        {
          machineId: created.value.machineId,
          versionId: published.value.versionId,
          environmentId: "env-a",
          context: {},
          requestId: "req-start-a",
        },
        { experimental_callerUser: owner, callerSurface: "app" },
      ),
    );

  const ownList = JSON.parse(
    String(
      await host.harness.behavior.callAgentTool(
        "omnyo_state_machines",
        { operation: "list", projectId: "proj-a" },
        { projectId: "proj-a", threadId: "thr_home_a" },
      ),
    ),
  );

  expect(ownList).toHaveLength(1);

  await expect(
    host.harness.behavior.callAgentTool(
      "omnyo_state_machines",
      { operation: "list", projectId: "proj-a" },
      { projectId: "proj-b" },
    ),
  ).rejects.toThrow(/SCOPE_MISMATCH/u);

  await expect(
    host.harness.behavior.callAgentTool(
      "omnyo_state_machines",
      { operation: "inspect", instanceId: started.value.instanceId },
      { projectId: "proj-b" },
    ),
  ).rejects.toThrow(/SCOPE_MISMATCH/u);

  await expect(
    host.harness.behavior.callAgentTool(
      "omnyo_state_machines",
      {
        operation: "pause",
        instanceId: started.value.instanceId,
        expectedControlRevision: 0,
        requestId: "req-pause-b",
      },
      { projectId: "proj-b" },
    ),
  ).rejects.toThrow(/SCOPE_MISMATCH/u);
});

it("runs CLI commands locally with client authority instead of self-RPC rejection", async () => {
  const host = createFakePluginHost({
    pluginId: "state-machines",
    agentSkillIds: ["state-machines"],
  });

  hosts.push(host);
  await plugin(host.api);

  const listed = await host.harness.behavior.runCli(["list", "--json"], {
    experimental_callerUser: owner,
  });

  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout)).toEqual({ ok: true, value: [] });

  const attention = await host.harness.behavior.runCli(["attention", "--json"], {
    experimental_callerUser: owner,
  });

  expect(attention.exitCode).toBe(0);
  expect(JSON.parse(attention.stdout)).toEqual({ ok: true, value: [] });
});
