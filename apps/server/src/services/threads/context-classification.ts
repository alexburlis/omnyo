import {
  BUILTIN_PLUGINS,
  OFFICIAL_PLUGINS,
} from "../plugins/builtin-registry.js";

export type PluginContextClassification =
  | "conditional-procedure"
  | "user-content"
  | "thread-state-notice"
  | "no-agent-context"
  | "legacy-plugin";

export interface ConsolidatedRuleMapping {
  source: string;
  rule: string;
  destination:
    | "compact-opening"
    | "lookup"
    | "native-deferred-tool"
    | "runtime-enforcement"
    | "user-content-verbatim"
    | "thread-state-verbatim";
  target: string;
}

const BUNDLED_PLUGIN_CLASSIFICATIONS = new Map<
  string,
  Exclude<PluginContextClassification, "legacy-plugin">
>([
  ["custom-instructions", "user-content"],
  ["environment-temporary-copy", "thread-state-notice"],
  ["memory", "thread-state-notice"],
  ["workdesk", "thread-state-notice"],
  ["smart-queues", "thread-state-notice"],
  ["decisions", "thread-state-notice"],
  ["account-pool", "conditional-procedure"],
  ["agent-annotations", "conditional-procedure"],
  ["ask-user-question", "conditional-procedure"],
  ["automations", "conditional-procedure"],
  ["browser-automation", "conditional-procedure"],
  ["canvas", "conditional-procedure"],
  ["chat-topics", "conditional-procedure"],
  ["concurrency-limit", "conditional-procedure"],
  ["connect", "conditional-procedure"],
  ["glance", "conditional-procedure"],
  ["inline-ui", "conditional-procedure"],
  ["inline-vis", "conditional-procedure"],
  ["leftover-processes", "conditional-procedure"],
  ["omnyo--chat-importer", "conditional-procedure"],
  ["omnyo--composer-predictions", "conditional-procedure"],
  ["omnyo--prompt-library", "conditional-procedure"],
  ["omnyo--provider-acp-next", "conditional-procedure"],
  ["omnyo--report-bug", "conditional-procedure"],
  ["omnyo--runshelf", "conditional-procedure"],
  ["omnyo--storage-retention", "conditional-procedure"],
  ["omnyo--wait-sources", "conditional-procedure"],
  ["omnyo-account", "conditional-procedure"],
  ["omnyo-guide", "conditional-procedure"],
  ["project-actions", "conditional-procedure"],
  ["provider-claude-code", "conditional-procedure"],
  ["provider-codex", "conditional-procedure"],
  ["provider-pi", "conditional-procedure"],
  ["provider-retry", "conditional-procedure"],
  ["pursue", "conditional-procedure"],
  ["secrets", "conditional-procedure"],
  ["self-improvement", "conditional-procedure"],
  ["sentry", "conditional-procedure"],
  ["skill-discovery", "conditional-procedure"],
  ["state-machines", "conditional-procedure"],
  ["stats", "conditional-procedure"],
  ["tasks", "conditional-procedure"],
  ["team-chat", "conditional-procedure"],
  ["tidy", "conditional-procedure"],
  ["workflows", "conditional-procedure"],
  ["workspace-github", "conditional-procedure"],
  ["branch-tree", "no-agent-context"],
  ["chat-groups", "no-agent-context"],
  ["chime-local", "no-agent-context"],
  ["drafts", "no-agent-context"],
  ["environment-git-worktree", "no-agent-context"],
  ["environment-modal-sandbox", "no-agent-context"],
  ["environment-personal-workspace", "no-agent-context"],
  ["environment-project-checkout", "no-agent-context"],
  ["keep-awake", "no-agent-context"],
  ["local-voice", "no-agent-context"],
  ["monaco-editor", "no-agent-context"],
  ["omnyo--account-usage", "no-agent-context"],
  ["omnyo--git", "no-agent-context"],
  ["omnyo--linear-bot", "no-agent-context"],
  ["omnyo--provider-usage", "no-agent-context"],
  ["omnyo--slack-bot", "no-agent-context"],
  ["pdf-preview", "no-agent-context"],
  ["plugin-api-docs", "no-agent-context"],
  ["push-notifications", "no-agent-context"],
  ["scheduled-send", "no-agent-context"],
  ["side-chat", "no-agent-context"],
  ["simple-notes", "no-agent-context"],
  ["theme-preview", "no-agent-context"],
  ["voice-mode", "no-agent-context"],
]);

const ALL_BUNDLED_PLUGIN_IDS = new Set([
  ...BUILTIN_PLUGINS.map((plugin) => plugin.pluginId),
  ...OFFICIAL_PLUGINS.map((plugin) => plugin.pluginId),
]);

export function classifyPluginId(
  pluginId: string,
): PluginContextClassification {
  const known = BUNDLED_PLUGIN_CLASSIFICATIONS.get(pluginId);

  if (known !== undefined) {
    return known;
  }

  return ALL_BUNDLED_PLUGIN_IDS.has(pluginId)
    ? "conditional-procedure"
    : "legacy-plugin";
}

export function isBundledPluginId(pluginId: string): boolean {
  return ALL_BUNDLED_PLUGIN_IDS.has(pluginId);
}

export function assertAllBundledPluginsClassified(): void {
  const missing: string[] = [];

  for (const pluginId of [...ALL_BUNDLED_PLUGIN_IDS].sort()) {
    if (!BUNDLED_PLUGIN_CLASSIFICATIONS.has(pluginId)) {
      missing.push(pluginId);
    }
  }

  if (missing.length > 0) {
    throw new Error(`Unclassified bundled plugin IDs: ${missing.join(", ")}`);
  }
}

export const CONSOLIDATED_RULE_MAP: readonly ConsolidatedRuleMapping[] = [
  {
    source: "core",
    rule: "Requested outcome, goals, experiments vs comparison, verify before closing",
    destination: "compact-opening",
    target: "paragraph-1",
  },
  {
    source: "core",
    rule: "AskUserQuestion optional vs required, skip semantics, delegable flag, child parent routing",
    destination: "compact-opening",
    target: "paragraph-2+child-routing",
  },
  {
    source: "core",
    rule: "omnyo question list/withdraw/command JSON syntax",
    destination: "native-deferred-tool",
    target: "AskUserQuestion",
  },
  {
    source: "core",
    rule: "Waits, callbacks, live producer, durable return route, no replay",
    destination: "compact-opening",
    target: "paragraph-3",
  },
  {
    source: "core",
    rule: "Detailed omnyo terminal/wait/callback CLI syntax and yieldUntil usage",
    destination: "lookup",
    target: "procedure:core-waits-callbacks",
  },
  {
    source: "core",
    rule: "update_environment_directory stop-turn after move",
    destination: "native-deferred-tool",
    target: "update_environment_directory",
  },
  {
    source: "core",
    rule: "Restricted shared workspace early return",
    destination: "runtime-enforcement",
    target: "thread-runtime-config:shared-early-return",
  },
  {
    source: "chat-topics",
    rule: "First-turn naming trigger",
    destination: "compact-opening",
    target: "trigger:chat_topics_set_name",
  },
  {
    source: "chat-topics",
    rule: "Detailed naming rules and tool schema",
    destination: "native-deferred-tool",
    target: "chat_topics_set_name",
  },
  {
    source: "omnyo--storage-retention",
    rule: "Managed scratch trigger for disposable intermediates",
    destination: "compact-opening",
    target: "trigger:ManagedScratch",
  },
  {
    source: "omnyo--storage-retention",
    rule: "ManagedScratch contract and release rules",
    destination: "native-deferred-tool",
    target: "ManagedScratch",
  },
  {
    source: "connect",
    rule: "Managed preview registration and loopback link guidance",
    destination: "compact-opening",
    target: "paragraph-3",
  },
  {
    source: "connect",
    rule: "Detailed preview commands and port shares",
    destination: "lookup",
    target: "skill:share-server-links",
  },
  {
    source: "canvas",
    rule: "Use Canvas for interactive dashboards",
    destination: "compact-opening",
    target: "trigger:canvas",
  },
  {
    source: "canvas",
    rule: "Canvas commands and composition details",
    destination: "lookup",
    target: "procedure:plugin:canvas",
  },
  {
    source: "inline-ui",
    rule: "Validate inline-ui directives",
    destination: "compact-opening",
    target: "trigger:inline-validators",
  },
  {
    source: "inline-ui",
    rule: "Directive field reference",
    destination: "lookup",
    target: "skill:inline-ui",
  },
  {
    source: "inline-vis",
    rule: "Validate inline-vis fences and directives",
    destination: "compact-opening",
    target: "trigger:inline-validators",
  },
  {
    source: "inline-vis",
    rule: "omnyo-ui and HTML inline-vis format rules",
    destination: "lookup",
    target: "skill:inline-vis",
  },
  {
    source: "browser-automation",
    rule: "Copy returned previewDirective standalone",
    destination: "compact-opening",
    target: "trigger:preview-directives",
  },
  {
    source: "workflows",
    rule: "Copy returned workflow previewDirective standalone",
    destination: "compact-opening",
    target: "trigger:preview-directives",
  },
  {
    source: "tidy",
    rule: "Check remaining obligations before finishing",
    destination: "compact-opening",
    target: "paragraph-5",
  },
  {
    source: "tidy",
    rule: "Full readiness assessment rubric",
    destination: "lookup",
    target: "procedure:plugin:tidy",
  },
  {
    source: "glance",
    rule: "Update Glance card before final answer",
    destination: "compact-opening",
    target: "trigger:glance_set",
  },
  {
    source: "glance",
    rule: "Glance card schema and rules",
    destination: "native-deferred-tool",
    target: "glance_set",
  },
  {
    source: "omnyo--composer-predictions",
    rule: "Submit report_chat_outcome with required reply suggestions",
    destination: "compact-opening",
    target: "trigger:report_chat_outcome",
  },
  {
    source: "omnyo--composer-predictions",
    rule: "Outcome report rules and field guidance",
    destination: "native-deferred-tool",
    target: "report_chat_outcome",
  },
  {
    source: "omnyo-guide",
    rule: "Detailed CLI, thread mentions, batching, and media transcription rules",
    destination: "lookup",
    target: "procedure:plugin:omnyo-guide",
  },
  {
    source: "custom-instructions",
    rule: "User custom instructions verbatim outside product budget",
    destination: "user-content-verbatim",
    target: "custom-instructions",
  },
  {
    source: "environment-temporary-copy",
    rule: "Active temporary-copy thread state notice",
    destination: "thread-state-verbatim",
    target: "environment-temporary-copy",
  },
];
