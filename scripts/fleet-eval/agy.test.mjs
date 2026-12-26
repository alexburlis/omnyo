import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { eligible, exchange } from "./agy.mjs";

function response(name, data) {
  return { status: "SUCCESS", num_turns: 0, command: { name, data } };
}

test("Agy requires zero credits and positive included quota in every window", () => {
  const valid = { remaining_fraction: 0.6 };
  const group = { buckets: [valid] };
  const usage = response("usage", { groups: [group] });
  const credits = response("credits", { remaining_credits: 0 });
  assert.equal(eligible(usage, credits), true);

  for (const change of [
    { num_turns: 1 },
    { status: "ERROR" },
    { command: {} },
  ]) {
    assert.equal(eligible({ ...usage, ...change }, credits), false);
    assert.equal(eligible(usage, { ...credits, ...change }), false);
  }

  for (const remaining of [undefined, null, "0", -1, 1]) {
    assert.equal(
      eligible(usage, response("credits", { remaining_credits: remaining })),
      false,
    );
  }

  for (const groups of [undefined, [], [group, { buckets: [] }]]) {
    assert.equal(eligible(response("usage", { groups }), credits), false);
  }

  for (const bucket of [
    { ...valid, disabled: true },
    {},
    { remaining_fraction: "1" },
    { remaining_fraction: 0 },
    { remaining_fraction: 1.1 },
  ]) {
    const groups = [group, { buckets: [valid, bucket] }];
    assert.equal(eligible(response("usage", { groups }), credits), false);
  }
});

const model = "fixture-model";

const sessionId = "fixture-session";

const name = "omnyo_lookup";

const input = { query: "workspace" };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "agy-eval-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const options = {
    root,
    cwd: join(root, "workspace"),
    mcp: { command: "fixture", args: [root] },
    model,
    tools: [name, "workspace"],
    system: "Only use fixture tools.",
    prompt: "Read the workspace skill.",
  };

  const inventory = join(root, "inventory.json");
  writeFileSync(inventory, JSON.stringify(options.tools));

  const init = {
    protocolVersion: 1,
    agentCapabilities: {
      _meta: { antigravity: { systemPrompt: { append: true } } },
    },
  };

  const session = {
    sessionId,
    configOptions: [{ id: "model", currentValue: model }],
    models: { currentModelId: model + "-low" },
  };

  const end = {
    stopReason: "end_turn",
    usage: { inputTokens: 10, outputTokens: 3, cachedReadTokens: 2 },
  };

  const permission = {
    id: 1,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: { name: "mcp__omnyo-bridge__" + name },
      options: [
        { kind: "allow_always", optionId: "always" },
        { kind: "allow_once", optionId: "once" },
      ],
    },
  };

  const call = {
    sessionUpdate: "tool_call",
    toolCallId: "lookup",
    name: "mcp_omnyo_bridge_" + name,
    rawInput: input,
  };

  const completed = {
    sessionUpdate: "tool_call_update",
    toolCallId: call.toolCallId,
    status: "completed",
    args: { ...input },
  };

  const updates = [
    call,
    completed,
    ...["do", "ne"].map((text) => ({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    })),
  ];

  const requests = new Map();
  const writes = [];

  const names = ["plan", "usage", "compact", "learn"];

  const channel = {
    read() {
      return {
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: names.map((label) => ({ name: label })),
          },
        },
      };
    },
    write: (message) => writes.push(message),
    request(method, params, receive) {
      assert.ok(!requests.has(method));
      requests.set(method, params);

      if (method === "initialize") return init;

      if (method === "session/new") return session;

      if (method === "session/close") {
        assert.deepEqual(params, { sessionId });

        return {};
      }

      assert.equal(method, "session/prompt");
      receive(permission);

      for (const update of updates) {
        receive({ method: "session/update", params: { sessionId, update } });
      }

      return end;
    },
  };

  return {
    names,
    options,
    inventory,
    init,
    session,
    end,
    permission,
    call,
    completed,
    updates,
    requests,
    writes,
    run: () => exchange(channel, options),
  };
}

test("Agy appends the fixture prompt, restricts permissions and merges ACP updates", async (t) => {
  const f = fixture(t);
  f.call.rawInput = { ...input, toolSummary: "Read the guide" };
  assert.deepEqual(await f.run(), {
    status: "ok",
    model: model + "-low",
    answer: "done",
    premature: false,
    calls: [{ name, input }],
    usage: { input: 10, output: 3, cached: 2 },
  });
  assert.deepEqual(
    [...f.requests.keys()],
    ["initialize", "session/new", "session/prompt", "session/close"],
  );
  assert.deepEqual(f.requests.get("initialize").clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  });
  const start = f.requests.get("session/new");
  assert.deepEqual(start.mcpServers, [
    { name: "omnyo-bridge", ...f.options.mcp, env: [] },
  ]);
  assert.equal(start.cwd, f.options.cwd);
  assert.equal(start._meta.disableBuiltInTools, true);
  assert.equal(start._meta.antigravity.systemPrompt.append, f.options.system);
  const turn = f.requests.get("session/prompt");
  assert.equal(turn._meta.disableBuiltInTools, true);
  assert.equal(turn.prompt[0].text, f.options.prompt);
  assert.deepEqual(f.writes, [
    { id: 1, result: { outcome: { outcome: "selected", optionId: "once" } } },
  ]);
});

test("Agy probes and blocked sessions never send a prompt", async (t) => {
  const probe = fixture(t);
  probe.options.probe = true;
  assert.deepEqual(await probe.run(), {
    status: "ok",
    model: model + "-low",
    probe: true,
  });
  assert.ok(!probe.requests.has("session/prompt"));
  assert.ok(probe.requests.has("session/close"));

  for (const [reason, change] of [
    [
      "unconfirmed-agent",
      (f) => {
        f.names.push("default");
      },
    ],
    [
      "unsupported-system-prompt",
      (f) => {
        f.init.agentCapabilities = {};
      },
    ],
    [
      "missing-session",
      (f) => {
        f.session.sessionId = "";
      },
    ],
    [
      "unexpected-model",
      (f) => {
        f.session.models.currentModelId = "other";
      },
    ],
    [
      "unexpected-model",
      (f) => {
        f.session.configOptions = [];
      },
    ],
    ["missing-mcp-inventory", (f) => writeFileSync(f.inventory, '["shell"]')],
  ]) {
    const f = fixture(t);
    change(f);
    assert.deepEqual(await f.run(), { status: "blocked", reason });
    assert.ok(!f.requests.has("session/prompt"));
    assert.equal(
      f.requests.has("session/close"),
      f.requests.has("session/new") && Boolean(f.session.sessionId),
    );
  }
});

test("Agy closes the session without granting foreign or persistent permissions", async (t) => {
  for (const change of [
    (params) => {
      params.sessionId = "foreign";
    },
    (params) => {
      params.toolCall.name = "shell";
    },
    (params) => {
      params.options.pop();
    },
  ]) {
    const f = fixture(t);
    change(f.permission.params);
    await assert.rejects(f.run(), /Wrong session|Unavailable permission/);
    assert.deepEqual(f.writes, []);
    assert.ok(f.requests.has("session/close"));
  }
});

test("Agy rejects conflicting, unknown or incomplete ACP calls", async (t) => {
  for (const [reason, change] of [
    [
      "unknown-tool",
      (f) => {
        f.call.name = "shell";
      },
    ],
    [
      "conflicting-input",
      (f) => {
        f.completed.args = { query: "other" };
      },
    ],
    [
      "incomplete-turn",
      (f) => {
        f.completed.status = "pending";
      },
    ],
    [
      "incomplete-turn",
      (f) => {
        f.end.stopReason = "cancelled";
      },
    ],
  ]) {
    const f = fixture(t);
    change(f);
    assert.deepEqual(await f.run(), { status: "invalid", reason });
    assert.ok(f.requests.has("session/close"));
  }
});

test("Agy records a second call started before the first result", async (t) => {
  const f = fixture(t);
  f.updates.splice(1, 0, {
    sessionUpdate: "tool_call",
    toolCallId: "action",
    name: "workspace",
    args: { action: "read" },
    status: "completed",
  });
  const result = await f.run();
  assert.equal(result.premature, true);
  assert.deepEqual(result.calls, [
    { name, input },
    { name: "workspace", input: { action: "read" } },
  ]);
});
