import type {
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { voiceAnswer } from "../account-pool/src/voice-contract.js";
import { contract } from "./contract";

function authorize(context: ExperimentalPluginRpcHandlerContext) {
  if (
    context.experimental_callerUser?.role !== "owner" ||
    context.callerSurface !== "app" ||
    context.experimental_caller.kind !== "client"
  )
    throw new Error("Open Voice Mode in Omnyo as the workspace owner.");
}

export default function voiceMode(api: PluginApi) {
  const host = api.hosts.experimental_client({ contract });

  type Call = {
    id: string;
    route: { kind: "pool" } | { kind: "native"; hostId: string };
    expiry: ReturnType<typeof setTimeout>;
    controller: AbortController;
  };

  let active: Call | undefined;
  const pool = "account-pool";

  const stop = async (call: Call) => {
    clearTimeout(call.expiry);
    call.controller.abort();
    const signal = AbortSignal.timeout(5000);
    const input = { id: call.id };

    try {
      if (call.route.kind === "pool")
        await api.sdk.plugins.callRpc({
          pluginId: pool,
          method: "experimental_voice.v1.stop",
          input,
          outputSchema: z.null(),
          signal,
        });
      else
        await host.call("stop", input, {
          hostId: call.route.hostId,
          signal,
          timeoutMs: 5000,
        });
    } finally {
      if (active === call) active = undefined;
    }
  };

  api.rpc.register(contract, {
    start: async (input, context) => {
      authorize(context);

      if (active) throw new Error("Another Voice Mode call is in progress.");

      const call: Call = {
        id: input.id,
        route: { kind: "pool" },
        controller: new AbortController(),
        expiry: setTimeout(() => {
          if (active === call) active = undefined;
        }, 50000),
      };

      active = call;

      const signal = AbortSignal.any([
        context.experimental_signal,
        call.controller.signal,
        AbortSignal.timeout(42000),
      ]);

      try {
        const { plugins } = await api.sdk.plugins.list({ signal });

        if (plugins.some((plugin) => plugin.id === pool && plugin.enabled)) {
          const answer = await api.sdk.plugins.callRpc({
            pluginId: pool,
            method: "experimental_voice.v1.start",
            input,
            outputSchema: voiceAnswer,
            signal,
          });

          signal.throwIfAborted();

          if (answer !== null) {
            call.expiry.refresh();

            return answer;
          }
        }

        const { primaryHostId } = await api.sdk.system.config({ signal });
        signal.throwIfAborted();

        if (!primaryHostId)
          throw new Error("Connect your primary machine to use Voice Mode.");
        call.route = { kind: "native", hostId: primaryHostId };

        const answer = await host.call("start", input, {
          hostId: primaryHostId,
          signal,
          timeoutMs: 42000,
        });

        call.expiry.refresh();

        return answer;
      } catch (error) {
        clearTimeout(call.expiry);

        if (active === call) active = undefined;
        throw error;
      }
    },
    stop: async (input, context) => {
      authorize(context);

      if (active?.id === input.id) await stop(active);

      return null;
    },
    heartbeat: async (input, context) => {
      authorize(context);
      const call = active;

      if (call?.id !== input.id) return false;
      const signal = context.experimental_signal;

      const alive =
        call.route.kind === "pool"
          ? await api.sdk.plugins.callRpc({
              pluginId: pool,
              method: "experimental_voice.v1.heartbeat",
              input,
              outputSchema: z.boolean(),
              signal,
            })
          : await host.call("heartbeat", input, {
              hostId: call.route.hostId,
              signal,
              timeoutMs: 5000,
            });

      if (!alive && active === call) {
        clearTimeout(call.expiry);
        active = undefined;
      } else if (alive && active === call) call.expiry.refresh();

      return alive;
    },
  });
  api.onDispose(async () => {
    if (active) await stop(active);
  });
}
