import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
  ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION,
  antigravityExecutionModeForPolicy,
  antigravityUnsupportedVersionMessage,
  buildAntigravityModelCatalog,
  isAntigravityOrchestratorModelId,
  isAntigravityVersionSupported,
  parseAntigravityVersion,
  resolveAntigravityNativeModelId,
} from "./antigravity-catalog.js";
import { applyConfiguredReasoningToModels } from "./bridge/model-discovery.js";

describe("Antigravity version gating", () => {
  it("parses semantic versions across common CLI output shapes", () => {
    expect(ANTIGRAVITY_MINIMUM_SUPPORTED_VERSION).toBe("1.5.1");
    expect(parseAntigravityVersion("1.5.20")).toEqual({
      major: 1,
      minor: 5,
      patch: 20,
    });
    expect(parseAntigravityVersion("v1.5.1-beta.1")).toEqual({
      major: 1,
      minor: 5,
      patch: 1,
    });
    expect(parseAntigravityVersion("antigravity 1.5.0")).toEqual({
      major: 1,
      minor: 5,
      patch: 0,
    });
    expect(parseAntigravityVersion("")).toBeNull();
    expect(parseAntigravityVersion(null)).toBeNull();
  });

  it("enforces minimum version 1.5.1", () => {
    expect(isAntigravityVersionSupported("1.5.0")).toBe(false);
    expect(isAntigravityVersionSupported("1.4.99")).toBe(false);
    expect(isAntigravityVersionSupported("0.9.0")).toBe(false);
    expect(isAntigravityVersionSupported("")).toBe(false);
    expect(isAntigravityVersionSupported(null)).toBe(false);

    expect(isAntigravityVersionSupported("1.5.1")).toBe(true);
    expect(isAntigravityVersionSupported("1.5.20")).toBe(true);
    expect(isAntigravityVersionSupported("1.6.0")).toBe(true);
    expect(isAntigravityVersionSupported("2.0.0")).toBe(true);
    expect(isAntigravityVersionSupported("v1.5.1-rc1")).toBe(true);

    expect(antigravityUnsupportedVersionMessage("1.5.0")).toContain("1.5.1");
    expect(antigravityUnsupportedVersionMessage("1.5.0")).toContain("1.5.0");
  });
});

describe("buildAntigravityModelCatalog", () => {
  it("identifies orchestrator model ids", () => {
    expect(
      isAntigravityOrchestratorModelId(
        ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      ),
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

  it("exposes native ACP models including orchestrator slugs without synthetic session options", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: [
        {
          id: "model",
          category: "model",
          name: "Model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
            {
              value: "gemini-pro-orchestrator",
              name: "Gemini Pro Orchestrator",
            },
            { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
          ],
        },
      ],
      sessionModels: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
          { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
          { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
          { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
          {
            modelId: "gemini-pro-orchestrator",
            name: "Gemini Pro Orchestrator",
          },
          { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
        ],
      },
    });

    expect(built).not.toBeNull();
    expect(built!.models.map((m) => [m.id, m.displayName])).toEqual([
      ["gemini-4-neon", "Gemini 4 Neon"],
      ["gemini-4-carbon", "Gemini 4 Carbon"],
      ["gemini-pro-orchestrator", "Gemini Pro Orchestrator"],
      ["gpt-oss-120b-medium", "GPT-OSS 120B"],
    ]);
    expect(built!.models.every((m) => m.sessionOptions === undefined)).toBe(
      true,
    );
    expect(
      built!.models
        .find((m) => m.id === "gemini-4-neon")
        ?.supportedReasoningEfforts.map((entry) => entry.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(built!.models.find((m) => m.id === "gemini-4-neon")?.isDefault).toBe(
      true,
    );

    expect(built!.selectedOnlyModels).toHaveLength(1);
    expect(built!.selectedOnlyModels[0]).toMatchObject({
      id: ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      model: ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      displayName: "Orchestrator",
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
      isDefault: false,
    });
    expect(
      built!.models.find((m) => m.id === "gemini-pro-orchestrator"),
    ).toMatchObject({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
    });
  });

  it("keeps Orchestrator models free of nativeReasoning fallback efforts when agy acp omits effort variants", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: [
        {
          id: "model",
          category: "model",
          name: "Model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
            {
              value: "gemini-pro-orchestrator-neon",
              name: "Orchestrator (Neon)",
            },
            {
              value: "gemini-pro-orchestrator",
              name: "Orchestrator (Carbon)",
            },
            {
              value: "gemini-pro-orchestrator-argon",
              name: "Orchestrator (Argon)",
            },
          ],
        },
      ],
      sessionModels: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
          { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
          { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
          { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
          {
            modelId: "gemini-4-carbon-medium",
            name: "Gemini 4 Carbon (Medium)",
          },
          { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
          {
            modelId: "gemini-pro-orchestrator-neon",
            name: "Orchestrator (Neon)",
          },
          {
            modelId: "gemini-pro-orchestrator",
            name: "Orchestrator (Carbon)",
          },
          {
            modelId: "gemini-pro-orchestrator-argon",
            name: "Orchestrator (Argon)",
          },
        ],
      },
    });

    expect(built).not.toBeNull();

    const reasoningArgs = {
      reasoningCli: undefined,
      nativeReasoning: {
        configId: "thought_level",
        supportedLevels: ["low", "medium", "high", "xhigh"] as const,
        defaultLevel: "high" as const,
      },
    };

    const models = applyConfiguredReasoningToModels(built!.models, {
      ...reasoningArgs,
      nativeReasoning: {
        ...reasoningArgs.nativeReasoning,
        supportedLevels: [...reasoningArgs.nativeReasoning.supportedLevels],
      },
    });

    const selectedOnlyModels = applyConfiguredReasoningToModels(
      built!.selectedOnlyModels,
      {
        ...reasoningArgs,
        nativeReasoning: {
          ...reasoningArgs.nativeReasoning,
          supportedLevels: [...reasoningArgs.nativeReasoning.supportedLevels],
        },
      },
    );

    for (const orchestratorId of [
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "gemini-pro-orchestrator-argon",
    ]) {
      expect(models.find((m) => m.id === orchestratorId)).toMatchObject({
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [],
      });
    }

    expect(
      selectedOnlyModels.find(
        (m) => m.id === ANTIGRAVITY_LEGACY_ORCHESTRATOR_MODEL_ID,
      ),
    ).toMatchObject({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
    });

    expect(
      models
        .find((m) => m.id === "gemini-4-neon")
        ?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(
      models
        .find((m) => m.id === "gemini-4-carbon")
        ?.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    ).toEqual(["low", "medium", "high"]);
  });

  it("marks Orchestrator models known even when sessionModels is absent, while non-orchestrator models stay unknown", () => {
    const built = buildAntigravityModelCatalog({
      configOptions: [
        {
          id: "model",
          category: "model",
          name: "Model",
          type: "select",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            {
              value: "gemini-pro-orchestrator-neon",
              name: "Orchestrator (Neon)",
            },
          ],
        },
      ],
    });

    expect(built).not.toBeNull();
    expect(built!.models.find((m) => m.id === "gemini-4-neon")).toMatchObject({
      reasoningDiscovery: "unknown",
      supportedReasoningEfforts: [],
    });
    expect(
      built!.models.find((m) => m.id === "gemini-pro-orchestrator-neon"),
    ).toMatchObject({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
    });
  });

  it("maps legacy antigravity-orchestrator to available native orchestrator slug", () => {
    expect(
      resolveAntigravityNativeModelId("antigravity-orchestrator", [
        "gemini-4-neon",
        "gemini-pro-orchestrator-high",
        "gemini-pro-orchestrator",
      ]),
    ).toBe("gemini-pro-orchestrator");

    expect(
      resolveAntigravityNativeModelId("antigravity-orchestrator", [
        "gemini-4-neon",
        "gemini-pro-orchestrator-neon",
        "gemini-pro-orchestrator-high",
      ]),
    ).toBe("gemini-pro-orchestrator-high");

    expect(
      resolveAntigravityNativeModelId("antigravity-orchestrator", [
        "gemini-4-neon",
        "gemini-pro-orchestrator-neon",
      ]),
    ).toBe("gemini-pro-orchestrator-neon");

    expect(
      resolveAntigravityNativeModelId("gemini-4-neon", [
        "gemini-4-neon",
        "gemini-pro-orchestrator",
      ]),
    ).toBe("gemini-4-neon");
  });
});

describe("antigravityExecutionModeForPolicy", () => {
  it("maps Omnyo prompt and permission policies onto Antigravity ACP modes", () => {
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "accept-edits",
        promptMode: "plan",
      }),
    ).toBe("plan");
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "full",
      }),
    ).toBe("default");
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "auto",
      }),
    ).toBe("auto");
    expect(
      antigravityExecutionModeForPolicy({
        permissionMode: "accept-edits",
      }),
    ).toBe("accept-edits");
  });
});
