import assert from "node:assert/strict";
import test from "node:test";
import { exchange } from "./codex.mjs";

const model = "fixture-model";

const tool = "omnyo_lookup";

const input = { query: "workspace" };

const ids = { threadId: "thread", turnId: "turn" };

function fixture() {
  const quota = {
    accountId: "fixture-account",
    ordinaryUsageAllowed: true,
    rateLimits: {
      planType: "pro",
      primary: {
        usedPercent: 32,
        resetsAt: Math.floor(Date.now() / 1000) + 3600,
        windowDurationMins: 300,
      },
      secondary: null,
      credits: { hasCredits: false, unlimited: false, balance: "0" },
      spendControlReached: false,
      rateLimitReachedType: null,
    },
  };

  const session = {
    model,
    modelProvider: "openai",
    thread: { id: ids.threadId, ephemeral: true, environments: [] },
    serviceTier: "default",
    approvalPolicy: "never",
    sandbox: { type: "readOnly" },
    isolatedDynamicTools: true,
    instructionSources: [],
  };

  const replies = {
    initialize: {},
    "account/read": { account: { type: "chatgpt", planType: "pro" } },
    "account/rateLimits/read": quota,
    "thread/start": session,
    "turn/start": { turn: { id: ids.turnId } },
  };

  const call = {
    id: 7,
    method: "item/tool/call",
    params: { ...ids, callId: "lookup", tool, arguments: input },
  };

  const completed = {
    type: "dynamicToolCall",
    id: call.params.callId,
    tool,
    arguments: { ...input },
    success: true,
  };

  const end = { id: ids.turnId, status: "completed" };

  const events = [
    call,
    { method: "item/completed", params: { ...ids, item: completed } },
    {
      method: "item/completed",
      params: {
        ...ids,
        item: { type: "agentMessage", phase: "final_answer", text: "done" },
      },
    },
    {
      method: "thread/tokenUsage/updated",
      params: {
        ...ids,
        tokenUsage: {
          total: { inputTokens: 24, outputTokens: 8, cachedInputTokens: 4 },
        },
      },
    },
    { method: "turn/completed", params: { threadId: ids.threadId, turn: end } },
  ];

  const requests = new Map();
  const writes = [];
  const calls = [];

  const channel = {
    request(method, params) {
      assert.ok(Object.hasOwn(replies, method));
      assert.ok(!requests.has(method));
      requests.set(method, params);

      return replies[method];
    },
    write: (message) => writes.push(message),
    read() {
      assert.ok(events.length, "Unexpected read after last event");

      return events.shift();
    },
  };

  const options = {
    accountId: quota.accountId,
    model,
    cwd: "/workspace",
    system: "Use synthetic tools.",
    prompt: "Look up the workspace.",
    definitions: [
      {
        name: tool,
        description: "Look up a skill",
        inputSchema: { type: "object" },
      },
    ],
    invoke(name, args) {
      calls.push({ name, input: args });

      return { status: "matched" };
    },
  };

  return {
    quota,
    session,
    replies,
    call,
    completed,
    end,
    events,
    requests,
    writes,
    calls,
    options,
    run: () => exchange(channel, options),
  };
}

test("only sends the prompt after confirming isolation and journals completed calls", async () => {
  const f = fixture();

  assert.deepEqual(await f.run(), {
    status: "ok",
    model,
    calls: [{ name: tool, input }],
    answer: "done",
    premature: false,
    usage: { input: 24, output: 8, cached: 4 },
  });
  assert.deepEqual(f.calls, [{ name: tool, input }]);
  assert.deepEqual(
    [...f.requests.keys()],
    [
      "initialize",
      "account/read",
      "account/rateLimits/read",
      "thread/start",
      "turn/start",
    ],
  );
  assert.equal(f.requests.get("turn/start").input[0].text, f.options.prompt);
  assert.deepEqual(f.writes.at(-1), {
    id: f.call.id,
    result: {
      success: true,
      contentItems: [{ type: "inputText", text: '{"status":"matched"}' }],
    },
  });
});

test("probe requests only fixture tools in an ephemeral thread and sends no turn", async () => {
  const f = fixture();
  f.options.probe = true;
  assert.deepEqual(await f.run(), { status: "ok", probe: true, model });
  const start = f.requests.get("thread/start");
  assert.equal(start.isolatedDynamicTools, true);
  assert.equal(start.ephemeral, true);
  assert.equal(start.allowProviderModelFallback, false);
  assert.equal(start.approvalPolicy, "never");
  assert.equal(start.sandbox, "read-only");
  assert.deepEqual(start.environments, []);
  assert.equal(start.developerInstructions, f.options.system);
  assert.deepEqual(start.dynamicTools, [
    { type: "function", ...f.options.definitions[0] },
  ]);
  assert.ok(!f.requests.has("turn/start"));
  assert.deepEqual(f.calls, []);
});

test("missing isolation, inherited context and model or tier changes block the turn", async () => {
  for (const change of [
    { isolatedDynamicTools: undefined },
    { isolatedDynamicTools: false },
    { instructionSources: ["ambient"] },
    { thread: { id: ids.threadId, ephemeral: true, environments: ["local"] } },
    { thread: { id: ids.threadId, ephemeral: false } },
    { model: "different" },
    { modelProvider: "other" },
    { serviceTier: "priority" },
    { sandbox: { type: "workspaceWrite" } },
    { approvalPolicy: "on-request" },
  ]) {
    const f = fixture();
    Object.assign(f.session, change);
    assert.deepEqual(await f.run(), {
      status: "blocked",
      reason: "unconfirmed-isolation",
    });
    assert.ok(!f.requests.has("turn/start"));
  }
});

test("unavailable allowance and mismatched account stop before thread creation", async () => {
  for (const change of [
    { accountId: "different" },
    { ordinaryUsageAllowed: false },
    { rateLimits: null },
  ]) {
    const f = fixture();
    Object.assign(f.quota, change);
    assert.deepEqual(await f.run(), {
      status: "blocked",
      reason: "unverified-included-usage",
    });
    assert.ok(!f.requests.has("thread/start"));
    assert.deepEqual(f.calls, []);
  }
});

test("foreign tools, namespaces and turns cannot invoke the fixture", async () => {
  for (const change of [
    { tool: "shell" },
    { namespace: "external" },
    { turnId: "different" },
  ]) {
    const f = fixture();
    Object.assign(f.call.params, change);
    assert.deepEqual(await f.run(), {
      status: "invalid",
      reason: "unexpected-tool-call",
    });
    assert.deepEqual(f.calls, []);
  }
});

test("tool completion must match the executed action, arguments and result", async () => {
  for (const change of [
    { id: "unknown" },
    { tool: "different" },
    { arguments: { query: "different" } },
    { success: false },
  ]) {
    const f = fixture();
    Object.assign(f.completed, change);
    assert.deepEqual(await f.run(), {
      status: "invalid",
      reason: "mismatched-call",
    });
  }
});

test("a missing turn ID or failed, unrelated or unfinished turn cannot score", async () => {
  const missing = fixture();
  missing.replies["turn/start"] = {};
  assert.deepEqual(await missing.run(), {
    status: "invalid",
    reason: "missing-turn",
  });

  for (const change of [{ id: "other" }, { status: "failed" }, null]) {
    const f = fixture();

    if (change) Object.assign(f.end, change);
    else f.events.splice(1, 1);

    assert.deepEqual(await f.run(), {
      status: "invalid",
      reason: "incomplete-turn",
    });
  }
});
