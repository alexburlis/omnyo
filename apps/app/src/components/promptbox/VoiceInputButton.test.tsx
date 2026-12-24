// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, expect, it, vi } from "vitest";
import { Provider } from "jotai";
import { ComposerControl, ComposerToolbar } from "./ComposerToolbar";
import { VoiceInputButton } from "./VoiceInputButton";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem("omnyo.voiceInput.audioInputDeviceId");
});

it.each(["warning", "context menu", "keyboard", "menu key"])(
  "opens microphone preferences from %s without recording or hiding the app",
  async (method) => {
    const record = vi.fn();

    const content = (warning: string | null) => (
      <TooltipProvider>
        <VoiceInputButton
          warning={warning}
          aria-label="Start voice input"
          onClick={record}
        >
          Mic
        </VoiceInputButton>
      </TooltipProvider>
    );

    const { container, rerender } = render(
      content(method === "warning" ? "Microphone unavailable" : null),
    );

    const mic = screen.getByRole("button", {
      name:
        method === "warning"
          ? "Microphone warning: open voice preferences"
          : "Start voice input",
    });

    expect(container.querySelectorAll("button")).toHaveLength(1);

    if (method === "warning") fireEvent.click(mic);

    if (method === "context menu") fireEvent.contextMenu(mic);

    if (method === "keyboard")
      fireEvent.keyDown(mic, { key: "F10", shiftKey: true });

    if (method === "menu key") fireEvent.keyDown(mic, { key: "ContextMenu" });

    const warning = method === "warning";
    expect(
      await screen.findByRole(warning ? "dialog" : "menu", {
        name: "Voice preferences",
      }),
    ).toBeTruthy();
    expect(
      await screen.findByRole(warning ? "button" : "menuitemradio", {
        name: "System default",
      }),
    ).toBeTruthy();
    expect(record).not.toHaveBeenCalled();
    expect(container.closest('[inert], [aria-hidden="true"]')).toBeNull();
    fireEvent.click(
      screen.getByRole(warning ? "button" : "menuitem", {
        name: "Close voice preferences",
      }),
    );
    rerender(content(null));
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    expect(record).toHaveBeenCalledOnce();
  },
);

it("keeps the live preview open when switching devices in the nested voice menu", async () => {
  const stop = vi.fn();

  const getUserMedia = vi.fn().mockResolvedValue({
    getTracks: () => [{ stop }],
    getAudioTracks: () => [{ label: "Desk microphone" }],
  });

  vi.stubGlobal("navigator", {
    mediaDevices: Object.assign(new EventTarget(), {
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([
          { kind: "audioinput", deviceId: "desk", label: "Desk microphone" },
        ]),
      getUserMedia,
    }),
  });
  render(
    <Provider>
      <TooltipProvider>
        <ComposerToolbar enabled narrow={false}>
          <ComposerControl name="Voice">
            <VoiceInputButton warning={null}>Mic</VoiceInputButton>
          </ComposerControl>
        </ComposerToolbar>
      </TooltipProvider>
    </Provider>,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "Mic" }));

  const device = await screen.findByRole("menuitemradio", {
    name: "Desk microphone",
  });

  expect(screen.getAllByRole("menu")).toHaveLength(1);
  fireEvent.click(device);
  expect(getUserMedia).toHaveBeenLastCalledWith({
    audio: { deviceId: { exact: "desk" } },
  });
  expect(device.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("menu", { name: "Voice preferences" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("menuitem", { name: "Close voice preferences" }),
  );
  expect(screen.queryByRole("menu")).toBeNull();
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
});

it("shows a recurring capture error after preview recovery and another recording attempt", async () => {
  const stop = vi.fn();
  vi.stubGlobal("navigator", {
    mediaDevices: Object.assign(new EventTarget(), {
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([
          { kind: "audioinput", deviceId: "mic", label: "Microphone" },
        ]),
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop }],
        getAudioTracks: () => [{ label: "Microphone" }],
      }),
    }),
  });
  const record = vi.fn();
  render(
    <TooltipProvider>
      <VoiceInputButton
        warning="Microphone unavailable"
        aria-label="Start voice input"
        onClick={record}
      >
        Mic
      </VoiceInputButton>
    </TooltipProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Microphone warning: open voice preferences",
    }),
  );
  await screen.findByRole("button", { name: "Start voice input" });
  fireEvent.click(
    screen.getByRole("button", { name: "Close voice preferences" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  expect(record).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", {
      name: "Microphone warning: open voice preferences",
    }),
  ).toBeTruthy();
  expect(stop).toHaveBeenCalledOnce();
});
