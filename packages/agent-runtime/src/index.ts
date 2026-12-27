export { CompetingTurnError, createAgentRuntime } from "./runtime.js";

export {
  bridgeLaunchProcessKey,
  canPoolBridgeLaunchOnHost,
  hostBridgePoolKey,
} from "./bridge-launch-process-key.js";

export {
  HostProviderBridgePool,
  type HostProviderBridgePoolOptions,
} from "./runtime-provider-process.js";

export type {
  AgentRuntime,
  AgentRuntimeBridgeLaunch,
  AgentRuntimeOptions,
  AgentRuntimeProcessExitInfo,
  AgentRuntimeProviderSession,
  AgentRuntimeSkillRoot,
  ReapedIdleProviderSession,
} from "./types.js";

export type { RuntimeOpenBackgroundWork } from "./runtime-background-work-state.js";

export {
  compactToolOutputForContext,
  DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES,
  DEFAULT_TOOL_OUTPUT_HEAD_LINES,
  DEFAULT_TOOL_OUTPUT_MAX_COMPACTED_BYTES,
  DEFAULT_TOOL_OUTPUT_MAX_LINE_BYTES,
  DEFAULT_TOOL_OUTPUT_TAIL_LINES,
  type ToolOutputCompactedResult,
  type ToolOutputCompactionOptions,
  type ToolOutputCompactionResult,
  type ToolOutputPassthroughResult,
  type ToolOutputReference,
} from "./tool-output-compaction.js";
