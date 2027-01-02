import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import { createOmnyoStateMachineAdapter } from "../src/actions/omnyo-adapter.js";
import { commandSpecSchema } from "../src/contracts/host.js";
import type { ActionInvocation } from "../src/runtime/adapter.js";
import { createLocalCheckLoop } from "../templates/index.js";

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

function invocation(): ActionInvocation {
  const state = createLocalCheckLoop({
    machineId: "mch_test",
    environmentId: "env_test",
  }).states.find((state) => state.kind === "command");

  if (!state || state.kind !== "command") throw new Error("Missing command fixture");

  return {
    instanceId: "ins_test",
    entryId: "ent_test",
    invocationId: "inv_test",
    attemptId: "try_test",
    generation: 1,
    specHash: "a".repeat(64),
    projectId: "proj_test",
    environmentId: "env_test",
    state,
    context: {},
    dispatchedAt: Date.now(),
    deadlineAt: Date.now() + 60000,
    threadId: null,
    attempt: 1,
    homeThreadId: null,
  };
}

const target = {
  projectId: "proj_test",
  hostId: "host_original",
  path: "/workspace",
  managed: false,
  lifecycle: { phase: "active", retireAt: null },
};

type HostOptions = NonNullable<Parameters<typeof createFakePluginHost>[0]>;

function makeAdapter(
  sdk: HostOptions["sdk"] = {},
  experimental_callHostRpc?: HostOptions["experimental_callHostRpc"],
) {
  const host = createFakePluginHost({
    pluginId: "state-machines",
    sdk: { environments: { get: () => target }, ...sdk },
    experimental_callHostRpc,
  });

  hosts.push(host);

  return { host, adapter: createOmnyoStateMachineAdapter(host.api) };
}

function codexProviders() {
  return {
    list: () => [{ id: "codex", available: true, capabilities: { permissionModes: ["auto"] } }],
    models: () => ({
      modelLoadError: null,
      models: [
        {
          id: "model",
          model: "model",
          supportedReasoningEfforts: [{ reasoningEffort: "high" }],
        },
      ],
    }),
  };
}

function workerMetadata(request: ActionInvocation) {
  return {
    stateMachineWorker: 1,
    instanceId: request.instanceId,
    entryId: request.entryId,
    invocationId: request.invocationId,
    attemptId: request.attemptId,
    generation: request.generation,
    specHash: request.specHash,
  };
}

function commandOutcome(
  request: ActionInvocation,
  overrides: {
    status?: string;
    finishedAt?: number | null;
    exitCode?: number | null;
    reason?: string | null;
    quiescent?: boolean;
    bytes?: number;
  } = {},
) {
  return {
    attemptId: request.attemptId,
    specHash: request.specHash,
    status: "uncertain",
    pid: 100,
    startedAt: Date.now(),
    finishedAt: Date.now(),
    exitCode: null,
    reason: null,
    quiescent: true,
    bytes: 0,
    ...overrides,
  };
}

function agentInvocation(): ActionInvocation {
  return {
    ...invocation(),
    threadId: "thr_owned",
    state: {
      id: "agent",
      title: "Agent",
      subtitle: "",
      kind: "agent",
      deadlineMs: 60000,
      maxAttempts: 1,
      effect: "local-read",
      effectTarget: "env_test",
      annotations: { category: null },
      action: {
        prompt: "Check",
        execution: { providerId: "codex", model: "model", reasoningLevel: "high" },
        permissionMode: "auto",
        environmentId: "env_test",
        result: { outcomes: [{ name: "ok", fields: [] }] },
      },
    },
  };
}

describe("Omnyo action adapter boundaries", () => {
  it("uses only the selected machine's start guard, not general utilization", async () => {
    let startPressure: string | null = null;

    const { host, adapter } = makeAdapter({
      hosts: {
        health: () => ({
          hosts: [
            { hostId: "other", startPressure: "Sustained CPU saturation" },
            { hostId: target.hostId, status: "busy", startPressure },
          ],
        }),
        get: () => ({ name: "Release Mac" }),
      },
    });

    expect(await adapter.agentAdmission!(agentInvocation())).toBeNull();
    startPressure = "Sustained CPU saturation";
    expect(await adapter.agentAdmission!(agentInvocation())).toContain("Release Mac is busy");
    expect(host.harness.sdk.callsTo("hosts.get")).toEqual([[{ hostId: target.hostId }]]);
    expect(host.harness.sdk.callsTo("threads.spawn")).toEqual([]);
  });

  it.each([false, true])(
    "returns a refused launch even after reopening a home chat (%s)",
    async (archived) => {
      const request = { ...agentInvocation(), threadId: null, homeThreadId: "thr_home" };
      let first = archived;

      const { host, adapter } = makeAdapter({
        providers: codexProviders(),
        threads: {
          get: () => makeThreadResponse({ id: "thr_home", projectId: request.projectId }),
          unarchive: () => ({ ok: true }),
          spawn: () => {
            if (first) {
              first = false;
              throw Object.assign(new Error("Archived"), { code: "parent_thread_archived" });
            }

            throw Object.assign(new Error("Localized message"), {
              status: 503,
              code: "machine_busy",
              body: { code: "machine_busy", retryable: true },
            });
          },
        },
      });

      expect(await adapter.start(request)).toMatchObject({ status: "machine-busy" });
      expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(archived ? 2 : 1);
      expect(
        host.api.storage
          .database()
          .prepare("SELECT 1 FROM sm_action_bindings WHERE attempt_id=?")
          .get(request.attemptId),
      ).toBeUndefined();
    },
  );

  it.each([
    {},
    { status: 503, code: "other", body: { code: "other", retryable: true } },
    { status: 503, code: "machine_busy", body: { code: "machine_busy", retryable: false } },
    { status: 409, code: "machine_busy", body: { code: "machine_busy", retryable: true } },
  ])("does not infer non-execution from an ambiguous spawn (%o)", async (details) => {
    const error = Object.assign(new Error("machine_busy: Sustained CPU saturation"), details);

    const { adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        spawn: () => {
          throw error;
        },
      },
    });

    await expect(adapter.start({ ...agentInvocation(), threadId: null })).rejects.toBe(error);
  });

  it("rejects team invocation principals before owner SDK, host or standing integration use", async () => {
    const { host, adapter } = makeAdapter();

    const request = {
      ...invocation(),
      principal: { userId: "member-a", role: "member", callerSurface: "agent" } as const,
    };

    await expect(adapter.authorize!(request)).rejects.toThrow("caller-scoped SDK");
    await expect(adapter.start(request)).rejects.toThrow("caller-scoped SDK");
    await expect(adapter.inspect(request)).rejects.toThrow("caller-scoped SDK");
    await expect(adapter.cancel(request)).rejects.toThrow("caller-scoped SDK");
    expect(host.harness.sdk.callsTo("plugins.callRpc")).toHaveLength(0);
    expect(host.harness.sdk.callsTo("environments.get")).toHaveLength(0);
    expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("pins the exact selected execution and default service tier when starting an agent", async () => {
    const request = agentInvocation();
    request.threadId = null;

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        spawn: () => makeThreadResponse({ id: "thr_spawned", projectId: request.projectId }),
      },
    });

    expect(await adapter.start(request)).toMatchObject({
      status: "running",
      threadId: "thr_spawned",
    });
    const calls = host.harness.sdk.callsTo("threads.spawn");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toMatchObject({
      providerId: "codex",
      model: "model",
      reasoningLevel: "high",
      permissionMode: "auto",
      serviceTier: "default",
      environment: { type: "reuse", environmentId: "env_test" },
    });
  });

  it("runs an agent step of a run with a home chat in a visible chat nested under it", async () => {
    const request = { ...agentInvocation(), threadId: null, attempt: 2, homeThreadId: "thr_home" };

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        get: () => makeThreadResponse({ id: "thr_home", projectId: request.projectId }),
        spawn: () => makeThreadResponse({ id: "thr_step", projectId: request.projectId }),
      },
    });

    await adapter.start(request);

    expect(host.harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      visibility: "visible",
      parentThreadId: "thr_home",
      title: "Agent · try 2",
    });
  });

  it("unarchives an archived home chat before spawning a visible step chat", async () => {
    const request = { ...agentInvocation(), threadId: null, attempt: 1, homeThreadId: "thr_home" };
    const order: string[] = [];

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        get: () =>
          makeThreadResponse({
            id: "thr_home",
            projectId: request.projectId,
            archivedAt: 1_796_000_000_000,
          }),
        unarchive: () => {
          order.push("unarchive");

          return { ok: true };
        },
        spawn: () => {
          order.push("spawn");

          return makeThreadResponse({ id: "thr_step", projectId: request.projectId });
        },
      },
    });

    expect(await adapter.start(request)).toMatchObject({
      status: "running",
      threadId: "thr_step",
    });
    expect(order).toEqual(["unarchive", "spawn"]);
    expect(host.harness.sdk.callsTo("threads.unarchive")).toEqual([[{ threadId: "thr_home" }]]);
  });

  it("retries spawning a step chat once if the home chat was concurrently archived", async () => {
    const request = { ...agentInvocation(), threadId: null, attempt: 1, homeThreadId: "thr_home" };
    let spawnCount = 0;

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        get: () => makeThreadResponse({ id: "thr_home", projectId: request.projectId }),
        unarchive: () => ({ ok: true }),
        spawn: () => {
          spawnCount += 1;

          if (spawnCount === 1) {
            throw Object.assign(new Error("Parent thread is invalid"), {
              code: "parent_thread_invalid",
              details: { reason: "archived", subject: "parent" },
            });
          }

          return makeThreadResponse({ id: "thr_step_retry", projectId: request.projectId });
        },
      },
    });

    expect(await adapter.start(request)).toMatchObject({
      status: "running",
      threadId: "thr_step_retry",
    });
    expect(spawnCount).toBe(2);
    expect(host.harness.sdk.callsTo("threads.unarchive")).toEqual([[{ threadId: "thr_home" }]]);
  });

  it("creates a visible home chat that names its run and rejects unusable home chats", async () => {
    const { host, adapter } = makeAdapter({
      threads: {
        spawn: () => makeThreadResponse({ id: "thr_home", projectId: "proj_test" }),
        list: (input) =>
          input?.threadIds?.[0] === "thr_hidden"
            ? [
                makeThreadResponse({
                  id: "thr_hidden",
                  projectId: "proj_test",
                  visibility: "hidden",
                }),
              ]
            : input?.threadIds?.[0] === "thr_elsewhere"
              ? [makeThreadResponse({ id: "thr_elsewhere", projectId: "proj_other" })]
              : [],
      },
    });

    expect(
      await adapter.createHomeThread({
        instanceId: "ins_test",
        projectId: "proj_test",
        environmentId: "env_test",
        machineName: "Sentry fix · OMNYO-M",
        requestId: "start-1",
      }),
    ).toEqual({ threadId: "thr_home" });
    const home = host.harness.sdk.callsTo("threads.spawn")[0]?.[0];

    expect(home).toMatchObject({
      projectId: "proj_test",
      visibility: "visible",
      title: "Sentry fix · OMNYO-M",
      pluginMetadata: { stateMachineHome: 1, instanceId: "ins_test", requestId: "start-1" },
      experimental_idle: true,
      experimental_quiet: true,
    });
    expect(home).not.toHaveProperty("prompt");
    expect(
      await adapter.homeThreadProblem({ projectId: "proj_test", threadId: "thr_hidden" }),
    ).toMatch(/visible chat/);
    expect(
      await adapter.homeThreadProblem({ projectId: "proj_test", threadId: "thr_elsewhere" }),
    ).toMatch(/machine's project/);
    expect(
      await adapter.homeThreadProblem({ projectId: "proj_test", threadId: "thr_missing" }),
    ).toMatch(/isn't archived/);
  });

  it("forwards non-interactive execution options when creating a home chat", async () => {
    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        spawn: () => makeThreadResponse({ id: "thr_home", projectId: "proj_test" }),
      },
    });

    await adapter.createHomeThread({
      instanceId: "ins_test",
      projectId: "proj_test",
      environmentId: "env_test",
      machineName: "Sentry Auto-Solve",
      requestId: "start-exec",
      execution: {
        providerId: "codex",
        model: "model",
        reasoningLevel: "high",
      },
    });

    expect(host.harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      providerId: "codex",
      model: "model",
      reasoningLevel: "high",
      serviceTier: "default",
    });
  });

  it("falls back to the first non-interactive provider when home chat execution is omitted or interactive-only", async () => {
    const { host, adapter } = makeAdapter({
      providers: {
        list: () => [
          {
            id: "acp-antigravity",
            available: true,
            capabilities: { interactiveOnly: true },
          },
          {
            id: "codex",
            available: true,
            capabilities: { interactiveOnly: false },
          },
        ],
      },
      threads: {
        spawn: () => makeThreadResponse({ id: "thr_home", projectId: "proj_test" }),
      },
    });

    await adapter.createHomeThread({
      instanceId: "ins_test",
      projectId: "proj_test",
      environmentId: "env_test",
      machineName: "Sentry Auto-Solve",
      requestId: "start-omit",
    });

    await adapter.createHomeThread({
      instanceId: "ins_test",
      projectId: "proj_test",
      environmentId: "env_test",
      machineName: "Sentry Auto-Solve",
      requestId: "start-interactive",
      execution: {
        providerId: "acp-antigravity",
        model: "gemini-3.1-pro-high",
        reasoningLevel: "high",
      },
    });

    const calls = host.harness.sdk.callsTo("threads.spawn");
    expect(calls[0]?.[0]).toMatchObject({ providerId: "codex" });
    expect(calls[1]?.[0]).toMatchObject({ providerId: "codex" });
    expect(calls[1]?.[0]).not.toHaveProperty("model");
  });

  it.each([
    ["catalog", "model catalog", { code: "timeout", providerId: "codex", detail: null }],
    ["model", "selected model", null],
    ["effort", "reasoning level", null],
  ] as const)(
    "rejects an unavailable %s before dispatch",
    async (failure, reason, modelLoadError) => {
      const { host, adapter } = makeAdapter({
        threads: { list: () => [] },
        providers: {
          ...codexProviders(),
          models: () => ({
            modelLoadError,
            models:
              failure === "model"
                ? []
                : [
                    {
                      id: "model",
                      model: "model",
                      supportedReasoningEfforts: [
                        { reasoningEffort: failure === "effort" ? "low" : "high" },
                      ],
                    },
                  ],
          }),
        },
      });

      const request = { ...agentInvocation(), threadId: null };
      const result = await adapter.start(request);
      expect(result).toMatchObject({
        status: "quiescent",
        reason: expect.stringContaining(reason),
        result: { type: "failed", payload: { stage: "agent-preflight" } },
        retrySafe: false,
      });
      expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
      await adapter.retire!({ ...request, candidate: result.result });
      expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(0);
    },
  );

  it("reports a rejected catalog request before starting any worker", async () => {
    const { host, adapter } = makeAdapter({
      providers: {
        ...codexProviders(),
        models: () => {
          throw new Error("transport");
        },
      },
    });

    const result = await adapter.start({ ...agentInvocation(), threadId: null });
    expect(result).toMatchObject({
      status: "quiescent",
      result: { type: "failed" },
      reason: expect.stringContaining("capability lookup failed"),
      retrySafe: false,
    });
    expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("reports a home-chat preparation failure as agent-preflight instead of throwing uncertain", async () => {
    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        get: () => {
          throw new Error("home thread lookup failed");
        },
      },
    });

    const result = await adapter.start({
      ...agentInvocation(),
      threadId: null,
      homeThreadId: "thr_home_broken",
    });

    expect(result).toMatchObject({
      status: "quiescent",
      confirmedLive: false,
      result: { type: "failed", payload: { stage: "agent-preflight" } },
      reason: expect.stringContaining("could not prepare home chat before launch"),
      retrySafe: false,
    });
    expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("keeps a lost spawn uncertain and requires a binding and unambiguous worker metadata", async () => {
    const request = { ...agentInvocation(), threadId: null };
    let conflict = false;

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        spawn: () => {
          throw new Error("Lost spawn response");
        },
        list: (input) =>
          conflict && input?.archived
            ? [
                makeThreadResponse({
                  id: "thr_conflict",
                  projectId: request.projectId,
                  originPluginId: "state-machines",
                }),
              ]
            : [],
        experimental_listPluginMetadata: () => ({
          threads: [
            {
              threadId: "thr_conflict",
              metadata: { ...workerMetadata(request), generation: request.generation + 1 },
            },
          ],
        }),
      },
    });

    await expect(adapter.inspect(request)).rejects.toThrow();
    await expect(adapter.start(request)).rejects.toThrow("Lost spawn response");
    await expect(adapter.inspect(request)).resolves.toMatchObject({ status: "not-found" });
    await expect(adapter.retire!(request)).rejects.toThrow("INVOCATION_UNCERTAIN");
    conflict = true;
    await expect(adapter.inspect(request)).rejects.toThrow("SCOPE_MISMATCH");
    expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
  });

  it("adopts an exact archived worker after a lost spawn response without spawning again", async () => {
    const request = agentInvocation();
    request.threadId = null;

    const thread = makeThreadResponse({
      id: "thr_archived",
      projectId: request.projectId,
      originPluginId: "state-machines",
      archivedAt: Date.now(),
    });

    const { host, adapter } = makeAdapter({
      threads: {
        list: (input) => (input?.archived ? [thread] : []),
        get: () => thread,
        experimental_listPluginMetadata: () => ({
          threads: [{ threadId: thread.id, metadata: workerMetadata(request) }],
        }),
        timeline: () => ({ activeWorkflows: [], activeBackgroundCommands: [] }),
        interactions: { list: () => [] },
        events: { list: () => [{ type: "turn/completed" }] },
      },
    });

    expect(await adapter.inspect(request)).toMatchObject({
      status: "quiescent",
      threadId: "thr_archived",
    });
    expect(host.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("requires a completed worker turn and drained queues before reporting agent quiescence", async () => {
    const request = agentInvocation();
    let queued = 0;
    let backgrounds: { id: string }[] = [];
    let completed = false;
    let providerFailed = false;
    let questions: { id: string; status: string }[] = [];

    const { adapter } = makeAdapter({
      threads: {
        get: () =>
          makeThreadResponse({
            id: "thr_owned",
            projectId: request.projectId,
            originPluginId: "state-machines",
            queuedMessageCount: queued,
          }),
        getPluginMetadata: () => workerMetadata(request),
        timeline: () => ({ activeWorkflows: [], activeBackgroundCommands: backgrounds }),
        interactions: { list: () => questions },
        events: {
          list: () =>
            completed ? [{ type: providerFailed ? "provider/error" : "turn/completed" }] : [],
        },
      },
    });

    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: false,
    });
    questions = [{ id: "question_exact", status: "pending" }];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
      waitingForPerson: { threadId: "thr_owned", interactionId: "question_exact" },
    });
    questions = [];
    completed = true;
    queued = 1;
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
    });
    queued = 0;
    backgrounds = [{ id: "background-owned" }];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
    });
    backgrounds = [];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "quiescent",
      confirmedLive: false,
      result: { type: "no-result" },
    });
    providerFailed = true;
    expect(await adapter.inspect(request)).toMatchObject({
      status: "quiescent",
      result: { type: "failed" },
    });
  });

  it("extracts detailed provider/error text when turn/completed precedes or follows it within limit 5 and prefixes subject titles", async () => {
    const request = {
      ...agentInvocation(),
      threadId: null,
      attempt: 1,
      homeThreadId: "thr_home",
      context: { shortId: "OMNYO-N", runId: "asrun_n1" },
    };

    const { host, adapter } = makeAdapter({
      providers: codexProviders(),
      threads: {
        get: ({ threadId }: { threadId: string }) => {
          const response = makeThreadResponse({
            id: threadId,
            projectId: request.projectId,
          });

          if (threadId === "thr_step_n") response.originPluginId = "state-machines";

          return response;
        },
        getPluginMetadata: () => workerMetadata(request),
        spawn: () => makeThreadResponse({ id: "thr_step_n", projectId: request.projectId }),
        events: {
          list: () => [
            {
              type: "turn/completed",
              data: { status: "failed", error: { message: "Provider error" } },
            },
            {
              type: "provider/error",
              data: {
                message: "Provider error",
                detail:
                  "You’re approved for Daybreak Blue, but this response cannot be shown without hardware key auth.",
                errorInfo: { category: "policy", providerCode: "cyberPolicy" },
              },
            },
          ],
        },
        timeline: () => ({ activeWorkflows: [], activeBackgroundCommands: [] }),
        interactions: { list: () => [] },
      },
    });

    await adapter.start(request);
    expect(host.harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      title: "OMNYO-N · Agent",
      parentThreadId: "thr_home",
      visibility: "visible",
    });

    const observed = await adapter.inspect({ ...request, threadId: "thr_step_n" });
    expect(observed).toMatchObject({
      status: "quiescent",
      confirmedLive: false,
      threadId: "thr_step_n",
      reason:
        "You’re approved for Daybreak Blue, but this response cannot be shown without hardware key auth.",
      result: {
        type: "failed",
        payload: {
          reason:
            "You’re approved for Daybreak Blue, but this response cannot be shown without hardware key auth.",
          category: "policy",
          providerCode: "cyberPolicy",
        },
      },
    });
  });

  it("preserves an unknown outcome even after the process group has ended", async () => {
    const request = invocation();

    const { adapter } = makeAdapter({}, () =>
      commandOutcome(request, { reason: "Terminal outcome unavailable" }),
    );

    expect(await adapter.start(request)).toEqual({
      status: "uncertain",
      confirmedLive: false,
      reason: "Terminal outcome unavailable",
    });
  });

  it("does not turn a supervisor-enforced failure into success when the process exits zero", async () => {
    const request = invocation();

    const { adapter } = makeAdapter({}, () =>
      commandOutcome(request, {
        status: "failed",
        exitCode: 0,
        reason: "OUTPUT_LIMIT",
        bytes: 1048576,
      }),
    );

    expect(await adapter.start(request)).toMatchObject({
      status: "quiescent",
      result: { type: "failed" },
    });
  });

  it.each([
    { path: "branch", key: "branch" },
    { path: "/branch~1name", key: "branch/name" },
  ])("keeps literal arguments and the admitted host binding for $path", async ({ path, key }) => {
    const request = invocation();

    if (request.state.kind !== "command") throw new Error("Expected command fixture");
    request.state.action.argv = [
      { literal: "node" },
      { literal: "$(touch forbidden); *" },
      { contextPath: path },
    ];
    request.context = { [key]: "a b; $HOME" };

    const { host, adapter } = makeAdapter({}, (call) => {
      expect(call.hostId).toBe("host_original");

      if (call.method === "submitInvocation") {
        const spec = commandSpecSchema.parse(call.input);
        expect(spec.argv).toEqual(["node", "$(touch forbidden); *", "a b; $HOME"]);
        expect(spec.rootPath).toBe("/workspace");
      }

      return commandOutcome(request, {
        status: "running",
        finishedAt: null,
        quiescent: false,
      });
    });

    await adapter.start(request);
    host.harness.sdk.stub("environments.get", () => {
      throw new Error("Environment retired");
    });
    expect((await adapter.inspect(request)).confirmedLive).toBe(true);
    await adapter.cancel(request);
    expect(host.harness.sdk.callsTo("environments.get")).toHaveLength(1);
    expect(host.harness.inspection.experimental_hostRpcCalls.map((call) => call.method)).toEqual([
      "submitInvocation",
      "inspectInvocation",
      "cancelInvocation",
      "inspectInvocation",
    ]);
  });

  it("retains cleanup ownership after a failed acknowledgement and makes successful retirement idempotent", async () => {
    const request = invocation();
    let acknowledge = false;
    let acknowledgements = 0;

    const { adapter } = makeAdapter({}, (call) => {
      if (call.method === "ackInvocation") {
        acknowledgements++;

        if (!acknowledge) throw new Error("Host unavailable");

        return { acknowledged: true };
      }

      return commandOutcome(request, { status: "succeeded", exitCode: 0 });
    });

    await adapter.start(request);
    await expect(adapter.retire!(request)).rejects.toThrow("Host unavailable");
    acknowledge = true;
    await adapter.retire!(request);
    await adapter.retire!(request);
    expect(acknowledgements).toBe(2);
  });

  it("rejects a foreign worker before stop or archive even when a stored thread ID exists", async () => {
    const request = { ...agentInvocation(), threadId: "thr_foreign" };

    const { host, adapter } = makeAdapter({
      threads: {
        get: () =>
          makeThreadResponse({
            id: "thr_foreign",
            projectId: "proj_test",
            originPluginId: "another-plugin",
          }),
        getPluginMetadata: () => workerMetadata(request),
      },
    });

    await expect(adapter.cancel(request)).rejects.toThrow("SCOPE_MISMATCH");
    await expect(adapter.retire!(request)).rejects.toThrow("SCOPE_MISMATCH");
    expect(host.harness.sdk.callsTo("threads.stop")).toHaveLength(0);
    expect(host.harness.sdk.callsTo("threads.archive")).toHaveLength(0);
  });

  it("defers settlement during provider-retry decisions, scheduled retries, and concurrency queues", async () => {
    const request = agentInvocation();
    let displayStatus: "idle" | "starting" | "stopping" | "pending" = "starting";

    let queuedMessages: Array<{
      id: string;
      threadId: string;
      sendAt: number | null;
      waitingOn?: { kind: string; pluginId?: string; reason?: string } | null;
      failureReason: string | null;
      payload: { kind: string };
    }> = [];

    let events: Array<{ type: string; data?: unknown }> = [];
    let failures: Array<{ state: "deciding" | "held" | "actionable" }> = [];

    let continuationPending = false;
    let continuationRetryAt: number | null = null;

    const { adapter } = makeAdapter({
      threads: {
        get: () =>
          makeThreadResponse({
            id: "thr_owned",
            projectId: request.projectId,
            originPluginId: "state-machines",
            status: failures.length > 0 ? "error" : "idle",
            queuedMessageCount: queuedMessages.length,
            runtime: { displayStatus },
          }),
        getPluginMetadata: () => workerMetadata(request),
        timeline: () => ({ activeWorkflows: [], activeBackgroundCommands: [] }),
        interactions: { list: () => [] },
        queuedMessages: {
          list: () => queuedMessages,
          delete: () => ({ ok: true }),
        },
        events: { list: () => events },
        experimental_continuationState: () => ({
          pending: continuationPending,
          retryAt: continuationRetryAt,
        }),
      },
      experimental_inbox: {
        failures: () => ({ failures }),
      },
    });

    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
    });
    displayStatus = "stopping";
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
    });

    displayStatus = "pending";
    queuedMessages = [
      {
        id: "q_initial",
        threadId: "thr_owned",
        sendAt: null,
        waitingOn: { kind: "plugin", pluginId: "concurrency-limit", reason: "Host limit reached" },
        failureReason: null,
        payload: { kind: "inline" },
      },
    ];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
      deferred: { kind: "concurrency-queue" },
    });

    displayStatus = "idle";
    queuedMessages = [
      {
        id: "q_initial_idle",
        threadId: "thr_owned",
        sendAt: null,
        failureReason: null,
        payload: { kind: "message" },
      },
    ];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
      deferred: { kind: "concurrency-queue" },
    });

    queuedMessages = [
      {
        id: "q_retry",
        threadId: "thr_owned",
        sendAt: 1_800_000_000_000,
        failureReason: null,
        payload: { kind: "retry" },
      },
    ];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
      deferred: { kind: "provider-retry", resumeAt: 1_800_000_000_000 },
    });

    queuedMessages = [];
    events = [
      {
        type: "turn/completed",
        data: { status: "failed", error: { message: "Rate limit" } },
      },
    ];
    failures = [{ state: "deciding" }];
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: false,
      deferred: { kind: "retry-decision" },
    });

    failures = [{ state: "held" }];
    continuationPending = true;
    continuationRetryAt = 1_800_060_000_000;
    expect(await adapter.inspect(request)).toMatchObject({
      status: "running",
      confirmedLive: true,
      deferred: { kind: "provider-retry", resumeAt: 1_800_060_000_000 },
    });

    failures = [{ state: "actionable" }];
    continuationPending = false;
    continuationRetryAt = null;
    expect(await adapter.inspect(request)).toMatchObject({
      status: "quiescent",
      confirmedLive: false,
      result: { type: "failed" },
    });
  });

  it("drains queued messages on cancel and retire without stopping a pending or idle unstarted thread", async () => {
    const request = { ...agentInvocation(), homeThreadId: "thr_home" };

    interface TestQueuedRow {
      id: string;
      threadId: string;
      sendAt: number | null;
      failureReason: string | null;
      payload: { kind: string };
    }

    const queuedRows: TestQueuedRow[] = [
      {
        id: "q_1",
        threadId: "thr_owned",
        sendAt: null,
        failureReason: null,
        payload: { kind: "inline" },
      },
    ];

    const { host, adapter } = makeAdapter({
      threads: {
        get: () =>
          makeThreadResponse({
            id: "thr_owned",
            projectId: request.projectId,
            originPluginId: "state-machines",
            status: "pending",
            queuedMessageCount: queuedRows.length,
            runtime: { displayStatus: "pending" },
          }),
        getPluginMetadata: () => workerMetadata(request),
        timeline: () => ({ activeWorkflows: [], activeBackgroundCommands: [] }),
        interactions: { list: () => [] },
        events: { list: () => [] },
        queuedMessages: {
          list: () => [...queuedRows],
          delete: ({ queuedMessageId }: { queuedMessageId: string }) => {
            const index = queuedRows.findIndex((row) => row.id === queuedMessageId);

            if (index >= 0) queuedRows.splice(index, 1);

            return { ok: true };
          },
        },
        stop: () => ({ ok: true }),
      },
    });

    const cancelled = await adapter.cancel(request);
    expect(cancelled).toMatchObject({
      status: "quiescent",
      confirmedLive: false,
      result: { type: "cancelled" },
    });
    expect(queuedRows).toHaveLength(0);
    expect(host.harness.sdk.callsTo("threads.stop")).toHaveLength(0);

    queuedRows.push({
      id: "q_late_retry",
      threadId: "thr_owned",
      sendAt: 1_800_000_000_000,
      failureReason: null,
      payload: { kind: "retry" },
    });
    await adapter.retire!(request);
    expect(queuedRows).toHaveLength(0);
  });
});
