import {
  dynamicToolSchema,
  initializeParamsSchema,
  instructionModeValues,
  permissionEscalationValues,
  reasoningLevelSchema,
  runtimePermissionScopeValues,
  threadDiscardParamsSchema as canonicalThreadDiscardParamsSchema,
  threadForkParamsSchema as canonicalThreadForkParamsSchema,
  threadResumeParamsSchema as canonicalThreadResumeParamsSchema,
  threadStartParamsSchema as canonicalThreadStartParamsSchema,
  threadStopParamsSchema as canonicalThreadStopParamsSchema,
  turnStartParamsSchema as canonicalTurnStartParamsSchema,
  turnSteerParamsSchema as canonicalTurnSteerParamsSchema,
  skillsConfigureParamsSchema,
  threadSpeedSetParamsSchema,
  modelListParamsSchema,
  experimental_createBridgeCommandDecoder as createBridgeCommandDecoder,
  providerMaintenanceParamsSchema,
  providerInstallationRunParamsSchema,
  providerInstallationStatusParamsSchema,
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
  fullAccessApprovalsEnabled: z.boolean(),
  memoryEnabled: z.boolean().optional(),
  providerSubagentsEnabled: z.boolean().optional(),
  instructionMode: bridgeInstructionModeSchema,
  dynamicTools: z.array(dynamicToolSchema).optional(),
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
});

export const claudeTurnSteerParamsSchema = claudeTurnStartParamsSchema
  .omit({ config: true })
  .extend({ expectedTurnId: z.string() });

const claudeCodeCommandSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("initialize"),
    params: initializeParamsSchema,
  }),
  z.object({
    method: z.literal("model/list"),
    params: modelListParamsSchema,
  }),
  z.object({
    method: z.literal("provider/health"),
    params: providerMaintenanceParamsSchema,
  }),
  z.object({
    method: z.literal("provider/usage"),
    params: providerMaintenanceParamsSchema.extend({
      envVars: z.record(z.string(), z.string()).optional(),
    }),
  }),
  z.object({
    method: z.literal("provider/installation/status"),
    params: providerInstallationStatusParamsSchema,
  }),
  z.object({
    method: z.literal("provider/installation/run"),
    params: providerInstallationRunParamsSchema,
  }),
  z.object({
    method: z.literal("thread/start"),
    params: canonicalThreadStartParamsSchema,
  }),
  z.object({
    method: z.literal("thread/resume"),
    params: canonicalThreadResumeParamsSchema,
  }),
  z.object({
    method: z.literal("thread/fork"),
    params: canonicalThreadForkParamsSchema,
  }),
  z.object({
    method: z.literal("thread/speed/set"),
    params: threadSpeedSetParamsSchema,
  }),
  z.object({
    method: z.literal("turn/start"),
    params: canonicalTurnStartParamsSchema,
  }),
  z.object({
    method: z.literal("turn/steer"),
    params: canonicalTurnSteerParamsSchema,
  }),
  z.object({
    method: z.literal("thread/stop"),
    params: canonicalThreadStopParamsSchema,
  }),
  z.object({
    method: z.literal("thread/discard"),
    params: canonicalThreadDiscardParamsSchema,
  }),
  z.object({
    method: z.literal("skills/configure"),
    params: skillsConfigureParamsSchema,
  }),
]);

type ClaudeCodeCommand = z.infer<typeof claudeCodeCommandSchema>;

export type ClaudeCodeJsonRpcRequest = ClaudeCodeCommand & {
  jsonrpc: "2.0";
  id: string | number;
};

export type ThreadStartParams = z.infer<typeof claudeThreadStartParamsSchema>;

export type ThreadResumeParams = z.infer<typeof claudeThreadResumeParamsSchema>;

export type ThreadForkParams = z.infer<typeof claudeThreadForkParamsSchema>;

export type TurnStartParams = z.infer<typeof claudeTurnStartParamsSchema>;

export type TurnSteerParams = z.infer<typeof claudeTurnSteerParamsSchema>;

export type ThreadStopParams = z.infer<typeof canonicalThreadStopParamsSchema>;

const decodeClaudeCodeBridgeCommand = createBridgeCommandDecoder(
  claudeCodeCommandSchema,
);

type ClaudeCodeJsonRpcRequestDecodeResult =
  | { kind: "request"; request: ClaudeCodeJsonRpcRequest }
  | { kind: "not_a_request" }
  | { kind: "unknown_method"; id: string | number; method: string }
  | {
      kind: "invalid_params";
      id: string | number;
      method: string;
      issues: string;
    };

export function decodeClaudeCodeJsonRpcRequest(
  raw: unknown,
): ClaudeCodeJsonRpcRequestDecodeResult {
  const decoded = decodeClaudeCodeBridgeCommand(raw);

  switch (decoded.kind) {
    case "ignored":
      return { kind: "not_a_request" };
    case "unknown-method":
      return {
        kind: "unknown_method",
        id: decoded.id,
        method: decoded.method,
      };
    case "invalid-params":
      return {
        kind: "invalid_params",
        id: decoded.id,
        method: decoded.method,
        issues: decoded.issues,
      };
    case "request":
      return {
        kind: "request",
        request: { ...decoded.request, jsonrpc: "2.0" },
      };
  }
}
