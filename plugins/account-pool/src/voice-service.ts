import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requirePoolOwner } from "./access.js";
import type { AccountPoolHub } from "./hub.js";
import type { RoutingStore } from "./store.js";
import { voicePoolContract } from "./voice-contract.js";
import { connectVoice, VoiceLimitError } from "./voice-client.js";

function authorize(context: ExperimentalPluginRpcHandlerContext) {
  requirePoolOwner(context);
  const caller = context.experimental_caller;

  if (caller.kind !== "plugin" || caller.pluginId !== "voice-mode")
    throw new Error("Voice Mode caller is not authorized.");
}

export function registerVoice(
  api: PluginApi,
  hub: Pick<AccountPoolHub, "startVoice">,
  routing: Pick<RoutingStore, "isProviderEnabled">,
) {
  let active:
    | { id: string; stop: () => Promise<void>; heartbeat: () => boolean }
    | undefined;

  api.rpc.register(
    voicePoolContract,
    {
      "experimental_voice.v1.start": async (input, context) => {
        authorize(context);

        if (!(await routing.isProviderEnabled("codex"))) return null;

        if (active) throw new Error("Another Voice Mode call is in progress.");
        const lifetime = new AbortController();
        const { signal } = lifetime;
        let call: Awaited<ReturnType<typeof connectVoice>> | undefined;
        let closing: Promise<void> | undefined;
        const cancel = () => void stop();
        const timer = setTimeout(cancel, 38000);
        let directory: string | undefined;

        const started = (async () => {
          return hub.startVoice(signal, async (login) => {
            directory ??= await mkdtemp(join(tmpdir(), "omnyo-voice-"));

            if (!(await routing.isProviderEnabled("codex")))
              throw new Error("Codex routing changed.");

            try {
              call = await connectVoice(
                input.offer,
                directory,
                signal,
                cancel,
                login,
              );

              return call.sdp;
            } catch (error) {
              if (error instanceof VoiceLimitError) return null;
              throw new Error(
                "Could not start pooled Voice Mode. Check Codex on the coordinator.",
              );
            }
          });
        })();

        function stop() {
          closing ??= Promise.resolve().then(async () => {
            clearTimeout(timer);
            lifetime.abort();
            await started.catch(() => null);

            try {
              await call?.close();
            } finally {
              active = undefined;

              if (directory)
                await rm(directory, { force: true, recursive: true });
            }
          });

          return closing;
        }

        active = {
          id: input.id,
          stop,
          heartbeat: () => {
            if (!call || closing) return false;
            timer.refresh();

            return true;
          },
        };
        context.experimental_signal.addEventListener("abort", cancel, {
          once: true,
        });

        try {
          if (context.experimental_signal.aborted) await stop();
          const answer = await started;
          signal.throwIfAborted();

          if (!answer) await stop();
          else timer.refresh();

          return answer;
        } catch (error) {
          await stop();
          throw error;
        } finally {
          context.experimental_signal.removeEventListener("abort", cancel);
        }
      },
      "experimental_voice.v1.heartbeat": async ({ id }, context) => {
        authorize(context);
        const session = active;

        if (session?.id !== id) return false;

        if (!(await routing.isProviderEnabled("codex"))) {
          await session.stop();

          return false;
        }

        return session.heartbeat();
      },
      "experimental_voice.v1.stop": async ({ id }, context) => {
        authorize(context);

        if (active?.id === id) await active.stop();

        return null;
      },
    },
    { experimental_discoverable: false },
  );
  api.onDispose(async () => {
    await active?.stop();
  });
}
