import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_NOTIFICATION_METHOD,
} from "@omnyo/provider-bridge-protocol";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "../acp/tool-proxy-mcp.js";
import {
  createBridgeDeltaEventCollector,
  permissionChangeCases,
  runPermissionChangeCase,
} from "@omnyo/provider-bridge-protocol/testing";
import { z } from "zod";
import {
  CLIENT_REQUEST_ID,
  FAKE_AGENT_PATH,
  acpLaunchSpec,
  callDynamicToolBridge,
  createAcpBridgeTestEnv,
  deltaKindsOf,
  executionOptions,
  launchProviderOptions,
  loggedAcpRequests,
  loggedPrompts,
  realSetTimeout,
  setConfigRequests,
  waitForFileWithRealTimer,
  type AgentLaunchArgs,
} from "./bridge-test-harness.js";

vi.mock("@omnyo/process-utils", async (original) => ({
  ...(await original<typeof import("@omnyo/process-utils")>()),
  hasInteractiveWindowsSession: async () => true,
}));

let env: ReturnType<typeof createAcpBridgeTestEnv>;

beforeEach(() => {
  env = createAcpBridgeTestEnv();
});

afterEach(async () => {
  await env.cleanup();
});

describe("acp bridge", () => {
  it("answers initialize and lists grouped models without spawning an agent", async () => {
    const init = await env.session.initialize({
      client: { name: "omnyo", version: "1.0.0" },
    });

    expect(init.error).toBeUndefined();
    expect(init.result).toMatchObject({
      protocolVersion: PROVIDER_BRIDGE_PROTOCOL_VERSION,
      capabilities: { fork: "tip", approvalEnforcedBy: "runtime" },
    });

    const response = await env.sendModelList({
      modelLines:
        "Available models\n\nauto - Auto\ngrouped-1-low - Grouped One Low\ngrouped-1 - Grouped One\ngrouped-1-high - Grouped One High",
      primaryModels: ["auto"],
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      models: [{ id: "auto", displayName: "Auto", isDefault: true }],
      selectedOnlyModels: [
        {
          id: "grouped-1",
          displayName: "Grouped One",
          isDefault: false,
          defaultReasoningEffort: "medium",
        },
      ],
    });

    const selectedOnly = (
      response.result as {
        selectedOnlyModels: {
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).selectedOnlyModels;

    expect(
      selectedOnly[0]?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
  });

  it("answers a minimal model/list (no params) with the synthetic default", async () => {
    const res = await env.session.request("model/list", {});
    expect(res.error).toBeUndefined();
    expect(res.result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("uses the CLI model list before ACP-native session discovery when both are present", async () => {
    const res = await env.sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      modelLines: "cli-model - CLI Model",
    });

    expect(res.error).toBeUndefined();
    expect(res.result).toMatchObject({
      models: [{ id: "cli-model", displayName: "CLI Model", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("uses Cursor CLI variants as reasoning metadata for bare ACP models", async () => {
    const res = await env.sendModelList({
      dialectId: "cursor",
      parameterizedModelPicker: true,
      modelPickerPrimaryModels: ["default", "gemini-3.8-flash"],
      modelLines: [
        "auto - Auto (default)",
        "gemini-3.8-flash-low - Gemini 3.8 Flash Low",
        "gemini-3.8-flash-medium - Gemini 3.8 Flash Medium",
        "gemini-3.8-flash-high - Gemini 3.8 Flash High",
      ].join("\n"),
    });

    expect(res.error).toBeUndefined();

    const result = res.result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
    };

    expect(result.models.map((m) => m.id)).toEqual([
      "default",
      "gemini-3.8-flash",
    ]);
    expect(
      result.models[1]?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
  });

  it("lists ACP-native models without switching through the model list", async () => {
    const requestLog = join(env.workspaceDir, "list-only-requests.jsonl");

    const { result } = await env.sendModelList({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    expect(result).toMatchObject({
      models: [
        {
          id: "fake/default",
          reasoningDiscovery: "known",
          supportedReasoningEfforts: [],
        },
        {
          id: "fake/strong",
          reasoningDiscovery: "unknown",
          supportedReasoningEfforts: [],
        },
      ],
    });
    expect(setConfigRequests(requestLog)).toEqual([]);
  });

  it.each(["stale-once", "stale", "missing-model", "missing-value"])(
    "confirms selected model identity and restores discovery settings: %s",
    async (reply) => {
      const requestLog = join(env.workspaceDir, "selected-requests.jsonl");

      const { result } = await env.sendModelList({
        selectedModel: "fake/strong",
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_MODEL_CONFIG_REPLY: reply,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      });

      const confirmed = reply === "stale-once";
      expect(result).toMatchObject({
        models: [
          {
            id: "fake/default",
            reasoningDiscovery: "known",
            supportedReasoningEfforts: [],
          },
          {
            id: "fake/strong",
            reasoningDiscovery: confirmed ? "known" : "unknown",
            supportedReasoningEfforts: confirmed
              ? [
                  { reasoningEffort: "none" },
                  { reasoningEffort: "low" },
                  { reasoningEffort: "medium" },
                  { reasoningEffort: "high" },
                  { reasoningEffort: "xhigh" },
                ]
              : [],
          },
        ],
      });
      expect(
        (setConfigRequests(requestLog) as { value?: unknown }[]).map(
          (p) => p.value,
        ),
      ).toEqual(["fake/strong", "fake/strong", "fake/default"]);
    },
  );

  it.each<{
    name: string;
    envVars: Record<string, string>;
    restores: string[];
    fails: boolean;
  }>([
    {
      name: "success",
      envVars: {},
      restores: ["fake/gen-2", "fake/strong", "xhigh"],
      fails: false,
    },
    {
      name: "error-after-switch",
      envVars: { FAKE_ACP_MODEL_CONFIG_REPLY: "error-after-switch" },
      restores: ["fake/gen-2", "fake/strong", "xhigh"],
      fails: true,
    },
    {
      name: "timeout",
      envVars: { FAKE_ACP_MODEL_DELAY_MS: "5500" },
      restores: ["fake/gen-2", "fake/strong", "xhigh"],
      fails: true,
    },
  ])(
    "restores the starting model and reasoning after a selected probe: $name",
    async ({ envVars, restores, fails }) => {
      const requestLog = join(env.workspaceDir, "restore-settings.jsonl");
      const settingsFile = join(env.workspaceDir, "agent-settings.json");

      const response = await env.sendModelList({
        selectedModel: "fake/gen-2",
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_MODEL_COUNT: "3",
          FAKE_ACP_INITIAL_MODEL: "fake/strong",
          FAKE_ACP_INITIAL_EFFORT: "xhigh",
          FAKE_ACP_REQUEST_LOG: requestLog,
          FAKE_ACP_SETTINGS_FILE: settingsFile,
          ...envVars,
        },
      });

      if (fails) {
        expect(response.error?.message).toContain(
          'reasoning discovery for model "fake/gen-2" failed',
        );
      } else {
        expect(response.error).toBeUndefined();
        expect(response.result).toMatchObject({
          models: [
            { id: "fake/default", reasoningDiscovery: "unknown" },
            {
              id: "fake/strong",
              reasoningDiscovery: "known",
              defaultReasoningEffort: "xhigh",
            },
            {
              id: "fake/gen-2",
              reasoningDiscovery: "known",
            },
          ],
        });
      }

      expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
        selectedModel: "fake/strong",
        selectedEffort: "xhigh",
      });
      expect(
        (setConfigRequests(requestLog) as { value?: unknown }[]).map(
          (p) => p.value,
        ),
      ).toEqual(restores);
    },
    25_000,
  );

  it("does not change settings when the starting model cannot be identified", async () => {
    const requestLog = join(env.workspaceDir, "missing-start-model.jsonl");

    const response = await env.sendModelList({
      selectedModel: "fake/strong",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_MISSING_CURRENT_MODEL: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      models: [
        { id: "fake/default", reasoningDiscovery: "unknown" },
        { id: "fake/strong", reasoningDiscovery: "unknown" },
      ],
    });
    expect(setConfigRequests(requestLog)).toEqual([]);
  });

  it.each(["rejected", "stale", "missing-model", "missing-value"])(
    "reports a failed model restore: %s",
    async (reply) => {
      const response = await env.sendModelList({
        selectedModel: "fake/gen-2",
        envVars: {
          FAKE_ACP_MODEL_CONFIG: "1",
          FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
          FAKE_ACP_MODEL_COUNT: "3",
          FAKE_ACP_INITIAL_MODEL: "fake/strong",
          ...(reply === "rejected"
            ? { FAKE_ACP_SET_CONFIG_MODEL_ERROR_VALUE: "fake/strong" }
            : { FAKE_ACP_MODEL_CONFIG_REPLY: reply }),
        },
      });

      expect(response.result).toBeUndefined();
      expect(response.error?.code).toBeTypeOf("number");
      expect(response.error?.message).toMatch(
        reply === "rejected"
          ? /model config probe failed/
          : /did not confirm restoring its model/,
      );
    },
  );

  it("attempts the remaining settings when one restored option is rejected", async () => {
    const requestLog = join(env.workspaceDir, "partial-restore.jsonl");

    const settingsFile = join(
      env.workspaceDir,
      "partial-restored-settings.json",
    );

    const response = await env.sendModelList({
      selectedModel: "grok-4.5",
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_INITIAL_MODEL: "grok-4.6",
        FAKE_ACP_INITIAL_EFFORT: "xhigh",
        FAKE_ACP_INITIAL_FAST: "true",
        FAKE_ACP_RESET_CONFIG_ON_MODEL: "1",
        FAKE_ACP_RESTORE_EFFORT_ERROR: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
        FAKE_ACP_SETTINGS_FILE: settingsFile,
      },
    });

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toMatch(/could not restore its settings/);
    expect(
      (setConfigRequests(requestLog) as { value?: unknown }[]).map(
        (p) => p.value,
      ),
    ).toEqual(["grok-4.5", "grok-4.6", "xhigh", "true"]);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
      selectedModel: "grok-4.6",
      selectedFast: "true",
    });
  });

  it("serializes overlapping discovery sessions and restores their shared defaults", async () => {
    const requestLog = join(env.workspaceDir, "serial-discovery.jsonl");
    const settingsFile = join(env.workspaceDir, "shared-settings.json");

    const envVars = {
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      FAKE_ACP_MODEL_COUNT: "4",
      FAKE_ACP_INITIAL_MODEL: "fake/strong",
      FAKE_ACP_INITIAL_EFFORT: "xhigh",
      FAKE_ACP_REQUEST_LOG: requestLog,
      FAKE_ACP_SETTINGS_FILE: settingsFile,
      FAKE_ACP_MODEL_DELAY_MS: "50",
    };

    const [first, second] = await Promise.all([
      env.sendModelList({ selectedModel: "fake/gen-2", envVars }),
      env.sendModelList({
        selectedModel: "fake/gen-3",
        envVars,
        cwd: dirname(env.workspaceDir),
      }),
    ]);

    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    expect(
      (setConfigRequests(requestLog) as { value?: unknown }[]).map(
        (p) => p.value,
      ),
    ).toEqual([
      "fake/gen-2",
      "fake/strong",
      "xhigh",
      "fake/gen-3",
      "fake/strong",
      "xhigh",
    ]);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toMatchObject({
      selectedModel: "fake/strong",
      selectedEffort: "xhigh",
    });
  });

  it("advertises Cursor's parameterized model picker during discovery", async () => {
    const requestLog = join(
      env.workspaceDir,
      "cursor-discovery-requests.jsonl",
    );

    const response = await env.sendModelList({
      dialectId: "cursor",
      parameterizedModelPicker: true,
      selectedModel: "grok-4.6",
      modelPickerPrimaryModels: ["default", "composer-2.5", "grok-4.6"],
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const result = response.result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
      selectedOnlyModels: { id: string }[];
    };

    const initialize = loggedAcpRequests(requestLog).find(
      (r) => r.method === "initialize",
    );

    expect.soft(initialize?.params).toMatchObject({
      clientCapabilities: { _meta: { parameterizedModelPicker: true } },
    });
    expect.soft(result.models.map((m) => m.id)).toContain("grok-4.6");
    expect(
      result.models
        .find((m) => m.id === "grok-4.6")
        ?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(
      (setConfigRequests(requestLog) as { value?: unknown }[])
        .map((p) => p.value)
        .slice(0, 2),
    ).toEqual(["grok-4.6", "default"]);
    expect(result.models.map((m) => m.id)).toEqual([
      "default",
      "composer-2.5",
      "grok-4.6",
    ]);
    expect(result.selectedOnlyModels.map((m) => m.id)).toEqual([
      "grok-4.5",
      "claude-sonnet-4-6",
    ]);
  });

  it.each([
    {
      serviceTier: "default" as const,
      initialFast: "true",
      selectedFast: "false",
    },
    {
      serviceTier: "fast" as const,
      initialFast: "false",
      selectedFast: "true",
    },
  ])(
    "applies Cursor model parameters and maps $serviceTier to fast=$selectedFast",
    async ({ serviceTier, initialFast, selectedFast }) => {
      const requestLog = join(
        env.workspaceDir,
        `cursor-${serviceTier}-session-requests.jsonl`,
      );

      const { providerThreadId } = await env.startThread({
        dialectId: "cursor",
        parameterizedModelPicker: true,
        envVars: {
          FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
          FAKE_ACP_INITIAL_FAST: initialFast,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
        model: "grok-4.6",
        reasoningLevel: "high",
        serviceTier,
      });

      const requests = loggedAcpRequests(requestLog);

      const initialize = requests.find((r) => r.method === "initialize");
      expect(initialize?.params).toMatchObject({
        clientCapabilities: { _meta: { parameterizedModelPicker: true } },
      });
      expect(
        (
          setConfigRequests(requestLog) as {
            configId?: unknown;
            value?: unknown;
          }[]
        ).map((p) => ({ configId: p.configId, value: p.value })),
      ).toEqual([
        { configId: "model", value: "grok-4.6" },
        { configId: "effort", value: "high" },
        { configId: "fast", value: selectedFast },
      ]);

      await env.completeTurnWith(providerThreadId, "echo-selected-fast");
      expect(env.agentMessageTexts()).toContain(
        `selected-fast:${selectedFast}`,
      );
    },
  );

  it.each([
    ["thread/start", "cursor-grok-4.6-medium", "grok-4.6"],
    ["thread/resume", "claude-4.6-sonnet-medium-thinking", "claude-sonnet-4-6"],
    ["thread/fork", "auto", "default"],
  ] as const)(
    "translates a legacy Cursor model for %s session construction",
    async (method, legacyModel, selectedModel) => {
      const threadId = `legacy-cursor-${method.slice("thread/".length)}`;
      const requestLog = join(env.workspaceDir, `${threadId}.jsonl`);

      const response = await env.session.request(method, {
        threadId,
        cwd: env.workspaceDir,
        instructionMode: "append",
        options: executionOptions({
          model: legacyModel,
          reasoningLevel: "high",
          serviceTier: "fast",
          providerOptions: {
            acpDialect: "cursor",
            parameterizedModelPicker: true,
            acpLaunchSpec: acpLaunchSpec({
              envVars: {
                FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
                FAKE_ACP_REQUEST_LOG: requestLog,
                ...(method === "thread/resume"
                  ? { FAKE_ACP_LOAD_SESSION: "1" }
                  : {}),
                ...(method === "thread/fork"
                  ? { FAKE_ACP_FORK_SESSION: "1" }
                  : {}),
              },
            }),
          },
        }) as Record<string, never>,
        ...(method === "thread/resume"
          ? { providerThreadId: "legacy-resume-session" }
          : {}),
        ...(method === "thread/fork"
          ? { sourceProviderThreadId: "legacy-source-session" }
          : {}),
      });

      expect(response.error).toBeUndefined();
      expect(
        (setConfigRequests(requestLog) as { value?: unknown }[]).map(
          (p) => p.value,
        ),
      ).toEqual(
        selectedModel === "default" ? [] : [selectedModel, "high", "true"],
      );

      const pid = (response.result as { providerThreadId: string })
        .providerThreadId;

      env.registerThread(threadId, pid);
    },
  );

  it("fails session construction when an advertised Fast selection is rejected", async () => {
    await expect(
      env.startThread({
        parameterizedModelPicker: true,
        envVars: {
          FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
          FAKE_ACP_INITIAL_FAST: "true",
          FAKE_ACP_SET_CONFIG_FAST_ERROR: "1",
        },
        model: "grok-4.6",
        serviceTier: "default",
      }),
    ).rejects.toThrow(/fast config update failed/u);
  });

  it("leaves service tier untouched when the agent advertises no Fast option", async () => {
    const requestLog = join(env.workspaceDir, "no-fast-session-requests.jsonl");
    await env.startThread({
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
      model: "fake/strong",
      serviceTier: "fast",
    });

    const configIds = (
      setConfigRequests(requestLog) as { configId?: unknown }[]
    ).map((p) => p.configId);

    expect(configIds).toEqual(["model"]);
  });

  it("discovers ACP-native models from session models state", async () => {
    const res = await env.sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
    });

    expect(res.result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
          isDefault: true,
          defaultReasoningEffort: "medium",
          reasoningDiscovery: "unknown",
          supportedReasoningEfforts: [],
        },
        {
          id: "fake/strong",
          model: "fake/strong",
          displayName: "Fake Strong",
          isDefault: false,
          defaultReasoningEffort: "medium",
          reasoningDiscovery: "unknown",
          supportedReasoningEfforts: [],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("lists the models an OpenCode-dialect agent announces after session/new", async () => {
    const res = await env.sendModelList({
      dialectId: "opencode",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_LATE_MODEL: "zai/glm-late",
        FAKE_ACP_LATE_MODEL_DELAY_MS: "500",
      },
    });

    expect(res.result).toMatchObject({
      models: [
        { id: "fake/default" },
        { id: "fake/strong" },
        { id: "zai/glm-late" },
      ],
    });
  });

  it("advertises launch-time reasoning CLI levels on ACP-native models", async () => {
    const res = await env.sendModelList({
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        defaultLevel: "high",
      },
    });

    expect(res.result).toMatchObject({
      models: [
        {
          id: "fake/default",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
        {
          id: "fake/strong",
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
          ],
        },
      ],
      selectedOnlyModels: [],
    });
  });

  it("authenticates before ACP-native model discovery", async () => {
    const res = await env.sendModelList({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token",
        FAKE_ACP_MODEL_CONFIG: "1",
      },
    });

    expect(res.result).toMatchObject({
      models: [
        {
          id: "fake/default",
          model: "fake/default",
          displayName: "Fake Default",
        },
        { id: "fake/strong", model: "fake/strong", displayName: "Fake Strong" },
      ],
      selectedOnlyModels: [],
    });
  });

  it("discovers only the requested reasoning across large catalogs", async () => {
    const res = await env.sendModelList({
      selectedModel: "fake/gen-59",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
        FAKE_ACP_MODEL_COUNT: "60",
      },
    });

    const result = res.result as {
      models: {
        id: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
    };

    expect(result.models).toHaveLength(60);

    const lastGenerated = result.models.find((m) => m.id === "fake/gen-59");
    expect(lastGenerated?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "low", description: "low" },
      { reasoningEffort: "medium", description: "medium" },
      { reasoningEffort: "high", description: "high" },
    ]);
  });

  it("times out hung ACP-native discovery, kills the child, and reports the timeout", async () => {
    const readyFile = join(env.workspaceDir, "discovery-agent-ready.txt");
    let promise: ReturnType<typeof env.sendModelList>;

    vi.useFakeTimers();

    try {
      promise = env.sendModelList({
        envVars: {
          FAKE_ACP_HANG_INITIALIZE: "1",
          FAKE_ACP_READY_FILE: readyFile,
        },
      });
      await waitForFileWithRealTimer(readyFile);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }

    const response = await promise!;
    expect(response.result).toBeUndefined();
    expect(response.error?.message).toBe(
      "The agent did not answer within 30 seconds while Omnyo asked it for its models",
    );
    await env.waitForAgentExit(readyFile);
  });

  it("reports the agent's own error when it cannot open a session to list models, instead of a placeholder model", async () => {
    const response = await env.sendModelList({
      envVars: {
        FAKE_ACP_SESSION_NEW_ERROR:
          "Could not start pi: executable not found (command: pi)",
      },
    });

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toContain(
      "Could not start pi: executable not found (command: pi)",
    );
  });

  it.each([
    {
      name: "fails model/list with a clear error when the agent itself is missing",
      args: { agent: { command: "/nonexistent/acp-agent", args: [] } },
      pattern: /spawn \/nonexistent\/acp-agent ENOENT/,
    },
    {
      name: "fails model/list with a clear error when the list command is missing",
      args: {
        agent: { command: "/nonexistent/acp-model-lister", args: [] },
        modelLines: "",
      },
      pattern: /spawn \/nonexistent\/acp-model-lister ENOENT/,
    },
  ])("$name", async ({ args, pattern }) => {
    const response = await env.sendModelList(args);
    expect(response.result).toBeUndefined();
    expect(response.error?.message).toMatch(pattern);
  });

  it("tells a signed-out user how to sign in when listing models, with the agent's terminal command", async () => {
    const response = await env.sendModelList({
      envVars: {
        FAKE_ACP_AUTH_METHODS: "agent.login",
        FAKE_ACP_TERMINAL_AUTH_ARGS: "login --device",
      },
    });

    expect(response.result).toBeUndefined();
    expect(response.error?.message).toMatch(
      /^Authentication required.* To sign in, run this in a terminal on the machine that hosts the thread, then try again: \S*node(?:\.exe)? \S*fake-acp-agent\.mjs login --device$/u,
    );
    expect(response.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("serves ACP-native discovered models from cache within the TTL and re-discovers after it", async () => {
    const launchLog = join(env.workspaceDir, "discovery-launches.txt");

    const discoveryEnv = {
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_LAUNCH_LOG: launchLog,
    };

    const launchCount = () =>
      existsSync(launchLog)
        ? readFileSync(launchLog, "utf8").trim().split("\n").filter(Boolean)
            .length
        : 0;

    const listModels = async () =>
      (await env.sendModelList({ envVars: discoveryEnv })).result;

    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      vi.setSystemTime(1_000_000);
      await listModels();
      expect(launchCount()).toBe(1);

      vi.setSystemTime(1_030_000);
      await listModels();
      expect(launchCount()).toBe(1);

      vi.setSystemTime(1_601_000);
      const refreshed = await listModels();
      expect(launchCount()).toBe(2);
      expect(refreshed).toMatchObject({
        models: [
          { id: "fake/default", isDefault: true },
          { id: "fake/strong", isDefault: false },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the synthetic model when ACP-native session discovery has no model option", async () => {
    const res = await env.sendModelList();
    expect(res.result).toMatchObject({
      models: [{ id: "acp-default", isDefault: true }],
      selectedOnlyModels: [],
    });
  });

  it("fails model/list when the list command reports ACP auth is required", async () => {
    const response = await env.sendModelList({
      envVars: {
        FAKE_ACP_MODEL_LIST_STDERR:
          "Error: Authentication required. Run 'agent login', pass --api-key/--auth-token, or set CURSOR_API_KEY/CURSOR_AUTH_TOKEN.",
      },
      modelLines: "",
    });

    expect(response.error?.message).toBe("ACP agent is not authenticated.");
    expect(response.error?.data).toMatchObject({
      recovery: {
        kind: "authRequired",
        message: "ACP agent is not authenticated.",
        retryable: false,
      },
    });
  });

  it.each([
    ["exits unsuccessfully", "process.exit(2)"],
    ["prints no models", "process.stdout.write('no model lines here')"],
    ["times out", "setInterval(() => {}, 1000)"],
  ])(
    "fails model/list when the configured command %s without a cached catalog",
    async (_failure, script) => {
      const response = await env.sendModelList({
        agent: { command: process.execPath, args: ["-e", script] },
        modelListArgs: ["--"],
        timeoutMs: 40_000,
      });

      expect(response.error?.message).toBe(
        "ACP model list command failed to provide a model catalog.",
      );
      expect(response.result).toBeUndefined();
    },
    45_000,
  );

  it("keeps the last good CLI catalog when the same command later fails", async () => {
    const scriptPath = join(env.workspaceDir, "model-list.cjs");
    writeFileSync(
      scriptPath,
      "process.stdout.write('cached-model - Cached Model\\n')",
    );

    const launch = {
      agent: { command: process.execPath, args: [scriptPath] },
      modelListArgs: ["--"],
    };

    const first = await env.sendModelList(launch);
    expect(first.result).toMatchObject({
      models: [{ id: "cached-model", displayName: "Cached Model" }],
    });

    writeFileSync(scriptPath, "process.exit(2)");
    const second = await env.sendModelList(launch);
    expect(second.error).toBeUndefined();
    expect(second.result).toEqual(first.result);
  });

  it("keeps CLI reasoning on the resolved model variant instead of ACP config", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_MODEL_LINES:
          "pinme-low - Pin Me Low\npinme - Pin Me\npinme-extra-high - Pin Me Extra High",
      },
    };

    await env.sendModelList(cliModelLaunch);

    const { providerThreadId } = await env.startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "xhigh",
    });

    await env.completeTurnWith(providerThreadId, "echo-argv");
    expect(env.agentMessageTexts()).toContain("argv:--model pinme-extra-high");
  });

  it.each([
    { dialectId: "opencode", client: "acp", question: "false" },
    { dialectId: "acp", client: "cli", question: "true" },
  ])(
    "sets native question availability only for $dialectId sessions",
    async ({ dialectId, client, question }) => {
      const { providerThreadId } = await env.startThread({
        dialectId,
        envVars: {
          OPENCODE_CLIENT: "cli",
          OPENCODE_ENABLE_QUESTION_TOOL: "true",
        },
      });

      await env.completeTurnWith(providerThreadId, "echo-question-env");
      expect(env.agentMessageTexts()).toContain(
        JSON.stringify({ client, question }),
      );
    },
  );

  it("launches OpenCode with a permission policy that follows the thread's permission mode", async () => {
    const policy = (shell: "allow" | "ask") =>
      `permission:${JSON.stringify({
        edit: "allow",
        bash: shell,
        webfetch: shell,
        external_directory: shell,
      })}`;

    const { providerThreadId } = await env.startThread({
      dialectId: "opencode",
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });

    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({
          permissionMode: "full",
          envVars: { FAKE_ACP_LOAD_SESSION: "1" },
        }),
      ),
    ).toBe(policy("allow"));
    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({
          permissionMode: "accept-edits",
          envVars: { FAKE_ACP_LOAD_SESSION: "1" },
        }),
      ),
    ).toBe(policy("ask"));
    expect(env.notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it("gives agents other than OpenCode no OpenCode permission policy", async () => {
    const { providerThreadId } = await env.startThread();
    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-permission-env",
        executionOptions({ permissionMode: "accept-edits" }),
      ),
    ).toBe("permission:unset");
  });

  it("launches ACP agents with a configured reasoning CLI flag", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await env.startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      reasoningLevel: "xhigh",
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { xhigh: "high", max: "high" },
        defaultLevel: "high",
      },
    });

    await env.completeTurnWith(providerThreadId, "echo-argv");
    expect(env.agentMessageTexts()).toContain("argv:--reasoning-effort high");
  });

  it("launches full-mode ACP agents with configured permission CLI args", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await env.startThread({
      agent: { command: FAKE_AGENT_PATH, args: ["agent", "stdio"] },
      permissionMode: "full",
      permissionCli: { full: ["--always-approve"], insertAfterArgs: 1 },
    });

    await env.completeTurnWith(providerThreadId, "echo-argv");
    expect(env.agentMessageTexts()).toContain(
      "argv:agent --always-approve stdio",
    );
  });

  it("does not apply full-mode permission CLI args in workspace-write mode", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const { providerThreadId } = await env.startThread({
      agent: { command: FAKE_AGENT_PATH, args: [] },
      permissionMode: "accept-edits",
      permissionCli: { full: ["--always-approve"] },
    });

    await env.completeTurnWith(
      providerThreadId,
      "echo-argv",
      executionOptions({ permissionMode: "accept-edits" }),
    );
    expect(env.agentMessageTexts()).toContain("argv:");
  });

  it("uses modelCli only for model selection when reasoningCli owns effort", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const cliModelLaunch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "pinme - Pin Me" },
      reasoningCli: {
        flag: "--reasoning-effort",
        supportedLevels: ["low", "medium", "high"],
        levelValues: { max: "high" },
      },
    };

    await env.sendModelList(cliModelLaunch);

    const { providerThreadId } = await env.startThread({
      ...cliModelLaunch,
      model: "pinme",
      reasoningLevel: "max",
    });

    await env.completeTurnWith(providerThreadId, "echo-argv");
    expect(env.agentMessageTexts()).toContain(
      "argv:--model pinme --reasoning-effort high",
    );
  });

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "switches ACP-native models A to B to A when setters return no state ($label)",
    async ({ env: extraEnv }) => {
      const launch: AgentLaunchArgs = {
        envVars: { ...extraEnv, FAKE_ACP_EMPTY_MODEL_RESULT: "1" },
      };

      const { providerThreadId } = await env.startThread({
        ...launch,
        model: "fake/strong",
      });

      for (const model of ["fake/default", "fake/strong"]) {
        expect(
          await env.completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            executionOptions({
              model,
              providerOptions: launchProviderOptions(launch),
            }),
          ),
        ).toBe(`selected-model:${model}`);
      }
    },
  );

  it("applies a queued steer's changed ACP-native model before its prompt", async () => {
    const launch: AgentLaunchArgs = { envVars: { FAKE_ACP_MODEL_CONFIG: "1" } };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "fake/default",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: launchProviderOptions(launch),
      }),
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });

    expect(steer.error).toBeUndefined();
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain("selected-model:fake/strong");
    expect(env.notifications("session/replaced")).toHaveLength(0);
  });

  it("restores the requested ACP-native model after the agent switches itself", async () => {
    const launch: AgentLaunchArgs = { envVars: { FAKE_ACP_MODEL_CONFIG: "1" } };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "fake/default",
    });

    const turnOptions = executionOptions({
      model: "fake/default",
      providerOptions: launchProviderOptions(launch),
    });

    expect(
      await env.completeTurnWith(
        providerThreadId,
        "self-switch-model",
        turnOptions,
      ),
    ).toBe("selected-model:fake/strong");
    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        turnOptions,
      ),
    ).toBe("selected-model:fake/default");
  });

  it("tracks an acknowledged ACP-native model when a later tier update fails", async () => {
    const launch: AgentLaunchArgs = {
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: {
        FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1",
        FAKE_ACP_SET_CONFIG_FAST_ERROR: "1",
      },
    };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "composer-2.5",
    });

    const rejected = await env.sendTurn("turn/start", providerThreadId, {
      options: executionOptions({
        model: "grok-4.6",
        serviceTier: "fast",
        providerOptions: launchProviderOptions(launch),
      }),
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
    });

    expect(rejected.error?.message).toContain("fast config update failed");
    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "composer-2.5",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("selected-model:composer-2.5");
  });

  it.each([
    {
      name: "session/set_config_option",
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
    },
    {
      name: "session/set_model fallback when config option errors",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_SET_CONFIG_MODEL_ERROR: "1",
      },
    },
    {
      name: "session models state",
      envVars: { FAKE_ACP_MODELS_FIELD: "1" },
    },
  ])(
    "selects ACP-native models via $name before the first prompt",
    async ({ envVars }) => {
      const { providerThreadId } = await env.startThread({
        envVars,
        model: "fake/strong",
      });

      await env.completeTurnWith(providerThreadId, "echo-selected-model");
      expect(env.agentMessageTexts()).toContain("selected-model:fake/strong");
    },
  );

  it.each<{ label: string; env: Record<string, string> }>([
    { label: "model config option", env: { FAKE_ACP_MODEL_CONFIG: "1" } },
    { label: "session models state", env: { FAKE_ACP_MODELS_FIELD: "1" } },
  ])(
    "applies a changed ACP-native model before a follow-up prompt ($label)",
    async ({ env: extraEnv }) => {
      const requestLog = join(env.workspaceDir, "native-model-switch.jsonl");

      const launch: AgentLaunchArgs = {
        envVars: { ...extraEnv, FAKE_ACP_REQUEST_LOG: requestLog },
      };

      const { providerThreadId } = await env.startThread({
        ...launch,
        model: "fake/strong",
      });

      const turnOptions = (model: string) =>
        executionOptions({
          model,
          providerOptions: launchProviderOptions(launch),
        });

      for (const model of ["fake/strong", "fake/default", "fake/strong"]) {
        expect(
          await env.completeTurnWith(
            providerThreadId,
            "echo-selected-model",
            turnOptions(model),
          ),
        ).toBe(`selected-model:${model}`);
      }

      const methods = loggedAcpRequests(requestLog).map((r) => r.method);
      expect(methods.filter((m) => m === "session/new")).toHaveLength(1);
      expect(methods).not.toContain("session/load");
    },
  );

  it("applies changed ACP-native reasoning and service tier before a follow-up prompt", async () => {
    const launch: AgentLaunchArgs = {
      dialectId: "cursor",
      parameterizedModelPicker: true,
      envVars: { FAKE_ACP_CURSOR_PARAMETERIZED_MODELS: "1" },
    };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "grok-4.6",
      reasoningLevel: "low",
      serviceTier: "default",
    });

    const turnOptions = executionOptions({
      model: "grok-4.6",
      reasoningLevel: "high",
      serviceTier: "fast",
      providerOptions: launchProviderOptions(launch),
    });

    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-selected-effort",
        turnOptions,
      ),
    ).toBe("selected-effort:high");
    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-selected-fast",
        turnOptions,
      ),
    ).toBe("selected-fast:true");
  });

  it("rejects a follow-up turn whose ACP-native model the agent refuses", async () => {
    const promptLog = join(env.workspaceDir, "rejected-model-prompts.jsonl");

    const launch: AgentLaunchArgs = {
      envVars: { FAKE_ACP_MODEL_CONFIG: "1", FAKE_ACP_PROMPT_LOG: promptLog },
    };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "fake/strong",
    });

    const res = await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-selected-model", mentions: [] }],
      options: executionOptions({
        model: "fake/missing",
        providerOptions: launchProviderOptions(launch),
      }),
    });

    expect(res.error?.message).toContain("model not found: fake/missing");
    expect(loggedPrompts(promptLog)).toEqual([]);
  });

  it("rebuilds the agent with the current turn's model selection", async () => {
    const envVars = { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_MODEL_CONFIG: "1" };

    const { providerThreadId } = await env.startThread({
      envVars,
      model: "fake/default",
    });

    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-selected-model",
        executionOptions({
          model: "fake/strong",
          envVars: { REBUILD_MARKER: "changed" },
          providerOptions: launchProviderOptions({ envVars }),
        }),
      ),
    ).toBe("selected-model:fake/strong");
    expect(env.notifications("session/replaced")).toHaveLength(1);
  });

  it("relaunches a CLI-selected ACP agent when a follow-up changes its model", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const launch: AgentLaunchArgs = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_MODEL_LINES: "pinme - Pin Me\nother - Other",
      },
    };

    const { providerThreadId } = await env.startThread({
      ...launch,
      model: "pinme",
    });

    expect(
      await env.completeTurnWith(
        providerThreadId,
        "echo-argv",
        executionOptions({
          model: "other",
          providerOptions: launchProviderOptions(launch),
        }),
      ),
    ).toBe("argv:--model other");
    expect(env.notifications("session/replaced")).toHaveLength(1);
  });

  it("selects ACP-native reasoning with session/set_config_option before the first prompt", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
    });

    await env.completeTurnWith(providerThreadId, "echo-selected-effort");
    expect(env.agentMessageTexts()).toContain("selected-effort:xhigh");
  });

  it("applies configured native reasoning when the ACP agent does not advertise thought_level", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_ACCEPT_NATIVE_REASONING: "1",
      },
      model: "fake/strong",
      reasoningLevel: "max",
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    await env.completeTurnWith(providerThreadId, "echo-selected-effort");
    expect(env.agentMessageTexts()).toContain("selected-effort:max");
  });

  it("keeps ACP-native models without thought_level free of reasoning choices", async () => {
    const res = await env.sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
    });

    const models = (
      res.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
        }[];
      }
    ).models;

    expect(
      models.find((m) => m.id === "fake/strong")?.supportedReasoningEfforts,
    ).toEqual([]);
  });

  it("lists an ACP-native model's own thought levels when none of them are standard levels", async () => {
    const res = await env.sendModelList({
      selectedModel: "fake/strong",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_UNMAPPED_REASONING_CONFIG: "1",
      },
    });

    const models = (
      res.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
          defaultReasoningEffort: string;
        }[];
      }
    ).models;

    const strong = models.find((m) => m.id === "fake/strong");
    expect(strong?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "smart", description: "smart" },
      { reasoningEffort: "fast", description: "fast" },
    ]);
    expect(strong?.defaultReasoningEffort).toBe("smart");
  });

  it("shows configured native reasoning for ACP-native models without thought_level", async () => {
    const res = await env.sendModelList({
      envVars: { FAKE_ACP_MODEL_CONFIG: "1" },
      nativeReasoning: {
        configId: "reasoning_effort",
        supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultLevel: "medium",
      },
    });

    const models = (
      res.result as {
        models: {
          id: string;
          supportedReasoningEfforts: { reasoningEffort: string }[];
          defaultReasoningEffort: string;
        }[];
      }
    ).models;

    const strong = models.find((m) => m.id === "fake/strong");
    expect(strong?.defaultReasoningEffort).toBe("medium");
    expect(strong?.supportedReasoningEfforts).toEqual([
      { reasoningEffort: "none", description: "No extended thinking" },
      { reasoningEffort: "low", description: "Low reasoning effort" },
      { reasoningEffort: "medium", description: "Medium reasoning effort" },
      { reasoningEffort: "high", description: "High reasoning effort" },
      { reasoningEffort: "xhigh", description: "Extra high reasoning effort" },
      { reasoningEffort: "max", description: "Maximum reasoning effort" },
    ]);
  });

  it("passes the workspace .mcp.json servers alongside omnyo-bridge at session/new", async () => {
    const serverPath = join(env.workspaceDir, "tools", "workspace-mcp");
    mkdirSync(dirname(serverPath));
    writeFileSync(serverPath, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(
      join(env.workspaceDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          local: {
            command: "./tools/workspace-mcp",
            args: ["--token", "${WORKSPACE_MCP_TOKEN}"],
            env: { MODE: "${WORKSPACE_MCP_MODE:-quiet}" },
          },
          pending: { command: "./tools/not-built-yet" },
          docs: {
            type: "http",
            url: "https://mcp.example.test/${WORKSPACE_MCP_TOKEN}",
            headers: { Authorization: "Bearer ${WORKSPACE_MCP_TOKEN}" },
          },
          events: { type: "sse", url: "https://mcp.example.test/sse" },
          unset: { command: "node", args: ["${WORKSPACE_MCP_MISSING}"] },
          [ACP_BRIDGE_MCP_SERVER_NAME]: { command: "node" },
        },
      }),
    );

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_MCP_HTTP: "1", WORKSPACE_MCP_TOKEN: "t0k" },
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });

    await env.completeTurnWith(providerThreadId, "echo-mcp-server-config");

    const configPrefix = "mcp-server-config:";

    const configText = env
      .agentMessageTexts()
      .find((text) => text.startsWith(configPrefix));

    if (!configText) {
      throw new Error("Fake ACP agent did not report MCP server config");
    }

    const [bridgeServer, ...workspaceServers] = JSON.parse(
      configText.slice(configPrefix.length),
    ) as { name: string }[];

    expect(bridgeServer?.name).toBe(ACP_BRIDGE_MCP_SERVER_NAME);
    expect(workspaceServers).toEqual([
      {
        name: "local",
        command: serverPath,
        args: ["--token", "t0k"],
        env: [{ name: "MODE", value: "quiet" }],
      },
      {
        name: "pending",
        command: join(env.workspaceDir, "tools", "not-built-yet"),
        args: [],
        env: [],
      },
      {
        type: "http",
        name: "docs",
        url: "https://mcp.example.test/t0k",
        headers: [{ name: "Authorization", value: "Bearer t0k" }],
      },
    ]);

    const configPath = join(env.workspaceDir, ".mcp.json");
    expect(
      env.threadEventsOfType("provider/warning").map((event) => event.summary),
    ).toEqual([
      `Skipped MCP server "events" from ${configPath}: the agent does not advertise sse MCP support`,
      `Skipped MCP server "unset" from ${configPath}: environment variable WORKSPACE_MCP_MISSING is not set`,
      `Skipped MCP server "${ACP_BRIDGE_MCP_SERVER_NAME}" from ${configPath}: name is reserved by Omnyo`,
    ]);
  });

  it("preserves Electron Node mode for the dynamic-tool MCP process only", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");

    const { providerThreadId } = await env.startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const { mcpServerConfig } = await env.readDynamicToolEnv(providerThreadId);
    expect(
      mcpServerConfig.env.find(({ name }) => name === "ELECTRON_RUN_AS_NODE")
        ?.value,
    ).toBe("1");

    await env.sendTurn("turn/start", providerThreadId, {
      input: [
        { type: "text", text: "echo-electron-run-as-node", mentions: [] },
      ],
    });
    await expect(
      env.waitFor(
        () =>
          env
            .agentMessageTexts()
            .find((t) => t.startsWith("electron-run-as-node:")),
        "agent environment report",
      ),
    ).resolves.toBe("electron-run-as-node:missing");
  });

  it("passes the exact thread context through a real child shell", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      envVars: {
        OMNYO_PROJECT_ID: "project",
        OMNYO_THREAD_ID: "spoofed",
        OMNYO_ENVIRONMENT_ID: "worker",
        OMNYO_SERVER_URL: "http://127.0.0.1:1234",
        OMNYO_INTERNAL_TEST: "must not pass",
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "echo-shell-context", mentions: [] }],
    });
    await expect(
      env.waitFor(
        () => env.agentMessageTexts().find((t) => t.startsWith("shell:")),
        "shell context",
      ),
    ).resolves.toBe(
      "shell:project|" + appThreadId + "|worker|http://127.0.0.1:1234|",
    );
  });

  it("warns and launches the family id when a reasoning variant is missing", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);

    const cliModelLaunch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models"],
      selectFlag: "--model",
      envVars: { FAKE_ACP_MODEL_LINES: "solo-2 - Solo Two" },
    };

    await env.sendModelList(cliModelLaunch);

    const { providerThreadId } = await env.startThread({
      ...cliModelLaunch,
      model: "solo-2",
      reasoningLevel: "max",
    });

    await env.completeTurnWith(providerThreadId, "echo-argv");
    expect(env.agentMessageTexts()).toContain("argv:--model solo-2");
    expect(env.threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: expect.stringContaining("no max reasoning variant"),
    });
  });

  it("starts a session and runs a prompt turn end to end", async () => {
    const { appThreadId, providerThreadId } = await env.startThread();
    expect(providerThreadId).toMatch(/^fake-sess-\d+$/);
    expect(env.notifications("thread/identity").at(-1)?.params).toEqual({
      threadId: appThreadId,
      providerThreadId,
      sessionRestorable: false,
    });

    await env.completeTurnWith(providerThreadId, "hello there");
    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "completed",
    });
    expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
    expect(env.agentMessageTexts()).toContain("echo:hello there");
  });

  it("rebuilds the agent with environment from a later turn", async () => {
    const envVars = { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_PROMPT_ERROR: "1" };
    const { providerThreadId } = await env.startThread({ envVars });

    const res = await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "fresh environment", mentions: [] }],
      options: executionOptions({
        envVars: { FAKE_ACP_PROMPT_ERROR: "0" },
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
    });

    expect(res.error).toBeUndefined();
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "completed",
    });
    expect(env.agentMessageTexts()).toContain("echo:fresh environment");
    expect(env.notifications("session/replaced")).toHaveLength(1);
  });

  it("sends no prompt after thread/stop answers during a session rebuild", async () => {
    const promptLog = join(env.workspaceDir, "rebuild-stop-prompts.log");
    const envVars = { FAKE_ACP_LOAD_SESSION: "1" };
    const { providerThreadId } = await env.startThread({ envVars });

    const turnPromise = env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "after stop", mentions: [] }],
      options: executionOptions({
        envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }),
    });

    const stopResponse = await env.stopThread(providerThreadId);
    expect(stopResponse.result).toEqual({ ok: true });
    const stopIndex = env.session.messages.indexOf(stopResponse);
    await turnPromise;
    await new Promise((resolveTick) => realSetTimeout(resolveTick, 500));

    const acceptedIndex = env.session.messages.findIndex((m) =>
      deltaKindsOf(m).includes("input.accepted"),
    );

    expect({
      inputAcceptedAfterStopAnswer: acceptedIndex > stopIndex,
      promptsAfterStop: loggedPrompts(promptLog),
      turnCompleted: env
        .threadEventsOfType("turn/completed")
        .map((e) => e.status),
    }).toEqual({
      inputAcceptedAfterStopAnswer: false,
      promptsAfterStop: [],
      turnCompleted: expect.not.arrayContaining(["completed"]),
    });
  });

  it("fails a thread/start that thread/stop answered before the session was registered", async () => {
    chmodSync(FAKE_AGENT_PATH, 0o755);
    const launchLog = join(env.workspaceDir, "fresh-start-stop-launches.log");

    const launch = {
      agent: { command: FAKE_AGENT_PATH, args: [] },
      modelListArgs: ["--list-models", "--fresh-start-stop"],
      selectFlag: "--model",
      envVars: {
        FAKE_ACP_LAUNCH_LOG: launchLog,
        FAKE_ACP_MODEL_LINES:
          "pinme - Pin Me\npinme-extra-high - Pin Me Extra High",
      },
    };

    const appThreadId = "thread-fresh-start-stop";

    const startPromise = env.session.request("thread/start", {
      threadId: appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "pinme",
        reasoningLevel: "xhigh",
        providerOptions: launchProviderOptions(launch),
      }) as Record<string, never>,
    });

    const stopResponse = await env.session.stopThread(
      appThreadId,
      appThreadId,
      "interrupt",
    );

    expect(stopResponse.result).toEqual({ ok: true });
    const startResponse = await startPromise;
    expect({
      startError: startResponse.error?.message,
      agentLaunched: existsSync(launchLog),
    }).toEqual({
      startError: `ACP session for thread "${appThreadId}" was released during construction`,
      agentLaunched: false,
    });
  }, 20_000);

  it.each([
    {
      name: "authenticates ACP sessions with cached tokens when advertised",
      envVars: { FAKE_ACP_AUTH_METHODS: "cached_token" },
      expected: "auth-method:cached_token",
    },
    {
      name: "prefers xAI API-key auth when XAI_API_KEY is available",
      envVars: {
        FAKE_ACP_AUTH_METHODS: "cached_token,xai.api_key",
        XAI_API_KEY: "xai-test-key",
      },
      expected: "auth-method:xai.api_key",
    },
  ])("$name", async ({ envVars, expected }) => {
    const { providerThreadId } = await env.startThread({ envVars });
    await env.completeTurnWith(providerThreadId, "echo-auth-method");
    expect(env.agentMessageTexts()).toContain(expected);
  });

  it("lets agents surface their own error for unsupported advertised auth methods", async () => {
    const response = await env.startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
    });

    expect(response.error?.message).toContain("Authentication required");
    expect(response.error?.message).not.toContain("does not support");
    expect(response.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("tells the user how to sign in, from the methods the agent advertised", async () => {
    const named = await env.startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
    });

    expect(named.error?.message).toMatch(
      /^Authentication required[^.]*\. The agent offers these ways to sign in: Sign in \(agent\.login\)\. Sign in with the agent's own command/u,
    );

    const terminal = await env.startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_TERMINAL_AUTH_ARGS: "login --device",
    });

    expect(terminal.error?.message).toMatch(
      /To sign in, run this in a terminal on the machine that hosts the thread, then try again: \S*node(?:\.exe)? \S*fake-acp-agent\.mjs login --device$/u,
    );
    expect(terminal.error?.data).toMatchObject({
      recovery: { kind: "authRequired", retryable: false },
    });
  });

  it("keeps a non-auth session failure untyped when the agent advertises a login Omnyo cannot perform", async () => {
    const response = await env.startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_AUTH_OPTIONAL: "1",
      FAKE_ACP_SESSION_NEW_ERROR:
        "workspace /nope/does/not/exist is not a directory",
    });

    expect(response.error?.message).toContain(
      "workspace /nope/does/not/exist is not a directory",
    );
    expect(response.error?.data).toBeUndefined();
  });

  it("keeps an agent exit during session/new untyped when the agent advertises a login Omnyo cannot perform", async () => {
    const response = await env.startThreadResponse({
      FAKE_ACP_AUTH_METHODS: "agent.login",
      FAKE_ACP_AUTH_OPTIONAL: "1",
      FAKE_ACP_EXIT_ON_SESSION_NEW: "7",
    });

    expect(response.error?.message).toMatch(/exited \(code 7/u);
    expect(response.error?.data).toBeUndefined();
  });

  it("approves Cursor session MCP servers for the session lifetime (#2018)", async () => {
    const cursorAgent = join(
      env.workspaceDir,
      process.platform === "win32" ? "cursor-agent.exe" : "cursor-agent",
    );

    const cursorDataDir = join(env.workspaceDir, "cursor-data");
    symlinkSync(process.execPath, cursorAgent);

    const { providerThreadId } = await env.startThread({
      agent: { command: cursorAgent, args: [FAKE_AGENT_PATH] },
      envVars: { CURSOR_DATA_DIR: cursorDataDir },
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });

    const projectSlug = env.workspaceDir
      .replace(/[^a-zA-Z0-9]/gu, "-")
      .replace(/-+/gu, "-")
      .replace(/^-+|-+$/gu, "");

    const approvalPath = join(
      cursorDataDir,
      "projects",
      projectSlug,
      "mcp-approvals.json",
    );

    expect(JSON.parse(readFileSync(approvalPath, "utf8")) as unknown).toEqual([
      expect.stringMatching(`^${ACP_BRIDGE_MCP_SERVER_NAME}-[a-f0-9]{16}$`),
    ]);

    await env.stopThread(providerThreadId);
    expect(JSON.parse(readFileSync(approvalPath, "utf8")) as unknown).toEqual(
      [],
    );
  });

  it("forwards ACP dynamic tool calls through the runtime tool-call contract", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const { host, port, threadId, token } =
      await env.readDynamicToolEnv(providerThreadId);

    const bridgeCall = callDynamicToolBridge({
      callId: "test-dynamic-tool-call",
      host,
      port,
      threadId,
      token,
      tool: "update_environment_directory",
      toolArguments: { path: "/tmp/next-worktree" },
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "item/tool/call" && m.id !== undefined,
        ),
      "forwarded dynamic tool call",
    );

    expect(forwarded.params).toMatchObject({
      arguments: { path: "/tmp/next-worktree" },
      providerThreadId,
      threadId: appThreadId,
      tool: "update_environment_directory",
      turnId: null,
    });
    env.respond(forwarded.id, {
      success: true,
      contentItems: [
        { type: "inputText", text: "environment directory updated" },
      ],
    });
    await expect(bridgeCall).resolves.toEqual({
      content: "environment directory updated",
      contentBlocks: [{ type: "text", text: "environment directory updated" }],
      images: [],
      isError: false,
      ok: true,
    });
  });

  it.each(["socket-close", "provider-exit", "turn-end"])(
    "cancels the runtime tool request after %s",
    async (kind) => {
      const { providerThreadId } = await env.startThread({
        dynamicTools: [
          {
            name: "update_environment_directory",
            description: "Move this thread to another environment directory.",
            inputSchema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
        ],
      });

      const { host, port, threadId, token } =
        await env.readDynamicToolEnv(providerThreadId);

      const controller = new AbortController();

      const bridgeCall = callDynamicToolBridge({
        callId: "cancelled-tool-call",
        host,
        port,
        threadId,
        token,
        tool: "update_environment_directory",
        toolArguments: {},
        signal: controller.signal,
      }).catch((error) => error);

      const forwarded = await env.waitFor(
        () =>
          env.session.messages.find(
            (m) => m.method === "item/tool/call" && m.id !== undefined,
          ),
        "forwarded request",
      );

      if (kind === "socket-close") {
        controller.abort();
        expect(await bridgeCall).toBeInstanceOf(Error);
      } else {
        void env.sendTurn("turn/start", providerThreadId, {
          input: [
            {
              type: "text",
              text: kind === "provider-exit" ? "die" : "done",
              mentions: [],
            },
          ],
        });
        await expect(bridgeCall).resolves.toMatchObject({
          ok: false,
          error: "ACP dynamic tool call cancelled",
        });
      }

      const cancellation = await env.waitFor(
        () =>
          env.session.messages.find(
            (m) => m.method === "notifications/cancelled",
          ),
        "runtime cancellation",
      );

      expect(cancellation.params).toEqual({ requestId: forwarded.id });
      env.respond(forwarded.id, { success: true, contentItems: [] });
      expect(env.notifications("notifications/cancelled")).toHaveLength(1);
    },
  );

  it("keeps the dynamic-tool TCP server alive after a client reset on initialize", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      dynamicTools: [
        {
          name: "update_environment_directory",
          description: "Move this thread to another environment directory.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
    });

    const { host, port, threadId, token } =
      await env.readDynamicToolEnv(providerThreadId);

    const uncaught: Error[] = [];

    const recordUncaught = (error: Error) => {
      uncaught.push(error);
    };

    process.on("uncaughtException", recordUncaught);

    try {
      await new Promise<void>((resolve) => {
        const socket = createConnection({ host, port });
        socket.on("connect", () => {
          socket.write(
            `${JSON.stringify({
              kind: "initialized",
              threadId,
              token,
              toolCount: 1,
            })}\n`,
          );
          socket.resetAndDestroy();
        });
        socket.on("error", () => resolve());
        socket.on("close", () => resolve());
      });
      await new Promise((resolveTick) => realSetTimeout(resolveTick, 50));
    } finally {
      process.off("uncaughtException", recordUncaught);
    }

    expect(uncaught).toEqual([]);

    const bridgeCall = callDynamicToolBridge({
      callId: "test-dynamic-tool-call-after-reset",
      host,
      port,
      threadId,
      token,
      tool: "update_environment_directory",
      toolArguments: { path: "/tmp/next-worktree" },
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) =>
            m.method === "item/tool/call" &&
            m.id !== undefined &&
            (m.params as { callId?: unknown }).callId ===
              "test-dynamic-tool-call-after-reset",
        ),
      "forwarded dynamic tool call after reset",
    );

    expect(forwarded.params).toMatchObject({
      arguments: { path: "/tmp/next-worktree" },
      callId: "test-dynamic-tool-call-after-reset",
      providerThreadId,
      threadId: appThreadId,
      tool: "update_environment_directory",
      turnId: null,
    });
    env.respond(forwarded.id, {
      success: true,
      contentItems: [
        { type: "inputText", text: "environment directory updated" },
      ],
    });
    await expect(bridgeCall).resolves.toEqual({
      content: "environment directory updated",
      contentBlocks: [{ type: "text", text: "environment directory updated" }],
      images: [],
      isError: false,
      ok: true,
    });
  });

  it("rejects wrong tokens and oversized TCP requests on the dynamic tool bridge", async () => {
    const { providerThreadId } = await env.startThread({
      dynamicTools: [
        {
          name: "ping_tool",
          description: "Ping",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    });

    const { host, port, threadId, token } =
      await env.readDynamicToolEnv(providerThreadId);

    const sameLengthWrongToken =
      (token[0] === "0" ? "1" : "0") + token.slice(1);

    for (const candidateToken of ["short", sameLengthWrongToken]) {
      await expect(
        callDynamicToolBridge({
          callId: "bad-token",
          host,
          port,
          threadId,
          token: candidateToken,
          tool: "ping_tool",
          toolArguments: {},
        }),
      ).resolves.toEqual({
        ok: false,
        error: "Invalid dynamic tool request",
      });
    }

    const oversizedResponse = await new Promise<unknown>(
      (resolveCall, rejectCall) => {
        const socket = createConnection({ host, port });
        let responseText = "";
        socket.setEncoding("utf8");
        socket.on("error", rejectCall);
        socket.on("data", (chunk: string) => {
          responseText += chunk;
        });
        socket.on("end", () => resolveCall(JSON.parse(responseText.trim())));
        socket.on("connect", () =>
          socket.write("x".repeat(4 * 1024 * 1024 + 64)),
        );
      },
    );

    expect(oversizedResponse).toEqual({
      ok: false,
      error: "Dynamic tool request too large",
    });
  });

  it("lists skills/configure roots in canonical session instructions", async () => {
    const configureRes = await env.session.request("skills/configure", {
      roots: [
        {
          id: "root_a",
          path: "/staged/acp-skills",
          skills: [{ name: "deploy", description: "Ship the app." }],
        },
      ],
    });

    expect(configureRes.error).toBeUndefined();

    const promptLog = join(
      env.workspaceDir,
      "canonical-skills-prompt-log.jsonl",
    );

    const { providerThreadId } = await env.startThread({
      instructions: "Be terse.",
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    await waitForFileWithRealTimer(promptLog);

    const prompt: unknown = JSON.parse(
      readFileSync(promptLog, "utf8").trim().split("\n")[0] ?? "null",
    );

    expect(prompt).toContain(
      `- deploy: Ship the app. (SKILL.md: ${join("/staged/acp-skills", "deploy", "SKILL.md")})`,
    );
    await env.session.request("skills/configure", { roots: [] });
  });

  it("prepends instructions to the first prompt only", async () => {
    const { providerThreadId } = await env.startThread({
      instructions: "Be terse.",
    });

    await env.completeTurnWith(providerThreadId, "hi");
    expect(env.agentMessageTexts().at(-1)).toBe(
      "echo:<system_instructions>\nBe terse.\n</system_instructions>\nhi",
    );
  });

  it("fails an Antigravity turn as rate-limited when it replies with a standalone quota notice", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "antigravity-quota-reply", mentions: [] }],
    });
    const completed = await env.waitForTurnCompleted();

    expect(completed).toMatchObject({ status: "failed" });
    expect(
      env.threadEventsOfType("provider/rateLimits/updated").at(-1),
    ).toMatchObject({
      rateLimits: {
        providerId: "antigravity",
        status: "blocked",
        kind: "subscription-window",
        windows: [
          expect.objectContaining({
            providerKey: "individual_quota",
            status: "blocked",
          }),
        ],
      },
    });
    expect(env.threadEventsOfType("provider/error").at(-1)).toMatchObject({
      message: "Individual quota reached",
      detail: "Individual quota reached. Resets in 3h.",
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: null,
      },
    });
  });

  it("releases the exhausted Antigravity process and resumes the same chat on the next user turn", async () => {
    const launchLog = join(env.workspaceDir, "quota-launches.log");

    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
      envVars: { FAKE_ACP_RESUME_SESSION: "1", FAKE_ACP_LAUNCH_LOG: launchLog },
    });

    const launches = () => readFileSync(launchLog, "utf8").trim().split("\n");
    const originalPid = Number(launches()[0]!.split(" ")[1]);
    await env.completeTurnWith(providerThreadId, "antigravity-warning-quota");
    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });
    expect(env.threadEventsOfType("provider/error").at(-1)).toMatchObject({
      errorInfo: { providerCode: "individual_quota_reached" },
    });
    await vi.waitFor(() =>
      expect(() => process.kill(originalPid, 0)).toThrow(),
    );
    expect(launches()).toHaveLength(1);
    expect(await env.completeTurnWith(providerThreadId, "follow-up")).toBe(
      "echo:follow-up",
    );
    expect(launches()).toHaveLength(2);
    expect(env.notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it("completes an Antigravity turn that runs a tool call and quotes the quota notice", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [
        { type: "text", text: "tool-then-antigravity-quota", mentions: [] },
      ],
    });
    const completed = await env.waitForTurnCompleted();

    expect(completed).toMatchObject({ status: "completed" });
    expect(env.threadEventsOfType("provider/error")).toHaveLength(0);
  });

  it("keeps the existing process after a mid-turn 404 when Antigravity cannot restore sessions", async () => {
    const launchLog = join(env.workspaceDir, "midturn-404-launches.log");

    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
      envVars: { FAKE_ACP_LAUNCH_LOG: launchLog },
    });

    const launches = () => readFileSync(launchLog, "utf8").trim().split("\n");
    expect(launches()).toHaveLength(1);

    await env.completeTurnWith(providerThreadId, "tool-then-antigravity-404");

    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });
    expect(env.threadEventsOfType("provider/error").at(-1)).toMatchObject({
      message: "Provider entity not found",
      detail: "⚠ NOT_FOUND (code 404): Requested entity was not found.",
      errorInfo: {
        category: "unknown",
        providerCode: "NOT_FOUND",
        httpStatusCode: 404,
      },
    });
    expect(await env.completeTurnWith(providerThreadId, "follow-up")).toBe(
      "echo:follow-up",
    );
    expect(launches()).toHaveLength(1);
  });

  it.each([
    ["session/resume", "FAKE_ACP_RESUME_SESSION", "banner"],
    ["session/load", "FAKE_ACP_LOAD_SESSION", "banner"],
    ["session/resume", "FAKE_ACP_RESUME_SESSION", "RPC error"],
  ])(
    "reconnects once to the same Antigravity session via %s (%s) after a 404 %s",
    async (method, flag, source) => {
      const log = join(env.workspaceDir, "requests.log");

      const { providerThreadId } = await env.startThread({
        dialectId: "antigravity",
        envVars: {
          [flag]: "1",
          FAKE_ACP_REQUEST_LOG: log,
          ...(source === "RPC error"
            ? {
                FAKE_ACP_LOST_SESSION_FILE: join(
                  env.workspaceDir,
                  "first-launch",
                ),
                FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify({
                  code: -32000,
                  message:
                    "NOT_FOUND (code 404): Requested entity was not found.",
                }),
              }
            : {}),
        },
      });

      await env.completeTurnWith(providerThreadId, "tool-then-antigravity-404");
      expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
        status: "failed",
      });
      expect(
        await env.completeTurnWith(providerThreadId, "Please continue."),
      ).toBe("echo:Please continue.");
      expect(await env.completeTurnWith(providerThreadId, "follow-up")).toBe(
        "echo:follow-up",
      );

      const requests = loggedAcpRequests(log);
      expect(requests.filter((r) => r.method === "session/new")).toHaveLength(
        1,
      );
      expect(requests.filter((r) => r.method === method)).toMatchObject([
        { params: { sessionId: providerThreadId } },
      ]);
      expect(
        env.notifications("session/replaced").map((event) => event.params),
      ).toMatchObject([{ providerThreadId, contextLost: false }]);
    },
  );

  it("does not continue in an empty session if restoring Antigravity after a 404 fails", async () => {
    const log = join(env.workspaceDir, "requests.log");

    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
      envVars: { FAKE_ACP_FAIL_LOAD: "1", FAKE_ACP_REQUEST_LOG: log },
    });

    await env.completeTurnWith(providerThreadId, "tool-then-antigravity-404");

    const result = await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "Please continue.", mentions: [] }],
    });

    expect(result.error?.message).toContain("session/load failed");
    const requests = loggedAcpRequests(log);
    expect(requests.filter((r) => r.method === "session/new")).toHaveLength(1);
    expect(requests.filter((r) => r.method === "session/prompt")).toHaveLength(
      1,
    );
  });

  it("fails on mid-turn Antigravity quota warning, releases the process, and resumes on the next turn", async () => {
    const launchLog = join(env.workspaceDir, "midturn-quota-launches.log");

    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
      envVars: { FAKE_ACP_RESUME_SESSION: "1", FAKE_ACP_LAUNCH_LOG: launchLog },
    });

    const launches = () => readFileSync(launchLog, "utf8").trim().split("\n");
    const originalPid = Number(launches()[0]!.split(" ")[1]);

    await env.completeTurnWith(
      providerThreadId,
      "tool-then-antigravity-warning-quota",
    );

    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });
    expect(
      env.threadEventsOfType("provider/rateLimits/updated").at(-1),
    ).toMatchObject({
      rateLimits: {
        providerId: "antigravity",
        status: "blocked",
        windows: [
          expect.objectContaining({
            providerKey: "individual_quota",
            status: "blocked",
          }),
        ],
      },
    });
    expect(env.threadEventsOfType("provider/error").at(-1)).toMatchObject({
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: null,
      },
    });
    await vi.waitFor(() =>
      expect(() => process.kill(originalPid, 0)).toThrow(),
    );
    expect(launches()).toHaveLength(1);
    expect(await env.completeTurnWith(providerThreadId, "follow-up")).toBe(
      "echo:follow-up",
    );
    expect(launches()).toHaveLength(2);
    expect(env.notifications("session/replaced").at(-1)?.params).toMatchObject({
      providerThreadId,
      contextLost: false,
    });
  });

  it("fails immediately as overloaded without a duplicate warning when an unfinished execute tool hits a 503 banner", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.completeTurnWith(
      providerThreadId,
      "pending-execute-then-antigravity-503",
    );

    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });
    expect(env.threadEventsOfType("provider/error").at(-1)).toMatchObject({
      message: "Provider overloaded",
      errorInfo: {
        category: "overloaded",
        providerCode: "UNAVAILABLE",
        httpStatusCode: 503,
      },
    });
    expect(env.notifications("error")).toHaveLength(0);
    expect(env.threadEventsOfType("provider/warning")).toHaveLength(0);
    expect(
      env.threadEventsOfType("item/completed").find((event) => {
        const item = event.item as { type?: string } | undefined;

        return item?.type === "commandExecution";
      }),
    ).toMatchObject({
      item: {
        type: "commandExecution",
        status: "failed",
      },
    });
  });

  it("auto-allows permission requests in full mode", async () => {
    const { providerThreadId } = await env.startThread({
      permissionMode: "full",
    });

    await env.completeTurnWith(providerThreadId, "request-permission");
    expect(env.notifications("interaction/request")).toHaveLength(0);
    expect(env.agentMessageTexts()).toContain("permission:yes");
  });

  it("forwards permission requests to the runtime in ask mode", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded permission request",
    );

    expect(forwarded.params).toMatchObject({
      threadId: appThreadId,
      providerThreadId,
      turnId: null,
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ command: "rm -rf /tmp/scratch" }),
      },
    });
    env.respond(forwarded.id, { decision: "deny" });
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain("permission:no");
  });

  it("presents an external-directory write permission as a file-change approval", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [
        {
          type: "text",
          text: "request-external-directory-permission",
          mentions: [],
        },
      ],
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded permission request",
    );

    expect(forwarded.params).toMatchObject({
      payload: {
        kind: "approval",
        subject: {
          kind: "file_change",
          itemId: "write-tool-1",
          writeScope: normalize("/tmp/qa-1719"),
        },
      },
    });

    const collector = createBridgeDeltaEventCollector("acp");

    const fileChangeItemIds = env.session.messages
      .flatMap((m) => collector.assembleMessage(m))
      .flatMap((e) =>
        e.type === "item/started" && e.item.type === "fileChange"
          ? [e.item.id]
          : [],
      );

    expect(fileChangeItemIds).toHaveLength(1);
    expect(collector.assembler.getAppItemId(appThreadId, "write-tool-1")).toBe(
      fileChangeItemIds[0],
    );
    env.respond(forwarded.id, {
      decision: "allow_once",
      grantedPermissions: null,
    });
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain("permission:yes");
  });

  it("answers session-grant decisions with the allow_always option", async () => {
    const { providerThreadId } = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      options: executionOptions({ permissionMode: "accept-edits" }),
      input: [{ type: "text", text: "request-permission", mentions: [] }],
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded permission request",
    );

    env.respond(forwarded.id, {
      decision: "allow_for_session",
      grantedPermissions: null,
    });
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain("permission:always");
  });

  it("runs omnyo-bridge tool calls the agent identifies by name without asking, and asks for everything else", async () => {
    const checkUi = {
      name: "check_ui",
      description: "Validate a UI spec.",
      inputSchema: { type: "object", properties: { spec: { type: "string" } } },
    };

    const forwardedPermissions = () =>
      env.session.messages.filter(
        (message) =>
          message.method === "interaction/request" && message.id !== undefined,
      );

    const runTurn = async (
      providerThreadId: string,
      toolCall: Record<string, unknown>,
    ) => {
      const forwardedBefore = forwardedPermissions().length;
      const completedBefore = env.threadEventsOfType("turn/completed").length;

      const encoded = Buffer.from(JSON.stringify(toolCall)).toString(
        "base64url",
      );

      void env.sendTurn("turn/start", providerThreadId, {
        options: executionOptions({ permissionMode: "accept-edits" }),
        input: [
          {
            type: "text",
            text: `request-tool-permission:${encoded}`,
            mentions: [],
          },
        ],
      });

      await env.waitFor(
        () =>
          forwardedPermissions().length > forwardedBefore ||
          env.threadEventsOfType("turn/completed").length > completedBefore
            ? true
            : undefined,
        "forwarded permission or turn/completed",
      );

      const forwarded = forwardedPermissions()[forwardedBefore];

      if (forwarded !== undefined) {
        env.respond(forwarded.id, {
          decision: "deny",
          grantedPermissions: null,
        });
      }

      await env.waitFor(
        () =>
          env.threadEventsOfType("turn/completed").length > completedBefore
            ? true
            : undefined,
        "next turn/completed thread event",
      );

      return {
        asked: forwarded !== undefined,
        reply: env.agentMessageTexts().at(-1),
      };
    };

    const withTools = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      dynamicTools: [checkUi],
    });

    for (const toolCall of [
      {
        name: "mcp_omnyo-bridge_check_ui",
        title: "Run mcp_omnyo-bridge_check_ui",
        kind: "other",
        rawInput: { spec: "x" },
      },
      { name: "mcp__omnyo-bridge__check_ui", rawInput: { spec: "x" } },
    ]) {
      expect(await runTurn(withTools.providerThreadId, toolCall)).toEqual({
        asked: false,
        reply: "permission:allow",
      });
    }

    for (const toolCall of [
      { title: "Run mcp_omnyo-bridge_check_ui", kind: "other" },
      {
        title: "sh mcp_omnyo-bridge_check_ui",
        kind: "other",
        rawInput: { command: "sh mcp_omnyo-bridge_check_ui" },
      },
      { name: "mcp_omnyo-bridge_check_ui", kind: "execute" },
      { name: "mcp_omnyo-bridge_delete_everything", kind: "other" },
      { name: "mcp_other_check_ui", kind: "other" },
      { name: "check_ui", kind: "other" },
    ]) {
      expect(await runTurn(withTools.providerThreadId, toolCall)).toEqual({
        asked: true,
        reply: "permission:deny",
      });
    }

    const antigravity = await env.startThread({
      dialectId: "antigravity",
      permissionMode: "accept-edits",
      dynamicTools: [{ ...checkUi, name: "glance_set" }],
    });

    for (const call of [
      { name: "mcp_omnyo-bridge_glance_set", kind: "other" },
      { title: "MCP Tool glance_set", kind: "execute" },
    ]) {
      expect(await runTurn(antigravity.providerThreadId, call)).toEqual({
        asked: true,
        reply: "permission:deny",
      });
    }

    const withoutTools = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    expect(
      await runTurn(withoutTools.providerThreadId, {
        name: "mcp_omnyo-bridge_check_ui",
        kind: "other",
      }),
    ).toEqual({ asked: true, reply: "permission:deny" });
  });

  it.each(["add", "update"])("acknowledges fs %s writes", async (kind) => {
    const targetPath = join(env.workspaceDir, "agent-output.txt");

    if (kind === "update") writeFileSync(targetPath, "original content\n");

    const { providerThreadId } = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
      envVars: { FAKE_ACP_WRITE_PATH: targetPath },
    });

    await env.completeTurnWith(providerThreadId, "write-file");
    expect(env.agentMessageTexts()).toContain("write:ok");
    expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    expect(
      env.threadEventsOfType("item/completed").map((e) => e.item),
    ).toContainEqual(
      expect.objectContaining({
        type: "fileChange",
        changes: [expect.objectContaining({ path: targetPath, kind })],
      }),
    );
  });

  it.each(
    permissionChangeCases(["accept-edits", "full"]).flatMap((scenario) =>
      [false, true].flatMap((cli) =>
        [false, true].map((load) => ({ ...scenario, cli, load })),
      ),
    ),
  )(
    "reconciles $before -> $after on $method (CLI: $cli, load: $load)",
    async (scenario) => {
      const outsideDir = mkdtempSync(
        join(tmpdir(), "omnyo-acp-permission-probe-"),
      );

      const targetPath = join(outsideDir, "probe.txt");
      let providerThreadId = "";
      let messageCount = 0;
      let completionCount = 0;

      const probes = () =>
        env.notifications(THREAD_DELTA_NOTIFICATION_METHOD).flatMap((m) => {
          const parsed = z
            .object({
              deltas: z.array(
                z.looseObject({
                  kind: z.string(),
                  text: z.string().optional(),
                }),
              ),
            })
            .parse(m.params);

          return parsed.deltas.flatMap((d) =>
            d.kind === "item.textDelta" && d.text?.startsWith('{"wrote":')
              ? [
                  z
                    .object({ wrote: z.boolean(), args: z.array(z.string()) })
                    .parse(JSON.parse(d.text)),
                ]
              : [],
          );
        });

      try {
        await runPermissionChangeCase(
          {
            async start(options) {
              if (options.permissionMode === "auto") {
                throw new Error("Unsupported ACP mode");
              }

              ({ providerThreadId } = await env.startThread({
                permissionMode: options.permissionMode,
                envVars: {
                  FAKE_ACP_WRITE_PATH: targetPath,
                  FAKE_ACP_LOAD_SESSION: scenario.load ? "1" : "0",
                },
                ...(scenario.cli
                  ? {
                      permissionCli: {
                        full: ["--full"],
                        workspaceWrite: ["--workspace"],
                        insertAfterArgs: 1,
                      },
                    }
                  : {}),
              }));
            },
            async dispatch(method, options, hold) {
              rmSync(targetPath, { force: true });
              messageCount = probes().length;
              completionCount = env.threadEventsOfType("turn/completed").length;

              const res = await env.sendTurn(method, providerThreadId, {
                input: [
                  {
                    type: "text",
                    text: `permission-probe${hold ? " hold" : ""}`,
                    mentions: [],
                  },
                ],
                options,
                ...(method === "turn/steer"
                  ? { expectedTurnId: "turn-probe" }
                  : {}),
              });

              expect(res.error).toBeUndefined();
              await env.waitFor(
                () => (probes().length > messageCount ? true : undefined),
                "permission probe",
              );

              if (!hold) await env.waitForTurnCompleted(completionCount);
            },
            async observe() {
              const probe = probes().at(-1);

              if (!probe) throw new Error("No permission probe received");
              expect(existsSync(targetPath)).toBe(probe.wrote);

              if (scenario.cli) {
                expect(probe.args).toContain(
                  probe.wrote ? "--full" : "--workspace",
                );
                expect(probe.args).not.toContain(
                  probe.wrote ? "--workspace" : "--full",
                );
              }

              return {
                mode: probe.wrote ? "full" : "accept-edits",
                sandbox: !probe.wrote,
              };
            },
          },
          scenario,
        );
        expect(env.notifications("session/replaced")).toHaveLength(
          scenario.cli ? 1 : 0,
        );

        if (scenario.cli) {
          expect(
            env.notifications("session/replaced")[0]?.params,
          ).toMatchObject({
            contextLost: !scenario.load,
          });
        }
      } finally {
        await env.stopThread(providerThreadId);
        rmSync(outsideDir, { recursive: true, force: true });
      }
    },
  );

  it("rejects simultaneous starts while reconciling unchanged permissions", async () => {
    const { providerThreadId } = await env.startThread();

    const [first, second] = await Promise.all([
      env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      }),
      env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "second", mentions: [] }],
      }),
    ]);

    expect(first.error).toBeUndefined();
    expect(second.error).toMatchObject({ message: "A turn is already active" });
    expect(env.threadEventsOfType("turn/input/accepted")).toHaveLength(1);
  });

  it("preserves stacked steers across permission CLI rebuilds", async () => {
    const promptLog = join(env.workspaceDir, "permission-prompts.jsonl");

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1", FAKE_ACP_PROMPT_LOG: promptLog },
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const [first, second] = await Promise.all([
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        clientRequestId: "creq_abcdefghjm",
        input: [{ type: "text", text: "echo-argv first", mentions: [] }],
        options: executionOptions({ permissionMode: "accept-edits" }),
      }),
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        clientRequestId: "creq_abcdefghjn",
        input: [{ type: "text", text: "echo-argv second", mentions: [] }],
        options: executionOptions({ permissionMode: "full" }),
      }),
    ]);

    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    await env.waitFor(
      () =>
        env.notifications("session/replaced").length === 2 &&
        env.agentMessageTexts().some((t) => t.includes("argv:--full"))
          ? true
          : undefined,
      "both permission steers",
    );
    expect(loggedPrompts(promptLog)).toEqual([
      "hang",
      "echo-argv first",
      "echo-argv second",
    ]);
    expect(
      env
        .threadEventsOfType("turn/input/accepted")
        .map((e) => e.clientRequestId),
    ).toEqual([CLIENT_REQUEST_ID, "creq_abcdefghjm", "creq_abcdefghjn"]);
  });

  it("reports a permission-changing steer whose replacement fails to start", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_NEW_ERROR: "permission restart failed",
        FAKE_ACP_SESSION_NEW_ERROR_ON_ARG: "--workspace",
      },
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "echo-argv", mentions: [] }],
      options: executionOptions({
        permissionMode: "accept-edits",
      }),
    });

    expect(steer.error).toBeUndefined();
    await env.waitFor(
      () =>
        env
          .notifications("error")
          .find(
            (m) =>
              z
                .object({ message: z.literal("permission restart failed") })
                .safeParse(m.params).success,
          ),
      "replacement error",
    );
    expect(env.agentMessageTexts()).toEqual([]);
    expect(env.threadEventsOfType("turn/input/accepted")).toHaveLength(1);
  });

  it("keeps the active turn environment during an ordinary steer and applies env changes on the next turn/start", async () => {
    const requestLog = join(env.workspaceDir, "steer-env-ordinary.jsonl");

    const initialEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_OPTIONS_ENV: "A-options",
      ACP_LAUNCH_ENV: "A-launch",
      ACP_INHERITED_ENV: "A-inherited",
    };

    const { providerThreadId } = await env.startThread({ envVars: initialEnv });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const nextLaunchEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_LAUNCH_ENV: "B-launch",
      ACP_INHERITED_ENV: "B-from-launch",
    };

    const nextOptionsEnv = {
      ACP_OPTIONS_ENV: "B-options",
      ACP_INHERITED_ENV: "B-from-options",
    };

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjp",
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    });

    expect(steer.error).toBeUndefined();
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "completed",
    });
    expect(env.notifications("session/replaced")).toEqual([]);
    expect(env.agentMessageTexts()).toContain(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "A-options",
        ACP_LAUNCH_ENV: "A-launch",
        ACP_INHERITED_ENV: "A-inherited",
      })}`,
    );

    const completedBeforeNextTurn =
      env.threadEventsOfType("turn/completed").length;

    await env.sendTurn("turn/start", providerThreadId, {
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    });
    expect(
      await env.waitForTurnCompleted(completedBeforeNextTurn),
    ).toMatchObject({ status: "completed" });
    expect(env.notifications("session/replaced")).toHaveLength(1);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "B-options",
        ACP_LAUNCH_ENV: "B-launch",
        ACP_INHERITED_ENV: "B-from-options",
      })}`,
    );

    const requests = loggedAcpRequests(requestLog);
    expect(
      requests.filter((entry) => entry.method === "initialize"),
    ).toHaveLength(2);
    expect(
      requests.filter((entry) => entry.method === "session/new"),
    ).toHaveLength(1);
    expect(
      requests
        .filter((entry) => entry.method === "session/load")
        .map((entry) => entry.params?.sessionId),
    ).toEqual([providerThreadId]);
    expect(
      requests
        .filter((entry) => entry.method === "session/prompt")
        .map(
          (entry) =>
            (entry.params?.prompt as Array<{ text?: string }> | undefined)?.[0]
              ?.text,
        ),
    ).toEqual([
      "hang",
      "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
      "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
    ]);
  });

  it("keeps the active turn environment during stacked steers and applies env changes on the next turn/start", async () => {
    const requestLog = join(env.workspaceDir, "steer-env-stacked.jsonl");

    const initialEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_OPTIONS_ENV: "A-options",
      ACP_INHERITED_ENV: "A-inherited",
    };

    const { providerThreadId } = await env.startThread({ envVars: initialEnv });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const firstSteer = env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjq",
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: {
          ACP_OPTIONS_ENV: "B-options",
          ACP_INHERITED_ENV: "B-inherited",
        },
      }),
    });

    const secondLaunchEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_LAUNCH_ENV: "C-launch",
      ACP_INHERITED_ENV: "C-from-launch",
    };

    const secondOptionsEnv = {
      ACP_OPTIONS_ENV: "C-options",
      ACP_INHERITED_ENV: "C-from-options",
    };

    const secondSteer = env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjr",
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: secondOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: secondLaunchEnv }),
        },
      }),
    });

    expect((await firstSteer).error).toBeUndefined();
    expect((await secondSteer).error).toBeUndefined();
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "completed",
    });
    expect(env.notifications("session/replaced")).toEqual([]);

    const expectedActiveEnv = `env:${JSON.stringify({
      ACP_OPTIONS_ENV: "A-options",
      ACP_LAUNCH_ENV: null,
      ACP_INHERITED_ENV: "A-inherited",
    })}`;

    expect(env.agentMessageTexts().join("")).toBe(
      `${expectedActiveEnv}${expectedActiveEnv}`,
    );

    const completedBeforeNextTurn =
      env.threadEventsOfType("turn/completed").length;

    await env.sendTurn("turn/start", providerThreadId, {
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: secondOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: secondLaunchEnv }),
        },
      }),
    });
    expect(
      await env.waitForTurnCompleted(completedBeforeNextTurn),
    ).toMatchObject({ status: "completed" });
    expect(env.notifications("session/replaced")).toHaveLength(1);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "C-options",
        ACP_LAUNCH_ENV: "C-launch",
        ACP_INHERITED_ENV: "C-from-options",
      })}`,
    );

    const requests = loggedAcpRequests(requestLog);
    expect(
      requests.filter((entry) => entry.method === "initialize"),
    ).toHaveLength(2);
    expect(
      requests.filter((entry) => entry.method === "session/new"),
    ).toHaveLength(1);
    expect(
      requests
        .filter((entry) => entry.method === "session/load")
        .map((entry) => entry.params?.sessionId),
    ).toEqual([providerThreadId]);
  });

  it("rebuilds a permission-changing steer with the active turn environment and applies env changes on the next turn/start", async () => {
    const requestLog = join(env.workspaceDir, "steer-env-permission.jsonl");

    const initialEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_OPTIONS_ENV: "A-options",
      ACP_INHERITED_ENV: "A-inherited",
    };

    const { providerThreadId } = await env.startThread({
      envVars: initialEnv,
      permissionCli: {
        full: ["--full"],
        workspaceWrite: ["--workspace"],
        insertAfterArgs: 1,
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const nextLaunchEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_LAUNCH_ENV: "B-launch",
      ACP_INHERITED_ENV: "B-from-launch",
    };

    const nextOptionsEnv = {
      ACP_OPTIONS_ENV: "B-options",
      ACP_INHERITED_ENV: "B-from-options",
    };

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      clientRequestId: "creq_abcdefghjs",
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        permissionMode: "accept-edits",
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    });

    expect(steer.error).toBeUndefined();
    expect(await env.waitForTurnCompleted(1)).toMatchObject({
      status: "completed",
    });
    expect(env.notifications("session/replaced")).toHaveLength(1);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "A-options",
        ACP_LAUNCH_ENV: null,
        ACP_INHERITED_ENV: "A-inherited",
      })}`,
    );

    const completedBeforeNextTurn =
      env.threadEventsOfType("turn/completed").length;

    await env.sendTurn("turn/start", providerThreadId, {
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        permissionMode: "accept-edits",
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    });
    expect(
      await env.waitForTurnCompleted(completedBeforeNextTurn),
    ).toMatchObject({ status: "completed" });
    expect(env.notifications("session/replaced")).toHaveLength(2);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "B-options",
        ACP_LAUNCH_ENV: "B-launch",
        ACP_INHERITED_ENV: "B-from-options",
      })}`,
    );

    const requests = loggedAcpRequests(requestLog);
    expect(
      requests.filter((entry) => entry.method === "initialize"),
    ).toHaveLength(3);
    expect(
      requests.filter((entry) => entry.method === "session/new"),
    ).toHaveLength(1);
    expect(
      requests
        .filter((entry) => entry.method === "session/load")
        .map((entry) => entry.params?.sessionId),
    ).toEqual([providerThreadId, providerThreadId]);
  });

  it("denies client fs writes outside the workspace in accept-edits mode", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "omnyo-acp-outside-"));
    const targetPath = join(outsideDir, "outside.txt");

    try {
      const { providerThreadId } = await env.startThread({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        envVars: { FAKE_ACP_WRITE_PATH: targetPath },
      });

      await env.completeTurnWith(
        providerThreadId,
        "write-file",
        executionOptions({ permissionMode: "accept-edits" }),
      );
      expect(env.agentMessageTexts()).toContain("write:denied");
      expect(existsSync(targetPath)).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("denies symlink escape writes and allows ..foo filenames in accept-edits mode", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "omnyo-acp-symlink-escape-"));
    const linkedDir = join(env.workspaceDir, "escape-dir");
    const danglingLink = join(env.workspaceDir, "dangling-link");
    const escapedThroughDir = join(linkedDir, "nested", "evil.txt");
    const escapedDanglingTarget = join(outsideDir, "dangling-target.txt");
    const dotDotPrefixedFile = join(env.workspaceDir, "..foo");

    symlinkSync(outsideDir, linkedDir, "dir");
    symlinkSync(escapedDanglingTarget, danglingLink);

    try {
      for (const testCase of [
        {
          path: escapedThroughDir,
          expectedReply: "write:denied",
          checkFile: () =>
            expect(existsSync(join(outsideDir, "nested", "evil.txt"))).toBe(
              false,
            ),
        },
        {
          path: danglingLink,
          expectedReply: "write:denied",
          checkFile: () =>
            expect(existsSync(escapedDanglingTarget)).toBe(false),
        },
        {
          path: dotDotPrefixedFile,
          expectedReply: "write:ok",
          checkFile: () =>
            expect(readFileSync(dotDotPrefixedFile, "utf8")).toBe(
              "hello from agent\n",
            ),
        },
      ]) {
        const { providerThreadId } = await env.startThread({
          permissionMode: "accept-edits",
          permissionEscalation: "ask",
          envVars: { FAKE_ACP_WRITE_PATH: testCase.path },
        });

        await env.completeTurnWith(
          providerThreadId,
          "write-file",
          executionOptions({ permissionMode: "accept-edits" }),
        );
        expect(env.agentMessageTexts().at(-1)).toBe(testCase.expectedReply);
        testCase.checkFile();
        await env.stopThread(providerThreadId);
      }
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("allows canonical accept-edits writes into a configured extra write root", async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), "omnyo-acp-extra-root-"));
    const targetPath = join(outsideDir, "outside.txt");

    try {
      const { providerThreadId } = await env.startThread({
        permissionMode: "accept-edits",
        permissionEscalation: "ask",
        additionalWorkspaceWriteRoots: [outsideDir],
        envVars: { FAKE_ACP_WRITE_PATH: targetPath },
      });

      await env.completeTurnWith(
        providerThreadId,
        "write-file",
        executionOptions({ permissionMode: "accept-edits" }),
      );
      expect(env.agentMessageTexts()).toContain("write:ok");
      expect(readFileSync(targetPath, "utf8")).toBe("hello from agent\n");
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("enforces minimum Antigravity 1.5.1 version on initialize and disables writeTextFile client capability", async () => {
    const unsupportedEnv = {
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_AGENT_VERSION: "1.5.0",
    };

    const unsupportedModels = await env.sendModelList({
      dialectId: "antigravity",
      envVars: unsupportedEnv,
    });

    expect(unsupportedModels.error?.message).toContain("1.5.1");

    const unsupportedStart = await env.rawRequest("thread/start", {
      threadId: "thr-agy-unsupported-version",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: launchProviderOptions({
          dialectId: "antigravity",
          envVars: unsupportedEnv,
        }),
      }),
    });

    expect(unsupportedStart.error?.message).toContain("1.5.1");

    const supportedRequestLog = join(
      env.workspaceDir,
      "agy-supported-requests.log",
    );

    await env.startThread({
      dialectId: "antigravity",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_AGENT_VERSION: "1.5.1",
        FAKE_ACP_REQUEST_LOG: supportedRequestLog,
      },
    });

    const logged = readFileSync(supportedRequestLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method?: string; params?: unknown });

    const initialize = logged.find((entry) => entry.method === "initialize");

    expect(initialize?.params).toMatchObject({
      clientCapabilities: {
        fs: {
          readTextFile: true,
          writeTextFile: false,
        },
      },
    });
  }, 20_000);

  it("maps legacy antigravity-orchestrator selection to native gemini-pro-orchestrator over ACP and skips native quota commands on a custom launcher", async () => {
    const requestLog = join(env.workspaceDir, "agy-legacy-orch-requests.log");

    const customModels = [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-pro-orchestrator", name: "Gemini Pro Orchestrator" },
    ];

    await env.startThread({
      dialectId: "antigravity",
      model: "antigravity-orchestrator",
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_AGENT_VERSION: "1.5.20",
        FAKE_ACP_INITIAL_MODEL: "gemini-4-neon",
        FAKE_ACP_CUSTOM_MODELS: JSON.stringify(customModels),
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const logged = readFileSync(requestLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method?: string; params?: unknown });

    const setModelOption = logged.find(
      (entry) => entry.method === "session/set_config_option",
    );

    expect(setModelOption?.params).toMatchObject({
      configId: "model",
      value: "gemini-pro-orchestrator",
    });

    const usageResponse = await env.rawRequest("provider/usage", {
      providerId: "acp-antigravity",
      providerOptions: launchProviderOptions({
        dialectId: "antigravity",
      }),
    });

    expect(usageResponse.error).toBeUndefined();
    expect(usageResponse.result).toEqual({ supported: false });
  }, 20_000);

  it("keeps Orchestrator models free of nativeReasoning fallback efforts in Antigravity model/list", async () => {
    const customModels = [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      {
        value: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
      },
    ];

    const res = await env.sendModelList({
      dialectId: "antigravity",
      nativeReasoning: {
        configId: "thought_level",
        supportedLevels: ["low", "medium", "high", "xhigh"],
        defaultLevel: "high",
      },
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_MODELS_FIELD: "1",
        FAKE_ACP_AGENT_VERSION: "1.5.20",
        FAKE_ACP_INITIAL_MODEL: "gemini-4-neon",
        FAKE_ACP_CUSTOM_MODELS: JSON.stringify(customModels),
      },
    });

    expect(res.error).toBeUndefined();

    const result = res.result as {
      models: {
        id: string;
        reasoningDiscovery?: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
      }[];
    };

    const orchestrator = result.models.find(
      (m) => m.id === "gemini-pro-orchestrator-neon",
    );

    expect(orchestrator).toMatchObject({
      id: "gemini-pro-orchestrator-neon",
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
    });
  }, 20_000);

  it("does not send thought_level config requests for Antigravity Orchestrator when configOptions omits thought_level", async () => {
    const requestLog = join(
      env.workspaceDir,
      "agy-orch-no-thought-requests.log",
    );

    const customModels = [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      {
        value: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
      },
    ];

    await env.startThread({
      dialectId: "antigravity",
      model: "gemini-pro-orchestrator-neon",
      reasoningLevel: "xhigh",
      nativeReasoning: {
        configId: "thought_level",
        supportedLevels: ["low", "medium", "high", "xhigh"],
        defaultLevel: "high",
      },
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_AGENT_VERSION: "1.5.20",
        FAKE_ACP_INITIAL_MODEL: "gemini-4-neon",
        FAKE_ACP_CUSTOM_MODELS: JSON.stringify(customModels),
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const configRequests = setConfigRequests(requestLog) as {
      configId?: unknown;
      value?: unknown;
    }[];

    expect(configRequests).toContainEqual(
      expect.objectContaining({
        configId: "model",
        value: "gemini-pro-orchestrator-neon",
      }),
    );
    expect(configRequests.some((req) => req.configId === "thought_level")).toBe(
      false,
    );
  }, 20_000);

  it("sends instructions via _meta.antigravity.systemPrompt.append on session/new and session/resume instead of prepending to the first prompt", async () => {
    const startLog = join(env.workspaceDir, "agy-meta-start.log");

    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
      instructions: "  Keep edits minimal.  ",
      permissionMode: "full",
      agent: {
        command: process.execPath,
        args: [FAKE_AGENT_PATH, "acp"],
      },
      permissionCli: {
        full: ["--dangerously-skip-permissions"],
        insertAfterArgs: 2,
      },
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_AGENT_VERSION: "1.5.20",
        FAKE_ACP_ANTIGRAVITY_SYSTEM_PROMPT_APPEND: "1",
        FAKE_ACP_REQUEST_LOG: startLog,
      },
    });

    await env.completeTurnWith(
      providerThreadId,
      "echo-argv",
      executionOptions({ permissionMode: "full" }),
    );

    const startRequests = loggedAcpRequests(startLog);
    const sessionNew = startRequests.find((r) => r.method === "session/new");

    const firstPrompt = startRequests.find(
      (r) => r.method === "session/prompt",
    );

    expect(sessionNew?.params).toMatchObject({
      _meta: {
        antigravity: {
          systemPrompt: {
            append: "Keep edits minimal.",
          },
        },
      },
    });
    expect(firstPrompt?.params).toMatchObject({
      prompt: [{ type: "text", text: "echo-argv" }],
    });

    const argv = (env.agentMessageTexts().at(-1) ?? "")
      .replace(/^argv:/u, "")
      .split(" ");

    const acpIndex = argv.indexOf("acp");
    const skipIndex = argv.indexOf("--dangerously-skip-permissions");
    expect(acpIndex).toBeGreaterThan(-1);
    expect(skipIndex).toBe(acpIndex + 1);

    await env.stopThread(providerThreadId);

    const resumeLog = join(env.workspaceDir, "agy-meta-resume.log");

    const resumeRes = await env.rawRequest("thread/resume", {
      threadId: "thr_agy_meta_resume",
      providerThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Resume instructions",
        providerOptions: launchProviderOptions({
          dialectId: "antigravity",
          envVars: {
            FAKE_ACP_MODEL_CONFIG: "1",
            FAKE_ACP_AGENT_VERSION: "1.5.20",
            FAKE_ACP_ANTIGRAVITY_SYSTEM_PROMPT_APPEND: "1",
            FAKE_ACP_RESUME_SESSION: "1",
            FAKE_ACP_REQUEST_LOG: resumeLog,
          },
        }),
      }),
    });

    expect(resumeRes.error).toBeUndefined();

    const resumeRequests = loggedAcpRequests(resumeLog);

    const sessionResume = resumeRequests.find(
      (r) => r.method === "session/resume",
    );

    expect(sessionResume?.params).toMatchObject({
      _meta: {
        antigravity: {
          systemPrompt: {
            append: "Resume instructions",
          },
        },
      },
    });

    await env.rawRequest("thread/stop", {
      threadId: "thr_agy_meta_resume",
      providerThreadId,
      intent: "release",
      activeTurnId: null,
    });

    const fallbackLog = join(env.workspaceDir, "acp-fallback-start.log");

    const fallback = await env.startThread({
      instructions: "Fallback instructions",
      envVars: {
        FAKE_ACP_REQUEST_LOG: fallbackLog,
      },
    });

    await env.completeTurnWith(fallback.providerThreadId, "hello");

    const fallbackRequests = loggedAcpRequests(fallbackLog);

    const fallbackNew = fallbackRequests.find(
      (r) => r.method === "session/new",
    );

    const fallbackPrompt = fallbackRequests.find(
      (r) => r.method === "session/prompt",
    );

    expect(fallbackNew?.params?._meta).toBeUndefined();
    expect(fallbackPrompt?.params).toMatchObject({
      prompt: [
        {
          type: "text",
          text: "<system_instructions>\nFallback instructions\n</system_instructions>",
        },
        { type: "text", text: "hello" },
      ],
    });
  }, 20_000);
});
