import {
  jsonValueSchema,
  removeCommandMentionsFromPromptInput,
  type DynamicTool,
  type InstructionMode,
  type PromptInput,
  type ReasoningLevel,
  type ServiceTier,
  type RuntimePermissionPolicy,
  buildShellEnvOverrides,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  toClaudePermissionMode,
  type ClaudePermissionMode,
} from "./interactive-contract.js";

interface AdditionalWorkspaceWriteRootsParams {
  additionalWorkspaceWriteRoots: string[];
}

interface ClaudeLocalPluginConfig {
  type: "local";
  path: string;
}

interface ClaudeSkillConfigParams {
  plugins: ClaudeLocalPluginConfig[];
}

export interface ClaudeCodeSkillRoot {
  id: string;
  localPluginPath: string;
}

function buildAdditionalWorkspaceWriteRootsParams(
  roots: readonly string[],
): AdditionalWorkspaceWriteRootsParams | undefined {
  return roots.length > 0
    ? { additionalWorkspaceWriteRoots: [...roots] }
    : undefined;
}

function buildClaudeSkillConfigParams(
  skillRoots: readonly ClaudeCodeSkillRoot[] | undefined,
): ClaudeSkillConfigParams | undefined {
  if (!skillRoots || skillRoots.length === 0) {
    return undefined;
  }

  return {
    plugins: skillRoots.map((skillRoot): ClaudeLocalPluginConfig => ({
      type: "local",
      path: skillRoot.localPluginPath,
    })),
  };
}

function buildClaudeCodeConfig(
  envVars?: Record<string, string>,
): Record<string, unknown> | undefined {
  if (!envVars) {
    return undefined;
  }

  const overrides = buildShellEnvOverrides(envVars);

  return Object.keys(overrides).length > 0 ? { envVars: overrides } : undefined;
}

export type ClaudeSessionExecutionOptions = RuntimePermissionPolicy & {
  model?: string | undefined;
  reasoningLevel?: ReasoningLevel | undefined;
  serviceTier?: ServiceTier | undefined;
  instructions?: string | undefined;
  envVars?: Record<string, string> | undefined;
  claudeCodePermissionMode?: "plan" | undefined;
  workflowsEnabled: boolean;
  chromeEnabled: boolean;
  disable1MContext: boolean;
  allowModelFallback: boolean;
  sandboxEnabled: boolean;
  codeModeEnabled: boolean;
  fullAccessApprovalsEnabled: boolean;
  memoryEnabled?: boolean | undefined;
  providerSubagentsEnabled?: boolean | undefined;
  skillRoots?: readonly ClaudeCodeSkillRoot[] | undefined;
};

function resolveClaudeSessionPermissionMode(
  options: ClaudeSessionExecutionOptions,
): ClaudePermissionMode {
  return options.claudeCodePermissionMode ?? toClaudePermissionMode(options);
}

interface BuildInternalSessionParamsArgs {
  additionalWorkspaceWriteRoots: readonly string[];
  catalogRevision?: string | undefined;
  cwd: string;
  dynamicTools?: readonly DynamicTool[] | undefined;
  instructionMode: InstructionMode;
  options: ClaudeSessionExecutionOptions;
  threadId: string;
}

function buildInternalSessionParams(
  args: BuildInternalSessionParamsArgs,
): Record<string, unknown> {
  const baseInstructions = args.options.instructions ?? "";
  const config = buildClaudeCodeConfig(args.options.envVars);

  const dynamicTools = args.dynamicTools?.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: jsonValueSchema.parse(t.inputSchema),
    ...(t.presentation === undefined ? {} : { presentation: t.presentation }),
    ...(t.exposure === undefined ? {} : { exposure: t.exposure }),
    ...(t.searchHint === undefined ? {} : { searchHint: t.searchHint }),
  }));

  const permissionPolicy = args.options;

  const additionalWorkspaceWriteRootsParams =
    permissionPolicy.permissionScope === "workspace"
      ? buildAdditionalWorkspaceWriteRootsParams(
          args.additionalWorkspaceWriteRoots,
        )
      : undefined;

  const skillConfig = buildClaudeSkillConfigParams(args.options.skillRoots);

  return {
    baseInstructions,
    threadId: args.threadId,
    cwd: args.cwd,
    instructionMode: args.instructionMode,
    permissionMode: resolveClaudeSessionPermissionMode(args.options),
    approvedPlanPermissionMode: toClaudePermissionMode(permissionPolicy),
    permissionScope: permissionPolicy.permissionScope,
    permissionEscalation: permissionPolicy.permissionEscalation,
    ...(additionalWorkspaceWriteRootsParams
      ? additionalWorkspaceWriteRootsParams
      : {}),
    ...(skillConfig ? skillConfig : {}),
    ...(config ? { config } : {}),
    ...(args.options.model ? { model: args.options.model } : {}),
    ...(args.options.reasoningLevel
      ? { reasoningLevel: args.options.reasoningLevel }
      : {}),
    serviceTier: args.options.serviceTier ?? "default",
    workflowsEnabled: args.options.workflowsEnabled,
    chromeEnabled: args.options.chromeEnabled,
    disable1MContext: args.options.disable1MContext,
    allowModelFallback: args.options.allowModelFallback,
    sandboxEnabled: args.options.sandboxEnabled,
    codeModeEnabled: args.options.codeModeEnabled,
    fullAccessApprovalsEnabled: args.options.fullAccessApprovalsEnabled,
    memoryEnabled: args.options.memoryEnabled,
    providerSubagentsEnabled: args.options.providerSubagentsEnabled,
    ...(args.catalogRevision !== undefined
      ? { catalogRevision: args.catalogRevision }
      : {}),
    ...(dynamicTools && dynamicTools.length > 0 ? { dynamicTools } : {}),
  };
}

// INVARIANT: Ambient Claude sessions can restore a different permission mode on ExitPlanMode.
function requireOrdinarySession(options: ClaudeCanonicalExecutionOptions) {
  if (
    "executionConfinement" in options ||
    (options.providerOptions &&
      "executionConfinement" in options.providerOptions)
  )
    throw new Error("Use an isolated investigation session.");
}

export function investigationClaudeOptions(model: string) {
  return {
    model,
    permissionMode: "plan" as const,
    allowedTools: [],
    tools: [],
    disallowedTools: ["ExitPlanMode", "Agent", "Bash", "Edit", "Write"],
    settingSources: [],
    mcpServers: {},
    strictMcpConfig: true,
    persistSession: false,
    allowDangerouslySkipPermissions: false,
    maxTurns: 1,
    env: {},
  };
}

const claudeProviderOptionsSchema = z
  .object({
    claudeCodePermissionMode: z.literal("plan").optional(),
    workflowsEnabled: z.boolean().optional(),
    chromeEnabled: z.boolean().optional(),
    disable1MContext: z.boolean().optional(),
    allowModelFallback: z.boolean().default(false),
    sandboxEnabled: z.boolean().optional(),
    codeModeEnabled: z.boolean().optional(),
    fullAccessApprovalsEnabled: z.boolean().optional(),
    memoryEnabled: z.boolean().optional(),
    providerSubagentsEnabled: z.boolean().optional(),
    additionalWorkspaceWriteRoots: z.array(z.string()).optional(),
  })
  .passthrough();

type ClaudeCanonicalExecutionOptions = RuntimePermissionPolicy & {
  model?: string | undefined;
  reasoningLevel?: ReasoningLevel | undefined;
  serviceTier?: ServiceTier | undefined;
  instructions?: string | undefined;
  envVars?: Record<string, string> | undefined;
  providerOptions?: Record<string, unknown> | undefined;
};

interface BuildClaudeSessionParamsArgs {
  threadId: string;
  cwd: string;
  options: ClaudeCanonicalExecutionOptions;
  instructionMode: InstructionMode;
  dynamicTools?: readonly DynamicTool[] | undefined;
  skillRoots?: readonly ClaudeCodeSkillRoot[] | undefined;
  catalogRevision?: string | undefined;
}

export function buildClaudeSessionParams(
  args: BuildClaudeSessionParamsArgs,
): Record<string, unknown> {
  requireOrdinarySession(args.options);

  const providerOptions = claudeProviderOptionsSchema.parse(
    args.options.providerOptions ?? {},
  );

  return buildInternalSessionParams({
    additionalWorkspaceWriteRoots:
      providerOptions.additionalWorkspaceWriteRoots ?? [],
    catalogRevision: args.catalogRevision,
    cwd: args.cwd,
    dynamicTools: args.dynamicTools,
    instructionMode: args.instructionMode,
    threadId: args.threadId,
    options: {
      ...args.options,
      skillRoots: args.skillRoots,
      claudeCodePermissionMode: providerOptions.claudeCodePermissionMode,
      workflowsEnabled: providerOptions.workflowsEnabled ?? false,
      chromeEnabled: providerOptions.chromeEnabled ?? false,
      disable1MContext: providerOptions.disable1MContext ?? false,
      allowModelFallback: providerOptions.allowModelFallback,
      sandboxEnabled: providerOptions.sandboxEnabled ?? true,
      codeModeEnabled: providerOptions.codeModeEnabled ?? false,
      fullAccessApprovalsEnabled:
        providerOptions.fullAccessApprovalsEnabled ?? false,
      memoryEnabled: providerOptions.memoryEnabled,
      providerSubagentsEnabled: providerOptions.providerSubagentsEnabled,
    },
  });
}

function stripClaudePlanCommandMentions(args: {
  input: readonly PromptInput[];
  claudeCodePermissionMode: "plan" | undefined;
}): PromptInput[] {
  if (args.claudeCodePermissionMode !== "plan") {
    return [...args.input];
  }

  return removeCommandMentionsFromPromptInput(args.input, {
    trigger: "/",
    name: "plan",
  });
}

interface BuildClaudeTurnParamsArgs {
  threadId: string;
  providerThreadId: string | null;
  expectedTurnId?: string | undefined;
  catalogRevision?: string | undefined;
  input: readonly PromptInput[];
  options: ClaudeCanonicalExecutionOptions;
}

export function buildClaudeTurnParams(
  args: BuildClaudeTurnParamsArgs,
): Record<string, unknown> {
  requireOrdinarySession(args.options);

  const providerOptions = claudeProviderOptionsSchema.parse(
    args.options.providerOptions ?? {},
  );

  const config = buildClaudeCodeConfig(args.options.envVars);

  return {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    ...(args.expectedTurnId !== undefined
      ? { expectedTurnId: args.expectedTurnId }
      : {}),
    input: stripClaudePlanCommandMentions({
      input: args.input,
      claudeCodePermissionMode: providerOptions.claudeCodePermissionMode,
    }),
    ...(args.options.model ? { model: args.options.model } : {}),
    ...(args.options.reasoningLevel
      ? { reasoningLevel: args.options.reasoningLevel }
      : {}),
    ...(args.options.serviceTier !== undefined
      ? { serviceTier: args.options.serviceTier }
      : {}),
    workflowsEnabled: providerOptions.workflowsEnabled,
    chromeEnabled: providerOptions.chromeEnabled,
    disable1MContext: providerOptions.disable1MContext,
    allowModelFallback: providerOptions.allowModelFallback,
    sandboxEnabled: providerOptions.sandboxEnabled,
    fullAccessApprovalsEnabled: providerOptions.fullAccessApprovalsEnabled,
    memoryEnabled: providerOptions.memoryEnabled,
    providerSubagentsEnabled: providerOptions.providerSubagentsEnabled,
    ...(config ? { config } : {}),
    permissionMode: toClaudePermissionMode(args.options),
    permissionScope: args.options.permissionScope,
    additionalWorkspaceWriteRoots:
      providerOptions.additionalWorkspaceWriteRoots ?? [],
    permissionEscalation: args.options.permissionEscalation,
    ...(providerOptions.claudeCodePermissionMode !== undefined
      ? { claudeCodePermissionMode: providerOptions.claudeCodePermissionMode }
      : {}),
    ...(args.catalogRevision !== undefined
      ? { catalogRevision: args.catalogRevision }
      : {}),
  };
}
