import { claudeGoalStateSchema } from "./src/native-goal.js";
import { registerWorkflowModelService } from "./src/workflow-model-service.js";
import { registerUsageSource } from "./src/usage-source.js";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { CLAUDE_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";

export default function plugin(api: PluginApi) {
  registerUsageSource(api);
  registerWorkflowModelService(api);
  api.settings.define({
    memoryEnabled: {
      type: "boolean",
      label: "Claude Code memory",
      description:
        "Allow Claude Code to read and write its native auto-memory for Omnyo threads.",
      default: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable provider subagents",
      description:
        "Hide Claude Code's native subagent tools so agents use Omnyo for delegation. Changes restart Claude before the next turn, preserving the conversation.",
      default: false,
    },
    workflowsDisabled: {
      type: "boolean",
      label: "Disable Workflow tool",
      description: "Hide Claude Code's native Workflow tool for Omnyo threads.",
      default: false,
    },
    disable1MContext: {
      type: "boolean",
      label: "Disable 1M context",
      description:
        "Disable the 1M-token context window for Claude Code threads. Applies on the next turn.",
      default: false,
    },
    allowModelFallback: {
      type: "boolean",
      label: "Allow model fallback",
      description:
        "Allow Claude Code to switch to another model automatically. Applies on the next turn.",
      default: false,
    },
    chromeEnabled: {
      type: "boolean",
      label: "Claude in Chrome",
      description:
        "Start Claude Code with the Claude in Chrome browser tools. Needs the Chrome extension and a claude.ai login on the host.",
      default: false,
    },
    sandboxEnabled: {
      type: "boolean",
      label: "Claude Code sandbox",
      description:
        "Run Bash commands in Claude Code's sandbox in Accept Edits and Approve for me modes. Turn off to use Claude Code's own command approvals and sandbox settings instead.",
      default: true,
    },
    codeModeEnabled: {
      type: "boolean",
      label: "Code Mode (experimental)",
      description:
        "Start new Claude Code threads in Claude Code's experimental Code Mode, where Claude writes JavaScript that makes several tool calls in one step. Needs Claude Code 2.1.323 or later, an Opus 5.5, Sonnet 5.5, Haiku 5.5 or Fable 5.2 model, and the Anthropic API. Omnyo's sandbox covers only shell commands run from that code. Claude in Chrome is unavailable in Code Mode. Existing threads keep their mode, and Code Mode threads stay on a supported model.",
      default: false,
    },
    fullAccessApprovalsEnabled: {
      type: "boolean",
      label: "Approvals in Full Access",
      description:
        "Show Claude Code's own approval prompts in Full Access: permissions.ask rules, PreToolUse hooks that answer ask, and Claude Code's built-in safety checks. Off approves every request, so unattended threads never wait. Applies on the next turn.",
      default: false,
    },
  });

  api.providers.register({
    id: "claude-code",
    extensionKinds: { goal: { state: claudeGoalStateSchema } },
    displayName: "Claude Code",
    icon: "./icons/claude-code.svg",
    strings: {
      signInHint: "Run `claude` on the machine to sign in.",
      expiredHint: "Your Claude session expired. Run `claude`, then reload.",
      installUrl: "https://claude.com/claude-code",
      brandPrefix: "Claude ",
      planModeCopy:
        "Claude Code will plan without normal full-access execution.",
      iconTint: { light: "#D97757", dark: "#D97757" },
    },
    ...CLAUDE_NATIVE_ROOTS_DECLARATION,
    maintenance: { health: true, usage: true, installation: true },
    capabilities: {
      supportsServiceTier: true,
      supportsNativeUserQuestion: false,
      fork: "checkpoint",
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["accept-edits", "auto", "full"],
      reasoningLevels: ["low", "medium", "high", "xhigh", "ultracode", "max"],
    },
    reasoningLevels: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "xHigh" },
      {
        id: "ultracode",
        label: "Ultracode",
        description: "xHigh effort plus standing workflow orchestration.",
      },
      { id: "max", label: "Max" },
    ],
    serviceTiers: [
      { id: "default", label: "Default" },
      {
        id: "fast",
        label: "Fast",
        description:
          "Faster responses on supported Opus models at a higher cost per token.",
      },
    ],
    composerActions: ["plan", "goal"],
    completedTurnDisplay: "flat",
    env: {
      passthrough: ["OMNYO_CLAUDE_CODE_EXECUTABLE", "CLAUDE_CODE_OAUTH_TOKEN"],
    },
    models: { scope: "host" },
    deriveProviderOptions(context) {
      return {
        memoryEnabled: context.settings.memoryEnabled !== false,
        providerSubagentsEnabled: context.settings.subagentsDisabled !== true,
        workflowsEnabled: context.settings.workflowsDisabled !== true,
        chromeEnabled: context.settings.chromeEnabled === true,
        disable1MContext: context.settings.disable1MContext === true,
        allowModelFallback: context.settings.allowModelFallback === true,
        sandboxEnabled: context.settings.sandboxEnabled !== false,
        codeModeEnabled: context.settings.codeModeEnabled === true,
        fullAccessApprovalsEnabled:
          context.settings.fullAccessApprovalsEnabled === true,
        ...(context.promptMode === "plan"
          ? { claudeCodePermissionMode: "plan" }
          : {}),
      };
    },
  });
}
