import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";

// The server supplies a verified local owner on authenticated solo client calls.
export function createOwnerHost(options: Parameters<typeof createFakePluginHost>[0]) {
  return withOwnerCalls(createFakePluginHost(options));
}

export function withOwnerCalls(host: ReturnType<typeof createFakePluginHost>) {
  const behavior = host.harness.behavior;
  const call = behavior.callRpc.bind(behavior);
  behavior.callRpc = (method, input, context) =>
    call(method, input, {
      experimental_callerUser:
        context?.experimental_caller?.kind === "plugin"
          ? null
          : { userId: "local-owner", role: "owner" },
      ...context,
    });

  return host;
}
