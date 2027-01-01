import { buildBridgeChildEnv } from "@omnyo/provider-bridge-protocol/bridge-kit";

export interface BuildAcpAgentChildEnvArgs {
  appThreadId: string;
  baseEnv?: NodeJS.ProcessEnv;
  envVars?: Readonly<Record<string, string>>;
  trustedOverrides?: Readonly<Record<string, string | undefined>>;
}

export function buildAcpAgentChildEnv(
  args: BuildAcpAgentChildEnvArgs,
): NodeJS.ProcessEnv {
  const childEnv = buildBridgeChildEnv({
    ...(args.baseEnv !== undefined ? { baseEnv: args.baseEnv } : {}),
    envVars: args.envVars,
    trustedOverrides: args.trustedOverrides,
    blockProcessControl: true,
    sessionThreadId: args.appThreadId,
  });

  return childEnv;
}
