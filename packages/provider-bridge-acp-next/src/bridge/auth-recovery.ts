import { BridgeRecoveryError } from "@omnyo/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import { describeAcpSignIn } from "../auth-guidance.js";
import type { AcpAgentCapabilities } from "../client/capabilities.js";
import {
  AcpAgentResponseError,
  type AcpAgentConnection,
} from "./agent-connection.js";

const ACP_AUTH_REQUIRED_ERROR_CODE = -32000;

const ACP_AUTH_REQUIRED_ERROR_MESSAGE = "Authentication required";

const ACP_AUTHENTICATE_TIMEOUT_MS = 120_000;

export const AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE =
  "ACP agent is not authenticated.";

export function isMissingExecutableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT" &&
    "syscall" in error &&
    typeof error.syscall === "string" &&
    error.syscall.startsWith("spawn")
  );
}

export class AcpAuthRequiredError extends BridgeRecoveryError {
  constructor(message: string) {
    super({
      code: -32000,
      message,
      recovery: { kind: "authRequired", message, retryable: false },
    });
    this.name = "AcpAuthRequiredError";
  }
}

export class AcpModelListAuthRequiredError extends AcpAuthRequiredError {
  constructor() {
    super(AUTH_REQUIRED_MODEL_LIST_ERROR_MESSAGE);
    this.name = "AcpModelListAuthRequiredError";
  }
}

export function isAcpAuthRequiredText(...texts: readonly string[]): boolean {
  const text = texts.join("\n");

  return (
    text.includes("Authentication required") &&
    (text.includes("agent login") ||
      text.includes("CURSOR_API_KEY") ||
      text.includes("CURSOR_AUTH_TOKEN") ||
      text.includes("auth token") ||
      text.includes("api key") ||
      text.includes("login"))
  );
}

export function isAuthRequiredModelListError(
  error: unknown,
  stdout: string,
  stderr: string,
): boolean {
  return isAcpAuthRequiredText(
    error instanceof Error ? error.message : String(error),
    stdout,
    stderr,
  );
}

export function isAcpAuthRequiredResponse(error: unknown): boolean {
  return (
    error instanceof AcpAgentResponseError &&
    error.code === ACP_AUTH_REQUIRED_ERROR_CODE &&
    error.message.startsWith(ACP_AUTH_REQUIRED_ERROR_MESSAGE)
  );
}

export function withAcpAuthRequiredRecovery(error: unknown): unknown {
  if (error instanceof AcpAuthRequiredError) return error;

  if (
    error instanceof Error &&
    (isAcpAuthRequiredResponse(error) || isAcpAuthRequiredText(error.message))
  ) {
    return new AcpAuthRequiredError(error.message);
  }

  return error;
}

export function withAcpSignInGuidance(
  error: unknown,
  agent: {
    command: string;
    args: readonly string[];
    capabilities: AcpAgentCapabilities | null | undefined;
  },
): unknown {
  const typed = withAcpAuthRequiredRecovery(error);

  if (!(typed instanceof AcpAuthRequiredError)) {
    return error;
  }

  const guidance = agent.capabilities
    ? describeAcpSignIn({
        command: agent.command,
        args: agent.args,
        authMethods: agent.capabilities.authMethods,
      })
    : null;

  return guidance === null
    ? typed
    : new AcpAuthRequiredError(
        `${typed.message.replace(/[\s.!?:;]*$/u, "")}. ${guidance}`,
      );
}

function resolveAcpAuthMethodId(
  authMethods: readonly { id: string }[],
  env: Record<string, string | undefined>,
): string | undefined {
  const methodIds = new Set(authMethods.map((method) => method.id));

  if (methodIds.size === 0) {
    return undefined;
  }

  if (env.XAI_API_KEY && methodIds.has("xai.api_key")) {
    return "xai.api_key";
  }

  if (methodIds.has("cached_token")) {
    return "cached_token";
  }

  return undefined;
}

export async function authenticateAcpAgent(args: {
  dialectId: string;
  connection: AcpAgentConnection;
  env: Record<string, string | undefined>;
  capabilities: AcpAgentCapabilities;
}): Promise<void> {
  const methodId = resolveAcpAuthMethodId(
    args.capabilities.authMethods,
    args.env,
  );

  if (methodId === undefined) {
    return;
  }

  try {
    await args.connection.request({
      method: "authenticate",
      params: { methodId, _meta: { headless: true } },
      resultSchema: z.unknown(),
      timeoutMs: ACP_AUTHENTICATE_TIMEOUT_MS,
    });
  } catch (error) {
    if (args.dialectId === "antigravity")
      throw withAcpAuthRequiredRecovery(error);

    throw new AcpAuthRequiredError(
      error instanceof Error ? error.message : String(error),
    );
  }
}
