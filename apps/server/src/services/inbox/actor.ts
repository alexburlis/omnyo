import { AsyncLocalStorage } from "node:async_hooks";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  INBOX_CALLER_PLUGIN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import {
  PLUGIN_RPC_CALLER_HEADER,
  type PluginRpcCallerResolution,
} from "../plugins/plugin-rpc-caller.js";

export type InboxActor =
  | { kind: "owner" }
  | { kind: "thread"; threadId: string }
  | { kind: "automation"; automationId: string; runId: string | null }
  | { kind: "plugin"; pluginId: string };

export interface InboxActorVerificationContext {
  resolvePluginCaller?: (
    token: string | undefined,
  ) => PluginRpcCallerResolution;
  allowUnverifiedLocalPluginHeader?: boolean;
  stripThreadHeaders?: boolean;
  stripAutomationHeaders?: boolean;
}

export const OWNER_ACTOR: InboxActor = { kind: "owner" };

const verificationStorage =
  new AsyncLocalStorage<InboxActorVerificationContext>();

export function runWithInboxActorVerification<T>(
  context: InboxActorVerificationContext,
  run: () => T,
): T {
  return verificationStorage.run(context, run);
}

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim();

  return trimmed ? trimmed : null;
}

export function inboxActorFromHeaders(
  header: (name: string) => string | undefined,
  options?: InboxActorVerificationContext,
): InboxActor {
  const verification = options ?? verificationStorage.getStore();

  const automationId =
    verification?.stripAutomationHeaders === true
      ? null
      : clean(header(INBOX_CALLER_AUTOMATION_HEADER));

  if (automationId !== null)
    return {
      kind: "automation",
      automationId,
      runId: clean(header(INBOX_CALLER_AUTOMATION_RUN_HEADER)),
    };

  const threadId =
    verification?.stripThreadHeaders === true
      ? null
      : clean(header(INBOX_CALLER_THREAD_HEADER));

  if (threadId !== null) return { kind: "thread", threadId };

  const callerToken = clean(header(PLUGIN_RPC_CALLER_HEADER));
  const pluginId = clean(header(INBOX_CALLER_PLUGIN_HEADER));

  if (callerToken !== null) {
    const resolution = verification?.resolvePluginCaller?.(callerToken);

    if (resolution === undefined || !resolution.ok) {
      throw new ApiError(
        403,
        "invalid_plugin_caller",
        `the ${PLUGIN_RPC_CALLER_HEADER} token isn't a running plugin's caller token`,
      );
    }

    if (resolution.caller.kind !== "plugin") {
      throw new ApiError(
        403,
        "invalid_plugin_caller",
        `the ${PLUGIN_RPC_CALLER_HEADER} token did not identify a plugin caller`,
      );
    }

    if (pluginId !== null && pluginId !== resolution.caller.pluginId) {
      throw new ApiError(
        403,
        "invalid_plugin_caller",
        `${INBOX_CALLER_PLUGIN_HEADER} does not match the verified plugin caller`,
      );
    }

    return { kind: "plugin", pluginId: resolution.caller.pluginId };
  }

  if (pluginId !== null) {
    if (verification?.allowUnverifiedLocalPluginHeader === true) {
      return { kind: "plugin", pluginId };
    }

    throw new ApiError(
      403,
      "unverified_plugin_caller",
      `${INBOX_CALLER_PLUGIN_HEADER} requires a verified ${PLUGIN_RPC_CALLER_HEADER} token`,
    );
  }

  return OWNER_ACTOR;
}

export function isOwner(actor: InboxActor): boolean {
  return actor.kind === "owner";
}
