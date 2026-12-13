import type {
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { contract } from "./contract";

export default function voiceMode(api: PluginApi) {
  const host = api.hosts.experimental_client({ contract });

  async function options(context: ExperimentalPluginRpcHandlerContext) {
    if (
      context.experimental_callerUser?.role !== "owner" ||
      context.callerSurface !== "app"
    ) {
      throw new Error("Open Voice Mode in Omnyo as the workspace owner.");
    }

    const signal = context.experimental_signal;
    const { primaryHostId } = await api.sdk.system.config({ signal });

    if (!primaryHostId)
      throw new Error("Connect your primary machine to use Voice Mode.");

    return { hostId: primaryHostId, signal, timeoutMs: 42_000 };
  }

  api.rpc.register(contract, {
    start: async (input, context) =>
      host.call("start", input, await options(context)),
    stop: async (input, context) =>
      host.call("stop", input, await options(context)),
    heartbeat: async (input, context) =>
      host.call("heartbeat", input, await options(context)),
  });
}
