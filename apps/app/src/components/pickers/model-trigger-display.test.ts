import { describe, expect, it } from "vitest";
import { resolveModelTriggerDisplay } from "./model-trigger-display";

describe("resolveModelTriggerDisplay", () => {
  it("extracts variant model and orchestrator flag for Orchestrator (Variant)", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-pro-orchestrator-neon",
        modelLabel: "Orchestrator (Neon)",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Neon",
      shortModel: null,
      longTag: null,
      isOrchestrator: true,
      shortReasoning: "H",
    });
  });

  it("extracts underlying model and shortens Gemini Pro for Gemini Pro Orchestrator", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-pro-orchestrator",
        modelLabel: "Gemini Pro Orchestrator",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: "Medium",
      }),
    ).toEqual({
      longModel: "Gemini Pro",
      shortModel: "Pro",
      longTag: null,
      isOrchestrator: true,
      shortReasoning: "M",
    });
  });

  it("drops separate model label for bare Orchestrator", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "antigravity-orchestrator",
        modelLabel: "Orchestrator",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "xhigh",
        reasoningLabel: "xHigh",
      }),
    ).toEqual({
      longModel: null,
      shortModel: null,
      longTag: null,
      isOrchestrator: true,
      shortReasoning: "xH",
    });
  });

  it("flags custom-named orchestrator model ids without stripping custom names", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-pro-orchestrator-neon",
        modelLabel: "Custom Agent (Preview)",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Custom Agent",
      shortModel: null,
      longTag: "Preview",
      isOrchestrator: true,
      shortReasoning: "H",
    });
  });

  it("shortens redundant Gemini and Claude prefixes when letters remain, while keeping bare numbers", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-4-neon",
        modelLabel: "Gemini 4 Neon",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Gemini 4 Neon",
      shortModel: "4 Neon",
      longTag: null,
      isOrchestrator: false,
      shortReasoning: "H",
    });

    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-3.8-flash",
        modelLabel: "Gemini 3.8 Flash",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: "Medium",
      }).shortModel,
    ).toBe("3.8 Flash");

    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-2.5-pro",
        modelLabel: "Gemini 2.5 Pro",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: "Medium",
      }).shortModel,
    ).toBe("2.5 Pro");

    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-3",
        modelLabel: "Gemini 3",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: "Medium",
      }).shortModel,
    ).toBeNull();

    expect(
      resolveModelTriggerDisplay({
        modelValue: "claude-opus-4-6",
        modelLabel: "Claude Opus 4.6",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Claude Opus 4.6",
      shortModel: "Opus 4.6",
      longTag: null,
      isOrchestrator: false,
      shortReasoning: "H",
    });
  });

  it("handles Auto (Gemini 3) and parenthetical qualifier tags", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "auto-gemini-3",
        modelLabel: "Auto (Gemini 3)",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Auto",
      shortModel: "Auto 3",
      longTag: "Gemini 3",
      isOrchestrator: false,
      shortReasoning: "H",
    });

    expect(
      resolveModelTriggerDisplay({
        modelValue: "claude-opus-4-7[1m]",
        modelLabel: "Opus 4.7 (1M)",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "ultracode",
        reasoningLabel: "Ultracode",
      }),
    ).toEqual({
      longModel: "Opus 4.7",
      shortModel: null,
      longTag: "1M",
      isOrchestrator: false,
      shortReasoning: "UC",
    });
  });

  it("suppresses orchestrator badge and model shortening for status strings and streamer placeholders", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "",
        modelLabel: "Select model",
        hasSelectedModel: false,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: null,
      }),
    ).toEqual({
      longModel: "Select model",
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning: null,
    });

    expect(
      resolveModelTriggerDisplay({
        modelValue: "",
        modelLabel: "Failed to load models",
        hasSelectedModel: false,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: null,
      }),
    ).toEqual({
      longModel: "Failed to load models",
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning: null,
    });

    expect(
      resolveModelTriggerDisplay({
        modelValue: "gemini-pro-orchestrator-neon",
        modelLabel: "Selected model",
        hasSelectedModel: true,
        isStreamerPlaceholder: true,
        reasoningValue: "high",
        reasoningLabel: "High",
      }),
    ).toEqual({
      longModel: "Selected model",
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning: "H",
    });
  });

  it("supports custom reasoning labels and null reasoning labels", () => {
    expect(
      resolveModelTriggerDisplay({
        modelValue: "gpt-5.6-sol",
        modelLabel: "5.6-Sol",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "low",
        reasoningLabel: "Quick",
      }),
    ).toEqual({
      longModel: "5.6-Sol",
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning: "Qui",
    });

    expect(
      resolveModelTriggerDisplay({
        modelValue: "gpt-5.6-sol",
        modelLabel: "5.6-Sol",
        hasSelectedModel: true,
        isStreamerPlaceholder: false,
        reasoningValue: "medium",
        reasoningLabel: null,
      }),
    ).toEqual({
      longModel: "5.6-Sol",
      shortModel: null,
      longTag: null,
      isOrchestrator: false,
      shortReasoning: null,
    });
  });
});
