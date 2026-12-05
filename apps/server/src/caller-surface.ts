import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import type {
  ExperimentalPluginCallerSurface,
  ExperimentalPluginRpcCaller,
} from "@omnyo/plugin-sdk";
import type { Context } from "hono";

const CALLER_SURFACE_CONTEXT_KEY = "omnyoVerifiedCallerSurface";

declare module "hono" {
  interface ContextVariableMap {
    [CALLER_SURFACE_CONTEXT_KEY]: ExperimentalPluginCallerSurface | undefined;
  }
}

export function setAuthenticatedCallerSurface(
  context: Context,
  surface: ExperimentalPluginCallerSurface,
): void {
  const agent = [
    INBOX_CALLER_THREAD_HEADER,
    INBOX_CALLER_AUTOMATION_HEADER,
    INBOX_CALLER_AUTOMATION_RUN_HEADER,
  ].some((header) => Boolean(context.req.header(header)?.trim()));

  context.set(
    CALLER_SURFACE_CONTEXT_KEY,
    surface === "plugin" ? "plugin" : agent ? "agent" : surface,
  );
}

export function getRequestCallerSurface(
  context: { get(key: string): unknown },
  caller?: ExperimentalPluginRpcCaller,
): ExperimentalPluginCallerSurface {
  if (caller?.kind === "plugin") return "plugin";
  const surface = context.get(CALLER_SURFACE_CONTEXT_KEY);

  return surface === "app" || surface === "agent" || surface === "plugin"
    ? surface
    : "cli";
}
