import { createHash } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { ImportedWorkflowService } from "../src/imported/service.js";
import { createImportedTextRunner, runBotTextMaintenance } from "../src/imported/provider.js";
import { importedWorkflowRpc, registerImportedWorkflows } from "../src/imported/rpc.js";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const prompt = "Rank only these two observations.";

const input = {
  attemptId: "attempt",
  hostId: "machine",
  model: "codex",
  prompt,
  timeoutMs: 1000,
  maxOutputBytes: 100,
  maintenance: {
    purpose: "ranking",
    route: "pool",
    accountId: crypto.randomUUID(),
    accountRevision: "b".repeat(64),
    slotId: "slot",
    attemptId: "attempt",
    manifestDigest: "c".repeat(64),
    promptDigest: createHash("sha256").update(prompt).digest("hex"),
  },
} as const;

const result = { ok: true, attemptId: "attempt", text: '{"order":["b","a"]}' };

function setup(available = true, response: typeof result & { tools?: string[] } = result) {
  const calls: unknown[] = [];

  const host = createFakePluginHost({
    pluginId: "state-machines",
    sdk: {
      plugins: {
        callRpc(request) {
          calls.push(request);

          if (request.method === "workflowModelCapabilities")
            return available
              ? { available }
              : { available, code: "allowance_unavailable", message: "unknown" };

          return response;
        },
      },
    },
  });

  hosts.push(host);

  return {
    host,
    calls,
    run: (request: Parameters<typeof runBotTextMaintenance>[1] = input) =>
      runBotTextMaintenance(host.api, request, new AbortController().signal),
  };
}

test("binds the capability and one text request to the same reviewed account and slot", async () => {
  const { calls, run } = setup();
  expect(await run()).toEqual(result);
  expect(calls).toMatchObject([
    {
      pluginId: "provider-codex",
      method: "workflowModelCapabilities",
      input: { maintenance: input.maintenance },
    },
    { pluginId: "provider-codex", method: "workflowModelComplete", input },
  ]);
});

test("the registered operation requires Automations as the verified caller", async () => {
  const { host, calls } = setup();
  const api = host.api;
  registerImportedWorkflows(
    api,
    new ImportedWorkflowService(api.storage.database(), createImportedTextRunner(api)),
  );

  const invoke = (pluginId: string) =>
    host.harness.callRpc("bot_text_maintenance", input, {
      experimental_caller: { kind: "plugin", pluginId },
    });

  await expect(invoke("memory")).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect(await invoke("automations")).toEqual(result);
});

test("unknown allowance denies before completion", async () => {
  const { calls, run } = setup(false);
  expect(await run()).toMatchObject({ ok: false, code: "allowance_unavailable" });
  expect(calls).toHaveLength(1);
});

test("the maintenance operation only takes pinned, bounded text", async () => {
  const schema = importedWorkflowRpc.bot_text_maintenance.input;

  for (const change of [
    { tools: [] },
    { providerId: "claude-code" },
    { prompt: "x".repeat(8001) },
    { maintenance: undefined },
    { maintenance: { ...input.maintenance, route: "native" } },
  ])
    expect(schema.safeParse({ ...input, ...change }).success).toBe(false);
  const { calls, run } = setup();
  await expect(run({ ...input, prompt: "changed" })).rejects.toThrow();
  await expect(run({ ...input, attemptId: "replay" })).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test.each([
  { ...result, tools: ["shell"] },
  { ...result, attemptId: "other" },
  { ...result, text: "x".repeat(101) },
])("rejects an unbound or non-text reply", async (reply) => {
  await expect(setup(true, reply).run()).rejects.toThrow();
});
