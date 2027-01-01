import { buildBridgeChildEnv } from "@omnyo/provider-bridge-protocol/bridge-kit";

export const OMNYO_ACP_CONTEXT_ENV_NAMES = [
  "OMNYO_PROJECT_ID",
  "OMNYO_ENVIRONMENT_ID",
  "OMNYO_THREAD_STORAGE",
  "OMNYO_CLI",
  "OMNYO_SERVER_URL",
  "OMNYO_HOST_DAEMON_PORT",
  "OMNYO_DATA_DIR",
] as const;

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
  });

  for (const name of OMNYO_ACP_CONTEXT_ENV_NAMES) {
    const value = args.envVars?.[name];

    if (value !== undefined && value.length > 0) {
      childEnv[name] = value;
    }
  }

  if (args.appThreadId.length > 0) {
    childEnv.OMNYO_THREAD_ID = args.appThreadId;
  }

  return childEnv;
}
