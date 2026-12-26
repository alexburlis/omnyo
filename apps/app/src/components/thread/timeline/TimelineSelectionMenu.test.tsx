// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Activity, StrictMode, useLayoutEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  setPluginLogoUrls,
  resetPluginLogoStoreForTest,
} from "@/lib/plugin-logos";
import { COMPACT_VIEWPORT_QUERY } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { TimelineSelectionMenu } from "./TimelineSelectionMenu";
import type { MessageProseSelection } from "./SelectableMessageProse";

afterEach(() => {
  cleanup();
  resetPluginLogoStoreForTest();
  vi.restoreAllMocks();
});

function makeSelection(
  overrides: Partial<MessageProseSelection> = {},
): MessageProseSelection {
  return {
    text: "selected text",
    rect: new DOMRect(10, 10, 100, 20),
    sourceSeqEnd: 12,
    ...overrides,
  };
}

function mockCompactViewport() {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query === COMPACT_VIEWPORT_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function mockPointerCoarse() {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query === POINTER_COARSE_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

describe("TimelineSelectionMenu", () => {
  it("renders only the actions with handlers", () => {
    render(
      <TimelineSelectionMenu
        selection={makeSelection()}
        onAddToChat={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Add to chat" })
        .closest("[data-omnyo-portaled-overlay]"),
    ).not.toBeNull();
  });

  it("dismisses the selection toolbar when its chat is hidden", async () => {
    const onAddToChat = vi.fn();

    function Chat() {
      const [selection, setSelection] = useState<MessageProseSelection | null>(
        makeSelection(),
      );

      return (
        <div data-thread-window="">
          <button
            type="button"
            onClick={() => setSelection(makeSelection({ text: "new quote" }))}
          >
            Select again
          </button>
          <TimelineSelectionMenu
            selection={selection}
            onAddToChat={onAddToChat}
            onDismiss={() => setSelection(null)}
          />
        </div>
      );
    }

    const view = (mode: "visible" | "hidden") => (
      <StrictMode>
        <Activity mode={mode}>
          <Chat />
        </Activity>
      </StrictMode>
    );

    const { rerender } = render(view("visible"));
    const action = () => screen.queryByRole("button", { name: "Add to chat" });
    expect(action()).toBeTruthy();

    await act(async () => rerender(view("hidden")));
    expect(action()).toBeNull();
    rerender(view("visible"));
    expect(action()).toBeNull();
    expect(onAddToChat).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Select again" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
    expect(onAddToChat).toHaveBeenCalledWith("new quote");
  });

  it("does not dismiss a selection when the owner unmounts", async () => {
    const onDismiss = vi.fn();

    const { unmount } = render(
      <TimelineSelectionMenu
        selection={makeSelection()}
        onAddToChat={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    await act(async () => unmount());
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("keeps actions open while their own toolbar scrolls", () => {
    const onDismiss = vi.fn();

    render(
      <div>
        <div data-testid="outside-scroll" />
        <TimelineSelectionMenu
          selection={makeSelection()}
          onAddToChat={vi.fn()}
          onDismiss={onDismiss}
        />
      </div>,
    );

    fireEvent.scroll(screen.getByRole("group", { name: "Selection actions" }));
    expect(onDismiss).not.toHaveBeenCalled();

    fireEvent.scroll(screen.getByTestId("outside-scroll"));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("quotes the source of a rendered thread mention", () => {
    const onAddToChat = vi.fn();
    const text = "@thread:thr_build_notes";

    const mentions = [
      {
        start: 0,
        end: text.length,
        resource: {
          kind: "thread" as const,
          threadId: "thr_build_notes",
          label: "Build notes",
        },
      },
    ];

    render(
      <TimelineSelectionMenu
        selection={makeSelection({
          text: "Build notes",
          quote: { text, mentions },
        })}
        onAddToChat={onAddToChat}
        onDismiss={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
    expect(onAddToChat).toHaveBeenCalledWith(text, undefined, mentions);
  });

  it("does not mount when no action handlers are supplied", () => {
    render(
      <TimelineSelectionMenu selection={makeSelection()} onDismiss={vi.fn()} />,
    );

    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders from a pointer release point without a physical anchor node", () => {
    const { container } = render(
      <TimelineSelectionMenu
        selection={makeSelection({ anchorPoint: { x: 42, y: 84 } })}
        onAddToChat={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("uses the selected anchor side when positioning from a pointer release", () => {
    render(
      <TimelineSelectionMenu
        selection={makeSelection({
          anchorPoint: { x: 42, y: 84 },
          anchorSide: "bottom",
        })}
        onAddToChat={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(document.body.querySelector('[data-side="bottom"]')).toBeTruthy();
  });

  it("stays anchored instead of rendering as a compact viewport drawer", () => {
    mockCompactViewport();
    render(
      <TimelineSelectionMenu
        selection={makeSelection({ anchorSide: "top" })}
        onAddToChat={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
    expect(document.body.querySelector('[data-side="top"]')).toBeTruthy();
  });

  it("uses a compact menu that prefers above coarse-pointer selections", () => {
    mockPointerCoarse();
    render(
      <TimelineSelectionMenu
        selection={makeSelection()}
        onAddToChat={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
    expect(document.body.querySelector('[data-side="top"]')).toBeTruthy();
  });

  it("activates a touch action on pointer-up without waiting for click", () => {
    const onAddToChat = vi.fn();
    const onDismiss = vi.fn();
    render(
      <TimelineSelectionMenu
        selection={makeSelection()}
        onAddToChat={onAddToChat}
        onDismiss={onDismiss}
      />,
    );

    const button = screen.getByRole("button", { name: "Add to chat" });
    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.pointerUp(button, { pointerType: "touch" });
    fireEvent.click(button);

    expect(onAddToChat).toHaveBeenCalledTimes(1);
    expect(onAddToChat).toHaveBeenCalledWith("selected text");
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("focuses the composer before a touch add-to-chat action returns", () => {
    function ComposerFocusHandoff() {
      const [selection, setSelection] = useState<MessageProseSelection | null>(
        makeSelection(),
      );

      const [focusRequest, setFocusRequest] = useState(0);
      const inputRef = useRef<HTMLInputElement>(null);
      useLayoutEffect(() => {
        if (focusRequest > 0) {
          inputRef.current?.focus();
        }
      }, [focusRequest]);

      return (
        <>
          <input ref={inputRef} aria-label="Chat composer" />
          <TimelineSelectionMenu
            selection={selection}
            onAddToChat={() => setFocusRequest((request) => request + 1)}
            onDismiss={() => setSelection(null)}
          />
        </>
      );
    }

    render(<ComposerFocusHandoff />);
    const action = screen.getByRole("button", { name: "Add to chat" });
    fireEvent.pointerDown(action, { pointerType: "touch" });
    fireEvent.pointerUp(action, { pointerType: "touch" });

    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Chat composer" }),
    );
  });
});

it("uses a plugin action's icon instead of branding in the selection menu", () => {
  setPluginLogoUrls(
    new Map([
      [
        "demo",
        {
          displayName: "Demo",
          icon: "Check",
          compactIconUrl: "/demo.svg",
          logoUrl: null,
          logoDarkUrl: null,
          icons: new Map(),
        },
      ],
    ]),
  );
  render(
    <TimelineSelectionMenu
      selection={makeSelection()}
      onDismiss={() => {}}
      pluginActions={[
        {
          key: "demo/inspect",
          pluginId: "demo",
          icon: "Zap",
          label: "Inspect selection",
          onSelect: () => {},
        },
      ]}
    />,
  );
  expect(
    screen
      .getByRole("button", { name: "Inspect selection" })
      .querySelector('[data-icon="Zap"]'),
  ).not.toBeNull();
});
