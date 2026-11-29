import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
  ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
  ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
  ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
  ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
  antigravityExecutionModeForPolicy,
  buildAntigravityModelCatalog,
  buildAntigravityOrchestratorAcpConfigOptions,
  isAntigravityOrchestratorModelId,
  readAntigravityCliOrchestratorDefaults,
  resolveAntigravityOrchestratorLaunchConfig,
} from "./antigravity-orchestrator.js";
import type { AcpConfigOption, AcpSessionModels } from "./wire.js";

const SAMPLE_CONFIG_OPTIONS: AcpConfigOption[] = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
      { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      { value: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
      { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
    ],
  },
];

const SAMPLE_SESSION_MODELS: AcpSessionModels = {
  currentModelId: "gemini-4-neon-high",
  availableModels: [
    { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
    { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
    { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
    { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
    { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
    { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
    { modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
    { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
    { modelId: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
    { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
    { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
    { modelId: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
    { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
  ],
};

describe("antigravity orchestrator catalog and settings", () => {
  it("recognizes unified and legacy orchestrator model ids", () => {
    expect(
      isAntigravityOrchestratorModelId(ANTIGRAVITY_ORCHESTRATOR_MODEL_ID),
    ).toBe(true);
    expect(isAntigravityOrchestratorModelId("gemini-pro-orchestrator")).toBe(
      true,
    );
    expect(
      isAntigravityOrchestratorModelId("gemini-pro-orchestrator-neon"),
    ).toBe(true);
    expect(isAntigravityOrchestratorModelId("gemini-4-neon")).toBe(false);
    expect(isAntigravityOrchestratorModelId(undefined)).toBe(false);
  });

  it("collapses multiple Orchestrator rows into one with 4 sessionOptions and exact standalone efforts", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: SAMPLE_CONFIG_OPTIONS,
      sessionModels: SAMPLE_SESSION_MODELS,
      cliDefaults: { planner: "Gemini 4 Neon (XHigh)" },
    });

    expect(built).not.toBeNull();
    const ids = built!.models.map((m) => m.id);
    expect(ids).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
      "gpt-oss-120b-medium",
    ]);

    const neon = built!.models.find((m) => m.id === "gemini-4-neon");
    expect(
      neon?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(neon?.sessionOptions).toBeUndefined();

    const carbon = built!.models.find((m) => m.id === "gemini-4-carbon");
    expect(
      carbon?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);

    const gptOss = built!.models.find((m) => m.id === "gpt-oss-120b-medium");
    expect(gptOss?.displayName).toBe("GPT-OSS 120B");
    expect(
      gptOss?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["medium"]);

    const orchestrator = built!.models.find(
      (m) => m.id === ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
    );

    expect(orchestrator?.displayName).toBe("Orchestrator");
    expect(orchestrator?.isDefault).toBe(false);
    expect(orchestrator?.supportedReasoningEfforts).toEqual([]);
    expect(orchestrator?.sessionOptions?.map((o) => [o.id, o.value])).toEqual([
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID, "gemini-4-neon"],
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID, "xhigh"],
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID, "gemini-4-hydrogen"],
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID, "high"],
    ]);

    expect(
      built!.selectedOnlyModels.map((m) => ({
        id: m.id,
        model: m.model,
        displayName: m.displayName,
        reasoningDiscovery: m.reasoningDiscovery,
        supportedReasoningEfforts: m.supportedReasoningEfforts,
        isDefault: m.isDefault,
        optionIds: m.sessionOptions?.map((o) => o.id),
      })),
    ).toEqual([
      {
        id: "gemini-pro-orchestrator-neon",
        model: "gemini-pro-orchestrator-neon",
        displayName: "Orchestrator (Neon)",
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
        isDefault: false,
        optionIds: [
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
        ],
      },
      {
        id: "gemini-pro-orchestrator",
        model: "gemini-pro-orchestrator",
        displayName: "Orchestrator (Carbon)",
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
        isDefault: false,
        optionIds: [
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
        ],
      },
      {
        id: "gemini-pro-orchestrator-argon",
        model: "gemini-pro-orchestrator-argon",
        displayName: "Orchestrator (Argon)",
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
        isDefault: false,
        optionIds: [
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID,
          ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID,
        ],
      },
    ]);
  });

  it("marks unified orchestrator as default when a legacy orchestrator is current and keeps gpt-oss variant labels for settingsJson", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: [
        {
          ...SAMPLE_CONFIG_OPTIONS[0]!,
          currentValue: "gemini-pro-orchestrator-neon",
        },
      ],
      sessionModels: SAMPLE_SESSION_MODELS,
    })!;

    expect(
      built.models.find((m) => m.id === ANTIGRAVITY_ORCHESTRATOR_MODEL_ID)
        ?.isDefault,
    ).toBe(true);

    const resolvedGptOss = resolveAntigravityOrchestratorLaunchConfig({
      modelId: ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
      snapshot: built.snapshot,
      sessionOptions: {
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID]: "gpt-oss-120b-medium",
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID]: "medium",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID]: "gpt-oss-120b-medium",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID]: "medium",
      },
    });

    expect(resolvedGptOss.plannerLabel).toBe("GPT-OSS 120B (Medium)");
    expect(JSON.parse(resolvedGptOss.settingsJson)).toEqual({
      orchestrator: {
        planner: "GPT-OSS 120B (Medium)",
        executor: "GPT-OSS 120B (Medium)",
      },
    });
  });

  it("prettifies raw Gemini and orchestrator slugs when ACP omits human names", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon" },
            { value: "gemini-pro-orchestrator-neon" },
            { value: "gemini-pro-orchestrator" },
          ],
        },
      ],
    })!;

    expect(built.models.map((m) => [m.id, m.displayName])).toEqual([
      ["gemini-4-neon", "Gemini 4 Neon"],
      [ANTIGRAVITY_ORCHESTRATOR_MODEL_ID, "Orchestrator"],
    ]);
    expect(built.selectedOnlyModels.map((m) => [m.id, m.displayName])).toEqual([
      ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"],
      ["gemini-pro-orchestrator", "Orchestrator"],
    ]);
  });

  it("clamps unsupported effort levels when resolving settings json", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: SAMPLE_CONFIG_OPTIONS,
      sessionModels: SAMPLE_SESSION_MODELS,
    })!;

    const resolved = resolveAntigravityOrchestratorLaunchConfig({
      modelId: ANTIGRAVITY_ORCHESTRATOR_MODEL_ID,
      snapshot: built.snapshot,
      sessionOptions: {
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID]: "gemini-4-neon",
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID]: "xhigh",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID]: "gemini-4-carbon",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID]: "xhigh",
      },
    });

    expect(resolved.plannerLabel).toBe("Gemini 4 Neon (XHigh)");
    expect(resolved.executorEffort).toBe("high");
    expect(resolved.executorLabel).toBe("Gemini 4 Carbon (High)");
    expect(JSON.parse(resolved.settingsJson)).toEqual({
      orchestrator: {
        planner: "Gemini 4 Neon (XHigh)",
        executor: "Gemini 4 Carbon (High)",
      },
    });
  });

  it("reads ~/.gemini/antigravity-cli/settings.json safely", () => {
    const home = mkdtempSync(path.join(tmpdir(), "omnyo-agy-settings-"));

    try {
      const dir = path.join(home, ".gemini", "antigravity-cli");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        path.join(dir, "settings.json"),
        JSON.stringify({
          orchestrator: {
            planner: "Gemini 4 Neon (XHigh)",
            executor: "Gemini 4 Carbon (Medium)",
          },
        }),
      );

      expect(readAntigravityCliOrchestratorDefaults({ HOME: home })).toEqual({
        planner: "Gemini 4 Neon (XHigh)",
        executor: "Gemini 4 Carbon (Medium)",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("maps built-in permission and plan policies to Antigravity execution modes", () => {
    expect(
      antigravityExecutionModeForPolicy({ permissionMode: "accept-edits" }),
    ).toBe("accept-edits");
    expect(antigravityExecutionModeForPolicy({ permissionMode: "auto" })).toBe(
      "auto",
    );
    expect(antigravityExecutionModeForPolicy({ permissionMode: "full" })).toBe(
      "default",
    );
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "full",
        promptMode: "plan",
      }),
    ).toBe("plan");
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "accept-edits",
        promptMode: "plan",
      }),
    ).toBe("plan");
  });

  it("builds ACP config options without a separate mode option for stream-json sessions", () => {
    const options = buildAntigravityOrchestratorAcpConfigOptions({
      sessionOptions: {
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID]: "gemini-4-neon",
        [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID]: "xhigh",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID]: "gemini-4-carbon",
        [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID]: "medium",
      },
    });

    expect(options.map((o) => [o.id, o.currentValue])).toEqual([
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_OPTION_ID, "gemini-4-neon"],
      [ANTIGRAVITY_ORCHESTRATOR_PLANNER_EFFORT_OPTION_ID, "xhigh"],
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_OPTION_ID, "gemini-4-carbon"],
      [ANTIGRAVITY_ORCHESTRATOR_EXECUTOR_EFFORT_OPTION_ID, "medium"],
    ]);
    expect(options.find((o) => o.id === "mode")).toBeUndefined();
  });
});
