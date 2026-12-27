import assert from "node:assert/strict";
import test from "node:test";
import { exchange, preflight, runClaude } from "./claude.mjs";

const model = "claude-sonnet-4-6";

const email = "fixture@example.invalid";

const tool = "omnyo_lookup";

const server = "omnyo-bridge";

const fullName = "mcp__" + server + "__" + tool;

const auth = {
  loggedIn: true,
  authMethod: "claude.ai",
  apiProvider: "firstParty",
  subscriptionType: "pro",
  email,
};

function fixture() {
  const valid = { utilization: 22, resets_at: "2099-01-01T00:00:00Z" };

  const controls = {
    initialize: {
      account: { email, apiProvider: "firstParty", subscriptionType: "pro" },
      fast_mode_state: "off",
    },
    get_hooks_listing: { policy: { allDisabled: true, policyHookCount: 0 } },
    mcp_status: {
      mcpServers: [
        {
          name: server,
          status: "connected",
          source: "dynamic",
          tools: [{ name: tool }],
        },
      ],
    },
    get_context_usage: { memoryFiles: [], systemTools: [], model },
    get_usage: {
      subscription_type: "pro",
      rate_limits_available: true,
      rate_limits: {
        five_hour: valid,
        seven_day: valid,
        extra_usage: { is_enabled: false },
      },
      session: { total_cost_usd: 0 },
    },
  };

  const init = {
    type: "system",
    subtype: "init",
    model,
    apiKeySource: "none",
    permissionMode: "dontAsk",
    plugins: [],
    skills: [],
    tools: [fullName],
    mcp_servers: [{ name: server, status: "connected", source: "dynamic" }],
  };

  const call = {
    type: "tool_use",
    id: "fixture-1",
    name: fullName,
    input: { key: "workflow" },
  };

  const reply = {
    type: "tool_result",
    tool_use_id: call.id,
    content: "private-fixture-content",
  };

  const usage = {
    input_tokens: 80,
    output_tokens: 12,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 16,
  };

  const result = {
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 2,
    duration_ms: 100,
    modelUsage: { [model]: {} },
    usage: { ...usage, internal: "omit" },
    result: "done",
    permission_denials: [],
    stop_reason: "end_turn",
  };

  const turn = [
    init,
    { type: "assistant", message: { model, content: [call] } },
    { type: "user", message: { content: [reply] } },
    {
      type: "assistant",
      message: { model, content: [{ type: "text", text: result.result }] },
    },
    result,
  ];

  for (const event of turn) event.session_id = "fixture";

  const sent = [];

  const options = {
    auth,
    model: "sonnet",
    system: "synthetic policy",
    prompt: "test",
    tools: [tool],
  };

  const replay = () => {
    const responses = Object.entries(controls).map(([id, response]) => ({
      type: "control_response",
      response: { subtype: "success", request_id: id, response },
    }));

    if (options.pending)
      responses.splice(2, 0, {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "mcp_status",
          response: {
            mcpServers: [
              { name: server, status: "pending", source: "dynamic" },
            ],
          },
        },
      });

    return exchange(options, [...responses, ...turn].values(), (event) =>
      sent.push(event),
    );
  };

  return {
    controls,
    init,
    call,
    reply,
    result,
    usage,
    turn,
    sent,
    options,
    replay,
  };
}

test("sends a single prompt after fresh checks and releases only trial data", async () => {
  const f = fixture();

  assert.deepEqual(await f.replay(), {
    status: "ok",
    answer: "done",
    calls: [{ name: tool, input: f.call.input }],
    model,
    usage: { ...f.usage, num_turns: 2, duration_ms: 100 },
  });
  assert.equal(f.sent[0].request.appendSystemPrompt, f.options.system);
  assert.equal(f.sent.at(-2).request.skip_behaviors, true);
  assert.equal(f.sent.filter((e) => e.type === "user").length, 1);
  assert.equal(f.sent.at(-1).message.content, f.options.prompt);
});

test("actions in the same assistant message cannot rely on a lookup result", async () => {
  const f = fixture();
  f.options.tools.push("glance_set");
  f.controls.mcp_status.mcpServers[0].tools.push({ name: "glance_set" });
  const name = "mcp__" + server + "__glance_set";
  f.init.tools.push(name);
  f.turn[1].message.content.push({ ...f.call, id: "second", name });
  f.turn[2].message.content.push({ ...f.reply, tool_use_id: "second" });
  assert.equal((await f.replay()).premature, true);
});

test("control-only probe exercises MCP without auth or user messages", async () => {
  const f = fixture();
  f.options.probe = true;
  f.options.auth = null;
  f.controls.initialize.account = { apiProvider: "firstParty" };
  assert.deepEqual(await f.replay(), {
    status: "ok",
    probe: true,
    connectedTools: 1,
    model,
  });
  assert.deepEqual(
    f.sent.map((e) => e.request?.subtype),
    ["initialize", "get_hooks_listing", "mcp_status", "get_context_usage"],
  );
});

test("a starting bridge must connect before context or user content", async () => {
  const f = fixture();
  f.options.pending = true;
  assert.equal((await f.replay()).status, "ok");
  assert.deepEqual(
    f.sent.slice(2, 5).map((event) => event.request.subtype),
    ["mcp_status", "mcp_status", "get_context_usage"],
  );
  assert.equal(f.sent.filter((event) => event.type === "user").length, 1);
});

test("preflight never sends user content", async () => {
  const f = fixture();

  f.options.tools = [];
  f.options.prompt = undefined;
  f.controls.mcp_status.mcpServers = [];
  assert.deepEqual(await f.replay(), { status: "ok" });
  assert.ok(f.sent.every((e) => e.type === "control_request"));
});

test("fails closed before sending when account, spend or isolation is uncertain", async () => {
  for (const change of [
    (f) => {
      f.options.auth = { ...auth, authMethod: "apiKey" };
    },
    (f) => {
      f.controls.initialize.account.email = "other@example.invalid";
    },
    (f) => {
      f.controls.initialize.account.apiProvider = "gateway";
    },
    (f) => {
      f.controls.initialize.fast_mode_state = "on";
    },
    (f) => {
      f.controls.get_usage.rate_limits_available = false;
    },
    (f) => {
      f.controls.get_usage.rate_limits.extra_usage = null;
    },
    (f) => {
      f.controls.get_usage.rate_limits.extra_usage.is_enabled = true;
    },
    (f) => {
      f.controls.get_usage.rate_limits.extra_usage.credits_can_pay = "yes";
    },
    (f) => {
      f.controls.get_usage.rate_limits.five_hour.utilization = 100;
    },
    (f) => {
      f.controls.get_usage.rate_limits.seven_day.resets_at = "2020-01-01";
    },
    (f) => {
      f.controls.get_hooks_listing.policy.policyHookCount = 1;
    },
    (f) => {
      f.controls.get_context_usage.memoryFiles.push({});
    },
    (f) => {
      f.controls.mcp_status.mcpServers.push({});
    },
    (f) => {
      f.controls.mcp_status.mcpServers[0].source = "plugin";
    },
  ]) {
    const f = fixture();

    change(f);
    const result = await f.replay();

    assert.equal(result.status, "blocked");
    assert.ok(!JSON.stringify(result).includes(email));
    assert.ok(!f.sent.some((e) => e.type === "user"));
  }
});

test("rejects tool and completion mismatches even with plausible final text", async () => {
  for (const change of [
    (f) => {
      f.turn.splice(1, 0, { type: "system", subtype: "permission_denied" });
    },
    (f) => {
      f.turn.splice(1, 0, {
        type: "system",
        subtype: "model_refusal_fallback",
      });
    },
    (f) => {
      f.init.tools.push("Bash");
    },
    (f) => {
      f.init.model = "claude-opus-4-8";
    },
    (f) => {
      f.call.name = "mcp__foreign__" + tool;
    },
    (f) => {
      f.reply.tool_use_id = "other";
    },
    (f) => {
      f.turn.splice(2, 1);
    },
    (f) => {
      f.result.is_error = true;
    },
    (f) => {
      f.result.session_id = "foreign";
    },
    (f) => {
      f.result.stop_reason = "max_tokens";
    },
    (f) => {
      f.result.permission_denials.push({});
    },
    (f) => {
      f.turn.push(f.result);
    },
    (f) => {
      f.turn.push({
        type: "rate_limit_event",
        rate_limit_info: { isUsingOverage: true },
      });
    },
  ]) {
    const f = fixture();

    change(f);
    assert.notEqual((await f.replay()).status, "ok");
  }
});

test("refuses caller-supplied executable code before auth", async () => {
  const options = {
    ...fixture().options,
    cwd: "/synthetic",
    mcp: { command: process.execPath, args: ["-e", "0"] },
  };

  assert.deepEqual(await runClaude(options), {
    status: "invalid",
    reason: "invalid-fixture",
  });
});

test("respects cancellation before starting the CLI", async () => {
  const result = await preflight({
    cwd: process.cwd(),
    signal: AbortSignal.abort(),
  });

  assert.deepEqual(result, { status: "invalid", reason: "cancelled" });
});
