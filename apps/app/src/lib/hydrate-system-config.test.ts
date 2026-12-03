import { describe, expect, it } from "vitest";
import { applyAppKeybindingOverrides } from "@omnyo/domain";
import { DEFAULT_APP_KEYBINDINGS } from "@omnyo/domain/default-app-keybindings";
import type { SystemConfigResponse } from "@omnyo/server-contract";
import { hydrateSystemConfigKeybindings } from "./hydrate-system-config";

function minimalSystemConfig(
  overrides: Partial<SystemConfigResponse> = {},
): SystemConfigResponse {
  return {
    commandDefaultsByProvider: {},
    generalSettings: {
      defaultThreadMachineId: null,
      showKeyboardHints: true,
    } as SystemConfigResponse["generalSettings"],
    serverAccess: {
      providers: [],
      defaultProviderId: "",
      effectiveUrl: null,
      urlSource: null,
    },
    keybindings: [],
    defaultKeybindings: [],
    keybindingOverrides: [],
    experiments: {
      autoCompactBeforeCacheExpiry: false,
      performanceDiagnostics: false,
      serverMove: false,
    },
    performanceDiagnosticsAvailable: false,
    appearance: {
      themeId: "default",
      customCss: null,
      faviconColor: "default",
      resolvedCodeTheme: {
        dark: "github-dark",
        light: "github-light",
        files: {},
      },
    },
    customThemes: [],
    pluginThemes: [],
    featureFlags: {
      placeholder: false,
      timelineWindowEventBudget: 1000,
    },
    hostDaemonPort: 38887,
    localHelperPorts: [38887],
    serverUrl: "http://127.0.0.1:38886",
    primaryHostId: null,
    primaryHostPlatform: null,
    voiceTranscriptionEnabled: false,
    dataDir: "/tmp/omnyo",
    appVersion: "1.0.232",
    diagnostics: { release: "1.0.232" },
    ...overrides,
  };
}

describe("hydrateSystemConfigKeybindings", () => {
  it("hydrates default and overridden keybindings when compact boot omits them", () => {
    const result = hydrateSystemConfigKeybindings(
      minimalSystemConfig({
        keybindingOverrides: [
          {
            command: "palette.open",
            shortcut: {
              key: "k",
              mod: true,
              meta: false,
              control: false,
              alt: false,
              shift: true,
            },
          },
        ],
      }),
    );

    expect(result.defaultKeybindings).toEqual(DEFAULT_APP_KEYBINDINGS);

    const palette = result.keybindings.find(
      (entry) => entry.command === "palette.open",
    );

    expect(palette?.shortcut?.key).toBe("k");
  });

  it("preserves server-supplied keybindings when non-empty", () => {
    const customDefaults = DEFAULT_APP_KEYBINDINGS.slice(0, 1);

    const config = minimalSystemConfig({
      defaultKeybindings: customDefaults,
      keybindings: applyAppKeybindingOverrides(customDefaults, []),
    });

    expect(hydrateSystemConfigKeybindings(config)).toBe(config);
  });
});
