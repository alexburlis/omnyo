// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { useTimelineKeyboardDismiss } from "./useTimelineKeyboardDismiss";

function Harness({ readOnly }: { readOnly: boolean }) {
  const gesture = useTimelineKeyboardDismiss(readOnly);

  return (
    <>
      <div data-testid="timeline" {...gesture} />
      <form data-promptbox="">
        <textarea aria-label="Chat" />
      </form>
      <textarea aria-label="Other editor" />
    </>
  );
}

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
});

function swipe(x: number, y: number, touches: number) {
  const target = screen.getByTestId("timeline");
  const first = { identifier: 1, clientX: 20, clientY: 20 };
  const second = { identifier: 2, clientX: 100, clientY: 40 };
  fireEvent.touchStart(target, {
    touches: touches === 1 ? [first] : [first, second],
  });
  fireEvent.touchMove(target, {
    touches: [{ ...first, clientX: x, clientY: y }],
  });
  fireEvent.touchEnd(target);
}

it("dismisses the focused composer on a downward timeline drag in iOS", () => {
  installNativeShellForTest();
  render(<Harness readOnly={false} />);
  const editor = screen.getByRole("textbox", { name: "Chat" });
  editor.focus();
  swipe(24, 68, 1);
  expect(document.activeElement).not.toBe(editor);
});

it.each([false, true])(
  "ignores forwarded touchmove events without touches (gesture started: %s)",
  (startGesture) => {
    installNativeShellForTest();
    render(<Harness readOnly={false} />);
    const editor = screen.getByRole("textbox", { name: "Chat" });
    const timeline = screen.getByTestId("timeline");
    editor.focus();

    if (startGesture) {
      fireEvent.touchStart(timeline, {
        touches: [{ identifier: 1, clientX: 20, clientY: 20 }],
      });
    }

    const errors: unknown[] = [];

    function captureError(event: ErrorEvent) {
      event.preventDefault();
      errors.push(event.error);
    }

    window.addEventListener("error", captureError);

    try {
      fireEvent(timeline, new Event("touchmove", { bubbles: true }));
    } finally {
      window.removeEventListener("error", captureError);
    }

    expect(errors).toEqual([]);
    expect(document.activeElement).toBe(editor);
  },
);

it.each([
  { x: 26, y: 38, touches: 1, scenario: "short" },
  { x: 90, y: 35, touches: 1, scenario: "sideways" },
  { x: 20, y: -24, touches: 1, scenario: "upward" },
  { x: 20, y: 60, touches: 2, scenario: "multi-touch" },
])("keeps the composer active on a $scenario gesture", ({ x, y, touches }) => {
  installNativeShellForTest();
  render(<Harness readOnly={false} />);
  const editor = screen.getByRole("textbox", { name: "Chat" });
  editor.focus();
  swipe(x, y, touches);
  expect(document.activeElement).toBe(editor);
});

it.each([
  { platform: "android", readOnly: false, editorName: "Chat" },
  { platform: "ios", readOnly: true, editorName: "Chat" },
  { platform: "ios", readOnly: false, editorName: "Other editor" },
] as const)(
  "preserves focus when the timeline or input is ineligible (%o)",
  ({ platform, readOnly, editorName }) => {
    installNativeShellForTest({ platform });
    render(<Harness readOnly={readOnly} />);
    const editor = screen.getByRole("textbox", { name: editorName });
    editor.focus();
    swipe(20, 75, 1);
    expect(document.activeElement).toBe(editor);
  },
);
