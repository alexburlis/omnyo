// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VoiceControls } from "./app";

const rpc = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock("@omnyo/plugin-sdk/app", () => ({
  useRpc: () => rpc,
  definePluginApp: (setup: unknown) => setup,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  rpc.call.mockReset();
});

const shortcut = (target: EventTarget) =>
  fireEvent(
    target as HTMLElement,
    new KeyboardEvent("keydown", {
      key: "H",
      code: "KeyH",
      shiftKey: true,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );

it("captures the shortcut from a focused editor and visibly starts and stops the microphone", async () => {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    mediaDevices: { getUserMedia: async () => stream },
  });
  const close = vi.fn();
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      connectionState = "connected";
      onconnectionstatechange?: () => void;
      addTrack() {}
      createDataChannel() {}
      async createOffer() {
        return { sdp: "test offer" };
      }
      async setLocalDescription() {}
      async setRemoteDescription() {
        this.onconnectionstatechange?.();
      }
      close = close;
    },
  );
  vi.stubGlobal(
    "Audio",
    class {
      pause() {}
    },
  );
  rpc.call.mockImplementation(async (method: string) =>
    method === "start" ? "test answer" : null,
  );
  render(
    <>
      <textarea aria-label="Message" onKeyDown={(e) => e.stopPropagation()} />
      <VoiceControls />
    </>,
  );
  const editor = screen.getByRole("textbox");
  editor.focus();
  shortcut(editor);
  expect(screen.getByRole("status").textContent).toContain("Connecting");
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toContain("Microphone on"),
  );
  shortcut(editor);
  expect(screen.queryByRole("status")).toBeNull();
  expect(close).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(rpc.call.mock.calls.map(([method]) => method)).toEqual([
    "start",
    "stop",
  ]);
});

it("releases a microphone granted after the user ends a pending call", async () => {
  let grant!: (stream: unknown) => void;
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    mediaDevices: {
      getUserMedia: () =>
        new Promise((resolve) => {
          grant = resolve;
        }),
    },
  });
  render(<VoiceControls />);
  shortcut(document.body);
  fireEvent.click(screen.getByRole("button", { name: "End call" }));
  const track = { stop: vi.fn() };
  await act(async () => grant({ getTracks: () => [track] }));
  expect(track.stop).toHaveBeenCalledOnce();
  expect(rpc.call).not.toHaveBeenCalled();
});

it("makes permission denial visible while the sidebar is closed", async () => {
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    mediaDevices: {
      getUserMedia: async () => {
        throw new Error("Microphone permission denied");
      },
    },
  });
  render(<VoiceControls />);
  shortcut(document.body);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Microphone permission denied",
  );
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("sends stop at most once when ended while the start RPC is in flight", async () => {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    mediaDevices: { getUserMedia: async () => stream },
  });
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      connectionState = "new";
      addTrack() {}
      createDataChannel() {}
      async createOffer() {
        return { sdp: "offer-sdp" };
      }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    },
  );
  vi.stubGlobal(
    "Audio",
    class {
      pause() {}
    },
  );

  let resolveStart!: (sdp: string) => void;
  rpc.call.mockImplementation((method: string) => {
    if (method === "start") {
      return new Promise<string>((resolve) => {
        resolveStart = resolve;
      });
    }

    return Promise.resolve(null);
  });

  render(<VoiceControls />);
  shortcut(document.body);
  await waitFor(() =>
    expect(rpc.call.mock.calls.map(([method]) => method)).toEqual(["start"]),
  );
  fireEvent.click(screen.getByRole("button", { name: "End call" }));
  await act(async () => {
    resolveStart("answer-sdp");
  });
  expect(rpc.call.mock.calls.map(([method]) => method)).toEqual([
    "start",
    "stop",
  ]);
});
