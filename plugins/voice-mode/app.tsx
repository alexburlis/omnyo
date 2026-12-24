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
    type ClientCallState =
      | { kind: "idle" }
      | { kind: "error"; message: string }
      | {
          kind: "acquiring-mic";
          id: string;
          timer: number;
        }
      | {
          kind: "offering";
          id: string;
          timer: number;
          stream: MediaStream;
          peer: RTCPeerConnection;
          speaker: HTMLAudioElement;
          serverStartSent: boolean;
        }
      | {
          kind: "awaiting-connection";
          id: string;
          timer: number;
          stream: MediaStream;
          peer: RTCPeerConnection;
          speaker: HTMLAudioElement;
          heartbeat: number;
        }
      | {
          kind: "live";
          id: string;
          stream: MediaStream;
          peer: RTCPeerConnection;
          speaker: HTMLAudioElement;
          heartbeat: number;
        };

    let callState: ClientCallState = { kind: "idle" };

    function isActiveCall(id: string): boolean {
      return (
        callState.kind !== "idle" &&
        callState.kind !== "error" &&
        callState.id === id
      );
    }

    function finish(id: string, message?: string) {
      if (!isActiveCall(id)) return;
      const previous = callState;
      callState = message ? { kind: "error", message } : { kind: "idle" };

      if (
        previous.kind === "acquiring-mic" ||
        previous.kind === "offering" ||
        previous.kind === "awaiting-connection"
      ) {
        window.clearTimeout(previous.timer);
      }

      if (previous.kind === "awaiting-connection" || previous.kind === "live") {
        window.clearInterval(previous.heartbeat);
      }

      if (
        previous.kind === "offering" ||
        previous.kind === "awaiting-connection" ||
        previous.kind === "live"
      ) {
        previous.stream.getTracks().forEach((track) => track.stop());
        previous.peer.close();
        previous.speaker.pause();
        previous.speaker.srcObject = null;
      }

      setView(message ? { phase: "error", message } : { phase: "idle" });

      const shouldSendStop =
        (previous.kind === "offering" && previous.serverStartSent) ||
        previous.kind === "awaiting-connection" ||
        previous.kind === "live";

      if (shouldSendStop) {
        void client.current.call("stop", { id }).catch(() => {});
      }
    }

    async function connect(id: string, timer: number) {
      try {
        if (!navigator.mediaDevices?.getUserMedia)
          throw new Error("Microphone access requires HTTPS or localhost.");

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });

        if (!isActiveCall(id)) {
          stream.getTracks().forEach((track) => track.stop());

          return;
        }

        const peer = new RTCPeerConnection();
        const speaker = new Audio();
        let peerConnected = false;

        callState = {
          kind: "offering",
          id,
          timer,
          stream,
          peer,
          speaker,
          serverStartSent: false,
        };

        peer.ontrack = ({ track }) => {
          speaker.srcObject = new MediaStream([track]);
          void speaker
            .play()
            .catch(() =>
              finish(id, "Allow audio playback in Omnyo and try again."),
            );
        };

        peer.onconnectionstatechange = () => {
          if (!isActiveCall(id)) return;

          if (peer.connectionState === "connected") {
            if (callState.kind === "awaiting-connection") {
              window.clearTimeout(callState.timer);
              callState = {
                kind: "live",
                id,
                stream: callState.stream,
                peer: callState.peer,
                speaker: callState.speaker,
                heartbeat: callState.heartbeat,
              };
              setView({ phase: "live" });
            } else if (callState.kind === "offering") {
              peerConnected = true;
            }
          } else if (
            peer.connectionState === "failed" ||
            peer.connectionState === "disconnected"
          ) {
            finish(id, "The voice connection was interrupted.");
          }
        };

        for (const track of stream.getAudioTracks()) {
          track.onended = () => finish(id, "Microphone disconnected.");
          peer.addTrack(track, stream);
        }

        peer.createDataChannel("oai-events");
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);

        if (!isActiveCall(id) || callState.kind !== "offering") return;

        if (!offer.sdp) throw new Error("Could not prepare microphone audio.");
        callState = { ...callState, serverStartSent: true };

        const sdp = await client.current.call("start", {
          id,
          offer: offer.sdp,
        });

        if (!isActiveCall(id)) {
          return;
        }

        await peer.setRemoteDescription({ type: "answer", sdp });

        if (!isActiveCall(id) || callState.kind !== "offering") return;

        const heartbeat = window.setInterval(() => {
          void client.current.call("heartbeat", { id }).then(
            (alive) => {
              if (!alive) finish(id, "The voice session ended.");
            },
            () => finish(id, "Lost contact with your primary machine."),
          );
        }, 12_000);

        if (peerConnected) {
          window.clearTimeout(callState.timer);
          callState = {
            kind: "live",
            id,
            stream,
            peer,
            speaker,
            heartbeat,
          };
          setView({ phase: "live" });
        } else {
          callState = {
            kind: "awaiting-connection",
            id,
            timer: callState.timer,
            stream,
            peer,
            speaker,
            heartbeat,
          };
        }
      } catch (error) {
        finish(
          id,
          error instanceof Error
            ? error.message
            : "Could not start Voice Mode.",
        );
      }
    }

    function toggle() {
      if (callState.kind !== "idle" && callState.kind !== "error") {
        finish(callState.id);

        return;
      }

      if (!globalThis.crypto?.randomUUID) {
        callState = {
          kind: "error",
          message: "Open Omnyo over HTTPS or localhost to use Voice Mode.",
        };
        setView({
          phase: "error",
          message: callState.message,
        });

        return;
      }

      const id = crypto.randomUUID();

      const timer = window.setTimeout(
        () => finish(id, "Voice Mode timed out while connecting."),
        50_000,
      );

      callState = { kind: "acquiring-mic", id, timer };
      setView({ phase: "connecting" });
      void connect(id, timer);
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
      if (callState.kind !== "idle" && callState.kind !== "error") {
        finish(callState.id);
      }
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
