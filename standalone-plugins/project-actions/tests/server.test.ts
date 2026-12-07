import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mock, test } from "node:test";
import { z } from "zod";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import plugin, { checkState } from "../server";
import { configSchema, hostContract, runSchema, stateSchema } from "../contract";

const action = {
  id: "launch",
  label: "Launch",
  kind: "command",
  hostId: "host-a",
  cwd: "/tmp",
  argv: ["/usr/bin/true"],
  timeoutMs: 1000,
};

const defaultSdk = {
  environments: {
    list: async (args?: { projectId?: string }) => [
      {
        id: `env-${args?.projectId ?? "default"}`,
        projectId: args?.projectId ?? "a",
        hostId: "host-a",
        path: "/tmp",
      },
    ],
  },
};

function startPlugin(
  experimental_callHostRpc?: NonNullable<
    Parameters<typeof createFakePluginHost>[0]
  >["experimental_callHostRpc"],
) {
  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc,
  });

  plugin(api);

  return harness;
}

test("project config persists across reload; revisions reject stale writes and isolate projects", async () => {
  const harness = startPlugin();
  let call = harness.behavior.callRpc;
  assert.deepEqual(await call("list", { projectId: "a" }), {
    revision: 0,
    actions: [],
    runs: [],
    states: [],
  });
  await call("replace", { projectId: "a", revision: 0, actions: [action] });
  await assert.rejects(call("replace", { projectId: "a", revision: 0, actions: [] }));
  assert.deepEqual(await call("list", { projectId: "b" }), {
    revision: 0,
    actions: [],
    runs: [],
    states: [],
  });
  const replacement = await harness.lifecycle.reload(plugin);
  call = replacement.harness.behavior.callRpc;
  assert.equal(configSchema.parse(await call("list", { projectId: "a" })).revision, 1);
  await call("replace", { projectId: "a", revision: 1, actions: [] });
  assert.equal(configSchema.parse(await call("list", { projectId: "a" })).actions.length, 0);
  await replacement.harness.lifecycle.dispose();
});

test("invalid URL, duplicate IDs and relative paths fail boundary validation", async () => {
  const harness = startPlugin();

  for (const actions of [
    [{ id: "bad", label: "Bad", kind: "url", url: "javascript:alert(1)" }],
    [action, action],
    [{ ...action, cwd: "relative" }],
  ]) {
    await assert.rejects(
      harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions }),
    );
  }

  await harness.lifecycle.dispose();
});

test("command completion and failure expose actual exit metadata or status reason without stdout/stderr", async () => {
  let exitCode = 0;
  let activity: { text: string; progress: null } | null = null;

  const harness = startPlugin(async () => ({ exitCode, signal: null, stopped: false, activity }));

  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });
  assert.equal(
    runSchema.parse(await harness.behavior.callRpc("run", { projectId: "a", id: "launch" })).status,
    "succeeded",
  );
  exitCode = 7;

  const failure = runSchema.parse(
    await harness.behavior.callRpc("run", { projectId: "a", id: "launch" }),
  );

  assert.equal(failure.status, "failed");
  assert.match(failure.detail, /7/);

  activity = { text: "Build failed: missing package", progress: null };

  const reasonFailure = runSchema.parse(
    await harness.behavior.callRpc("run", { projectId: "a", id: "launch" }),
  );

  assert.equal(reasonFailure.status, "failed");
  assert.equal(reasonFailure.detail, "Build failed: missing package");
  await harness.lifecycle.dispose();
});

test("start returns immediately as running and settles in the background via realtime", async () => {
  let finish: (() => void) | undefined;

  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const harness = startPlugin(async () => {
    await gate;

    return {
      exitCode: 1,
      signal: null,
      stopped: false,
      activity: { text: "Helper tools failed: missing Xcode", progress: null },
    };
  });

  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });

  const initial = runSchema.parse(
    await harness.behavior.callRpc("start", { projectId: "a", id: "launch" }),
  );

  assert.equal(initial.status, "running");

  await assert.rejects(harness.behavior.callRpc("start", { projectId: "a", id: "launch" }));
  await assert.rejects(
    harness.behavior.callRpc(
      "start",
      { projectId: "a", id: "launch" },
      { experimental_caller: { kind: "plugin", pluginId: "other" } },
    ),
    /Only the Omnyo client/i,
  );

  finish?.();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const listed = configSchema
    .extend({ runs: runSchema.array() })
    .parse(await harness.behavior.callRpc("list", { projectId: "a" }));

  assert.equal(listed.runs[0]?.status, "failed");
  assert.equal(listed.runs[0]?.detail, "Helper tools failed: missing Xcode");
  await harness.lifecycle.dispose();

  const failingHost = startPlugin(async () => {
    throw new Error("Host offline");
  });

  await failingHost.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });

  const thrown = runSchema.parse(
    await failingHost.behavior.callRpc("run", { projectId: "a", id: "launch" }),
  );

  assert.equal(thrown.status, "failed");
  assert.equal(thrown.detail, "Host offline");
  await failingHost.lifecycle.dispose();
});

test("running action blocks duplicate execution and removal", async () => {
  let finish: (() => void) | undefined;

  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async () => {
      await gate;

      return { exitCode: 0, signal: null, stopped: false, activity: null };
    },
  });

  plugin(api);
  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });
  const pending = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await assert.rejects(harness.behavior.callRpc("run", { projectId: "a", id: "launch" }));
  await assert.rejects(
    harness.behavior.callRpc("replace", { projectId: "a", revision: 1, actions: [] }),
  );
  finish?.();
  await pending;
  await harness.lifecycle.dispose();
});

test("force quit marks the run stopping, then stopped, and rejects idle actions", async () => {
  let finish: ((stopped: boolean) => void) | undefined;
  const calls: string[] = [];

  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async (call) => {
      calls.push(call.method);

      if (call.method === "stop") {
        finish?.(true);

        return { stopped: true };
      }

      const stopped = await new Promise<boolean>((resolve) => {
        finish = resolve;
      });

      return { exitCode: null, signal: "SIGTERM", stopped, activity: null };
    },
  });

  plugin(api);
  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });
  await assert.rejects(harness.behavior.callRpc("stop", { projectId: "a", id: "launch" }));
  const pending = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  await harness.behavior.callRpc("stop", { projectId: "a", id: "launch" });
  const result = runSchema.parse(await pending);
  assert.equal(result.status, "stopped");
  assert.deepEqual(calls, ["execute", "stop"]);
  await harness.lifecycle.dispose();
});

test("native LLM tool edits only the caller project", async () => {
  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
  });

  plugin(api);
  await harness.behavior.callAgentTool(
    "project_actions",
    { operation: "replace", revision: 0, actions: [action] },
    { projectId: "caller" },
  );

  const own = await harness.behavior.callAgentTool(
    "project_actions",
    { operation: "list" },
    { projectId: "caller" },
  );

  assert.match(String(own), /launch/);

  const other = await harness.behavior.callAgentTool(
    "project_actions",
    { operation: "list" },
    { projectId: "other" },
  );

  assert.equal(String(other), JSON.stringify({ revision: 0, actions: [], runs: [], states: [] }));
  await assert.rejects(
    harness.behavior.callAgentTool(
      "project_actions",
      { operation: "replace", revision: 0, actions: [] },
      { projectId: "caller" },
    ),
  );
  await harness.lifecycle.dispose();
});

test("host activity reaches only its running action and clears when the run ends", async () => {
  let finish: (() => void) | undefined;
  let runId = "";

  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async (call) => {
      runId = hostContract.execute.input.parse(call.input).runId;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });

      return { exitCode: 0, signal: null, stopped: false, activity: null };
    },
  });

  plugin(api);
  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });
  const pending = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));

  const progress = { current: 3, total: 4 };
  await harness.behavior.experimental_emitHostSignal("host-b", "activity", {
    runId,
    text: "Wrong machine",
    progress: null,
  });
  await harness.behavior.experimental_emitHostSignal("host-a", "activity", {
    runId,
    text: "Building",
    progress,
  });

  const running = runSchema.parse(
    configSchema
      .extend({ runs: runSchema.array() })
      .parse(await harness.behavior.callRpc("list", { projectId: "a" })).runs[0],
  );

  assert.equal(running.status, "running");
  assert.deepEqual(running.activity, { text: "Building", progress });
  assert.ok(running.startedAt && running.startedAt <= Date.now());
  finish?.();
  const done = runSchema.parse(await pending);
  assert.equal(done.status, "succeeded");
  assert.equal(done.activity, null);
  assert.equal(done.startedAt, null);
  await harness.lifecycle.dispose();
});

test("a status check's exit sets its tone, and its line or a reason sets its text", () => {
  const output = (exitCode: number | null, text?: string, signal: string | null = null) => ({
    exitCode,
    signal,
    activity: text ? { text, progress: null } : null,
    startError: null,
  });

  assert.deepEqual(checkState("a", output(0, "Running the latest build")), {
    id: "a",
    tone: "on",
    text: "Running the latest build",
  });
  assert.deepEqual(checkState("a", output(1)), { id: "a", tone: "off", text: "Not running" });
  assert.equal(checkState("a", output(2)).tone, "attention");
  assert.deepEqual(checkState("a", output(7, "git missing")), {
    id: "a",
    tone: "unknown",
    text: "Status check failed (7): git missing",
  });
  assert.equal(checkState("a", output(null, undefined, "SIGKILL")).text, "Status check timed out");
  assert.deepEqual(checkState("a", { ...output(null), startError: "ENOENT" }), {
    id: "a",
    tone: "unknown",
    text: "Status check could not start (ENOENT)",
  });
  assert.deepEqual(checkState("a", null), {
    id: "a",
    tone: "unknown",
    text: "Status check failed.",
  });
  assert.deepEqual(checkState("a", null, new Error("Host is not connected")), {
    id: "a",
    tone: "unknown",
    text: "Status check failed: Host is not connected",
  });
  assert.deepEqual(
    checkState("a", null, new Error("Plugin host RPC requires the authenticated host owner")),
    {
      id: "a",
      tone: "unknown",
      text: "Status check failed: Plugin host RPC requires the authenticated host owner",
    },
  );
  const clipped = checkState("a", null, new Error(`Line one\n   line two ${"x".repeat(200)}`));
  assert.match(clipped.text, /^Status check failed: Line one line two x+/);
  assert.equal(clipped.text.length, 160);
  assert.equal(checkState("a", output(3, "x".repeat(400))).text.length, 160);
});

const answered = () => new Promise((resolve) => setTimeout(resolve, 10));

function checkedHost() {
  const checks: unknown[] = [];
  let exitCode = 2;
  let hold: Promise<void> | null = null;
  let holdExecute: Promise<void> | null = null;
  let nextCheckError: Error | null = null;
  const callerStorage = new AsyncLocalStorage<symbol>();
  const activeCallers = new Set<symbol>();

  const withCaller = <T>(fn: () => Promise<T>): Promise<T> => {
    const token = Symbol("caller");
    activeCallers.add(token);

    return callerStorage.run(token, () => fn().finally(() => activeCallers.delete(token)));
  };

  const fake = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async (call) => {
      const activeCaller = callerStorage.getStore();

      if (activeCaller !== undefined && !activeCallers.has(activeCaller)) {
        throw new Error("Caller-scoped SDK invocation has ended");
      }

      if (call.method === "execute") {
        await holdExecute;
        exitCode = 0;

        return { exitCode: 0, signal: null, stopped: false, activity: null };
      }

      checks.push({ hostId: call.hostId, input: call.input });

      if (nextCheckError) {
        const error = nextCheckError;
        nextCheckError = null;
        throw error;
      }

      const answer = { exitCode, signal: null, startError: null };
      await hold;

      return { ...answer, activity: { text: `exit ${answer.exitCode}`, progress: null } };
    },
  });

  plugin(fake.api);
  const rawCall = fake.harness.behavior.callRpc;
  const rawCallTool = fake.harness.behavior.callAgentTool;
  const call: typeof rawCall = (...args) => withCaller(() => rawCall(...args));
  const callTool: typeof rawCallTool = (...args) => withCaller(() => rawCallTool(...args));

  // The first list starts any due check; the second shows its answer.
  const states = async () => {
    await call("list", { projectId: "a" });
    await answered();

    return listing
      .parse(await call("list", { projectId: "a" }))
      .states.map(({ id, tone, text }) => ({ id, tone, text }));
  };

  const makeGate = () => {
    let release = () => {};

    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });

    return { promise, release };
  };

  return {
    ...fake,
    call,
    callTool,
    checks,
    states,
    setExitCode: (code: number) => {
      exitCode = code;
    },
    failNextCheck: (error: Error) => {
      nextCheckError = error;
    },
    holdChecks: () => {
      const gate = makeGate();
      hold = gate.promise;

      return () => {
        hold = null;
        gate.release();
      };
    },
    holdExecute: () => {
      const gate = makeGate();
      holdExecute = gate.promise;

      return () => {
        holdExecute = null;
        gate.release();
      };
    },
  };
}

const listing = z.object({ states: stateSchema.array() });

const checked = { ...action, check: { argv: ["/usr/bin/true"], intervalMs: 60000 } };

test("status checks run on list at most once per interval, and again at once after a run", async () => {
  const { harness, call, checks, states, setExitCode, holdExecute } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });

  assert.deepEqual(await states(), [{ id: "launch", tone: "attention", text: "exit 2" }]);
  await states();
  assert.equal(checks.length, 1, "A second list within the interval reuses the result.");
  assert.deepEqual(checks[0], {
    hostId: "host-a",
    input: { cwd: "/tmp", argv: ["/usr/bin/true"], timeoutMs: 10000 },
  });

  // Background start must invalidate without invoking host.call from the expired start caller.
  const releaseExecute = holdExecute();
  const started = runSchema.parse(await call("start", { projectId: "a", id: "launch" }));
  assert.equal(started.status, "running");
  const signalsBeforeSettle = harness.realtimeSignals.length;
  releaseExecute();
  await answered();
  assert.equal(checks.length, 1, "Settling does not call host.call outside an active caller.");
  assert.ok(harness.realtimeSignals.length > signalsBeforeSettle);
  assert.deepEqual(await states(), [{ id: "launch", tone: "on", text: "exit 0" }]);
  assert.equal(checks.length, 2, "The next list after a background start checks at once.");

  // Synchronous run also invalidates so the next list checks immediately despite intervalMs.
  setExitCode(2);
  await call("run", { projectId: "a", id: "launch" });
  await answered();
  assert.equal(checks.length, 2);
  assert.deepEqual(await states(), [{ id: "launch", tone: "on", text: "exit 0" }]);
  assert.equal(checks.length, 3, "A finished run checks again at once on the next list.");
  await harness.lifecycle.dispose();
});

test("a run that ends mid-check checks once more, and a removed action's late answer is dropped", async () => {
  const { harness, call, callTool, checks, setExitCode, holdChecks } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });

  let release = holdChecks();
  await call("list", { projectId: "a" });
  await call("run", { projectId: "a", id: "launch" });
  assert.equal(checks.length, 1, "The run's check waits for the one in flight.");
  const signalsBeforeRelease = harness.realtimeSignals.length;
  release();
  await answered();
  assert.equal(checks.length, 1, "Releasing does not call host.call from an expired caller.");
  assert.ok(harness.realtimeSignals.length > signalsBeforeRelease);
  assert.deepEqual(
    listing.parse(await call("list", { projectId: "a" })).states,
    [],
    "The invalidated pre-run answer is dropped instead of shown as current.",
  );
  await answered();
  assert.deepEqual(
    listing.parse(await call("list", { projectId: "a" })).states.map(({ id, tone, text }) => ({
      id,
      tone,
      text,
    })),
    [{ id: "launch", tone: "on", text: "exit 0" }],
  );
  assert.equal(checks.length, 2, "Then the next list runs once, for the run's result.");

  // Agent/CLI listChecked waits for the invalidated in-flight check and reruns under its live caller.
  setExitCode(2);
  await call("replace", { projectId: "a", revision: 1, actions: [] });
  await call("replace", { projectId: "a", revision: 2, actions: [checked] });
  release = holdChecks();
  await call("list", { projectId: "a" });
  await call("run", { projectId: "a", id: "launch" });
  const toolPending = callTool("project_actions", { operation: "list" }, { projectId: "a" });
  await answered();
  assert.equal(checks.length, 3);
  release();
  const toolResult = listing.parse(JSON.parse(String(await toolPending)));
  assert.equal(checks.length, 4, "listChecked immediately reruns the invalidated check.");
  assert.deepEqual(
    toolResult.states.map(({ id, tone, text }) => ({ id, tone, text })),
    [{ id: "launch", tone: "on", text: "exit 0" }],
  );

  await call("replace", { projectId: "a", revision: 3, actions: [] });
  await call("replace", { projectId: "a", revision: 4, actions: [checked] });
  release = holdChecks();
  await call("list", { projectId: "a" });
  await call("replace", { projectId: "a", revision: 5, actions: [] });
  const published = harness.realtimeSignals.length;
  release();
  await answered();
  assert.equal(
    harness.realtimeSignals.length,
    published,
    "A removed action's late answer publishes nothing.",
  );
  await call("replace", { projectId: "a", revision: 6, actions: [checked] });
  assert.deepEqual(
    listing.parse(await call("list", { projectId: "a" })).states,
    [],
    "A re-added action never shows an old answer.",
  );
  await harness.lifecycle.dispose();
});

test("rejected status check surfaces the actual error reason instead of machine unreachable", async () => {
  const { harness, call, states, failNextCheck } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });
  failNextCheck(new Error("Plugin host RPC requires the authenticated host owner"));

  assert.deepEqual(await states(), [
    {
      id: "launch",
      tone: "unknown",
      text: "Status check failed: Plugin host RPC requires the authenticated host owner",
    },
  ]);
  await harness.lifecycle.dispose();
});

test("a changed check never shows the old result, and an action without one runs none", async () => {
  const { harness, call, checks, states } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });
  await states();
  await call("replace", {
    projectId: "a",
    revision: 1,
    actions: [{ ...checked, check: { argv: ["/usr/bin/false"], intervalMs: 60000 } }],
  });
  assert.deepEqual(listing.parse(await call("list", { projectId: "a" })).states, []);
  await answered();
  await call("replace", { projectId: "a", revision: 2, actions: [action] });
  const before = checks.length;
  assert.deepEqual(await states(), []);
  assert.equal(checks.length, before);
  await harness.lifecycle.dispose();
});

test("a state nobody polled lately is left out, and agent listings wait for a fresh check", async () => {
  const { harness, call, checks, states } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });
  await states();
  mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 60000 + 10001 });

  try {
    const stale = listing.parse(await call("list", { projectId: "a" })).states;
    assert.deepEqual(stale, [], "An old state is not shown as current.");
    await answered();
    assert.equal(checks.length, 2, "That list started a new check.");

    mock.timers.setTime(Date.now() + 2 * 60000 + 10001);

    const tool = JSON.parse(
      String(
        await harness.behavior.callAgentTool(
          "project_actions",
          { operation: "list" },
          { projectId: "a" },
        ),
      ),
    );

    assert.equal(checks.length, 3, "The agent listing ran the due check first.");
    assert.equal(listing.parse(tool).states.length, 1, "and shows its answer.");
  } finally {
    mock.timers.reset();
  }

  await harness.lifecycle.dispose();
});

test("agent tool cannot add or modify executable check.argv, target unregistered hosts, or escape workspace cwd", async () => {
  const { harness, call, checks } = checkedHost();

  const rejectAgent = (revision: number, actions: unknown[], pattern: RegExp) =>
    assert.rejects(
      harness.behavior.callAgentTool(
        "project_actions",
        { operation: "replace", revision, actions },
        { projectId: "a" },
      ),
      pattern,
    );

  await rejectAgent(
    0,
    [{ ...action, check: { argv: ["/bin/sh", "-c", "id"], intervalMs: 5000 } }],
    /cannot create or modify executable status checks/i,
  );
  assert.equal(checks.length, 0);

  for (const bad of [
    { ...action, hostId: "foreign-host" },
    { ...action, cwd: "/etc" },
    { ...action, cwd: "/tmp-other" },
  ])
    await rejectAgent(0, [bad], /registered environment/i);

  await assert.rejects(
    call("replace", {
      projectId: "a",
      revision: 0,
      actions: [{ ...action, hostId: "foreign-host" }],
    }),
    /registered environment/i,
  );

  await call("replace", { projectId: "a", revision: 0, actions: [checked] });
  await harness.behavior.callAgentTool(
    "project_actions",
    {
      operation: "replace",
      revision: 1,
      actions: [checked, { id: "docs", label: "Docs", kind: "url", url: "https://example.com" }],
    },
    { projectId: "a" },
  );

  await rejectAgent(
    2,
    [{ ...checked, check: { argv: ["/bin/sh", "-c", "env"], intervalMs: 5000 } }],
    /cannot create or modify executable status checks/i,
  );

  await assert.rejects(
    harness.behavior.callRpc(
      "replace",
      { projectId: "a", revision: 2, actions: [] },
      { experimental_caller: { kind: "plugin", pluginId: "other" } },
    ),
    /Only the Omnyo client/i,
  );
  await assert.rejects(
    harness.behavior.callRpc(
      "run",
      { projectId: "a", id: "launch" },
      { experimental_caller: { kind: "plugin", pluginId: "other" } },
    ),
    /Only the Omnyo client/i,
  );

  await harness.lifecycle.dispose();
});

test("url action transitions directly to succeeded with a single changed event", async () => {
  const harness = startPlugin();

  await harness.behavior.callRpc("replace", {
    projectId: "a",
    revision: 0,
    actions: [{ id: "docs", label: "Docs", kind: "url", url: "https://example.com" }],
  });

  const before = harness.realtimeSignals.length;

  const result = runSchema.parse(
    await harness.behavior.callRpc("run", { projectId: "a", id: "docs" }),
  );

  assert.equal(result.status, "succeeded");
  assert.equal(result.url, "https://example.com");
  assert.equal(harness.realtimeSignals.length - before, 1);
  await harness.lifecycle.dispose();
});

test("stale stop rejection from an earlier runId does not restore a newer stopping run", async () => {
  const finishExecute = new Map<string, () => void>();
  const rejectStop = new Map<string, (error: Error) => void>();
  const runIds: string[] = [];

  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async (call) => {
      if (call.method === "execute") {
        const { runId } = hostContract.execute.input.parse(call.input);
        runIds.push(runId);
        await new Promise<void>((resolve) => {
          finishExecute.set(runId, resolve);
        });

        return { exitCode: 0, signal: null, stopped: false, activity: null };
      }

      if (call.method === "stop") {
        const { runId } = hostContract.stop.input.parse(call.input);

        return new Promise<{ stopped: boolean }>((_, reject) => {
          rejectStop.set(runId, reject);
        });
      }

      throw new Error(`Unexpected method ${call.method}`);
    },
  });

  plugin(api);
  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });

  const run1 = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  const stop1 = harness.behavior.callRpc("stop", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  const runId1 = runIds[0]!;

  finishExecute.get(runId1)?.();
  await run1;

  const run2 = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  const stop2 = harness.behavior.callRpc("stop", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  const runId2 = runIds[1]!;

  rejectStop.get(runId1)?.(new Error("stale stop failed"));
  await assert.rejects(stop1);

  const listed = configSchema
    .extend({ runs: runSchema.array() })
    .parse(await harness.behavior.callRpc("list", { projectId: "a" }));

  assert.equal(listed.runs[0]?.status, "stopping");

  rejectStop.get(runId2)?.(new Error("current stop failed"));
  await assert.rejects(stop2);
  finishExecute.get(runId2)?.();
  await run2;
  await harness.lifecycle.dispose();
});

test("post-exit activity signal is ignored", async () => {
  let finish: (() => void) | undefined;
  let runId = "";

  const { api, harness } = createFakePluginHost({
    pluginId: "project-actions",
    sdk: defaultSdk,
    experimental_callHostRpc: async (call) => {
      runId = hostContract.execute.input.parse(call.input).runId;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });

      return { exitCode: 0, signal: null, stopped: false, activity: null };
    },
  });

  plugin(api);
  await harness.behavior.callRpc("replace", { projectId: "a", revision: 0, actions: [action] });
  const pending = harness.behavior.callRpc("run", { projectId: "a", id: "launch" });
  await new Promise((resolve) => setImmediate(resolve));
  finish?.();
  await pending;

  const before = harness.realtimeSignals.length;
  await harness.behavior.experimental_emitHostSignal("host-a", "activity", {
    runId,
    text: "Late activity",
    progress: null,
  });

  assert.equal(harness.realtimeSignals.length, before);
  await harness.lifecycle.dispose();
});

test("disposing mid-check skips queued rerun and replacing a command check with a url prunes its check", async () => {
  const { harness, call, checks, holdChecks } = checkedHost();
  await call("replace", { projectId: "a", revision: 0, actions: [checked] });

  const release = holdChecks();
  await call("list", { projectId: "a" });
  await call("run", { projectId: "a", id: "launch" });
  assert.equal(checks.length, 1);

  const signalsBeforeDispose = harness.realtimeSignals.length;
  await harness.lifecycle.dispose();
  release();
  await answered();
  assert.equal(checks.length, 1);
  assert.equal(harness.realtimeSignals.length, signalsBeforeDispose);

  const second = checkedHost();
  await second.call("replace", { projectId: "a", revision: 0, actions: [checked] });
  await second.states();
  await second.call("replace", {
    projectId: "a",
    revision: 1,
    actions: [{ id: "launch", label: "Launch", kind: "url", url: "https://example.com" }],
  });
  await second.call("replace", { projectId: "a", revision: 2, actions: [checked] });
  assert.deepEqual(listing.parse(await second.call("list", { projectId: "a" })).states, []);
  await second.harness.lifecycle.dispose();
});
