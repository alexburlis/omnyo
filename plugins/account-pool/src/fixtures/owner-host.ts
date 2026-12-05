import { createFakePluginHost as createHost } from "@omnyo/plugin-sdk/testing";

export function createFakePluginHost(
  ...args: Parameters<typeof createHost>
): ReturnType<typeof createHost> {
  return ownerHost(createHost(...args));
}

function ownerHost(
  host: ReturnType<typeof createHost>,
): ReturnType<typeof createHost> {
  const owner = { userId: "local-owner", role: "owner" } as const;

  for (const harness of [host.harness, host.harness.behavior]) {
    const callRpc = harness.callRpc.bind(harness);
    harness.callRpc = (method, input, options) =>
      callRpc(method, input, { experimental_callerUser: owner, ...options });
    const runCli = harness.runCli.bind(harness);
    harness.runCli = (argv, context) =>
      runCli(argv, { experimental_callerUser: owner, ...context });
  }

  for (const harness of [host.harness, host.harness.lifecycle]) {
    const reload = harness.reload.bind(harness);
    harness.reload = async (...args) => ownerHost(await reload(...args));
  }

  return host;
}
