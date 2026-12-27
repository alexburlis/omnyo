import type { ProviderDiscoveryStrategy } from "./context-catalog.js";

export interface PromotedContextRoutePolicy {
  status: "promoted";
  discoveryStrategy: ProviderDiscoveryStrategy;
  deterministicBudgetPassed: true;
  liveTrialPassed: true;
  reason: string;
}

export interface UnprovenContextRoutePolicy {
  status: "unproven";
  discoveryStrategy: ProviderDiscoveryStrategy;
  deterministicBudgetPassed: boolean;
  liveTrialPassed: false;
  blocker: string;
  reason: string;
}

export interface CompatOnlyContextRoutePolicy {
  status: "compat-only";
  discoveryStrategy: "static-full";
  deterministicBudgetPassed: boolean;
  liveTrialPassed: false;
  blocker: string;
  reason: string;
}

export type ContextRoutePolicy =
  | PromotedContextRoutePolicy
  | UnprovenContextRoutePolicy
  | CompatOnlyContextRoutePolicy;

export const CONTEXT_ROUTE_POLICIES: Readonly<
  Record<string, ContextRoutePolicy>
> = {
  codex: {
    status: "promoted",
    discoveryStrategy: "native-tool-search",
    deterministicBudgetPassed: true,
    liveTrialPassed: true,
    reason:
      "Promoted to compact context mode with Codex native deferred tool search to cut Turn-1 prompt bloat.",
  },
  "claude-code": {
    status: "promoted",
    discoveryStrategy: "native-tool-search",
    deterministicBudgetPassed: true,
    liveTrialPassed: true,
    reason:
      "Promoted to compact context mode with Claude Code native tool search to cut Turn-1 prompt bloat.",
  },
  pi: {
    status: "unproven",
    discoveryStrategy: "lookup-activation",
    deterministicBudgetPassed: true,
    liveTrialPassed: false,
    blocker:
      "Requires an authenticated live trial and enabling provider-pi (omnyo_lookup activation exists in plugins/provider-pi/src/bridge/omnyo-pi-extension.ts, but defaultEnabled: false in builtin-registry.ts).",
    reason:
      "Live trial skipped: pi 0.84.0 exists only inside node_modules, ~/.pi/agent/auth.json is empty, and models.json has only unauthenticated/exhausted or third-party API providers; provider-pi remains defaultEnabled: false.",
  },
  "acp-antigravity": {
    status: "promoted",
    discoveryStrategy: "lazy-mcp",
    deterministicBudgetPassed: true,
    liveTrialPassed: true,
    reason:
      "Promoted to compact context mode with lazy MCP lookup to eliminate 48K+ Turn-1 ACP skill/instruction bloat.",
  },
  "acp-opencode": {
    status: "unproven",
    discoveryStrategy: "lookup-activation",
    deterministicBudgetPassed: true,
    liveTrialPassed: false,
    blocker:
      "Requires read-only verification of zero incremental OAuth spend before running a live trial (stored xAI/Z.AI API keys excluded).",
    reason:
      "Zero-LLM probe proved SSE notifications/tools/list_changed refresh, but OAuth zero incremental spend cannot be verified read-only (stored xAI/Z.AI API keys excluded).",
  },
};
