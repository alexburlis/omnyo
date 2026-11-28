import { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";
import {
  buildShellEnvOverrides,
  withoutBridgeRuntimeEnv,
} from "@omnyo/provider-bridge-protocol/bridge-kit";

const ACP_AGENT_BLOCKED_ENV_NAMES = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "SHELL",
  "ENV",
  "BASH_ENV",
  "ZDOTDIR",
  "SHELLOPTS",
  "BASHOPTS",
  "ELECTRON_RUN_AS_NODE",
  "PYTHONHOME",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "RUBYLIB",
  "PERL5OPT",
  "PERL5LIB",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "_JAVA_OPTIONS",
  "SSLKEYLOGFILE",
  "REQUESTS_CA_BUNDLE",
  "GRPC_DEFAULT_SSL_ROOTS_FILE_PATH",
  "AWS_CA_BUNDLE",
]);

export function isBlockedAcpAgentEnvName(name: string): boolean {
  const normalized = name.toUpperCase();

  return (
    ACP_AGENT_BLOCKED_ENV_NAMES.has(normalized) ||
    normalized.startsWith("LD_") ||
    normalized.startsWith("DYLD_") ||
    normalized.startsWith("NODE_") ||
    normalized.startsWith("SSL_") ||
    normalized.startsWith("OPENSSL_") ||
    normalized.startsWith("CURL_") ||
    normalized.endsWith("_PROXY")
  );
}

export function buildAcpAgentEnv(args: {
  baseEnv?: NodeJS.ProcessEnv;
  envVars?: Readonly<Record<string, string>>;
  trustedOverrides?: Readonly<Record<string, string>>;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(args.baseEnv ?? process.env) };

  for (const [name, value] of Object.entries(
    buildShellEnvOverrides(args.envVars ? { ...args.envVars } : undefined),
  )) {
    if (isBlockedAcpAgentEnvName(name)) {
      continue;
    }

    env[name] = value;
  }

  if (args.trustedOverrides !== undefined) {
    Object.assign(env, args.trustedOverrides);
  }

  return withoutBridgeRuntimeEnv(sanitizeInheritedChildProcessEnv({ env }));
}
