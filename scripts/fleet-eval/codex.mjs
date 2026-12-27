import { exchangeWithCli } from "./stdio.mjs";
import { isDeepStrictEqual } from "node:util";
import {
  validateNativeCodexAllowance,
  withNativeWorkflowAccount,
} from "../../plugins/account-pool/src/native-workflow-eligibility.ts";

const blocked = (reason) => ({ status: "blocked", reason });

const invalid = (reason) => ({ status: "invalid", reason });

export function isolated(session, model) {
  return (
    session?.isolatedDynamicTools === true &&
    session.modelProvider === "openai" &&
    session.model === model &&
    session.thread?.ephemeral === true &&
    !!session.thread.id &&
    session.serviceTier === "default" &&
    session.approvalPolicy === "never" &&
    session.sandbox?.type === "readOnly" &&
    !session.thread.environments?.length &&
    !session.instructionSources?.length
  );
}

export async function exchange(channel, options) {
  const { cwd, model, system, prompt, definitions, invoke, probe, accountId } =
    options;

  const { request, read, write } = channel;
  await request("initialize", {
    clientInfo: { name: "omnyo_fleet_eval", version: "1" },
    capabilities: { experimentalApi: true },
  });
  write({ method: "initialized", params: {} });
  const account = await request("account/read", { refreshToken: false });
  const quota = await request("account/rateLimits/read", {});

  try {
    validateNativeCodexAllowance({ account, quota }, accountId);
  } catch {
    return blocked("unverified-included-usage");
  }

  const session = await request("thread/start", {
    model,
    modelProvider: "openai",
    cwd,
    serviceTier: "default",
    ephemeral: true,
    approvalPolicy: "never",
    sandbox: "read-only",
    environments: [],
    isolatedDynamicTools: true,
    selectedCapabilityRoots: [],
    allowProviderModelFallback: false,
    baseInstructions:
      "Use only the supplied synthetic tools. No external actions are available.",
    developerInstructions: system,
    dynamicTools: definitions.map(({ name, description, inputSchema }) => ({
      type: "function",
      name,
      description,
      inputSchema,
    })),
  });

  if (!isolated(session, model)) return blocked("unconfirmed-isolation");

  if (probe) return { status: "ok", probe: true, model };
  const threadId = session.thread.id;

  const { turn } = await request("turn/start", {
    threadId,
    effort: "low",
    serviceTier: "default",
    environments: [],
    input: [{ type: "text", text: prompt, text_elements: [] }],
  });

  if (!turn?.id) return invalid("missing-turn");
  const calls = new Map();
  let answer = "";
  let usage;
  let premature = false;
  const permitted = new Set(definitions.map((t) => t.name));

  for (;;) {
    const { id, method, params: p } = await read();

    if (id != null && method !== "item/tool/call")
      return invalid("unexpected-request");

    if (p?.threadId !== threadId) {
      if (id != null) return invalid("unexpected-thread");
      continue;
    }

    if (method === "item/tool/call") {
      if (
        id == null ||
        p.turnId !== turn.id ||
        !p.callId ||
        calls.has(p.callId) ||
        !permitted.has(p.tool) ||
        p.namespace ||
        calls.size >= 32
      )
        return invalid("unexpected-tool-call");

      if ([...calls.values()].some((c) => !c.completed)) premature = true;
      const response = await invoke(p.tool, p.arguments);
      const success = !response.error;
      calls.set(p.callId, {
        name: p.tool,
        input: p.arguments,
        success,
        completed: false,
      });
      write({
        id,
        result: {
          success,
          contentItems: [{ type: "inputText", text: JSON.stringify(response) }],
        },
      });
    }

    if (method === "item/completed" || method === "item/started") {
      const item = p.item;

      if (
        p.turnId !== turn.id ||
        ![
          "dynamicToolCall",
          "agentMessage",
          "reasoning",
          "userMessage",
        ].includes(item?.type)
      )
        return invalid("unexpected-item");

      if (method === "item/started") continue;

      if (item.type === "dynamicToolCall") {
        const call = calls.get(item.id);

        if (
          !call ||
          call.completed ||
          call.name !== item.tool ||
          !isDeepStrictEqual(item.arguments, call.input) ||
          item.success !== call.success
        )
          return invalid("mismatched-call");
        call.completed = true;
      }

      if (item.type === "agentMessage" && item.phase !== "commentary")
        answer = item.text;
    }

    if (method === "thread/tokenUsage/updated" && p.turnId === turn.id) {
      const total = p.tokenUsage?.total;

      if (total)
        usage = {
          input: total.inputTokens,
          output: total.outputTokens,
          cached: total.cachedInputTokens,
        };
    }

    if (method === "turn/completed") {
      if (
        p.turn?.id !== turn.id ||
        p.turn.status !== "completed" ||
        [...calls.values()].some((c) => !c.completed)
      )
        return invalid("incomplete-turn");

      return {
        status: "ok",
        model,
        usage,
        answer,
        premature,
        calls: [...calls.values()].map(({ name, input }) => ({ name, input })),
      };
    }
  }
}

export async function prepareCodex(signal) {
  if (process.env.OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND) return null;

  try {
    return await withNativeWorkflowAccount(
      signal,
      async ({ accountId }) => accountId,
    );
  } catch {
    return null;
  }
}

export async function runCodex(options) {
  const { accountId } = options;

  if (!accountId) return blocked("unverified-included-usage");

  return exchangeWithCli(
    "codex",
    [
      "app-server",
      "--stdio",
      "--forced-login-method",
      "chatgpt",
      ...[
        "features.plugins=false",
        "features.hooks=false",
        "features.apps=false",
        "mcp_servers={}",
        'model_provider="openai"',
        "check_for_update_on_startup=false",
      ].flatMap((v) => ["-c", v]),
    ],
    options,
    exchange,
  );
}
