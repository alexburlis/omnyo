import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";

export const ownerRpcContext: ExperimentalPluginRpcHandlerContext = {
  experimental_caller: { kind: "client" },
  experimental_callerUser: { userId: "local-owner", role: "owner" },
  callerSurface: "app",
  experimental_signal: new AbortController().signal,
};
