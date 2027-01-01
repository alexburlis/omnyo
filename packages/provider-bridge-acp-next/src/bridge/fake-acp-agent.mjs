#!/usr/bin/env node

import { spawn, execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createInterface } from "node:readline";

const fixtures = JSON.parse(
  readFileSync(
    new URL("./fake-acp-agent.fixtures.json", import.meta.url),
    "utf8",
  ),
);

const env = process.env;

const scriptConfig = env.FAKE_ACP_SCRIPT ? JSON.parse(env.FAKE_ACP_SCRIPT) : {};

const flag = (key, fallback = false) =>
  scriptConfig[key] ?? (env[key] === "1" ? true : fallback);

const str = (key, fallback) => scriptConfig[key] ?? env[key] ?? fallback;

const failLoad = flag("FAKE_ACP_FAIL_LOAD");

const loadSession = flag("FAKE_ACP_LOAD_SESSION") || failLoad;

const forkSession = flag("FAKE_ACP_FORK_SESSION");

const forkReuseSourceId = flag("FAKE_ACP_FORK_REUSE_SOURCE_ID");

const usageOnLoad = flag("FAKE_ACP_USAGE_ON_LOAD");

const replayUserMessageOnLoad = flag("FAKE_ACP_REPLAY_ON_LOAD");

const externalUserMessageAfterLoad = flag("FAKE_ACP_EXTERNAL_USER_AFTER_LOAD");

const usageSessionId = str("FAKE_ACP_USAGE_SESSION_ID");

const modelConfig = flag("FAKE_ACP_MODEL_CONFIG");

const modelsField = flag("FAKE_ACP_MODELS_FIELD");

const thoughtLevelConfig = flag("FAKE_ACP_THOUGHT_LEVEL_CONFIG");

const grokContext = flag("FAKE_ACP_GROK_CONTEXT");

const unmappedReasoningConfig = flag("FAKE_ACP_UNMAPPED_REASONING_CONFIG");

const acceptNativeReasoning = flag("FAKE_ACP_ACCEPT_NATIVE_REASONING");

const sessionOptionsConfig = flag("FAKE_ACP_SESSION_OPTIONS");

const antigravityModeConfig = flag("FAKE_ACP_ANTIGRAVITY_MODE_CONFIG");

const sessionOptionRejectedValue = str(
  "FAKE_ACP_SESSION_OPTION_REJECTED_VALUE",
);

const setConfigModelError = flag("FAKE_ACP_SET_CONFIG_MODEL_ERROR");

const setConfigModelErrorValue = str("FAKE_ACP_SET_CONFIG_MODEL_ERROR_VALUE");

const setConfigFastError = flag("FAKE_ACP_SET_CONFIG_FAST_ERROR");

const modelConfigReply = str("FAKE_ACP_MODEL_CONFIG_REPLY");

const emptyModelResult = flag("FAKE_ACP_EMPTY_MODEL_RESULT");

const cursorParameterizedModels = flag("FAKE_ACP_CURSOR_PARAMETERIZED_MODELS");

const requestLog = str("FAKE_ACP_REQUEST_LOG");

const hangInitialize = flag("FAKE_ACP_HANG_INITIALIZE");

const agentVersion = str("FAKE_ACP_AGENT_VERSION");

const authMethods = str("FAKE_ACP_AUTH_METHODS", "")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

const authOptional = flag("FAKE_ACP_AUTH_OPTIONAL");

const terminalAuthArgs = str("FAKE_ACP_TERMINAL_AUTH_ARGS");

const sessionNewError = str("FAKE_ACP_SESSION_NEW_ERROR");

const sessionNewErrorOnArg = str("FAKE_ACP_SESSION_NEW_ERROR_ON_ARG");

const exitOnSessionNew = str("FAKE_ACP_EXIT_ON_SESSION_NEW");

const sessionNewDelayMs = Number(str("FAKE_ACP_SESSION_NEW_DELAY_MS", "0"));

const updatesWithSessionResponse = flag(
  "FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE",
);

const lateModel = str("FAKE_ACP_LATE_MODEL");

const lateModelDelayMs = Number(str("FAKE_ACP_LATE_MODEL_DELAY_MS", "0"));

const ignoreCancel = flag("FAKE_ACP_IGNORE_CANCEL");

const resumeSession = flag("FAKE_ACP_RESUME_SESSION");

const antigravitySystemPromptAppend = flag(
  "FAKE_ACP_ANTIGRAVITY_SYSTEM_PROMPT_APPEND",
);

const mcpHttpCapability = flag("FAKE_ACP_MCP_HTTP");

let sessionBusyPromptsLeft = Number(str("FAKE_ACP_SESSION_BUSY_PROMPTS", "0"));

const UNPROMPTED_DELAY_MS = 150;

if (process.argv.includes("--list-models")) {
  if (env.FAKE_ACP_MODEL_LIST_STDERR) {
    process.stderr.write(`${env.FAKE_ACP_MODEL_LIST_STDERR}\n`);
    process.exit(1);
  }

  process.stdout.write(`${env.FAKE_ACP_MODEL_LINES ?? ""}\n`);
  process.exit(0);
}

const sessionId = `fake-sess-${process.pid}`;

const fakeModels = process.env.FAKE_ACP_CUSTOM_MODELS
  ? JSON.parse(process.env.FAKE_ACP_CUSTOM_MODELS)
  : [
      { value: "fake/default", name: "Fake Default" },
      { value: "fake/strong", name: "Fake Strong" },
    ];

const effortsByModel = new Map([
  ["fake/strong", ["none", "low", "medium", "high", "xhigh"]],
]);

const modelCount = Number(str("FAKE_ACP_MODEL_COUNT", "0"));

for (let i = fakeModels.length; i < modelCount; i += 1) {
  const value = `fake/gen-${i}`;
  fakeModels.push({ value, name: `Fake Gen ${i}` });
  effortsByModel.set(value, ["low", "medium", "high"]);
}

let activePromptId = null;

let stuckAfterCancel = false;

let nextAgentRequestId = 1000;

let selectedApproach = "build";

let selectedAntigravityMode = "default";

let webSearchEnabled = false;

let selectedModel = str("FAKE_ACP_INITIAL_MODEL", "fake/default");

let selectedEffort = str("FAKE_ACP_INITIAL_EFFORT", "none");

let selectedFast = str("FAKE_ACP_INITIAL_FAST", "false");

const settingsFile = str("FAKE_ACP_SETTINGS_FILE");

if (settingsFile && existsSync(settingsFile)) {
  ({ selectedModel, selectedEffort, selectedFast } = JSON.parse(
    readFileSync(settingsFile, "utf8"),
  ));
}

const saveSettings = () => {
  if (settingsFile) {
    writeFileSync(
      settingsFile,
      JSON.stringify({ selectedModel, selectedEffort, selectedFast }),
    );
  }
};

let clientSupportsParameterizedModels = false;

let authenticatedMethod = null;

let activeSessionId = sessionId;

const pendingClientRequests = new Map();

let currentMcpServers = [];

process.on("SIGTERM", () => process.exit(0));

if (env.FAKE_ACP_LINGERING_DESCENDANT_PID_FILE) {
  spawn(
    process.execPath,
    [
      "-e",
      [
        "process.on('SIGTERM', () => {});",
        "const fs = require('node:fs');",
        "const f = process.argv[1];",
        "fs.writeFileSync(f + '.tmp', String(process.pid));",
        "fs.renameSync(f + '.tmp', f);",
        "setInterval(() => {}, 1000);",
      ].join(" "),
      env.FAKE_ACP_LINGERING_DESCENDANT_PID_FILE,
    ],
    { stdio: "ignore" },
  );
}

if (env.FAKE_ACP_READY_FILE) {
  writeFileSync(env.FAKE_ACP_READY_FILE, String(process.pid));
}

if (env.FAKE_ACP_LAUNCH_LOG) {
  appendFileSync(env.FAKE_ACP_LAUNCH_LOG, `launch ${process.pid}\n`);
}

let lostSessionError = null;

if (
  env.FAKE_ACP_LOST_SESSION_ERROR &&
  env.FAKE_ACP_LOST_SESSION_FILE &&
  !existsSync(env.FAKE_ACP_LOST_SESSION_FILE)
) {
  writeFileSync(env.FAKE_ACP_LOST_SESSION_FILE, "");
  lostSessionError = JSON.parse(env.FAKE_ACP_LOST_SESSION_ERROR);
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const sendResult = (id, result) => send({ jsonrpc: "2.0", id, result });

const sendError = (id, code, message, data) =>
  send({
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  });

const notifyUpdate = (update, targetSessionId = activeSessionId) =>
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: targetSessionId, update },
  });

const notifyExtensionCompaction = (status, extra = {}) =>
  send({
    jsonrpc: "2.0",
    method: "_cognition.ai/compaction",
    params: { status, sessionId: activeSessionId, ...extra },
  });

const messageChunk = (text) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cursorModelOptions = () =>
  clientSupportsParameterizedModels
    ? fixtures.cursorModels.parameterized
    : fixtures.cursorModels.legacy;

function configOptions() {
  if (cursorParameterizedModels) {
    const models = cursorModelOptions();

    if (!models.some((m) => m.value === selectedModel)) {
      selectedModel = models[0].value;
    }

    const opts = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: selectedModel,
        options: models,
      },
    ];

    if (
      clientSupportsParameterizedModels &&
      (selectedModel.startsWith("grok-") ||
        selectedModel === "claude-sonnet-4-6")
    ) {
      opts.push(
        {
          id: "effort",
          name: "Effort",
          category: "thought_level",
          type: "select",
          currentValue: selectedEffort,
          options: ["low", "medium", "high", "xhigh"].map((value) => ({
            value,
          })),
        },
        {
          id: "fast",
          name: "Fast",
          category: "model_config",
          type: "select",
          currentValue: selectedFast,
          options: [{ value: "false" }, { value: "true" }],
        },
      );
    }

    return opts;
  }

  if (antigravityModeConfig) {
    return [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: selectedAntigravityMode,
        options: [
          { value: "default", name: "Default" },
          { value: "accept-edits", name: "Accept edits" },
          { value: "auto", name: "Auto" },
          { value: "plan", name: "Plan" },
        ],
      },
      {
        id: "web",
        name: "Web search",
        type: "boolean",
        currentValue: webSearchEnabled,
      },
    ];
  }

  if (sessionOptionsConfig) {
    return [
      {
        id: "approach",
        name: "Approach",
        description: "How the agent works on a task",
        category: "mode",
        type: "select",
        currentValue: selectedApproach,
        options: [
          { value: "build", name: "Build" },
          { value: "plan", name: "Plan", description: "Read only" },
        ],
      },
      {
        id: "web",
        name: "Web search",
        type: "boolean",
        currentValue: webSearchEnabled,
      },
    ];
  }

  if (!modelConfig) return undefined;

  let effortOpt;

  if (unmappedReasoningConfig) {
    effortOpt = {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: "smart",
      options: [{ value: "smart" }, { value: "fast" }],
    };
  } else {
    const efforts = thoughtLevelConfig
      ? effortsByModel.get(selectedModel)
      : undefined;

    if (efforts) {
      if (!efforts.includes(selectedEffort)) selectedEffort = efforts[0];
      effortOpt = {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        type: "select",
        currentValue: selectedEffort,
        options: efforts.map((value) => ({ value })),
      };
    }
  }

  return [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: true,
      options: [{ value: "build", name: "Build" }],
    },
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      ...(env.FAKE_ACP_MISSING_CURRENT_MODEL === "1"
        ? {}
        : { currentValue: selectedModel }),
      options: fakeModels,
    },
    effortOpt,
  ].filter(Boolean);
}

function configState() {
  const state = {};
  const options = configOptions();

  if (options !== undefined) state.configOptions = options;

  if (cursorParameterizedModels) {
    state.models = {
      currentModelId: selectedModel,
      availableModels: cursorModelOptions().map((m) => ({
        modelId: m.value,
        name: m.name,
      })),
    };
  } else if (modelsField || grokContext) {
    state.models = {
      currentModelId: selectedModel,
      availableModels: fakeModels.map((m) => ({
        modelId: m.value,
        name: m.name,
        ...(grokContext ? { _meta: { totalContextTokens: 500_000 } } : {}),
      })),
    };
  }

  return state;
}

function requireAuthenticated(message) {
  if (
    authMethods.length === 0 ||
    authOptional ||
    authenticatedMethod !== null
  ) {
    return true;
  }

  sendError(message.id, -32000, "Authentication required");

  return false;
}

function sendSessionResponse(message, result) {
  const response = { jsonrpc: "2.0", id: message.id, result };

  if (!updatesWithSessionResponse) return send(response);

  const update = (sid, body) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: sid, update: body },
  });

  process.stdout.write(
    [
      response,
      update(result.sessionId, {
        sessionUpdate: "usage_update",
        used: 12_345,
        size: 200_000,
      }),
      update("stale-session", {
        sessionUpdate: "usage_update",
        used: 1,
        size: 2,
      }),
      update(result.sessionId, messageChunk("hello-with-session-response")),
    ]
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
}

function requestClient(method, params) {
  const id = ++nextAgentRequestId;

  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

const promptText = (prompt) =>
  (Array.isArray(prompt) ? prompt : [])
    .filter((b) => b && b.type === "text")
    .map((b) => b.text)
    .join("\n");

const captureMcpServers = (message) => {
  currentMcpServers = Array.isArray(message.params?.mcpServers)
    ? message.params.mcpServers
    : [];
};

async function runPermissionFixture(preset) {
  notifyUpdate(preset.update);

  try {
    const result = await requestClient("session/request_permission", {
      sessionId: activeSessionId,
      toolCall: preset.toolCall,
      options: preset.options,
    });

    const outcome =
      result?.outcome?.outcome === "selected"
        ? result.outcome.optionId
        : "cancelled";

    if (preset.finishTool) {
      notifyUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: preset.toolCall.toolCallId,
        status: outcome === "allow" ? "completed" : "failed",
      });
    }

    notifyUpdate(messageChunk(`permission:${outcome}`));
  } catch {
    notifyUpdate(messageChunk("permission:error"));
  }
}

const echoHandlers = [
  [
    "echo-shell-context",
    () => {
      const windows = process.platform === "win32";
      const command = windows ? "powershell.exe" : "/bin/sh";

      const args = windows
        ? [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            'Write-Output "$env:OMNYO_PROJECT_ID|$env:OMNYO_THREAD_ID|$env:OMNYO_ENVIRONMENT_ID|$env:OMNYO_SERVER_URL|$env:OMNYO_INTERNAL_TEST"',
          ]
        : [
            "-c",
            'echo "$OMNYO_PROJECT_ID|$OMNYO_THREAD_ID|$OMNYO_ENVIRONMENT_ID|$OMNYO_SERVER_URL|$OMNYO_INTERNAL_TEST"',
          ];

      return (
        "shell:" +
        execFileSync(command, args, {
          encoding: "utf8",
          timeout: 5000,
          windowsHide: true,
        }).trim()
      );
    },
  ],
  [
    "echo-permission-env",
    () => `permission:${env.OPENCODE_PERMISSION ?? "unset"}`,
  ],
  [
    "echo-question-env",
    () =>
      JSON.stringify({
        client: env.OPENCODE_CLIENT,
        question: env.OPENCODE_ENABLE_QUESTION_TOOL,
      }),
  ],
  ["echo-argv", () => `argv:${process.argv.slice(2).join(" ")}`],
  [
    "echo-antigravity-mode-and-argv",
    () =>
      JSON.stringify({
        mode: selectedAntigravityMode,
        argv: process.argv.slice(2),
      }),
  ],
  ["echo-selected-model", () => `selected-model:${selectedModel}`],
  ["echo-selected-effort", () => `selected-effort:${selectedEffort}`],
  ["echo-selected-fast", () => `selected-fast:${selectedFast}`],
  ["echo-auth-method", () => `auth-method:${authenticatedMethod ?? "none"}`],
  [
    "echo-electron-run-as-node",
    () => `electron-run-as-node:${env.ELECTRON_RUN_AS_NODE ?? "missing"}`,
  ],
  [
    "echo-mcp-servers",
    () =>
      `mcp-servers:${currentMcpServers
        .map((s) => s?.name)
        .filter((n) => typeof n === "string")
        .join(",")}`,
  ],
  [
    "echo-mcp-server-config",
    () => `mcp-server-config:${JSON.stringify(currentMcpServers)}`,
  ],
];

async function handlePrompt(message) {
  if (stuckAfterCancel) {
    notifyUpdate(messageChunk("Queued for the next turn. (1 queued)"));
    sendResult(message.id, { stopReason: "end_turn" });

    return;
  }

  activePromptId = message.id;
  const text = promptText(message.params?.prompt);

  if (env.FAKE_ACP_PROMPT_LOG) {
    appendFileSync(env.FAKE_ACP_PROMPT_LOG, `${JSON.stringify(text)}\n`);
  }

  if (sessionBusyPromptsLeft > 0) {
    sessionBusyPromptsLeft -= 1;
    activePromptId = null;
    sendError(
      message.id,
      -32003,
      "Agent is already processing. Use steer or wait.",
      { reason: "session_busy" },
    );

    return;
  }

  if (lostSessionError !== null) {
    activePromptId = null;
    send({ jsonrpc: "2.0", id: message.id, error: lostSessionError });

    return;
  }

  if (env.FAKE_ACP_PROMPT_ERROR === "1") {
    activePromptId = null;
    sendError(message.id, -32000, "Fake prompt failure");

    return;
  }

  const matchedEcho = echoHandlers.find(([needle]) => text.includes(needle));

  if (text === "/compact") {
    if (env.FAKE_ACP_COMPACT_AGENT_MESSAGE !== undefined) {
      notifyUpdate(messageChunk(env.FAKE_ACP_COMPACT_AGENT_MESSAGE));
    }

    if (env.FAKE_ACP_COMPACT_EXTENSION === "1") {
      setTimeout(() => {
        notifyExtensionCompaction("started");
        notifyExtensionCompaction("completed", { summary: "manual summary" });
      }, UNPROMPTED_DELAY_MS);
    }
  } else if (text.includes("then-extension-compaction:")) {
    const status = text.split("then-extension-compaction:")[1].trim();
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyExtensionCompaction("started");
      setTimeout(() => {
        notifyExtensionCompaction(status, {
          summary: "Full conversation history saved at /tmp/history.jsonl",
          ...(status === "failed" ? { error: "summary model rejected" } : {}),
        });
      }, UNPROMPTED_DELAY_MS * 4);
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("request-external-directory-permission")) {
    await runPermissionFixture(fixtures.permissionRequests.externalDir);
  } else if (text.includes("request-tool-permission:")) {
    const encoded = /request-tool-permission:(\S+)/.exec(text)?.[1] ?? "";

    const toolCall = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    );

    const toolCallId = `perm-tool-custom-${Date.now()}`;

    await runPermissionFixture({
      finishTool: true,
      update: {
        sessionUpdate: "tool_call",
        toolCallId,
        status: "pending",
        ...toolCall,
      },
      toolCall: { toolCallId, status: "pending", ...toolCall },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
  } else if (text.includes("request-permission")) {
    await runPermissionFixture(fixtures.permissionRequests.rm);
  } else if (text.includes("permission-probe")) {
    let wrote = false;

    try {
      await requestClient("fs/write_text_file", {
        sessionId: activeSessionId,
        path: env.FAKE_ACP_WRITE_PATH,
        content: "permission probe\n",
      });
      wrote = true;
    } catch {}

    notifyUpdate(
      messageChunk(JSON.stringify({ wrote, args: process.argv.slice(2) })),
    );

    if (text.includes("hold")) return;
  } else if (text.includes("write-file")) {
    try {
      const result = await requestClient("fs/write_text_file", {
        sessionId: activeSessionId,
        path: env.FAKE_ACP_WRITE_PATH,
        content: "hello from agent\n",
      });

      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new Error("Invalid fs/write_text_file response");
      }

      notifyUpdate(messageChunk("write:ok"));
    } catch {
      notifyUpdate(messageChunk("write:denied"));
    }
  } else if (text.includes("then-unprompted-stream")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate(messageChunk("unprompted one"));
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "unprompted-tool",
        title: "Background job",
        kind: "other",
        status: "in_progress",
      });
      notifyUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "unprompted-tool",
        status: "completed",
      });
      notifyUpdate(messageChunk(" unprompted two"));
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("then-unprompted-permission")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      void requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: {
          toolCallId: "unprompted-permission-tool",
          title: "Deploy the build",
          kind: "execute",
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      }).then(
        (result) => {
          const outcome = result?.outcome;
          notifyUpdate(
            messageChunk(
              `permission:${outcome?.outcome === "selected" ? outcome.optionId : (outcome?.outcome ?? "none")}`,
            ),
          );
        },
        () => notifyUpdate(messageChunk("permission:error")),
      );
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("advertise-goal")) {
    notifyUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "goal", description: "Set a goal" }],
    });
    notifyUpdate(messageChunk("goal available"));
  } else if (text.includes("advertise-commands")) {
    notifyUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: fixtures.availableCommands,
    });
    notifyUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: fixtures.availableCommands,
    });
    notifyUpdate(messageChunk("commands advertised"));
  } else if (text.includes("ask-antigravity-form")) {
    const result = await requestClient("elicitation/create", {
      sessionId: activeSessionId,
      mode: "form",
      message: "The agent has 2 questions.",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "Which surfaces should ship?",
            oneOf: [
              { const: "1", title: "All surfaces" },
              { const: "3", title: "Push to origin/main only" },
            ],
          },
          q1_other: {
            type: "string",
            title: "Other",
            description:
              "Optional free-form answer to: Which surfaces should ship?",
          },
          q2: {
            type: "string",
            title: "How should we sequence it?",
            oneOf: [
              { const: "1", title: "Wait for 1.0.254" },
              { const: "2", title: "Supersede 1.0.254 now" },
            ],
          },
          q2_other: {
            type: "string",
            title: "Other",
            description:
              "Optional free-form answer to: How should we sequence it?",
          },
        },
      },
    }).catch((error) => ({ error: String(error) }));

    if (requestLog) {
      appendFileSync(
        requestLog,
        `${JSON.stringify({ elicitationResult: result })}\n`,
      );
    }

    notifyUpdate(messageChunk(`elicitation:${JSON.stringify(result)}`));
  } else if (text.includes("ask-form")) {
    const properties = text.includes("ask-form-too-large")
      ? Object.fromEntries(
          ["a", "b", "c", "d", "e"].map((n) => [n, { type: "string" }]),
        )
      : {
          strategy: {
            type: "string",
            title: "Strategy",
            enum: ["conservative", "balanced"],
          },
          dryRun: { type: "boolean", title: "Dry run" },
        };

    const result = await requestClient("elicitation/create", {
      sessionId: activeSessionId,
      mode: "form",
      message: "How should I proceed?",
      requestedSchema: { type: "object", properties },
    }).catch((error) => ({ error: String(error) }));

    if (requestLog) {
      appendFileSync(
        requestLog,
        `${JSON.stringify({ elicitationResult: result })}\n`,
      );
    }

    notifyUpdate(messageChunk(`elicitation:${JSON.stringify(result)}`));
  } else if (text.includes("then-unprompted-open-tool")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "unprompted-open-tool",
        title: "Long build",
        kind: "other",
        status: "in_progress",
      });
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("echo-user-message")) {
    notifyUpdate({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "echoed user prompt" },
    });
    notifyUpdate(messageChunk("echo reply"));
  } else if (text.includes("then-external-user-message")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "From " },
      });
      notifyUpdate({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "another client" },
      });
      notifyUpdate(messageChunk("reply to other client"));
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("end-silently")) {
    notifyUpdate({ sessionUpdate: "usage_update", used: 100, size: 1000 });
  } else if (text.includes("hang")) {
    return;
  } else if (text.includes("die")) {
    process.exit(7);
  } else if (text.includes("slow")) {
    notifyUpdate(messageChunk(`echo:${text}`));
    await sleep(300);
  } else if (text.includes("self-switch-model")) {
    selectedModel = "fake/strong";
    notifyUpdate({ sessionUpdate: "config_option_update", ...configState() });
    notifyUpdate(messageChunk(`selected-model:${selectedModel}`));
  } else if (text.includes("echo-env:")) {
    const names = text.split("echo-env:")[1].trim().split(",").filter(Boolean);

    const values = Object.fromEntries(
      names.map((name) => [name, env[name] ?? null]),
    );

    notifyUpdate(messageChunk(`env:${JSON.stringify(values)}`));
  } else if (matchedEcho) {
    notifyUpdate(messageChunk(matchedEcho[1]()));
  } else if (text.includes("subagent-isolation")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "agent-1",
      title: "Agent",
      kind: "other",
      status: "in_progress",
    });
    notifyUpdate(messageChunk("Main start. "));
    notifyUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Child thought" },
      _meta: { claudeCode: { parentToolUseId: "agent-1" } },
    });
    notifyUpdate({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Child text" },
      _meta: { claudeCode: { parentToolUseId: "agent-1" } },
    });
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "child-tool-1",
      title: "Read",
      kind: "read",
      status: "in_progress",
      locations: [{ path: `${process.cwd()}/README.md` }],
      _meta: { claudeCode: { parentToolUseId: "agent-1" } },
    });
    notifyUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "child-tool-1",
      status: "completed",
      _meta: { claudeCode: { parentToolUseId: "agent-1" } },
    });
    notifyUpdate(messageChunk("Main end."));
    notifyUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "agent-1",
      status: "completed",
      rawOutput: "Done",
    });
  } else if (text.includes("tool-then-antigravity-404")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-404",
      title: "Read",
      kind: "read",
      status: "completed",
    });
    notifyUpdate(
      messageChunk(
        "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n",
      ),
    );
  } else if (text.includes("tool-then-antigravity-warning-quota")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-quota-midturn",
      title: "Run",
      kind: "execute",
      status: "completed",
    });
    notifyUpdate(
      messageChunk(
        "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 96h51m50s.\n",
      ),
    );
  } else if (text.startsWith("turn-updates:")) {
    for (const update of JSON.parse(text.slice("turn-updates:".length))) {
      notifyUpdate(update);
    }
  } else if (text.startsWith("antigravity-dev-server")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "metro",
      title: "Start Metro",
      kind: "execute",
      status: "in_progress",
      rawInput: {
        command:
          "cd mobile && env -u CI MODE=test OMNYO_KEEP_RUNNING=1 pnpm exec expo start --port 8081",
      },
    });

    if (text.endsWith("and-build")) {
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "vite",
        title: "pnpm dev",
        rawInput: { run_in_background: true },
        kind: "execute",
        status: "in_progress",
      });
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "build",
        title: "pnpm build",
        kind: "execute",
        status: "in_progress",
      });
      setTimeout(() => {
        notifyUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "metro",
          status: "in_progress",
          rawOutput: "Bundling...",
        });
        notifyUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "build",
          status: "completed",
        });
        notifyUpdate(messageChunk("Build finished"));
      }, UNPROMPTED_DELAY_MS);
    } else {
      notifyUpdate(messageChunk("Metro is ready"));
    }
  } else if (text.includes("pending-execute-then-antigravity-503")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-exec-503",
      title: "Run build",
      kind: "execute",
      status: "in_progress",
    });
    notifyUpdate(
      messageChunk(
        "\n⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-high on the server)\n",
      ),
    );
  } else if (text.includes("tool-then-antigravity-quota")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-quota-quote",
      title: "Read",
      kind: "read",
      status: "completed",
    });
    notifyUpdate(messageChunk("Individual quota reached. Resets in 3h."));
  } else if (text.includes("antigravity-warning-quota")) {
    notifyUpdate(
      messageChunk(
        "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 98h59m59s.",
      ),
    );
  } else if (text.includes("antigravity-quota-reply")) {
    notifyUpdate(messageChunk("Individual quota reached. Resets in 3h."));
  } else {
    notifyUpdate(messageChunk(`echo:${text}`));
  }

  if (activePromptId === message.id) {
    activePromptId = null;

    const stopReason =
      text === "/compact"
        ? (env.FAKE_ACP_COMPACT_STOP_REASON ?? "end_turn")
        : (/stop-reason:([a-z_]+)/.exec(text)?.[1] ?? "end_turn");

    sendResult(message.id, {
      stopReason,
      ...(grokContext
        ? { _meta: { usage: { inputTokens: 17_504, totalTokens: 17_531 } } }
        : {}),
    });
  }
}

async function handleSetConfigOption(message) {
  const configId = message.params?.configId;
  const value = message.params?.value;

  if (
    lostSessionError !== null &&
    env.FAKE_ACP_LOST_SESSION_ON_CONFIG === "1"
  ) {
    return send({ jsonrpc: "2.0", id: message.id, error: lostSessionError });
  }

  if (configId === "model") {
    if (setConfigModelError || value === setConfigModelErrorValue) {
      return sendError(message.id, -32603, "model config probe failed");
    }

    const availableModels = cursorParameterizedModels
      ? cursorModelOptions()
      : fakeModels;

    if (
      (!cursorParameterizedModels && !modelConfig) ||
      typeof value !== "string" ||
      !availableModels.some((m) => m.value === value)
    ) {
      return sendError(message.id, -32602, `model not found: ${value}`);
    }

    await sleep(Number(env.FAKE_ACP_MODEL_DELAY_MS ?? "0"));
    const previousConfig = configState();
    const previousModel = selectedModel;

    if (value !== "fake/strong" || modelConfigReply !== "stale") {
      selectedModel = value;
    }

    if (env.FAKE_ACP_RESET_CONFIG_ON_MODEL === "1") {
      selectedEffort = "low";
      selectedFast = "false";
    }

    const result = emptyModelResult ? {} : configState();
    saveSettings();

    if (value === "fake/gen-2" && modelConfigReply === "error-after-switch") {
      return sendError(
        message.id,
        -32603,
        "model config probe failed after applying selection",
      );
    }

    if (value === "fake/strong") {
      if (
        modelConfigReply === "stale" ||
        (modelConfigReply === "stale-once" && previousModel !== value)
      ) {
        return sendResult(message.id, previousConfig);
      }

      if (modelConfigReply === "missing-model") {
        result.configOptions = result.configOptions?.filter(
          (o) => o.category !== "model",
        );
      }

      if (modelConfigReply === "missing-value") {
        const modelOpt = result.configOptions?.find(
          (o) => o.category === "model",
        );

        if (modelOpt) delete modelOpt.currentValue;
      }
    }

    return sendResult(message.id, result);
  }

  if (configId === "effort") {
    if (env.FAKE_ACP_RESTORE_EFFORT_ERROR === "1") {
      return sendError(message.id, -32603, "effort restore failed");
    }

    const efforts = cursorParameterizedModels
      ? ["low", "medium", "high", "xhigh"]
      : effortsByModel.get(selectedModel);

    if (
      (!cursorParameterizedModels && !thoughtLevelConfig) ||
      typeof value !== "string" ||
      !efforts?.includes(value)
    ) {
      return sendError(message.id, -32602, `effort not found: ${value}`);
    }

    selectedEffort = value;
    saveSettings();

    return sendResult(message.id, configState());
  }

  if (configId === "fast" && cursorParameterizedModels) {
    if (setConfigFastError)
      return sendError(message.id, -32603, "fast config update failed");

    if (value !== "false" && value !== "true") {
      return sendError(message.id, -32602, `fast mode not found: ${value}`);
    }

    selectedFast = value;
    saveSettings();

    return sendResult(message.id, configState());
  }

  if (configId === "mode" && antigravityModeConfig) {
    if (
      typeof value !== "string" ||
      !["default", "accept-edits", "auto", "plan"].includes(value)
    ) {
      return sendError(message.id, -32602, `mode not found: ${value}`);
    }

    selectedAntigravityMode = value;

    return sendResult(message.id, configState());
  }

  if (configId === "approach" && sessionOptionsConfig) {
    if (value === sessionOptionRejectedValue) {
      return sendError(message.id, -32602, `approach unavailable: ${value}`);
    }

    selectedApproach = value;

    return sendResult(message.id, configState());
  }

  if (configId === "web" && sessionOptionsConfig) {
    webSearchEnabled = value === true;

    return sendResult(message.id, null);
  }

  if (configId === "reasoning_effort" && acceptNativeReasoning) {
    if (typeof value !== "string")
      return sendError(message.id, -32602, `effort not found: ${value}`);
    selectedEffort = value;

    return sendResult(message.id, configState());
  }

  return sendError(message.id, -32602, `Unknown config ${configId}`);
}

async function handleMessage(message) {
  if (requestLog) appendFileSync(requestLog, `${JSON.stringify(message)}\n`);

  switch (message.method) {
    case "initialize": {
      if (hangInitialize) return;

      if (cursorParameterizedModels) {
        clientSupportsParameterizedModels =
          message.params?.clientCapabilities?._meta
            ?.parameterizedModelPicker === true;

        if (!env.FAKE_ACP_INITIAL_MODEL && !settingsFile) {
          selectedModel = clientSupportsParameterizedModels
            ? "default"
            : "default[]";
        }
      }

      sendResult(message.id, {
        protocolVersion: 1,
        ...(agentVersion !== undefined
          ? { agentInfo: { name: "fake-acp", version: agentVersion } }
          : {}),
        agentCapabilities: {
          loadSession,
          promptCapabilities: { image: false },
          ...(mcpHttpCapability ? { mcpCapabilities: { http: true } } : {}),
          ...(forkSession || resumeSession
            ? {
                sessionCapabilities: {
                  ...(forkSession ? { fork: {} } : {}),
                  ...(resumeSession ? { resume: {} } : {}),
                },
              }
            : {}),
          ...(antigravitySystemPromptAppend
            ? {
                _meta: {
                  antigravity: {
                    tier: true,
                    systemPrompt: { append: true },
                  },
                },
              }
            : {}),
        },
        ...(authMethods.length > 0
          ? {
              authMethods: [
                ...authMethods.map((id) => ({ id, name: `Sign in (${id})` })),
                ...(terminalAuthArgs !== undefined &&
                message.params?.clientCapabilities?.auth?.terminal === true
                  ? [
                      {
                        id: "terminal.login",
                        name: "Terminal login",
                        type: "terminal",
                        args: terminalAuthArgs.split(" "),
                      },
                    ]
                  : []),
              ],
            }
          : {}),
      });

      return;
    }

    case "authenticate": {
      if (flag("FAKE_ACP_AUTH_TRANSPORT_ERROR"))
        return sendError(message.id, -32603, "Transport disconnected");

      const methodId = message.params?.methodId;

      if (!authMethods.includes(methodId)) {
        return sendError(message.id, -32602, `unsupported auth: ${methodId}`);
      }

      if (methodId === "xai.api_key" && !env.XAI_API_KEY) {
        return sendError(message.id, -32001, "XAI_API_KEY is required");
      }

      authenticatedMethod = methodId;

      return sendResult(message.id, null);
    }

    case "session/new": {
      if (!requireAuthenticated(message)) return;

      if (exitOnSessionNew !== undefined)
        process.exit(Number(exitOnSessionNew));

      if (
        sessionNewError !== undefined &&
        (sessionNewErrorOnArg === undefined ||
          process.argv.includes(sessionNewErrorOnArg))
      ) {
        return sendError(message.id, -32603, sessionNewError);
      }

      if (sessionNewDelayMs > 0) await sleep(sessionNewDelayMs);
      activeSessionId = sessionId;
      captureMcpServers(message);
      sendSessionResponse(message, {
        sessionId: activeSessionId,
        ...configState(),
      });

      if (lateModel !== undefined) {
        const lateSessionId = activeSessionId;
        setTimeout(() => {
          fakeModels.push({ value: lateModel, name: lateModel });
          notifyUpdate(
            { sessionUpdate: "config_option_update", ...configState() },
            lateSessionId,
          );
        }, lateModelDelayMs);
      }

      if (env.FAKE_ACP_STARTUP_BANNER !== undefined) {
        notifyUpdate(
          messageChunk(env.FAKE_ACP_STARTUP_BANNER),
          activeSessionId,
        );
      }

      return;
    }

    case "session/load": {
      if (!requireAuthenticated(message)) return;

      if (!loadSession)
        return sendError(message.id, -32601, "session/load is not supported");
      captureMcpServers(message);

      if (usageOnLoad) {
        notifyUpdate(
          { sessionUpdate: "usage_update", used: 24_000, size: 128_000 },
          usageSessionId ?? message.params?.sessionId,
        );
      }

      if (replayUserMessageOnLoad) {
        notifyUpdate(
          {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "replayed user" },
          },
          message.params?.sessionId,
        );
        notifyUpdate(messageChunk("replayed reply"), message.params?.sessionId);
      }

      if (failLoad) return sendError(message.id, -32000, "session/load failed");
      activeSessionId = message.params?.sessionId;

      sendResult(message.id, configState());

      if (externalUserMessageAfterLoad) {
        setTimeout(() => {
          notifyUpdate({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "From " },
          });
          notifyUpdate({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "web chat" },
          });
          notifyUpdate(messageChunk("external reply"));
        }, UNPROMPTED_DELAY_MS);
      }

      return;
    }

    case "session/resume": {
      if (!requireAuthenticated(message)) return;

      if (!resumeSession || env.FAKE_ACP_RESUME_METHOD_NOT_FOUND === "1") {
        return sendError(message.id, -32601, "session/resume is not supported");
      }

      captureMcpServers(message);
      activeSessionId = message.params?.sessionId;

      return sendResult(message.id, configState());
    }

    case "session/fork": {
      if (!requireAuthenticated(message)) return;

      if (!forkSession)
        return sendError(message.id, -32601, "session/fork is not supported");

      if (env.FAKE_ACP_FORK_LOG) {
        writeFileSync(env.FAKE_ACP_FORK_LOG, JSON.stringify(message.params));
      }

      activeSessionId = forkReuseSourceId
        ? message.params.sessionId
        : `fake-fork-${process.pid}`;
      captureMcpServers(message);

      return sendSessionResponse(message, {
        sessionId: activeSessionId,
        ...configState(),
      });
    }

    case "session/set_model": {
      const modelId = message.params?.modelId;

      const available = cursorParameterizedModels
        ? cursorModelOptions()
        : fakeModels;

      if (
        (!cursorParameterizedModels && !modelConfig && !modelsField) ||
        typeof modelId !== "string" ||
        !available.some((m) => m.value === modelId)
      ) {
        return sendError(message.id, -32602, `model not found: ${modelId}`);
      }

      selectedModel = modelId;

      return sendResult(message.id, emptyModelResult ? {} : configState());
    }

    case "session/set_config_option":
      return handleSetConfigOption(message);
    case "session/prompt":
      return handlePrompt(message);
    case "session/cancel": {
      if (ignoreCancel || activePromptId === null) return;
      const id = activePromptId;
      activePromptId = null;

      if (env.FAKE_ACP_CANCEL_ERROR === "1") {
        stuckAfterCancel = true;

        return sendError(
          id,
          -32603,
          "Internal error: 'NoneType' object has no attribute 'startswith'",
        );
      }

      return sendResult(id, { stopReason: "cancelled" });
    }

    default:
      if (message.id !== undefined) {
        sendError(message.id, -32601, `Unknown method ${message.method}`);
      }
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line) => {
  let message;

  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  if (message.id !== undefined && message.method === undefined) {
    const pending = pendingClientRequests.get(message.id);

    if (pending) {
      pendingClientRequests.delete(message.id);

      if (message.error)
        pending.reject(new Error(message.error.message ?? "client error"));
      else pending.resolve(message.result);
    }

    return;
  }

  void handleMessage(message);
});

rl.on("close", () => process.exit(0));
