import { spawn } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { cliEnvironment, exchangeWithCli } from "./stdio.mjs";

const agentName = "fleet-fixture";

const agent = `---
name: fleet-fixture
description: Exercise the supplied isolated tools
mainAgent: true
subagent: false
inheritCustomizations: false
excludeDefaultComponents: true
tools: []
---
# Instructions
Use only the supplied synthetic tools. No external actions are available.
`;

const commands = ["compact", "learn", "plan", "usage"];

function stopStatusHelpers(pid) {
  if (!pid) return;

  try {
    process.kill(-pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

async function statusCommand(args, { cwd, signal }) {
  const child = spawn("agy", args, {
    cwd,
    env: cliEnvironment("agy"),
    stdio: ["ignore", "pipe", "ignore"],
    detached: true,
    signal,
    timeout: 25000,
    killSignal: "SIGKILL",
  });

  let stdout = "";
  const drained = new Promise((resolve) => child.stdout.once("end", resolve));

  try {
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (stdout.length + chunk.length > 256 * 1024) {
          child.kill("SIGKILL");

          return;
        }

        stdout += chunk;
      });
      child.once("exit", (code) => {
        if (code !== 0) reject(new Error("Agy status unavailable"));
        else resolve();
      });
    });
  } finally {
    stopStatusHelpers(child.pid);
  }

  await drained;

  return stdout;
}

const flags = ["--settings", JSON.stringify({ useG1Credits: false })];

const invalid = (reason) => ({ status: "invalid", reason });

const blocked = (reason) => ({ status: "blocked", reason });

export function eligible(usage, credits) {
  const ok = (result, name) =>
    result?.status === "SUCCESS" &&
    result.num_turns === 0 &&
    result.command?.name === name;

  if (
    !ok(usage, "usage") ||
    !ok(credits, "credits") ||
    credits.command.data?.remaining_credits !== 0
  )
    return false;
  const groups = usage.command.data?.groups;

  return (
    Array.isArray(groups) &&
    groups.length > 0 &&
    groups.every(
      (g) =>
        Array.isArray(g.buckets) &&
        g.buckets.length > 0 &&
        g.buckets.every(
          (b) =>
            !b.disabled &&
            typeof b.remaining_fraction === "number" &&
            b.remaining_fraction > 0 &&
            b.remaining_fraction <= 1,
        ),
    )
  );
}

async function included(options) {
  if (process.platform === "win32") return false;
  const read = (args) => statusCommand(args, options);

  try {
    if ((await read(["--version"])).trim() !== "1.6.4") return false;
    const login = await read(["login", "--status"]);

    if (
      !/google/i.test(login) ||
      !/oauth/i.test(login) ||
      /api key/i.test(login)
    )
      return false;

    const [usage, credits] = await Promise.all([
      read([...flags, "usage", "--json"]),
      read([
        ...flags,
        "--no-server",
        "--output-format",
        "json",
        "-p",
        "/credits",
      ]),
    ]);

    return eligible(JSON.parse(usage), JSON.parse(credits));
  } catch {
    return false;
  }
}

function fixtureTool(name, tools) {
  return tools.find((tool) =>
    [
      tool,
      "mcp_omnyo-bridge_" + tool,
      "mcp__omnyo-bridge__" + tool,
      "mcp_omnyo_bridge_" + tool,
    ].includes(name),
  );
}

export async function exchange({ request, write, read }, options) {
  const { root, cwd, model, prompt, system, mcp, tools, probe } = options;

  const init = await request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    clientInfo: { name: "omnyo_fleet_eval", version: "1" },
  });

  if (
    init.protocolVersion !== 1 ||
    init.agentCapabilities?._meta?.antigravity?.systemPrompt?.append !== true
  )
    return blocked("unsupported-system-prompt");
  const meta = { disableBuiltInTools: true };

  let inventory;

  const observe = (message) => {
    const update = message.params?.update;

    if (
      message.method === "session/update" &&
      update?.sessionUpdate === "available_commands_update"
    ) {
      inventory = {
        sessionId: message.params.sessionId,
        names: update.availableCommands?.map((c) => c.name).sort(),
      };
    }
  };

  const session = await request(
    "session/new",
    {
      cwd,
      mcpServers: [
        { name: "omnyo-bridge", command: mcp.command, args: mcp.args, env: [] },
      ],
      _meta: {
        ...meta,
        antigravity: {
          systemPrompt: { append: system },
          eagerMcpServers: ["omnyo-bridge"],
        },
      },
    },
    observe,
  );

  const { sessionId } = session;

  if (!sessionId) return blocked("missing-session");

  try {
    const active = session.configOptions?.find(
      (opt) => opt.id === "model",
    )?.currentValue;

    const exact = session.models?.currentModelId;

    if (
      active !== model ||
      !(
        exact === model ||
        ["low", "medium", "high", "xhigh"].some(
          (e) => exact === model + "-" + e,
        )
      )
    )
      return blocked("unexpected-model");
    const path = join(root, "inventory.json");
    const deadline = Date.now() + 10000;

    while (!existsSync(path) && Date.now() < deadline)
      await delay(100, undefined, { signal: options.signal });

    if (
      !existsSync(path) ||
      !isDeepStrictEqual(JSON.parse(readFileSync(path, "utf8")), tools)
    )
      return blocked("missing-mcp-inventory");

    while (!inventory) {
      const message = await read();

      if (message.id != null) return blocked("unexpected-startup-request");
      observe(message);
    }

    if (
      inventory.sessionId !== sessionId ||
      !isDeepStrictEqual(commands, inventory.names)
    )
      return blocked("unconfirmed-agent");

    if (probe) return { status: "ok", probe: true, model: exact };
    const calls = new Map();
    let answer = "";
    let reason;
    let premature = false;

    const receive = ({ id, method, params }) => {
      if (params?.sessionId !== sessionId) throw new Error("Wrong session");

      if (method === "session/request_permission") {
        const name = fixtureTool(params.toolCall?.name, tools);
        const grant = params.options?.find((o) => o.kind === "allow_once");

        if (
          !name ||
          !grant ||
          !params.toolCall.name.startsWith("mcp_") ||
          (params.toolCall.kind && params.toolCall.kind !== "other")
        )
          throw new Error("Unavailable permission");
        write({
          id,
          result: {
            outcome: { outcome: "selected", optionId: grant.optionId },
          },
        });

        return;
      }

      if (id != null || method !== "session/update")
        throw new Error("Unexpected request");
      const u = params.update;

      if (
        u.sessionUpdate === "agent_message_chunk" &&
        u.content?.type === "text"
      )
        answer += u.content.text;

      if (!["tool_call", "tool_call_update"].includes(u.sessionUpdate)) return;
      const key = u.toolCallId;
      let call = calls.get(key);

      if (!call) {
        if (!key || calls.size >= 32 || u.sessionUpdate !== "tool_call")
          throw new Error("Unexpected tool");

        if ([...calls.values()].some((t) => !t.done)) premature = true;
        call = {};
        calls.set(key, call);
      }

      if (process.env.FLEET_EVAL_DIAGNOSTICS === "1") {
        process.stderr.write(
          JSON.stringify({
            event: u.sessionUpdate,
            name:
              fixtureTool(u.name, tools) ??
              ([
                "call_mcp_tool",
                "list_mcp_resources",
                "list_mcp_tools",
                "search_mcp_tools",
              ].includes(u.name)
                ? u.name
                : u.name
                  ? "other"
                  : "missing"),
            hasTitle: typeof u.title === "string",
            terminal: ["completed", "failed"].includes(u.status),
            input: [u.rawInput, u.args].map((v) =>
              !v
                ? null
                : {
                    size: Object.keys(v).length,
                    summary: Object.hasOwn(v, "toolSummary"),
                    typed: typeof v,
                  },
            ),
          }) + "\n",
        );
      }

      if (u.name) {
        const name = fixtureTool(u.name, tools);

        if (!name || (call.name && call.name !== name)) reason = "unknown-tool";
        call.name = name;
      }

      for (const raw of [u.rawInput, u.args]) {
        if (raw == null) continue;

        const input =
          typeof raw?.toolSummary === "string"
            ? Object.fromEntries(
                Object.entries(raw).filter(
                  ([field]) => field !== "toolSummary",
                ),
              )
            : raw;

        if (call.input && !isDeepStrictEqual(call.input, input))
          reason = "conflicting-input";
        call.input = input;
      }

      if (["completed", "failed"].includes(u.status)) call.done = true;
    };

    const result = await request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: prompt }], _meta: meta },
      receive,
    );

    if (reason) return invalid(reason);

    if (
      result.stopReason !== "end_turn" ||
      [...calls.values()].some((c) => !c.name || !c.input || !c.done)
    )
      return invalid("incomplete-turn");
    const totals = result.usage;

    return {
      status: "ok",
      model: exact,
      answer,
      premature,
      calls: [...calls.values()].map(({ name, input }) => ({ name, input })),
      usage: totals
        ? {
            input: totals.inputTokens,
            output: totals.outputTokens,
            cached: totals.cachedReadTokens,
          }
        : undefined,
    };
  } finally {
    await request("session/close", { sessionId });
  }
}

export async function runAgy(options) {
  if (!(await included(options))) return blocked("unverified-included-usage");

  const home = join(options.root, ".gemini");
  const directory = join(home, "config", "agents", agentName);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, "agent.md"), agent, {
    flag: "wx",
    mode: 0o600,
  });

  return exchangeWithCli(
    "agy",
    [
      ...flags,
      "acp",
      "--agent",
      agentName,
      "--gemini-dir",
      home,
      "--stdio",
      "--sandbox",
      "--include-default-customizations=false",
      "--disable-telemetry",
    ],
    options,
    exchange,
  );
}
