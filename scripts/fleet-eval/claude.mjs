import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);

const bridge = "omnyo-bridge";

const prefix = "mcp__" + bridge + "__";

const server = fileURLToPath(new URL("./server.mjs", import.meta.url));

const blocked = (reason) => ({ status: "blocked", reason });

const invalid = (reason) => ({ status: "invalid", reason });

const settings = {
  disableAllHooks: true,
  disableBundledSkills: true,
  syncClaudeAiSkills: false,
  syncClaudeAiPlugins: false,
  autoMemoryEnabled: false,
  enableWorkflows: false,
  fastMode: false,
  switchModelsOnFlag: false,
  claudeMdExcludes: ["**/CLAUDE*.md", "**/AGENTS.md", "**/.claude/rules/**"],
};

const common = [
  "--restricted",
  "--setting-sources=",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-chrome",
  "--settings",
  JSON.stringify(settings),
];

function subscription(auth) {
  return (
    auth?.loggedIn === true &&
    auth.authMethod === "claude.ai" &&
    auth.apiProvider === "firstParty" &&
    typeof auth.email === "string" &&
    auth.email.length > 0 &&
    (auth.loginExpiresAt == null ||
      Date.parse(auth.loginExpiresAt) > Date.now())
  );
}

function allowance(auth, account, usage) {
  const limits = usage?.rate_limits;
  const plan = usage?.subscription_type;

  if (
    !["pro", "max", "team", "enterprise"].includes(plan) ||
    account.subscriptionType !== plan ||
    (auth.subscriptionType != null && auth.subscriptionType !== plan) ||
    usage.rate_limits_available !== true ||
    usage.session?.total_cost_usd !== 0
  )
    return blocked("subscription-unverified");

  const extra = limits?.extra_usage;

  if (
    extra?.is_enabled !== false ||
    ("credits_can_pay" in extra &&
      !["no", false].includes(extra.credits_can_pay))
  )
    return blocked("extra-usage-not-disabled");

  const windows = [
    limits.five_hour,
    limits.seven_day,
    ...Object.entries(limits).flatMap(([key, value]) =>
      key.startsWith("seven_day_") && value != null ? [value] : [],
    ),
    ...(limits.model_scoped ?? []),
  ];

  if (
    !windows.every(
      (window) =>
        Number.isFinite(window?.utilization) &&
        window.utilization >= 0 &&
        window.utilization < 100 &&
        (Date.parse(window.resets_at) > Date.now() ||
          (window.utilization === 0 && window.resets_at === null)),
    )
  )
    return blocked("included-quota-unavailable");

  return { status: "ok" };
}

function exact(names, expected) {
  return (
    Array.isArray(names) &&
    names.length === expected.length &&
    expected.every((name) => names.includes(name))
  );
}

function matchingModel(model, actual) {
  return (
    typeof actual === "string" &&
    /^claude-(sonnet|haiku|opus)-\d+(?:-\d+)*$/u.test(actual) &&
    (model === actual || actual.startsWith("claude-" + model + "-"))
  );
}

function isolated(servers, tools, checkTools = true) {
  if (tools.length === 0) return servers?.length === 0;

  const source = servers?.[0];

  return (
    servers?.length === 1 &&
    source?.name === bridge &&
    source.status === "connected" &&
    source.source === "dynamic" &&
    (!checkTools ||
      exact(
        source.tools?.map((tool) => tool.name),
        tools,
      ))
  );
}

async function collect(events, model, tools) {
  const calls = [];
  const pending = new Set();
  const ids = new Set();
  const messages = new Set();
  let premature = false;
  let session;
  let result;

  for await (const event of events) {
    if (event.type === "rate_limit_event") {
      const rate = event.rate_limit_info;

      if (
        !rate ||
        !["allowed", "allowed_warning"].includes(rate.status) ||
        rate.overageEnabled ||
        rate.isUsingOverage ||
        rate.overageInUse ||
        rate.overageStatus?.startsWith("allowed") ||
        rate.rateLimitType === "overage"
      )
        return blocked("included-quota-unavailable");
    } else if (
      event.type === "system" &&
      ["model_refusal_fallback", "permission_denied"].includes(event.subtype)
    ) {
      return invalid("unexpected-session-change");
    } else if (event.type === "system" && event.subtype === "init") {
      if (
        session ||
        !event.session_id ||
        !matchingModel(model, event.model) ||
        event.apiKeySource !== "none" ||
        event.permissionMode !== "dontAsk" ||
        event.fast_mode_state === "on" ||
        event.plugins?.length !== 0 ||
        event.skills?.length !== 0 ||
        !exact(
          event.tools,
          tools.map((name) => prefix + name),
        ) ||
        !isolated(event.mcp_servers, tools, false)
      )
        return blocked("unexpected-session");

      session = event;
    } else if (event.type === "assistant" || event.type === "user") {
      if (
        !session ||
        event.session_id !== session.session_id ||
        result ||
        event.parent_tool_use_id ||
        event.error ||
        !Array.isArray(event.message?.content) ||
        (event.type === "assistant" && event.message.model !== session.model)
      )
        return invalid("unexpected-message");

      for (const block of event.message.content) {
        if (block.type === "tool_use") {
          const name = block.name.slice(prefix.length);

          if (
            event.type !== "assistant" ||
            block.name !== prefix + name ||
            !tools.includes(name) ||
            !block.id ||
            ids.has(block.id) ||
            !block.input ||
            typeof block.input !== "object" ||
            Array.isArray(block.input)
          )
            return invalid("unexpected-call");

          const messageId = event.message.id;

          const parallel =
            pending.size > 0 || (messageId && messages.has(messageId));

          const independentRead =
            name === "omnyo_lookup" ||
            block.input.request?.action === "list" ||
            (name === "workspace" &&
              ["read", "status", "unit"].includes(block.input.action));

          if (parallel && !independentRead) premature = true;

          if (messageId) messages.add(messageId);
          ids.add(block.id);
          pending.add(block.id);
          calls.push({ name, input: block.input });
        } else if (
          block.type === "tool_result" &&
          (event.type !== "user" || !pending.delete(block.tool_use_id))
        )
          return invalid("unexpected-tool-result");
      }
    } else if (event.type === "result") {
      if (
        result ||
        !session ||
        event.session_id !== session.session_id ||
        pending.size ||
        event.subtype !== "success" ||
        event.is_error !== false ||
        event.stop_reason !== "end_turn" ||
        event.permission_denials?.length !== 0 ||
        !event.result?.trim() ||
        event.queued_turn_count ||
        event.fast_mode_state === "on" ||
        !exact(Object.keys(event.modelUsage ?? {}), [session.model])
      )
        return invalid("incomplete-turn");

      result = event;
    } else if (event.type === "control_request")
      return blocked("unexpected-permission");
  }

  if (!result) return invalid("missing-result");

  const {
    input_tokens,
    output_tokens,
    cache_creation_input_tokens,
    cache_read_input_tokens,
  } = result.usage;

  const usage = {
    input_tokens,
    output_tokens,
    cache_creation_input_tokens,
    cache_read_input_tokens,
    num_turns: result.num_turns,
    duration_ms: result.duration_ms,
  };

  if (!Object.values(usage).every((n) => Number.isSafeInteger(n) && n >= 0))
    return invalid("invalid-usage");

  return {
    status: "ok",
    answer: result.result,
    ...(premature ? { premature } : {}),
    model: session.model,
    calls,
    usage,
  };
}

export async function exchange(
  { auth, model, system = "", prompt, tools = [], probe = false, signal },
  events,
  send,
) {
  if (!probe && !subscription(auth)) return blocked("claude-login-required");

  async function control(subtype, fields = {}) {
    send({
      type: "control_request",
      request_id: subtype,
      request: { subtype, ...fields },
    });

    for (;;) {
      const { value: event, done } = await events.next();

      if (done) return null;

      if (event.type === "system" && event.subtype !== "init") continue;

      const reply = event.response;

      return event.type === "control_response" &&
        reply?.request_id === subtype &&
        reply.subtype === "success"
        ? reply.response
        : null;
    }
  }

  const init = await control("initialize", {
    skills: [],
    appendSystemPrompt: system,
    title: "Local tool eval",
    agentProgressSummaries: false,
    promptSuggestions: false,
  });

  const account = init?.account;

  if (
    account?.apiProvider !== "firstParty" ||
    (!probe && account.email !== auth.email) ||
    (account.apiKeySource && account.apiKeySource !== "none") ||
    init.fast_mode_state === "on"
  )
    return blocked("subscription-mismatch");

  const policy = (await control("get_hooks_listing"))?.policy;

  if (
    policy?.allDisabled !== true ||
    policy.policyHookCount !== 0 ||
    policy.policyUnreadable
  )
    return blocked("unexpected-hooks");

  const until = Date.now() + 15000;

  for (;;) {
    const servers = (await control("mcp_status"))?.mcpServers;

    if (isolated(servers, tools)) break;

    const pending =
      Array.isArray(servers) &&
      (servers.length === 0 ||
        (servers.length === 1 &&
          servers[0].name === bridge &&
          servers[0].status === "pending"));

    if (!tools.length || !pending || Date.now() >= until)
      return blocked("unexpected-mcp");
    await delay(100, undefined, { signal });
  }

  const context = await control("get_context_usage", { detail: "summary" });

  if (
    context?.memoryFiles?.length !== 0 ||
    context.systemTools?.length ||
    context.skills?.includedSkills ||
    !matchingModel(model, context.model)
  )
    return blocked("unexpected-context");

  if (probe)
    return {
      status: "ok",
      probe: true,
      connectedTools: tools.length,
      model: context.model,
    };

  const quota = allowance(
    auth,
    account,
    await control("get_usage", { skip_behaviors: true }),
  );

  if (quota.status !== "ok" || !prompt) return quota;

  send({
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: { role: "user", content: prompt },
  });

  return collect(events, model, tools);
}

async function* decode(stream) {
  for await (const line of createInterface({ input: stream })) {
    if (line.trim()) yield JSON.parse(line);
  }
}

async function run(options) {
  const { cwd, model, timeoutMs = 60_000, signal } = options;

  if (
    typeof cwd !== "string" ||
    !isAbsolute(cwd) ||
    !/^(?:sonnet|haiku|opus|claude-(?:sonnet|haiku|opus)(?:-\d+)+)$/u.test(
      model,
    ) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 600_000
  )
    return invalid("invalid-options");

  const deadline = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;

  if (stop.aborted) return invalid("cancelled");
  const platform = mkdtempSync(join(cwd, "platform-"));

  try {
    return await launch(options, platform, deadline, stop);
  } finally {
    rmSync(platform, { recursive: true, force: true });
  }
}

async function launch(options, platform, deadline, stop) {
  const { cwd, model, tools = [], mcp } = options;

  const env = {
    ANTHROPIC_CONFIG_DIR: platform,
    HOME: homedir(),
    PATH: process.env.PATH,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_1M_CONTEXT: "1",
    ENABLE_TOOL_SEARCH: "0",
  };

  const cancel = () => invalid(deadline.aborted ? "timeout" : "cancelled");
  let auth;

  if (stop.aborted) return cancel();

  if (!options.probe) {
    try {
      const { stdout } = await execute(
        "claude",
        [...common, "auth", "status", "--json"],
        {
          cwd,
          env,
          signal: stop,
          maxBuffer: 64 * 1024,
          killSignal: "SIGKILL",
        },
      );

      auth = JSON.parse(stdout);
    } catch (error) {
      if (stop.aborted) return cancel();

      if (error.code === "ENOENT") return blocked("claude-unavailable");

      try {
        if (JSON.parse(error.stdout)?.loggedIn === false)
          return blocked("claude-login-required");
      } catch {
        return blocked("auth-status-unavailable");
      }

      return blocked("auth-status-unavailable");
    }

    if (!subscription(auth)) return blocked("claude-login-required");
  }

  const args = [
    ...common,
    "-p",
    "--verbose",
    "--no-session-persistence",
    "--tools=",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--model",
    model,
    "--max-turns",
    "16",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--prompt-suggestions",
    "false",
    "--disallowedTools",
    "ToolSearch,ListMcpResourcesTool,ReadMcpResourceTool",
  ];

  if (mcp) {
    let loader;

    try {
      loader = import.meta.resolve("tsx");
    } catch {
      return invalid("fixture-loader-unavailable");
    }

    const local = {
      command: process.execPath,
      args: ["--conditions=source", "--import", loader, server, cwd],
    };

    args.push(
      "--mcp-config",
      JSON.stringify({ mcpServers: { [bridge]: local } }),
      "--allowedTools",
      tools.map((name) => prefix + name).join(","),
    );
  }

  const detached = process.platform !== "win32";

  const child = spawn("claude", args, {
    cwd,
    env,
    detached,
    stdio: ["pipe", "pipe", "ignore"],
  });

  const closed = once(child, "close").then(
    ([code]) => code,
    () => -1,
  );

  const kill = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null)
      return;

    try {
      process.kill(detached ? -child.pid : child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") child.kill("SIGKILL");
    }
  };

  stop.addEventListener("abort", kill, { once: true });
  child.stdin.on("error", kill);
  let bytes = 0;

  child.stdout.on("data", (chunk) => {
    bytes += chunk.length;

    if (bytes > 4_194_304) kill();
  });

  try {
    stop.throwIfAborted();

    const result = await exchange(
      { ...options, auth, signal: stop },
      decode(child.stdout),
      (event) => {
        stop.throwIfAborted();

        if (options.probe && event.type !== "control_request")
          throw new Error("No model turns during probe");
        child.stdin.write(JSON.stringify(event) + "\n");

        if (event.type === "user") child.stdin.end();
      },
    );

    if (result.status !== "ok") kill();
    else if (!child.stdin.writableEnded) child.stdin.end();

    const code = await closed;

    if (stop.aborted) return cancel();

    if (result.status === "ok" && code !== 0) return invalid("claude-exit");

    return result;
  } catch {
    return stop.aborted ? cancel() : invalid("invalid-stream");
  } finally {
    kill();
    await closed;
    stop.removeEventListener("abort", kill);
  }
}

export async function preflight({
  cwd,
  model = "sonnet",
  signal,
  timeoutMs = 20_000,
}) {
  return run({ cwd, model, signal, timeoutMs });
}

export async function runClaude(options) {
  const { cwd, prompt, system, tools, mcp } = options;

  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    typeof system !== "string" ||
    mcp?.command !== process.execPath ||
    !Array.isArray(mcp.args) ||
    mcp.args.length !== 2 ||
    mcp.args[0] !== server ||
    mcp.args[1] !== cwd ||
    !Array.isArray(tools) ||
    !tools.length ||
    new Set(tools).size !== tools.length ||
    !tools.every(
      (name) => typeof name === "string" && /^[a-zA-Z0-9_-]+$/u.test(name),
    )
  )
    return invalid("invalid-fixture");

  return run({ ...options, model: options.model ?? "sonnet" });
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const result = await preflight({
    cwd: process.cwd(),
    model: process.argv[2],
  });

  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.status === "ok" ? 0 : 1;
}
