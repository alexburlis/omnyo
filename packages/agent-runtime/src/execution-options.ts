import type {
  BridgeProtocolAdapter,
  ProviderExecutionContext,
} from "./bridge-protocol-adapter.js";
import type { AgentRuntimeExecutionOptions } from "./types.js";
import type { RuntimePermissionPolicy } from "@omnyo/domain";

interface AssertProviderSupportsExecutionOptionsArgs {
  adapter: BridgeProtocolAdapter;
  options: AgentRuntimeExecutionOptions;
  providerId: string;
}

interface ToProviderExecutionContextArgs {
  additionalWorkspaceWriteRoots?: readonly string[];
  envVars: Record<string, string>;
  execOpts: AgentRuntimeExecutionOptions;
  instructions: string | undefined;
}

export function assertProviderSupportsExecutionOptions(
  args: AssertProviderSupportsExecutionOptionsArgs,
): void {
  if (
    args.options.serviceTier !== undefined &&
    args.options.serviceTier !== "default" &&
    !args.adapter.capabilities.supportsServiceTier
  ) {
    throw new Error(
      `Provider "${args.providerId}" does not support service tiers.`,
    );
  }

  if (
    !args.adapter.capabilities.permissionModes.includes(
      args.options.permissionMode,
    )
  ) {
    throw new Error(
      `Provider "${args.providerId}" does not support permission mode "${args.options.permissionMode}".`,
    );
  }
}

export function keepRunningTurnApprovals(args: {
  requested: AgentRuntimeExecutionOptions;
  running: AgentRuntimeExecutionOptions;
  steerSource: "user" | "non-user" | undefined;
}): AgentRuntimeExecutionOptions {
  if (args.steerSource !== "non-user") return args.requested;

  const {
    model: _model,
    serviceTier: _serviceTier,
    reasoningLevel: _reasoningLevel,
    promptMode: _promptMode,
    sessionOptions: _sessionOptions,
    providerOptions: _providerOptions,
    ...runningPermissions
  } = args.running;

  return { ...args.requested, ...runningPermissions };
}

export function toProviderExecutionContext(
  args: ToProviderExecutionContextArgs,
): ProviderExecutionContext {
  const permissionPolicy: RuntimePermissionPolicy = args.execOpts;

  return {
    ...(args.additionalWorkspaceWriteRoots !== undefined
      ? { additionalWorkspaceWriteRoots: args.additionalWorkspaceWriteRoots }
      : {}),
    model: args.execOpts.model,
    serviceTier: args.execOpts.serviceTier,
    reasoningLevel: args.execOpts.reasoningLevel,
    ...(args.execOpts.promptMode !== undefined
      ? { promptMode: args.execOpts.promptMode }
      : {}),
    ...(args.execOpts.sessionOptions !== undefined
      ? { sessionOptions: args.execOpts.sessionOptions }
      : {}),
    providerOptions: args.execOpts.providerOptions,
    ...permissionPolicy,
    instructions: args.instructions,
    envVars: args.envVars,
  };
}
