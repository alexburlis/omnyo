import { PLUGIN_ID } from "./plugin-id.js";

export const REGISTRY_ICON_AGENT_IDS: readonly string[] = [
  "agoragentic-acp",
  "amp-acp",
  "auggie",
  "autohand",
  "claude-acp",
  "cline",
  "codebuddy-code",
  "codex-acp",
  "cortex-code",
  "corust-agent",
  "crow-cli",
  "cursor",
  "deepagents",
  "devin",
  "dimcode",
  "dirac",
  "factory-droid",
  "fast-agent",
  "gemini",
  "github-copilot-cli",
  "glm-acp-agent",
  "goose",
  "grok-build",
  "harn",
  "junie",
  "kilo",
  "kimchi",
  "kimi",
  "minimax-code",
  "minion-code",
  "mistral-vibe",
  "nova",
  "opencode",
  "pi-acp",
  "poolside",
  "qoder",
  "qwen-code",
  "sigit",
  "stakpak",
  "vtcode",
];

const BUILT_IN_ICON_BY_REGISTRY_ID: Readonly<Record<string, string>> = {
  "antigravity-acp": "antigravity",
};

const registryIconAgentIds = new Set(REGISTRY_ICON_AGENT_IDS);

export function registryAgentIcon(agentId: string): string | undefined {
  const builtInIcon = BUILT_IN_ICON_BY_REGISTRY_ID[agentId];

  if (builtInIcon !== undefined) {
    return `${PLUGIN_ID}/${builtInIcon}`;
  }

  return registryIconAgentIds.has(agentId)
    ? `${PLUGIN_ID}/registry-${agentId}`
    : undefined;
}
