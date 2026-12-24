import { describe, expect, it } from "vitest";
import {
  detectedOnboardingProviders,
  initialOnboardingProviderSelected,
  ONBOARDING_PROVIDERS,
  onboardingProviderChanges,
} from "./provider-selection";

describe("onboarding provider selection", () => {
  it("preselects detected CLIs and preserves existing choices on replay or failed detection", () => {
    expect(
      initialOnboardingProviderSelected({
        id: "codex",
        replay: false,
        detected: ["Codex"],
        enabled: false,
      }),
    ).toBe(true);
    expect(
      initialOnboardingProviderSelected({
        id: "codex",
        replay: false,
        detected: [],
        enabled: true,
      }),
    ).toBe(false);
    expect(
      initialOnboardingProviderSelected({
        id: "codex",
        replay: false,
        detected: undefined,
        enabled: true,
      }),
    ).toBe(true);
    expect(
      initialOnboardingProviderSelected({
        id: "codex",
        replay: true,
        detected: ["Codex"],
        enabled: false,
      }),
    ).toBe(false);
    expect(
      initialOnboardingProviderSelected({
        id: "acp",
        replay: false,
        detected: [],
        enabled: true,
      }),
    ).toBe(false);
  });
  it("offers one ACP option alongside Claude Code and Codex", () => {
    expect(ONBOARDING_PROVIDERS.map((provider) => provider.id)).toEqual([
      "acp",
      "claude-code",
      "codex",
    ]);
  });

  it("distinguishes failed detection from a completed check with no installed CLI", () => {
    expect(detectedOnboardingProviders("acp", undefined)).toBeUndefined();
    expect(detectedOnboardingProviders("acp", { providers: [] })).toEqual([]);
    expect(
      detectedOnboardingProviders("acp", {
        providers: [
          { id: "acp-opencode", displayName: "OpenCode", installed: true },
          { id: "acp-cursor", displayName: "Cursor", installed: false },
          { id: "codex", displayName: "Codex", installed: true },
        ],
      }),
    ).toEqual(["OpenCode"]);
  });

  it("lists an agent once when detection and health spell its name differently", () => {
    expect(
      detectedOnboardingProviders(
        "acp",
        {
          providers: [
            {
              id: "acp-antigravity",
              displayName: "Antigravity",
              installed: true,
            },
            { id: "acp-opencode", displayName: "OpenCode", installed: true },
          ],
        },
        [
          {
            providerId: "acp-opencode",
            displayName: "opencode",
            status: "ready",
          },
        ] as never,
      ),
    ).toEqual(["Antigravity", "opencode"]);
  });

  it("enables and disables omnyo--provider-acp-next when toggling ACP", () => {
    const plugins = [{ id: "omnyo--provider-acp-next", enabled: false }];

    expect(
      onboardingProviderChanges({ id: "acp", enabled: true, plugins }),
    ).toEqual([{ pluginId: "omnyo--provider-acp-next", enabled: true }]);
    expect(
      onboardingProviderChanges({
        id: "acp",
        enabled: false,
        plugins: [{ id: "omnyo--provider-acp-next", enabled: true }],
      }),
    ).toEqual([{ pluginId: "omnyo--provider-acp-next", enabled: false }]);
  });
});
