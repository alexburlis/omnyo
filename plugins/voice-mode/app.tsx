import { definePluginApp, useRpc } from "@omnyo/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type { contract } from "./contract";

const toggleEvent = "omnyo:voice-mode:toggle";

type View =
  | { phase: "idle" | "connecting" | "live" }
  | { phase: "error"; message: string };

export function VoiceControls() {
  const rpc = useRpc<typeof contract>();
  const client = useRef(rpc);
  client.current = rpc;
  const [view, setView] = useState<View>({ phase: "idle" });

  useEffect(() => {
    type Call = {
      id: string;
      peer?: RTCPeerConnection;
      stream?: MediaStream;
      speaker?: HTMLAudioElement;
      timer?: number;
      heartbeat?: number;
      requested: boolean;
    };

    let active: Call | undefined;

    function finish(call: Call, message?: string) {
      if (active !== call) return;
      active = undefined;
      window.clearTimeout(call.timer);
      window.clearInterval(call.heartbeat);
      call.stream?.getTracks().forEach((track) => track.stop());
      call.peer?.close();

      if (call.speaker) {
        call.speaker.pause();
        call.speaker.srcObject = null;
      }

      setView(message ? { phase: "error", message } : { phase: "idle" });

      if (call.requested)
        void client.current.call("stop", { id: call.id }).catch(() => {});
    }

    async function connect(call: Call) {
      try {
        if (!navigator.mediaDevices?.getUserMedia)
          throw new Error("Microphone access requires HTTPS or localhost.");

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });

        if (active !== call) {
          stream.getTracks().forEach((track) => track.stop());

          return;
        }

        call.stream = stream;
        const peer = new RTCPeerConnection();
        call.peer = peer;
        const speaker = new Audio();
        call.speaker = speaker;
        peer.ontrack = ({ track }) => {
          speaker.srcObject = new MediaStream([track]);
          void speaker
            .play()
            .catch(() =>
              finish(call, "Allow audio playback in Omnyo and try again."),
            );
        };

        peer.onconnectionstatechange = () => {
          if (active !== call) return;

          if (peer.connectionState === "connected") {
            window.clearTimeout(call.timer);
            setView({ phase: "live" });
          } else if (
            peer.connectionState === "failed" ||
            peer.connectionState === "disconnected"
          ) {
            finish(call, "The voice connection was interrupted.");
          }
        };

        for (const track of stream.getAudioTracks()) {
          track.onended = () => finish(call, "Microphone disconnected.");
          peer.addTrack(track, stream);
        }

        peer.createDataChannel("oai-events");
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);

        if (active !== call) return;

        if (!offer.sdp) throw new Error("Could not prepare microphone audio.");
        call.requested = true;

        const sdp = await client.current.call("start", {
          id: call.id,
          offer: offer.sdp,
        });

        if (active !== call) {
          await client.current.call("stop", { id: call.id });

          return;
        }

        await peer.setRemoteDescription({ type: "answer", sdp });

        if (active !== call) return;
        call.heartbeat = window.setInterval(() => {
          void client.current.call("heartbeat", { id: call.id }).then(
            (alive) => {
              if (!alive) finish(call, "The voice session ended.");
            },
            () => finish(call, "Lost contact with your primary machine."),
          );
        }, 12_000);
      } catch (error) {
        finish(
          call,
          error instanceof Error
            ? error.message
            : "Could not start Voice Mode.",
        );
      }
    }

    function toggle() {
      if (active) {
        finish(active);

        return;
      }

      if (!globalThis.crypto?.randomUUID) {
        setView({
          phase: "error",
          message: "Open Omnyo over HTTPS or localhost to use Voice Mode.",
        });

        return;
      }

      const call: Call = { id: crypto.randomUUID(), requested: false };
      active = call;
      setView({ phase: "connecting" });
      call.timer = window.setTimeout(
        () => finish(call, "Voice Mode timed out while connecting."),
        50_000,
      );
      void connect(call);
    }

    function keydown(event: KeyboardEvent) {
      const apple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

      if (
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        !event.shiftKey ||
        event.metaKey !== apple ||
        event.ctrlKey === apple
      )
        return;

      if (event.code !== "KeyH" && event.key.toLowerCase() !== "h") return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    }

    function stop() {
      if (active) finish(active);
    }

    window.addEventListener("keydown", keydown, true);
    window.addEventListener(toggleEvent, toggle);
    window.addEventListener("pagehide", stop);

    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener(toggleEvent, toggle);
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, []);

  if (view.phase === "idle") return null;

  return (
    <div className="pointer-events-none fixed bottom-[max(1.5rem,calc(var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))_+_0.5rem))] left-1/2 z-49 flex max-w-[min(90%,32rem)] -translate-x-1/2 items-center gap-3 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
      <span
        className="min-w-0 [overflow-wrap:anywhere]"
        role={view.phase === "error" ? "alert" : "status"}
      >
        {view.phase === "error"
          ? view.message
          : view.phase === "live"
            ? "Voice Mode · Microphone on"
            : "Connecting Voice Mode…"}
      </span>
      <button
        type="button"
        data-omnyo-portaled-overlay=""
        className="pointer-events-auto shrink-0 rounded border px-2 py-1"
        onClick={() =>
          view.phase === "error"
            ? setView({ phase: "idle" })
            : window.dispatchEvent(new Event(toggleEvent))
        }
      >
        {view.phase === "error" ? "Dismiss" : "End call"}
      </button>
    </div>
  );
}

export default definePluginApp((app) => {
  const toggle = () => {
    window.dispatchEvent(new Event(toggleEvent));
  };

  app.slots.experimental_appOverlay({ id: "call", component: VoiceControls });
  app.experimental_sidebarFooter.register({
    id: "voice",
    kind: "action",
    label: "Voice Mode",
    icon: "Mic",
    onActivate: toggle,
  });
  app.slots.commandPaletteAction({
    id: "toggle",
    title: "Voice Mode: start or end call",
    run: toggle,
  });
});
