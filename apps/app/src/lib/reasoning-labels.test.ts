import { describe, expect, it } from "vitest";
import {
  reasoningLadderLabels,
  reasoningLevelLabel,
  shortReasoningLevelLabel,
} from "./reasoning-labels";
import { getProviderIconTintStyle } from "./provider-icon";

describe("declared provider labels", () => {
  const declared = {
    reasoningLevels: [
      { id: "low", label: "Quick" },
      { id: "high", label: "Deep", description: "Slow but thorough." },
    ],
    strings: {
      signInHint: "x",
      expiredHint: "y",
      installUrl: "https://example.test",
      iconTint: { light: "#111827", dark: "#F5F5F5" },
    },
  };

  it("labels a reasoning level from the declaration, else the fallback table", () => {
    expect(reasoningLevelLabel("low", declared)).toBe("Quick");
    expect(reasoningLevelLabel("high", declared)).toBe("Deep");
    expect(reasoningLevelLabel("xhigh", declared)).toBe("xHigh");
    expect(reasoningLevelLabel("xhigh", undefined)).toBe("xHigh");
  });

  it("labels a provider-specific level from the model's own name, else a readable form of its id", () => {
    expect(
      reasoningLevelLabel("think-hard", declared, { label: "Think Harder" }),
    ).toBe("Think Harder");
    expect(reasoningLevelLabel("low", declared, { label: "Lite" })).toBe(
      "Lite",
    );
    expect(reasoningLevelLabel("think_hard", declared)).toBe("Think Hard");
    expect(reasoningLevelLabel("minimal", undefined)).toBe("Minimal");
  });

  it("paints the declared icon tint per theme and refuses non-colour values", () => {
    expect(getProviderIconTintStyle(declared)).toEqual({
      color: "light-dark(#111827, #F5F5F5)",
    });
    expect(getProviderIconTintStyle({ strings: undefined })).toBeUndefined();
    expect(
      getProviderIconTintStyle({
        strings: {
          ...declared.strings,
          iconTint: { light: "url(evil)", dark: "#fff" },
        },
      }),
    ).toBeUndefined();
  });
});

describe("reasoningLadderLabels", () => {
  const ladder = (labels: Record<string, string>) =>
    Object.entries(labels).map(([reasoningEffort, label]) => ({
      reasoningEffort,
      label,
    }));

  it("drops a prefix every level shares, using Omnyo's own name where the rest is a standard level", () => {
    expect(
      reasoningLadderLabels(
        ladder({
          off: "Thinking: off",
          minimal: "Thinking: minimal",
          low: "Thinking: low",
          xhigh: "Thinking: xhigh",
          max: "Thinking: max",
        }),
        undefined,
      ),
    ).toEqual(["Off", "Minimal", "Low", "xHigh", "Max"]);
  });

  it("keeps the provider's names when the levels do not all share the prefix", () => {
    const mixed = ladder({ off: "Thinking: off", smart: "Smart" });
    expect(reasoningLadderLabels(mixed, undefined)).toEqual([
      "Thinking: off",
      "Smart",
    ]);
    expect(
      reasoningLadderLabels(ladder({ think: "Mode: think" }), undefined),
    ).toEqual(["Mode: think"]);
  });

  it("keeps the provider's names when dropping the prefix would leave two levels with the same name or one with none", () => {
    expect(
      reasoningLadderLabels(
        ladder({ a: "Depth: deep", b: "Depth: Deep" }),
        undefined,
      ),
    ).toEqual(["Depth: deep", "Depth: Deep"]);
    expect(
      reasoningLadderLabels(
        ladder({ a: "Depth: ", b: "Depth: deep" }),
        undefined,
      ),
    ).toEqual(["Depth: ", "Depth: deep"]);
  });
});

describe("shortReasoningLevelLabel", () => {
  it("maps standard reasoning labels and aliases to compact codes", () => {
    expect(shortReasoningLevelLabel("none", "None")).toBe("Off");
    expect(shortReasoningLevelLabel("off", "Off")).toBe("Off");
    expect(shortReasoningLevelLabel("low", "Low")).toBe("L");
    expect(shortReasoningLevelLabel("medium", "Medium")).toBe("M");
    expect(shortReasoningLevelLabel("medium", "Med")).toBe("M");
    expect(shortReasoningLevelLabel("high", "High")).toBe("H");
    expect(shortReasoningLevelLabel("xhigh", "xHigh")).toBe("xH");
    expect(shortReasoningLevelLabel("xhigh", "Extra High")).toBe("xH");
    expect(shortReasoningLevelLabel("max", "Max")).toBe("Max");
    expect(shortReasoningLevelLabel("max", "Maximum")).toBe("Max");
    expect(shortReasoningLevelLabel("ultra", "Ultra")).toBe("Ult");
    expect(shortReasoningLevelLabel("ultracode", "Ultracode")).toBe("UC");
    expect(shortReasoningLevelLabel("minimal", "Minimal")).toBe("Min");
    expect(shortReasoningLevelLabel("high", "   ")).toBe("H");
  });

  it("shortens custom provider labels from the displayed label instead of the underlying level", () => {
    expect(shortReasoningLevelLabel("low", "S")).toBe("S");
    expect(shortReasoningLevelLabel("medium", "Pro")).toBe("Pro");
    expect(shortReasoningLevelLabel("low", "Quick")).toBe("Qui");
    expect(shortReasoningLevelLabel("high", "Deep")).toBe("Dee");
    expect(shortReasoningLevelLabel("high", "Think Harder")).toBe("Thi");
  });
});
