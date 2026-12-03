import { applyAppKeybindingOverrides } from "@omnyo/domain";
import { DEFAULT_APP_KEYBINDINGS } from "@omnyo/domain/default-app-keybindings";
import type { SystemConfigResponse } from "@omnyo/server-contract";

export function hydrateSystemConfigKeybindings(
  config: SystemConfigResponse,
): SystemConfigResponse {
  if (
    !Array.isArray(config.defaultKeybindings) ||
    config.defaultKeybindings.length > 0
  ) {
    return config;
  }

  return {
    ...config,
    defaultKeybindings: DEFAULT_APP_KEYBINDINGS,
    keybindings: applyAppKeybindingOverrides(
      DEFAULT_APP_KEYBINDINGS,
      config.keybindingOverrides ?? [],
    ),
  };
}
