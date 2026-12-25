// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

vi.mock("./WaveformVisualizer.js", () => ({
  WaveformVisualizer: () => <div data-testid="waveform" />,
}));

vi.mock("@omnyo/shared-ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon-name={name} />,
}));

const render = (ui: Parameters<typeof renderUi>[0]) =>
  renderUi(ui, { wrapper: TooltipProvider });

afterEach(cleanup);

describe("VoiceRecordingBar", () => {
  it("offers separate add-to-draft and send actions", () => {
    const onConfirm = vi.fn();
    const onSend = vi.fn();
    render(
      <VoiceRecordingBar
        isCompact={false}
        state="recording"
        microphoneWarning={null}
        stream={null}
        submitIcon="CornerDownLeft"
        onConfirm={onConfirm}
        onSend={onSend}
        onCancel={vi.fn()}
      />,
    );
    const cancel = screen.getByRole("button", { name: "Cancel recording" });
    const stop = screen.getByRole("button", { name: "Stop and add to draft" });
    const send = screen.getByRole("button", { name: "Send voice input" });
    expect(screen.getByTestId("waveform")).toBeTruthy();
    expect(
      cancel.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      stop.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(stop.querySelector('[data-icon-name="Square"]')).toBeTruthy();
    expect(stop.className).toContain("bg-secondary");
    expect(stop.className).toContain("rounded-md");
    expect(
      send.querySelector('[data-icon-name="CornerDownLeft"]'),
    ).toBeTruthy();
    expect(send.className).toContain("bg-control-primary");
    expect(send.className).toContain("rounded-md");
    fireEvent.click(stop);
    fireEvent.click(send);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledOnce();
  });

  it.each([
    ["starting", "Starting microphone…", "Cancel voice input"],
    ["transcribing", "Transcribing…", "Cancel transcription"],
  ] as const)(
    "shows %s and keeps only cancellation available",
    (state, status, cancelLabel) => {
      const onCancel = vi.fn();
      render(
        <VoiceRecordingBar
          isCompact={false}
          state={state}
          microphoneWarning={null}
          stream={null}
          submitIcon="CornerDownLeft"
          onConfirm={vi.fn()}
          onSend={vi.fn()}
          onCancel={onCancel}
        />,
      );

      expect(screen.getByRole("status").textContent).toBe(status);
      expect(screen.queryByTestId("waveform")).toBeNull();
      expect(screen.getAllByRole("button")).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: cancelLabel }));
      expect(onCancel).toHaveBeenCalledOnce();
    },
  );

  it("shows the microphone warning while recording", () => {
    const warning =
      "No audio detected. Check your microphone or choose another.";

    render(
      <VoiceRecordingBar
        isCompact
        state="recording"
        microphoneWarning={warning}
        stream={null}
        submitIcon="ArrowUp"
        onConfirm={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByRole("status").textContent).toBe(warning);
    expect(screen.queryByTestId("waveform")).toBeNull();
  });

  it.each([false, true])(
    "fills the action row height and sizes mobile buttons to avoid bottom clipping (isCompact=%s)",
    (isCompact) => {
      const { container } = render(
        <VoiceRecordingBar
          isCompact={isCompact}
          state="recording"
          microphoneWarning={null}
          stream={null}
          submitIcon="ArrowUp"
          onConfirm={vi.fn()}
          onSend={vi.fn()}
          onCancel={vi.fn()}
        />,
      );

      const bar = container.querySelector("[data-voice-recording-bar]");
      expect(bar).not.toBeNull();
      expect(bar?.className).toContain("h-full");
      expect(bar?.className).toContain("min-w-0");
      expect(bar?.className).toContain("py-1");
      expect(bar?.className).toContain("max-md:py-0.5");
      expect(bar?.className).not.toContain("py-1.5");

      for (const button of screen.getAllByRole("button")) {
        expect(button.className).toContain("max-md:size-7");
        expect(button.className).toContain("max-md:pointer-coarse:size-9");
        expect(button.className).not.toContain("max-md:pointer-coarse:size-10");
      }
    },
  );
});
