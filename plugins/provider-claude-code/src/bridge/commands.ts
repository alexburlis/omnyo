import {
  dynamicToolSchema,
  experimental_STANDARD_BRIDGE_COMMAND_PARAMS,
  experimental_createStandardBridgeCommandSchema,
  instructionModeValues,
  permissionEscalationValues,
  reasoningLevelSchema,
  runtimePermissionScopeValues,
  threadStopParamsSchema as canonicalThreadStopParamsSchema,
  providerMaintenanceParamsSchema,
  type BridgeCommandDiscriminatedUnion,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import { claudePermissionModeSchema } from "../interactive-contract.js";

const bridgeInstructionModeSchema = z.enum(instructionModeValues);

const bridgePermissionEscalationSchema = z
  .enum(permissionEscalationValues)
  .nullable();

const bridgePermissionScopeSchema = z.enum(runtimePermissionScopeValues);

const bridgeAdditionalWorkspaceWriteRootsSchema = z
  .array(z.string())
  .optional();

const bridgeClaudeLocalPluginSchema = z.object({
  type: z.literal("local"),
  path: z.string(),
});

const bridgeClaudePluginsSchema = z
  .array(bridgeClaudeLocalPluginSchema)
  .optional();

export const claudeThreadStartParamsSchema = z.object({
  threadId: z.string(),
  cwd: z.string(),
  baseInstructions: z.string(),
  additionalWorkspaceWriteRoots: bridgeAdditionalWorkspaceWriteRootsSchema,
  plugins: bridgeClaudePluginsSchema,
  permissionMode: claudePermissionModeSchema,
  approvedPlanPermissionMode: claudePermissionModeSchema,
  permissionScope: bridgePermissionScopeSchema,
  permissionEscalation: bridgePermissionEscalationSchema,
  config: z.record(z.string(), z.unknown()).optional(),
  model: z.string().optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  serviceTier: z.enum(["default", "fast"]),
  workflowsEnabled: z.boolean(),
  chromeEnabled: z.boolean(),
  disable1MContext: z.boolean(),
  allowModelFallback: z.boolean().default(false),
  sandboxEnabled: z.boolean(),
  codeModeEnabled: z.boolean().default(false),
  fullAccessApprovalsEnabled: z.boolean(),
  memoryEnabled: z.boolean().optional(),
  providerSubagentsEnabled: z.boolean().optional(),
  instructionMode: bridgeInstructionModeSchema,
  dynamicTools: z.array(dynamicToolSchema).optional(),
  catalogRevision: z.string().min(1).optional(),
});

export const claudeThreadResumeParamsSchema =
  claudeThreadStartParamsSchema.extend({
    providerThreadId: z.string().nullable(),
    baseInstructions: z.string().optional(),
  });

export const claudeThreadForkParamsSchema =
  claudeThreadStartParamsSchema.extend({
    sourceProviderThreadId: z.string(),
    sourceProviderCheckpointId: z.string().min(1).optional(),
    baseInstructions: z.string().optional(),
  });

export const claudeTurnStartParamsSchema = z.object({
  threadId: z.string(),
  providerThreadId: z.string().nullable(),
  input: z.array(z.unknown()),
  model: z.string().optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  serviceTier: z.enum(["default", "fast"]).optional(),
  workflowsEnabled: z.boolean().optional(),
  chromeEnabled: z.boolean().optional(),
  disable1MContext: z.boolean().optional(),
  allowModelFallback: z.boolean().default(false),
  sandboxEnabled: z.boolean().optional(),
  fullAccessApprovalsEnabled: z.boolean().optional(),
  memoryEnabled: z.boolean().optional(),
  providerSubagentsEnabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  permissionMode: claudePermissionModeSchema,
  permissionScope: bridgePermissionScopeSchema,
  additionalWorkspaceWriteRoots: z.array(z.string()),
  permissionEscalation: bridgePermissionEscalationSchema,
  claudeCodePermissionMode: z.literal("plan").optional(),
  catalogRevision: z.string().min(1).optional(),
});

export const claudeTurnSteerParamsSchema = claudeTurnStartParamsSchema
  .omit({ config: true })
  .extend({ expectedTurnId: z.string() });

const CLAUDE_CODE_COMMAND_METHODS = [
  "initialize",
  "model/list",
  "provider/health",
  "provider/usage",
  "provider/installation/status",
  "provider/installation/run",
  "thread/start",
  "thread/resume",
  "thread/fork",
  "thread/speed/set",
  "turn/start",
  "turn/steer",
  "thread/stop",
  "thread/discard",
  "skills/configure",
] as const;

const providerUsageParamsWithEnvSchema = providerMaintenanceParamsSchema.extend(
  {
    envVars: z.record(z.string(), z.string()).optional(),
  },
);

export type ClaudeCodeCommand = {
  [M in (typeof CLAUDE_CODE_COMMAND_METHODS)[number]]: {
    method: M;
    params: M extends "provider/usage"
      ? z.infer<typeof providerUsageParamsWithEnvSchema>
      : z.infer<(typeof experimental_STANDARD_BRIDGE_COMMAND_PARAMS)[M]>;
  };
}[(typeof CLAUDE_CODE_COMMAND_METHODS)[number]];

export const claudeCodeCommandSchema =
  experimental_createStandardBridgeCommandSchema(CLAUDE_CODE_COMMAND_METHODS, {
    "provider/usage": providerUsageParamsWithEnvSchema,
  }) as BridgeCommandDiscriminatedUnion<ClaudeCodeCommand>;

export type ClaudeCodeJsonRpcRequest = ClaudeCodeCommand & {
  id: string | number;
};

export type ThreadStartParams = z.infer<typeof claudeThreadStartParamsSchema>;

export type ThreadResumeParams = z.infer<typeof claudeThreadResumeParamsSchema>;

export type ThreadForkParams = z.infer<typeof claudeThreadForkParamsSchema>;

export type TurnStartParams = z.infer<typeof claudeTurnStartParamsSchema>;

export type TurnSteerParams = z.infer<typeof claudeTurnSteerParamsSchema>;

export type ThreadStopParams = z.infer<typeof canonicalThreadStopParamsSchema>;
